import type * as parser from "../../bindings/mpesa-analyzer/internal/parser/models";

export interface FeeSample {
	amountCents: number;
	feeCents: number;
}

export function isFeeDescription(description: string): boolean {
	return description.includes("Charge");
}

export function feeSamples(
	txs: readonly parser.Transaction[],
): FeeSample[] {
	const byMinute = new Map<string, parser.Transaction[]>();
	for (const tx of txs) {
		const key = tx.date.slice(0, 16);
		const bucket = byMinute.get(key);
		if (bucket) bucket.push(tx);
		else byMinute.set(key, [tx]);
	}

	const newestFirst = [...txs].sort((a, b) =>
		a.date < b.date ? 1 : a.date > b.date ? -1 : 0,
	);
	const byAmount = new Map<number, number>();
	for (const tx of newestFirst) {
		if (tx.amount >= 0 || !isFeeDescription(tx.description)) continue;
		const parent = (byMinute.get(tx.date.slice(0, 16)) ?? []).find(
			(candidate) =>
				candidate.id !== tx.id &&
				candidate.amount < 0 &&
				!isFeeDescription(candidate.description),
		);
		if (!parent) continue;
		const amountCents = Math.abs(parent.amount);
		if (!byAmount.has(amountCents)) {
			byAmount.set(amountCents, Math.abs(tx.amount));
		}
	}

	return [...byAmount.entries()]
		.map(([amountCents, feeCents]) => ({ amountCents, feeCents }))
		.sort((a, b) => a.amountCents - b.amountCents);
}

export function estimateFeeCents(
	samples: readonly FeeSample[],
	amountCents: number,
): number | null {
	if (samples.length === 0 || amountCents <= 0) return null;
	let best: FeeSample | null = null;
	for (const sample of samples) {
		if (sample.amountCents === amountCents) return sample.feeCents;
		if (sample.amountCents < amountCents) best = sample;
	}
	return (best ?? samples[0]).feeCents;
}
