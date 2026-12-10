# 05: Signal floors and step-down

**What to build:** The run itself can raise the floor. S1: a test run fails twice in a row with an edit in between. S2: the same file region (overlapping line range) is edited three times. Either forces at least Ultra·on. A signal floor lifts when its evidence clears (the failing tests pass, or two calls pass with no edit to that region); after that the engine's advice may go lower, still subject to the no-switch rules. Path floors never lift. Failed commands and turns without progress stay engine inputs only.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] Core test: two failing test runs with an edit between → Ultra·on, rule S1 recorded
- [ ] Core test: three overlapping edits to one region → Ultra·on, rule S2 recorded
- [ ] Core test: S1 lifts after a passing test run; S2 lifts after two calls with no edit to the region
- [ ] Core test: a lone failed command (e.g. a search with no match) does not raise a floor
- [ ] Core test: a path floor is still in force after every signal floor has lifted

## Progress (2026-12-10, afternoon)

Built in policy 0.6.0 (plugin 0.6.0): two new rules, `s1-failing-tests` and `s2-same-region` (both → `ultra-on`),
in `policy.yaml` and `POLICY.md`. Evidence is read by `plugin/src/core/signals.ts` (no Pi imports); the router
keeps it per session and raises/lifts the floors (`floor` records with `kind: "signal"`, `floor_lifted` records
with the reason). A raised signal floor makes the next decision point `step_up_signal`, where the judge is
consulted (ticket 11). Tests: `plugin/test/signals.test.ts`; `node --test plugin/test/*.test.ts` gives 56 passing.

- [x] Two failing test runs with an edit between → Ultra·on, `s1-failing-tests` recorded
- [x] Three overlapping edits to one region → Ultra·on, `s2-same-region` recorded
- [x] S1 lifts after a passing test run (then min-dwell still applies to the step-down); S2 lifts after two calls
      with no edit to the region
- [x] A lone failed command raises no floor (stays an engine input)
- [x] A path floor is still in force after every signal floor has lifted
- Not yet seen in a container.

Design decisions (say so if the user disagrees):
- **Test run** = a shell segment (split on `&&`, `;`, `|`, …) that starts with one of the policy's
  `test_commands`, after stripping `VAR=x`, `timeout N`, `env`, folders, and `python3.x` → `python`. Failed =
  non-zero exit, or a failure summary in the output (pytest/unittest/go/cargo), because `pytest | tail` exits 0.
  With exit 0 and no summary (`pytest | head`) the result is unknown and changes nothing, so it can't lift S1.
  "no tests ran" is ignored.
- **S1** fires on any failing test run after a previous failing one with at least one successful edit between;
  it doesn't check that the same tests ran. Any passing test run lifts it.
- **S2 region** = the changed lines (context lines excluded) from the edit tool's `details.patch`; regions chain
  (40-42, 42-43, 41 are one region). One edit tool call counts once. Earlier ranges are shifted by later hunks
  above them. `write` (whole file) doesn't count: it reports no line range. After S2 lifts, the edits in that
  region are forgotten, so one more edit there doesn't re-raise it at once.
- **Floor binding:** a floor now binds whenever the step would be at or below it, not only when the advice is
  lower. Before, advice that already equalled the floor (the rules engine advises Ultra·on under a signal floor)
  went through min-dwell and could be refused. The rule recorded is then the floor's id.
- The rules engine advises Ultra·on while a signal floor is active (grilling log 16′).
- Open: the judge isn't asked again when a signal floor lifts (spec lists only three points), so under the judge
  its last advice (from the step-up) stands until the next signal.
