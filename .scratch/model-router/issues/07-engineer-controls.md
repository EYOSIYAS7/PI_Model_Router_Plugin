# 07: Engineer controls: /route, receipt, off switch

**What to build:** The engineer can see and stop the router. `/route` explains the last five decisions in plain words (model, effort, the rule that fired, the stay vs switch estimate). At the end of each task a receipt goes to the console and to a receipt file in the run directory: model mix, estimated cost split into cached input, uncached input and output, cache hit rate, number of switches, breaches, and the estimated cost of staying pinned to A (the same per-call token counts priced at Ultra·on with the Ultra block estimator), every cost labelled as a list-price estimate. `/route off` returns Pi to the pinned model at once and stops routing; `/route on` resumes; an environment switch does the same for Harbor runs.

**Blocked by:** 03

**Status:** done

- [x] Core test: the `/route` text for a recorded event sequence names model, effort, rule and estimates for the last five decisions
- [x] Core test: receipt figures follow from the decision records (cost split, cache hit rate, switches, pinned-to-A estimate)
- [x] Core test: after `/route off`, every later call is on the pinned model and no routing decision is made until `/route on`
- [x] The environment switch disables routing for a whole Harbor run
- [x] Container check: the receipt file is written at the end of the smoke task

## Progress (2026-12-10, late evening)

Done offline: `plugin/test/controls.test.ts` (7 tests; 71 passing in all). Container check not run yet.

- Core: new event `route` (`args`: "", `status`, `off`, `on`); `StepResult.text` carries the `/route` answer
  and, at `agent_end`, the receipt's console text. The receipt is a `receipt` record (after `session_end`);
  the builder and the `/route` wording are in `src/core/receipt.ts`.
- Adapter: `pi.registerCommand("route")`; text goes to `ctx.ui.notify` when Pi has a UI, else stderr with a
  `[router]` prefix (Harbor's print mode keeps stdout). The receipt is written to `receipt.json` and
  `receipt.txt` next to the trace file (Harbor: `/logs/agent/router/receipt.json`), or `ROUTER_RECEIPT_FILE`.

Design decisions (say so if you disagree):

- **`/route off`** always commands the pinned step (model and thinking), even if Pi is already on it. The
  decision already made for the next call is dropped (named in the `route` record as `droppedDecision`) and
  its effect on the switch count and dwell undone. Going back to the pinned model is the engineer's choice,
  so it does not count against `switch-cap`.
- **While off:** no engine call, no decision, no command. The core still counts cost, cache, latency, floors
  and breaches, so the receipt is right and `/route on` resumes with the floors in force. The rate limit
  holds as before.
- **`/route on`** decides the next call at once (point `after_call`) if a task is running; otherwise the first
  decision is made when the task arrives.
- **Environment switch:** `ROUTER_ROUTING=off` keeps its meaning (configurations A and B): no routing, Pi stays
  on the model it was started with. In Harbor, Best and A start on Ultra·on, so on a Best run it is the same as
  `/route off`; B needs Pi to stay on Lightning, so the env switch does not force the pinned model. A run
  started off writes nothing to the trace but what it wrote before (loaded, rate waits) plus `session_end` and
  the receipt, so A and B runs now have receipts too (useful for ticket 13).
- **Receipt figures**, all from the recorded calls: model mix by served model (agent calls only); step mix and
  thinking-only changes from the decision records; model switches = changes of served model between calls;
  cost split cached input / uncached input (cache writes at input × write premium) / output, the engine's calls
  included and shown apart; cache hit rate = cached ÷ prompt tokens, engine calls included.
- **Pinned-to-A estimate:** each agent call's prompt and output tokens at Ultra's list prices; cached tokens
  = ⌊previous call's prompt ÷ 2,192⌋ × 2,192, none on the first call, after a compaction, or after an idle gap
  over the cache lifetime. The judge's calls are left out (A has none). Labelled an estimate, with its two
  known biases in the text: Ultra would take its own path, and calls run with thinking off carry no thinking
  tokens that Ultra·on would add (so it reads low on Lightning·off-heavy runs).
- **Receipt scope:** the session so far. In Harbor a session is one task; in interactive Pi each prompt's
  `agent_end` rewrites the file with the cumulative figures, matching the core's per-session ceilings.
- No version bump: the policy file did not change (the handoff's rule). `PLUGIN_VERSION` stays 0.7.0.

Container check (2026-12-10): `Best-Aunsiels__pyformlang-35-p070` (plugin and policy 0.7.0, rules engine),
reward 1.0, 27 calls (10 Ultra, 17 Lightning). `agent/router/receipt.json` and `receipt.txt` were written next
to the trace, and the receipt's text is in `agent/pi.txt` under `[router]`. Receipt: $0.0150 estimated (cached
input $0.0035, uncached $0.0085, output $0.0029), cache hit rate 68%, 1 model switch, 1 thinking-only change,
no breaches, pinned-to-A estimate $0.0309. `session_end.costUsd` matches. Every decision was applied. This is
also the first container run on 0.6.0+/0.7.0: no signal floor, ceiling or latency breach fired (none expected).

Tuning note: after its one edit (call 10) the run took 17 calls without another edit, so the rules engine
advised Lightning·on ("N calls without a successful edit") from call 14 to the end. Worth a look in ticket 14.
