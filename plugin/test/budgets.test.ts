// Policy 0.11.0: per-model rate budgets, picked from the model each request goes to, with routing on
// or off; and the routing-off path that configurations A and B run on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRouter, type Command, type CoreEvent, type StepResult } from "../src/core/router.ts";
import { memoryBudget, WINDOW_MS } from "../src/core/rate-budget.ts";
import { POLICY, PIN, PRICES, ULTRA, LIGHTNING, START, noSleep } from "./helpers.ts";

const FLASH = ULTRA; // helpers' top model: gemini-3.5-flash-lite
const all = (out: StepResult[]) => out.flatMap((s) => s.records);
const commands = (out: StepResult[]): Command[] => out.flatMap((s) => s.commands);
const waitOf = (s: StepResult) => {
	const w = s.commands.find((c) => c.type === "wait");
	return w && w.type === "wait" ? w.ms : 0;
};

test("routing off, configuration A on Gemini: requests are held to Flash-Lite's 12 a minute, not NVIDIA's 30", async () => {
	const shared = memoryBudget();
	const flash = memoryBudget();
	const r = createRouter({ policyText: POLICY, fallbackPinned: PIN, sleep: noSleep, routing: false, budget: shared, budgetFor: (n) => (n === "flash" ? flash : memoryBudget()) });
	for (const e of START) await r.handle(e);
	// Gemini's payload names no model: Pi's current model (target) picks the budget.
	const waits: number[] = [];
	for (let i = 0; i < 13; i++) waits.push(waitOf(await r.handle({ type: "before_request", now: 0, sent: { model: null, thinking: null }, target: FLASH })));
	assert.deepEqual(waits.slice(0, 12), Array(12).fill(0));
	assert.equal(waits[12], WINDOW_MS);
	assert.equal((await shared.reserve(0, 30)).inWindow, 0); // NVIDIA's budget untouched
});

test("routing off, configuration A on Gemini: prompts are held to 200,000 tokens a minute", async () => {
	const r = createRouter({ policyText: POLICY, fallbackPinned: PIN, sleep: noSleep, routing: false });
	for (const e of START) await r.handle(e);
	const big = { input: 50_000, output: 1_000, cacheRead: 0, cacheWrite: 0 };
	const waits: number[] = [];
	let rec: Record<string, unknown> | undefined;
	for (let i = 0; i < 5; i++) {
		const now = i * 1_000;
		const s = await r.handle({ type: "before_request", now, sent: { model: null, thinking: null }, target: FLASH, promptChars: 200_000 });
		waits.push(waitOf(s));
		if (s.records[0]?.type === "rate_wait") rec = s.records[0];
		await r.handle({ type: "turn_end", now: now + 500, respondedAt: now + 500, served: { provider: "google", id: FLASH }, usage: big, stopReason: "toolUse", tools: [] });
	}
	// 50,000 (payload ÷ 4) then 51,000 each: 50,000 + 3 × 51,000 = 203,000 > 200,000, so the 4th waits
	// for the first to leave the window.
	assert.deepEqual(waits.slice(0, 3), [0, 0, 0]);
	assert.ok(waits[3] > 0);
	assert.equal(rec?.budget, "flash");
	assert.equal(rec?.tpm, 200_000);
	assert.equal(rec?.provider, "google");
});

test("a Gemini 429 with routing off holds Flash-Lite's budget only", async () => {
	const shared = memoryBudget();
	const flash = memoryBudget();
	const r = createRouter({ policyText: POLICY, fallbackPinned: PIN, sleep: noSleep, routing: false, budget: shared, budgetFor: () => flash });
	for (const e of START) await r.handle(e);
	await r.handle({ type: "before_request", now: 0, sent: { model: null, thinking: null }, target: FLASH });
	const limited = await r.handle({ type: "provider_response", now: 100, status: 429, retryAfterMs: 5_000 });
	assert.equal(limited.records[0].provider, "google");
	assert.equal(limited.records[0].budget, "flash");
	assert.ok((await flash.reserve(200, 100)).waitMs >= 4_800);
	assert.equal((await shared.reserve(200, 30)).waitMs, 0);
});

test("routing off, configuration B on Lightning: the 0.10.0 behaviour — 30 a minute shared, no token limit, no rewrite, no switch, no fallback, no decision", async () => {
	const shared = memoryBudget();
	const r = createRouter({ policyText: POLICY, fallbackPinned: PIN, sleep: noSleep, prices: PRICES, routing: false, budget: shared });
	const out: StepResult[] = [];
	const feed = async (e: CoreEvent) => out.push(await r.handle(e));
	for (const e of START) await feed(e);
	const usage = { input: 90_000, output: 500, cacheRead: 0, cacheWrite: 0 }; // large: no token limit on NVIDIA
	const served = { provider: "nvidia", id: LIGHTNING };
	// 30 requests in one minute go straight through; the 31st waits for the window.
	const waits: number[] = [];
	for (let i = 0; i < 31; i++) {
		const s = await r.handle({ type: "before_request", now: i, sent: { model: LIGHTNING, thinking: true }, target: LIGHTNING, promptChars: 400_000 });
		out.push(s);
		waits.push(waitOf(s));
		await feed({ type: "turn_end", now: i + 1, respondedAt: i + 1, served, usage, stopReason: "toolUse", tools: [{ tool: "edit", isError: false }] });
	}
	assert.deepEqual(waits.slice(0, 30), Array(30).fill(0));
	assert.ok(waits[30] > 0);
	// Refusals for longer than retry_minutes: a rate back-off, but no fallback and no model change.
	for (const now of [100_000, 200_000, 300_000]) {
		await feed({ type: "before_request", now, sent: { model: LIGHTNING, thinking: true }, target: LIGHTNING });
		await feed({ type: "provider_response", now: now + 10, status: 429, retryAfterMs: null });
		await feed({ type: "turn_end", now: now + 20, served, usage: null, stopReason: "error", errorMessage: "429", tools: [] });
	}
	await feed({ type: "compaction", now: 400_000, reason: "threshold", tokensBefore: 100_000 });
	await feed({ type: "agent_end", now: 500_000 });
	// Only waits: no set_model, no set_thinking, no signature placeholder.
	assert.ok(commands(out).every((c) => c.type === "wait"), JSON.stringify(commands(out).filter((c) => c.type !== "wait")));
	const types = new Set(all(out).map((x) => x.type));
	for (const t of ["decision", "fallback", "floor", "breach", "compaction"]) assert.ok(!types.has(t), t);
	assert.ok(all(out).every((x) => x.type !== "rate_wait" || (x.tpm === undefined && x.budget === undefined)));
	assert.equal(all(out).find((x) => x.type === "receipt")?.calls, 31);
});
