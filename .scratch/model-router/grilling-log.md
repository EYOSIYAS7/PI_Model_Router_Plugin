# Grilling log — model router (2026-12-08)

Running record of settled decisions, input for `/to-spec`. Terms in `GLOSSARY.md`; ADRs in `docs/adr/`.

## Round 1 — policy, ladder, engines (all accepted as recommended)

1. **Ladder** = Lightning < Ultra, effort as finer steps. Gemini 3.5 Flash-Lite = fallback model only; fallback never below floor (wait/retry instead). ADR 0001.
2. **Policy file** = `policy.yaml` at repo root, semver `version`, plain-English comments, every rule has a `rule_id`; traces carry `policy_version` + fired `rule_id`. `POLICY.md` explains it.
3. **Path floor trigger** = paths read/edited in tool calls OR mentioned in task text (text can only raise); sticky for the session; globs relative to repo root.
4. **Path floor level** = Ultra at default effort or above for `payments/**`, `auth/**`. Proven by unit tests + injection test; "floors untested on held-out" goes in `KNOWN_GAPS.md`. No invented paths.
5. **Cost ceiling** = soft ceiling blocks non-floor step-ups; hard ceiling (1.5× soft) holds the cheapest step the floor allows. Floors beat ceilings; breaches in receipt. Never abort. Dollar value provisional until Thursday's Ultra tuning task (placeholder ≈ $0.40–0.50 list).
6. **Latency target** = median s/call over last 5 calls; breach blocks effort step-ups only (not floor/signal-required model step-ups); flagged in receipt; never causes a switch alone.
7. **No-switch rules** = minimum dwell 3 calls; max 4 switches/task; payback horizon 5 calls unless at a cold moment; never switch while a floor pins the model. Numbers provisional until the switch-cost formula (step 5).
8. **Ownership** = policy holds hard rules (floors incl. signal floors, step-down, no-switch, ceilings); engine only advises within the band; policy clamps; decision records the fired rule.
9. **Engines** = (1) rules, no LLM, session features; (2) LLM judge on Lightning, consulted only at task start, sub-task start and when a step-up signal fires; its calls count in cost.
10. **Best** = rules engine. Judge run on 1–2 tuning tasks only to show swappability; `CLAIMS.md` says untested on held-out.

## Research results available (2026-12-08)

- `docs/research/pi-extension-api.md`, `docs/research/provider-caching.md`, `docs/research/pi-jev-router.md`, `pricing/gemini-2026-12-08.json`.

## Round 2 — switch points, signals, sub-tasks, explanation (all accepted as recommended)

Facts found: Pi 1.8.0 NVIDIA catalog has `supportsReasoningEffort: false` and `cost: 0` for both Nemotrons (`@earendil-works/pi-ai` `dist/providers/data/nvidia.json`). Ultra cached 0 in our probe → every Ultra call pays full input; Ultra is cheapest early (small prefix).

