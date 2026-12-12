# Handoff: Saturday late morning (2026-12-12, written ~10:05 EAT, updated ~10:15)

Continues `handoff-2026-12-12-morning.md` (read it for the pool table, the Gemini limits and the layout
notes it points to). Final due **today 20:00 UTC (23:00 EAT)**; aim to finish by ~21:00 EAT.

## Decided this session

1. **Pool: go.** A = `gemini-3.5-flash-lite` (Google), B = `nvidia/nemotron-3.5-lightning-30b-a3b`
   (NVIDIA), backup on a Gemini 429 = `gemini-3.1-flash-lite`, **Ultra out**. Best starts on Lightning and
   steps up to Flash-Lite.
2. **Held-out B runs started at 09:52 EAT on policy 0.10.0** (user's go), then stopped (below). With routing off the plugin uses
   only the policy's version string and the NVIDIA `rate_limit` (`router.ts` `provider_response` branch);
   no decision, no model change, no fallback (`call_failed` branch returns when `!on`), no `delegate` tool
   (`pi-adapter.ts`, `if (routing && !seed)`). So B on 0.10.0 = B on 0.11.0 **provided** 0.11.0 keeps
   `rate_limit.requests_per_minute: 30` and the routing-off path unchanged. Add a test that pins that
   (no set_model, no fallback, no delegate when routing is off). Disclose the label in KNOWN_GAPS.
   - **B was stopped by the user at ~10:10 EAT**, partway through. Log:
     `~/Documents/week1/harbor-jobs/heldout-B.log`. State:
     - hermes-webui-330: done, 34 calls, reward 0.0, in runs/ and traces/ (uncommitted)
     - pyinfra-1679: done, 55 calls, reward 0.0, in runs/ and traces/ (uncommitted)
     - copier-2646: stopped ~2 min in, no result; partial job folder in harbor-jobs (`run.sh` moves it
       aside on a rerun). Harbor removed its trial container.
     - fusesoc-776, ytmusicapi-909: not started
     - Nothing running in the background. NVIDIA ledger 702/1,500.
   - The user hasn't said why or what B should do next: **ask before restarting it.** Re-running the same
     command skips the two finished tasks and resumes at copier-2646.
3. **Scope cut:** the morning note's router step 3 (full 429/503/413 handling matrix, router-level daily
   Gemini count) is **dropped**. Half the grade is Results integrity + Calibrated claims; all 15 runs
   with consistent figures matter more than router polish. The Gemini daily count goes in `quota.py`.

## Policy 0.11.0: the planned change (nothing edited yet)

Code read this session: `plugin/src/core/router.ts` (decide, settle, throttle, refused, turn_end),
`policy.ts`, `pi-adapter.ts`, `test/helpers.ts`. Plan:

- **policy.yaml:** models `lightning` (nvidia, block 2112) and `flash` (google, `gemini-3.5-flash-lite`,
  `cache_block_tokens` very large = no caching on the free tier). Ladder `lightning-off`, `lightning-on`,
  `flash-off`, `flash-on`. `pinned: flash-on` (= A). Path floors, s1, s2, s3 → `flash-on`.
  Rename rule `start-strong` → `start-step`, step `lightning-on`. s3 gains `calls_before_first_edit: 15`
  (stalling before the first edit counts; larger than 8 so it doesn't spend the 500/day Gemini allowance
  on normal repo reading). Fallback: provider google, model `gemini-3.1-flash-lite`, retry 2 min,
  12 RPM, 200K TPM, `counts_as: flash-on`. NVIDIA `rate_limit` stays 30.
- **Per-model rate budgets:** a model may carry its own `requests_per_minute` / `tokens_per_minute`
  (Google limits are per model per project); models without them share `rate_limit` (NVIDIA: per key).
  Router: replace `budget`/`fallbackBudget` with a budget per key; adapter makes
  `fileBudget(rate-budget-<key>.json)`. Throttle and the 429 `blockUntil` use the budget of the model the
  request goes to.
