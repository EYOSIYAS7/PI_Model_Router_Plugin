import { test } from "node:test";
import assert from "node:assert/strict";
import { createRouter, type Engine } from "../src/core/router.ts";
import { POLICY, ULTRA, LIGHTNING, PIN, usage, noSleep, turn, START, run, runTop, decisions } from "./helpers.ts";

const EDIT = { tool: "edit", isError: false };
const READ = { tool: "read", isError: false };
const FAILED_CMD = { tool: "bash", isError: true };
const step = (r: Record<string, unknown>) => (r.decision as { step: string }).step;
const SET_LIGHTNING_ON = [
	{ type: "set_model", provider: "nvidia", id: LIGHTNING },
	{ type: "set_thinking", on: true },
];

/** An engine that advises these steps in turn (the last one from then on). */
const inTurn = (...s: string[]): Engine => {
	let i = 0;
	return {
		name: "fixed",
		consultedAt: ["task_start", "after_call"],
		advise: async () => ({ advice: { step: s[Math.min(i++, s.length - 1)], confidence: 1, reasons: ["test"] } }),
	};
};

/** An engine that always advises one step, to drive the policy evaluator directly. */
const always = (s: string): Engine => ({
	name: "fixed",
	consultedAt: ["task_start", "after_call"],
	advise: async () => ({ advice: { step: s, confidence: 1, reasons: ["test"] } }),
});

test("first record proves the plugin loaded; the task starts on Lightning·on (start-step), decided when the task arrives", async () => {
	const [start, task] = await run(START);
	assert.equal(start.records[0].type, "loaded");
	assert.equal(start.records[0].policyVersion, "0.11.0");
	assert.equal(start.records[0].engine, "rules");
	assert.equal(start.records[0].pinned, "flash-on");
	assert.deepEqual(task.commands, SET_LIGHTNING_ON);
});

test("Lightning·on before a successful edit, Lightning·off from the next call on (a thinking change only)", async () => {
	const out = await run([
		...START,
		turn(LIGHTNING, [READ]),
		turn(LIGHTNING, [READ]),
		turn(LIGHTNING, [EDIT]),
		turn(LIGHTNING, [READ]),
		turn(LIGHTNING, [EDIT]),
	]);
	// Commanded at the end of the call that made the edit, so it reaches the next request.
	assert.deepEqual(out[4].commands, [{ type: "set_thinking", on: false }]);
	assert.deepEqual(out[5].commands, []);
	const d = decisions(out);
	assert.deepEqual(
		d.map((r) => [r.call, step(r), r.rule]),
		[
			[1, "lightning-on", "start-step"],
			[2, "lightning-on", "start-step"],
			[3, "lightning-on", "start-step"],
			[4, "lightning-off", "follow-advice"],
			[5, "lightning-off", "follow-advice"],
		],
	);
	assert.equal((d[3].decision as { switched: boolean }).switched, false);
	assert.equal((d[3].decision as { effortChanged: boolean }).effortChanged, true);
	assert.ok(d.every((r) => r.applied === true));
});

test("rules engine: a failed command, or 3 calls without an edit, steps up to Lightning·on; an effort change only", async () => {
	const out = await run([
		...START,
		turn(LIGHTNING, [READ]),
		turn(LIGHTNING, [READ]),
		turn(LIGHTNING, [EDIT]), // -> lightning-off
		turn(LIGHTNING, [FAILED_CMD]), // weak signal -> lightning-on
		turn(LIGHTNING, [EDIT]), // edit succeeded, no failure -> lightning-off
		turn(LIGHTNING, [READ]),
		turn(LIGHTNING, [READ]),
		turn(LIGHTNING, [READ]), // 3 calls without an edit -> lightning-on
	]);
	const d = decisions(out);
	assert.deepEqual(d.map(step), [
		"lightning-on",
		"lightning-on",
		"lightning-on",
		"lightning-off",
		"lightning-on",
		"lightning-off",
		"lightning-off",
		"lightning-off",
	]);
	assert.deepEqual(out[5].commands, [{ type: "set_thinking", on: true }]);
	assert.equal((d[4].decision as { effortChanged: boolean }).effortChanged, true);
	assert.equal((d[4].decision as { switched: boolean }).switched, false);
	assert.deepEqual(out[9].commands, [{ type: "set_thinking", on: true }]);
});

test("prefer-effort: advice one step away on the other model becomes an effort change on this one", async () => {
	// From Lightning·off, advice Flash·off (one step above Lightning·on): change only the thinking.
	const out = await run([...START, turn(LIGHTNING, [EDIT]), turn(LIGHTNING), turn(LIGHTNING)], { engine: inTurn("lightning-off", "lightning-off", "flash-off") });
	const d = decisions(out);
	assert.equal(step(d[1]), "lightning-off");
	assert.equal(step(d[2]), "lightning-on");
	assert.equal(d[2].rule, "prefer-effort");
	assert.deepEqual(out[3].commands, [{ type: "set_thinking", on: true }]);
	assert.equal((d[2].advice as { step: string }).step, "flash-off"); // the advice stays on record
});

