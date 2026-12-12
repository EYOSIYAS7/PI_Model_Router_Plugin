import { test } from "node:test";
import assert from "node:assert/strict";
import { createJudgeEngine, parseAdvice, type Completion } from "../src/core/judge.ts";
// Sessions start on the top step here (runTop, START_TOP_POLICY) unless a test says otherwise: these
// tests are about the engine swap, not where a task starts.
import { run as runReal, runTop as run, decisions, turn, START, ULTRA, LIGHTNING, POLICY } from "./helpers.ts";

const judgeUsage = { input: 400, output: 30, cacheRead: 0, cacheWrite: 0 };

/** A stubbed Lightning: returns a fixed answer and counts calls. */
function stubJudge(answer: string | (() => Promise<Completion>)) {
	const calls: { system: string; user: string }[] = [];
	const engine = createJudgeEngine({
		model: LIGHTNING,
		now: () => 0,
		complete: async (system, user) => {
			calls.push({ system, user });
			return typeof answer === "string" ? { text: answer, usage: judgeUsage } : answer();
		},
	});
	return { engine, calls };
}

const EVENTS = [
	...START,
	turn(ULTRA, [{ tool: "read", isError: false }]),
	turn(ULTRA, [{ tool: "edit", isError: false }]),
	turn(LIGHTNING),
	turn(LIGHTNING),
];

test("same events and same policy with either engine: only the advice differs", async () => {
	const rules = decisions(await run(EVENTS));
	const { engine } = stubJudge('{"step": "lightning-off", "confidence": 0.8, "reason": "one-line fix"}');
	const judged = decisions(await run(EVENTS, { engine }));
	const shape = (d: Record<string, unknown>[]) => d.map((r) => [r.call, (r.decision as { step: string }).step, r.rule, r.policyVersion]);
	assert.deepEqual(shape(judged), shape(rules));
	assert.notDeepEqual(
		judged.map((r) => r.advice),
		rules.map((r) => r.advice),
	);
	assert.ok(judged.every((r) => r.engine === "judge"));
});

test("the judge is asked once, at task start, and its advice stands for later calls", async () => {
	const { engine, calls } = stubJudge('{"step": "lightning-off", "confidence": 0.8, "reason": "small fix"}');
	const out = await run(EVENTS, { engine });
	assert.equal(calls.length, 1);
	assert.match(calls[0].user, /is_regular_expander/); // it reads the task text
	const d = decisions(out);
	assert.deepEqual(
		d.map((r) => r.consulted),
		[true, false, false, false],
	);
});

test("the judge's own call is recorded: usage in the decision record and an engine_call record", async () => {
	const { engine } = stubJudge('{"step": "flash-on", "confidence": 0.7, "reason": "tricky"}');
	const out = await run(EVENTS, { engine });
	const recs = out.flatMap((s) => s.records);
	const ec = recs.filter((r) => r.type === "engine_call");
	assert.equal(ec.length, 1);
	assert.equal(ec[0].model, LIGHTNING);
	assert.deepEqual(ec[0].usage, judgeUsage);
	assert.deepEqual(decisions(out)[0].engineUsage, judgeUsage);
});

test("the policy clamps the judge: advice of Lightning at task start still starts on Flash·on", async () => {
	const { engine } = stubJudge('{"step": "lightning-off", "confidence": 0.99, "reason": "trivial"}');
	const out = await run([...START, turn(ULTRA)], { engine });
	assert.deepEqual(out[1].commands, [
		{ type: "set_model", provider: "google", id: ULTRA },
		{ type: "set_thinking", on: true },
	]);
	assert.equal(decisions(out)[0].rule, "start-step");
});

test("on the real policy the judge is clamped the other way: advice of Flash·on at task start still starts on Lightning·on", async () => {
	const { engine } = stubJudge('{"step": "flash-on", "confidence": 0.99, "reason": "hard"}');
	const out = await runReal([...START, turn(LIGHTNING)], { engine });
	assert.deepEqual(out[1].commands, [
		{ type: "set_model", provider: "nvidia", id: LIGHTNING },
		{ type: "set_thinking", on: true },
	]);
	assert.equal(decisions(out)[0].rule, "start-step");
});

test("judge advises Flash·on: after the first edit the session stays on Flash·on (follow-advice)", async () => {
	const { engine } = stubJudge('{"step": "flash-on", "confidence": 0.7, "reason": "design-heavy"}');
	const d = decisions(await run(EVENTS, { engine }));
	assert.deepEqual(
		d.map((r) => r.rule),
		["start-step", "start-step", "follow-advice", "follow-advice"],
	);
	assert.ok(d.every((r) => (r.decision as { model: string }).model === ULTRA));
});

test("a failed or nonsense judge answer falls back to the strongest step, with the error recorded", async () => {
	for (const answer of [
		"I think lightning is fine",
		'{"step": "gpt-9", "confidence": 1}',
		async () => {
			throw new Error("HTTP 429");
		},
	]) {
		const { engine } = stubJudge(answer as string);
		const out = await run(EVENTS, { engine });
		const d = decisions(out);
		assert.equal((d[0].advice as { step: string }).step, "flash-on");
		assert.equal((d[0].advice as { confidence: number }).confidence, 0);
		assert.ok(out.flatMap((s) => s.records).find((r) => r.type === "engine_call")?.error);
		assert.ok(d.every((r) => (r.decision as { model: string }).model === ULTRA));
	}
});

test("the judge's call waits its turn under the session's rate limit", async () => {
	const waits: number[] = [];
	const { engine } = stubJudge('{"step": "lightning-off", "confidence": 0.8, "reason": "x"}');
	const { createRouter } = await import("../src/core/router.ts");
	const r = createRouter({
		policyText: POLICY,
		fallbackPinned: { provider: "nvidia", id: ULTRA },
		engine,
		sleep: async (ms) => {
			waits.push(ms);
		},
	});
	await r.handle(START[0]);
	for (let i = 0; i < 30; i++) await r.handle({ type: "before_request", now: 0 });
	const task = await r.handle({ type: "task_start", now: 1000, taskText: "t" });
	assert.deepEqual(waits, [59_000]);
	assert.equal(task.records[0].type, "rate_wait");
});

test("parseAdvice reads the first JSON object and rejects unknown steps and bad confidence", () => {
	const steps = ["flash-on", "lightning-off"];
	assert.deepEqual(parseAdvice('Sure: {"step":"lightning-off","confidence":0.5,"reason":"r"} done', steps), {
		step: "lightning-off",
		confidence: 0.5,
		reasons: ["r"],
	});
	assert.equal(parseAdvice('{"step":"lightning-off","confidence":2}', steps), null);
	assert.equal(parseAdvice('{"step":"opus","confidence":0.5}', steps), null);
	assert.equal(parseAdvice("no json", steps), null);
});
