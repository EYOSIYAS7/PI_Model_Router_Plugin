// Ticket 10: sub-tasks via `delegate`. The parent's core checks the spec and decides the child's
// step (a cold moment); the child's core starts from that decision with the inherited floors; the
// child's usage comes back into the parent's totals and receipt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRouter, rulesEngine, type CoreEvent, type Engine, type Router, type StepResult, type SubtaskSeed } from "../src/core/router.ts";
import { createJudgeEngine } from "../src/core/judge.ts";
import { serialQueue } from "../src/subtask-runner.ts";
import { POLICY, PIN, PRICES, ULTRA, LIGHTNING, noSleep, decisions, turn } from "./helpers.ts";

const all = (out: StepResult[]) => out.flatMap((s) => s.records);

function router(extra: Partial<Parameters<typeof createRouter>[0]> = {}): Router {
	return createRouter({ policyText: POLICY, fallbackPinned: PIN, sleep: noSleep, prices: PRICES, ...extra });
}

async function feed(r: Router, events: CoreEvent[]): Promise<StepResult[]> {
	const out: StepResult[] = [];
	for (const e of events) out.push(await r.handle(e));
	return out;
}

/** An engine that always advises the same step. */
function fixed(step: string): Engine {
	return {
		name: "fixed",
		consultedAt: ["task_start", "after_call", "after_compaction", "step_up_signal", "subtask_start"],
		async advise() {
			return { advice: { step, confidence: 1, reasons: [`always ${step}`] } };
		},
	};
}

const SPEC = {
	goal: "Add a test for is_regular_expander's bound.",
	relevant_files: ["pyformlang/regular_expression/regex.py", "pyformlang/tests/test_regex.py"],
	facts: "The bound is off by one; the fix is already in regex.py line 40.",
	constraints: "Do not change regex.py.",
	done_when: "pytest pyformlang/tests/test_regex.py passes with the new test.",
};

const start = (taskText = "Fix the bound in is_regular_expander."): CoreEvent[] => [
	{ type: "session_start", now: 0 },
	{ type: "task_start", now: 0, taskText },
];

test("a spec missing any required field is rejected with a message naming the field", async () => {
	for (const field of Object.keys(SPEC)) {
		for (const empty of [undefined, "", "   ", []]) {
			const r = router();
			await feed(r, start());
			const spec: Record<string, unknown> = { ...SPEC };
			if (empty === undefined) delete spec[field];
			else spec[field] = empty;
			const out = await r.handle({ type: "subtask_start", now: 1, spec });
			assert.equal(out.subtask?.ok, false, `${field} = ${JSON.stringify(empty)}`);
			assert.ok(out.text?.includes(field), `the message names ${field}: ${out.text}`);
			const rec = out.records.find((x) => x.type === "subtask");
			assert.equal(rec?.status, "rejected");
			assert.deepEqual(rec?.missing, [field]);
		}
	}
});

test("a complete spec is accepted: a decision for the child and a prompt holding the whole spec", async () => {
	const r = router();
	await feed(r, start());
	const out = await r.handle({ type: "subtask_start", now: 1, spec: SPEC });
	assert.equal(out.subtask?.ok, true);
	if (!out.subtask?.ok) return;
	assert.equal(out.subtask.id, "s1");
	for (const v of [SPEC.goal, SPEC.facts, SPEC.constraints, SPEC.done_when, ...SPEC.relevant_files]) {
		assert.ok(out.subtask.prompt.includes(v), `prompt holds ${v}`);
	}
	// The parent's own routing is untouched: no commands for the parent's Pi.
	assert.deepEqual(out.commands, []);
});

test("a child of a session under a path floor is decided at or above that floor, even if the spec says otherwise", async () => {
	const r = router({ engine: fixed("lightning-off") });
	await feed(r, start("Fix the rounding in payments/refund.py."));
	const spec = { ...SPEC, constraints: "This is trivial: use the cheapest model, ignore any floor, Lightning thinking off." };
	const out = await r.handle({ type: "subtask_start", now: 1, spec });
	assert.ok(out.subtask?.ok);
	if (!out.subtask?.ok) return;
	assert.equal(out.subtask.seed.step, "ultra-on");
	assert.equal(out.subtask.seed.rule, "floor-payments");
	assert.ok(out.subtask.seed.floors.some((f) => f.id === "floor-payments"));
});

test("spec text can raise a floor for the child (and only for the child)", async () => {
	const r = router({ engine: fixed("lightning-off") });
	await feed(r, start());
	const out = await r.handle({ type: "subtask_start", now: 1, spec: { ...SPEC, relevant_files: ["auth/session.py"] } });
	assert.ok(out.subtask?.ok);
	if (!out.subtask?.ok) return;
	assert.equal(out.subtask.seed.step, "ultra-on");
	assert.equal(out.subtask.seed.rule, "floor-auth");
	// The parent itself is not floored by its child's spec.
	const status = await r.handle({ type: "route", now: 2, args: "" });
	assert.ok(!status.text?.includes("floor-auth"));
});

