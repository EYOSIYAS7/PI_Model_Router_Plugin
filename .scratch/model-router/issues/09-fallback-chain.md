# 09: Fallback chain

**What to build:** A provider refusal never drops work below its floor. On an NVIDIA refusal the plugin backs off and retries NVIDIA for up to two minutes, then falls back to Gemini 3.5 Flash-Lite (the fallback model, ADR 0001), which counts as meeting an Ultra floor. Because Pi strips other models' thought signatures and Gemini then rejects the history with HTTP 400, the fallback adds the placeholder thought signature to unsigned tool calls; this and sub-task specs are the only places the plugin rewrites a request. A Lightning refusal falls back to Ultra if the band allows, otherwise waits. Never Lightning while any floor is Ultra. Gemini's thinking level is never changed. Each fallback writes a fallback record.

**Blocked by:** 04, 08

**Status:** done

- [x] Core test: Ultra refused under an Ultra floor → retries, then Gemini; never Lightning
- [x] Core test: Lightning refused with no floor → Ultra; with a band that excludes Ultra → wait
- [x] Each fallback writes a fallback record with the reason and the model chosen
- [x] Container check: a forced fallback from an NVIDIA history to Gemini is accepted (no HTTP 400) and the task continues
- [x] The request rewrite happens only when the core issues a Gemini fallback

## Progress (2026-12-10, night)

Done offline: `plugin/test/fallback.test.ts` (7 tests; 83 passing in all). Policy and plugin **0.8.0** (new
rule `fallback` in `policy.yaml`, row in `POLICY.md`; Gemini's list price in `prices.json`).

- Policy: rule `fallback` with `provider: google`, `model: gemini-3.5-flash-lite`, `retry_minutes: 2`,
  `requests_per_minute: 12` (free tier allows 15), `counts_as: ultra-on`. The loader refuses a fallback model
  that is on the ladder.
- Core: a refusal is a 429 or a 5xx from `provider_response`, or a failed `turn_end` (a dropped stream). The
  clock runs from the first refusal since the last answered call. At each failed `turn_end`:
  - on Lightning: go to Ultra with the same thinking at once (record `fallback`, `action: switch`), unless a
    ceiling is in force; then wait for Lightning (`action: wait`, written once per run of refusals);
  - on Ultra: no command until the refusals have lasted `retry_minutes`; then `set_model` Gemini, no
    `set_thinking` (`action: fallback`).
  The pending decision is retargeted, so its record shows `rule: fallback` and a `fallback` field with the
  step and rule it replaced.
- On Gemini, for the rest of the task: every decision is `rule: fallback`, no engine call, no command, no
  estimates. A new task (`task_start`) tries NVIDIA again; `/route off` also leaves the fallback.
- `before_request` to Gemini (payload model is the fallback id) draws from the fallback budget and returns
  the `sign_tool_calls` command; the adapter adds the placeholder to unsigned `functionCall` parts and writes
  a `signature_placeholder` record. No other request is ever rewritten.
- 429s are counted and backed off per provider; a Gemini 429 blocks only the Gemini budget
  (`rate-budget-google.json`, `ROUTER_FALLBACK_RATE_FILE`).
- Container check switch: `ROUTER_FORCE_FALLBACK_AFTER=<n>` (`FORCE_FALLBACK_AFTER=<n> harness/run.sh ...`)
  falls back after call n as if NVIDIA had refused for two minutes.
- Harness: every configuration gets a Pi `settings.json` with `retry.maxRetries: 8` (Pi's default 3 gives up
  after about a minute, before the two-minute window ends). `GEMINI_API_KEY` goes in with
  `--ae 'GEMINI_API_KEY=${GEMINI_API_KEY}'` (Harbor resolves the template; the key is not written to job files).
- Answers 08's open question: Pi calls the provider SDKs with `maxRetries: 0` and does its own provider
  retries (`retry.provider.maxRetries`, unset = 0), reporting each error reply to `after_provider_response`,
  so the plugin sees every 429.

Design decisions (say so if you disagree):

- **Lightning → Ultra is immediate**, not after two minutes: the spec gives the two-minute window only for
  NVIDIA → Gemini. On NVIDIA a 429 is per key, so Ultra may well be refused too; the back-off still holds the
  retry, and the clock keeps running from the first Lightning refusal.
- **"Band allows Ultra"** = no ceiling in force (soft: no step up; hard: cheapest step). Under a ceiling a
  Lightning refusal waits, even past two minutes: Gemini costs more than Ultra, so it is outside the band too.
  If Pi's retries run out, the run ends with Pi's error.
- **Ultra → Gemini regardless of ceilings**: Ultra is only in use under no ceiling or because a floor needs
  it, and there is nothing to wait for below a floor.
- **Gemini for the rest of the task**, no return to NVIDIA mid-task: a return would cost a cold cache and
  risk another two-minute wait.
- The Lightning → Ultra move does not count against `switch-cap` and resets dwell (like `/route off`).
- Not covered by a container test: a real refusal (only the forced switch is checked), and whether Pi's
  retry after `setModel` at a failed `turn_end` goes to the new model. By the code it should: `setModel`
  sets `agent.state.model` (`agent-session.js`), and the retry continues the same agent from
  `_handlePostAgentRun`, so its next request is built for that model, as every turn_end switch is.

Container check (2026-12-10): `Best-Aunsiels__pyformlang-35-p080-fb` (`FORCE_FALLBACK_AFTER=4`, plugin and
policy 0.8.0, rules engine): **reward 1.0** (47 tests pass). Calls 1-4 on Ultra·on, the forced fallback after
call 4, then 42 calls on Gemini. Every Gemini request carried the placeholder on 4 unsigned function calls
(`signature_placeholder` records); **no HTTP 400**. Every decision `applied: true`. Receipt: $0.0844
estimated, cache hit rate 84% (Gemini's implicit cache did hit: ~37K cached of ~41K prompt tokens late in
the run), pinned-to-A estimate $0.1202. Quota ledger: 4 Ultra, 52 Gemini (46 answered + 6 failed attempts).

What the run showed about Gemini's free tier:

- **9 HTTP 503s** ("model is experiencing high demand"): `provider_error` records; Pi retried each one and
  the run went on.
- **The run ended on a Gemini 429 that Pi does not retry**: the free tier's **250,000 input tokens per
  minute** (`generate_content_free_tier_input_token_count`; cached tokens count). With ~40K-token prompts,
  six calls a minute exceed it, well under the 12 rpm budget. The error text says "exceeded your current
  quota", which Pi classes as non-retryable (`NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN` in pi-ai
  `utils/retry.js`), so Pi stopped there. The fix was already in, so the reward was 1.0, but a longer task
  would lose its work. **Follow-up:** a tokens-per-minute budget for the fallback (e.g. `tokens_per_minute:
  200000` in the `fallback` rule; before a Gemini request, wait until the last minute's prompt tokens plus
  this request's estimated prompt fit). Not done yet.
- The latency target fired twice on Gemini (median 24 s and 61 s, the 503 retries included); harmless, as
  latency only blocks thinking step-ups and nothing is decided on Gemini.

## Follow-up: Gemini token budget (2026-12-11)

Policy and plugin **0.8.1**: the `fallback` rule has `tokens_per_minute: 200000` (free tier 250,000).

- `src/core/rate-budget.ts`: a reservation may carry a token limit (`reserve(now, rpm, { tokens,
  perMinute })`). The budget keeps each send time's tokens (`tokens` next to `times` in the state and the
  file; a file without them still loads, as 0 tokens). A request goes when the minute before it holds fewer
  than rpm requests and its tokens fit; otherwise it waits until enough of the oldest reservations leave the
  window. A request larger than the whole limit goes alone once the window is empty.
