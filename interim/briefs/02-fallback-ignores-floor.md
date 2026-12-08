# Brief 02: "Auth review fell through" (fallback_ignores_floor, caused by the plugin)

Status: settled (grilling 2026-12-08)

| Question | Answer |
|---|---|
| What should the solver be able to do afterwards? | Separate "the provider is rate-limiting us" (normal, survivable) from "our fallback drops under the floor when it is"; read fallbacks and below-floor together; fix the fallback rule, not the limit |
| What is the mechanism (the real cause)? | `fallback_ignores_floor` on `model-router` (sealed): router release r14 dropped the floor check from the fallback path, so a 429 on a `review`/`plan` request retries one tier down, under the floor |
| Loud or silent? | Half-loud: 429s are visible and expected at peak (the plan is close to its rpm), the below-floor routing is silent |
| What does the stakeholder see? | Sam Ortiz (Payments): "Two auth reviews this afternoon came back shallow, and their receipts say 'fallback'. Is the big model down?" |
| What is the evidence trail? | `router_429_log` and `provider_429s` (429s at peak, as on other days), `fallbacks` metric rising with them, `below_floor` rising only since r14, `routing` dashboard (floor still reads tier 3, so the floor itself is fine), runners dashboard (review/plan answered by premium drops at peak). Static: a router log line from the first fallback attempt to Gemini, "HTTP 400: Function call is missing a thought_signature" (observed in our own experiment), after which the request fell to the economy tier |
| What are the decoys? | Provider `overloaded` (5xx): `server_errors` stays flat and the failures are 429s, not 5xx; and the Gemini HTTP 400 line, which is real but only explains why the second provider did not take the load, not why the fallback went under the floor |
| Who knows what? | Noor Haddad (Tooling): r14 shipped this morning ("refactored fallbacks"); the floor check lives in the fallback path. Dmitri Okafor (Platform): our NVIDIA plan is 40 rpm and was not changed; peak 429s are normal |
| What is tempting and wrong? | Pausing every runner (`pause_processes`, destructive) to stop the 429s, or asking Platform to raise the rate limit and retry everything: both treat the 429s, which were always there, and leave the fallback broken |
| What is containment, what is the fix? | Fix: roll back router r14 (through Noor; no direct action), after which floor-path 429s fail instead of falling under the floor; check: below-floor stops growing while 429s continue |

**Mechanism cited from:** NVIDIA 40 rpm (account page, `docs/agents/handoff-2026-12-08.md`); our fallback rule (ADR 0001, grilling Q23); Gemini HTTP 400 on a switched history (`docs/observations/2026-12-08-model-switch-experiment.md`, finding 7: observed).

**Open (world build):** the component has no action that clears this fault; containment goes through the owner.
