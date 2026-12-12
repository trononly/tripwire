import { ONBOARDING_PREFIX } from "@/lib/onboarding-state";

export { ONBOARDING_PREFIX };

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
