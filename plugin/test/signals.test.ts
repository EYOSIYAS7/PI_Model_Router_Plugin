// Ticket 05: signal floors S1 (failing tests twice, an edit between) and S2 (same region edited
// three times), and step-down after they lift. Driven through the core's inputs only.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { CoreEvent, ToolOutcome } from "../src/core/router.ts";
import { createJudgeEngine } from "../src/core/judge.ts";
import { isTestCommand, parsePatch, shiftRange, testResult } from "../src/core/signals.ts";
import { loadPolicy } from "../src/core/policy.ts";
import { POLICY, ULTRA, LIGHTNING, run, decisions } from "./helpers.ts";

const TESTS = loadPolicy(POLICY).rules.failingTests.testCommands;
const step = (r: Record<string, unknown>) => (r.decision as { step: string }).step;
const ROOT = "/testbed";
const start = (taskText = "Fix the bound in is_regular_expander."): CoreEvent[] => [
	{ type: "session_start", now: 0 },
	{ type: "task_start", now: 0, taskText, root: ROOT },
];
function call(model: string, tools: ToolOutcome[] = []): CoreEvent {
	return {
		type: "turn_end",
		now: 0,
		served: { provider: "nvidia", id: model },
		usage: { input: 2000, output: 100, cacheRead: 4224, cacheWrite: 0 },
		stopReason: "toolUse",
		tools,
	};
}
/** A successful edit replacing `n` lines from `line` (a unified patch like Pi's edit tool reports). */
function edit(path: string, line = 40, n = 1, added = n): ToolOutcome {
	const minus = Array.from({ length: n }, (_, i) => `-old ${i}`);
	const plus = Array.from({ length: added }, (_, i) => `+new ${i}`);
	const patch = [`--- ${path}`, `+++ ${path}`, `@@ -${line - 1},${n + 2} +${line - 1},${added + 2} @@`, " ctx", ...minus, ...plus, " ctx"].join("\n");
	return { tool: "edit", isError: false, path, patch };
}
const FAIL_OUT = "FAILED tests/test_x.py::test_bound - AssertionError\n===== 1 failed, 4 passed in 0.31s =====";
const PASS_OUT = "===== 5 passed in 0.29s =====";
const pytest = (ok: boolean, command = "cd /testbed && python -m pytest tests/test_x.py -q"): ToolOutcome => ({
	tool: "bash",
	isError: !ok,
	command,
	output: ok ? PASS_OUT : FAIL_OUT + "\n\nCommand exited with code 1",
});
const recs = (out: Awaited<ReturnType<typeof run>>, type: string) => out.flatMap((s) => s.records).filter((r) => r.type === type);

test("S1: two failing test runs with an edit between → Flash·on, rule s1-failing-tests recorded", async () => {
	const out = await run([
		...start(),
		call(ULTRA, [edit("src/graph.py")]),
		call(ULTRA, [pytest(false)]),
		call(ULTRA),
		call(LIGHTNING, [edit("src/graph.py", 80)]),
		call(LIGHTNING, [pytest(false)]),
		call(ULTRA),
	]);
	const d = decisions(out);
	assert.equal(step(d[4]), "lightning-off"); // on Lightning before the second failure
	assert.equal(step(d[5]), "flash-on");
	assert.equal(d[5].rule, "s1-failing-tests");
	assert.equal(d[5].point, "step_up_signal");
	assert.equal(d[5].refused, null); // a floor bypasses min-dwell (one call on Lightning)
	const fl = recs(out, "floor");
	assert.equal(fl.length, 1);
	assert.equal(fl[0].kind, "signal");
	assert.match(String(fl[0].trigger), /test run failed again after an edit/);
});

test("S1 needs the edit in between: two failures in a row with no edit raise nothing", async () => {
	const out = await run([...start(), call(ULTRA, [edit("a.py")]), call(ULTRA, [pytest(false)]), call(ULTRA, [pytest(false)])]);
	assert.equal(recs(out, "floor").length, 0);
});

test("S1 counts a piped test run by its summary (pytest | tail exits 0)", async () => {
	const piped = (output: string): ToolOutcome => ({ tool: "bash", isError: false, command: "python -m pytest -q 2>&1 | tail -5", output });
	const out = await run([...start(), call(ULTRA, [edit("a.py")]), call(ULTRA, [piped(FAIL_OUT)]), call(ULTRA, [edit("a.py", 90), piped(FAIL_OUT)])]);
	assert.deepEqual(recs(out, "floor").map((r) => r.id), ["s1-failing-tests"]);
});

