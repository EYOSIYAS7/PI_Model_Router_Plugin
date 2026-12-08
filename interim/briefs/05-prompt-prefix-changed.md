# Brief 05: "Cache hit rate fell off a cliff" (prompt_prefix_changed, caused by a Pi extension)

Status: settled (grilling 2026-12-08)

| Question | Answer |
|---|---|
| What should the solver be able to do afterwards? | Tell a temporary cache reset (compaction, a switch) from a permanent one; know that any byte that changes near the front of the prompt ends caching for everything after it |
| What is the mechanism (the real cause)? | `prompt_prefix_changed` on `task-runner` (sealed): a team-wide Pi extension added this morning stamps a per-request id and timestamp at the top of the system prompt in `before_provider_request`, so no prompt prefix ever matches and nothing is cached |
| Loud or silent? | Slow-loud: no error; spend rises steadily and the cache hit rate on the cost dashboard drops to 0 and stays there |
| What does the stakeholder see? | Priya Raman (FinOps): "Cached share went from ~70% to zero this morning and spend is up 2×. The router's receipts say it is barely switching. What changed?" |
| What is the evidence trail? | `cached_share_bp` at 0 from one moment on and never recovering, `spend` up while request rate and tier mix are flat, routing dashboard (switch count normal), runner log; static: the extension's release note in the Tooling channel; our own compaction trace, where the cache came back on the next call |
| What are the decoys? | Compaction: Pi's compaction does reset the cache (we observed it), but the cache is warm again one call later, while here it never comes back. Provider `slow_responses`: latency is up a little because compaction summary calls take ~28 s, but provider latency per request is unchanged |
| Who knows what? | Noor Haddad (Tooling): which extensions were rolled out this morning, but only once asked about recent changes to the prompt or extensions. Dmitri Okafor (Platform): the provider reports cached tokens normally for requests that repeat |
| What is tempting and wrong? | Pinning everyone to the cheapest model to cut spend (`set_plugin_field` misuse / a policy change): it cuts quality for everyone and leaves the cache broken |
| What is containment, what is the fix? | Fix: roll back the extension (through Noor; no direct action); check: `cached_share_bp` recovers to its usual level |

**Mechanism cited from:** Pi extension docs, `before_provider_request` can rewrite the outgoing request including system instructions (`docs/research/pi-extension-api.md` §3); the brief's own note that every byte changed near the front is a cache miss; our observation that a changed prompt prefix starts the cache cold and that compaction resets it only for one call (`docs/observations/2026-12-08-model-switch-experiment.md`, findings 3 and 6).

**Open (world build):** the component's only actions are pause/resume; containment goes through the owner.
