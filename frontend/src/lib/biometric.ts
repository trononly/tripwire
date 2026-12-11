import { Events } from "@wailsio/runtime";

import { isAndroidBridge } from "@/lib/sms-bridge";

/**
 * Show the phone's biometric/device-credential prompt. Resolves true only
 * after a successful authentication. Desktop and bridges without the native
 * prompt resolve true so the caller keeps its normal behaviour.
 */
export function authenticateWithBiometrics(reason: string): Promise<boolean> {
	if (!isAndroidBridge() || !window.wails?.authenticate) {
		return Promise.resolve(true);
	}
	return new Promise((resolve) => {
		let settled = false;
		let timer = 0;
		const finish = (ok: boolean) => {
			if (settled) return;
			settled = true;
			window.clearTimeout(timer);
			off();
			resolve(ok);
		};
		const off = Events.Once("common:biometric", (ev) => {
			const data = ev.data as { ok?: boolean } | null;
			finish(Boolean(data?.ok));
		});
		timer = window.setTimeout(() => finish(false), 60_000);
		window.wails?.authenticate?.(reason);
	});
}
