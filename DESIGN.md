# Design

A Pi 1.8.0 extension (`plugin/`) that picks, before every LLM call, which model answers and whether it thinks.
Two models from two companies: NVIDIA's Nemotron 3.5 Lightning (cheap) and Google's Gemini 3.5 Flash-Lite
(stronger, 5x the input and 15.6x the output list price). The rules are in `plugin/policy.yaml`, explained in
`POLICY.md`; this page is how the code applies them.

## Shape: a pure core behind a thin adapter

`plugin/src/core/router.ts` is a state machine with no Pi in it. It takes events (`task_start`, `before_request`,
`turn_end`, `compaction`, `subtask_start`, refusals) and returns commands (`set_model`, `set_thinking`, `wait`)
and trace records. `plugin/src/pi-adapter.ts` turns Pi's hooks into those events and the commands into
`pi.setModel` / `pi.setThinkingLevel`. All 106 tests drive the core through events against the real
`policy.yaml`; none needs Pi or a network.

## Engines and their shared interface

An engine advises; the policy decides (`Engine` in `router.ts`):
`advise({point, features, taskText, steps}) → {advice: {step, confidence, reasons}, call?}`, plus the
decision points where it is consulted. Elsewhere its last advice stands.

- **Rules engine** (used in Best). Reads only the session features (successful edits, calls since the last edit,
  whether the last command failed, test results, signal floors, current step, cost, latency). Never the task
  text. Picks by ladder position: the top step under a signal floor, the second-weakest (Lightning·on) to read
  and plan or when progress is weak, the weakest (Lightning·off) while edits succeed. No LLM call.
- **Judge engine** (tuning only). Asks Lightning, with the task text (cut to a limit, marked as data) and the
  same features, which step fits; consulted at task start, at a sub-task's start and when a signal floor is
  raised. A failed or unparsable answer means the strongest step. Its calls are counted in cost and receipts.

## Levels of routing and the context each receives

| Level | When | What decides, with what context |
|---|---|---|
| Task | `task_start`, before call 1 | `start-step` (Lightning·on until the first real edit); the judge would see the task text |
| Call | every `turn_end` | engine on the session features, then the policy: floors, ceilings, latency, no-switch rules |
| Compaction | Pi compacted the context | re-decides the next call as a cold moment (the cache is gone) |
| Sub-task | the agent's `delegate` tool | a fresh Pi process on a written spec (goal, files, facts, constraints, done-when); the engine advises on the spec; floors in force are inherited |

## Switch-cost model

`plugin/src/core/estimator.ts`, list prices from `plugin/prices.json`. Before each call, for the current model
and the other one:

- **Stay** = expected cached tokens x cache-read price + the rest of the prefix x input price + expected output
  x output price. Expected cached = ⌊previous prompt on this model ÷ B⌋ x B, B being the provider's cache block
  (Lightning 2,112, measured 2026-12-08; Flash-Lite 2,035, measured on the 0.11.0 tuning runs). 0 when cold: the
  model's first call, after a compaction, or idle past `cache_lifetime_minutes` (5, provisional).
- **Switch** = the whole prefix x the new model's input price x write premium (1.0) + expected output.
- **Payback**: a switch is taken only if one cold call plus `within_calls − 1` warm calls on the new model cost no
  more than `within_calls` warm calls staying (5), unless the current cache is already cold.

Each decision record carries both estimates and, after the call, the usage the provider reported.
`harness/estimates.py` compares them: on the held-out Best runs, estimates are 2% low over 261 calls
(Flash-Lite 4% low, Lightning 3% high); switch estimates alone are 133% high because a switch back to a model
often finds its cache still warm (`RESULTS.md`, Switch economics; `KNOWN_GAPS.md`).

## What each switch loses

- **A model change** loses the provider's prompt cache: the new model reads the whole prefix uncached (Lightning
  and Gemini caches are per model). On a 40K-token prefix that is about $0.012 on Flash-Lite, against $0.0012
  warm. The no-switch rules bound it: `min-dwell` (3 calls), `switch-cap` (4 per task), `payback` (5 calls).
- **A thinking change on the same model** keeps the cache on Lightning (switch experiment, finding 2), so
  `prefer-effort` turns a nearby model change into a thinking change. It loses only the reasoning tokens.
- **Gemini's thought signatures**: Pi's history from Lightning has no Gemini signatures; the adapter adds the
  placeholder Gemini accepts (`sign_tool_calls`, observed 2026-12-08, undocumented; `KNOWN_GAPS.md`).

## Compaction

The plugin never starts one. When Pi compacts, the adapter sends a `compaction` event: the core writes a
compaction record, marks every model's cache cold, and re-decides the next call at a cold moment, where payback
cannot refuse a switch. If the decision already sent for that call is replaced, the record says which.

## When a model change takes effect, and how we tested it

At the very next LLM call. Decisions are made at `turn_end` and applied with `pi.setModel` /
`pi.setThinkingLevel` before Pi builds the next request (ADR 0002). We chose this over Pi's `context` hook after
the switch experiment showed a change made there arrives one call late (finding 1), and over a virtual model
because it needs no model id through Harbor's `-m` flag.

Tested three ways: (1) the switch experiment (`docs/observations/2026-12-08-model-switch-experiment.md`), which
logged the model that served each call after a scripted switch; (2) core tests that the commands for call n+1
are emitted at call n's `turn_end` (`plugin/test/router.test.ts`); (3) every decision record carries `sent` and
the model that `served` the call, and `applied` when they match. On the held-out Best runs all 266 decided calls
were served by the decided model, including all 21 model switches. On the 0.11.0 tuning runs 15 were not
(Flash-Lite cannot turn thinking off; a step-down bug in the adapter), which is how both were found
(`FAILURES.md`, F1 and F2).

## Rate budgets and fallback

Each request waits for its model's budget: NVIDIA 30 a minute per key, Flash-Lite 12 requests and 200,000
tokens a minute (Google counts cached tokens; a token-limit refusal is one Pi does not retry). The budget is a
file shared by a session and its sub-tasks, so trials run one at a time. A refused Lightning call goes to
Flash-Lite at once; if Flash-Lite keeps refusing for 2 minutes, the task finishes on Gemini 3.1 Flash-Lite,
which counts as meeting floors (ADR 0001).