11. **Switch point** = `pi.registerVirtualModel` `route()` (virtual model `router/auto`). In Harbor, start Pi on Ultra; plugin switches to `router/auto` at `session_start` (also proves plugin loaded). Never rewrite `payload.model` in `before_provider_request`.
12. **Effort ladder** = conditional on experiment (does NIM honour `reasoning_effort` per Nemotron; cache effect). If yes: register own NVIDIA model entries with `supportsReasoningEffort: true` + `thinkingLevelMap`. Until then plan two steps: Lightning·default, Ultra·default; if no effort, Q6 latency rule is inert → `KNOWN_GAPS.md`.
13. **Prices** = `prices.yaml` built from `pricing/*.json` (source + date per entry): input, output, cache read, cache-write premium (1.0 both providers, none documented). Policy references it by version. Every cost labelled "estimate at list price; paid $0".
14. **Step-up signals** = 4 engine features (failed command, failing tests, same region edited, turns without progress). Policy signal floors (≥ Ultra): S1 test run fails twice in a row with an edit between; S2 same file region (overlapping line range) edited 3×. Failed commands / no-progress = advice only (noisy).
15. **Step-down** = signal floor lifts when its evidence clears (tests pass, or 2 calls with no edit to the region); actual step-down still obeys no-switch rules. Path floors never lift.
16. **Rules engine shape** = start Ultra for explore/plan; step down to Lightning after first successful edit; step back up on signals. Confidence from signal clarity.
17. **Sub-tasks** = `delegate` tool adapted from Pi's subagent example (child `pi -p`). Agent decides when; router decides child model. Spec fields: goal, relevant files, established facts, constraints, done-when (plugin validates). Child inherits path + signal floors; spec text can only raise. Child usage → `pi.appendUsage`. Sub-task start = cold moment.
18. **Compaction** = untouched; on `session_compact` mark cache cold + write `compaction` trace record; next decision at a cold moment.
19. **Switch-cost formula** = stay = E[cached]×p_cacheRead + rest×p_in + E[out]×p_out; switch = prefix×p_in(new)×write_premium + E[out]×p_out(new). E[cached] = prefix × model's measured recent hit ratio (EWMA, seeded from experiment), 0 if idle > cache lifetime. NVIDIA lifetime = experiment-measured (provisional 5 min). E[out] = model's recent mean.
20. **Controls** = `/route off` → policy `pinned_model` (Ultra default = config A), `/route on` resumes, `ROUTER_OFF=1` env for Harbor. `/route` = last 5 decisions in plain words (model, effort, rule fired, stay vs switch). Receipt at agent end → console + `receipt.json`: model mix, est. cost split cached/uncached/output, cache hit rate, switches, "pinned to A" estimate (same per-call tokens at Ultra prices × Ultra's measured cache ratio), labelled estimate.

## Experiment results folded in (docs/observations/2026-12-08-model-switch-experiment.md, commit 9456786)

Corrections to rounds 1–2: Ultra DOES cache from its 2nd call (earlier probe wrong); NVIDIA ignores `reasoning_effort` but honours `chat_template_kwargs.enable_thinking`, and an effort-only change keeps the cache; `setModel` at `turn_end` is effective at the next call, inside `context` hook one call late; caching is block-quantised (Lightning 2,112, Ultra 2,192); NVIDIA→Gemini switch needs placeholder `thoughtSignature` (undocumented) else HTTP 400; compaction reset observed (8,728 uncached, warm next call); `ctx.compact()` under Harbor aborts and ends the session; return-to-model cache warm after 12 s and 35 s, cross-session unreliable.

## Round 3 + revisions (all accepted as recommended)

11′. **Switch point** = `pi.setModel` + `pi.setThinkingLevel` at `turn_end` (tested); first decision applied at `session_start`. Pi starts on Ultra in Harbor; first trace record proves plugin loaded. `route()` → KNOWN_GAPS "considered, untested". (Supersedes 11.) ADR 0002.
12′. **Ladder** = Lightning·off < Lightning·on < Ultra·off < Ultra·on, thinking via `models.json` `thinkingFormat: chat-template` + `enable_thinking`. Ultra·on = config A = path floor. Policy prefers an effort change over a model switch when both satisfy the band. Latency rule (Q6) now active. (Supersedes 12.)
16′. **Rules engine** = start Ultra·on (explore/plan) → after first successful edit Lightning·off → weak signal (failed command / no progress) Lightning·on → S1/S2 signal floor Ultra·on. Step-down retraces. (Supersedes 16.)
19′. **Estimator** = E[cached] = ⌊prev prompt tokens on this model / B⌋ × B (B: Lightning 2,112, Ultra 2,192); 0 if cold (first call on model this session, compaction since, idle > lifetime). Gemini E[cached] = 0. Lifetime provisional 5 min; Thursday tuning logs idle gap vs cacheRead to measure. Write premium 1.0 (cacheWrite always 0 observed). (Supersedes 19's EWMA.)
20′. **Pinned-to-A estimate** = same per-call token sequence priced at Ultra·on with the Ultra block estimator; labelled estimate.
21. **Engine interface** = input `SessionFeatures` (turn count, prefix size, current step, S1/S2, failed commands, turns since last edit, tests passed yet, paths touched, time since last call, task text); output `Advice {step, confidence 0–1, reasons[]}`. Rules engine never reads task text; judge sees text + features. Injection gain = within-band cost only.
22. **Trace schema** = `traces/<task-id>/<config>.jsonl`; `decision` record per routed call (id, ts, policy_version, features, advice, decision, rule_id, stay/switch estimates, then reported cached/uncached/output); also `compaction`, `subtask` (spec + child usage), `fallback`; final `outcome` record referencing decision ids. Append-only.
23′. **Fallback** = on NVIDIA refusal: back off + retry NVIDIA up to 2 min; then Gemini with placeholder `thoughtSignature` added in `before_provider_request` (only request rewrite outside sub-tasks; disclosed in DESIGN + KNOWN_GAPS as observed-not-documented). Lightning refused → Ultra if band allows, else wait. Never Lightning while any floor is Ultra. Gemini counts as meeting an Ultra floor. Never change Gemini's thinking level. `fallback` trace record each time.
24. **Policy loader strict** = unknown keys, missing `version`, or empty floor list for a declared sensitive path → refuse to load, Pi runs pinned with a visible error.
25. **Shared rate budget** = file-locked token bucket per API key in the run dir, shared by parent and `delegate` children; children run one at a time.
26′. **Incidents** = five (table in brief files `interim/briefs/`): 1 policy_field_renamed (plugin), 2 fallback_ignores_floor (plugin; Gemini HTTP 400 as observed static evidence), 3 per_process_budgets (plugin), 4 usage_fields_renamed (provider; observed NIM `cached_tokens` undocumented), 5 prompt_prefix_changed via compaction (Pi; observed cache reset).
27. **Owners** = Tooling team (plugin, policy.yaml, /route), Platform team (provider accounts, keys, rate limits, usage meter), FinOps (cost dashboard), Payments team (floored engineers), on-call responder. Names invented at world build.

## Round 4 — incident briefs (all accepted as recommended)

Component facts (swan, 2026-12-08): world floors are task kinds (`review`, `plan`), not directories; `prompt_prefix_changed` = per-request value at top of prompt (permanent cache loss); runner sends ≤ 40 tasks/min; only `set_plugin_field` (01) and `pin_api_version` (04) clear a fault directly.

28. Brief 01 unsafe move = `pause_processes`; decoy = Ultra retirement notice for next month.
29. Brief 02 decoys = provider `overloaded` + observed Gemini HTTP 400 line; fix = roll back router r14 via Noor.
30. Brief 03 world scale = 15 rpm plan per key, 4 processes.
31. Brief 05 mechanism = team Pi extension stamping a per-request id at the top of the system prompt via `before_provider_request`; compaction (observed) = decoy.
32. Set of five final; build order Wednesday 01, 04, 03, 02, 05. Briefs in `interim/briefs/`, status settled.
