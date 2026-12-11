import type * as parser from "../../bindings/mpesa-analyzer/internal/parser/models";

/**
 * Merge the per-SIM SMS wallets into one dataset for category usage and
 * budgets. A user category and its monthly cap are one global thing, so the
 * cap has to see every wallet on the phone. Receipt IDs are unique; older
 * SMS snapshots and legacy slot/sub-key duplicates can overlap, so the merge
 * is by transaction id and newest first.
 */
export function mergeSmsWallets(
	records: ReadonlyArray<readonly parser.Transaction[]>,
): parser.Transaction[] {
	const seen = new Set<string>();
	const merged: parser.Transaction[] = [];
	for (const record of records) {
		for (const tx of record) {
			if (!tx.id || seen.has(tx.id)) continue;
			seen.add(tx.id);
			merged.push(tx);
		}
	}
	return merged.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
