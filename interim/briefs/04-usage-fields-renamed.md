# Brief 04: "The bill tripled overnight" (usage_fields_renamed, caused by the provider)

Status: settled (grilling 2026-12-08)

| Question | Answer |
|---|---|
| What should the solver be able to do afterwards? | Check a cost alarm against the traffic behind it before acting on it; trace a metered number back to the provider field it is read from |
| What is the mechanism (the real cause)? | `usage_fields_renamed` on `llm-provider` (sealed): the provider moved this account's default responses to API v2, which renames the cached-tokens usage field; the usage meter still reads `cached_tokens`, sees 0, and prices every cached token at the full input rate |
| Loud or silent? | Loud: the daily budget alert fires; the cost dashboard shows spend roughly tripled |
| What does the stakeholder see? | Priya Raman (FinOps): "Agent spend is at 3× yesterday by 10:00 and the budget alert fired. Did someone turn routing off, or did the router start using the big model for everything?" |
| What is the evidence trail? | `spend` dashboard and `spend_today` (up), `cached_share_bp` falls to 0 at one moment, `meter_log`, provider `read_usage` (the v2 field carries the cached counts), provider `status`/`provider_log` (api_version v2 since the change), routing dashboard (tier mix and request rate unchanged) |
| What are the decoys? | "The router switched more" / "everything went to the premium model": the routing dashboard's tier mix and the runners' request rate are unchanged; a `traffic_spike` story is ruled out the same way |
| Who knows what? | Priya: the numbers, the alert time. Dmitri Okafor (Platform, owns provider accounts and the meter): NVIDIA's cached-token field is undocumented (we only know it from our own probe) and the meter reads it by name; explains once shown the usage payload |
| What is tempting and wrong? | Switching routing off for every team (pausing all runners, destructive) to stop the "spend": real spend never rose |
| What is containment, what is the fix? | Fix: `pin_api_version` v1 so the meter's field is filled again; check: `cached_share_bp` back to its usual level and spend back in line. Follow-up: make the meter read either field |

**Mechanism cited from:** NVIDIA's API reference documents only `prompt_tokens`, `completion_tokens`, `total_tokens`; the `prompt_tokens_details.cached_tokens` field we rely on is undocumented (`docs/research/provider-caching.md`), and we observed it ourselves (`docs/observations/2026-12-08-nvidia-nim-probe.md`). This is the scenario that rests on our own observation.
