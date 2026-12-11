/**
 * What survives an app reset. The tour has its own "Restart onboarding
 * session" control, so wiping data must not force everyone through it again.
 */
export const ONBOARDING_PREFIX = "mpesa-analyzer.onboarding.";

/**
 * Settings → Reset app: remove the app's stored settings and keys, leaving
 * the onboarding progress alone. Other apps'/extensions' keys are untouched.
 */
export function removeAppStorage(): void {
	const doomed: string[] = [];
	for (let i = 0; i < localStorage.length; i += 1) {
		const key = localStorage.key(i);
		if (!key || key.startsWith(ONBOARDING_PREFIX)) continue;
		if (key.startsWith("mpesa-analyzer.") || key === "theme") {
			doomed.push(key);
		}
	}
	for (const key of doomed) localStorage.removeItem(key);
}

/**
 * Debug `reset` command: wipe the whole WebView storage, but carry the
 * onboarding progress across so the tour does not replay after a reset.
 */
export function clearAllExceptOnboarding(): void {
	const kept: Array<[string, string]> = [];
	for (let i = 0; i < localStorage.length; i += 1) {
		const key = localStorage.key(i);
		if (!key || !key.startsWith(ONBOARDING_PREFIX)) continue;
		const value = localStorage.getItem(key);
		if (value !== null) kept.push([key, value]);
	}
	localStorage.clear();
	for (const [key, value] of kept) localStorage.setItem(key, value);
}
