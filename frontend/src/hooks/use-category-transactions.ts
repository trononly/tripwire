import { useEffect, useMemo, useState } from "react";

import { ActivateStatement } from "../../bindings/mpesa-analyzer/parseservice";
import type * as parser from "../../bindings/mpesa-analyzer/internal/parser/models";
import type * as store from "../../bindings/mpesa-analyzer/internal/store/models";
import type { DataMode } from "@/lib/data-mode";
import { mergeSmsWallets } from "@/lib/sms-wallets";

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

	const smsIds = useMemo(
		() =>
			statements
				.filter((s) => s.source === "sms")
				.map((s) => s.id),
		[statements],
	);
	const signature = statements
		.filter((s) => s.source === "sms")
		.map((s) => `${s.txCount}:${s.importedAt}`)
		.join("|");

	useEffect(() => {
		if (mode !== "sms") {
			setAllSms(null);
			return;
		}
		if (smsIds.length === 0) {
			setAllSms([]);
			return;
		}
		let cancelled = false;
		Promise.all(smsIds.map((id) => ActivateStatement(id).catch(() => null))).then(
			(records) => {
				if (cancelled) return;
				setAllSms(mergeSmsWallets(records.map((record) => record ?? [])));
			},
		);
		return () => {
			cancelled = true;
		};
	}, [mode, smsIds, signature]);

	const transactions =
		mode === "sms" ? (allSms ?? activeTransactions) : activeTransactions;
	return {
		transactions,
		scopeLabel: mode === "sms" ? "All SIM wallets" : "Active statement",
	};
}
