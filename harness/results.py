"""Generate RESULTS.md from the committed run files and traces (ticket 13). Never edit RESULTS.md by hand.

    python3 harness/results.py [--root <repo>] [--out RESULTS.md]

Reads HELDOUT.md (the held-out SWE-rebench ids), runs/<id>/<config>.json and traces/<id>/<config>*.jsonl
(written by harness/collect.py) and plugin/prices.json. Only held-out ids count; a held-out id with no
run for a configuration is reported as missing. The output is deterministic: the same files give the
same RESULTS.md.
"""

import argparse
import json
import re
import statistics
import sys
from pathlib import Path

CONFIGS = ("A", "B", "Best")
LABELS = {
    "A": "A: Pi pinned to Gemini 3.5 Flash-Lite, thinking on",
    "B": "B: Pi pinned to Nemotron 3.5 Lightning, thinking on",
    "Best": "Best: Pi with the router (rules engine)",
}
ID_RE = re.compile(r"\b[A-Za-z0-9][A-Za-z0-9_.-]*__[A-Za-z0-9_.-]+-\d+(?:_[a-z]+)?\b")  # e.g. a__b-1, a__b-1_interface


def heldout_ids(text: str) -> list[str]:
    seen: list[str] = []
    for m in ID_RE.findall(text):
        if m not in seen:
            seen.append(m)
    return seen


def read_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def cost_split(model: str, u: dict, prices: dict, unpriced: set) -> tuple[float, float, float]:
    p = prices.get(model)
    if not p:
        unpriced.add(model)
        return 0.0, 0.0, 0.0
    cached = u.get("cacheRead", 0) * p["cacheRead"] / 1e6
    uncached = (u.get("input", 0) * p["input"] + u.get("cacheWrite", 0) * p["input"] * p["writePremium"]) / 1e6
    output = u.get("output", 0) * p["output"] / 1e6
    return cached, uncached, output


class Task:
    """One (task, configuration) run: every figure the table needs, and where it came from."""

    def __init__(self, root: Path, tid: str, cfg: str, prices: dict, unpriced: set):
        self.run_path = Path("runs") / tid / f"{cfg}.json"
        run = json.loads((root / self.run_path).read_text())
        self.reward = run.get("reward")
        self.passed = isinstance(self.reward, (int, float)) and self.reward >= 1.0
        self.exception = run.get("exception")
        self.seconds = run.get("agentSeconds")
        self.max_turns = run.get("maxTurns")
        self.pi = run.get("piVersion")
        self.trace_paths = sorted(p.relative_to(root) for p in (root / "traces" / tid).glob(f"{cfg}.*jsonl")) if (root / "traces" / tid).exists() else []
        answered = [c for c in run.get("calls", []) if c.get("stopReason") not in ("error", "aborted")]
        self.calls = len(answered)
        self.failed = sum(1 for c in run.get("calls", []) if c.get("stopReason") == "error")
        last = (run.get("calls") or [{}])[-1].get("stopReason")
        if self.exception:
            self.ended = f"Harbor: {self.exception}"
        elif last == "aborted":
            self.ended = "call cap (max_turns)"
        elif last == "error":
            self.ended = "provider errors (Pi stopped retrying)"
        elif last == "stop":
            self.ended = "agent finished"
        else:
            self.ended = str(last)
        # Answered calls by model and thinking level (Pi's thinkingLevel: "off" or the effort it sent).
        self.mix: dict = {}
        for c in answered:
            k = (c.get("model", "?").split("/")[-1], c.get("thinkingLevel") or "?")
            self.mix[k] = self.mix.get(k, 0) + 1
        self.subtask_calls = len(run.get("subtaskCalls", []))
        # Everything that used tokens: the session's calls (failed attempts too), the sub-tasks' calls,
        # and the engine's own calls (the judge's, from the traces).
        usages = [(c["model"], c["usage"]) for c in run.get("calls", [])]
        usages += [(c["model"], c["usage"]) for c in run.get("subtaskCalls", [])]
        self.engine_calls = 0
        for tp in self.trace_paths:
            for r in read_jsonl(root / tp):
                if r.get("type") == "engine_call" and r.get("usage"):
                    usages.append((r["model"], r["usage"]))
                    self.engine_calls += 1
        self.cached = self.uncached = self.output = 0.0
        self.cache_tokens = self.prompt_tokens = 0
        for model, u in usages:
            c, n, o = cost_split(model, u, prices, unpriced)
            self.cached += c
            self.uncached += n
            self.output += o
            self.cache_tokens += u.get("cacheRead", 0)
            self.prompt_tokens += u.get("input", 0) + u.get("cacheRead", 0) + u.get("cacheWrite", 0)
        self.cost = self.cached + self.uncached + self.output
        self.durations = [c["durationMs"] / 1000 for c in answered if isinstance(c.get("durationMs"), (int, float))]
        # Switches in the session itself (a sub-task runs in its own process).
        self.model_switches = self.thinking_switches = 0
        for a, b in zip(answered, answered[1:]):
            if a.get("model") != b.get("model"):
                self.model_switches += 1
            elif a.get("thinkingLevel") != b.get("thinkingLevel"):
                self.thinking_switches += 1


