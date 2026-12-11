// File-backed rate budget (ticket 08): one JSON file per API key in the run directory, shared by
// every Pi process of the run. Each reservation takes a lock file (exclusive create), reads the
// state, reserves, writes it back atomically (temporary file, then rename) and drops the lock.
// The lock is held for a few milliseconds; one left behind by a process that died is broken after
// STALE_LOCK_MS. A process that exits mid-minute loses nothing: its reservations are in the file.
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { reserveIn, type BudgetState, type RateBudget } from "./core/rate-budget.ts";

export const STALE_LOCK_MS = 2_000;
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function fileBudget(file: string): RateBudget {
	const lock = `${file}.lock`;
	mkdirSync(dirname(file), { recursive: true });

	async function withLock<T>(fn: (s: BudgetState) => T): Promise<T> {
		for (;;) {
			try {
				closeSync(openSync(lock, "wx"));
				break;
			} catch (e: any) {
				if (e.code !== "EEXIST") throw e;
				try {
					if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS) unlinkSync(lock);
				} catch {
					// gone already: try again
				}
				await pause(2 + Math.random() * 8);
			}
		}
		try {
			let state: BudgetState = { times: [], blockedUntil: 0 };
			try {
				const raw = JSON.parse(readFileSync(file, "utf8"));
				if (Array.isArray(raw.times)) {
					state = { times: raw.times, blockedUntil: Number(raw.blockedUntil) || 0 };
					if (Array.isArray(raw.tokens) && raw.tokens.length === raw.times.length) state.tokens = raw.tokens;
				}
			} catch {
				// no file yet (or unreadable): start empty
			}
			const out = fn(state);
			const tmp = `${file}.${process.pid}.tmp`;
			writeFileSync(tmp, JSON.stringify(state));
			renameSync(tmp, file);
			return out;
		} finally {
			try {
				unlinkSync(lock);
			} catch {
				// broken as stale by another process: nothing to do
			}
		}
	}

	return {
		reserve: (now, rpm, tokens) => withLock((s) => reserveIn(s, now, rpm, tokens)),
		blockUntil: (until) =>
			withLock((s) => {
				s.blockedUntil = Math.max(s.blockedUntil, until);
			}),
	};
}
