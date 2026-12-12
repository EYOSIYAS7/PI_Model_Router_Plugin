// Ticket 07: the engineer's controls. `/route` text, `/route off|on`, the environment switch, and the
// receipt. Driven through the core's inputs only (policy text, prices, events); asserts on outputs.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { CoreEvent, Engine, StepResult, ToolOutcome, Usage } from "../src/core/router.ts";
import type { Receipt } from "../src/core/receipt.ts";
// Most tests here start on the top step (runTop, START_TOP_POLICY): they are about the controls and
// the receipt, not about where a task starts.
import { ULTRA, LIGHTNING, PRICES, START, START_TOP_POLICY, run, runTop, decisions } from "./helpers.ts";

const EDIT: ToolOutcome = { tool: "edit", isError: false };
const READ: ToolOutcome = { tool: "read", isError: false };
const U = (input: number, cacheRead: number, output: number): Usage => ({ input, cacheRead, output, cacheWrite: 0 });
const ROUTE = (args: string): CoreEvent => ({ type: "route", now: 0, args });
const END: CoreEvent = { type: "agent_end", now: 0 };

/** One call: request at `at` s, response `secs` later. */
function call(model: string, tools: ToolOutcome[] = [], usage: Usage = U(1000, 0, 50), at = 0, secs = 1): CoreEvent[] {
	const end = (at + secs) * 1000;
	return [
		{ type: "before_request", now: at * 1000 },
		{ type: "turn_end", now: end, respondedAt: end, served: { provider: "nvidia", id: model }, usage, stopReason: "toolUse", tools },
	];
}
const receiptOf = (out: StepResult[]) => out.flatMap((s) => s.records).find((r) => r.type === "receipt") as unknown as Receipt;
const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-12, `${a} ≠ ${b}`);

test("/route explains the last five decisions: step, model, thinking, rule, advice and the stay vs switch estimate", async () => {
	const out = await runTop([
		...START,
		...call(ULTRA, [READ]),
		...call(ULTRA, [READ]),
		...call(ULTRA, [EDIT]),
		...call(LIGHTNING, [READ]),
		...call(LIGHTNING, [EDIT]),
		...call(LIGHTNING, [READ]),
		ROUTE(""),
	]);
	assert.equal(decisions(out).length, 6);
	const text = out.at(-1)!.text!;
	assert.match(text, /^Routing is on\. Policy 0\.12\.0, rules engine, pinned step Flash·on\./);
	assert.match(text, /6 calls so far; estimated cost \$\d\.\d{4} \(list prices\)/);
	// The decision for call 7 is shown apart; then d6 back to d2, and d1 is past the five.
	assert.match(text, /d7 \(for the next call, 7\): Lightning·off/);
	assert.match(text, /The last 5 decisions, newest first:/);
	for (const id of ["d2", "d3", "d4", "d5", "d6"]) assert.match(text, new RegExp(`^${id} call \\d`, "m"));
	assert.doesNotMatch(text, /^d1 /m);
	// d4: the switch, in plain words, with the rule, the advice and both estimates.
	const d4 = text.slice(text.indexOf("d4 call 4"), text.indexOf("d3 call 3"));
	assert.match(d4, /Lightning·off \(nemotron-3\.5-lightning-30b-a3b, thinking off\), switch model\. Rule: follow-advice\./);
	assert.match(d4, /The rules engine advised Lightning·off \(confidence 0\.6\): edits are succeeding/);
	assert.match(d4, /list-price estimate: stay on gemini-3\.5-flash-lite \$\d\.\d{4} vs switch to nemotron-3\.5-lightning-30b-a3b \$\d\.\d{4}; over 5 calls/);
	const d2 = text.slice(text.indexOf("d2 call 2"));
	assert.match(d2, /Flash·on \(gemini-3\.5-flash-lite, thinking on\), stay\. Rule: start-step\./);
	// Nothing to apply, and a route record in the trace.
	assert.deepEqual(out.at(-1)!.commands, []);
	assert.equal(out.at(-1)!.records[0].type, "route");
});

