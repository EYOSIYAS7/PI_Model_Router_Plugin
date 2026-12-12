# Copperline model router (Pi 1.8.0 plugin)

Routes each LLM call of a Pi session between two models from two companies, NVIDIA's Nemotron 3.5 Lightning
(cheap) and Google's Gemini 3.5 Flash-Lite (stronger), with thinking on or off, under a versioned policy
(`plugin/policy.yaml` 0.12.0, explained in `POLICY.md`). How it works: `DESIGN.md`. What it did on the shared
held-out tasks: `RESULTS.md`, `CLAIMS.md`, `FAILURES.md`, `KNOWN_GAPS.md`, and the one-page `MEMO.md`.

## Versions

| | |
|---|---|
| Pi | 1.8.0 (`harness/run.sh`, `PI_VERSION`) |
| Harbor | 0.28.0 |
| Agent adapter | `harness/router_pi_agent.py`: `PinnedPi` (A, B), `RouterPi` (Best), `JudgePi` (tuning only), all subclasses of Harbor's Pi agent |
| Plugin and policy | 0.12.0 (held-out A and Best; held-out B ran on 0.10.0 and 0.11.0 with routing off, see `KNOWN_GAPS.md`) |
| Node | 22.19 or later |

## Install the plugin into Pi

From the repository root:

```bash
npm ci --prefix plugin && pi install ./plugin
```

`npm ci` installs the plugin's one dependency (`yaml`); `pi install` adds it to `~/.pi/agent/settings.json`
(`-l` for this project only). Pi does not install dependencies for a local path, hence the first half. To try
it for one run without installing: `pi -e ./plugin/index.ts`. Uninstall: `pi remove ./plugin`.

Then run Pi with both keys; the session starts on Lightning and steps up to Flash-Lite when the policy says so:

```bash
export NVIDIA_API_KEY=... GEMINI_API_KEY=...
pi --provider nvidia --model nvidia/nemotron-3.5-lightning-30b-a3b
```

In a session: `/route` shows the last five decisions, `/route off` returns to the pinned model (Flash-Lite,
thinking on) with no routing, `/route on` resumes. `ROUTER_ROUTING=off` turns routing off for a whole run.
Decision records go to `~/.pi/agent/router/trace-<time>.jsonl` (`ROUTER_TRACE_FILE`), and a receipt is printed
when the agent ends. Never run Pi outside a container where your own credentials sit: it has no permission
prompts.

## Run a configuration through Harbor

Needs Docker, Harbor 0.28.0 and a `.env` with `NVIDIA_API_KEY` and `GEMINI_API_KEY`. One command per
configuration, on any list of SWE-rebench task ids:

```bash
harness/run.sh <A|B|Best> <task-id> [<task-id> ...]
# e.g. the held-out list:
harness/run.sh Best $(python3 -c "import sys; sys.path.insert(0,'harness'); from results import heldout_ids; print(' '.join(heldout_ids(open('HELDOUT.md').read())))")
```

A = Pi pinned to Flash-Lite, B = Pi pinned to Lightning, Best = Pi with the router (rules engine); all with
`max_turns` 60. Each finished task is copied into `runs/<id>/<config>.json` and `traces/<id>/`; then:

```bash
python3 harness/results.py     # writes RESULTS.md from HELDOUT.md, runs/ and traces/
python3 harness/estimates.py   # stay/switch estimates vs reported usage (also in RESULTS.md)
python3 harness/brier.py       # PREDICTIONS.md scored against FAILURES.md
```

`GEMINI_KEY=second` uses a second Gemini key (the held-out A and Best runs did; `KNOWN_GAPS.md`). On a machine
with snap Docker, source `scripts/harbor-env.sh` first (`run.sh` does).

## Tests

```bash
npm test --prefix plugin                                  # 106 tests of the router core, against the real policy.yaml
python3 -m unittest discover -s harness/test            # results, estimates, quota, Brier
```

## Credits and what is ours

- **Ours:** everything in `plugin/` (router core, policy, estimator, rate budgets, fallback, `/route`, receipts,
  Pi adapter) and `harness/` (agents, run script, collectors, results, estimates, quota guard, Brier).
- **Adapted:** `plugin/src/subtask-runner.ts` follows Pi's sub-agent example extension (spawning a child Pi
  process); the routing around it is ours. `harness/router_pi_agent.py` subclasses Harbor's own Pi agent so all
  three configurations install and run Pi the same way.
- **Read, not used:** pi-jev-router (mejiasd3v, v0.5.0) was studied for how a Pi router can switch models
  (`docs/research/pi-jev-router.md`); no code was taken from it.
- Code was written with Claude Code; every claim in the documents was checked against the committed runs and
  traces.
