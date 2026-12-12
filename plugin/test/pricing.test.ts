// Ticket 03: switch pricing and the no-switch rules, driven through the core's inputs only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import type { CoreEvent, Engine, RouterOptions } from "../src/core/router.ts";
// Sessions start on the top step here (runTop, START_TOP_POLICY): these tests are about pricing and
// the no-switch rules, not where a task starts.
import { START_TOP_POLICY, PRICES, ULTRA, LIGHTNING, START, runTop, decisions } from "./helpers.ts";

// prefer-effort off (within_steps: 0): on the 0.12.0 ladder Lightning·on and Flash·on are neighbours, so
// prefer-effort would keep every engine step-up to Flash on Lightning·on before the no-switch rules see it.
// These tests are about the no-switch rules; prefer-effort has its own tests (router.test.ts).
const POLICY = START_TOP_POLICY.replace("within_steps: 1", "within_steps: 0");
const run = (events: CoreEvent[], extra: Partial<RouterOptions> = {}) => runTop(events, { policyText: POLICY, ...extra });

const EDIT = { tool: "edit", isError: false };
const MIN = 60_000;

/** A call with realistic usage. `at` = when the response ended; `now` = turn end (after tools). */
function call(model: string, input: number, cached: number, output: number, tools = [] as { tool: string; isError: boolean }[], at = 0, now = at): CoreEvent {
	return {
		type: "turn_end",
		now,
		respondedAt: at,
		served: { provider: "nvidia", id: model },
		usage: { input, output, cacheRead: cached, cacheWrite: 0 },
		stopReason: "toolUse",
		tools,
	};
}
const COMPACTION: CoreEvent = { type: "compaction", now: 0, reason: "threshold", tokensBefore: 120000 };

/** Advice by call number: Lightning·off up to call `upTo`, Flash·on after. */
const lightningThenUltra = (upTo: number): Engine => ({
	name: "scripted",
	consultedAt: ["task_start", "after_call", "after_compaction"],
	advise: async ({ features }) => ({
		advice: { step: features.call <= upTo ? "lightning-off" : "flash-on", confidence: 1, reasons: ["test"] },
	}),
});

type Est = {
	basis: string;
	stay: { model: string; expectedCached: number; cold: string | null; usd: number } | null;
	switch: { model: string; prefixTokens: number; expectedOutput: number; usd: number } | null;
	payback: { pays: boolean } | null;
};
const est = (r: Record<string, unknown>) => r.estimates as Est;
const stepOf = (r: Record<string, unknown>) => (r.decision as { step: string }).step;
const last = <T>(a: T[]) => a[a.length - 1];

// Calls 1–3 on Ultra (edit at 3), then Lightning for calls 4–6, all warm and close together.
const TO_LIGHTNING: CoreEvent[] = [
	...START,
	call(ULTRA, 1700, 0, 100),
	call(ULTRA, 1800, 0, 100),
	call(ULTRA, 6000, 0, 300, [EDIT]),
	call(LIGHTNING, 6200, 0, 150),
	call(LIGHTNING, 200, 6336, 150),
	call(LIGHTNING, 600, 6336, 150),
];

test("every decision after the first call holds stay and switch estimates, labelled as list-price estimates", async () => {
	const d = decisions(await run(TO_LIGHTNING));
	assert.equal(est(d[0]).stay, null); // nothing to stay on yet
	for (const r of d.slice(1)) {
		assert.equal(est(r).basis, "list-price estimate, USD");
		assert.ok(est(r).stay && est(r).switch, `decision ${r.id}`);
	}
});

test("a warm prefix gives the block-quantised cached estimate (Lightning B = 2,112, Flash-Lite B = 2,035)", async () => {
	const d = decisions(await run(TO_LIGHTNING));
	// Decided after call 3 (Flash-Lite, prompt 6,000): ⌊6,000 / 2,035⌋ × 2,035 = 4,070 (0.12.0; 0 until 0.11.0).
	assert.equal(est(d[3]).stay!.model, ULTRA);
	assert.equal(est(d[3]).stay!.expectedCached, 4070);
	// Decided after call 5 (Lightning, prompt 200 + 6,336 = 6,536): ⌊6,536 / 2,112⌋ × 2,112 = 6,336.
	assert.equal(est(d[5]).stay!.model, LIGHTNING);
	assert.equal(est(d[5]).stay!.expectedCached, 6336);
	assert.equal(est(d[5]).stay!.cold, null);
});

