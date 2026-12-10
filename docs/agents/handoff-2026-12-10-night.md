# Handoff: Thursday night (2026-12-10)

Continues `handoff-2026-12-10-evening.md` (which continues the afternoon and midday notes). Read the midday
note for layout, gotchas and interpretations (all still true). Final due **Saturday 2026-12-12, 20:00 UTC
(23:00 EAT)**.

## Commits since the evening note

- `4541d98` Ticket 07: `/route`, receipt, off switch
- `7b3f972` Ticket 07: container check (pyformlang, reward 1.0)
- `66794e7` Ticket 08: shared rate budget, 429 back-off
- This note is committed in the commit after `66794e7`. Ask the user before any later commit.

## Where things stand

Policy and plugin are still **0.7.0**: `policy.yaml` did not change, so no version bump (the rule from the
evening note). Tests: `node --test plugin/test/*.test.ts` gives **76 passing**.

| Ticket | State |
|---|---|
| 01–03 | Done |
| 04 path floors | Done offline; staged container demo still to do |
| 05 signal floors, 06 ceilings and latency | Done offline; first seen in a container (p070), nothing fired, as expected |
| 07 `/route`, receipt, off switch | **Done**, container check passed |
| 08 shared rate budget | **Done offline**; no real 429 seen yet |
| 11 judge | Sub-task start (10) left |
| 12 run script | First cut |
| 09, 10, 13, 14 | Not started. **Next: 09** |

The design decisions for 07 and 08 are in the "Progress" sections of their ticket files.

### Last container run

`Best-Aunsiels__pyformlang-35-p070` (0.7.0, rules engine): **reward 1.0**, 27 calls (10 Ultra, 17 Lightning).
`agent/router/receipt.json` and `receipt.txt` were written; the receipt text is also in `agent/pi.txt` under
`[router]`. Estimated $0.0150, cache hit rate 68%, pinned-to-A estimate $0.0309, no breaches. Quota ledger now
**199/1,500 NVIDIA calls, 66/600 Ultra**. That run predates 08: it is the run that showed the rules engine
taking rate slots (5 rate waits), now fixed.

Tuning note for 14: after its one edit (call 10) the run went 17 calls without another, so the rules engine
advised Lightning·on ("N calls without a successful edit") from call 14 to the end. Possibly too blunt.

## What 07 and 08 added (for the next tickets)

- Core events: `route` (`/route`, `off`, `on`), `provider_response` (status, Retry-After). `turn_end` takes
  `errorMessage`; a `turn_end` with stopReason `error` is a failed attempt (`call_failed` record), not a call.
- `StepResult.text`: the `/route` answer, or the receipt text at `agent_end`. The receipt is a `receipt` record
  after `session_end`; builder in `src/core/receipt.ts`.
- `RouterOptions.budget` (`src/core/rate-budget.ts`); the adapter passes the file budget (`src/rate-file.ts`),
  `ROUTER_RATE_FILE`, default `rate-budget-nvidia.json` next to the trace. Engines have `callsLLM`: only those
  take a rate slot.
- Adapter: `/route` command; text goes to `ctx.ui.notify` with a UI, else stderr with `[router]`. Receipt to
  `receipt.json`/`.txt` next to the trace (or `ROUTER_RECEIPT_FILE`). The receipt is written at `agent_end`
  unless the run ended on an error Pi may retry; then at `agent_settled`.
- `ROUTER_ROUTING=off` still means "no routing, stay on the model Pi started with" (A and B need that). A and
  B runs now write receipts too (for ticket 13).

## Pi facts learned tonight (1.8.0)

- Pi retries a retryable error itself: `settings.retry` defaults to enabled, 3 tries, 2/4/8 s. A failed
  attempt ends the run: `turn_end` (stopReason `error`), then `agent_end`, then Pi retries with a new request.
  Extensions are not told `willRetry` on `agent_end`; `agent_settled` fires once nothing is left.
- `after_provider_response` gives `status` and `headers`. Unknown: whether retries inside the provider SDK
  (below Pi's hooks) show there.
- `pi.registerCommand(name, { description, getArgumentCompletions, handler(args, ctx) })`;
  `ctx.hasUI`, `ctx.ui.notify(text, "info")`.

## Next: ticket 09 (fallback chain)

Read `.scratch/model-router/issues/09-fallback-chain.md`, ADR 0001 (Gemini is fallback only) and the spec's
lines on refusal and the Gemini signature placeholder. Things to carry in:

- A "refusal" in Pi terms is the failed attempt 08 now sees: `provider_response` with a 429 (or 5xx), then
  `turn_end` with stopReason `error`, then Pi's retry. 09 needs a time-based rule on top: after two minutes of
  NVIDIA refusals, the core commands a Gemini fallback (`set_model` to Gemini) at the failed `turn_end`, so Pi's
  retry goes to Gemini. Pi's own retry count (3) may run out before two minutes; check whether to raise
  `retry.maxRetries` in the harness's Pi settings, or have the plugin keep the run going.
- Gemini needs its own rate budget file and limit (08 is one budget per provider). The Gemini key, model id
  and smoke runs: see `smoke-gemini*` in `harbor-jobs` and the 2026-12-08 observations.
- The thought-signature placeholder goes in `before_provider_request`, only when the core has issued a Gemini
  fallback (the hook may return a changed payload).
- The container check needs a forced fallback (e.g. an env switch that makes the core treat NVIDIA as refused).

## After 09

10 (sub-tasks, with the judge at sub-task start), 13 (results generator; A/B/Best receipts are now there to
read), 14 (measure the ceiling and latency values), then the write-ups (`README`, `DESIGN.md`, …). Before
Friday's held-out runs:

1. The staged path-floor demo (ticket 04).
2. A and B runs on a tuning task (`harness/run.sh A`, `run.sh B`).
3. One Best run on the 08 code, to see the rate waits drop.
4. Still open for the user: quota budgets (1,500 / 600 are guesses) and `ULTRA_RESERVE`.