test("S1 lifts after a passing test run; the step-down that follows still obeys the no-switch rules", async () => {
	const out = await run([
		...start(),
		call(ULTRA, [edit("a.py")]),
		call(ULTRA, [pytest(false)]),
		call(ULTRA),
		call(LIGHTNING, [edit("a.py", 80)]),
		call(LIGHTNING, [pytest(false)]), // S1
		call(ULTRA, [edit("a.py", 120)]),
		call(ULTRA, [pytest(true)]), // lifts
		call(ULTRA),
		call(ULTRA),
		call(ULTRA),
	]);
	const d = decisions(out);
	assert.equal(d[6].rule, "s1-failing-tests"); // decided before call 7's passing run
	const lifted = recs(out, "floor_lifted");
	assert.equal(lifted.length, 1);
	assert.equal(lifted[0].id, "s1-failing-tests");
	assert.equal(lifted[0].reason, "a test run passed");
	// Call 8: the advice is Lightning·off, but only 2 calls on Flash-Lite since the switch: min-dwell
	// refuses the model change, so it stays on Flash·on (Flash-Lite has no thinking-off step).
	assert.equal(step(d[7]), "flash-on");
	assert.equal(d[7].rule, "min-dwell");
	assert.deepEqual(d[7].floors, []);
	assert.ok(d.slice(8).some((r) => step(r) === "lightning-off"), d.map(step).join(","));
});

test("S2: three overlapping edits to one region → Flash·on, rule s2-same-region recorded", async () => {
	const out = await run([
		...start(),
		call(ULTRA, [edit("src/graph.py", 40, 3)]),
		call(ULTRA),
		call(ULTRA),
		call(LIGHTNING, [edit("src/graph.py", 41, 1)]),
		call(LIGHTNING, [edit("/testbed/src/graph.py", 42, 2)]),
		call(ULTRA),
	]);
	const d = decisions(out);
	assert.equal(step(d[4]), "lightning-off");
	assert.equal(step(d[5]), "flash-on");
	assert.equal(d[5].rule, "s2-same-region");
	const fl = recs(out, "floor");
	assert.equal(fl.length, 1);
	assert.equal(fl[0].trigger, "3 edits to src/graph.py lines 40-43");
});

test("S2: edits to other lines or other files do not add up", async () => {
	const out = await run([
		...start(),
		call(ULTRA, [edit("a.py", 10)]),
		call(ULTRA, [edit("a.py", 30)]),
		call(ULTRA, [edit("b.py", 10)]),
		call(ULTRA, [edit("a.py", 50)]),
	]);
	assert.equal(recs(out, "floor").length, 0);
});

test("S2 follows a region that earlier edits moved down the file", async () => {
	const out = await run([
		...start(),
		call(ULTRA, [edit("a.py", 100)]),
		call(ULTRA, [edit("a.py", 10, 1, 21)]), // 20 lines added above: line 100 is now 120
		call(ULTRA, [edit("a.py", 120)]),
		call(ULTRA, [edit("a.py", 120)]),
	]);
	assert.deepEqual(recs(out, "floor").map((r) => r.trigger), ["3 edits to a.py lines 120-120"]);
});

test("S2 lifts after two calls with no edit to the region (edits elsewhere don't count)", async () => {
	const out = await run([
		...start(),
		call(ULTRA, [edit("a.py", 40)]),
		call(ULTRA, [edit("a.py", 40)]),
		call(ULTRA, [edit("a.py", 40)]), // S2 raised
		call(ULTRA, [edit("a.py", 40)]), // still editing it: quiet count resets
		call(ULTRA, [edit("b.py", 40)]), // quiet 1
		call(ULTRA), // quiet 2: lifted
		call(ULTRA, [edit("a.py", 40)]), // one more edit there does not raise it again at once
		call(ULTRA),
	]);
	const lifted = recs(out, "floor_lifted");
	assert.equal(lifted.length, 1);
	assert.equal(lifted[0].afterCall, 6);
	assert.match(String(lifted[0].reason), /2 calls with no edit to a\.py lines 40-40/);
	assert.equal(recs(out, "floor").length, 1);
	const d = decisions(out);
	assert.ok(d.slice(3, 6).every((r) => r.rule === "s2-same-region"), d.map((r) => r.rule).join(","));
	assert.notEqual(d[6].rule, "s2-same-region");
});

