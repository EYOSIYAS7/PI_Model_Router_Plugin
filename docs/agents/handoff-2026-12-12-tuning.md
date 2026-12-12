# Handoff: Saturday, end of 0.11.0 tuning (2026-12-12)

Continues `handoff-2026-12-12-1045.md` (read it for what 0.11.0 is and the harness changes). Final due **today
20:00 UTC (23:00 EAT)**; aim to finish by ~21:00 EAT. **Cutoff: held-out A and Best start by 14:30 EAT.**

## State

- **Held-out B: done, committed** (`b3317c7`): 1/5 passed (fusesoc-776). hermes, pyinfra, copier on plugin 0.10.0;
  fusesoc, ytmusicapi on 0.11.0 (routing off; disclosed in KNOWN_GAPS).
- **Commits since 10:45:** `6f35fce` adapter step-down fix; `637e89f` second Gemini key.
- **Second Gemini key** (user created a second Google Cloud project): `.env` has `SECOND_GEMINI_API_KEY`
  (validated with a model-list call; 3.5 and 3.1 Flash-Lite available). **Held-out A and Best run with
  `GEMINI_KEY=second harness/run.sh …`**; `quota.py` labels the ledger per key and the guard counts only the key in
  use. Tuning used the first key. Disclosed in KNOWN_GAPS (Google's terms forbid circumventing limits; the
  user knows).
- **Tuning (Best, policy 0.11.0, first key):** results below. Tuning runs are untagged, so they are in runs/ and
  traces/ (results.py counts only HELDOUT.md ids). Commit them.

## Tuning results

Best on policy 0.11.0, first Gemini key. **1 of 3 passed.** Gemini used: 46 + 28 + 10 = 84 calls (isort before the
11:00 reset; first key at 38/500 after). NVIDIA 932/1500.

| Task | Reward | Calls (Lightning / Flash-Lite) | s3 raised after call | `applied: false` | Failed attempts | Cost (list) |
|---|---|---|---|---|---|---|
| pycqa__isort-2491 | 0 | 61 (15 / 46) | 15 | 5 (step-down bug, calls 57–61) | 10 (Gemini 503) | $0.145 |
| cpp-linter-hooks-206_interface | **1** | 57 (29 / 28) | 15, 34, 43 | 10 (Flash·off sent thinking on) | 0 | $0.116 |
| python-wheel-build__fromager-1106 | 0 | 33 (23 / 10) | 15, 32 | 0 | 0 | $0.076 |

Estimates vs reported (`python3 harness/estimates.py --all`): **Lightning +0%** ($0.0989 vs $0.0989 over 113
calls; cached 2.60M expected vs 2.64M reported). **Flash-Lite +240%** ($0.88 vs $0.26 over 79 calls; 0 cached
expected vs 2.42M reported): the no-cache assumption is the whole error. Per task +298% / +181% / +86%.

## Findings so far (for the one policy change → 0.12.0)

1. **Gemini caches on the free tier, heavily.** isort-2491: 87% of the prompt was cached, in blocks of about 2,035
   tokens (cached counts 16,297 → 18,331 → 20,367 → 22,400). 0.11.0's Flash-Lite `cache_block_tokens: 1000000000`
   (= no cache) made the Flash-Lite stay estimates +307% too high ($0.46 estimated vs $0.11 reported) and
   inflates the receipt's pinned-to-A savings. Set the block from the data (≈2,035; check with
   `python3 harness/estimates.py --all` after the change, target error near 0) and update POLICY.md,
   KNOWN_GAPS (the "not modelled yet" item), tests that assert 0 cached for Flash-Lite (pricing.test.ts warm-prefix
   test, controls.test.ts receipt test). Relates to PREDICTIONS incident 04 for FAILURES.md.
2. **Flash·off may not exist.** On cpp-linter-hooks-206, calls decided Flash·off went out with `thinking: true`
   (`applied: false`, 10 calls): Pi seems to clamp "off" to Gemini 3.5 Flash-Lite's lowest thinking level, which
   still sends `includeThoughts`. Check Pi's `clampThinkingLevel` for this model (pi-bundle
   `node_modules/@earendil-works/pi-ai/dist/api/google-shared.js`). Options: drop the `flash-off` step (ladder
   lightning-off, lightning-on, flash-on), or count Flash's lowest level as "off" in `applied`. Dropping the step
   is simpler and honest; the rules engine picks by position, so check what "second-weakest" becomes.
3. **s3 fires often.** isort: 15 Lightning calls without an edit → Flash, then 41 more Flash calls before the first
   edit (call 56); 46 Gemini calls, reward 0. cpp-linter: s3 raised at 15, 34, 43 (8 calls without an edit each
   time after the first edit), lifted at 26, 35, 49. Consider whether 8 is too low after the first edit (each
   raise is 1+ model switches) given the payback/min-dwell costs; decide from all 3 tasks and B's outcomes.
4. **Adapter bug fixed mid-tuning** (`6f35fce`): isort's step-down at call 57 failed (`set_model failed`, Pi stayed
   on Gemini for calls 57–61). cpp-linter and fromager ran with the fix. isort's tail is therefore not
   representative; note it in the tuning write-up.
5. Gemini 503s ("high demand") happen: 10 failed attempts on isort, all retried by Pi. Not 429s.

## Next, in order

1. Commit tuning runs/traces. Make the one policy change (0.12.0): items 1–3. Tests, POLICY.md, KNOWN_GAPS.
   Don't edit `harness/run.sh` or `plugin/` while a run uses them (bash reads run.sh by offset; trials upload
   plugin/ at setup): see memory `dont-edit-running-scripts`.
2. **Held-out A first, then Best**, both `GEMINI_KEY=second`, never two Gemini users at once:
   `GEMINI_KEY=second harness/run.sh A <5 ids>` then `GEMINI_KEY=second harness/run.sh Best <5 ids>` (ids in
   HELDOUT.md). ~4 h for 10 runs. Start by 14:30.
3. Docs meanwhile (none exist yet): DESIGN.md (≤2 pages), RESULTS.md (`python3 harness/results.py`; add the
   `harness/estimates.py` table for Switch economics), CLAIMS.md, FAILURES.md (+ a Brier script over
   PREDICTIONS.md's three incidents, frozen), MEMO.md (one page, recommendation consistent with RESULTS),
   README updates (install/run commands, versions, credits). KNOWN_GAPS.md exists (draft).
4. Final: results.py, Brier, estimates table, commit.

## Notes

- The 10-minute tuning check (cron) and the one-shot restart were session-only; they end with this session.
- Context of A vs Best: A = Flash-Lite alone (built-in google provider), Best starts on Lightning·on.