test("prefer-effort does not hold when the nearest step on this model is too far: the model switches", async () => {
	// Start on Flash·on (START_TOP_POLICY): advice Lightning·off is two steps below Flash·off.
	const out = await runTop([...START, turn(ULTRA), turn(ULTRA), turn(ULTRA, [EDIT]), turn(LIGHTNING)], {
		engine: always("lightning-off"),
	});
	const d = decisions(out);
	assert.equal(step(d[3]), "lightning-off");
	assert.equal(d[3].rule, "follow-advice");
});

test("an unknown advised step counts as the pinned step", async () => {
	// The pinned step is Flash·on; from Flash·on (START_TOP_POLICY) no no-switch rule is involved.
	const out = await runTop([...START, turn(ULTRA, [EDIT]), turn(ULTRA)], { engine: always("gpt-9-max") });
	assert.equal(step(decisions(out)[1]), "flash-on");
});

test("a failed edit does not count", async () => {
	const out = await run([...START, turn(ULTRA, [{ tool: "edit", isError: true }]), turn(ULTRA)]);
	assert.deepEqual(out[2].commands, []);
	assert.equal(decisions(out)[1].rule, "start-step");
});

test("decision records carry the call's usage, what the request sent, and flag a call that went elsewhere", async () => {
	const r = createRouter({ policyText: POLICY, fallbackPinned: PIN, sleep: noSleep });
	for (const e of START) await r.handle(e);
	await r.handle({ type: "before_request", now: 0, sent: { model: ULTRA, thinking: false } });
	const out = await r.handle(turn(LIGHTNING));
	const [d] = out.records.filter((x) => x.type === "decision");
	assert.deepEqual(d.usage, usage);
	assert.deepEqual(d.sent, { model: ULTRA, thinking: false });
	assert.equal(d.served, LIGHTNING);
	assert.equal(d.applied, false);
});

test("a request that went out with the wrong thinking flag is not 'applied'", async () => {
	const r = createRouter({ policyText: POLICY, fallbackPinned: PIN, sleep: noSleep });
	for (const e of START) await r.handle(e);
	await r.handle({ type: "before_request", now: 0, sent: { model: ULTRA, thinking: false } });
	const [d] = (await r.handle(turn(ULTRA))).records.filter((x) => x.type === "decision");
	assert.equal(d.applied, false);
});

test("agent end closes the trace with the decision ids", async () => {
	const out = await run([...START, turn(ULTRA), { type: "agent_end", now: 0 }]);
	const end = out[3].records[0];
	assert.equal(end.type, "session_end");
	assert.deepEqual(end.decisions, ["d1"]);
});

test("an unreadable policy pins the session to the fallback model, with the error in the first record", async () => {
	const bad = [
		"models: {}",
		POLICY.replace('version: "0.11.0"', ""),
		POLICY + "\nsurprise: 1\n",
		POLICY.replace("- id: follow-advice", "- id: follow-the-vibes"),
		POLICY.replace("within_steps: 1", "within_steps: -1"),
		POLICY.replace("thinking: off", "thinking: maybe"),
	];
	for (const policyText of bad) {
		const out = await run([...START, turn(ULTRA, [EDIT])], { policyText });
		assert.deepEqual(out[0].commands, [{ type: "set_model", ...PIN }], policyText.slice(0, 40));
		assert.equal(out[0].records[0].policyVersion, null);
		assert.ok(out[0].records[0].error);
		assert.deepEqual(out[1], { commands: [], records: [] });
		assert.deepEqual(out[2], { commands: [], records: [] });
	}
});

test("rate limit: the 31st request inside one minute waits until the oldest leaves the window", async () => {
	const r = createRouter({ policyText: POLICY, fallbackPinned: PIN, sleep: noSleep });
	await r.handle({ type: "session_start", now: 0 });
	for (let i = 0; i < 30; i++) assert.deepEqual((await r.handle({ type: "before_request", now: i * 1000 })).commands, []);
	const held = await r.handle({ type: "before_request", now: 30_000 });
	assert.deepEqual(held.commands, [{ type: "wait", ms: 30_000 }]);
	assert.equal(held.records[0].type, "rate_wait");
	// After the window has moved on, requests go straight through again.
	assert.deepEqual((await r.handle({ type: "before_request", now: 200_000 })).commands, []);
});

test("rate limit holds even when the policy cannot be read", async () => {
	const r = createRouter({ policyText: "nonsense: [", fallbackPinned: PIN });
	for (let i = 0; i < 30; i++) await r.handle({ type: "before_request", now: 0 });
	assert.equal((await r.handle({ type: "before_request", now: 0 })).commands[0].type, "wait");
});

test("routing off (configurations A and B): no switch, no decision records, rate limit still on", async () => {
	const r = createRouter({ policyText: POLICY, fallbackPinned: PIN, routing: false });
	const start = await r.handle({ type: "session_start", now: 0 });
	assert.deepEqual(start.commands, []);
	assert.equal(start.records[0].routing, "off");
	assert.deepEqual(await r.handle(START[1]), { commands: [], records: [] });
	assert.deepEqual(await r.handle(turn(ULTRA, [EDIT])), { commands: [], records: [] });
	for (let i = 0; i < 30; i++) await r.handle({ type: "before_request", now: 0 });
	assert.equal((await r.handle({ type: "before_request", now: 0 })).commands[0].type, "wait");
});
