import { useEffect, useState } from "react";
import { Events } from "@wailsio/runtime";

import {
	authenticateWithBiometrics,
	requestBiometricAuth,
	type BiometricAuthResult,
} from "@/lib/biometric";

// App lock: the ledger stays unreadable until the phone proves it is the
// owner. The setting persists; the lock itself is per-session, so a cold
// launch starts locked and no reveal state ever survives a restart.
export const APP_LOCK_KEY = "mpesa-analyzer.app-lock";
const APP_LOCK_EVENT = "mpesa-analyzer.app-lock-changed";

/**
 * A trip to the background shorter than this reopens where the user left
 * off. Longer (a pocketed phone, another app) re-locks on resume.
 */
export const APP_LOCK_GRACE_MS = 30_000;

/** Default off: never surprise a user who has not asked for a lock. */
export function getAppLockEnabled(): boolean {
	try {
		return localStorage.getItem(APP_LOCK_KEY) === "1";
	} catch {
		/* private mode: stays session-only */
		return false;
	}
}

export function setAppLockEnabled(on: boolean): void {
	try {
		localStorage.setItem(APP_LOCK_KEY, on ? "1" : "0");
	} catch {
		/* private mode: stays session-only */
	}
	try {
		window.dispatchEvent(new Event(APP_LOCK_EVENT));
	} catch {
		/* non-DOM: no-op */
	}
}

/** Outcome of flipping the setting after the owner proved it is them. */
export interface AppLockChange {
	ok: boolean;
	/** The phone has no enrolled fingerprint/face or device credential. */
	unavailable?: boolean;
	error?: string;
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
			error: result.error,
			unavailable: /no biometrics|not enrolled|no device credential/i.test(
				result.error ?? "",
			),
		};
	}
	setAppLockEnabled(next);
	return { ok: true };
}

/** Live App lock setting, synced across components and tabs. */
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

/**
 * The session lock. Plain state plus timestamps, with the prompt injected,
 * so the lock decisions are testable without a device.
 */
export interface LockController {
	isLocked(): boolean;
	subscribe(listener: () => void): () => void;
	/** Lock now, blocking the app behind the overlay. */
	lock(): void;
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
	now?: () => number;
	graceMs?: number;
} = {}): LockController {
	const enabled = deps.enabled ?? getAppLockEnabled;
	const authenticate = deps.authenticate ?? authenticateWithBiometrics;
	const now = deps.now ?? Date.now;
	const graceMs = deps.graceMs ?? APP_LOCK_GRACE_MS;

	// Locked on launch when the setting is on: the ledger never paints
	// readable before the first unlock.
	let locked = enabled();
	// When the app last left / returned to the foreground. The native pause
	// event can arrive after the resume (the WebView is paused), so a
	// timestamp older than the last resume is discarded instead of arming a
	// stale lock for the next one.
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
		lock() {
			setLocked(true);
		},
		release() {
			hiddenAt = null;
			setLocked(false);
		},
		recordHidden(at) {
			const stamp = at ?? now();
			// A queued background event delivered after resume is not a new
			// trip to the background.
			if (stamp < lastVisibleAt) return;
			hiddenAt = hiddenAt === null ? stamp : Math.min(hiddenAt, stamp);
		},
		recordVisible(at) {
			const stamp = at ?? now();
			lastVisibleAt = Math.max(lastVisibleAt, stamp);
			const hidden = hiddenAt;
			hiddenAt = null;
			if (hidden === null || !enabled()) return false;
			if (stamp - hidden <= graceMs) return false;
			setLocked(true);
			return true;
		},
		async unlock() {
			if (!locked) return true;
			// The setting can be removed out from under a raised overlay.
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
	try {
		window.addEventListener(APP_LOCK_EVENT, () => {
			// Switching the setting off must also drop a lock that is already
			// up, otherwise the next enable would show a stale overlay.
			if (!getAppLockEnabled()) controller?.release();
		});
	} catch {
		/* non-DOM: no-op */
	}
	return controller;
}

/** Live lock state for the overlay. */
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