test("switch estimate: the whole prefix at the new model's input price (it starts cold), plus expected output", async () => {
	const d = decisions(await run(TO_LIGHTNING));
	const sw = est(d[3]).switch!; // decided after call 3 on Ultra: the switch to Lightning
	assert.equal(sw.model, LIGHTNING);
	assert.equal(sw.prefixTokens, 6300); // 6,000 prompt + 300 output
	const p = PRICES[LIGHTNING];
	assert.ok(Math.abs(sw.usd - (6300 * p.input + sw.expectedOutput * p.output) / 1e6) < 1e-12);
});

test("a compaction re-decides the next call at a cold moment: 0 cached expected", async () => {
	const out = await run([...TO_LIGHTNING, COMPACTION, call(LIGHTNING, 9000, 0, 150)]);
	const comp = out[TO_LIGHTNING.length].records[0];
	assert.equal(comp.type, "compaction");
	assert.equal(comp.redecided, "d7");
	const r = last(decisions(out));
	assert.equal(r.point, "after_compaction");
	assert.equal(est(r).stay!.cold, "compaction");
	assert.equal(est(r).stay!.expectedCached, 0);
});

test("payback refuses a switch on a warm prefix that is not repaid within 5 calls (rule recorded)", async () => {
	const out = await run([...TO_LIGHTNING, call(LIGHTNING, 900, 6336, 150)], { engine: lightningThenUltra(6) });
	const r = last(decisions(out)); // decided after call 6: advice Flash·on, Lightning warm
	assert.equal((r.advice as { step: string }).step, "flash-on");
	assert.equal(est(r).payback!.pays, false);
	assert.equal(r.rule, "payback");
	assert.deepEqual(r.refused, { step: "flash-on", rule: "payback" });
	assert.equal(stepOf(r), "lightning-on"); // stays on Lightning, on its step nearest the advice
});

test("the same switch at a cold moment (after a compaction) is allowed", async () => {
	const out = await run([...TO_LIGHTNING, COMPACTION, call(ULTRA, 9000, 0, 150)], { engine: lightningThenUltra(6) });
	const r = last(decisions(out));
	assert.equal(r.point, "after_compaction");
	assert.equal(stepOf(r), "flash-on");
	assert.equal(r.rule, "follow-advice");
	assert.equal(r.refused, null);
	assert.equal((r.decision as { switched: boolean }).switched, true);
	// Pi was already told Lightning·on by the replaced decision: the compaction step moves it to Flash·on.
	assert.deepEqual(out[TO_LIGHTNING.length].commands, [
		{ type: "set_model", provider: "google", id: ULTRA },
		{ type: "set_thinking", on: true },
	]);
});

test("idle past the cache lifetime (slow tools) is a cold moment: the switch is allowed", async () => {
	const slow = [...TO_LIGHTNING.slice(0, -1), call(LIGHTNING, 600, 6336, 150, [], 0, 6 * MIN)];
	const r = last(decisions(await run([...slow, call(ULTRA, 9000, 0, 150, [], 6 * MIN)], { engine: lightningThenUltra(5) })));
	assert.equal(est(r).stay!.cold, "idle");
	assert.equal(stepOf(r), "flash-on");
	assert.equal(r.refused, null);
});

test("min-dwell: a model change after fewer than 3 calls on the model is refused", async () => {
	const d = decisions(await run([...START, call(ULTRA, 1700, 0, 100), call(ULTRA, 6000, 0, 300, [EDIT]), call(ULTRA, 2000, 4384, 100)]));
	assert.equal(d[2].rule, "min-dwell");
	assert.deepEqual(d[2].refused, { step: "lightning-off", rule: "min-dwell" });
	assert.equal(stepOf(d[2]), "flash-on"); // stays on Flash-Lite, on its only step
});

test("switch-cap: no more model changes once the cap is reached, even at a cold moment", async () => {
	const policyText = POLICY.replace("per_task: 4", "per_task: 1");
	const out = await run([...TO_LIGHTNING, COMPACTION, call(LIGHTNING, 9000, 0, 150)], { policyText, engine: lightningThenUltra(6) });
	const r = last(decisions(out));
	assert.equal(r.rule, "switch-cap");
	assert.deepEqual(r.refused, { step: "flash-on", rule: "switch-cap" });
	assert.equal(stepOf(r), "lightning-on");
});

test("the plugin contains no call that triggers compaction", () => {
	for (const dir of ["src/core", "src"]) {
		for (const f of readdirSync(new URL(`../${dir}/`, import.meta.url)).filter((x) => x.endsWith(".ts"))) {
			assert.doesNotMatch(readFileSync(new URL(`../${dir}/${f}`, import.meta.url), "utf8"), /\.compact\s*\(/, f);
		}
	}
});
