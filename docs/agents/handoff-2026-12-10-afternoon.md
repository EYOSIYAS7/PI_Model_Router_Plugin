# Handoff: Thursday afternoon (2026-12-10)

Continues `handoff-2026-12-10-midday.md`; read that first for layout, gotchas and interpretations (all still
true). Final due **Saturday 2026-12-12, 20:00 UTC (23:00 EAT)**.
**Nothing is committed. Don't commit until the user says so.**

## Since midday

Ticket 05 (signal floors) is done offline. Policy and plugin are **0.6.0**. Tests: `node --test
plugin/test/*.test.ts` gives **56 passing**. Not yet seen in a container.

| Ticket | State |
|---|---|
| 01–03 | Done (container evidence in the midday handoff) |
| 04 path floors | Done offline; staged container demo still to do |
| 05 signal floors | Done offline (`plugin/test/signals.test.ts`) |
| 11 judge | Consulted at task start and `step_up_signal`; sub-task start (10) and receipt (07) left |
| 12 run script | First cut |
| 06–10, 13 | Not started. **Next: 06** |

### What 05 added

- `plugin/src/core/signals.ts` (no Pi imports): `parsePatch` (changed lines from a unified patch, context
  excluded), `shiftRange`, `isTestCommand`, `testResult`.
- Two rules in `policy.yaml` / `POLICY.md`: `s1-failing-tests` (`step`, `test_commands`) and `s2-same-region`
  (`step`, `edits: 3`, `clear_after_calls: 2`). The strict loader validates both.
- `router.ts`: floors map now holds `kind: "path" | "signal"`; `floor` records carry `kind`; new `floor_lifted`
  record; `signals()` reads each call's tools in order (also counts successful edits). New decision point
  `step_up_signal`. `SessionFeatures` gained `lastTestRun`, `testsPassedYet`, `signalFloors`. The rules engine
  advises Ultra·on while a signal floor is active.
- `pi-adapter.ts`: each tool outcome now carries `output` (last 4,000 chars of a bash result's text) and `patch`
  (the edit tool's `details.patch`). Checked against Pi 1.8.0's `agent-loop.js` and `edit-diff.js`.
- **Behaviour change:** a floor now binds when the step would be *at or below* it (was: strictly below). Before,
  advice already equal to the floor went through min-dwell and could be refused. The recorded rule is then the
  floor id, also where it used to say `start-strong`/`follow-advice`.

Design decisions and the open judge-after-lift question are in the "Progress (2026-12-10, afternoon)" section of
`.scratch/model-router/issues/05-signal-floors.md`.

## Next: ticket 06 (cost ceiling, latency target)

Read `.scratch/model-router/issues/06-ceilings-and-latency.md`, spec lines on ceilings/latency
(`.scratch/model-router/spec.md`), and the glossary entries **Soft ceiling**, **Hard ceiling**, **Latency
target**. Points to carry in:

- Floors win over ceilings (one test in 06 says so). The floor-binding change above is where ceilings slot in:
  narrow the band in `decide()` after `settle()`, before the floor clamp.
- The latency rule blocks effort step-ups only, never a signal-floor model step-up.
- Cost per task already exists as list-price estimates (`estimator.ts`, `prices.json`); the soft-ceiling dollar
  value is still to be fixed from the tuning numbers (`docs/observations/2026-12-10-first-swe-rebench-tuning-runs.md`).
- New rules must go in `RULE_KEYS` (`policy.ts`), `policy.yaml` with comments, and `POLICY.md`'s rule index
  (`policy-doc.test.ts` enforces it). Bump the version to 0.7.0 and the version strings in
  `router.test.ts`/`floors.test.ts`.

## After 06

07 (`/route`, receipt, off switch), 08 (shared rate budget), 09 (Gemini fallback), 10 (sub-tasks), 13 (results
generator), then the write-ups. Before Friday's held-out runs: a container run on 0.6.0 to see S1/S2 fire for
real, the staged path-floor demo (04), A and B runs on a tuning task. Still open for the user: quota budgets /
`ULTRA_RESERVE`, and the commit plan (screenshots and the sealed folder stay out; gitignore `plugin/node_modules/`).