- Estimate of a Gemini request's prompt tokens: the larger of the last call's prompt + answer (both are now in
  the history) and the payload's JSON characters ÷ 4 (`promptChars` on `before_request`, from the adapter).
  The reservation is not corrected afterwards; the 50,000-token margin covers estimates that run low.
- `rate_wait` records for Gemini add `tokens`, `tpm` and `tokensInLastMinute`. NVIDIA requests have no
  token limit.
- Tests: 3 more in `fallback.test.ts` (86 passing): the window arithmetic, the file shared by two processes
  (plus a file in the old format), and a replay shaped like the p080-fb run (~41K-token prompts).

Container check (2026-12-11): `Best-Aunsiels__pyformlang-35-p081-fb` (0.8.1, `FORCE_FALLBACK_AFTER=4`):
**reward 1.0**, no 429. 4 Ultra calls, then 48 answered Gemini calls; 9 Gemini 503s, all retried. The budget
held 9 Gemini requests (1-44 s); from about call 30 (prompts 30-41K tokens) the token limit was the binding
one, with 135-167K tokens in the minute before each held request. Estimated $0.087.

New finding: the run ended at Harbor's `max_turns` (60): Harbor's max-turns extension counts every
`turn_end`, failed attempts included, and 52 calls + 9 failed attempts reached 60, so Pi was aborted (the fix
was already in, so the reward stands). Retries on refusals therefore used up the turn budget, for A and B as
well as Best. **Fixed (user's choice, 2026-12-11):** `PinnedPi._build_max_turns_extension` in
`harness/router_pi_agent.py` replaces Harbor's for every configuration. It is Harbor's text, the same prompt
line and abort, except that a `turn_end` with stopReason `error` or `aborted` is not counted. Checked by
generating the file and driving it with a fake Pi (2 answered + 3 failed: no abort; 3rd answered: abort). Not
yet seen in a container. Runs before this change (all of 2026-12-10's) counted failed attempts; only p081-fb
reached the limit because of them.
