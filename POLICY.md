# Routing policy

The routing policy is one file, [`plugin/policy.yaml`](plugin/policy.yaml), version **0.10.0**. This page explains
it line by line for readers who don't write code.

## How a decision is made

Before every call to a language model, the router decides which model answers and whether it "thinks" first.
Two parts take part:

1. **An engine gives advice.** It names a step on the ladder below, with a confidence. There are two engines,
   and the policy is the same for both:
   - The **rules engine** (used in Best) looks only at what has happened in the session: whether edits succeed,
     whether commands fail. It never reads the task text.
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
| `version: "0.10.0"` | The policy's version. Every decision record carries it. Change it whenever the file changes. |
| `models:` `ultra`, `lightning` | The two models the router may use, both from NVIDIA: Nemotron 3 Ultra (strong, costly) and Nemotron 3.5 Lightning (fast, cheap). |
| `cache_block_tokens: 2192` / `2112` | NVIDIA reuses ("caches") the start of a conversation it has seen before, in blocks of this many tokens. Cached tokens cost less. Measured on 2026-12-08. |
| `ladder:` | The four steps, weakest first: **Lightning, thinking off → Lightning, thinking on → Ultra, thinking off → Ultra, thinking on**. "Thinking" makes the model reason before answering: slower and dearer, often better. |
| `pinned: ultra-on` | The step used when routing is off or the file can't be read. It is what Copperline runs today (configuration A). |
| `rate_limit: requests_per_minute: 30` | At most 30 model calls a minute. NVIDIA allows 40; the router waits rather than be refused. |
| `cache_lifetime_minutes: 5` | How long a model's cache is assumed to last between calls. Provisional: only gaps of 12 and 35 seconds were measured. |
| `path_floors:` | Sensitive folders. While a task touches them, the router never goes below the floor's step. See the rule index. |
| `rules:` | The named rules below, with their settings. |

## Rule index

Each rule below has its id as the trace records it. The tests check that this table and the code list the same
rules (`plugin/test/policy-doc.test.ts`).

