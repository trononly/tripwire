// Guided USSD run lifecycle: releasing the Pay button must never cost the
// arrival receipt. The run belongs to one generation, its timers are held in
// refs so a finished run cannot resolve the next one, and the pending-receipt
// marker only goes away on a confirmed non-payment (or its ten-minute window).
//
// Kept out of all.test.tsx because it drives a hook with fake timers and a
// stub event bus.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isQuickEntryInFlight } from "@/lib/automation-status";
import { useQuickEntry } from "@/hooks/use-quick-entry";
import { peekPendingGuidedPayment } from "@/lib/pending-payment";
import { buildSendScript } from "@/lib/ussd-menus";

// Minimal stand-in for the Wails event bus: On/Once register, emit drives
// them, reset clears every subscription between tests.
const wailsEvents = vi.hoisted(() => {
	type Handler = (ev: { data: unknown }) => void;
	const handlers = new Map<string, Set<Handler>>();
	const on = (name: string, handler: Handler) => {
		let set = handlers.get(name);
		if (!set) {
			set = new Set<Handler>();
			handlers.set(name, set);
		}
		set.add(handler);
		return () => {
			handlers.get(name)?.delete(handler);
		};
	};
	return {
		On: on,
		Once(name: string, handler: Handler) {
			const off = on(name, (ev) => {
				off();
				handler(ev);
			});
			return off;
		},
		emit(name: string, data: unknown) {
			for (const handler of [...(handlers.get(name) ?? [])]) handler({ data });
		},
		reset() {
			handlers.clear();
		},
	};
});

vi.mock("@wailsio/runtime", async (importOriginal) => ({
	...(await importOriginal<typeof import("@wailsio/runtime")>()),
	Events: wailsEvents,
}));

const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => {
		store.set(k, v);
	},
	removeItem: (k: string) => {
		store.delete(k);
	},
	clear: () => store.clear(),
});

type Hook = ReturnType<typeof useQuickEntry>;

function script() {
	const built = buildSendScript("send", "0712345678", "100");
	if (!built) throw new Error("the test script must build");
	return built;
}

/** Start a run and wait for the first menu event, as a real session does. */
function startRun(result: { current: Hook }) {
	act(() => result.current.start(script()));
	act(() => {
		wailsEvents.emit("common:ussd-auto", { state: "step", step: 1, steps: 5 });
	});
}

function emitState(state: string, extra: Record<string, unknown> = {}) {
	act(() => {
		wailsEvents.emit("common:ussd-auto", { state, ...extra });
	});
}

