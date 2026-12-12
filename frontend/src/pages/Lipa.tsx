import { useEffect, useRef, useState } from "react";
import { Events } from "@wailsio/runtime";
import { toast } from "sonner";
import { useLocation } from "react-router-dom";
import { ReceiptText, ShoppingCart } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AutomationInterruptedNotice, AutomationStatusLine } from "@/components/automation-gate";
import { Private } from "@/components/privacy";
import { useAutomationAvailable } from "@/hooks/use-automation-available";
import { isQuickEntryInFlight } from "@/lib/automation-status";
import AmountField from "@/components/amount-field";
import FavouriteStar from "@/components/favourite-star";
import FavouritesRow from "@/components/favourites-row";
import LipaFavouritesSheet from "@/components/lipa-favourites-sheet";
import { cn } from "@/lib/utils";
import { formatAmountInput, formatMoney } from "@/lib/format";
import {
  isActiveLipaFavourite,
  type LipaFavourite,
} from "@/lib/lipa-favourites";
import {
  buildPaybillScript,
  buildTillScript,
  isValidAccount,
  isValidAmount,
  isValidPaybill,
  isValidTill,
} from "@/lib/ussd-menus";
import {
  isAndroidBridge,
  openUssdAutomationSettings,
} from "@/lib/sms-bridge";
import { useQuickEntry } from "@/hooks/use-quick-entry";
import { PageHeader } from "@/components/page-header";
import { useLipaFavourites } from "@/hooks/use-lipa-favourites";
import { vibrateIfEnabled } from "@/lib/motion-settings";

type LipaTab = "paybill" | "till";
const TABS: { id: LipaTab; label: string; icon: typeof ReceiptText }[] = [
  { id: "paybill", label: "Paybill", icon: ReceiptText },
  { id: "till", label: "Buy Goods", icon: ShoppingCart },
];

/**
 * Lipa na M-PESA - Paybill (paybill + account + amount) / Buy Goods (till +
 * amount). The Pay menu preselects the tab with ?tab=paybill or ?tab=till.
 * simKey pins the dial to the active wallet's SIM so the phone does not
 * show its call-SIM chooser; null lets the native bridge pick a line.
 */
