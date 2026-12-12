// Ticket 08: one rate budget shared by every process on the key, and 429 back-off with a retry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync, utimesSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createRouter, type CoreEvent, type StepResult } from "../src/core/router.ts";
import { backoffMs, memoryBudget, WINDOW_MS } from "../src/core/rate-budget.ts";
import { fileBudget, STALE_LOCK_MS } from "../src/rate-file.ts";
import { POLICY, START_TOP_POLICY, PIN, PRICES, ULTRA, START, noSleep, decisions } from "./helpers.ts";

const run = promisify(execFile);
const DRAW = new URL("./fixtures/draw.ts", import.meta.url).pathname;
const T0 = 1_800_000_000_000;
const tmp = () => join(mkdtempSync(join(tmpdir(), "router-rate-")), "rate-budget-nvidia.json");

async function draw(file: string, count: number, now = T0, rpm = 30): Promise<number[]> {
	const { stdout } = await run(process.execPath, [DRAW, file, String(count), String(now), String(rpm)]);
	return JSON.parse(stdout);
}

/** No 60-second window holds more than rpm send times. */
function withinRpm(times: number[], rpm: number): boolean {
	const t = [...times].sort((a, b) => a - b);
	for (let i = 0; i + rpm < t.length; i++) if (t[i + rpm] - t[i] < WINDOW_MS) return false;
	return true;
}

test("two processes drawing from one budget file together stay within the rpm", async () => {
	const file = tmp();
	const [a, b] = await Promise.all([draw(file, 25), draw(file, 25)]);
	const all = [...a, ...b];
	assert.equal(all.length, 50);
	assert.ok(withinRpm(all, 30));
	// 30 go at once, the other 20 a minute later: none lost, none double-counted.
	assert.equal(all.filter((t) => t === T0).length, 30);
	assert.equal(all.filter((t) => t === T0 + WINDOW_MS).length, 20);
});

test("a process that exits mid-minute leaves its reservations in the file; a stale lock is broken", async () => {
	const file = tmp();
	assert.equal((await draw(file, 20)).length, 20); // exits with 20 of 30 used
	// A lock left behind by a process that died while holding it.
	writeFileSync(`${file}.lock`, "");
	const old = (Date.now() - STALE_LOCK_MS - 1000) / 1000;
	utimesSync(`${file}.lock`, old, old);
	const later = await draw(file, 15, T0 + 5_000);
	assert.equal(later.filter((t) => t === T0 + 5_000).length, 10);
	assert.equal(later.filter((t) => t === T0 + WINDOW_MS).length, 5);
	assert.equal(existsSync(`${file}.lock`), false);
});

test("back-off after a 429: Retry-After if given, else 10, 20, 40, then 60 s", () => {
	assert.deepEqual([1, 2, 3, 4, 5].map((n) => backoffMs(n, null)), [10_000, 20_000, 40_000, 60_000, 60_000]);
	assert.equal(backoffMs(1, 7_000), 7_000);
	assert.equal(backoffMs(1, 600_000), 60_000);
});

const all = (out: StepResult[]) => out.flatMap((s) => s.records);

test("a 429 leads to a shared back-off and a retry, recorded in the trace; the retry keeps the decision", async () => {
	// On the top model (START_TOP_POLICY: Flash-Lite from call 1), whose refusals are retried on it.
	const budget = memoryBudget();
	const r = createRouter({ policyText: START_TOP_POLICY, fallbackPinned: PIN, sleep: noSleep, prices: PRICES, budgetFor: () => budget });
	const usage = { input: 1000, output: 50, cacheRead: 0, cacheWrite: 0 };
	const served = { provider: "google", id: ULTRA };
	const events: CoreEvent[] = [
		...START,
		{ type: "before_request", now: 1_000 },
		{ type: "provider_response", now: 1_500, status: 429, retryAfterMs: null },
		{ type: "turn_end", now: 1_600, served, usage: null, stopReason: "error", errorMessage: "429 Too Many Requests", tools: [] },
		{ type: "before_request", now: 3_600 }, // Pi's retry, 2 s later
		{ type: "provider_response", now: 12_000, status: 200 },
		{ type: "turn_end", now: 13_000, respondedAt: 13_000, served, usage, stopReason: "toolUse", tools: [] },
		{ type: "agent_end", now: 14_000 },
	];
	const out: StepResult[] = [];
	for (const e of events) out.push(await r.handle(e));

	const limited = out[3].records[0];
	assert.equal(limited.type, "rate_limited");
	assert.equal(limited.backoffMs, 10_000);
	assert.equal(limited.inARow, 1);
	assert.deepEqual(out[4].records, [
		{ type: "call_failed", ts: new Date(1_600).toISOString(), call: 1, decision: "d1", served: ULTRA, error: "429 Too Many Requests" },
	]);
	// The retry waits until the back-off ends (1.5 s + 10 s), and says why.
	assert.deepEqual(out[5].commands.filter((c) => c.type !== "sign_tool_calls"), [{ type: "wait", ms: 11_500 - 3_600 }]);
	assert.equal(out[5].records[0].backoffUntil, new Date(11_500).toISOString());
	// One call, one decision: the failed attempt is not a call, and the task goes on.
	const d = decisions(out);
	assert.deepEqual(
		d.map((x) => [x.id, x.call, x.served]),
		[["d1", 1, ULTRA]],
	);
	const receipt = all(out).find((x) => x.type === "receipt")!;
	assert.equal(receipt.calls, 1);
});

test("a 429 seen by one process holds the requests of every process on the same budget", async () => {
	const budget = memoryBudget();
	const parent = createRouter({ policyText: POLICY, fallbackPinned: PIN, sleep: noSleep, budget });
	const child = createRouter({ policyText: POLICY, fallbackPinned: PIN, sleep: noSleep, budget, routing: false });
	await parent.handle({ type: "provider_response", now: 0, status: 429, retryAfterMs: 5_000 });
	const held = await child.handle({ type: "before_request", now: 1_000 });
	assert.deepEqual(held.commands, [{ type: "wait", ms: 4_000 }]);
	// And their requests count against one window: 30 between them.
	const shared = memoryBudget();
	const a = createRouter({ policyText: POLICY, fallbackPinned: PIN, sleep: noSleep, budget: shared });
	const b = createRouter({ policyText: POLICY, fallbackPinned: PIN, sleep: noSleep, budget: shared });
	for (let i = 0; i < 15; i++) {
		assert.deepEqual((await a.handle({ type: "before_request", now: 0 })).commands, []);
		assert.deepEqual((await b.handle({ type: "before_request", now: 0 })).commands, []);
	}
	assert.deepEqual((await b.handle({ type: "before_request", now: 0 })).commands, [{ type: "wait", ms: WINDOW_MS }]);
});
