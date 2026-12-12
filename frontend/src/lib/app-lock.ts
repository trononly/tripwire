import { useEffect, useState } from "react";
import { Events } from "@wailsio/runtime";

import {
	authenticateWithBiometrics,
	requestBiometricAuth,
	type BiometricAuthResult,
} from "@/lib/biometric";

export const APP_LOCK_KEY = "mpesa-analyzer.app-lock";
const APP_LOCK_EVENT = "mpesa-analyzer.app-lock-changed";

export const APP_LOCK_GRACE_MS = 30_000;

function ignoreErrors(fn: () => void): void {
	try {
		fn();
	} catch {
		return;
	}
}

export function getAppLockEnabled(): boolean {
	try {
		return localStorage.getItem(APP_LOCK_KEY) === "1";
	} catch {
		return false;
	}
}

export function setAppLockEnabled(on: boolean): void {
	try {
		localStorage.setItem(APP_LOCK_KEY, on ? "1" : "0");
		window.dispatchEvent(new Event(APP_LOCK_EVENT));
	} catch {
		return;
	}
}

export interface AppLockChange {
	ok: boolean;
	/** The phone has no enrolled fingerprint/face or device credential. */
	unavailable?: boolean;
}

/**
 * Change the setting only after a successful biometric/device-credential
 * prompt. Both directions ask: turning the lock off without proof would let
 * whoever is holding the phone remove it. A failed or cancelled prompt
 * leaves the setting exactly as it was.
 */
export async function setAppLock(
	next: boolean,
	request: (reason: string) => Promise<BiometricAuthResult> = requestBiometricAuth,
): Promise<AppLockChange> {
	const reason = next ? "Turn on App lock" : "Turn off App lock";
	const result = await request(reason);
	if (!result.ok) {
		return {
			ok: false,
			unavailable: /no biometrics|not enrolled|no device credential/i.test(
				result.error ?? "",
			),
		};
	}
	setAppLockEnabled(next);
	return { ok: true };
}

export function useAppLock(): boolean {
	const [value, setValue] = useState(getAppLockEnabled);
	useEffect(() => {
		const refresh = () => setValue(getAppLockEnabled());
		window.addEventListener(APP_LOCK_EVENT, refresh);
		window.addEventListener("storage", refresh);
		return () => {
			window.removeEventListener(APP_LOCK_EVENT, refresh);
			window.removeEventListener("storage", refresh);
		};
	}, []);
	return value;
}

export interface LockController {
	isLocked(): boolean;
	subscribe(listener: () => void): () => void;
	/** Drop the lock without a prompt (the setting was switched off). */
	release(): void;
	/** Record the moment the app went to the background. */
	recordHidden(at?: number): void;
	/**
	 * Record the moment the app came back. Locks (and returns true) when it
	 * was away for longer than the grace period.
	 */
	recordVisible(at?: number): boolean;
	/** Prompt for the owner and clear the lock; false keeps it up. */
	unlock(): Promise<boolean>;
}

export function createLockController(deps: {
	enabled?: () => boolean;
	authenticate?: (reason: string) => Promise<boolean>;
} = {}): LockController {
	const enabled = deps.enabled ?? getAppLockEnabled;
	const authenticate = deps.authenticate ?? authenticateWithBiometrics;

	let locked = enabled();
	let hiddenAt: number | null = null;
	let lastVisibleAt = 0;
	const listeners = new Set<() => void>();

	const emit = () => {
		for (const listener of [...listeners]) listener();
	};
	const setLocked = (next: boolean) => {
		if (locked === next) return;
		locked = next;
		emit();
	};

	return {
		isLocked: () => locked,
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		release() {
			hiddenAt = null;
			setLocked(false);
		},
		recordHidden(at) {
			const stamp = at ?? Date.now();
			if (stamp < lastVisibleAt) return;
			hiddenAt = hiddenAt === null ? stamp : Math.min(hiddenAt, stamp);
		},
		recordVisible(at) {
			const stamp = at ?? Date.now();
			lastVisibleAt = Math.max(lastVisibleAt, stamp);
			const hidden = hiddenAt;
			hiddenAt = null;
			if (hidden === null || !enabled()) return false;
			if (stamp - hidden <= APP_LOCK_GRACE_MS) return false;
			setLocked(true);
			return true;
		},
		async unlock() {
			if (!locked) return true;
			if (!enabled()) {
				setLocked(false);
				return true;
			}
			const ok = await authenticate("Unlock Tripwire");
			if (!ok) return false;
			setLocked(false);
			return true;
		},
	};
}

let controller: LockController | null = null;

/** The one session lock the overlay, Settings and the lifecycle share. */
export function appLockController(): LockController {
	if (controller) return controller;
	controller = createLockController();
	ignoreErrors(() =>
		window.addEventListener(APP_LOCK_EVENT, () => {
			if (!getAppLockEnabled()) controller?.release();
		}),
	);
	return controller;
}

export function useLocked(): boolean {
	const [locked, setLocked] = useState(() => appLockController().isLocked());
	useEffect(() => {
		const lock = appLockController();
		setLocked(lock.isLocked());
		return lock.subscribe(() => setLocked(lock.isLocked()));
	}, []);
	return locked;
}

/**
 * Background/resume bookkeeping. `visibilitychange` is kept for the cases
 * this WebView does deliver, and the native `common:app-pause` event covers
 * the rest: its payload carries the moment the Activity paused, so a late
 * delivery still measures the real time away. `mpesa:foreground` is the
 * resume signal useSmsEngine already dispatches on every Activity resume.
 */
export function useAppLockLifecycle(): void {
	useEffect(() => {
		const lock = appLockController();
		const onVisibility = () => {
			if (document.visibilityState === "hidden") lock.recordHidden();
			else if (document.visibilityState === "visible") lock.recordVisible();
		};
		const onForeground = () => lock.recordVisible();
		const offPause = Events.On("common:app-pause", (ev) => {
			const data = ev.data as { at?: number } | null;
			lock.recordHidden(typeof data?.at === "number" ? data.at : undefined);
		});
		document.addEventListener("visibilitychange", onVisibility);
		window.addEventListener("mpesa:foreground", onForeground);
		return () => {
			document.removeEventListener("visibilitychange", onVisibility);
			window.removeEventListener("mpesa:foreground", onForeground);
			offPause();
		};
	}, []);
}
