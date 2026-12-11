import { useEffect, useRef, useState } from "react";

import { ActivateStatement } from "../../bindings/mpesa-analyzer/parseservice";
import type * as parser from "../../bindings/mpesa-analyzer/internal/parser/models";
import type * as store from "../../bindings/mpesa-analyzer/internal/store/models";
import type { DataMode } from "@/lib/data-mode";
import { mergeSmsWallets } from "@/lib/sms-wallets";

/**
 * The dataset the Categories page and monthly caps should see.
 *
 * In SMS mode a phone may hold one wallet per SIM, but a category and its
 * cap are global: summing only the active wallet is why the page looked like
 * it was missing "SIM-specific" transactions. Load every SMS wallet and
 * merge them by receipt id, leaving the active SMS wallet (and the dashboard
 * balances) untouched. Statements mode keeps the active statement.
 */
export function useCategoryTransactions({
	mode,
	statements,
	activeTransactions,
}: {
	mode: DataMode;
	statements: store.StatementMeta[];
	activeTransactions: parser.Transaction[];
}) {
	const [allSms, setAllSms] = useState<parser.Transaction[] | null>(null);
	const [loading, setLoading] = useState(false);

	const smsRecords = statements.filter((s) => s.source === "sms");
	// The record ids and their contents change when an SMS refresh lands; a
	// stable effect key avoids chasing a fresh statements array every render.
	const signature = smsRecords
		.map((s) => `${s.id}:${s.txCount}:${s.importedAt}`)
		.join("|");
	const idsRef = useRef<string[]>([]);
	idsRef.current = smsRecords.map((s) => s.id);
	const activeRef = useRef(activeTransactions);
	activeRef.current = activeTransactions;

	useEffect(() => {
		if (mode !== "sms") {
			setAllSms(null);
			setLoading(false);
			return;
		}
		const ids = idsRef.current;
		if (ids.length === 0) {
			setAllSms([]);
			setLoading(false);
			return;
		}
		let cancelled = false;
		setLoading(true);
		Promise.all(ids.map((id) => ActivateStatement(id).catch(() => null)))
			.then((records) => {
				if (cancelled) return;
				setAllSms(
					mergeSmsWallets(records.map((record) => record ?? [])),
				);
				setLoading(false);
			})
			.catch(() => {
				if (cancelled) return;
				// A failed wallet load should not leave the page empty: fall
				// back to the active wallet the rest of the app is showing.
				setAllSms(activeRef.current);
				setLoading(false);
			});
		return () => {
			cancelled = true;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [mode, signature]);

	const transactions =
		mode === "sms" ? (allSms ?? activeTransactions) : activeTransactions;
	return {
		transactions,
		loading,
		scopeLabel: mode === "sms" ? "All SIM wallets" : "Active statement",
		walletCount: smsRecords.length,
	};
}
