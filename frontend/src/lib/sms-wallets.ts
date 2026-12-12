import type * as parser from "../../bindings/mpesa-analyzer/internal/parser/models";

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
