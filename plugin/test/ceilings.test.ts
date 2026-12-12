// Ticket 06: soft and hard cost ceilings, the latency target, and breach flags. Driven through the
// core's inputs only, with a scripted engine so each test controls the advice.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { CoreEvent, Engine, ToolOutcome, Usage } from "../src/core/router.ts";
// Tasks start on the top step here (START_TOP_POLICY): these are mechanics, not where a task starts.
import { ULTRA, LIGHTNING, runTop as run, decisions } from "./helpers.ts";

const step = (r: Record<string, unknown>) => (r.decision as { step: string }).step;
const recs = (out: Awaited<ReturnType<typeof run>>, type: string) => out.flatMap((s) => s.records).filter((r) => r.type === type);
const ROOT = "/testbed";
const start = (taskText = "Fix the bound in is_regular_expander."): CoreEvent[] => [
	{ type: "session_start", now: 0 },
	{ type: "task_start", now: 0, taskText, root: ROOT },
];
const SMALL: Usage = { input: 2000, output: 100, cacheRead: 0, cacheWrite: 0 };
/** Flash-Lite list price: $0.30 per million input tokens. 1M uncached input ≈ $0.30. */
const tokens = (input: number): Usage => ({ input, output: 0, cacheRead: 0, cacheWrite: 0 });

/** One call: its request at `at` ms, its answer `seconds` later. */
function call(model: string, tools: ToolOutcome[] = [], usage: Usage = SMALL, at = 0, seconds = 0): CoreEvent[] {
	const end = at + seconds * 1000;
	return [
		{ type: "before_request", now: at },
		{ type: "turn_end", now: end, respondedAt: end, served: { provider: "nvidia", id: model }, usage, stopReason: "toolUse", tools },
	];
}
const edit = (path: string, line = 40): ToolOutcome => ({
	tool: "edit",
	isError: false,
	path,
	patch: [`--- ${path}`, `+++ ${path}`, `@@ -${line - 1},3 +${line - 1},3 @@`, " ctx", "-old", "+new", " ctx"].join("\n"),
});
const pytestFails: ToolOutcome = {
	tool: "bash",
	isError: true,
	command: "python -m pytest tests -q",
	output: "===== 1 failed, 4 passed in 0.31s =====\n\nCommand exited with code 1",
};

/** An engine that advises `pick(call being decided)`; asked at every decision point. */
function scripted(pick: (call: number) => string): Engine {
	return {
		name: "scripted",
		consultedAt: ["task_start", "after_call", "after_compaction", "step_up_signal"],
		async advise({ features }) {
			return { advice: { step: pick(features.call), confidence: 0.7, reasons: ["scripted"] } };
		},
	};
}

test("past the soft ceiling an engine step-up is blocked (rule soft-ceiling); a floor step-up still happens", async () => {
	const engine = scripted((n) => (n <= 4 ? "lightning-off" : "flash-on"));
	const out = await run(
		[
			...start(),
			...call(ULTRA, [edit("src/graph.py")]),
			...call(ULTRA, [pytestFails]),
			...call(ULTRA),
			...call(LIGHTNING, [], tokens(7_000_000)), // Lightning $0.06/M: about $0.42, past the soft ceiling ($0.40)
			...call(LIGHTNING, [edit("src/graph.py", 80)]),
			...call(LIGHTNING, [pytestFails]), // fails again after an edit: S1
			...call(ULTRA),
		],
		{ engine },
	);
	const d = decisions(out);
	assert.equal(step(d[3]), "lightning-off");
	// d5 and d6: the advice is Flash·on, which prefer-effort maps to Lightning·on (its neighbour on the
	// 0.12.0 ladder); that is still a step up, so the soft ceiling holds Lightning·off.
	for (const r of [d[4], d[5]]) {
		assert.equal(step(r), "lightning-off");
		assert.equal(r.rule, "soft-ceiling");
		assert.deepEqual(r.blocked, [{ rule: "soft-ceiling", step: "lightning-on" }]);
		assert.equal((r.inputs as { costUsd: number }).costUsd > 0.4, true);
	}
	// d7: S1 is raised; the floor wins over the ceiling.
	assert.equal(step(d[6]), "flash-on");
	assert.equal(d[6].rule, "s1-failing-tests");
	assert.deepEqual(d[6].blocked, [{ rule: "soft-ceiling", step: "lightning-on" }]);
	const b = recs(out, "breach");
	assert.equal(b.length, 1);
	assert.equal(b[0].rule, "soft-ceiling");
	assert.equal(b[0].afterCall, 4);
	assert.equal(b[0].limit, 0.4);
});

test("past the soft ceiling the step may still go down", async () => {
	const engine = scripted((n) => (n <= 3 ? "flash-on" : "lightning-off"));
	const out = await run([...start(), ...call(ULTRA, [edit("a.py")], tokens(1_700_000)), ...call(ULTRA), ...call(ULTRA)], { engine });
	// Past the soft ceiling from call 1; staying on Flash·on is not a step-up, so nothing is blocked.
	assert.ok(decisions(out).slice(1).every((r) => (r.blocked as unknown[]).length === 0));
	// The decision for call 4 (Flash·on → Lightning·off, after 3 calls on Flash-Lite) goes through.
	assert.deepEqual(out.at(-1)!.commands, [
		{ type: "set_model", provider: "nvidia", id: LIGHTNING },
		{ type: "set_thinking", on: false },
	]);
});

