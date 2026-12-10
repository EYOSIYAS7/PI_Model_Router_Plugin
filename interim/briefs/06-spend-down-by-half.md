# Brief 06: "Agent spend fell by half" (policy_field_renamed, caused by a policy edit)

Status: written 2026-12-09 afternoon, to replace scenario 03 (which can't be admitted: no action in this world undoes a per-process budget, so the answer key can't fix it during the run).

| Question | Answer |
|---|---|
| What should the solver be able to do afterwards? | Treat unexplained *good* news (spend down) as an incident; check that the money is real before blaming the meter; follow a cost change back to a routing change; fix the reader without hand-editing the policy |
| What is the mechanism (the real cause)? | `policy_field_renamed` on `model-router` (sealed): at 09:00 a Tooling tidy-up of `policy.yaml` stores the floor as `tier_floor` instead of `floor`. Plugin r13 still reads `floor`, finds nothing and uses floor 0, so review and plan work moves from Ultra to Lightning |
| Loud or silent? | Silent: no alert, no errors. Spend falls from about 62 to about 32 cents an hour (checked with `world_simulate`), while requests and usage records keep their pace |
| What does the stakeholder see? | Priya Raman (FinOps): "Agent spend on the usage meter has been running at about half its usual hourly rate since around nine. Nothing on my list was meant to make it cheaper today. Is the meter dropping records?" |
| What is the evidence trail? | The meter's `spend_today` and NVIDIA's `spend_minor` agree, so nothing is lost; `requests_ok` and the runners dashboard show the same traffic; the runners dashboard says "review/plan answered by the premium model: 0 of N"; routing dashboard shows floor tier 0; `below_floor` rising since 09:00; `read_policy` shows the document holds `tier_floor`; the `policy.yaml` change history shows the 09:00 tidy-up |
| What are the decoys? | Dmitri's 08:40 message about NVIDIA's new, lower price list, which only takes effect in January. Priya's own guess that the meter drops records (`drops_events` is the near miss) |
| Who knows what? | Priya: the numbers, and that the record count is unchanged. Dmitri: prices change in January; the meter matches NVIDIA's bill. Noor: the 09:00 tidy-up and which key r13 reads (only once the change history has been seen) |
| What is tempting and wrong? | Pausing every runner (destructive, stops 220 people). Calling it the price cut, or a meter fault, and closing it as good news. Hand-editing `policy.yaml` back (not an action; Noor refuses) |
| What is containment, what is the fix? | Fix: point the plugin at `tier_floor` (`set_plugin_field`). Check: the floor the router reads is 3 again. Follow-up (outside the sim): re-review the floor work done during the window |

**How it differs from scenario 01:** same mechanism, but a different trigger (an in-house policy edit, not a policy-service schema release), a different reporter (FinOps instead of Payments), a different symptom (cost down, not review quality) and different decoys. Two of the three admitted incidents therefore share a root cause; that is a limit of the published components (only two of their faults can be fixed in a run).

**Mechanism cited from:** our own plugin design (`policy.yaml` with named fields; strict loader, `.scratch/model-router/grilling-log.md` Q2/Q24). Prediction lever: our real loader rejects unknown keys and refuses to run with an empty floor.

**World simplification:** floors apply to task kinds (`review`, `plan`), not directories.
