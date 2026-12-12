# Handoff: Saturday morning (2026-12-12, written ~10:00 EAT)

Continues `handoff-2026-12-11-evening.md` (layout, gotchas and interpretations in the 12-10 midday note
still hold). Final due **today, Saturday 2026-12-12, 20:00 UTC (23:00 EAT)**. Midday is no longer
reachable; aim to finish by ~21:00 EAT.

## Decision this morning: change the model pool (A and B from two providers)

The tutors' page `free-api-keys-menu.md` (repo root, untracked; also ~/Downloads) says "your A and B
must still come from two different providers, with a 3x price gap on both input and output". The user
agreed: **A and B must come from different providers.** Our A (Ultra) and B (Lightning) are both
NVIDIA, so the current setup fails that. The brief (`TRP2-Week1-Challenge.md`) still says A = strongest
model in the pool, B = cheapest.

The user's AI Studio dashboard (one project, one key `GEMINI_API_KEY`), free tier, per project:

| Model | RPM | TPM | RPD |
|---|---|---|---|
| Gemini 4 Hydrogen | 5 | 250K | **20** |
| Gemini 3.8 Flash | 5 | 250K | **20** |
| Gemini 3.5 Flash-Lite | 15 | 250K | **500** |
| Gemini 3.1 Flash-Lite | 15 | 250K | **500** |
| Gemma 4 26B/31B | 30 | **16K** | 14.4K (TPM below Pi's ~33K first request: unusable) |

Hydrogen/3.8 Flash cannot be A: A is pinned, ~60 calls a task, ~300 for 5 held-out tasks. (The tutors
used Hydrogen for an 8-call smoke task and as a rarely used higher tier, across two projects. Do not
multiply projects to get around the limit; the page itself says check the terms.) 3.8 Flash also fails
the 3x output gap against Ultra (3.75/2.00).

**Proposed new pool (recommended; awaiting the user's final "go" in the new session):**

| Role | Model | Provider | $/M in / out | Limit |
|---|---|---|---|---|
| A (strongest in pool) | `gemini-3.5-flash-lite` | Google | 0.30 / 2.50 | 500 RPD, 15 RPM, 250K TPM |
| B (cheapest) | `nvidia/nemotron-3.5-lightning-30b-a3b` | NVIDIA | 0.06 / 0.16 | no quota, ~40 RPM |
| Gemini backup on 429 | `gemini-3.1-flash-lite` | Google | (check price) | own 500 RPD |

Gap A/B: 5x in, 15.6x out. **Ultra leaves the pool** (if it stays, A must be the strongest; we cannot
show Flash-Lite beats Ultra; Ultra can't be B: only 1.2x below Flash-Lite on input). Best = the tutors'
shape: Lightning default ("lower tier"), Flash-Lite when the task needs it or Lightning fails.

Gemini daily allowance resets at **11:00 EAT**. Budget for the day: A ~300 + Best ~70 (only if Best
starts on Lightning, not on Gemini) + smoke ~10 ≈ 400 of 500. Run everything Gemini after 11:00.
TPM: ~40K-token prompts → ~6 calls/min on Flash-Lite, so A runs are slower.

## Next steps (in order)

1. **Held-out B runs can start now, unchanged** (user asked; not started yet, confirm first): B is Lightning
   pinned with routing off; `router.ts` never falls back when routing is off (`if (!on …) return` in the
   call-failed path), so the policy change doesn't affect B. Their `loaded` record says policy 0.10.0:
   disclose. Command, detached:
   `cd ~/Documents/week1/harbor-jobs && setsid nohup bash -c 'cd ~/Documents/week1/Model_Router_Plugin && harness/run.sh B nesquena__hermes-webui-330_interface pyinfra-dev__pyinfra-1679_interface copier-org__copier-2646 olofk__fusesoc-776_interface sigma67__ytmusicapi-909_interface' > heldout-B.log 2>&1 < /dev/null & disown`
   (~45–60 min). Optional safety net the user hasn't decided on: A (Ultra) and Best (0.10.0) held-out runs
   in the background while coding, stopped before the new rehearsal (shares the 40 RPM).
2. **Policy 0.11.0** (~1.5 h): ladder = Flash-Lite on/off, Lightning on/off; Best starts on Lightning
   (replaces start-strong on Ultra), floors and `s3-stalled` step up to Flash-Lite; make stalling before the
   first edit count too; Gemini free tier has no caching (`cache_block_tokens`/estimator); fallback rework
   (the loader refuses a fallback model that is on the ladder): 3.1 Flash-Lite as the backup on a Gemini
   429. Prices: `plugin/prices.json` has 3.5 Flash-Lite; add 3.1 Flash-Lite with the date checked.
3. **Router** (~2 h): rate budgets per provider for ladder steps (now only NVIDIA on the ladder, Google only
   for the fallback; Gemini needs 15 RPM, 250K TPM and a daily count); switching between providers
   mid-session (Gemini thought-signature placeholder exists from ticket 09); tutors' error handling:
   429 back off then backup model, 503 retry then other provider, 413 other provider; log each switch.
4. **Tests** (~1–1.5 h): many use the Ultra id and switch costs (`plugin/test/helpers.ts` exports `ULTRA`).
5. **Harness** (~45 min): `harness/run.sh` A = Pi pinned to `google/gemini-3.5-flash-lite` (Pi's built-in
   google provider, not the Harbor custom endpoint; `router_pi_agent.py` builds models.json for NVIDIA
   only); `quota.py` counts Gemini per day; receipt's pinned-to-A estimate prices Flash-Lite.
6. After 11:00: smoke test (full first request, one tool call, usage reported: the tutors' checklist), then
   Best on anyio-1121 + a short A smoke.
7. Held-out A and Best (10 runs, ~4 h), `harness/results.py`, write-ups (README, DESIGN ≤ 2 pages with
   the tutors' requested architecture diagram, FAILURES vs PREDICTIONS, CLAIMS, KNOWN_GAPS, MEMO,
   the tutors' "Recommend your A and B" evidence). Final commit.

## State at this note

Commits since the last note: `45a918f` (collect.py scrubs model text; results.py reads `_interface` ids;
README install command `npm ci --prefix plugin && pi install ./plugin`, checked on a fresh clone),
`1bd471a` (policy 0.10.0: `scratch-files`, `s3-stalled`; Ultra budget guess 800), `46b000d`
(`HELDOUT.md`, anyio rehearsal runs). Tests: 100 plugin, 9 harness, all passing.

- Held-out (5, in `HELDOUT.md`): hermes-webui-330_interface, pyinfra-1679_interface, copier-2646,
  fusesoc-776_interface, ytmusicapi-909_interface. Reference fixes 73–127 changed lines (anyio: ~18).
  **All 5 images are pulled.**
- anyio-1121 rehearsal (policy 0.9.0): A 1.0 (61 Ultra calls, fix at call 43, $0.28), B 0.0, Best 0.0
  (stepped down after writing `test_repro.py`, 48 calls on Lightning without an edit). Best on 0.10.0
  (tagged `p0100`, in harbor-jobs only): **1.0**, 37 Ultra / 24 Lightning, $0.20; both new rules fired.
  These are Ultra-pool results: tuning evidence only, not reusable for the new pool.
- Quota ledger (our own count; NVIDIA reportedly has no credit system now, only ~40 RPM): 613/1,500
  NVIDIA, 226/800 Ultra.
- Nothing running in the background.
- Ticket 14: pool decision recorded as NVIDIA main (now superseded: update it with the decision above).

KNOWN_GAPS additions: pool changed on the last day (why, the dashboard limits); A = Flash-Lite is a weaker
baseline than Ultra; router untuned on the new pool; 0.10.0 tuned and checked on one task; B traces show
0.10.0; scratch-file patterns go by name only.
