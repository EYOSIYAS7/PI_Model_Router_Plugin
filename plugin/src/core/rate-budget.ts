// Rate budget (ticket 08). Part of the routing core: no Pi imports, no file access.
// A sliding one-minute window of send times: a request may go when fewer than `rpm` requests were
// sent in the minute before it. Every process of a run (the session, the judge, sub-tasks) draws
// from one budget per API key, so together they stay under the provider's limit. The core uses the
// in-memory budget below unless the adapter passes the file-backed one (src/rate-file.ts).

export interface Slot {
	/** Wait this long before sending. */
	waitMs: number;
	/** Requests already reserved in the minute before this one's send time. */
	inWindow: number;
	/** Part of the wait comes from a 429 back-off, until this time (ms). */
	blockedUntil: number | null;
	/** With a token limit: prompt tokens already reserved in the minute before this one's send time. */
	tokensInWindow?: number;
}

/** A tokens-per-minute limit (Gemini's free tier counts input tokens, cached ones included). */
export interface TokenLimit {
	/** This request's prompt tokens, estimated. */
	tokens: number;
	perMinute: number;
}

export interface RateBudget {
	/** Reserve a send slot for a request wanted at `now`. */
	reserve(now: number, rpm: number, tokens?: TokenLimit): Promise<Slot>;
	/** After a 429: no request from anyone sharing the budget before `until`. */
	blockUntil(until: number): Promise<void>;
}

/** The state a budget keeps, in memory or in its file. */
export interface BudgetState {
	/** Send times reserved in the last minute or later, sorted. */
	times: number[];
	blockedUntil: number;
	/** Prompt tokens reserved with each send time (same order); 0 where none were given. */
	tokens?: number[];
}

export const WINDOW_MS = 60_000;

/** One reservation against a state; mutates it. Shared by both budgets so they behave the same. */
export function reserveIn(state: BudgetState, now: number, rpm: number, limit?: TokenLimit): Slot {
	const blocked = state.blockedUntil > now ? state.blockedUntil : null;
	const earliest = Math.max(now, state.blockedUntil);
	// Send times with their tokens, oldest first; a file written before tokens were kept has none.
	let entries = state.times.map((t, i) => ({ t, n: state.tokens?.[i] ?? 0 }));
	entries = entries.filter((e) => e.t > earliest - WINDOW_MS).sort((a, b) => a.t - b.t);
	// First come, first served: never ahead of a slot already reserved, so the times stay in order
	// and the only window to check is the one ending at the new slot.
	let at = Math.max(earliest, entries.at(-1)?.t ?? earliest);
	// The window before `at` is full: go when the rpm-th newest reservation leaves it.
	if (entries.length >= rpm) at = Math.max(at, entries[entries.length - rpm].t + WINDOW_MS);
	// Tokens: go when enough of the oldest reservations have left the window for this one to fit.
	// A request larger than the whole limit goes alone, once the window is empty. Moving later only
	// empties the window further, so the request count still holds.
	const want = limit ? Math.min(limit.tokens, limit.perMinute) : 0;
	if (limit) {
		const inWin = entries.filter((e) => e.t > at - WINDOW_MS);
		let sum = inWin.reduce((a, e) => a + e.n, 0);
		for (const e of inWin) {
			if (sum + want <= limit.perMinute) break;
			sum -= e.n;
			at = Math.max(at, e.t + WINDOW_MS);
		}
	}
	const window = entries.filter((e) => e.t > at - WINDOW_MS);
	entries.push({ t: at, n: want });
	state.times = entries.map((e) => e.t);
	state.tokens = entries.map((e) => e.n);
	return {
		waitMs: at - now,
		inWindow: window.length,
		blockedUntil: blocked,
		...(limit ? { tokensInWindow: window.reduce((a, e) => a + e.n, 0) } : {}),
	};
}

export function memoryBudget(): RateBudget {
	const state: BudgetState = { times: [], blockedUntil: 0 };
	return {
		async reserve(now, rpm, tokens) {
			return reserveIn(state, now, rpm, tokens);
		},
		async blockUntil(until) {
			state.blockedUntil = Math.max(state.blockedUntil, until);
		},
	};
}

/**
 * Back-off after the n-th 429 in a row: the provider's Retry-After if it gave one, otherwise
 * 10 s, 20 s, 40 s, then 60 s. Pi's own retry (3 tries, 2/4/8 s) waits on top of it, so three tries
 * span more than a minute: the provider's window has turned over by the last one.
 */
export function backoffMs(attempt: number, retryAfterMs: number | null): number {
	if (retryAfterMs !== null && retryAfterMs > 0) return Math.min(retryAfterMs, WINDOW_MS);
	return Math.min(WINDOW_MS, 10_000 * 2 ** (attempt - 1));
}
