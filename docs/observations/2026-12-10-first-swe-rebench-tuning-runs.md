# Observation: first SWE-rebench tuning runs with the router plugin (2026-12-10)

Tuning runs, not held-out: they stay out of `RESULTS.md` (brief, "Tuning"). Raw Harbor jobs are in
`~/Documents/week1/harbor-jobs/` and are not committed (NVIDIA trial terms §4.2). Every figure below comes from
each trial's `result.json` and `agent/router/trace.jsonl`.

## Setup

- Pi 1.8.0 copied into the task container from a local bundle (`~/Documents/week1/pi-bundle`), through
  `harness/router_pi_agent.py` (Harbor 0.28.0, built-in `pi` agent subclassed). `max_turns` 60, thinking on
  (`enable_thinking` via `chat_template_kwargs`), one task at a time, rate limit 30 requests/min.
- Dataset `swe-rebench/swe-rebench-leaderboard`. Tasks chosen for a tiny gold patch and a clear issue:
  - `networkx__networkx-7804`: `is_regular_expander` uses `2**np.sqrt(d-1)` instead of `2*np.sqrt(d-1)`.
  - `Aunsiels__pyformlang-35`: `Terminal("X") == Variable("X")` is True; they should never be equal.
- Two engines, same plugin:
  - **Best** = rules engine, policy 0.1.0: Ultra until the first successful edit, then Lightning.
  - **Judge** = judge engine (Lightning, thinking off, asked once at task start), policy 0.2.0. The policy is
    the same in substance: 0.2.0 adds `keep-strong`, so the rule that fired is named when the advice is Ultra
    after an edit.

## Results

| Run | Reward | Ultra calls (uncached in / cached / out) | Lightning calls (uncached in / cached / out) | Switch reached call | Wall clock |
|---|---|---|---|---|---|
| Best, networkx | 1.0 | 4 (11,680 / 0 / 534) | 2 (8,245 / 4,224 / 334) | 5 | 1 m 32 s |
| Best, pyformlang | 1.0 | 7 (20,848 / 4,384 / 1,268) | 17 (22,926 / 109,824 / 4,172) | 8 | 3 m 27 s |
| Judge, networkx | 1.0 | 4 (11,578 / 0 / 472) | 2 (8,430 / 4,224 / 250) + judge 1 (318 / 0 / 53) | 5 | 0 m 49 s |
| Judge, pyformlang | 1.0 | 11 (25,998 / 13,152 / 1,445) | 25 (50,964 / 310,464 / 8,758) + judge 1 (352 / 0 / 51) | 12 | 3 m 44 s |

Wall clock is Harbor's trial start to finish, with the task image already pulled.

- **Every decision applied.** In all four runs, each decision record's model equals the model that served the
  call (`applied: true`). The switch decided at `turn_end` of the editing call reached the next request.
- **The judge advised Lightning on both tasks** (networkx 0.95, "a single-line fix…"; pyformlang 0.9, "a specific
  code fix to … equality comparison logic"). The policy still started on Ultra (`start-strong`) and allowed
  Lightning only after the first edit (`after-first-edit`): the advice moved nothing the policy holds.
- **Judge overhead:** one Lightning call per task, about 1.4–1.5 s and 400 tokens.

## Cost at list prices (rough)

List prices ($/M: Ultra 0.25 in, 0.10 cache read, 2.00 out; Lightning 0.06, 0.03, 0.16). These runs cost $0 on
the free trial.

| Run | Routed cost | Same tokens priced at Ultra |
|---|---|---|
| Best, networkx | $0.0047 | $0.0071 |
| Best, pyformlang | $0.0135 | $0.0332 |
| Judge, networkx | $0.0045 | $0.0071 |
| Judge, pyformlang | $0.0245 | $0.0722 |

The right-hand column is **not** a pinned-A baseline: it reprices the routed run's own tokens and ignores that
Ultra would have taken a different path and cached differently. Configuration A has not been run on these tasks.
The real comparison needs A and B runs (ticket 12) and the receipt's pinned-to-A estimate (ticket 07).

## What these runs show and don't show

- Shown: the plugin loads in a Harbor run and proves it in the first trace record (requirement 9); a decided
  switch reaches the next call; a decision record per call with the provider's reported usage; both engines
  behind one interface, with the same policy.
- Cache behaviour matches the 2026-12-08 experiment: Lightning caches in 2,112-token blocks, Ultra in 2,192, and
  the first call after a switch is cold (Best pyformlang call 8: 5,149 uncached, 0 cached).
- Not shown: anything about floors, switch pricing, ceilings, fallback or sub-tasks (not built yet). n = 2, easy
  tasks: no claim about quality or savings.
- Run-to-run variation is large: the same task and policy took 24 calls (Best) and 36 (Judge) on pyformlang,
  with the switch at call 8 and call 12. Different engines cannot explain it, because both start on Ultra until
  the edit. It is the model's own variation. Single runs are noisy.

## Problems met on the way (all fixed)

1. Harbor's per-trial install of nvm, Node and Pi failed twice on a slow link (setup timeout at 360 s, then a
   `curl` network error). Fixed by copying a local Node + Pi 1.8.0 bundle into the container.
2. `setModel` returned false: Pi has a built-in `nvidia` provider with the same model ids and no key in the
   container. Fixed by looking models up under the current provider (`harbor-endpoint`) first.
3. `run.sh` passed bare task ids; Harbor wants `swe-rebench/<id>`.
4. The judge's first container run had no API key: it is not in the plugin's environment. Its fallback held
   (strongest step, error recorded), so the task ran all on Ultra. Fixed by reading key, headers and URL from
   Pi's registry (`getApiKeyAndHeaders`).

## Quota

After these runs, the ledger (`~/Documents/week1/harbor-jobs/quota-ledger.jsonl`) shows 131 NVIDIA calls since
2026-12-08, 44 of them Ultra.

## Later the same morning: policies 0.3.0 and 0.4.0

| Run | Policy | Reward | Calls (Ultra / Lightning) | Notes |
|---|---|---|---|---|
| `Best-networkx__networkx-7804-p030` | 0.3.0 (four-step ladder) | 1.0 | 4 / 7 | Lightning·off calls sent `enable_thinking: false` and reported 0 reasoning tokens; 4 effort-only changes kept 6,336 cached |
| `Best-Aunsiels__pyformlang-35-p040` | 0.4.0 (switch pricing, no-switch rules) | 1.0 | 8 / 22 | Stay/switch estimates on every decision; the expected cached count matched the provider's (12,672 vs 12,672 on call 10); one 3.8 s rate-limit wait; no refusals |

After these: 172 NVIDIA calls, 56 Ultra, in the quota ledger.