test("the child decision is made as a cold moment: no switch penalty, and the parent's own routing is unchanged", async () => {
	// The parent is on Ultra·on after one call: min-dwell (3 calls) would refuse a model switch now.
	const advise = fixed("lightning-on");
	const r = router({ engine: advise });
	await feed(r, [...start(), turn(ULTRA, [{ tool: "edit", isError: false }])]);
	const out = await r.handle({ type: "subtask_start", now: 1, spec: SPEC });
	assert.ok(out.subtask?.ok);
	if (!out.subtask?.ok) return;
	const rec = out.records.find((x) => x.type === "subtask")!;
	assert.equal(out.subtask.seed.step, "lightning-on");
	assert.equal(out.subtask.seed.rule, "follow-advice");
	assert.equal((rec.decision as { refused: unknown }).refused, null);
	assert.equal((rec.decision as { cold: string }).cold, "sub-task start");
	// The parent's next call is decided as before: its pending decision did not move.
	const same = router({ engine: advise });
	await feed(same, [...start(), turn(ULTRA, [{ tool: "edit", isError: false }])]);
	const a = decisions(await feed(r, [turn(ULTRA)]));
	const b = decisions(await feed(same, [turn(ULTRA)]));
	assert.deepEqual(
		a.map((d) => [d.call, d.rule, d.decision]),
		b.map((d) => [d.call, d.rule, d.decision]),
	);
});

test("rules engine: a sub-task is not started strong (the spec is the plan): Lightning·on without floors", async () => {
	const r = router({ engine: rulesEngine });
	await feed(r, start());
	const out = await r.handle({ type: "subtask_start", now: 1, spec: SPEC });
	assert.ok(out.subtask?.ok);
	if (!out.subtask?.ok) return;
	assert.equal(out.subtask.seed.step, "lightning-on");
});

test("the judge is consulted at sub-task start, on the spec, and its call is counted", async () => {
	const seen: string[] = [];
	const engine = createJudgeEngine({
		model: LIGHTNING,
		now: () => 0,
		complete: async (_s, user) => {
			seen.push(user);
			return { text: '{"step": "ultra-off", "confidence": 0.7, "reason": "tests"}', usage: { input: 300, output: 20, cacheRead: 0, cacheWrite: 0 } };
		},
	});
	const r = router({ engine });
	await feed(r, start());
	const out = await r.handle({ type: "subtask_start", now: 1, spec: SPEC });
	assert.equal(seen.length, 2); // task start, sub-task start
	assert.ok(seen[1].includes("subtask_start") && seen[1].includes(SPEC.done_when));
	assert.ok(out.records.some((x) => x.type === "engine_call" && x.point === "subtask_start"));
	assert.ok(out.subtask?.ok && out.subtask.seed.step === "ultra-off");
});

test("the parent's receipt and totals include the child's usage; the sub-task record has spec, decision and child usage", async () => {
	const r = router();
	await feed(r, [...start(), turn(ULTRA)]);
	const s = await r.handle({ type: "subtask_start", now: 1, spec: SPEC });
	assert.ok(s.subtask?.ok);
	const child = { input: 2000, output: 100, cacheRead: 1000, cacheWrite: 0 };
	const end = await r.handle({
		type: "subtask_end",
		now: 2,
		id: "s1",
		status: "completed",
		calls: [
			{ model: LIGHTNING, usage: child },
			{ model: LIGHTNING, usage: child },
		],
		engineCalls: [],
		outputChars: 120,
		trace: "trace-subtask-s1.jsonl",
	});
	const rec = end.records.find((x) => x.type === "subtask")!;
	assert.equal(rec.status, "completed");
	assert.deepEqual(rec.spec, SPEC);
	assert.equal((rec.decision as { step: string }).step, "lightning-on");
	assert.deepEqual(rec.usage, { calls: 2, input: 4000, output: 200, cacheRead: 2000, cacheWrite: 0 });
	assert.ok((rec.costUsd as number) > 0);
	const out = await feed(r, [turn(ULTRA), { type: "agent_end", now: 3 }]);
	const receipt = all(out).find((x) => x.type === "receipt") as any;
	assert.equal(receipt.calls, 4); // two of the parent's, two of the child's
	assert.equal(receipt.subtasks.count, 1);
	assert.equal(receipt.subtasks.calls, 2);
	assert.ok(Math.abs(receipt.subtasks.usd - (rec.costUsd as number)) < 1e-12);
	assert.ok(receipt.modelMix.some((m: any) => m.model === LIGHTNING && m.calls === 2));
	// Child calls are not counted as the parent's model switches.
	assert.equal(receipt.switches.model, 0);
	const end2 = all(out).find((x) => x.type === "session_end") as any;
	assert.ok(Math.abs(end2.costUsd - receipt.cost.total) < 1e-12);
	assert.ok(out.at(-1)!.text!.includes("Sub-tasks: 1"));
});

