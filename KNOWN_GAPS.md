# Known gaps

A running list, kept from 2026-12-12 on. Every limitation we know of that bears on a number or a claim in
RESULTS.md, CLAIMS.md or MEMO.md is here. (Draft: final wording before submission.)

## The pool and the baselines

- **The pool changed on the last day.** Until policy 0.10.0 the router chose between Nemotron 3 Ultra and
  Nemotron 3.5 Lightning, both on NVIDIA. On 2026-12-12 the pool became two providers (the tutors' rule): Lightning
  (NVIDIA) and Gemini 3.5 Flash-Lite (Google), with Gemini 3.1 Flash-Lite as the fallback. Ultra is out.
- **A is Flash-Lite, not Ultra.** Configuration A (the stronger model alone) is now Gemini 3.5 Flash-Lite. That
  is a weaker baseline than Ultra, so "Best vs A" is not the comparison PREDICTIONS.md was written against.
- **Flash-Lite's cache is not modelled yet.** Policy 0.11.0 assumed Gemini's free tier caches nothing, so the
  router's estimates (payback, the receipt's pinned-to-A estimate) expected no cached tokens on Flash-Lite. The
  0.11.0 smoke run (2026-12-12, anyio-1121, tag smoke0110) showed implicit cache hits on the free tier (4,053 and
  6,116 cached tokens on two calls). Until the policy models it, those estimates overprice Flash-Lite calls,
  which flatters the router's estimated savings. To be set from the tuning runs.
- **Flash-Lite "thinking off" may be the lowest thinking level, not none.** Pi sends Gemini 3 models with
  thinking off either a zero thinking budget or the lowest thinking level the model allows.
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
