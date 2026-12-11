import { Events } from "@wailsio/runtime";

import { isAndroidBridge } from "@/lib/sms-bridge";

/** Outcome of one biometric/device-credential prompt. */
export interface BiometricAuthResult {
	ok: boolean;
	/** Native failure reason, e.g. "no biometrics or device credential enrolled". */
	error?: string;
}

/**
 * Show the phone's biometric/device-credential prompt and report the reason
 * along with the result. Desktop and bridges without the native prompt
 * resolve ok so the caller keeps its normal behaviour.
 */
export function requestBiometricAuth(reason: string): Promise<BiometricAuthResult> {
	if (!isAndroidBridge() || !window.wails?.authenticate) {
		return Promise.resolve({ ok: true });
	}
	return new Promise((resolve) => {
		let settled = false;
		let timer = 0;
		const finish = (result: BiometricAuthResult) => {
			if (settled) return;
			settled = true;
			window.clearTimeout(timer);
			off();
			resolve(result);
		};
		const off = Events.Once("common:biometric", (ev) => {
			const data = ev.data as { ok?: boolean; error?: string } | null;
			finish({ ok: Boolean(data?.ok), error: data?.error });
		});
		timer = window.setTimeout(
			() => finish({ ok: false, error: "timeout" }),
			60_000,
		);
		window.wails?.authenticate?.(reason);
	});
}

/**
 * Show the phone's biometric/device-credential prompt. Resolves true only
 * after a successful authentication.
 */
export function authenticateWithBiometrics(reason: string): Promise<boolean> {
	return requestBiometricAuth(reason).then((result) => result.ok);
}
