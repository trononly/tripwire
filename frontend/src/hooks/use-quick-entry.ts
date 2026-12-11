import { useCallback, useEffect, useRef, useState } from "react";
import { Events } from "@wailsio/runtime";
import {
  startUssdQuickEntry,
  type UssdAutoEvent,
} from "@/lib/sms-bridge";
import {
  canStartQuickEntry,
  isInterruptionCode,
  isQuickEntryInFlight,
} from "@/lib/automation-status";
import type { QuickEntryScript } from "@/lib/ussd-menus";
import {
	clearPendingGuidedPayment,
	markPendingGuidedPayment,
} from "@/lib/pending-payment";

export type QuickEntryStatus =
  | "idle"
  | "starting"
  | "step"
  | "awaiting-pin"
  | "awaiting-confirm"
  | "complete"
  | "aborted"
  | "interrupted"
  | "waiting";

/**
 * Runs one guided USSD session: subscribes to the service's progress events,
 * dials via startUssdQuickEntry, and unsubscribes on terminal states and
 * unmount. The PIN is always entered manually in the phone dialog; the
 * payment itself is confirmed by the SMS receipt, never here.
 */
export function useQuickEntry() {
  const [status, setStatus] = useState<QuickEntryStatus>("idle");
  const [step, setStep] = useState(0);
  const [steps, setSteps] = useState(0);
  const [reason, setReason] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const offRef = useRef<(() => void) | null>(null);
  const startOffRef = useRef<(() => void) | null>(null);
  const floorRef = useRef(0);
  // Identifies the run every timer and listener belongs to. start() bumps it,
  // so a late callback from a finished run can recognise it is stale.
  const runRef = useRef(0);
  const statusRef = useRef<QuickEntryStatus>("idle");
  statusRef.current = status;
  // Synchronous guard: a double tap can land before React re-renders the
  // disabled button. It must never start a second USSD session.
  const activeRef = useRef(false);

  const cleanup = useCallback(() => {
    window.clearTimeout(floorRef.current);
    floorRef.current = 0;
    offRef.current?.();
    offRef.current = null;
    startOffRef.current?.();
    startOffRef.current = null;
  }, []);

  useEffect(() => cleanup, [cleanup]);

  const dismiss = useCallback(() => {
    activeRef.current = false;
    // Retire this run: a late progress event from the session the user just
    // dismissed must not reopen the notice or touch the next payment.
    runRef.current++;
    cleanup();
    setStatus("idle");
    setReason(null);
    setCode(null);
  }, [cleanup]);

  const start = useCallback(
    (script: QuickEntryScript, simKey?: string | null) => {
      if (!canStartQuickEntry(statusRef.current, activeRef.current)) return;
      activeRef.current = true;
      cleanup();
      // Every run gets its own generation: listeners and timers armed here
      // can never resolve a run that replaced them.
      const run = ++runRef.current;
      const isCurrent = () => runRef.current === run;
      setStatus("starting");
      setStep(0);
      setSteps(script.steps.length);
      setReason(null);
      setCode(null);
      // The receipt banner is only automatic for a payment this session
      // started; it stays valid for the SMS window in pending-payment.ts.
      markPendingGuidedPayment();
      // A failed dial (permission, automation off) must not leave the marker
      // armed for an unrelated spend in the next ten minutes, and must not
      // latch the button: a dial that never placed has no result coming.
      startOffRef.current = Events.Once("common:ussd", (ev) => {
        if (!isCurrent()) return;
        const data = ev.data as { ok?: boolean };
        if (data && data.ok === false) {
          clearPendingGuidedPayment();
          activeRef.current = false;
          cleanup();
          setStatus("interrupted");
          setCode("dial-failed");
          setReason("the phone did not place the call");
        }
      });
      offRef.current = Events.On("common:ussd-auto", (ev) => {
        if (!isCurrent()) return;
        const data = ev.data as UssdAutoEvent;
        if (!data || typeof data.state !== "string") return;
        switch (data.state) {
          case "step":
            setStatus("step");
            setStep(data.step ?? 0);
            if (data.steps) setSteps(data.steps);
            break;
          case "awaiting-pin":
            setStatus("awaiting-pin");
            break;
          case "awaiting-confirm":
            // Keep listening: the cancel happens after this prompt, and the
            // service stops watching here. Unsubscribing now is what left
            // the run latched forever.
            setStatus("awaiting-confirm");
            break;
          case "complete":
            activeRef.current = false;
            setStatus("complete");
            cleanup();
            break;
          case "aborted": {
            const abortCode = data.code ?? null;
            // The accessibility service lost the screen, not the payment, or
            // the dialog closed after the PIN and the SMS is still coming.
            // The user may still complete it, so do not claim an outcome or
            // clear the receipt marker. Release the buttons quietly and let
            // the SMS receipt (or the next run) settle it.
            if (
              abortCode === "accessibility-disconnected" ||
              abortCode === "accessibility-reconnected" ||
              abortCode === "receipt-pending"
            ) {
              activeRef.current = false;
              cleanup();
              setStatus("waiting");
              setCode(null);
              setReason(
                abortCode === "receipt-pending"
                  ? "waiting for the M-Pesa receipt"
                  : "automation lost the screen",
              );
              break;
            }
            const interrupted = isInterruptionCode(abortCode);
            activeRef.current = false;
            setStatus(interrupted ? "interrupted" : "aborted");
            setCode(abortCode);
            setReason(data.reason ?? "aborted");
            // A terminal USSD line is proof the request did not go through:
            // retire the receipt marker so an unrelated spend later cannot
            // pop it. Every other abort is still an unknown outcome; losing
            // the screen is not M-Pesa failing.
            if (
              abortCode === "payment-failed" ||
              abortCode === "payment-cancelled"
            ) {
              clearPendingGuidedPayment();
            }
            cleanup();
            break;
          }
        }
      });
      // Floor of last resort: Android never reports a cancel, so a run that
      // hears nothing for three minutes releases itself with the unknown
      // outcome instead of refusing the next payment forever.
      floorRef.current = window.setTimeout(() => {
        if (!isCurrent()) return;
        if (!isQuickEntryInFlight(statusRef.current)) return;
        activeRef.current = false;
        cleanup();
        setStatus("interrupted");
        setCode("outcome-unknown");
        setReason("no result after three minutes");
        // Silence is not proof the payment failed: keep the marker for the
        // receipt SMS and let the ten-minute window retire it.
      }, 190_000);
      startUssdQuickEntry(script, simKey);
    },
    [cleanup],
  );

  return { status, step, steps, reason, code, start, dismiss };
}
