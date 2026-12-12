// Ticket 09: the fallback chain. A refusal never drops work below its floor.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRouter, PLACEHOLDER_SIGNATURE, type Command, type CoreEvent, type Router, type StepResult } from "../src/core/router.ts";
import { loadPolicy, PolicyError } from "../src/core/policy.ts";
import { memoryBudget, reserveIn, WINDOW_MS } from "../src/core/rate-budget.ts";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const DRAW = new URL("./fixtures/draw.ts", import.meta.url).pathname;
const T0 = 1_800_000_000_000;
async function draw(file: string, count: number, tokens: number, tpm: number): Promise<number[]> {
	const { stdout } = await promisify(execFile)(process.execPath, [DRAW, file, String(count), String(T0), "30", String(tokens), String(tpm)]);
	return JSON.parse(stdout);
}
import { POLICY, START_TOP_POLICY, PIN, PRICES, ULTRA, LIGHTNING, noSleep, decisions } from "./helpers.ts";

// ULTRA (helpers) is the top model, Gemini 3.5 Flash-Lite; GEMINI is the fallback, 3.1 Flash-Lite.
const GEMINI = "gemini-3.1-flash-lite";
const google = (id: string) => id === GEMINI || id === ULTRA;
const usage = { input: 1000, output: 50, cacheRead: 0, cacheWrite: 0 };
const all = (out: StepResult[]) => out.flatMap((s) => s.records);
const commands = (out: StepResult[]): Command[] => out.flatMap((s) => s.commands);
const fallbacks = (out: StepResult[]) => all(out).filter((r) => r.type === "fallback");

function router(extra: Partial<Parameters<typeof createRouter>[0]> = {}): Router {
	// Tasks start on the top step here (START_TOP_POLICY): the chain, not where a task starts.
	return createRouter({ policyText: START_TOP_POLICY, fallbackPinned: PIN, sleep: noSleep, prices: PRICES, ...extra });
}

async function feed(r: Router, events: CoreEvent[]): Promise<StepResult[]> {
	const out: StepResult[] = [];
	for (const e of events) out.push(await r.handle(e));
	return out;
}

const ok = (now: number, served: string, tools: { tool: string; isError: boolean; path?: string }[] = []): CoreEvent[] => [
	{ type: "before_request", now: now - 500, sent: { model: served, thinking: null } },
	{ type: "provider_response", now: now - 100, status: 200 },
	{ type: "turn_end", now, respondedAt: now, served: { provider: google(served) ? "google" : "nvidia", id: served }, usage, stopReason: "toolUse", tools },
];

/** One refused attempt: the request, a 429, and Pi's failed turn_end. */
const refusedAttempt = (now: number, served: string): CoreEvent[] => [
	{ type: "before_request", now: now - 500, sent: { model: served, thinking: null } },
	{ type: "provider_response", now: now - 100, status: 429, retryAfterMs: null },
	{ type: "turn_end", now, served: { provider: google(served) ? "google" : "nvidia", id: served }, usage: null, stopReason: "error", errorMessage: "429 Too Many Requests", tools: [] },
];

test("Flash-Lite refused under a Flash·on floor: retried on it for two minutes, then the fallback (3.1); never Lightning", async () => {
	const r = router();
	const start = await feed(r, [
		{ type: "session_start", now: 0 },
		{ type: "task_start", now: 0, taskText: "Fix the rounding in payments/refund.py." },
	]);
	assert.ok(all(start).some((x) => x.type === "floor" && x.id === "floor-payments"));
	// Under two minutes of refusals: Pi retries Flash-Lite, the router commands nothing.
	const early = await feed(r, [...refusedAttempt(1_000, ULTRA), ...refusedAttempt(30_000, ULTRA), ...refusedAttempt(119_000, ULTRA)]);
	assert.deepEqual(commands(early).filter((c) => c.type !== "wait" && c.type !== "sign_tool_calls"), []);
	assert.deepEqual(fallbacks(early), []);
	assert.equal(all(early).filter((x) => x.type === "call_failed").length, 3);
	// Past two minutes (from the first refusal at 0.9 s): Gemini, model only, thinking untouched.
	const late = await feed(r, refusedAttempt(121_000, ULTRA));
	assert.deepEqual(late[2].commands, [{ type: "set_model", provider: "google", id: GEMINI }]);
	const [fb] = fallbacks(late);
	assert.equal(fb.action, "fallback");
	assert.deepEqual(fb.from, { step: "flash-on", model: ULTRA });
	assert.deepEqual(fb.to, { step: "fallback", model: GEMINI, countsAs: "flash-on" });
	assert.equal(fb.attempts, 4);
	assert.equal(fb.refusedForMs, 121_000 - 900);
	assert.match(String(fb.reason), /gemini-3\.5-flash-lite refused for 120 s \(4 attempts\)/);
	// The retry goes to Gemini, signed; the task goes on there for every later call.
	const rest = await feed(r, [...ok(125_000, GEMINI, [{ tool: "edit", isError: false, path: "payments/refund.py" }]), ...ok(130_000, GEMINI), ...ok(135_000, GEMINI)]);
	assert.ok(rest[0].commands.some((c) => c.type === "sign_tool_calls" && c.signature === PLACEHOLDER_SIGNATURE));
	const d = decisions(rest);
	assert.deepEqual(d.map((x) => [x.rule, (x.decision as any).step, x.served]), [
		["fallback", "fallback", GEMINI],
		["fallback", "fallback", GEMINI],
		["fallback", "fallback", GEMINI],
	]);
	assert.deepEqual((d[0].fallback as any).from, "flash-on");
	assert.equal((d[0].fallback as any).rule, "floor-payments");
	// Never Lightning, and never a thinking change on Gemini.
	const every = commands([...start, ...early, ...late, ...rest]);
	assert.ok(!every.some((c) => c.type === "set_model" && c.id === LIGHTNING));
	assert.ok(!commands([...late, ...rest]).some((c) => c.type === "set_thinking"));
});