test("receipt figures follow from the calls: cost split, cache hit rate, model mix, switches, pinned-to-A estimate", async () => {
	const usages = [U(10_000, 0, 200), U(1_000, 8_768, 100), U(500, 10_960, 100), U(12_000, 0, 50), U(400, 12_672, 50)];
	const models = [ULTRA, ULTRA, ULTRA, LIGHTNING, LIGHTNING];
	const tools = [[READ], [READ], [EDIT], [READ], [READ]];
	const out = await runTop([...START, ...usages.flatMap((u, i) => call(models[i], tools[i], u, i * 10)), END]);
	const r = receiptOf(out);
	const u = PRICES[ULTRA];
	const l = PRICES[LIGHTNING];

	assert.equal(r.calls, 5);
	assert.equal(r.basis, "list-price estimate, USD");
	assert.deepEqual(r.modelMix, [
		{ model: ULTRA, calls: 3, share: 0.6 },
		{ model: LIGHTNING, calls: 2, share: 0.4 },
	]);
	assert.deepEqual(r.stepMix, [
		{ step: "flash-on", calls: 3 },
		{ step: "lightning-off", calls: 2 },
	]);
	assert.deepEqual(r.switches, { model: 1, effort: 0 });
	assert.deepEqual(r.breaches, []);

	near(r.cost.cachedInput, ((8_768 + 10_960) * u.cacheRead + 12_672 * l.cacheRead) / 1e6);
	near(r.cost.uncachedInput, ((10_000 + 1_000 + 500) * u.input + (12_000 + 400) * l.input) / 1e6);
	near(r.cost.output, (400 * u.output + 100 * l.output) / 1e6);
	near(r.cost.total, r.cost.cachedInput + r.cost.uncachedInput + r.cost.output);
	assert.equal(r.cost.engine, 0);
	// session_end's cost is the same figure.
	const end = out.flatMap((s) => s.records).find((x) => x.type === "session_end")!;
	near(end.costUsd as number, r.cost.total);

	const prompts = [10_000, 9_768, 11_460, 12_000, 13_072];
	near(r.cacheHitRate, (8_768 + 10_960 + 12_672) / prompts.reduce((a, b) => a + b));

	// Pinned to A: the same prompts and outputs at Flash-Lite's prices, with its 2,035-token cache block
	// (0.12.0; measured on the 0.11.0 tuning runs): ⌊previous prompt ÷ 2,035⌋ × 2,035, none on the first call.
	const cached = [0, 4 * 2_035, 4 * 2_035, 5 * 2_035, 5 * 2_035];
	const outputs = [200, 100, 100, 50, 50];
	const pinned = prompts.reduce((s, p, i) => s + (cached[i] * u.cacheRead + (p - cached[i]) * u.input + outputs[i] * u.output) / 1e6, 0);
	near(r.pinnedToA.usd, pinned);
	near(r.pinnedToA.differenceUsd, pinned - r.cost.total);
	assert.equal(r.pinnedToA.model, ULTRA);
	assert.match(r.pinnedToA.method, /^estimate: .*not a run of configuration A/);

	// The console text: every cost labelled an estimate.
	const text = out.at(-1)!.text!;
	assert.match(text, /All costs are list-price estimates in USD/);
	assert.match(text, /Model mix: gemini-3\.5-flash-lite 3 \(60%\), nemotron-3\.5-lightning-30b-a3b 2 \(40%\)\./);
	assert.match(text, /Switches: 1 model, 0 thinking-only\./);
	assert.match(text, /Pinned to A \(gemini-3\.5-flash-lite, thinking on\), estimated: \$\d\.\d{4}; routing saved an estimated \$\d\.\d{4}\./);
	assert.match(text, /Breaches: none\./);
});

test("pinned-to-A estimate: a compaction or an idle gap past the cache lifetime makes the next call cold", async () => {
	const u = PRICES[ULTRA];
	// Flash-Lite given a 2,192-token block, so the figures below stay round.
	const policyText = START_TOP_POLICY.replace("cache_block_tokens: 2035", "cache_block_tokens: 2192");
	assert.notEqual(policyText, START_TOP_POLICY);
	const out = await run([
		...START,
		...call(ULTRA, [READ], U(5_000, 0, 0), 0),
		{ type: "compaction", now: 2_000, reason: "threshold", tokensBefore: 5_000 },
		...call(ULTRA, [READ], U(3_000, 0, 0), 3),
		...call(ULTRA, [READ], U(3_000, 0, 0), 3 + 6 * 60), // six minutes idle: past the 5-minute lifetime
		...call(ULTRA, [READ], U(1_000, 2_192, 0), 3 + 6 * 60 + 5),
		END,
	], { policyText });
	const r = receiptOf(out);
	// Cold, cold (compaction), cold (idle), warm: one 2,192 block of the 3,000-token prompt.
	near(r.pinnedToA.usd, ((5_000 + 3_000 + 3_000) * u.input + 2_192 * u.cacheRead + (3_192 - 2_192) * u.input) / 1e6);
});