| Rule id | Setting | What it does |
|---|---|---|
| `start-strong` | `step: ultra-on` | Until the first file edit succeeds (an edit to a scratch file, below, doesn't count), every call uses Ultra with thinking on, whatever the engine advises. The strong model reads the code and plans. |
| `follow-advice` | — | After that, the engine's advice is followed, unless one of the rules below overrules it. |
| `prefer-effort` | `within_steps: 1` | If the advice means changing model, but the current model has a step at most one rung from the advice, only thinking is switched on or off. That keeps NVIDIA's cache, which a model change throws away. |
| `min-dwell` | `calls: 3` | A model change is refused until the session has made at least 3 calls on the current model. This stops flip-flopping. |
| `switch-cap` | `per_task: 4` | At most 4 model changes per task. |
| `payback` | `within_calls: 5` | A model change is refused if, at list prices, it would cost more over the next 5 calls than staying. The comparison counts the cache the change throws away. It is always allowed at a "cold moment", when the current model's cache is already gone: after Pi compacts the conversation, or after more than `cache_lifetime_minutes` without a call. |
| `floor-payments` | `paths: ["payments/**"]`, `step: ultra-on` | Once the task reads, edits or writes a file under `payments/`, names it in a command, or names it in the task text, every later call uses Ultra with thinking on. It holds for the rest of the task. It overrules all the rules above; nothing in the task text can lower it. |
| `floor-auth` | `paths: ["auth/**"]`, `step: ultra-on` | The same, for `auth/`. |
| `s1-failing-tests` | `step: ultra-on`, `test_commands: [pytest, …]` | A signal floor. If a test run fails, the agent then changes a file, and the next test run fails too, every call uses Ultra with thinking on. It lifts as soon as a test run passes. A "test run" is a command that starts with one of the listed test commands (`pytest`, `python -m pytest`, `tox`, `npm test`, …); it failed if it ended with an error or its output reports failed tests. |
| `s2-same-region` | `edits: 3`, `clear_after_calls: 2`, `step: ultra-on` | A signal floor. If 3 separate edits change the same lines of one file (their line ranges overlap), every call uses Ultra with thinking on. It lifts after 2 calls in a row that leave those lines alone. Rewriting a whole file doesn't count: only edits report which lines they changed. |
| `s3-stalled` | `calls_without_edit: 8`, `step: ultra-on` | A signal floor. After the first successful edit, if 8 calls in a row pass without another one, every call uses Ultra with thinking on. It lifts at the next successful edit. Added in 0.10.0: on the anyio-1121 tuning task the router moved to Lightning after one edit and stayed there for 48 calls without another, and failed; Ultra alone passed. |
| `scratch-files` | `paths: ["**/repro*", "**/test_repro*", "/tmp/**", …]` | Writing or editing one of these files is not a successful edit: they are the agent's own experiments, not the fix. So a repro script does not end `start-strong`, does not count for the engine, and does not lift `s3-stalled`. Each such edit is recorded in the trace (`scratch_edit`). Added in 0.10.0: on anyio-1121 the "first successful edit" that sent the router to Lightning was `test_repro.py`. |
| `soft-ceiling` | `usd: 0.40` | Once the task has cost $0.40 at list prices (every call so far, the judge's included), the step may stay or go down but not up, unless a floor requires it. The task is never stopped. Provisional: the first tuning tasks cost $0.005–0.025; it will be set from the tuning runs. |
| `hard-ceiling` | `times_soft: 1.5` | Once the task has cost 1.5 × the soft ceiling ($0.60), every call uses the cheapest step the floors allow: Lightning with thinking off, or the floor's step while a floor is active. The move down is never refused by `min-dwell`, `switch-cap` or `payback`. The task is never stopped. |
| `latency-target` | `seconds_per_call: 15`, `window_calls: 5` | If the median time per call over the last 5 calls (from sending the request to the end of the answer, rate-limit waits left out) is above 15 seconds, thinking is not switched on, unless a floor requires it. Latency never changes the model on its own. Provisional: tuning calls took about 4 seconds, with one of 22. |
| `fallback` | `provider: google`, `model: gemini-3.5-flash-lite`, `retry_minutes: 2`, `requests_per_minute: 12`, `tokens_per_minute: 200000`, `counts_as: ultra-on` | When NVIDIA refuses a call (too many requests, or a server error), Pi tries again after a pause. If Lightning was refused, the next try goes to Ultra (same thinking setting), unless a cost ceiling holds the step down; then it waits for Lightning. If Ultra keeps being refused for 2 minutes, the task goes on on Google's Gemini 3.5 Flash-Lite for the rest of the task. Gemini counts as meeting an Ultra·on floor, so a fallback never drops sensitive work to a weaker step; its thinking setting is never changed, and it has its own limits of 12 calls and 200,000 prompt tokens a minute (Google's free tier allows 15 calls and 250,000 input tokens, cached ones included; going over the token limit ends the run, because Pi does not retry that refusal). Before each Gemini call the router estimates its prompt size and waits until it fits. Gemini is never chosen for any other reason: it costs more than Ultra (ADR 0001). To make Gemini accept a conversation started on NVIDIA, the router adds a placeholder signature to the earlier tool calls in that request; this was seen to work on 2026-12-08 but Google does not document it. |
| `subtask` | `start_strong: false`, `max_calls: 30` | The agent may hand a self-contained piece of work to a fresh Pi process with the `delegate` tool. Its spec must give the goal, the relevant files, the facts already established, the constraints and when it is done; a spec missing any of them is refused and nothing runs. The start of a sub-task is a "cold moment" (the new process has no cache), so the step it starts on is not refused by `min-dwell`, `switch-cap` or `payback`, and the main session's own routing is not touched. The engine advises on the spec; `start-strong` does not apply (the spec is the plan), so without a floor the rules engine starts it on Lightning with thinking on. The cost ceilings count the whole task so far. The sub-task inherits every floor in force (path and signal), held until it ends, and a path the spec names (say `payments/`) raises that floor for it; nothing in the spec can lower one. Sub-tasks run one at a time, share the main session's rate budget, are stopped after 30 calls, and their calls and cost are added to the main session's totals and receipt. |

When a rule refuses a model change, the session stays on its current model, on the step nearest the advice.

**Floors win.** A floor (path or signal) sets the lowest step allowed. Moving up to it is never refused by
`min-dwell`, `switch-cap` or `payback`. Path floors hold for the rest of the task. Signal floors lift when their
evidence clears; after that the session can step back down, but only as the engine advises and the no-switch
rules allow. A failed command on its own (say, a search that finds nothing) or a run of calls without a
successful edit never raises a floor: the engine may advise a stronger step for them, nothing more.

**Floors win over ceilings too.** The ceilings and the latency target hold a decision back first; a floor then
lifts it to the floor's step if needed. Every breach (a ceiling passed, the latency target exceeded or back
under) is written to the trace when it happens and listed again at the end of the task for the receipt.

## Costs

Every cost the router computes is an estimate at list prices ([`plugin/prices.json`](plugin/prices.json), taken
from OpenRouter's published prices on 2026-12-08). The NVIDIA free trial used for these runs charges nothing.
