# Routing policy

The routing policy is one file, [`plugin/policy.yaml`](plugin/policy.yaml), version **0.12.0**. This page explains
it line by line for readers who don't write code.

## At a glance

| What | The rule (details in the rule index below) |
|---|---|
| Version | 0.12.0. Every decision record names it. |
| Allowed models | NVIDIA Nemotron 3.5 Lightning (cheap) and Google Gemini 3.5 Flash-Lite (stronger), each with thinking on or off, except Flash-Lite, which can't turn thinking off. Gemini 3.1 Flash-Lite only as a fallback when a provider keeps refusing. |
| Cost ceiling per task | $0.40 at list prices (`soft-ceiling`): past it, never a step up unless a floor needs it. $0.60 (`hard-ceiling`): past it, always the cheapest step the floors allow. The task is never stopped. |
| Latency target | 15 seconds median per call over the last 5 calls (`latency-target`): past it, thinking is not turned on. |
| Minimum tiers for sensitive paths | `payments/**` and `auth/**`: once touched or named, always Flash-Lite with thinking on, for the rest of the task (`floor-payments`, `floor-auth`). Nothing in the task text can lower them. |
| Step up | To Flash-Lite with thinking on when the work goes badly: tests fail again after an edit (`s1-failing-tests`), the same lines are edited 3 times (`s2-same-region`), or no successful edit in 8 calls, 15 before the first (`s3-stalled`). |
| Step down | When the evidence clears (a test passes, an edit succeeds), the floor lifts and the engine's advice applies again: Lightning with thinking off while edits succeed, on while progress is weak. The hard ceiling forces the cheapest step. |
| No-switch rules | A model change is refused within 3 calls of the last (`min-dwell`), after 4 changes in a task (`switch-cap`), or when it would not pay for itself within 5 calls (`payback`). Floors and the hard ceiling are not held back by them. |
| Start | Lightning with thinking on until the first real edit (`start-step`). |
| Off switch | `/route off` in a session, `ROUTER_ROUTING=off` for a run: Pi stays on Flash-Lite with thinking on. |

## How a decision is made

Before every call to a language model, the router decides which model answers and whether it "thinks" first.
Two parts take part:

1. **An engine gives advice.** It names a step on the ladder below, with a confidence. There are two engines,
   and the policy is the same for both:
   - The **rules engine** (used in Best) looks only at what has happened in the session: whether edits succeed,
     whether commands fail. It never reads the task text. It names no model: it picks by position on the
     ladder (the top step for a signal floor; the second-weakest, Lightning with thinking on, to read and plan or
     when progress is weak; the weakest, Lightning with thinking off, while edits succeed).
   - The **judge engine** asks the cheaper model how hard the task looks: once at the start of the task, and
     again whenever a signal floor (below) is raised.
2. **The policy decides.** It may accept the advice, or overrule it with one of the rules below. Every decision
   is written down (`traces/`) with the policy version and the name (id) of the rule that settled it, so any
   decision can be traced back to a line of this file.

If the policy file is missing, unreadable or contains anything the router doesn't recognise, the router uses
none of it. Pi stays on the pinned step (below) and the first trace line records the error. The router never
runs on half a policy.

## The settings, in file order

