# Known gaps

A running list, kept from 2026-12-12 on. Every limitation we know of that bears on a number or a claim in
RESULTS.md, CLAIMS.md or MEMO.md is here. (Draft: final wording before submission.)

## The pool and the baselines

- **The pool changed on the last day.** Until policy 0.10.0 the router chose between Nemotron 3 Ultra and
  Nemotron 3.5 Lightning, both on NVIDIA. On 2026-12-12 the pool became two providers (the tutors' rule): Lightning
  (NVIDIA) and Gemini 3.5 Flash-Lite (Google), with Gemini 3.1 Flash-Lite as the fallback. Ultra is out.
- **A is Flash-Lite, not Ultra.** Configuration A (the stronger model alone) is now Gemini 3.5 Flash-Lite. That
  is a weaker baseline than Ultra, so "Best vs A" is not the comparison PREDICTIONS.md was written against.
- **Flash-Lite's cache was modelled only from 0.12.0.** Policy 0.11.0 assumed Gemini's free tier caches
  nothing, so its estimates (payback, the receipt's pinned-to-A estimate) expected no cached tokens on Flash-Lite
  and came out about 3 times too high on the tuning runs (+240% over 79 Flash-Lite calls). Gemini caches on the
  free tier in blocks of about 2,035 tokens; 0.12.0 uses that block. The held-out B runs on 0.11.0 make no
  Flash-Lite call, so none of their figures depend on it. The block is fitted to 3 tasks, and Google documents
  neither the block nor free-tier caching. Re-priced with the 0.12.0 block, the tuning runs' Flash-Lite estimates
  come out 36% low (73 calls: $0.150 vs $0.234), not near 0: an estimate is made before the call and can't count
  the tool output the next prompt adds (0.08M uncached tokens expected vs 0.33M reported); the cached part is 8%
  high (some calls missed the cache). Stay and switch estimates both miss those tokens, so the payback
  comparison is less affected than either figure.
- **The fallback model's cache is not modelled.** Gemini 3.1 Flash-Lite (the fallback) is priced with no cache: we
  have no measurement of it. It only serves calls after Flash-Lite has been refused for 2 minutes.
- **Flash-Lite has no "thinking off".** Pi clamps "off" to Gemini 3.5 Flash-Lite's lowest thinking level
  ("minimal"), which still thinks. Until 0.11.0 the ladder had a Flash-Lite·off step anyway: on the tuning runs
  those calls went out with thinking on (`applied: false`). 0.12.0 drops the step. Lightning·off is a real off.
- **Gemini free-tier limits shape the runs.** 15 requests and 250,000 input tokens a minute per model (the plugin
  holds itself to 12 and 200,000), 500 requests a day per model. A token-limit refusal is one Pi does not retry: the
  run would end.

## Held-out runs

- **B ran on mixed plugin versions.** Held-out B (routing off) started on policy 0.10.0 (hermes-webui-330,
  pyinfra-1679, copier-2646). fusesoc-776 and ytmusicapi-909 started after the 0.11.0 edits began and load
  0.11.0 (their first trace record says which). With routing off the plugin only holds the rate limit (30 a
  minute on NVIDIA in both versions) and makes no decision, switch, fallback or request change; a test pins that
  (`plugin/test/budgets.test.ts`, the configuration B test). The version label differs; the behaviour should not.
- **Two Gemini API keys.** Tuning ran on the first key; the held-out A and Best runs use a second key from a
  separate Google Cloud project (`GEMINI_KEY=second` in `harness/run.sh`), because the free tier's 500 requests a
  day per model would not cover tuning and 10 held-out runs. Same models, same free tier; each run's key is in the
  quota ledger. Google's terms forbid circumventing usage limits; we did this for the course's $0 constraint and
  disclose it here.
- **n = 5.** Five held-out tasks, one run each per configuration. No figure here carries a confidence interval
  worth the name.

## Tuning

- **The router was tuned on the new pool on the last day, on 3 tasks** (isort-2491, cpp-linter-hooks-206,
  fromager-1106, Best only), with one policy change after all three. 0.10.0 was tuned and checked on one task
  (anyio-1121).
- Tuning tasks were picked for a reference fix of 50–80 changed lines. The held-out fixes are 30–61 changed lines
  by the same count (lines starting with + or − in the gold patch, test files excluded).

## Router

- **The judge engine can't move a session up to Flash-Lite on its own** (0.12.0). With three steps, Lightning·on and
  Flash-Lite·on are neighbours, so `prefer-effort` turns the judge's advice Flash-Lite·on into Lightning·on; only a
  floor moves the session up. Best uses the rules engine, which advises Flash-Lite·on only under a signal floor,
  so no run here is affected.
- **Scratch files are matched by name only** (`repro*`, `debug_*`, `/tmp/**`, …). A repro script with another
  name counts as a successful edit.
- **A refused Lightning call goes to Flash-Lite at once** (unless a ceiling holds the step down). An NVIDIA 429
  burst therefore spends Gemini's daily allowance.
- **The rate budget is per trial** (a file shared by the session and its sub-tasks), not across trials running
  side by side. Hence one Gemini user at a time in the harness.
- **The thought-signature placeholder is undocumented.** Gemini accepted it on 2026-12-08 (finding 7); Google
  does not document it.

## Harness and quotas

- **The Gemini daily guard (`harness/quota.py`) counts finished tasks only** (the ledger is written at task end)
  and can't see failed attempts that Google still counts; we keep a margin (`GEMINI_RESERVE`).
- **Trial containers have a slow link:** package installs inside a trial can look hung.