def usd(x: float | None) -> str:
    return "n/a" if x is None else f"${x:.4f}"


def pct(x: float | None) -> str:
    return "n/a" if x is None else f"{x * 100:.0f}%"


def secs(x: float | None) -> str:
    return "n/a" if x is None else f"{x:.1f} s"


def median(xs: list[float]) -> float | None:
    return statistics.median(xs) if xs else None


def summary(tasks: list[Task]) -> dict:
    passed = sum(t.passed for t in tasks)
    cost = sum(t.cost for t in tasks)
    per = (lambda x: x / passed) if passed else (lambda x: None)
    prompt = sum(t.prompt_tokens for t in tasks)
    return {
        "ran": len(tasks),
        "passed": passed,
        "cost": cost,
        "perPassed": per(cost),
        "cachedPerPassed": per(sum(t.cached for t in tasks)),
        "uncachedPerPassed": per(sum(t.uncached for t in tasks)),
        "outputPerPassed": per(sum(t.output for t in tasks)),
        "cacheHit": sum(t.cache_tokens for t in tasks) / prompt if prompt else None,
        "latency": median([d for t in tasks for d in t.durations]),
        "wall": median([t.seconds for t in tasks if t.seconds is not None]),
        "modelSwitches": sum(t.model_switches for t in tasks),
        "thinkingSwitches": sum(t.thinking_switches for t in tasks),
        "calls": sum(t.calls for t in tasks),
        "subtaskCalls": sum(t.subtask_calls for t in tasks),
        "engineCalls": sum(t.engine_calls for t in tasks),
    }


def worse_than_a(ids: list[str], runs: dict, sums: dict) -> list[str]:
    a, b = sums.get("A"), sums.get("Best")
    if not a or not b or not a["ran"] or not b["ran"]:
        return ["The comparison cannot be made: A or Best has no runs on the held-out ids."]
    out = []
    if b["passed"] < a["passed"]:
        out.append(f"Best passed fewer tasks than A: {b['passed']} against {a['passed']}.")
    for t in ids:
        ra, rb = runs.get((t, "A")), runs.get((t, "Best"))
        if ra and rb and ra.passed and not rb.passed:
            out.append(f"`{t}`: A passed it and Best did not.")
    def cmp(key: str, what: str, fmt, higher_is_worse: bool = True):
        x, y = a[key], b[key]
        if x is None or y is None:
            return
        if (y > x) if higher_is_worse else (y < x):
            out.append(f"Best's {what} was {'higher' if higher_is_worse else 'lower'} than A's: {fmt(y)} against {fmt(x)}.")
    cmp("perPassed", "estimated cost per passed task", usd)
    cmp("cacheHit", "cache hit rate", pct, higher_is_worse=False)
    cmp("latency", "median latency per LLM call", secs)
    cmp("wall", "median wall-clock time per task", secs)
    return out or ["On these tasks Best was not worse than A on any of the measures above."]


