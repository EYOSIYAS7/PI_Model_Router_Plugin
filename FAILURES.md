# Failures

Every failure of the plugin seen in our runs this week (tuning, smoke and held-out), each matched to an incident
in `PREDICTIONS.md` where one fits. A failure here is the plugin doing something wrong or not doing what its
policy promises; a task the agent simply failed to solve is not one, unless the router's choice of model is part
of why. Provider faults that the plugin handled as designed are listed at the end, apart.

Evidence is in `traces/<task>/<config>.jsonl` (decision records) and `runs/<task>/<config>.json`, cited per item.

## Scoring the predictions

Scored by `python3 harness/brier.py`, which reads the frozen table in `PREDICTIONS.md` and the table below.
An incident counts as happened only under the "It counts as happening if…" rule written in `PREDICTIONS.md`.

| Incident | p (frozen) | Happened | Why |
|---|---|---|---|
| 01 Reviews on the small model | 0.05 | 0 | No floored call ran below its floor. Signal floors were raised 20 times across the 0.10.0-0.12.0 traces (s3 17, s1 2, s2 1) and every call under one ran on the floor's step (checked over every decision record in `traces/`). Path floors never fired: no held-out or tuning task touched `payments/` or `auth/`. |
| 04 The meter says we spend a third more | 0.07 | 0 | Never did a record read a cached count of 0 while the provider cached. Receipts and records take Pi's `cacheRead`, and every reported count was used as reported. Related but not this incident: F3 below, where the policy *assumed* Gemini caches nothing. |
| 06 Agent spend fell by half | 0.06 | 0 | We edited `policy.yaml` three times (0.10.0, 0.11.0, 0.12.0). No edit left a floor unapplied: the strict loader accepted each version, the floor tests run against the real file, and no record shows a floored call below its floor (as for 01). |

Not submitted, tracked for completeness (not in the Brier score): **03** (per-process budgets, p 0.10) did not
happen: no HTTP 429 in any trace; runs went one at a time. **02** (fallback under a floor, p 0.03) did not
happen: no fallback while a floor was in force. **05** (prefix changes on every call, p 0.04) did not happen:
cache hit rates stayed at 87-93% (`RESULTS.md`).

## Failures of the plugin

### F1. Flash-Lite "thinking off" went out thinking (0.11.0, tuning)

- **Seen:** cpp-linter-hooks-206 (tuning, Best, 0.11.0): 10 calls decided Flash·off were sent with thinking on;
  their records say `applied: false`. `traces/cpp-linter__cpp-linter-hooks-206_interface/Best.jsonl`.
- **Cause:** Pi clamps "off" for Gemini 3.5 Flash-Lite to its lowest thinking level ("minimal"), because the
  model's `thinkingLevelMap` has `off: null` (pi-ai `models.js` `clampThinkingLevel`). The ladder step could not
  exist.
- **Fixed:** policy 0.12.0 drops the step (`d6eb987`); no `applied: false` on the held-out runs.
- **Matches:** no incident in `PREDICTIONS.md`.

### F2. A step down from Gemini to Lightning failed (0.11.0, tuning)

- **Seen:** isort-2491 (tuning, Best, 0.11.0): at call 57 the adapter's `set_model` failed, so Pi stayed on
  Gemini for calls 57-61 while the records asked for Lightning. `traces/pycqa__isort-2491/Best.jsonl`.
- **Cause:** the adapter tried only one provider when it switched model.
- **Fixed:** `6f35fce`, before the other tuning tasks and all held-out runs.
- **Matches:** no incident.

### F3. Flash-Lite's cache assumed to be zero (0.11.0, tuning)

- **Seen:** on the three 0.11.0 tuning tasks the Flash-Lite estimates were 240% too high ($0.88 estimated vs
  $0.26 reported over 79 calls): they expected 0 cached tokens, the provider reported 2.42M.
  `python3 harness/estimates.py --all` on the 0.11.0 traces.
- **Cause:** the policy set Flash-Lite's `cache_block_tokens` larger than any prompt, from Google's pricing page
  (no caching on the free tier). Gemini does cache there, in blocks of about 2,035 tokens.
- **Fixed:** policy 0.12.0 (block 2,035). On the held-out runs the Flash-Lite estimates are 4% low over 126 calls.
- **Matches:** closest to 04 (cached tokens priced as uncached), but 04 needs a *read* of 0; here the policy
  expected 0 before reading anything. Scored as not 04 (above).

### F4. Switch estimates ignore a still-warm cache (0.12.0, held-out)

- **Seen:** all held-out Best runs: the 21 switch estimates are 133% high ($0.178 vs $0.076). They expect the new
  model to start cold; the providers reported 537,758 cached tokens on those calls, because a switch *back* to a
  model within minutes found its prefix still cached. `RESULTS.md`, Switch economics.
- **Effect:** `payback` overprices switching back to a model, so it may refuse switches that would have paid.
- **Not fixed** (found after the held-out runs; `KNOWN_GAPS.md`).
- **Matches:** no incident.

### F5. The router kept a wrong fix on the cheap model (0.12.0, held-out)

- **Seen:** pyinfra-1679 (held-out, Best): reward 0 in 30 calls; A (Flash-Lite alone) passed it. The first edit
  succeeded at call 10 and two more by call 20, so the rules engine advised Lightning (off while edits
  succeeded, on when a command failed) for calls 11-28. `s3-stalled` was raised after 8 calls without an edit
  (decision for call 29); two Flash-Lite calls later the agent declared the task done.
  `traces/pyinfra-dev__pyinfra-1679_interface/Best.jsonl`.
- **Cause:** the step-up signals measure progress (edits succeed, tests pass or fail), not correctness. Edits
  that succeed keep the session on Lightning even when they do not fix the bug, and no test run failed twice
  (s1) before the agent stopped.
- **Not fixed:** policy unchanged after the held-out runs.
- **Matches:** no incident (the predicted incidents are about floors and meters, not routing quality).

### F6. Lightning stalled for 48 calls (0.9.0, tuning)

- **Seen:** anyio-1121 (tuning, Best, 0.9.0): after one "successful edit" (a repro script, `test_repro.py`) the
  router moved to Lightning and stayed there 48 calls without another edit; reward 0, while A passed.
  `traces/agronholm__anyio-1121/Best.jsonl`.
- **Fixed:** policy 0.10.0 added `s3-stalled` and `scratch-files`.
- **Matches:** no incident.

### F7. The receipt's cache wording is stale (0.12.0)

- **Seen:** every 0.12.0 receipt's pinned-to-A method note says "(none on Gemini's free tier)"; the figure itself
  uses the 2,035 block. `runs/*/Best.json` receipts.
- **Not fixed:** text in `plugin/`, not changed during or after the held-out runs.
- **Matches:** no incident.

## Provider faults, handled as designed (not plugin failures)

- **Gemini 503 "high demand"** on held-out A: copier-2646 (46 of 75 attempts failed), fusesoc-776 (23 of 32),
  ytmusicapi-909 (17). With routing off there is no fallback, so Pi stopped retrying and the run ended. On Best
  the fallback moved a refused Lightning call to Flash-Lite once (hermes-webui-330); 10 Flash-Lite 503s were
  retried by Pi.
- **Gemini's free-tier token limit** made ytmusicapi-909 (A) wait about 40 of its 50 minutes: the plugin holds
  Flash-Lite to 200,000 tokens a minute, so 112K-token prompts went out one a minute and Harbor's agent timeout
  ended the run. The budget worked as designed (a refusal of the token limit is one Pi does not retry); the
  margin under Google's 250,000 cost time.
