# Handoff: Thursday midday (2026-12-10, written 10:35 EAT)

Continues `handoff-2026-12-10.md` (morning). Final due **Saturday 2026-12-12, 20:00 UTC (23:00 EAT)**.
**Nothing is committed. Don't commit until the user says so.**

## Where things stand

| Ticket | State | Evidence |
|---|---|---|
| 01 tracer bullet | Done | `router-smoke-4` (hello-world), both SWE-rebench tuning tasks |
| 02 effort ladder | Done | Container check `Best-networkx__networkx-7804-p030`: Lightning·off sent `enable_thinking: false` and got 0 reasoning tokens; effort changes kept 6,336 cached |
| 03 switch pricing, no-switch rules | Done (`test/pricing.test.ts`) | `Best-Aunsiels__pyformlang-35-p040` (policy 0.4.0): reward 1.0, estimates on every decision |
| 04 strict policy, path floors | Done offline (`test/floors.test.ts`, `test/policy-doc.test.ts`); `POLICY.md` written | Not yet shown in a container (needs a staged demo: SWE-rebench repos rarely have `payments/` or `auth/`) |
| 11 judge engine | Partly done ahead of order (user asked) | Both tuning tasks passed with it; open items listed in the ticket |
| 12 run script | First cut | `harness/run.sh <A\|B\|Best\|Judge> <ids>`; `TAG=<name>` keeps reruns apart |
| 05–10, 13 | Not started | |

Each ticket file in `.scratch/model-router/issues/` has a "Progress (2026-12-10)" section with what's done,
what's left, and design decisions. Tests: `node --test plugin/test/*.test.ts` gives **42 passing**.
Policy is **0.5.0**, plugin version 0.5.0.

Results so far are in `docs/observations/2026-12-10-first-swe-rebench-tuning-runs.md` (four runs, all reward 1.0).

## Last container run (finished 10:33)

`Best-Aunsiels__pyformlang-35-p040` (policy 0.4.0): **reward 1.0**, 30 calls (8 Ultra, 22 Lightning), switched
to Lightning after call 8. The stay/switch estimates are on every decision, and the expected cached count matched
the provider's (12,672 vs 12,672 on call 10). The rate limit held one request for 3.8 s. No refusals were needed.
Already in the quota ledger: **172 NVIDIA calls, 56 Ultra**. Budgets 1,500 / 600 are guesses (NVIDIA states no
credit amount); the user hasn't confirmed them or an `ULTRA_RESERVE`.

## Layout (all uncommitted)

- `plugin/`: the Pi extension. `index.ts` is the entry. `src/pi-adapter.ts` is the thin adapter.
  `src/core/` has `router.ts` (events → commands + records), `policy.ts` (strict loader), `estimator.ts`,
  `floors.ts` and `judge.ts`; none of them import Pi. Also `policy.yaml`, `prices.json` (from
  `pricing/openrouter-2026-12-08.json`), `test/`. `plugin/node_modules/` (only `yaml`) must be gitignored before
  any commit.
- `harness/`:
  - `router_pi_agent.py`: Harbor agents `PinnedPi` (A/B, plugin with routing off, rate limit only), `RouterPi`
    (Best) and `JudgePi`.
  - `run.sh`: one task at a time; quota guard; retries trials with no reward.
  - `quota.py`: ledger at `~/Documents/week1/harbor-jobs/quota-ledger.jsonl`.
  - `summarize_trial.py`.
- `POLICY.md` at the root (deliverable).
- Outside the repo: `~/Documents/week1/pi-bundle` (Node 24 + Pi 1.8.0, copied into containers),
  `~/Documents/week1/swe-rebench/` (860 task definitions), `~/Documents/week1/harbor-jobs/` (raw runs, never commit).

## Gotchas learned today

- **Harbor's Pi install:** it downloads nvm, Node and Pi in every trial, which failed on the slow link.
  `PinnedPi.install` copies `pi-bundle` instead.
- **Duplicate model ids:** Pi has a built-in `nvidia` provider with the same ids and no key in the container. Look
  models up under the current provider (`harbor-endpoint`) first, or `setModel` returns false.
- **Judge key:** the judge gets its key, headers and URL from `ctx.modelRegistry.getApiKeyAndHeaders(model)`. The
  plugin's environment has no `NVIDIA_API_KEY` in the container.
- **Task names:** Harbor wants `swe-rebench/<id>`; `run.sh` adds the prefix.
- **`pkill -f` / `pgrep -f`:** a pattern that appears in your own command line matches your own shell. That
  killed one command and left a queue loop spinning forever. Kill by PID.
- **Compaction timing:** Pi compacts between turns, after the plugin has decided the next call. On
  `session_compact` the core re-decides that call at a cold moment. The cache clock starts at `message_end`.
- **Editing during runs:** `plugin/` is copied into a trial when the agent starts, so editing it while a queued
  trial starts can mix versions. The `loaded` record shows which version a trial ran.
- **Background shells:** they die with the session. Check a long run by reading its job folder, not by
  waiting for a notification.

## Interpretations made (say so if the user disagrees)

- **prefer-effort:** "same capability" means the advised step is on the other model and a step on the current
  model is within `within_steps` (1) rungs of it.
- **payback** applies to every model change, step-ups included. Quality step-ups come from floors, which bypass
  it.
- **Refused changes:** a refused model change stays on the current model, on its step nearest the advice, never
  below a floor.
- **Weak signal:** a non-zero `bash` exit (often a failing test run) counts as a failed command, so thinking flips
  often. Watch it in tuning.

## Next

1. Ticket 05: signal floors. S1: a test run fails twice in a row with an edit in between. S2: the same file
   region edited three times. Both raise to Ultra·on and lift when the evidence clears. This also gives the judge
   its "step-up signal" point.
2. Then 06 (cost ceiling, latency target), 07 (`/route`, receipt, off switch), 08 (shared rate budget across
   containers), 09 (fallback to Gemini), 10 (sub-tasks), 13 (results generator). Then the write-ups (`README`,
   `DESIGN.md`, …).
3. Before Friday's held-out runs: the staged floor demo (ticket 04), A and B runs on a tuning task (`run.sh A`,
   `run.sh B`), and fixing the soft-ceiling dollar value from the tuning numbers.
4. Open question for the user: the commit plan, including keeping the screenshots and the sealed folder out.
