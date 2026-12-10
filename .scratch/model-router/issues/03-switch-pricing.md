# 03: Switch pricing and no-switch rules

**What to build:** Every model switch is priced before it happens and refused when it does not pay. A price table built from the committed pricing snapshots (input, output, cache read, write premium 1.0, source and date per model) replaces Pi's catalog, which lists the Nemotrons at $0. The estimator prices staying (expected cached tokens × cache-read price + the rest of the prefix × input price + expected output) and switching (whole prefix × the new model's input price × write premium + expected output). Expected cached tokens follow the observed block sizes: ⌊previous prompt tokens on this model ÷ B⌋ × B, B = 2,112 for Lightning and 2,192 for Ultra; 0 when cold (no earlier call on that model this session, a compaction since, or idle past the cache lifetime, provisionally 5 minutes). The no-switch rules apply: minimum dwell 3 calls, at most 4 switches per task, payback within 5 calls unless at a cold moment, never while a floor pins the model. Each compaction writes a compaction record and makes the next decision a cold moment; the plugin never triggers compaction itself.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Every decision record holds the stay and switch estimates next to the reported cached and uncached tokens
- [ ] Core test with the experiment's numbers: a warm Lightning prefix gives the block-quantised cached estimate; the first call on a new model and the first call after compaction estimate 0 cached
- [ ] Core test: a switch on a warm prefix whose extra cost is not repaid within 5 calls is refused (rule id recorded); the same switch at a cold moment is allowed
- [ ] Core test: dwell and switch cap hold
- [ ] All costs are labelled as list-price estimates
- [ ] The plugin contains no call that triggers compaction

## Progress (2026-12-10)

Built in policy 0.4.0: `plugin/prices.json` (from `pricing/openrouter-2026-12-08.json`, source and date per
model), `plugin/src/core/estimator.ts`, rules `min-dwell` (3), `switch-cap` (4), `payback` (5 calls),
`cache_lifetime_minutes: 5`, `cache_block_tokens` per model. A refused model change keeps the current model on
its step nearest the advice. Tests in `plugin/test/pricing.test.ts`.

Two design points found while testing:
- Pi compacts between turns, after the next call was decided. On `session_compact` the core re-decides the pending
  call at a cold moment (point `after_compaction`), and commands only what differs from the replaced decision.
- The cache clock starts when the response ended (`message_end`), not at `turn_end` after the tools, so slow
  tools can make an idle cold moment.

Payback applies to every model change, step-ups too: a non-floor step-up to Ultra on a warm Lightning prefix is
refused unless cold. Step-ups for quality come from floors (04, 05), which will bypass it ("never switch while a
floor pins" is part of 04).

- [x] Every decision record holds stay and switch estimates (`estimates`), with `refused` when a rule blocked
- [x] Block-quantised cached estimate; first call on a new model and after compaction estimate 0 cached
- [x] Payback refusal on a warm prefix, allowed at a cold moment (compaction and idle)
- [x] Dwell and switch cap
- [x] Labelled `basis: "list-price estimate, USD"`
- [x] No call that triggers compaction (test greps the source)
- [ ] Floors pin → no switch: with ticket 04