| Line in `policy.yaml` | What it means |
|---|---|
| `version: "0.12.0"` | The policy's version. Every decision record carries it. Change it whenever the file changes. |
| `models:` `lightning`, `flash` | The two models the router may use, from two providers: NVIDIA's Nemotron 3.5 Lightning (fast, cheap) and Google's Gemini 3.5 Flash-Lite (stronger, dearer at list prices). Until 0.10.0 the pair was Lightning and Nemotron 3 Ultra; 0.11.0 follows the pool change to two providers. |
| `cache_block_tokens: 2112` / `2035` | A provider reuses ("caches") the start of a conversation it has seen before, in blocks of this many tokens. Cached tokens cost less. Lightning's block was measured on 2026-12-08. Flash-Lite's was measured on the 0.11.0 tuning runs (2026-12-12): on the free tier its cached counts rise in steps of 2,032 to 2,038 tokens, and 87% of isort-2491's Flash-Lite prompt tokens came from the cache. Until 0.11.0 the policy assumed Gemini's free tier caches nothing (Google's pricing page lists caching as unavailable there), which made the router's Flash-Lite estimates about 3 times too high. |
| `requests_per_minute: 12`, `tokens_per_minute: 200000` (on `flash`) | Flash-Lite's own limits. Google limits each model separately (free tier: 15 calls and 250,000 input tokens a minute, cached ones included). Going over the token limit ends the run, because Pi does not retry that refusal, so before each Flash-Lite call the router estimates its prompt size and waits until it fits. These limits apply whether routing is on or off, so configuration A (Flash-Lite alone) gets them too. |
| `ladder:` | The three steps, weakest first: **Lightning, thinking off → Lightning, thinking on → Flash-Lite, thinking on**. "Thinking" makes the model reason before answering: slower and dearer, often better. Until 0.11.0 there was a fourth step, Flash-Lite with thinking off. It never really existed: Pi can't turn Flash-Lite's thinking off, so it sends the model's lowest thinking level instead, and those calls went out thinking (on cpp-linter-hooks-206, 10 calls recorded `applied: false`). 0.12.0 drops the step. |
| `pinned: flash-on` | The step used when routing is off or the file can't be read: Flash-Lite with thinking on, the same model as configuration A. |
| `rate_limit: requests_per_minute: 30` | At most 30 calls a minute to a model without its own limits (the NVIDIA model). NVIDIA allows 40 per key; the router waits rather than be refused. |
| `cache_lifetime_minutes: 5` | How long a model's cache is assumed to last between calls. Provisional: only gaps of 12 and 35 seconds were measured. |
| `path_floors:` | Sensitive folders. While a task touches them, the router never goes below the floor's step. See the rule index. |
| `rules:` | The named rules below, with their settings. |

## Rule index

Each rule below has its id as the trace records it. The tests check that this table and the code list the same
rules (`plugin/test/policy-doc.test.ts`).

| Rule id | Setting | What it does |
|---|---|---|
| `start-step` | `step: lightning-on` | Until the first file edit succeeds (an edit to a scratch file, below, doesn't count), every call uses Lightning with thinking on, whatever the engine advises; floors still win. Renamed from `start-strong` in 0.11.0: until 0.10.0 the strong model (Ultra) read the code and planned. On the new pool the strong model is Gemini, whose free tier allows 500 calls a day, so the cheap model reads the code and `s3-stalled` (below) sends a slow start to the top step. |
| `follow-advice` | — | After that, the engine's advice is followed, unless one of the rules below overrules it. |
| `prefer-effort` | `within_steps: 1` | If the advice means changing model, but the current model has a step at most one rung from the advice, only thinking is switched on or off. That keeps the provider's cache, which a model change throws away. On the three-step ladder (0.12.0) Lightning·on and Flash-Lite·on are neighbours, so: on Flash-Lite, advice Lightning·on keeps Flash-Lite·on (what 0.11.0 did in effect, its Flash-Lite·off step being Flash-Lite thinking); advice Lightning·off still moves down. On Lightning, advice Flash-Lite·on becomes Lightning·on: only a floor moves a session up to Flash-Lite. The rules engine advises Flash-Lite·on only under a signal floor, so Best is not affected; the judge engine's step-ups are (see KNOWN_GAPS). |
| `min-dwell` | `calls: 3` | A model change is refused until the session has made at least 3 calls on the current model. This stops flip-flopping. |
| `switch-cap` | `per_task: 4` | At most 4 model changes per task. |
| `payback` | `within_calls: 5` | A model change is refused if, at list prices, it would cost more over the next 5 calls than staying. The comparison counts the cache the change throws away. It is always allowed at a "cold moment", when the current model's cache is already gone: after Pi compacts the conversation, or after more than `cache_lifetime_minutes` without a call. Since Flash-Lite costs more than Lightning, a move up to it on the engine's advice alone is normally refused; the floors below move up without this check. |
| `floor-payments` | `paths: ["payments/**"]`, `step: flash-on` | Once the task reads, edits or writes a file under `payments/`, names it in a command, or names it in the task text, every later call uses Flash-Lite with thinking on. It holds for the rest of the task. It overrules all the rules above; nothing in the task text can lower it. |
| `floor-auth` | `paths: ["auth/**"]`, `step: flash-on` | The same, for `auth/`. |
| `s1-failing-tests` | `step: flash-on`, `test_commands: [pytest, …]` | A signal floor. If a test run fails, the agent then changes a file, and the next test run fails too, every call uses Flash-Lite with thinking on. It lifts as soon as a test run passes. A "test run" is a command that starts with one of the listed test commands (`pytest`, `python -m pytest`, `tox`, `npm test`, …); it failed if it ended with an error or its output reports failed tests. |
| `s2-same-region` | `edits: 3`, `clear_after_calls: 2`, `step: flash-on` | A signal floor. If 3 separate edits change the same lines of one file (their line ranges overlap), every call uses Flash-Lite with thinking on. It lifts after 2 calls in a row that leave those lines alone. Rewriting a whole file doesn't count: only edits report which lines they changed. |
| `s3-stalled` | `calls_without_edit: 8`, `calls_before_first_edit: 15`, `step: flash-on` | A signal floor: the cheap step isn't getting anywhere. After the first successful edit, if 8 calls in a row pass without another one, every call uses Flash-Lite with thinking on; before any edit, the same once the task has made 15 calls (more than 8, so that ordinary reading of the code stays on Lightning). It lifts at the next successful edit. Added in 0.10.0: on the anyio-1121 tuning task the router moved to Lightning after one edit and stayed there for 48 calls without another, and failed; the strong model alone passed. The before-first-edit part was added in 0.11.0, when `start-step` moved to Lightning. Reviewed for 0.12.0 on the three tuning tasks and left as it is: it was raised before any edit on all three (at call 15), and after a first edit three times, twice on cpp-linter-hooks-206 (which passed) and once on fromager-1106 at its last call. Nothing there shows that 8 is too low. |
| `scratch-files` | `paths: ["**/repro*", "**/test_repro*", "/tmp/**", …]` | Writing or editing one of these files is not a successful edit: they are the agent's own experiments, not the fix. So a repro script does not end `start-step`, does not count for the engine, and does not lift `s3-stalled`. Each such edit is recorded in the trace (`scratch_edit`). Added in 0.10.0: on anyio-1121 the "first successful edit" that sent the router to Lightning was `test_repro.py`. Files are matched by name only. |
| `soft-ceiling` | `usd: 0.40` | Once the task has cost $0.40 at list prices (every call so far, the judge's included), the step may stay or go down but not up, unless a floor requires it. The task is never stopped. Provisional: the first tuning tasks cost $0.005–0.025. |
| `hard-ceiling` | `times_soft: 1.5` | Once the task has cost 1.5 × the soft ceiling ($0.60), every call uses the cheapest step the floors allow: Lightning with thinking off, or the floor's step while a floor is active. The move down is never refused by `min-dwell`, `switch-cap` or `payback`. The task is never stopped. |
| `latency-target` | `seconds_per_call: 15`, `window_calls: 5` | If the median time per call over the last 5 calls (from sending the request to the end of the answer, rate-limit waits left out) is above 15 seconds, thinking is not switched on, unless a floor requires it. Latency never changes the model on its own. Provisional: tuning calls took about 4 seconds, with one of 22. |
| `fallback` | `provider: google`, `model: gemini-3.1-flash-lite`, `retry_minutes: 2`, `requests_per_minute: 12`, `tokens_per_minute: 200000`, `counts_as: flash-on` | When a provider refuses a call (too many requests, or a server error), Pi tries again after a pause. If Lightning was refused, the next try goes to Flash-Lite (same thinking setting; Flash-Lite has no thinking-off step, so Lightning with thinking off goes to Flash-Lite with thinking on), unless a cost ceiling holds the step down; then it waits for Lightning. If Flash-Lite keeps being refused for 2 minutes, the task goes on on Google's Gemini 3.1 Flash-Lite for the rest of the task. It counts as meeting a Flash-Lite·on floor, so a fallback never drops sensitive work to a weaker step; its thinking setting is never changed, and it has its own limits of 12 calls and 200,000 prompt tokens a minute (Google counts each model separately, so its daily allowance is separate too). It is never chosen for any other reason and is not a step on the ladder (ADR 0001). |
| `subtask` | `start_step: false`, `max_calls: 30` | The agent may hand a self-contained piece of work to a fresh Pi process with the `delegate` tool. Its spec must give the goal, the relevant files, the facts already established, the constraints and when it is done; a spec missing any of them is refused and nothing runs. The start of a sub-task is a "cold moment" (the new process has no cache), so the step it starts on is not refused by `min-dwell`, `switch-cap` or `payback`, and the main session's own routing is not touched. The engine advises on the spec; `start-step` does not apply (the spec is the plan), so without a floor the rules engine starts it on Lightning with thinking on. The cost ceilings count the whole task so far. The sub-task inherits every floor in force (path and signal), held until it ends, and a path the spec names (say `payments/`) raises that floor for it; nothing in the spec can lower one. Sub-tasks run one at a time, share the main session's rate budgets, are stopped after 30 calls, and their calls and cost are added to the main session's totals and receipt. |

When a rule refuses a model change, the session stays on its current model, on the step nearest the advice.

**Floors win.** A floor (path or signal) sets the lowest step allowed. Moving up to it is never refused by
`min-dwell`, `switch-cap` or `payback`. Path floors hold for the rest of the task. Signal floors lift when their
evidence clears; after that the session can step back down, but only as the engine advises and the no-switch
rules allow. A failed command on its own (say, a search that finds nothing) never raises a floor, and neither do
fewer calls without a successful edit than `s3-stalled` counts: the engine may advise a stronger step for them,
nothing more.

**Floors win over ceilings too.** The ceilings and the latency target hold a decision back first; a floor then
lifts it to the floor's step if needed. Every breach (a ceiling passed, the latency target exceeded or back
under) is written to the trace when it happens and listed again at the end of the task for the receipt.

## What the router changes in a request

Only two things, both with routing on. Before each request to a Google model, a tool call that has no "thought
signature" gets a placeholder one: Pi drops the signatures of calls another model made, and Gemini refuses a
conversation whose tool calls are unsigned. Gemini's own signatures are kept. This was seen to work on
2026-12-08, but Google does not document it. And a sub-task's process starts from its written spec instead of
the conversation. With routing off (configurations A and B) requests go out as Pi made them; the router only
waits before them to stay under the rate limits.

## Costs

Every cost the router computes is an estimate at list prices ([`plugin/prices.json`](plugin/prices.json): the
NVIDIA model from OpenRouter's published prices, the Gemini models from Google's paid-tier list prices). The
NVIDIA free trial and Gemini's free tier used for these runs charge nothing.