/** Flash·on until the first edit, then (rules engine) Lightning·off once min-dwell allows. */
const toLightning: CoreEvent[] = [
	{ type: "session_start", now: 0 },
	{ type: "task_start", now: 0, taskText: "Fix the bound in is_regular_expander." },
	...ok(1_000, ULTRA),
	...ok(2_000, ULTRA),
	...ok(3_000, ULTRA, [{ tool: "edit", isError: false, path: "src/graph.py" }]),
];

test("Lightning refused with no floor: the next attempt goes to the top model (Flash-Lite), on its step with the same thinking, else its top step", async () => {
	const r = router();
	const before = await feed(r, toLightning);
	assert.deepEqual(before.at(-1)!.commands, [
		{ type: "set_model", provider: "nvidia", id: LIGHTNING },
		{ type: "set_thinking", on: false },
	]);
	const out = await feed(r, refusedAttempt(5_000, LIGHTNING));
	// Flash-Lite has no thinking-off step (0.12.0), so Lightning·off's refusal goes to Flash·on.
	assert.deepEqual(out[2].commands, [
		{ type: "set_model", provider: "google", id: ULTRA },
		{ type: "set_thinking", on: true },
	]);
	const [fb] = fallbacks(out);
	assert.equal(fb.action, "switch");
	assert.deepEqual(fb.to, { step: "flash-on", model: ULTRA });
	// The retry is served by Flash-Lite: the decision record says why.
	const after = await feed(r, ok(8_000, ULTRA));
	const [d] = decisions(after);
	assert.equal(d.rule, "fallback");
	assert.equal((d.decision as any).step, "flash-on");
	assert.equal(d.applied, true);
	assert.deepEqual(d.fallback, { from: "lightning-off", rule: "follow-advice", reason: "Lightning·off refused: the next attempt goes to Flash·on" });
});

test("Lightning refused with a band that excludes the top model (hard ceiling): wait, no switch, one record", async () => {
	// A ceiling so low that the first call passes the hard ceiling: every call goes to Lightning·off.
	const policyText = START_TOP_POLICY.replace("usd: 0.40", "usd: 0.0001");
	const r = router({ policyText });
	const before = await feed(r, [
		{ type: "session_start", now: 0 },
		{ type: "task_start", now: 0, taskText: "Fix the bound in is_regular_expander." },
		...ok(1_000, ULTRA),
	]);
	assert.ok(before.at(-1)!.commands.some((c) => c.type === "set_model" && c.id === LIGHTNING));
	const out = await feed(r, [...refusedAttempt(3_000, LIGHTNING), ...refusedAttempt(60_000, LIGHTNING), ...refusedAttempt(200_000, LIGHTNING)]);
	// Waits on Lightning, even past two minutes: the fallback is outside the band too.
	assert.deepEqual(commands(out).filter((c) => c.type !== "wait"), []);
	const fb = fallbacks(out);
	assert.equal(fb.length, 1);
	assert.equal(fb[0].action, "wait");
	assert.equal(fb[0].to, null);
	assert.match(String(fb[0].reason), /outside the band \(hard ceiling\)/);
});