beforeEach(() => {
	store.clear();
	wailsEvents.reset();
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("isQuickEntryInFlight", () => {
	it("covers every state that still owns the phone dialog", () => {
		expect(isQuickEntryInFlight("starting")).toBe(true);
		expect(isQuickEntryInFlight("step")).toBe(true);
		expect(isQuickEntryInFlight("awaiting-pin")).toBe(true);
		expect(isQuickEntryInFlight("awaiting-confirm")).toBe(true);
		expect(isQuickEntryInFlight("idle")).toBe(false);
		expect(isQuickEntryInFlight("complete")).toBe(false);
		expect(isQuickEntryInFlight("aborted")).toBe(false);
		expect(isQuickEntryInFlight("interrupted")).toBe(false);
		expect(isQuickEntryInFlight("waiting")).toBe(false);
	});
});

describe("guided run lifecycle", () => {
	it("keeps the marker when the dialog closes without a result", () => {
		const { result } = renderHook(() => useQuickEntry());
		startRun(result);
		emitState("awaiting-confirm");

		emitState("aborted", {
			code: "outcome-unknown",
			reason: "the M-Pesa dialog closed before a result was shown",
		});

		expect(result.current.status).toBe("aborted");
		expect(result.current.code).toBe("outcome-unknown");
		expect(peekPendingGuidedPayment()).not.toBeNull();
	});

	it("waits for the receipt when the dialog closes after the PIN", () => {
		const { result } = renderHook(() => useQuickEntry());
		startRun(result);
		emitState("awaiting-pin");

		emitState("aborted", {
			code: "receipt-pending",
			reason: "the M-Pesa result is still pending",
		});

		expect(result.current.status).toBe("waiting");
		expect(result.current.code).toBeNull();
		expect(peekPendingGuidedPayment()).not.toBeNull();
	});

	it("does not claim an outcome when the accessibility service reconnects", () => {
		const { result } = renderHook(() => useQuickEntry());
		startRun(result);

		emitState("aborted", {
			code: "accessibility-disconnected",
			reason: "accessibility disconnected",
		});
		expect(result.current.status).toBe("waiting");
		expect(result.current.code).toBeNull();
		expect(peekPendingGuidedPayment()).not.toBeNull();

		emitState("aborted", {
			code: "accessibility-reconnected",
			reason: "accessibility reconnected",
		});
		expect(result.current.status).toBe("waiting");
		expect(peekPendingGuidedPayment()).not.toBeNull();

		startRun(result);
		expect(result.current.status).toBe("step");
	});

	it("keeps the marker when a run times out with no result", () => {
		const { result } = renderHook(() => useQuickEntry());
		startRun(result);

		act(() => {
			vi.advanceTimersByTime(190_000);
		});

		expect(result.current.status).toBe("interrupted");
		expect(result.current.reason).toBe("no result after three minutes");
		expect(peekPendingGuidedPayment()).not.toBeNull();
	});

	it("keeps the marker through a service abort, which is not a failure", () => {
		const { result } = renderHook(() => useQuickEntry());
		startRun(result);

		emitState("aborted", {
			code: "unexpected-prompt",
			reason: "unexpected prompt",
		});

		expect(result.current.status).toBe("aborted");
		expect(peekPendingGuidedPayment()).not.toBeNull();
	});

	it("clears the marker when the USSD says the payment failed", () => {
		const { result } = renderHook(() => useQuickEntry());
		startRun(result);

		emitState("aborted", {
			code: "payment-failed",
			reason: "M-Pesa rejected the request",
		});

		expect(result.current.status).toBe("aborted");
		expect(result.current.code).toBe("payment-failed");
		expect(peekPendingGuidedPayment()).toBeNull();
	});

	it("clears the marker when the USSD says the request was cancelled", () => {
		const { result } = renderHook(() => useQuickEntry());
		startRun(result);

		emitState("aborted", {
			code: "payment-cancelled",
			reason: "the request was cancelled",
		});

		expect(result.current.status).toBe("aborted");
		expect(result.current.code).toBe("payment-cancelled");
		expect(peekPendingGuidedPayment()).toBeNull();
	});

	it("keeps the marker when the service reports completion", () => {
		const { result } = renderHook(() => useQuickEntry());
		startRun(result);

		emitState("complete");

		expect(result.current.status).toBe("complete");
		expect(peekPendingGuidedPayment()).not.toBeNull();
	});

	it("clears the marker only when the dial never happened", () => {
		const { result } = renderHook(() => useQuickEntry());
		startRun(result);

		act(() => {
			wailsEvents.emit("common:ussd", {
				ok: false,
				error: "call permission denied",
			});
		});

		expect(result.current.status).toBe("interrupted");
		expect(result.current.code).toBe("dial-failed");
		expect(peekPendingGuidedPayment()).toBeNull();
	});

	it("releases an aborted run so the next one can start", () => {
		const { result } = renderHook(() => useQuickEntry());
		startRun(result);

		emitState("aborted", { code: "timeout", reason: "timeout" });
		expect(result.current.status).toBe("interrupted");

		startRun(result);
		expect(result.current.status).toBe("step");
	});

	it("goes quiet after the user dismisses the outcome notice", () => {
		const { result } = renderHook(() => useQuickEntry());
		startRun(result);
		emitState("awaiting-confirm");
		emitState("aborted", {
			code: "outcome-unknown",
			reason: "the M-Pesa dialog closed before a result was shown",
		});
		expect(result.current.status).toBe("aborted");

		act(() => result.current.dismiss());
		expect(result.current.status).toBe("idle");
		// A late event from the dismissed session is ignored; the receipt
		// marker is untouched because the SMS may still be on its way.
		emitState("aborted", { code: "timeout", reason: "timeout" });
		expect(result.current.status).toBe("idle");
		expect(peekPendingGuidedPayment()).not.toBeNull();
	});
});
