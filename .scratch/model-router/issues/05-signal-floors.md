# 05: Signal floors and step-down

**What to build:** The run itself can raise the floor. S1: a test run fails twice in a row with an edit in between. S2: the same file region (overlapping line range) is edited three times. Either forces at least Ultra·on. A signal floor lifts when its evidence clears (the failing tests pass, or two calls pass with no edit to that region); after that the engine's advice may go lower, still subject to the no-switch rules. Path floors never lift. Failed commands and turns without progress stay engine inputs only.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] Core test: two failing test runs with an edit between → Ultra·on, rule S1 recorded
- [ ] Core test: three overlapping edits to one region → Ultra·on, rule S2 recorded
- [ ] Core test: S1 lifts after a passing test run; S2 lifts after two calls with no edit to the region
- [ ] Core test: a lone failed command (e.g. a search with no match) does not raise a floor
- [ ] Core test: a path floor is still in force after every signal floor has lifted