test("a lone failed command (a search with no match) raises no floor", async () => {
	const grep: ToolOutcome = { tool: "bash", isError: true, command: "grep -rn is_regular_expander src/", output: "Command exited with code 1" };
	const out = await run([...start(), call(ULTRA, [edit("a.py")]), call(ULTRA, [grep]), call(ULTRA, [edit("a.py", 90)]), call(ULTRA, [grep]), call(ULTRA)]);
	assert.equal(recs(out, "floor").length, 0);
	const d = decisions(out);
	assert.equal(d[4].inputs && (d[4].inputs as { lastCallFailedCommand: boolean }).lastCallFailedCommand, true); // an engine input only
	assert.ok(d.every((r) => !/^s\d-/.test(String(r.rule))));
});

test("a path floor is still in force after every signal floor has lifted", async () => {
	const out = await run([
		...start("Login fails: see auth/login.py."),
		call(ULTRA, [edit("auth/login.py", 40)]),
		call(ULTRA, [edit("auth/login.py", 40), pytest(false)]),
		call(ULTRA, [edit("auth/login.py", 40), pytest(false)]), // S1 and S2
		call(ULTRA, [pytest(true)]), // S1 lifts
		call(ULTRA), // S2 lifts
		call(ULTRA),
		call(ULTRA),
	]);
	assert.deepEqual(recs(out, "floor").map((r) => r.id).sort(), ["floor-auth", "s1-failing-tests", "s2-same-region"]);
	assert.deepEqual(recs(out, "floor_lifted").map((r) => r.id).sort(), ["s1-failing-tests", "s2-same-region"]);
	const d = decisions(out);
	assert.ok(d.every((r) => step(r) === "flash-on"), d.map(step).join(","));
	const last = d[d.length - 1];
	assert.equal(last.rule, "floor-auth");
	assert.deepEqual((last.floors as { id: string }[]).map((f) => f.id), ["floor-auth"]);
});

test("the judge is asked at task start and when a signal floor is raised, nowhere else", async () => {
	let asked = 0;
	const judge = createJudgeEngine({
		model: LIGHTNING,
		now: () => 0,
		complete: async () => {
			asked++;
			return { text: '{"step":"lightning-off","confidence":0.7,"reason":"small fix"}', usage: null };
		},
	});
	const out = await run(
		[
			...start(),
			call(ULTRA, [edit("a.py", 40)]),
			call(ULTRA, [edit("a.py", 40)]),
			call(ULTRA, [edit("a.py", 40)]), // S2: asked
			call(ULTRA),
			call(ULTRA), // lifted: not asked
			call(ULTRA),
		],
		{ engine: judge },
	);
	assert.equal(asked, 2);
	assert.deepEqual(recs(out, "engine_call").map((r) => r.point), ["task_start", "step_up_signal"]);
	// The floor clamps the judge's cheap advice.
	assert.equal(step(decisions(out)[3]), "flash-on");
});

test("test-run detection: the policy's commands, after cd, VAR=x, timeout and folders", () => {
	for (const c of [
		"pytest",
		"cd /testbed && python -m pytest tests/test_a.py -x 2>&1 | tail -30",
		"PYTHONPATH=. timeout 300 python3.11 -m pytest -q",
		"/opt/venv/bin/pytest tests",
		"python tests/runtests.py admin_views",
		"python -m unittest discover",
		"tox -e py311",
	]) {
		assert.ok(isTestCommand(c, TESTS), c);
	}
	for (const c of ["grep -rn pytest .", "pip install pytest", "cat pytest.ini", "python setup.py build", "ls tests"]) {
		assert.ok(!isTestCommand(c, TESTS), c);
	}
});

test("test results: exit status first, then the summary; `pytest | head` with no summary is unknown", () => {
	const cmd = "python -m pytest | head -20";
	assert.equal(testResult({ command: cmd, isError: true, output: "boom" }, TESTS), "fail");
	assert.equal(testResult({ command: cmd, isError: false, output: FAIL_OUT }, TESTS), "fail");
	assert.equal(testResult({ command: cmd, isError: false, output: PASS_OUT }, TESTS), "pass");
	assert.equal(testResult({ command: cmd, isError: false, output: "collecting ... tests/test_a.py ..." }, TESTS), null);
	assert.equal(testResult({ command: cmd, isError: true, output: "no tests ran in 0.01s" }, TESTS), null);
	assert.equal(testResult({ command: "python -m unittest", isError: false, output: "Ran 3 tests\n\nFAILED (failures=1)" }, TESTS), "fail");
	assert.equal(testResult({ command: "ls", isError: true }, TESTS), null);
});

