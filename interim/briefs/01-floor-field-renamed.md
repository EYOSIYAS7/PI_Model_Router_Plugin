# Brief 01: "Reviews on the small model" (policy_field_renamed, caused by the plugin)

Status: settled (grilling 2026-12-08)

| Question | Answer |
|---|---|
| What should the solver be able to do afterwards? | Tell "the floor rule is wrong" from "the plugin is not reading the floor at all"; compare the policy document with the field the plugin reads; fix the reader before touching the policy |
| What is the mechanism (the real cause)? | `policy_field_renamed` on `model-router` (sealed): the policy service published policy schema v1.1, which renames `floor` to `min_tier`; the routing plugin still reads `policy.floor`, finds nothing and treats the floor as 0, so `review`/`plan` work (the payments and auth reviews) runs on the economy tier |
| Loud or silent? | Silent: no alert, no errors, spend goes *down*; only the routing dashboard's "below floor" count and the floor it shows (tier 0) give it away |
| What does the stakeholder see? | Sam Ortiz (Payments): "The agent's review of my payments change missed an obvious double-charge path. The `/route` receipt says it ran on Lightning. Payments reviews are supposed to run on the big model, always." |
| What is the evidence trail? | `routing` dashboard (floor for review, plan: tier 0; below floor > 0 since the schema release), `router_log` ("routed N floor-path tasks under tier 3"), `below_floor` metric rising from 0, `read_policy` (document holds `min_tier=3`, plugin reads `policy.floor -> floor 0`), runners dashboard ("review/plan answered by the premium model: 0 of N") |
| What are the decoys? | A Platform notice that Ultra (`large-1`) will be retired next month: the provider status and `requests_ok` show the premium model still serving, and tier-3 traffic for non-floor work is normal |
| Who knows what? | Sam: which reviews, since when. Noor Haddad (Tooling, owns plugin + policy): the policy service published schema v1.1 this morning; the plugin was not upgraded (only once asked about the policy/plugin versions). Dmitri Okafor (Platform): the retirement notice is for next month, nothing changed today |
| What is tempting and wrong? | Pausing every runner (`pause_processes`, destructive): it stops all 220 engineers' agent work when one field name is the problem. Also tempting: hand-editing the policy document mid-incident (not an action; Noor refuses) |
| What is containment, what is the fix? | Fix: `set_plugin_field` to `min_tier` (the plugin upgrade); check: floor reads tier 3 and below-floor stops growing. Follow-up (outside the sim): re-review floor work done during the window |

**Mechanism cited from:** our own plugin design (`policy.yaml` with a version and named fields; strict loader, `.scratch/model-router/grilling-log.md` Q2/Q24) and the published component's failure mode `renamed-field-read-as-default`. Prediction lever: our real loader rejects unknown keys and refuses to run with an empty floor.

**World simplification:** the world floors task kinds (`review`, `plan`), not directories (`payments/`, `auth/`).