test("with routing on, every request to a Google model asks for the placeholder signature; NVIDIA requests and routing off never do", async () => {
	const r = router({ forceFallbackAfterCall: 2 });
	const out = await feed(r, [...toLightning.slice(0, 2), ...ok(1_000, ULTRA)]);
	// Flash-Lite (the top step) and the fallback model are Google: signed. Lightning is not.
	const toFlash = await r.handle({ type: "before_request", now: 1_500, sent: { model: ULTRA, thinking: null } });
	assert.deepEqual(toFlash.commands.at(-1), { type: "sign_tool_calls", signature: PLACEHOLDER_SIGNATURE });
	const toLight = await r.handle({ type: "before_request", now: 1_600, sent: { model: LIGHTNING, thinking: true } });
	assert.ok(!toLight.commands.some((c) => c.type === "sign_tool_calls"));
	// Gemini's payload names no model: Pi's current model (target) decides.
	const byTarget = await r.handle({ type: "before_request", now: 1_700, sent: { model: null, thinking: null }, target: ULTRA });
	assert.ok(byTarget.commands.some((c) => c.type === "sign_tool_calls"));
	assert.ok(commands(out).some((c) => c.type === "sign_tool_calls")); // call 1 went to Flash-Lite
	// The forced switch after call 2: the fallback model, model only; the decision made for call 3 is replaced.
	const forced = await feed(r, [
		{ type: "provider_response", now: 1_900, status: 200 },
		{ type: "turn_end", now: 2_000, respondedAt: 2_000, served: { provider: "google", id: ULTRA }, usage, stopReason: "toolUse", tools: [] },
	]);
	assert.deepEqual(forced[1].commands, [{ type: "set_model", provider: "google", id: GEMINI }]);
	const [fb] = fallbacks(forced);
	assert.equal(fb.action, "fallback");
	assert.match(String(fb.reason), /forced/);
	const toGemini = await r.handle({ type: "before_request", now: 2_500, sent: { model: GEMINI, thinking: null } });
	assert.deepEqual(toGemini.commands.at(-1), { type: "sign_tool_calls", signature: PLACEHOLDER_SIGNATURE });
	// A new task starts on the ladder again (the fallback lasts for the rest of a task).
	await feed(r, ok(3_000, GEMINI));
	const next = await r.handle({ type: "task_start", now: 4_000, taskText: "Another task." });
	assert.ok(next.commands.some((c) => c.type === "set_model" && c.id === ULTRA));

	// Routing off (configuration A on Gemini): requests stay as Pi made them.
	const off = router({ routing: false });
	await feed(off, [toLightning[0], toLightning[1]]);
	const plain = await off.handle({ type: "before_request", now: 0, sent: { model: null, thinking: null }, target: ULTRA });
	assert.ok(!plain.commands.some((c) => c.type === "sign_tool_calls"));
});

test("fallback requests draw from their own budget; a 429 there holds only that budget", async () => {
	const nvidia = memoryBudget();
	const google = memoryBudget();
	const flash = memoryBudget();
	const r = router({ forceFallbackAfterCall: 1, budget: nvidia, fallbackBudget: google, budgetFor: (name) => (name === "flash" ? flash : memoryBudget()) });
	await feed(r, [toLightning[0], toLightning[1], ...ok(1_000, ULTRA)]);
	const waits: number[] = [];
	for (let i = 0; i < 13; i++) {
		const s = await r.handle({ type: "before_request", now: 10_000, sent: { model: GEMINI, thinking: null } });
		const w = s.commands.find((c) => c.type === "wait");
		waits.push(w && w.type === "wait" ? w.ms : 0);
	}
	// 12 a minute (the policy's fallback rpm): the 13th waits for the window. NVIDIA's budget is
	// untouched, and Flash-Lite's holds only call 1.
	assert.deepEqual(waits.slice(0, 12), Array(12).fill(0));
	assert.ok(waits[12] > 0);
	assert.equal((await nvidia.reserve(10_000, 30)).inWindow, 0);
	assert.equal((await flash.reserve(10_000, 30)).inWindow, 1);
	const limited = await r.handle({ type: "provider_response", now: 11_000, status: 429, retryAfterMs: 5_000 });
	assert.equal(limited.records[0].provider, "google");
	assert.equal(limited.records[0].budget, "fallback");
	assert.equal((await nvidia.reserve(11_500, 30)).waitMs, 0);
	assert.equal((await flash.reserve(11_500, 30)).waitMs, 0);
	assert.ok((await google.reserve(11_500, 100)).waitMs >= 4_500);
});

test("a server error counts as a refusal too, and each fallback writes one record", async () => {
	const r = router();
	await feed(r, [toLightning[0], toLightning[1]]);
	const out = await feed(r, [
		{ type: "before_request", now: 500, sent: { model: ULTRA, thinking: true } },
		{ type: "provider_response", now: 1_000, status: 503 },
		{ type: "turn_end", now: 1_100, served: { provider: "nvidia", id: ULTRA }, usage: null, stopReason: "error", errorMessage: "503", tools: [] },
		...refusedAttempt(125_000, ULTRA),
		...ok(130_000, GEMINI),
		...ok(135_000, GEMINI),
	]);
	assert.equal(all(out).filter((x) => x.type === "provider_error").length, 1);
	assert.equal(fallbacks(out).length, 1);
	assert.equal(fallbacks(out)[0].refusedForMs, 124_000);
});

