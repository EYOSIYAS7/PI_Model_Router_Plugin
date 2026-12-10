# Sources

Where each behaviour in the Copperline world and each incident mechanism comes from. Sources are named by
alias in **bold**; the full references are at the end. Every row carries one of four labels:

- **Documented**: a vendor's own documentation or source code says so.
- **Observed**: we saw it ourselves this week, in a probe or a Pi run (the observation notes say how).
- **Our design**: a decision about our own plugin, from the spec and the grilling (not yet code: see
  `PREDICTIONS.md`).
- **Invented**: world fiction that sets an incident off. It is labelled so nobody reads it as a claim about
  a real system.

World: `software/eyosiyasmengesha-copperline-agent-platform` 1.0.2 (`interim/world/world-1.0.2.yaml`).

## 1. The world

| What the world says | Label | Source |
|---|---|---|
| Copperline: about 220 engineers, all on Pi; the agent bill doubled; the tooling team wants a router it can read and switch off | Invented (by the brief) | **Week 1 brief**, "The problem" |
| Owners: Tooling (plugin, `policy.yaml`, `/route`), Platform (provider accounts, keys, rate limits, meter), FinOps (cost dashboard, budget), Payments (the floored team). The people's names are invented | Our design; names invented | **Grilling log** Q27 |
| Each Pi sub-task is its own Pi process; the parent only gets the child's final text, and child usage is not added to the parent unless the extension calls `pi.appendUsage` | Documented | **Pi sub-agent example**; **Pi extension notes** §6 |
| The router reads one versioned `policy.yaml`; review and plan work has a floor of Ultra; other work starts on Lightning; `/route` shows decisions and a receipt | Our design | **Week 1 brief** (policy separate from engine, floors for `payments/`, `auth/`); **Router spec**; **Grilling log** Q2–Q4 |
| The router keeps every process together under the plan's rate limit (one shared budget) | Our design | **Grilling log** Q25; **Router spec** story 36 |
| One NVIDIA team key; the plan allows 40 requests a minute (the world scales this to 15) | Observed | **NIM probe** (account page: "Up to 40 rpm") |
| NVIDIA sends no rate-limit headers, so a 429 is the only sign of the limit | Observed | **NIM probe** |
| List prices per million tokens: Lightning $0.06 in, $0.03 cached, $0.16 out; Ultra $0.25 in, $0.10 cached, $2.00 out | Documented (third-party list price) | **OpenRouter prices**. NVIDIA's free trial publishes no price (**NVIDIA API reference**) |
| About 70% of input is cached on a normal day, because Pi repeats the system prompt and history at the front of every call | Observed | **Switch experiment**, finding 5 (cached share 55–85%, in blocks of 2,112 tokens on Lightning and 2,192 on Ultra) |
| NVIDIA does not document prompt caching for its hosted API | Documented (by absence) | **NVIDIA API reference**; **Provider caching notes** |
| NVIDIA's usage record carries the cached count in `usage.prompt_tokens_details.cached_tokens`; the API reference lists only `prompt_tokens`, `completion_tokens`, `total_tokens` | Observed (field); documented (its absence) | **NIM probe**; **NVIDIA API reference** |
| NVIDIA's cache lifetime: undocumented. We found it still warm after 12 s and 35 s; across sessions it was warm once and cold once | Observed | **Switch experiment**, finding 4 |
| Gemini 3.5 Flash-Lite: $0.30 in, $0.03 cached, $2.50 out per million; implicit caching is best effort; caching is "not available" on the free tier | Documented | **Gemini prices**; **Gemini caching** |
| Gemini's implicit cache hits were intermittent in our runs (one call hit, the next missed) | Observed | **Switch experiment**, finding 5 |
| Gemini is a fallback model only, never a step on the ladder | Our design | **ADR 0001** |
| Switching an NVIDIA history to Gemini fails with HTTP 400 "Function call is missing a thought_signature"; a placeholder signature makes Gemini accept it | Observed (the placeholder is not in Google's current docs) | **Switch experiment**, finding 7; **ADR 0001** |
| The usage meter prices each call from the provider's usage record and alerts when the day's spend passes the budget | Our design (it stands for our receipts and decision records) | **Router spec** stories 4, 20, 45 |
| A runbook for 429s, release notes and a system map in the engineering wiki | Invented (content written for the world) | `interim/world/world-1.0.2.yaml` |

Prompt-cache behaviour asked for by the interim brief: the brief points at **Prompt caching prices A** (Anthropic)
and **Prompt caching prices B** (OpenAI). Neither provider is in our pool, so the world uses NVIDIA's and Google's
own pages and our measurements instead (rows above).

### Pi behaviours the world does not simulate (used as static evidence, decoys or interview material)

| Behaviour | Label | Source |
|---|---|---|
| `pi.setModel()` from `turn_end` takes effect at the next LLM call; from the `context` hook it is one call late | Documented + observed | **Pi extension notes** §1; **Switch experiment**, finding 1; **ADR 0002** |
| A model switch starts cold: provider caches are per model, and Pi drops the other model's thinking blocks and tool-call signatures | Documented + observed | **Pi extension notes** §5; **Switch experiment**, finding 3 |
| An effort-only change (`enable_thinking` on/off) keeps the NVIDIA cache; NVIDIA ignores `reasoning_effort` | Observed | **Switch experiment**, finding 2 and run 1 |
| Compaction resets the cache for one call (warm again on the next); the summary call took 28 s | Documented + observed | **Pi extension notes** §4; **Switch experiment**, finding 6 |
| `before_provider_request` can rewrite the outgoing request, system instructions included | Documented | **Pi extension notes** §3 |

## 2. The incidents

The briefs in `interim/briefs/` hold the full "Mechanism cited from" lines. Status as of 2026-12-09: 01, 04 and 06 admitted and submitted.

| Incident | Status | Mechanism and where it comes from | What is invented in the world |
|---|---|---|---|
| 01 "Reviews on the small model" (caused by the plugin) | Admitted | A reader that looks a floor up under a field name that is no longer there finds nothing and treats the floor as 0, so floor work runs on the cheapest model. **Our design**: the real plugin's strict loader exists to stop exactly this (**Grilling log** Q24, **Router spec** story 13). It is also the published router component's failure mode `renamed-field-read-as-default` (**Swan components**) | The policy service and its schema v1.1 rename (our real policy is a local file). The decoy, an NVIDIA notice that Ultra retires on 2027-01-15, is invented: no such notice exists; in the world the provider's status and traffic clear it |
| 03 "Rate limited since lunch" (caused by the plugin) | Not admitted (three versions; see section 3). Not submitted | Each sub-task is its own Pi process (**Pi sub-agent example**, documented). NVIDIA counts every request on the key together, and the plan is 40 rpm (**NIM probe**, observed). If each process enforces the whole plan, together they send several times the plan and NVIDIA answers the excess with 429. Our plugin is designed against this with one file-locked budget per key (**Grilling log** Q25) | Router release r14 losing the shared lock. Load also doubles at 13:00 (sub-tasks run side by side), because at the world's 12 tasks a minute a per-process budget alone would not show. The decoy, a forum rumour that NVIDIA cut free-tier limits, is invented; our own account page showed 40 rpm and the world's provider status shows the plan unchanged |
| 04 "The meter says we spend a third more" (caused by the provider) | Admitted | The meter reads the cached-token count by field name from an **undocumented** NVIDIA field. If that field is renamed or missing, every cached token is priced at the full input price. The field is observed by us (**NIM probe**) and absent from the **NVIDIA API reference**; see **Provider caching notes**. This is the incident that rests on our own observation | NVIDIA's "API v2" that renames the field: NVIDIA has published no such version. It stands for "an undocumented field can change without notice". The decoy, Data's warehouse migration (a traffic story), is invented; the runners' request rate and the router's tier mix clear it |
| 06 "Agent spend fell by half" (caused by a policy edit) | Admitted | Same reader failure as 01 (a floor looked up under a key that is no longer there reads as 0), set off by an in-house edit instead of a schema release, and seen from the money side: floor work moves from Ultra to Lightning, so spend falls (simulated: about 62 to 32 cents an hour) while requests keep their pace. **Our design**: the strict loader (**Grilling log** Q24, **Router spec** story 13); our own `policy.yaml` will be edited on Thursday. Published failure mode `renamed-field-read-as-default` (**Swan components**) | Ravi's 09:00 tidy-up of `policy.yaml` (`floor` to `tier_floor`) and its change history. The decoy, an NVIDIA price list with lower prices from 1 January, is invented; Dmitri and the price list clear it, and the meter matching NVIDIA's own spend clears the "meter drops records" guess |
| 02 "Auth review fell through" (caused by the plugin) | Brief only, not in Sim Hours | A fallback on a 429 that drops one tier without checking the floor. Our fallback rule never goes below a floor (**ADR 0001**, **Grilling log** Q23′); NVIDIA 40 rpm (**NIM probe**); Gemini HTTP 400 on a switched history (**Switch experiment**, finding 7) | — |
| 05 "Cache hit rate fell off a cliff" (caused by a Pi extension) | Brief only, not in Sim Hours | A Pi extension that stamps a per-request value at the top of the system prompt in `before_provider_request` (**Pi extension notes** §3), so no prefix repeats and nothing is cached. Compaction as the decoy (**Switch experiment**, finding 6) | — |

Why incident 04 shows spend up by a third, not the brief's "tripled": in this world cached input costs 40% of
the input price (Ultra's ratio, **OpenRouter prices**). With 70% of input cached, input at full price costs
1 / (0.3 + 0.7 × 0.4) = 1.72× as much, and with output unchanged the total rises about 1.34×. A 3× rise would
need a cached price near zero.

## 3. Where the world departs from the real systems

- **Rates are scaled down.** A 15 rpm plan with 4 processes stands for NVIDIA's real 40 rpm: the published runner
  sends at most 40 tasks a minute in total, so a 40 rpm plan could never be exceeded four times over.
- **Floors apply to task kinds** (`review`, `plan`), not to directories (`payments/**`, `auth/**`) as in our policy.
- **One price ratio for both NVIDIA models.** The world prices cached input at 40% of input and output at 8× input
  for both (Ultra's ratios). Lightning's real ratios are 50% and about 2.7× (**OpenRouter prices**).
- **The Gemini fallback has no wire.** Google AI Studio is drawn with its usage feed to the meter, but the router
  never calls it. This is a known gap, not a design choice: in the real plugin the router calls Gemini when NVIDIA
  refuses (**ADR 0001**). The published router component has one request port and no "only on failure" option,
  so wiring Gemini in would send half the normal traffic to it. The fix for the final is our own router
  component with a fallback port used only after a 429 or 5xx; that would also let incident 02 show the
  thought-signature HTTP 400. The world was not changed before the interim, because a new world version would
  leave the admitted incidents 01 and 04 on the old one.
- **Not simulated:** the cost of throwing away a warm cache when switching models, dropped thinking blocks,
  the timing of `setModel` inside Pi, compaction, and the thought-signature HTTP 400.
- **Incidents the responder cannot fix in the run cannot be admitted.** Admission replays the answer key and
  needs a fix check that is true in a healthy world, false while the fault is active, and true again after the
  answer key's own actions. Incident 03 (per-process budgets) has no such action: nothing on the published router
  undoes the fault, and the real fix, a rollback by Tooling, happens outside the run. Version 1.0.1 checked for one
  shared budget again (failed: the answer key cannot restore it); 1.0.2 checked that the runners were left running
  (failed: already true when the solver is paged); 1.0.3 tried a scheduled rollback at 14:40 (does not compile:
  a sealed fault has no end time, and a fault that ends by itself would fail the "stays broken" control anyway).
  Only two faults in the published components can be repaired in a run, `policy_field_renamed` and
  `usage_fields_renamed`, which is why 01 and 06 share a mechanism. Incidents 02 and 05 have the same problem.
  The fix for the final is our own router component with a rollback action.
- **A simulation engine limit we found.** Every "last 5 minutes" value reads 0 in this world (the meter's
  `cached_share_bp`, the provider's status counts, the routing dashboard's tier mix and 429s, `router_log`,
  `router_429_log`), while cumulative metrics work (`provider_429s`, `rate_limited`, `requests_ok`,
  `spend_today`, `below_floor`, the runners dashboard). The incidents therefore lean on cumulative metrics.
  To be reported to the component owner as an engine issue.

## References

Opened on the dates given. Local files are paths in this repository.

- **Week 1 brief**: TRP2 Week 1 challenge brief, "The Routed Harness" (tenx.10academy.org), printed 2026-12-07;
  `TRP2-Week1-Challenge.md`.
- **Interim brief**: TRP2 Week 1 interim brief, "A World Where Routing Fails", printed 2026-12-08;
  `TRP2-Week1-Interim.md`.
- **Pi extension notes**: our research note on the Pi 1.8.0 extension API, `docs/research/pi-extension-api.md`,
  retrieved 2026-12-08 from `@earendil-works/pi-coding-agent@1.8.0` at commit
  `867444aa64f64a5dd69efe74a620530fa5fd37ea`. Primary docs:
  https://github.com/earendil-works/pi/blob/867444aa64f64a5dd69efe74a620530fa5fd37ea/packages/coding-agent/docs/extensions.md
  and `.../docs/compaction.md`; message transforms in
  https://github.com/earendil-works/pi/blob/867444aa64f64a5dd69efe74a620530fa5fd37ea/packages/ai/src/api/transform-messages.ts
- **Pi sub-agent example**:
  https://github.com/earendil-works/pi/blob/867444aa64f64a5dd69efe74a620530fa5fd37ea/packages/coding-agent/examples/extensions/subagent/
  (process spawn at `index.ts` L389–L434), opened 2026-12-08.
- **NVIDIA API reference**: NVIDIA, LLM APIs reference, https://docs.api.nvidia.com/nim/reference/llm-apis , and
  the endpoint references for Nemotron 3.5 Lightning
  (https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3-5-lightning-30b-a3b-infer) and Nemotron 3 Ultra
  (https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3-ultra-550b-a55b-infer), opened 2026-12-08.
- **NIM probe**: our observation, `docs/observations/2026-12-08-nvidia-nim-probe.md` (6 requests to
  `integrate.api.nvidia.com` and the build.nvidia.com account page, 2026-12-08).
- **Switch experiment**: our observation, `docs/observations/2026-12-08-model-switch-experiment.md` (three Pi 1.8.0
  runs with model switches, an effort change and a compaction, 2026-12-08; raw logs kept out of git under the
  NVIDIA trial terms).
- **Harbor smoke test**: our observation, `docs/observations/2026-12-08-harbor-smoke-test.md` (Pi in Harbor on
  Lightning, Ultra and Gemini, 2026-12-08).
- **Provider caching notes**: our research note, `docs/research/provider-caching.md`, retrieved 2026-12-08 (primary
  sources listed in it).
- **OpenRouter prices**: OpenRouter models API, https://openrouter.ai/api/v1/models , snapshot
  `pricing/openrouter-2026-12-08.json`, fetched 2026-12-08. Used as list prices for the NVIDIA-served models.
- **Gemini prices**: Google, Gemini API pricing, https://aistudio.google.com/docs/pricing , snapshot
  `pricing/gemini-2026-12-08.json`, fetched 2026-12-08.
- **Gemini caching**: Google, Gemini API context caching, https://aistudio.google.com/docs/caching , opened
  2026-12-08.
- **Prompt caching prices A**: Anthropic, Prompt caching, developer documentation (named by the interim brief;
  not used, Anthropic is not in our pool).
- **Prompt caching prices B**: OpenAI, Prompt caching, API documentation (named by the interim brief; not used,
  OpenAI is not in our pool).
- **Router spec**: `.scratch/model-router/spec.md`, our plugin spec, 2026-12-08.
- **Grilling log**: `.scratch/model-router/grilling-log.md`, the settled design decisions Q1–Q33, 2026-12-08.
- **ADR 0001**: `docs/adr/0001-gemini-is-fallback-only.md`. **ADR 0002**:
  `docs/adr/0002-switch-at-turn-end-not-virtual-model.md`.
- **Swan components**: Sim Hours published components `software/model-router@1.0.0`,
  `software/llm-provider@1.0.0`, `software/usage-meter@1.0.0`, `software/task-runner@1.0.0` (published
  2026-12-07), read through the Sim Hours MCP `component_get`, 2026-12-08 and 2026-12-09.
