# Known gaps

A running list, kept from 2026-12-12 on. Every limitation we know of that bears on a number or a claim in
RESULTS.md, CLAIMS.md or MEMO.md is here. 

## The pool and the baselines

- **The pool changed on the last day.** Until policy 0.10.0 the router chose between Nemotron 3 Ultra and
  Nemotron 3.5 Lightning, both on NVIDIA. On 2026-12-12 the pool became two providers (the tutors' rule): Lightning
  (NVIDIA) and Gemini 3.5 Flash-Lite (Google), with Gemini 3.1 Flash-Lite as the fallback. Ultra is out.
- **A is Flash-Lite, not Ultra.** Configuration A (the stronger model alone) is now Gemini 3.5 Flash-Lite. We
  never ran Ultra and Flash-Lite on the same tasks, so we don't know which is stronger on SWE work; "Best vs A" is
  not the comparison PREDICTIONS.md was written against.
- **Flash-Lite's cache was modelled only from 0.12.0.** Policy 0.11.0 assumed Gemini's free tier caches
  nothing, so its estimates (payback, the receipt's pinned-to-A estimate) expected no cached tokens on Flash-Lite
  and came out about 3 times too high on the tuning runs (+240% over 79 Flash-Lite calls). Gemini caches on the
  free tier in blocks of about 2,035 tokens; 0.12.0 uses that block. The held-out B runs on 0.11.0 make no
  Flash-Lite call, so none of their figures depend on it. The block is fitted to 3 tasks, and Google documents
  neither the block nor free-tier caching. On the held-out Best runs (0.12.0) the Flash-Lite estimates are 4% low
  over 126 calls ($0.536 estimated vs $0.556 reported; all calls: 2% low, `RESULTS.md`, Switch economics).
- **Switch estimates assume the new model starts cold, but a model the session used before may still be warm.**
  On the held-out Best runs the 21 switch estimates are 133% high ($0.178 vs $0.076): they expect 0 cached tokens,
  and the providers reported 537,758 cached, because a switch back to a model within minutes found its earlier
  prefix still cached (Gemini kept it across the switch; the cache lifetime is provisional at 5 minutes). The
  payback rule therefore overprices switches back, and refuses some that would have paid.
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
- **Three of A's five runs were cut short by Gemini's free tier, not by the model.** copier-2646: 46 of 75 attempts
  failed (45 HTTP 503 "high demand", 1 DNS failure); Pi gave up after 29 answered calls. fusesoc-776: 23 of 32
  attempts were 503s; 9 answered calls. ytmusicapi-909: Harbor's 50-minute agent timeout after 59 answered calls,
  about 40 minutes of it (2,412 s) spent waiting for Flash-Lite's token budget: its prompts reached 112K tokens and
  the plugin holds Flash-Lite to 200,000 tokens a minute (Google's limit is 250,000), so one call a minute; 17 more
  attempts were 503s. Only hermes-webui-330 (call cap) and pyinfra-1679 (passed) are clean model results. A has no
  fallback (routing off), so a 503 streak ends its run; Best's fallback and its Lightning calls make it less
  exposed. Best's two passes (copier-2646, fusesoc-776) are exactly the two tasks A lost to 503s: they do not show
  that routing beats Flash-Lite alone. Source: `traces/<id>/A.jsonl` (`call_failed`, `provider_error`,
  `rate_wait`), `runs/<id>/A.json`.
- **Best ran about 1.5 hours after A, once the 503s had cleared.** A ran 11:42-13:46 EAT; the queued Best run was
  cancelled while A's fifth task ran, Gemini was probed (12 of 12 requests of 70K tokens answered at 14:06 and 14:12),
  and Best ran 14:14-15:24. Best saw 7 failed calls in all (3, 0, 3, 0, 1 by task). The configurations therefore
  did not meet the same provider conditions; we chose a fairer Best run over keeping the schedule.
- **The free-tier token limit caps A's speed on long tasks.** With prompts above 100K tokens Flash-Lite gets about
  one call a minute; Lightning (NVIDIA) has no token limit. Wall-clock and latency figures for A reflect the free
  tier as much as the model.
- **n = 5.** Five held-out tasks, one run each per configuration. No figure here carries a confidence interval
  worth the name.

## Predictions and costs

- **PREDICTIONS.md was first committed on 2026-12-10, 07:43 UTC** (`9a8716c`), not at the interim deadline it
  names (2026-12-09 20:00 UTC). It was committed before any held-out run (the first, held-out B, on 2026-12-12)
  and has not been edited since; the git history can't show the earlier freeze its text states.
- **Costs are list prices, not prices paid.** Every run cost $0 (NVIDIA's trial, Gemini's free tier). All costs
  in RESULTS.md, receipts and estimates are the models' published list prices (`plugin/prices.json`, sources and
  dates per model); Lightning's from OpenRouter, since NVIDIA publishes none.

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
- **The receipt's wording about the pinned-to-A cache is stale.** Its method note says cached tokens come from
  the pinned model's cache blocks "(none on Gemini's free tier)". Since 0.12.0 the figure uses Flash-Lite's 2,035
  block, so the parenthesis is wrong; the number is right. Not fixed: the text is in `plugin/`, which was not
  changed during or after the held-out runs.
- **Thinking-off is rare in Best.** On the held-out runs 29 of 266 answered calls (11%) ran with thinking off
  (Lightning·off): the rules engine advises it only while edits succeed, and s1/s3 kept raising floors.
- **The thought-signature placeholder is undocumented.** Gemini accepted it on 2026-12-08 (finding 7); Google
  does not document it.

## Harness and quotas

- **A same-platform pool would have avoided most of A's problems.** On the last day the course team clarified that
  "provider" means the company behind the model, not the API service. A pool of two companies' models served
  through one platform (for example NVIDIA's API, which hosts other companies' models) would have met the rule
  without Gemini's daily cap, 503s and token limit. We learned this after the held-out runs had started and kept
  the pool.
- **The Gemini daily guard (`harness/quota.py`) counts finished tasks only** (the ledger is written at task end)
  and can't see failed attempts that Google still counts; we keep a margin (`GEMINI_RESERVE`).
- **Trial containers have a slow link:** package installs inside a trial can look hung.