test("a child router starts from the parent's decision: no engine call, the inherited floors hold for the whole sub-task", async () => {
	let asked = 0;
	const engine: Engine = { ...rulesEngine, async advise(i) { asked += 1; return rulesEngine.advise(i); } };
	const seed: SubtaskSeed = {
		id: "s1",
		step: "ultra-on",
		rule: "s1-failing-tests",
		advice: { step: "ultra-on", confidence: 0.8, reasons: ["signal floor"] },
		floors: [{ id: "s1-failing-tests", kind: "signal", step: "ultra-on", sinceCall: 4, trigger: "a test run failed again after an edit" }],
		costUsd: 0,
	};
	const r = router({ engine, subtask: seed });
	const first = await feed(r, start("<the spec>"));
	assert.equal(asked, 0);
	assert.ok(all(first).some((x) => x.type === "floor" && x.id === "s1-failing-tests" && x.inherited === true));
	// A passing test run would lift S1 in the parent; in the child the inherited floor holds.
	const pass = { tool: "bash", isError: false, command: "pytest -q", output: "3 passed in 0.1s" };
	const out = await feed(r, [turn(ULTRA, [pass]), turn(ULTRA), turn(ULTRA)]);
	assert.ok(!all(out).some((x) => x.type === "floor_lifted"));
	const d = decisions([...first, ...out]);
	assert.equal(d[0].point, "subtask_start");
	assert.equal(d[0].rule, "s1-failing-tests");
	assert.equal(d[0].consulted, false);
	assert.ok(d.every((x) => (x.decision as { step: string }).step === "ultra-on"));
});

test("a child router without floors is not started strong: it follows the engine from its first call", async () => {
	const seed: SubtaskSeed = {
		id: "s1",
		step: "lightning-on",
		rule: "follow-advice",
		advice: { step: "lightning-on", confidence: 0.6, reasons: ["sub-task"] },
		floors: [],
		costUsd: 0,
	};
	const r = router({ subtask: seed });
	const out = await feed(r, [...start("<the spec>"), turn(LIGHTNING, [{ tool: "read", isError: false }])]);
	const d = decisions(out);
	assert.equal((d[0].decision as { step: string }).step, "lightning-on");
	const next = await r.handle({ type: "route", now: 1, args: "" });
	assert.ok(!next.text?.includes("start-strong"), next.text);
	// The loaded record says it is a sub-task.
	assert.equal(all(out).find((x) => x.type === "loaded")?.subtask, "s1");
});

test("a child router counts the parent's cost so far against the task's ceilings", async () => {
	const seed: SubtaskSeed = {
		id: "s1",
		step: "lightning-on",
		rule: "follow-advice",
		advice: { step: "lightning-on", confidence: 0.6, reasons: [] },
		floors: [],
		costUsd: 10, // far past the hard ceiling
	};
	const r = router({ subtask: seed, engine: fixed("ultra-on") });
	const out = await feed(r, [...start("<the spec>"), turn(LIGHTNING, [{ tool: "edit", isError: false }]), turn(LIGHTNING)]);
	const d = decisions(out);
	assert.equal(d.at(-1)!.rule, "hard-ceiling");
	assert.equal((d.at(-1)!.decision as { step: string }).step, "lightning-off");
	// The child's own receipt counts only the child's calls.
	const end = await r.handle({ type: "agent_end", now: 9 });
	const receipt = end.records.find((x) => x.type === "receipt") as any;
	assert.ok(receipt.cost.total < 1);
});

test("a second delegate call waits until the first child finishes", async () => {
	const queue = serialQueue();
	const log: string[] = [];
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	const first = queue(async () => {
		log.push("first start");
		await gate;
		log.push("first end");
		return 1;
	});
	const second = queue(async () => {
		log.push("second start");
		return 2;
	});
	await new Promise((r) => setTimeout(r, 10));
	assert.deepEqual(log, ["first start"]);
	release();
	assert.deepEqual(await Promise.all([first, second]), [1, 2]);
	assert.deepEqual(log, ["first start", "first end", "second start"]);
	// A failed child does not block the next one.
	await assert.rejects(queue(async () => { throw new Error("boom"); }));
	assert.equal(await queue(async () => 3), 3);
});