test("the policy loader refuses a fallback model that is on the ladder, or a fallback without a model", () => {
	assert.equal(loadPolicy(POLICY).rules.fallback.modelId, GEMINI);
	assert.throws(() => loadPolicy(POLICY.replace("model: gemini-3.1-flash-lite", `model: ${ULTRA}`)), PolicyError);
	assert.throws(() => loadPolicy(POLICY.replace("    model: gemini-3.1-flash-lite\n", "")), PolicyError);
	assert.throws(() => loadPolicy(POLICY.replace("counts_as: flash-on", "counts_as: ultra-max")), PolicyError);
});

// The Gemini token budget: Google's free tier refuses past 250,000 input tokens a minute, and Pi does
// not retry that refusal (the p080-fb container run ended on it).

test("token budget: a request waits until the oldest reservations leave the window and it fits", () => {
	const state = { times: [] as number[], blockedUntil: 0 };
	const lim = (tokens: number) => ({ tokens, perMinute: 100 });
	assert.equal(reserveIn(state, 0, 30, lim(40)).waitMs, 0);
	assert.equal(reserveIn(state, 1_000, 30, lim(40)).waitMs, 0);
	// 80 in the window: 40 more would make 120, so wait until the first (t=0) leaves it.
	const third = reserveIn(state, 2_000, 30, lim(40));
	assert.equal(third.waitMs, WINDOW_MS - 2_000);
	assert.equal(third.tokensInWindow, 40);
	// Larger than the whole limit: goes alone, once the window is empty (capped at the limit).
	const big = reserveIn(state, 3_000, 30, lim(500));
	assert.equal(big.waitMs, 60_000 + WINDOW_MS - 3_000);
	assert.equal(big.tokensInWindow, 0);
	// A request without a token limit (NVIDIA) is held by the count only.
	const plain = { times: [0, 0], blockedUntil: 0 };
	assert.equal(reserveIn(plain, 0, 30).waitMs, 0);
});

test("token budget in the file, shared by two processes; a file written before tokens were kept still loads", async () => {
	const file = join(mkdtempSync(join(tmpdir(), "router-tpm-")), "rate-budget-google.json");
	writeFileSync(file, JSON.stringify({ times: [T0 - 30_000], blockedUntil: 0 })); // old format: no tokens
	const [a, b] = await Promise.all([draw(file, 3, 50_000, 200_000), draw(file, 3, 50_000, 200_000)]);
	const times = [...a, ...b].sort((x, y) => x - y);
	// 200,000 a minute at 50,000 each: 4 at once, 4 more a minute later.
	assert.deepEqual(times, [T0, T0, T0, T0, T0 + WINDOW_MS, T0 + WINDOW_MS]);
});

test("on Gemini, ~41K-token prompts are held to 200,000 tokens a minute; the wait is recorded", async () => {
	const r = router({ forceFallbackAfterCall: 1 });
	await feed(r, [toLightning[0], toLightning[1], ...ok(1_000, ULTRA)]);
	const big = { input: 4_000, output: 100, cacheRead: 37_000, cacheWrite: 0 };
	const waits: number[] = [];
	let lastWait: Record<string, unknown> | undefined;
	for (let i = 0; i < 6; i++) {
		const now = 2_000 + i * 1_000;
		const s = await r.handle({ type: "before_request", now, sent: { model: GEMINI, thinking: null }, promptChars: 100_000 });
		const w = s.commands.find((c) => c.type === "wait");
		waits.push(w && w.type === "wait" ? w.ms : 0);
		if (s.records[0]?.type === "rate_wait") lastWait = s.records[0];
		await r.handle({ type: "turn_end", now: now + 500, respondedAt: now + 500, served: { provider: "google", id: GEMINI }, usage: big, stopReason: "toolUse", tools: [] });
	}
	// Call 1's estimate is the payload (25,000); then the last prompt and answer, 41,100 each:
	// 25,000 + 4 × 41,100 = 189,400 fits. The sixth would make 230,500; without the first (t=2 s) it is
	// still 205,500, so it waits until the second (t=3 s) leaves the window too.
	assert.deepEqual(waits.slice(0, 5), [0, 0, 0, 0, 0]);
	assert.equal(waits[5], 3_000 + WINDOW_MS - 7_000);
	assert.equal(lastWait?.tokens, 41_100);
	assert.equal(lastWait?.tpm, 200_000);
	assert.equal(lastWait?.tokensInLastMinute, 3 * 41_100);
});