test("past the hard ceiling the decision is the cheapest step, even against min-dwell", async () => {
	const engine = scripted(() => "flash-on");
	const out = await run(
		[...start(), ...call(ULTRA, [edit("a.py")], tokens(2_500_000)), ...call(LIGHTNING), ...call(LIGHTNING)],
		{ engine },
	);
	const d = decisions(out);
	// After one call on Ultra ($0.625, past 1.5 × $0.40): Lightning·off, though dwell is 1 of 3.
	assert.equal(step(d[1]), "lightning-off");
	assert.equal(d[1].rule, "hard-ceiling");
	assert.equal(d[1].refused, null);
	assert.deepEqual(d[1].blocked, [{ rule: "hard-ceiling", step: "flash-on" }]);
	assert.equal(step(d[2]), "lightning-off");
	assert.deepEqual(
		recs(out, "breach").map((r) => r.rule),
		["soft-ceiling", "hard-ceiling"],
	);
});

test("past the hard ceiling with a floor active, the decision is the floor's step", async () => {
	const engine = scripted(() => "lightning-on");
	const out = await run(
		[...start("Fix the refund rounding in payments/refunds.py"), ...call(ULTRA, [edit("payments/refunds.py")], tokens(2_500_000)), ...call(ULTRA)],
		{ engine },
	);
	const d = decisions(out);
	assert.equal(step(d[1]), "flash-on");
	assert.equal(d[1].rule, "floor-payments");
	assert.deepEqual(d[1].blocked, [{ rule: "hard-ceiling", step: "flash-on" }]); // prefer-effort mapped the advice (Lightning·on) to Flash·on first
});

test("no ceiling path ends the task: every call is decided, only model, thinking, wait and Gemini-signing commands", async () => {
	const engine = scripted(() => "flash-on");
	const events: CoreEvent[] = [...start(), ...call(ULTRA, [edit("a.py")], tokens(4_000_000))];
	for (let i = 0; i < 20; i++) events.push(...call(i === 0 ? ULTRA : LIGHTNING, [], tokens(500_000)));
	events.push({ type: "agent_end", now: 0 });
	const out = await run(events, { engine });
	assert.equal(decisions(out).length, 21);
	const kinds = new Set(out.flatMap((s) => s.commands).map((c) => c.type));
	for (const k of kinds) assert.ok(["set_model", "set_thinking", "wait", "sign_tool_calls"].includes(k), k);
	const end = recs(out, "session_end")[0];
	assert.equal(end.calls, 21);
	assert.ok((end.costUsd as number) > 0.6);
	assert.deepEqual(
		(end.flags as { rule: string }[]).map((f) => f.rule),
		["soft-ceiling", "hard-ceiling"],
	);
});

test("the engine's own calls count toward the cost", async () => {
	const engine: Engine = {
		name: "costly-judge",
		consultedAt: ["task_start"],
		async advise() {
			return { advice: { step: "flash-on", confidence: 1, reasons: [] }, call: { model: LIGHTNING, usage: tokens(1_000_000), ms: 1 } };
		},
	};
	const out = await run([...start(), ...call(ULTRA, [], tokens(0)), { type: "agent_end", now: 0 }], { engine });
	const end = recs(out, "session_end")[0];
	assert.ok(Math.abs((end.costUsd as number) - 0.06) < 1e-9, String(end.costUsd)); // Lightning $0.06/M
});

test("a latency breach blocks an effort step-up but not a signal-floor model step-up", async () => {
	const engine = scripted((n) => (n <= 5 ? "lightning-off" : "lightning-on"));
	const slow = 20; // seconds per call, target 15
	let t = 0;
	const c = (model: string, tools: ToolOutcome[] = []) => {
		const ev = call(model, tools, SMALL, t, slow);
		t += slow * 1000 + 1000;
		return ev;
	};
	const out = await run(
		[...start(), ...c(ULTRA, [edit("a.py")]), ...c(ULTRA, [pytestFails]), ...c(ULTRA), ...c(LIGHTNING), ...c(LIGHTNING, [edit("a.py", 90)]), ...c(LIGHTNING, [pytestFails]), ...c(ULTRA)],
		{ engine },
	);
	const d = decisions(out);
	assert.equal(step(d[3]), "lightning-off");
	// d6: advice Lightning·on (thinking on), median 20 s over 5 calls: thinking stays off.
	assert.equal(step(d[5]), "lightning-off");
	assert.equal(d[5].rule, "latency-target");
	assert.deepEqual(d[5].blocked, [{ rule: "latency-target", step: "lightning-on" }]);
	assert.equal((d[5].inputs as { latencyMedianS: number }).latencyMedianS, 20);
	// d7: S1 raised after call 6; the floor's model step-up (thinking on) goes through.
	assert.equal(step(d[6]), "flash-on");
	assert.equal(d[6].rule, "s1-failing-tests");
	const b = recs(out, "breach");
	assert.equal(b.length, 1);
	assert.equal(b[0].rule, "latency-target");
	assert.equal(b[0].afterCall, 5);
	assert.equal(b[0].value, 20);
});

test("latency never switches the model on its own, and the breach clears when calls speed up", async () => {
	const engine = scripted(() => "flash-on"); // Flash-Lite has one step: the advice never asks for a model change
	let t = 0;
	const c = (seconds: number) => {
		const ev = call(ULTRA, t === 0 ? [edit("a.py")] : [], SMALL, t, seconds);
		t += seconds * 1000 + 1000;
		return ev;
	};
	const events = [...start(), ...[30, 30, 30, 30, 30].flatMap(c), ...[2, 2, 2].flatMap(c)];
	const out = await run(events, { engine });
	const d = decisions(out);
	// All on Ultra: a breach never moves the model to Lightning.
	assert.ok(d.every((r) => (r.decision as { model: string }).model === ULTRA));
	assert.equal(recs(out, "breach")[0].afterCall, 5);
	const cleared = recs(out, "breach_cleared");
	assert.equal(cleared.length, 1);
	assert.equal(cleared[0].afterCall, 8); // median of 30,30,2,2,2 is 2
});