test("the engine's own calls are in the cost and the cache hit rate, not in the pinned-to-A estimate", async () => {
	const engine: Engine = {
		name: "judge-like",
		consultedAt: ["task_start"],
		async advise() {
			return {
				advice: { step: "flash-on", confidence: 0.9, reasons: ["test"] },
				call: { model: LIGHTNING, usage: U(800, 0, 20), ms: 100 },
			};
		},
	};
	const out = await runTop([...START, ...call(ULTRA, [READ], U(1_000, 0, 10)), END], { engine });
	const r = receiptOf(out);
	const l = PRICES[LIGHTNING];
	const u = PRICES[ULTRA];
	assert.equal(r.engineCalls, 1);
	near(r.cost.engine, (800 * l.input + 20 * l.output) / 1e6);
	near(r.cost.total, (800 * l.input + 20 * l.output + 1_000 * u.input + 10 * u.output) / 1e6);
	near(r.pinnedToA.usd, (1_000 * u.input + 10 * u.output) / 1e6);
	assert.deepEqual(r.modelMix, [{ model: ULTRA, calls: 1, share: 1 }]);
	assert.match(out.at(-1)!.text!, /plus 1 by the judge-like engine/);
});

test("/route off returns Pi to the pinned step at once; no decision until /route on; the rate limit still holds", async () => {
	const out = await runTop([
		...START,
		...call(ULTRA, [READ]),
		...call(ULTRA, [EDIT]), // the router decides Flash·on for call 3 (min-dwell refuses Lightning; Flash-Lite has one step)
		ROUTE("off"),
		...call(ULTRA, [EDIT]),
		...call(ULTRA, [EDIT]),
		...call(ULTRA, [READ]),
		ROUTE("on"),
		...call(LIGHTNING, [EDIT]),
		END,
	]);
	assert.deepEqual(out[5].commands, []); // already on Flash·on
	const off = out[6];
	assert.deepEqual(off.commands, [
		{ type: "set_model", provider: "google", id: ULTRA },
		{ type: "set_thinking", on: true },
	]);
	assert.deepEqual(off.records, [
		{ type: "route", ts: new Date(0).toISOString(), command: "off", routing: "off", step: "flash-on", afterCall: 2, droppedDecision: "d3" },
	]);
	assert.match(off.text!, /Routing is now off: Pi is on the pinned step Flash·on .* the decision d3 made for it is dropped/);
	// Calls 3-5: no commands, no decisions.
	for (const s of out.slice(7, 13)) {
		assert.deepEqual(s.commands, []);
		assert.ok(!s.records.some((x) => x.type === "decision"));
	}
	// /route on decides call 6 at once; it runs and is recorded.
	const on = out[13];
	assert.match(on.text!, /Routing is on: the next call \(6\) runs on Lightning·off/);
	assert.deepEqual(on.commands, [
		{ type: "set_model", provider: "nvidia", id: LIGHTNING },
		{ type: "set_thinking", on: false },
	]);
	const d = decisions(out);
	assert.deepEqual(
		d.map((x) => [x.id, x.call]),
		[
			["d1", 1],
			["d2", 2],
			["d4", 6],
		],
	);
	const r = receiptOf(out);
	assert.deepEqual(r.routingOff, [{ fromCall: 3, toCall: 5 }]);
	assert.match(out.at(-1)!.text!, /Routing was off for calls 3-5\./);

	// The rate limit holds while routing is off.
	const steps = await run([...START, ROUTE("off"), ...Array.from({ length: 31 }, (): CoreEvent => ({ type: "before_request", now: 0 }))]);
	assert.equal(steps.at(-1)!.commands[0].type, "wait");
});

test("the environment switch (routing: false) keeps routing off for the whole run; the receipt is still written", async () => {
	const out = await run([...START, ...call(ULTRA, [READ]), ...call(ULTRA, [EDIT]), ...call(ULTRA, [READ]), END], { routing: false });
	assert.equal(out[0].records[0].routing, "off");
	assert.ok(out.every((s) => s.commands.length === 0));
	assert.equal(decisions(out).length, 0);
	const r = receiptOf(out);
	assert.equal(r.calls, 3);
	assert.deepEqual(r.stepMix, []);
	assert.deepEqual(r.routingOff, [{ fromCall: 1, toCall: null }]);
	assert.match(out.at(-1)!.text!, /Routing was off for calls 1-3\./);
});

test("/route with an unknown argument gives the usage; with no policy, it says Pi stays pinned", async () => {
	const [, , help] = await run([...START, ROUTE("sideways")]);
	assert.match(help.text!, /^Usage: \/route/);
	const [, broken] = await run([{ type: "session_start", now: 0 }, ROUTE("off")], { policyText: "rules: []" });
	assert.match(broken.text!, /could not be loaded .* stays on the pinned model/);
	assert.deepEqual(broken.commands, []);
});
