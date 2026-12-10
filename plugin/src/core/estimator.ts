// Switch-cost estimator. Part of the routing core: no Pi imports.
// Every figure is a list-price estimate in USD (prices.json); the NVIDIA trial itself charges $0.
//
//   stay   = expected cached × cache-read price + (prefix − expected cached) × input price + expected output × output price
//   switch = prefix × new model's input price × write premium + expected output × new model's output price
//
// Expected cached tokens follow the block sizes observed on 2026-12-08 (Lightning 2,112, Ultra 2,192):
// ⌊previous prompt tokens on this model ÷ B⌋ × B, and 0 when the model is cold for this session.

export interface Price {
	/** USD per million tokens. */
	input: number;
	output: number;
	cacheRead: number;
	writePremium: number;
	source?: string;
	date?: string;
}

export type PriceTable = Record<string, Price>;

/** What the session knows about one model's cache. */
export interface ModelCacheState {
	/** Prompt tokens (uncached + cached) of the last call served by this model; null if none yet. */
	lastPromptTokens: number | null;
	/** When that call ended (ms). */
	lastCallAt: number | null;
	/** A compaction happened after that call: the prefix it cached is gone. */
	compactedSince: boolean;
	/** Mean output tokens per call on this model so far; null if none yet. */
	meanOutput: number | null;
}

export type ColdReason = "no-call-yet" | "compaction" | "idle" | null;

export function coldReason(s: ModelCacheState | undefined, now: number, lifetimeMs: number): ColdReason {
	if (!s || s.lastPromptTokens === null || s.lastCallAt === null) return "no-call-yet";
	if (s.compactedSince) return "compaction";
	if (now - s.lastCallAt > lifetimeMs) return "idle";
	return null;
}

export function expectedCached(s: ModelCacheState | undefined, block: number, now: number, lifetimeMs: number): number {
	if (coldReason(s, now, lifetimeMs) !== null) return 0;
	return Math.floor((s as ModelCacheState).lastPromptTokens! / block) * block;
}

const perToken = (usdPerMillion: number) => usdPerMillion / 1e6;

export interface StayEstimate {
	model: string;
	prefixTokens: number;
	expectedCached: number;
	expectedOutput: number;
	cold: ColdReason;
	usd: number;
}

export interface SwitchEstimate {
	model: string;
	prefixTokens: number;
	expectedOutput: number;
	usd: number;
}

export function estimateStay(
	model: string,
	price: Price,
	prefix: number,
	cached: number,
	output: number,
	cold: ColdReason,
): StayEstimate {
	const c = Math.min(cached, prefix);
	const usd = c * perToken(price.cacheRead) + (prefix - c) * perToken(price.input) + output * perToken(price.output);
	return { model, prefixTokens: prefix, expectedCached: c, expectedOutput: output, cold, usd };
}

export function estimateSwitch(model: string, price: Price, prefix: number, output: number): SwitchEstimate {
	const usd = prefix * perToken(price.input) * price.writePremium + output * perToken(price.output);
	return { model, prefixTokens: prefix, expectedOutput: output, usd };
}

/**
 * Does a switch pay back within `horizon` calls? Compare `horizon` calls staying warm on the
 * current model with one cold call on the new model plus `horizon − 1` warm ones (the new model
 * caches the prefix in blocks from its second call, as in the experiment).
 */
export function paysBack(
	stay: StayEstimate,
	sw: SwitchEstimate,
	newPrice: Price,
	newBlock: number,
	horizon: number,
): { pays: boolean; stayTotal: number; switchTotal: number } {
	const warmNew = estimateStay(sw.model, newPrice, sw.prefixTokens, Math.floor(sw.prefixTokens / newBlock) * newBlock, sw.expectedOutput, null);
	const stayTotal = stay.usd * horizon;
	const switchTotal = sw.usd + warmNew.usd * (horizon - 1);
	return { pays: switchTotal <= stayTotal, stayTotal, switchTotal };
}