- **Placeholder thought signature:** send `sign_tool_calls` on **every request to a Google model**, not
  only the fallback (the adapter only fills missing `thoughtSignature`, so Gemini's real ones are kept).
  This is a message change outside sub-tasks: DESIGN.md must say so (Context integrity row).
- **Rules engine:** no hard-coded step ids; use the `steps` list (strongest first): signal floor → top,
  no edit yet → `lightning-on`, weak progress → `lightning-on`, edits succeeding → `lightning-off`.
  Check `judge.ts` for hard-coded ids too.
- **s3 before the first edit:** raise when `successfulEdits === 0 && call >= callsBeforeFirstEdit`; the
  first real edit lifts it. Floors are clamped after `settle`, so it beats `start-step`.
- **Fallback chain (`refused`)** already generalises: Lightning refused → top (Flash-Lite) at once unless
  a ceiling holds; top refused for `retry_minutes` → fallback (3.1). Reword the "NVIDIA refused" texts.
- `PLUGIN_VERSION` 0.11.0; adapter `PINNED` → `google/gemini-3.5-flash-lite`; receipt's pinned-A estimate
  prices Flash-Lite with no cache and keeps the "estimate" label; strings saying Ultra → generic.
- `prices.json`: add 3.1 Flash-Lite (check the price and date at aistudio pricing).
- **Tests:** helpers export `ULTRA`; many tests use Ultra ids and switch costs. Update to the new
  ladder; add the routing-off test (above) and tests for per-model budgets, s3 before first edit, the
  Google signing.

## Harness

- `run.sh`: A = Pi pinned to `google/gemini-3.5-flash-lite` via Pi's built-in google provider
  (`GEMINI_API_KEY` is already passed with `--ae`); Best starts on Lightning (harbor-endpoint).
  `router_pi_agent.py` builds models.json for NVIDIA only: check A works without it.
- `quota.py`: count Gemini calls per day per model (500 RPD each; resets 11:00 EAT, i.e. not again before
  the deadline). Budget today: A ≤ ~300 + Best + smoke on 3.5 Flash-Lite; 3.1 has its own 500.
- `collect.py`: stamp the task reward onto **every decision record** (the brief: "one JSONL record per
  decision … and the task outcome"); today only a final `outcome` record has it.
- `results.py`: strictly the HELDOUT.md ids (anyio-1121 is rehearsal; reporting it caps Results at 1).

## Rubric and submission: what the plan must cover

Full text was pasted by the user this session; the points that change work:

- **Switch economics:** needs a written comparison of estimates vs provider-reported usage, else ≤ 3.
  Write a script over Best decision records (`estimates.stay`/`switch` vs `usage`) → table in
  RESULTS.md. Flash-Lite has no cache, so most of the cache comparison rests on Lightning calls.
- **Policy & engines:** every rule in POLICY.md must have code, else ≤ 3. Update POLICY.md to 0.11.0
  (rule index, `start-step`, `calls_before_first_edit`). Two engines (rules = no LLM, judge); floors
  after advice in `decide()`; step-up signals s1/s2/s3; step-down via `follow-advice` + floor lifts.
- **Context integrity:** list every outgoing-request change (Gemini signature; the max-turns system
  prompt line is the harness, all configs). Compaction code: `compaction` branch in `router.ts`.
- **Results integrity:** every held-out id × A/B/Best; cost per passed task must recompute; say where
  Best did worse than A.
- **Calibrated claims:** PREDICTIONS.md stays frozen (committed 2026-12-10, before any held-out run).
  FAILURES.md maps "below Ultra" to "below the top step (Flash-Lite·on)" and scores each outcome; compute
  the Brier score with a script so it recomputes exactly.
- **Explanation:** `/route`, receipt with labelled pinned-A estimate, off switch; MEMO.md opens with a
  recommendation consistent with RESULTS.md.
- **Gates:** no number without a run file/trace; an undisclosed gap caps every row at 3, so keep
  KNOWN_GAPS as a running list from now. Interview draws 5 Best decision records: which model, why,
  cost of staying.
- **Submission list:** README (install command, run command, Pi 1.8.0, Harbor 0.28.0, adapter
  `harness/router_pi_agent.py` forked from Harbor's Pi agent, credits with our parts marked), POLICY.md +
  policy file, DESIGN.md ≤ 2 pages (engines + interface, routing levels and context, switch-cost model,
  what a switch loses, compaction, next-call test: the 12-08 experiment covered NVIDIA only, so cite the
  smoke test's `applied: true` on a Flash-Lite call), HELDOUT.md unchanged, runs/, traces/, RESULTS.md,
  PREDICTIONS.md, FAILURES.md, CLAIMS.md, KNOWN_GAPS.md, MEMO.md (one page to Copperline's VP).
  DESIGN, RESULTS, CLAIMS, FAILURES, KNOWN_GAPS, MEMO **don't exist yet** (~2 h).

## Order

1. 0.11.0 code + tests (~2 h). Keep the B-invariance test.
2. Harness + `collect.py` + `quota.py` (~30–45 min).
3. After 11:00 EAT: smoke (full first request, one tool call, usage reported; a Lightning→Flash-Lite
   switch with `applied: true`), then Best on anyio-1121 + a short A smoke.
4. Held-out A and Best (10 runs, ~4 h); draft docs and the estimate-vs-usage script meanwhile.
5. `results.py`, Brier script, final docs pass, commit (B's runs/traces included).

## KNOWN_GAPS so far

Pool changed on the last day (tutors' two-provider rule; dashboard limits); A = Flash-Lite is a weaker
baseline than Ultra; router untuned on the new pool; B ran on 0.10.0 (label only, see above); 0.10.0
tuned and checked on one task; scratch-file patterns match by name only; Gemini free tier has no caching
(the cache estimates do nothing on Flash-Lite); trial containers' slow link (pip looks hung); n = 5.