test("patch parsing: changed lines without context, and line shifts", () => {
	const p = "--- a\n+++ a\n@@ -8,5 +8,6 @@\n ctx\n ctx\n-old\n+new\n+new2\n ctx\n ctx\n@@ -30,3 +31,2 @@\n ctx\n-gone\n ctx";
	const h = parsePatch(p);
	assert.deepEqual(h.map((x) => x.changed), [
		{ start: 10, end: 11 },
		{ start: 32, end: 32 },
	]);
	assert.deepEqual(shiftRange({ start: 20, end: 22 }, h), { start: 21, end: 23 });
	assert.deepEqual(shiftRange({ start: 50, end: 50 }, h), { start: 50, end: 50 });
	assert.deepEqual(shiftRange({ start: 5, end: 6 }, h), { start: 5, end: 6 });
});

// Policy 0.10.0 (ticket 14, anyio-1121 tuning run): a scratch file is not progress, and a stall
// brings the strongest step back.
const write = (path: string): ToolOutcome => ({ tool: "write", isError: false, path });

test("scratch-files: writing a repro script does not end start-step; the first real edit does", async () => {
	const out = await run([
		...start(),
		call(LIGHTNING, [write("/testbed/test_repro.py")]),
		call(LIGHTNING, [write("/tmp/check.py"), edit("/testbed/reproduce_bug.py")]),
		call(LIGHTNING, [edit("/testbed/src/graph.py")]),
		call(LIGHTNING),
	]);
	const d = decisions(out);
	assert.equal(step(d[1]), "lightning-on");
	assert.equal(d[1].rule, "start-step");
	assert.equal((d[1].inputs as { successfulEdits: number }).successfulEdits, 0);
	assert.equal(d[2].rule, "start-step");
	assert.notEqual(d[3].rule, "start-step"); // a real edit: the plan exists
	assert.equal((d[3].inputs as { successfulEdits: number }).successfulEdits, 1);
	assert.deepEqual(
		recs(out, "scratch_edit").map((r) => r.path),
		["test_repro.py", "/tmp/check.py", "reproduce_bug.py"],
	);
	assert.ok(recs(out, "scratch_edit").every((r) => r.rule === "scratch-files"));
});

test("s3-stalled: 8 calls in a row without a real edit → Flash·on; the next real edit lifts it", async () => {
	const idle = Array.from({ length: 8 }, () => call(LIGHTNING, [write("/testbed/test_repro.py")]));
	const out = await run([...start(), call(ULTRA, [edit("/testbed/src/graph.py")]), ...idle, call(ULTRA, [edit("/testbed/src/graph.py", 90)]), call(ULTRA)]);
	const d = decisions(out);
	assert.notEqual(d[1].rule, "start-step");
	assert.notEqual(d[8].rule, "s3-stalled"); // 7 calls without an edit: not yet
	assert.equal(step(d[8]).startsWith("lightning"), true);
	assert.equal(step(d[9]), "flash-on");
	assert.equal(d[9].rule, "s3-stalled");
	assert.equal(d[9].point, "step_up_signal");
	assert.deepEqual(recs(out, "floor").map((r) => [r.id, r.afterCall]), [["s3-stalled", 9]]);
	assert.deepEqual(recs(out, "floor_lifted").map((r) => [r.id, r.afterCall]), [["s3-stalled", 10]]);
	assert.notEqual(d[10].rule, "s3-stalled");
});

// Policy 0.11.0: start-step is Lightning·on, so a slow start must reach the top step too.
test("s3-stalled before the first edit: 15 calls without a real edit (scratch files don't count) → Flash·on; the first real edit lifts it", async () => {
	const reading = Array.from({ length: 15 }, (_, i) => call(LIGHTNING, i === 3 ? [write("/testbed/reproduce.py")] : []));
	const out = await run([...start(), ...reading, call(ULTRA, [edit("/testbed/src/graph.py")]), call(LIGHTNING)]);
	const d = decisions(out);
	// Calls 1-15 on Lightning·on (start-step); call 16 on Flash·on, raised after call 15.
	assert.ok(d.slice(0, 15).every((x) => step(x) === "lightning-on" && x.rule === "start-step"));
	assert.equal(step(d[15]), "flash-on");
	assert.equal(d[15].rule, "s3-stalled");
	assert.equal(d[15].point, "step_up_signal");
	assert.deepEqual(recs(out, "floor").map((r) => [r.id, r.afterCall, r.trigger]), [["s3-stalled", 15, "15 calls and no successful edit yet"]]);
	// The edit on call 16 lifts it.
	assert.deepEqual(recs(out, "floor_lifted").map((r) => [r.id, r.afterCall]), [["s3-stalled", 16]]);
	assert.notEqual(d[16].rule, "s3-stalled");
});
