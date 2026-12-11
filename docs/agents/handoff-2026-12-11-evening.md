# Handoff: Friday evening (2026-12-11, written ~17:30 EAT)

Continues `handoff-2026-12-11.md` (and, for layout, gotchas and interpretations, the 12-10 midday note; all
still true). Final due **Saturday 2026-12-12, 20:00 UTC (23:00 EAT)**. The user wants to be done by about
midday Saturday EAT. The held-out list (**5 tasks**) arrives today; not received yet.

## Commits since the morning note

- `21e3ab2` Ticket 10: sub-tasks via delegate (policy 0.9.0)
- `b42d009` Ticket 13: results generator (collect.py, results.py)
- This note is committed in the commit after `b42d009`. Ask the user before any later commit.

## Where things stand

Policy and plugin **0.9.0**. Tests: `node --test plugin/test/*.test.ts` gives **98 passing**;
`python3 -m unittest discover -s harness/test` gives **7 passing**.

All tickets except **14** are done (the user's view, agreed). Tickets 01–06, 11 and 12 still show unticked
boxes although their Progress sections say the work is done: tick them in one housekeeping commit.

Quota ledger: **369/1,500 NVIDIA calls, 116/600 Ultra** (budgets are our guesses; NVIDIA publishes none).

### Ticket 10 (sub-tasks): design is in the Progress section of `10-subtasks.md`

Short version: `delegate` tool (Best/Judge only; A and B stay plain Pi), spec fields `goal`,
`relevant_files`, `facts`, `constraints`, `done_when` (missing → refused, field named). The parent's core
decides the child's step at `subtask_start` (cold moment; engine on the spec; ceilings on the task's cost;
every floor + floors the spec names). New policy rule `subtask` (`start_strong: false`, `max_calls: 30`).
Child = `pi --mode json -p --no-session --no-extensions -e plugin/index.ts`, seed in `ROUTER_SUBTASK`, own
trace `trace-subtask-<id>.jsonl`. Usage via `pi.appendUsage` (kind `subtask`) → parent's cost, receipt and
`quota.py` (which now counts those entries and every `trace*.jsonl`).

Container checks (staged copies of pyformlang-35 in `~/Documents/week1/staged-tasks/`, asking for one
delegate call): `Best-pyformlang-35-delegate-p090` and `-r2`, **both reward 1.0**, both children stopped at
the 30-call cap (`failed`): they used the base Python (no numpy) and kept retrying `pip install numpy`. A
child ending `completed` is **not yet seen in a container** (box left `[~]`; user chose no more reruns).
Small issue: a child's own trace/receipt counts the call in flight when the cap stopped it (`aborted`, 0
tokens) → 31 vs 30.

### Ticket 13 (results): `harness/collect.py`, `harness/results.py`

`collect.py <job>` → `runs/<id>/<config>.json` (numbers only: reward, timings, per-call usage, `durationMs`,
thinking level; never message text) + `traces/<id>/<config>.jsonl` (+ `outcome` record) +
`<config>.<sub>.jsonl`. `run.sh` calls it after each **untagged** task. `results.py` → `RESULTS.md` from
`HELDOUT.md`, `runs/`, `traces/`, `plugin/prices.json`. Open question for the user: copied traces contain a
sub-task's spec text and the judge's one-line reasons (model-written); strip them in `collect.py`?

## Facts learned today

- **The trial containers are not offline; the link is very slow.** PyPI is reachable, but the 15.7 MB numpy
  wheel did not download in 50 s; one `pip install` ran ~10 min without finishing. In the check runs I killed
  installs by hand (a watcher loop) — **do not do that in held-out runs** (user agreed: no install guard, no
  watcher; slow is slow for all three configurations; disclose in `KNOWN_GAPS.md`).
- SWE-rebench task containers: the project's environment is `/opt/conda/envs/testbed` (has numpy etc.); the
  default `python` is `/opt/conda/bin/python` and lacks the deps. Agents sometimes miss this.
- The parent did not pass the instruction's environment hint on in its delegate spec (check 2): a spec is
  only as good as what the parent writes. Possible `FAILURES.md`/`KNOWN_GAPS.md` material.
- Pi runs sibling tool calls concurrently (docs/extensions.md); hence the serial queue for `delegate`.
- `typebox` is resolvable inside Pi extensions (Pi's loader aliases it).
- Every one of the 860 tasks has `difficulty = "medium"` in `task.toml`: useless. Use the reference fix's
  size (`tests/config.json` `patch`): median 18 changed lines. pyformlang-35 and networkx-7804 are both
  one-line fixes (easy).
- Docker images per task ~1.3 GB compressed (~5–6 GB on disk); only pyformlang-35 and networkx-7804 are
  cached. **Pull each held-out task's image as soon as the list arrives** (slow link).

## Agreed / pending decisions

- **Dress rehearsal + medium tuning task:** proposed `agronholm__anyio-1121` (asyncio backend fix, 2 files,
  ~18 lines, 1 FAIL_TO_PASS; repo not in SWE-bench Verified; image 1.26 GB) with A, B and Best, **instead of**
  a pyformlang rehearsal (Ultra quota: anyio ~150 calls/~80 Ultra + floor demo ~30 + held-out ~675/~300 ≈ 855
  calls / ~410 Ultra, within 1,131 / 484 left). Alternative: `tox-dev__tox-3931`. **Awaiting the user's go**
  (pull the image, then `harness/run.sh A|B|Best agronholm__anyio-1121`). If anyio-1121 is in `HELDOUT.md`,
  swap it.
- **Main pool = NVIDIA (Ultra + Lightning), Gemini fallback only**, budgets 1,500/600: asked the user to
  confirm for ticket 14's record; not yet confirmed in words.
- **Install command (spec story 50, ticket 01 box):** not done. Pi has `pi install <source>`; add one
  documented command (README) and check it loads. ~30 min. Asked; not yet answered.
- Brief check done: SWE-rebench via Harbor is required; SWE-bench Verified must not be used (we don't).

## Remaining work (in order)

1. (User's go) anyio-1121 A/B/Best → `collect.py` → `results.py` against a scratch `HELDOUT.md` to check
   the pipeline end to end.
2. Ticket 14: observation note from those runs (A's cost per task, cache lifetime pairs, the soft ceiling
   $0.40 never binds at $0.01–0.09, the rules engine's "3 calls without an edit" bluntness); policy bump if
   values change.
3. Install command + README.
4. Staged path-floor demo (ticket 04), ~30 Ultra calls.
5. `HELDOUT.md` (commit unchanged) → pull images → 15 runs via `harness/run.sh`, **detached** (`setsid
   nohup …`) so they survive the session → `python3 harness/results.py`.
6. Write-ups: `README.md`, `DESIGN.md` (≤ 2 pages), `FAILURES.md` (vs `PREDICTIONS.md`), `CLAIMS.md`,
   `KNOWN_GAPS.md`, `MEMO.md` (one page, recommendation first). `POLICY.md` is current (0.9.0).
7. Housekeeping: tick old ticket boxes; ticket 12's "nothing raw in a committed path" check; final commit.

KNOWN_GAPS candidates so far: floors untested on held-out; Gemini placeholder signature observed, not
documented; cache lifetime measured only to 35 s; no real NVIDIA 429 seen; `completed` sub-task not seen in
a container; aborted call counted in a child's receipt; slow link makes installs hang; n = 5.