def render(root: Path) -> str:
    ids = heldout_ids((root / "HELDOUT.md").read_text())
    prices = json.loads((root / "plugin" / "prices.json").read_text())["models"]
    unpriced: set = set()
    runs: dict = {}
    missing: list[tuple[str, str]] = []
    for t in ids:
        for c in CONFIGS:
            if (root / "runs" / t / f"{c}.json").exists():
                runs[(t, c)] = Task(root, t, c, prices, unpriced)
            else:
                missing.append((t, c))
    excluded = sorted(
        str(p.relative_to(root)) for p in (root / "runs").glob("*/*.json") if p.parent.name not in ids
    ) if (root / "runs").exists() else []
    sums = {c: summary([runs[(t, c)] for t in ids if (t, c) in runs]) for c in CONFIGS}
    n = len(ids)
    L = [
        "# Results",
        "",
        "<!-- Generated by harness/results.py from HELDOUT.md, runs/, traces/ and plugin/prices.json. Do not edit. -->",
        "",
        f"Held-out tasks: {n} (from `HELDOUT.md`). Configurations: " + "; ".join(LABELS[c] for c in CONFIGS) + ".",
        "",
        "All costs are **list-price estimates** in USD (`plugin/prices.json`). The prices we paid were **$0** (NVIDIA's "
        "trial and Gemini's free tier), so cost is shown at each model's published list price instead. "
        "Cost counts every call that used tokens: the session's calls (failed attempts too), its sub-tasks' calls and the "
        "decision engine's own calls.",
        "",
        "| Configuration | Passed | Cost per passed task | of which cached input | uncached input | output | Cache hit rate | Median latency per LLM call | Median wall-clock per task | Switches (model / thinking only) | LLM calls |",
        "|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for c in CONFIGS:
        s = sums[c]
        miss = sum(1 for _, mc in missing if mc == c)
        passed = f"{s['passed']}/{n}" + (f" ({miss} missing)" if miss else "")
        calls = str(s["calls"]) + (f" + {s['subtaskCalls']} in sub-tasks" if s["subtaskCalls"] else "") + (
            f" + {s['engineCalls']} by the engine" if s["engineCalls"] else ""
        )
        L.append(
            f"| {c} | {passed} | {usd(s['perPassed'])} | {usd(s['cachedPerPassed'])} | {usd(s['uncachedPerPassed'])} | "
            f"{usd(s['outputPerPassed'])} | {pct(s['cacheHit'])} | {secs(s['latency'])} | {secs(s['wall'])} | "
            f"{s['modelSwitches']} / {s['thinkingSwitches']} | {calls} |"
        )
    L += [
        "",
        "How each column is computed: **Passed**, verifier reward 1.0; a run that ended in an error counts as not passed, "
        "a missing run is listed below. **Cost per passed task**, the estimated cost of all runs of the configuration "
        "divided by the tasks it passed (n/a if none). **Cache hit rate**, cached prompt tokens over all prompt tokens. "
        "**Latency**, Pi's `durationMs` of each answered call of the session (sub-task and engine calls not included). "
        "**Wall-clock**, Harbor's agent execution time. **Switches**, changes between consecutive answered calls of the "
        "session: a model change, or a thinking change on the same model.",
        "",
        "## Where Best did worse than A",
        "",
    ]
    L += [f"- {x}" for x in worse_than_a(ids, runs, sums)]
    L += ["", f"With {n} tasks these differences are weak evidence either way.", ""]
    L += ["## Per task", "", "Reward, estimated cost and LLM calls; each cell links the run file it came from.", ""]
    L += ["| Task | " + " | ".join(CONFIGS) + " |", "|---|" + "---|" * len(CONFIGS)]
    for t in ids:
        cells = []
        for c in CONFIGS:
            r = runs.get((t, c))
            if not r:
                cells.append("missing")
                continue
            reward = "error" if r.reward is None else f"{r.reward:g}"
            cells.append(f"[{reward}, {usd(r.cost)}, {r.calls} call{'' if r.calls == 1 else 's'}]({r.run_path.as_posix()})")
        L.append(f"| `{t}` | " + " | ".join(cells) + " |")
    L += [
        "",
        "## How each run ended",
        "",
        "Answered calls, failed attempts (a provider refusal or error that Pi retried) and what ended the run.",
        "",
        "| Task | Config | Reward | Answered | Failed attempts | Wall-clock | Ended by |",
        "|---|---|---|---|---|---|---|",
    ]
    for t in ids:
        for c in CONFIGS:
            r = runs.get((t, c))
            if r:
                reward = "error" if r.reward is None else f"{r.reward:g}"
                L.append(f"| `{t}` | {c} | {reward} | {r.calls} | {r.failed} | {secs(r.seconds)} | {r.ended} |")
    L += [
        "",
        "## Calls by model and thinking",
        "",
        "Answered calls of all held-out runs, by the model that answered and the thinking level Pi sent "
        "(every configuration runs Pi with `reasoning_effort=medium`; \"off\" is thinking off).",
        "",
        "| Configuration | Model | Thinking | Calls |",
        "|---|---|---|---|",
    ]
    for c in CONFIGS:
        mix: dict = {}
        for t in ids:
            r = runs.get((t, c))
            for k, v in (r.mix if r else {}).items():
                mix[k] = mix.get(k, 0) + v
        for (m, lvl), v in sorted(mix.items(), key=lambda kv: -kv[1]):
            L.append(f"| {c} | {m} | {lvl} | {v} |")
    try:
        from estimates import render as estimates_table
        est = estimates_table(root)
    except Exception as e:  # the table is extra: a trace it cannot read must not block RESULTS.md
        est = f"(not available: {e})\n"
    L += [
        "",
        "## Switch economics",
        "",
        "Best's list-price estimate for each decided call (made before the call: stay on the model, or switch) against "
        "the usage the provider then reported, priced the same way (`harness/estimates.py`).",
        "",
        est.rstrip("\n"),
    ]
    L += ["", "## Sources", ""]
    for t in ids:
        for c in CONFIGS:
            r = runs.get((t, c))
            if r:
                traces = ", ".join(f"`{p.as_posix()}`" for p in r.trace_paths) or "no trace"
                L.append(
                    f"- `{t}` {c}: `{r.run_path.as_posix()}` (Pi {r.pi}, max_turns {r.max_turns}"
                    + (f", ended with {r.exception}" if r.exception else "")
                    + f"); {traces}"
                )
    if missing:
        L += ["", "## Missing runs", ""]
        L += [f"- `{t}` {c}: no run file `runs/{t}/{c}.json`" for t, c in missing]
    if excluded:
        L += ["", "## Left out", "", "Run files for ids not in the held-out list (tuning runs) are not counted:", ""]
        L += [f"- `{p}`" for p in excluded]
    if unpriced:
        L += ["", f"No list price for {', '.join(sorted(unpriced))}: counted as $0."]
    return "\n".join(L) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    ap.add_argument("--out", type=Path)
    a = ap.parse_args()
    text = render(a.root)
    (a.out or a.root / "RESULTS.md").write_text(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
