import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, LockKeyhole } from "lucide-react";

import { Button } from "@/components/ui/button";
import { appLockController, useAppLock, useAppLockLifecycle, useLocked } from "@/lib/app-lock";
import { setPrivacyMode } from "@/lib/privacy-mode";

/**
 * Full-screen App lock. Rendered above the router, dialogs, the tour and the
 * bottom bar, so nothing behind it is readable or tappable - the lock is an
 * overlay, not a route, and there is no in-app path around it. A successful
 * unlock lifts Privacy Mode at the same time: the user just proved it is
 * them, so the figures should not stay veiled.
 */
export function AppLock() {
  const enabled = useAppLock();
  const locked = useLocked();
  useAppLockLifecycle();

  const [prompting, setPrompting] = useState(false);
  const promptingRef = useRef(false);
  // One automatic prompt per lock. A failed or cancelled attempt leaves the
  // overlay up; the button is the only way to ask again, so a dismissed
  // prompt does not keep reappearing over the app.
  const autoPrompted = useRef(false);

  const unlock = useCallback(async () => {
    if (promptingRef.current) return;
    promptingRef.current = true;
    setPrompting(true);
    try {
      const ok = await appLockController().unlock();
      if (ok) setPrivacyMode(false);
    } finally {
      promptingRef.current = false;
      setPrompting(false);
    }
  }, []);

  useEffect(() => {
    if (!locked) {
      // The next lock (resume after the grace period) earns its own prompt.
      autoPrompted.current = false;
      return;
    }
    if (!enabled || autoPrompted.current) return;
    autoPrompted.current = true;
    void unlock();
  }, [enabled, locked, unlock]);

  if (!enabled || !locked) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-lock-title"
      className="fixed inset-0 z-[1000] flex flex-col items-center justify-center gap-6 bg-background px-6 pt-[var(--safe-top,env(safe-area-inset-top))] pb-[var(--safe-bottom,env(safe-area-inset-bottom))] text-center"
    >
      <div className="flex size-16 items-center justify-center rounded-full border border-border bg-muted/40">
        <LockKeyhole className="size-7" aria-hidden />
      </div>
      <div className="max-w-xs space-y-1.5">
        <h2 id="app-lock-title" className="text-lg font-medium">
          Tripwire is locked
        </h2>
        <p className="text-sm text-muted-foreground">
          Use your fingerprint or screen lock to see your money.
        </p>
      </div>
      <Button
        onClick={() => void unlock()}
        disabled={prompting}
        className="min-w-40"
      >
        {prompting && <Loader2 className="size-4 animate-spin" aria-hidden />}
        Unlock
      </Button>
    </div>
  );
}
