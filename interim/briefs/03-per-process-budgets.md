# Brief 03: "429 storm after sub-tasks shipped" (per_process_budgets, caused by the plugin)

Status: settled (grilling 2026-12-08)

| Question | Answer |
|---|---|
| What should the solver be able to do afterwards? | Tell "the provider cut our limit" from "we send more than the limit"; count requests against the plan; find which component enforces the budget and how |
| What is the mechanism (the real cause)? | `per_process_budgets` on `model-router` (sealed): the release that added sub-tasks runs each sub-task as its own Pi process, and each process enforces the whole plan rpm on its own, so together they send processes × plan rpm to one key |
| Loud or silent? | Loud: 429s across every team, tasks rate-limited, engineers complain |
| What does the stakeholder see? | Several engineers in #agent-help: "Pi keeps saying 'rate limited, retrying'. Started after lunch. Is NVIDIA down?" |
| What is the evidence trail? | `runners` dashboard (rate-limited share jumps), `tasks_rate_limited`, `router_429_log`, `provider_429s`, `routing` dashboard footer ("budget: per_process, 40 rpm per process (4 processes)" vs "across all processes" before), provider `rate_limited` metric and `status` (the plan rpm unchanged) |
| What are the decoys? | `rate_limit_cut` by NVIDIA: the provider status still shows the same rpm per key, and the request rate we send is ~4× the plan, which alone explains the 429s |
| Who knows what? | Noor Haddad (Tooling): the sub-task release went out at 13:00; each sub-task is a separate Pi process. Dmitri Okafor (Platform): no limit change from NVIDIA; reads the provider usage only when asked |
| What is tempting and wrong? | Switching routing off for every team by pausing all runners (`pause_processes`, destructive): 429s stop and so does every engineer's work |
| What is containment, what is the fix? | Fix: roll back the sub-task release or set the budget back to shared (through Noor; no direct action); check: rate-limited share returns to baseline |

**Mechanism cited from:** Pi's sub-agent example runs each sub-task as a separate `pi` process (`docs/research/pi-extension-api.md` §6); NVIDIA 40 rpm (observed, account page). Prediction lever: our plugin shares one file-locked token bucket across parent and children and runs children one at a time (grilling Q25).

**World scale (decided):** the runner sends at most 40 tasks/min in total, so the world uses a 15 rpm plan per key with 4 processes (per-process budgets allow 60/min against 15). Named as a simplification in the interview.
