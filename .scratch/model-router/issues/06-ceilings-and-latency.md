# 06: Cost ceilings and latency target

**What to build:** A task cannot run away with the budget, and slow calls stop effort from climbing. At the soft cost ceiling per task, step-ups not required by a floor are blocked; at the hard ceiling (1.5× soft) the session is held at the cheapest step the floor allows. Floors always win over ceilings, the task is never aborted, and any breach is flagged for the receipt. The latency target is the median seconds per call over the last five calls; a breach blocks effort step-ups (never a model step-up a floor requires) and is flagged; latency never causes a switch on its own. The ceiling's dollar value stays a provisional policy value until ticket 14 measures it.

**Blocked by:** 02, 03

**Status:** ready-for-agent

- [x] Core test: past the soft ceiling, an engine step-up is blocked (rule id recorded); a floor step-up still happens
- [x] Core test: past the hard ceiling, the decision is the cheapest step the floor allows
- [x] Core test: no ceiling path ends or aborts the task
- [x] Core test: a latency breach blocks an effort step-up but not a signal-floor model step-up
- [x] Breaches appear as flags available to the receipt

## Progress (2026-12-10, evening)

Built in policy 0.7.0 (plugin 0.7.0): three new rules in `policy.yaml`, `POLICY.md` and the strict loader:
`soft-ceiling` (`usd: 0.40`), `hard-ceiling` (`times_soft: 1.5`), `latency-target` (`seconds_per_call: 15`,
`window_calls: 5`). Tests: `plugin/test/ceilings.test.ts` (8 tests); `node --test plugin/test/*.test.ts` gives
64 passing. Not yet seen in a container.

What the router now keeps (`router.ts`):
- **Cost so far** (`costUsd`): every served call's usage at list price (`prices.json`: uncached input, cache read,
  cache write × write premium, output), plus the engine's own calls (the judge). A model with no price counts $0
  and is listed in `session_end.unpricedModels`.
- **Seconds per call**: from the call's first `before_request` (after any rate-limit wait) to `respondedAt`.
  Retries inside a call count; tool time and the judge's call don't.
- Both are engine inputs (`SessionFeatures.costUsd`, `latencyMedianS`), so the judge sees them.
- Records: `breach` (rule, afterCall, value, limit) the first time each ceiling is passed and each time the
  latency median goes over; `breach_cleared` when the latency median comes back under. Decision records gain
  `blocked: [{rule, step}]` (what a ceiling or the latency target held back). `session_end` gains `costUsd`,
  `unpricedModels` and `flags` (every breach, latency with `clearedAfterCall`): this is what the receipt (07)
  reads.

Design decisions (say so if the user disagrees):
- **Order in `decide()`:** engine advice → `settle()` (start-strong / follow-advice / prefer-effort) → ceilings
  → latency → floor clamp → no-switch rules. So prefer-effort maps the advice before a ceiling sees it, and a
  floor always has the last word over a ceiling.
- **Soft ceiling:** a step-up is any step of higher rank than the current one; it is held at the current step.
  Step-downs and staying go through.
- **Hard ceiling:** the step becomes the ladder's first (Lightning·off), lifted to the top floor's step if a
  floor is active. Its move down **bypasses min-dwell, switch-cap and payback**: it only ever moves to the cheapest
  step and holds there, so it can't flip-flop.
- **Latency:** only blocks turning thinking **on** (current step has thinking off, decided step has it on); the
  decided step keeps its model with thinking off. A model change the engine asked for still goes through (the
  spec says latency blocks effort step-ups, never a switch). Needs a full window (5 calls) before it can fire.
- A no-switch refusal's fallback step never undoes what a ceiling or latency held back.
- The ceilings are checked before the first edit too: past the hard ceiling, start-strong's Ultra·on gives way
  to Lightning·off.
- **Values are provisional.** $0.40 is the spec's placeholder; the tuning tasks so far cost $0.005–0.025 routed,
  so it will almost never bind on them. 15 s: tuning calls took ~4 s median (max 22 s), measured as the gap
  between decision records. Ticket 14 fixes both.