export default function Lipa({
  simKey,
  balanceCents,
}: {
  simKey?: string | null;
  balanceCents?: number | null;
}) {
  const location = useLocation();
  const paramTab = new URLSearchParams(location.search).get("tab");
  const [tab, setTab] = useState<LipaTab>(
    paramTab === "till" ? "till" : "paybill",
  );
  const [paybill, setPaybill] = useState("");
  const [account, setAccount] = useState("");
  const [till, setTill] = useState("");
  const [amount, setAmount] = useState("");
  const [touched, setTouched] = useState(false);
  const [favOpen, setFavOpen] = useState(false);
  const [favEditId, setFavEditId] = useState<string | null>(null);
  const startedAt = useRef(0);

  useEffect(() => {
    if (paramTab === "till" || paramTab === "paybill") setTab(paramTab);
  }, [location.key, location.search]);

  useEffect(() => {
    const onTransaction = () => {
      if (Date.now() - startedAt.current > 180_000) return;
      setPaybill("");
      setAccount("");
      setTill("");
      setAmount("");
      setTouched(false);
    };
    window.addEventListener("mpesa:transactions", onTransaction);
    return () => window.removeEventListener("mpesa:transactions", onTransaction);
  }, []);
  const auto = useAutomationAvailable();
  const qe = useQuickEntry();
  const fav = useLipaFavourites(tab);

  const paybillOk =
    isValidPaybill(paybill) && isValidAccount(account) && isValidAmount(amount);
  const tillOk = isValidTill(till) && isValidAmount(amount);
  const valid = tab === "paybill" ? paybillOk : tillOk;
  const busy = isQuickEntryInFlight(qe.status);
  const interrupted = qe.status === "interrupted" || qe.status === "aborted";

  const currentNumber = tab === "paybill" ? paybill : till;
  const currentAccount = tab === "paybill" ? account : "";
  const canSave =
    tab === "paybill"
      ? isValidPaybill(paybill) && isValidAccount(account)
      : isValidTill(till);
  const favouriteSaved = fav.favourites.some((f) =>
    isActiveLipaFavourite(f, tab, currentNumber, currentAccount),
  );

  function pickFavourite(f: LipaFavourite) {
    vibrateIfEnabled(8);
    if (f.kind === "till") {
      setTab("till");
      setTill(f.number);
      return;
    }
    setTab("paybill");
    setPaybill(f.number);
    setAccount(f.account);
  }

  function handleSend() {
    if (busy) return;
    setTouched(true);
    if (!valid) {
      toast.error("Fill in all fields correctly.");
      return;
    }
    const script =
      tab === "paybill"
        ? buildPaybillScript(paybill, account, amount)
        : buildTillScript(till, amount);
    if (!script) {
      toast.error("Invalid details.");
      return;
    }
    if (!isAndroidBridge()) {
      toast.info("Guided payments need the Android app.");
      return;
    }
    if (!auto.available) {
      auto.recheck();
      toast.error("Turn on M-Pesa automation first.", {
        action: { label: "Open settings", onClick: openUssdAutomationSettings },
      });
      return;
    }
    if (!auto.running) {
      auto.recheck();
      toast.error("Automation is enabled, but Android hasn't connected it yet.", {
        action: { label: "Open settings", onClick: openUssdAutomationSettings },
      });
      return;
    }
    // From here on a dial happens, so this is the first point that may
    // prompt for CALL_PHONE - nothing before it (FAB, form, panel) asks.
    Events.Once("common:ussd", (ev) => {
      const data = ev.data as { ok: boolean; error?: string };
      if (!data?.ok) {
        toast.error(
          data?.error === "call permission denied"
            ? "Call permission was denied."
            : data?.error === "automation disabled"
              ? "Automation was switched off."
              : data?.error === "sim access required"
                ? "Allow phone access in Settings so Tripwire can use your SIM."
                : data?.error === "sim selection required"
                  ? "Tripwire could not select your SIM. Allow phone access in Settings, then try again."
                  : "Could not start the transaction.",
        );
      }
    });
    startedAt.current = Date.now();
    qe.start(script, simKey);
  }

  return (
    <div className="mx-auto w-full max-w-xl space-y-5">
      <PageHeader title="Pay a bill" />

      <div
        className="grid grid-cols-2 gap-1 rounded-[10px] border bg-muted p-1"
        role="tablist"
      >
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={cn(
              "flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-sm font-medium transition-colors",
              tab === id
                ? "bg-card text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-4" />
            {label}
          </button>
        ))}
      </div>

      <FavouritesRow
        items={fav.favourites.map((f) => ({
          id: f.id,
          name: f.name,
          active: isActiveLipaFavourite(
            f,
            tab,
            currentNumber,
            currentAccount,
          ),
          onPick: () => pickFavourite(f),
          onEdit: () => {
            setFavEditId(f.id);
            setFavOpen(true);
          },
        }))}
        emptyTitle="Save your regular bills"
        emptyHint="Save a paybill or till for one-tap paying"
        onManage={() => setFavOpen(true)}
      />

      {tab === "paybill" ? (
        <>
          <div className="space-y-1.5">
            <label
              htmlFor="lipa-paybill"
              className="text-[13px] font-medium text-foreground"
            >
              Paybill number
            </label>
            <div className="relative">
              <Input
                id="lipa-paybill"
                inputMode="numeric"
                placeholder="123456"
                value={paybill}
                maxLength={7}
                onChange={(e) => setPaybill(e.target.value.replace(/\D/g, ""))}
                aria-invalid={touched && !isValidPaybill(paybill)}
                className="h-11 rounded-xl pr-11 text-lg font-semibold tracking-wide tabular-nums"
              />
              <FavouriteStar
                saved={favouriteSaved}
                disabled={!canSave || fav.loading}
                label="Save to favourites"
                onClick={() =>
                  void fav.add("", "paybill", paybill, account)
                }
              />
            </div>
            {touched && !isValidPaybill(paybill) && (
              <span className="text-xs text-destructive">
                Enter a valid paybill number (4-7 digits).
              </span>
            )}
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor="lipa-account"
              className="text-[13px] font-medium text-foreground"
            >
              Account number
            </label>
            <Input
              id="lipa-account"
              placeholder="Account name or number"
              value={account}
              maxLength={20}
              onChange={(e) => setAccount(e.target.value)}
              aria-invalid={touched && !isValidAccount(account)}
              className="h-11 rounded-xl text-base"
            />
            {touched && !isValidAccount(account) && (
              <span className="text-xs text-destructive">
                Enter an account name or number.
              </span>
            )}
          </div>
        </>
      ) : (
        <div className="space-y-1.5">
          <label
            htmlFor="lipa-till"
            className="text-[13px] font-medium text-foreground"
          >
            Till number
          </label>
          <div className="relative">
            <Input
              id="lipa-till"
              inputMode="numeric"
              placeholder="543210"
              value={till}
              maxLength={7}
              onChange={(e) => setTill(e.target.value.replace(/\D/g, ""))}
              aria-invalid={touched && !isValidTill(till)}
              className="h-11 rounded-xl pr-11 text-lg font-semibold tracking-wide tabular-nums"
            />
            <FavouriteStar
              saved={favouriteSaved}
              disabled={!canSave || fav.loading}
              label="Save to favourites"
              onClick={() => void fav.add("", "till", till, "")}
            />
          </div>
          {touched && !isValidTill(till) && (
            <span className="text-xs text-destructive">
              Enter a valid till number (5-7 digits).
            </span>
          )}
        </div>
      )}

      <AmountField
        id="lipa-amount"
        value={amount}
        onChange={setAmount}
        invalid={touched && !isValidAmount(amount)}
        error={
          touched && !isValidAmount(amount)
            ? "Enter an amount between 1 and 500,000."
            : undefined
        }
      />

      {balanceCents != null && (
        <Private label="Tap to reveal balance">
          <p className="text-[13px] text-muted-foreground">
            Balance{" "}
            <span className="font-medium text-foreground tabular-nums">
              {formatMoney(balanceCents)}
            </span>
          </p>
        </Private>
      )}

      {interrupted ? (
        <AutomationInterruptedNotice
          code={qe.code ?? undefined}
          onDismiss={qe.dismiss}
        />
      ) : null}

      <Button
        className="min-h-11 w-full rounded-xl bg-pay-bg text-[15px] font-semibold text-pay-ink hover:opacity-90"
        onClick={handleSend}
        disabled={busy}
      >
        {valid
          ? `Pay ${formatAmountInput(amount)}`
          : tab === "paybill"
            ? "Pay Bill"
            : "Buy Goods"}
      </Button>

      <AutomationStatusLine
        available={auto.available}
        running={auto.running}
        onRetry={auto.recheck}
      />

      <LipaFavouritesSheet
        open={favOpen}
        onOpenChange={(open) => {
          setFavOpen(open);
          if (!open) setFavEditId(null);
        }}
        kind={tab}
        favourites={fav.favourites}
        loading={fav.loading}
        autoEditId={favEditId}
        defaultNumber={currentNumber}
        defaultAccount={currentAccount}
        onAdd={fav.add}
        onRename={fav.rename}
        onRemove={fav.remove}
        onReorder={fav.reorder}
      />
    </div>
  );
}
