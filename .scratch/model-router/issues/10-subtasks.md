# 10: Sub-tasks via delegate

**What to build:** The second level of routing. The agent can call a `delegate` tool to hand a self-contained piece of work to a fresh context. The plugin rejects a spec missing any of: goal, relevant files, facts already established, constraints, done-when. The routing core decides the child's model and thinking level (sub-task start is a cold moment); the child inherits the parent's path floors and signal floors, and the spec text can only raise them. The child runs as a separate Pi process, one at a time, drawing on the shared rate budget; its final text returns to the parent, and its usage is added to the parent session's totals. Each sub-task writes a sub-task record (spec, decision, child usage).

**Blocked by:** 05, 08

**Status:** done (a `completed` child not yet seen in a container)

- [x] Core test: a spec missing any required field is rejected with a message naming the field
- [x] Core test: a child of a session under a path floor is decided at or above that floor, even if the spec says otherwise
- [x] Core test: the child decision is made as a cold moment (no switch penalty)
- [x] The parent's receipt and totals include the child's usage
- [x] A second `delegate` call waits until the first child finishes
- [~] Container check: one delegated sub-task completes and its sub-task record is in the trace (twice through the cap path, records in the trace; a `completed` child not yet seen, see below)

## Progress (2026-12-11)

Policy and plugin **0.9.0**. Tests: `node --test plugin/test/*.test.ts` gives **98 passing** (12 new in
`subtasks.test.ts`). Every offline box above is covered; the container check is below.

Design decisions (say so if they should change):

- **Policy rule `subtask`** (`start_strong: false`, `max_calls: 30`). `start-strong` does not apply to a
  sub-task: the spec is the plan, and if it did, the engine's advice at sub-task start could never matter. The
  rules engine advises Lightning·on for a sub-task with no edit yet (cheap model, thinking on because the child
  starts without the history); signal floors still give Ultra·on. `POLICY.md` documents it; its "not in this
  version" section (sub-tasks only) is gone.
- **Spec fields** are the tool's parameters: `goal`, `relevant_files`, `facts`, `constraints`, `done_when`
  (text or a list of text). Missing, blank or an empty list = missing. The core rejects the spec, names every
  missing field, writes a `subtask` record with `status: rejected`, and nothing runs; the agent gets an error
  tool result.
- **The child's decision** is made in the parent's core at decision point `subtask_start`: engine consulted on
  the spec (the judge too: ticket 11's last item), `settle` without start-strong or prefer-effort (no current
  model), ceilings on the task's cost so far (soft: no higher than the parent's current step; hard: the
  cheapest step), then floors. No no-switch rule (cold moment, `cold: "sub-task start"` in the record); the
  parent's own current step, pending decision, dwell and switch count are not touched. Latency target not
  applied at the start (the child has no calls yet; its own router applies it).
