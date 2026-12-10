# Handoff: Thursday evening (2026-12-10)

Continues `handoff-2026-12-10-afternoon.md`, which continues `handoff-2026-12-10-midday.md`. Read the midday note
for layout, gotchas and interpretations (all still true). Final due **Saturday 2026-12-12, 20:00 UTC (23:00 EAT)**.

## Commits

- `9a8716c` committed everything up to ticket 05 (the user asked for it). `.gitignore` now keeps out
  `node_modules/`, `__pycache__/`, the two screenshots (`image.png`, `image (1).png`) and
  `interim/scenarios/sealed/`.
- Ticket 06 and this note are committed in the commit after `9a8716c`. Ask the user before any later commit.

## Where things stand

Policy and plugin are **0.7.0**. Tests: `node --test plugin/test/*.test.ts` gives **64 passing**. No type-checker
is installed (Node strips the types), so type errors only show up at run time.

| Ticket | State |
|---|---|
| 01–03 | Done (container evidence in the midday handoff) |
| 04 path floors | Done offline; staged container demo still to do |
| 05 signal floors | Done offline |
| 06 ceilings, latency | Done offline (`plugin/test/ceilings.test.ts`) |
| 11 judge | Consulted at task start and `step_up_signal`; sub-task start (10) and receipt (07) left |
| 12 run script | First cut |
| 07–10, 13, 14 | Not started. **Next: 07** |

**Neither 0.6.0 nor 0.7.0 has run in a container yet.** The last container run was on 0.4.0.

### What 06 added

- Three rules: `soft-ceiling` (`usd: 0.40`), `hard-ceiling` (`times_soft: 1.5`, so $0.60), `latency-target`
  (`seconds_per_call: 15`, `window_calls: 5`). They are in `policy.yaml`, `POLICY.md`'s rule index and the
  strict loader.
- `router.ts` keeps the task's cost at list prices (served calls plus the judge's calls) and seconds per call
  (first request, after any rate-limit wait, to the end of the response). Both are engine inputs
  (`costUsd`, `latencyMedianS`).
- Order in `decide()`: advice → `settle()` → ceilings → latency → floor clamp → no-switch rules. Floors win.
  The hard ceiling's move down skips the no-switch rules.
- New records: `breach`, `breach_cleared`. Decision records gain `blocked: [{rule, step}]`. `session_end` gains
  `costUsd`, `unpricedModels` and `flags` (every breach). **Ticket 07's receipt should read these from
  `session_end`.**
- Design decisions are in the "Progress (2026-12-10, evening)" section of
  `.scratch/model-router/issues/06-ceilings-and-latency.md`.

## Next: ticket 07 (`/route`, receipt, off switch)

Read `.scratch/model-router/issues/07-*.md`, the spec's lines on `/route`, the receipt and the off switch, and
the glossary. Things to carry in:

- The receipt needs the pinned-to-A estimate (spec line 125). The core already has list prices and every call's
  usage; repricing the same tokens at Ultra is **not** a real A baseline (see the tuning observation note), so
  label it as an estimate.
- Ceiling and latency flags come from `session_end.flags`; the cost from `session_end.costUsd`.
- `/route off` must return Pi to the pinned step (same as configuration A): `routing: false` already exists as a
  router option for A/B; the off switch is a runtime toggle on top of it. The rate limit must keep working when
  routing is off.
- Bump policy/plugin to 0.8.0 only if the policy file changes; `PLUGIN_VERSION` is in `router.ts`, the version
  strings in `router.test.ts`/`floors.test.ts`, and `POLICY.md` names the version twice.

## After 07

08 (shared rate budget), 09 (Gemini fallback), 10 (sub-tasks), 13 (results generator), 14 (measure the ceiling
and latency values), then the write-ups (`README`, `DESIGN.md`, …). Before Friday's held-out runs:

1. A container run on the current version to see S1/S2, ceilings and latency records for real (no ceiling is
   expected to fire at $0.40 on the tuning tasks; that is fine).
2. The staged path-floor demo (ticket 04).
3. A and B runs on a tuning task (`harness/run.sh A`, `run.sh B`).
4. Still open for the user: quota budgets (1,500 / 600 are guesses) and `ULTRA_RESERVE`.