- **Floors:** the child gets every floor in force (path and signal) plus any path floor its spec text names
  (`textMentions`; for the child only, the parent is not floored by its child's spec). In the child they are
  `inherited` and held for the whole sub-task: an inherited S1 does not lift on a passing test there (the
  child can't see the parent's evidence for S2 at all).
- **The child** is `pi --mode json -p --no-session --provider <current provider> --model <id> --thinking
  <medium|off> --no-extensions -e plugin/index.ts <spec prompt>` (`src/subtask-runner.ts`, adapted from Pi's
  sub-agent example). It runs this plugin with `ROUTER_SUBTASK` (the seed: decided step, rule, advice, floors,
  the parent's cost so far) and its own trace `trace-subtask-<id>.jsonl` (and receipt) next to the parent's;
  rate files inherited; `ROUTER_FORCE_FALLBACK_AFTER` and `ROUTER_RECEIPT_FILE` not passed. Its first
  decision is the seed (rule from the parent, `consulted: false`, point `subtask_start`): no second engine
  call. The ceilings count the seed's cost on top of the child's; the child's receipt counts only its calls.
  No `delegate` tool in a child (one level). The runner stops a child at `max_calls` answered calls (no
  Harbor max-turns extension in the child).
- **If the parent is on the Gemini fallback,** the child still starts on NVIDIA, like a new task, with the
  same chain (`parentOnFallback: true` in the record).
- **One at a time:** Pi runs sibling tool calls concurrently, so `delegate` goes through a serial queue in
  the adapter (`serialQueue`, tested).
- **Usage:** every child call (and failed attempt with usage) goes to `pi.appendUsage({kind: "subtask"})`, and
  to the core as `subtask_end` (calls, failed attempts, and the child's `engine_call` records read from its
  trace). The parent's cost, `session_end` and receipt include it; the receipt has `subtasks {count, calls,
  usd}` and a "Sub-tasks:" line. Child calls are not counted as the parent's model switches, and the
  pinned-to-A estimate prices each context's cache chain separately.
- **Only when routing is on at load** (Best, Judge): A and B have no `delegate` tool, so they stay plain Pi.
  With `/route off` in force, a child runs on the pinned step (rule `routing-off`).
- The `subtask` records: one `started` (spec, decision, floors) and one at the end (`completed`/`failed`/
  `aborted`, spec, decision, usage totals, cost, duration, the child's trace file name).

Container check 1 (2026-12-11): `Best-pyformlang-35-delegate-p090`, a staged copy of pyformlang-35
(`~/Documents/week1/staged-tasks/pyformlang-35-delegate`) whose instruction asks for one `delegate` call to
run the CFG tests. **Reward 1.0.** The agent fixed the bug, then delegated at call 23 with all five fields;
the sub-task was decided Lightning·on (`follow-advice`, no floors), the child loaded the plugin (`loaded`
with `subtask: s1`), its first decision was the seed (`subtask_start`, not consulted), and it wrote its own
trace and receipt. The child could not run the tests: like the parent, it used the base Python (no numpy;
the project lives in `/opt/conda/envs/testbed`) and tried `pip`/`conda install`, which hang offline (killed
by hand after 60 s each). It was stopped at the 30-call cap: end record `failed`, "stopped at the sub-task
call cap (30 calls)", 30 calls, $0.0135. The parent's receipt: "Calls: 70. Sub-tasks: 1 (30 calls, $0.0135),
included in the calls and costs here." The 30 `appendUsage` entries are in the parent's session (the quota
ledger counted 40 + 30). Small finding: the child's trace and receipt count 31 calls, the 31st being the
call in flight when the runner stopped it (`stopReason: aborted`, 0 tokens); the core counts an aborted
`turn_end` as a call.

Harness finding (not the plugin): with no network, a `pip install` or `conda install` hangs until Harbor's
agent timeout. Every configuration can hit it. Not fixed; flagged to the user.

Container check 2 (2026-12-11): `Best-pyformlang-35-delegate-p090-r2`, the same staged task with the
instruction naming `/opt/conda/envs/testbed/bin/python` for the tests. **Reward 1.0.** The parent delegated at
call 31 but did not put the Python path in its spec, so the child again used the base Python, retried
`pip install numpy` and was stopped at the cap: `failed`, 30 calls, $0.0269; parent receipt "Calls: 91.
Sub-tasks: 1 (30 calls, $0.0269)". Correction to check 1: the container is not offline. PyPI is reachable,
but the link is so slow that the 15.7 MB numpy wheel did not download in 50 s; the hand-run watcher killed
each install after 60 s. The installs were never needed (`testbed` has numpy 2.0.2).

Result: checked in a container twice through the cap path (spec accepted, decision, child routed and traced,
cap, usage in the parent's totals, receipt and quota ledger). **Not yet seen in a container: a child that
ends `completed`** and returns a normal report. No further rerun (user's call, 2026-12-11): the gap is the
test environment and what the parent writes in its spec, not the plugin. Box left open.
