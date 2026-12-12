"""Compare the router's switch-cost estimates with what the provider then reported (Switch economics).

    python3 harness/estimates.py [--root <repo>] [--all] [--config Best]

Every Best decision record carries the router's list-price estimate for the call it decides, made before
the call: `estimates.stay` (stay on the current model: prompt prefix, expected cached tokens, expected
output) and `estimates.switch` (move to the other model: the whole prefix uncached, expected output). The
same record carries the call's `usage` as the provider reported it and the model that `served` it.

For each decided call this script takes the estimate for what actually happened (the switch estimate
when the decision changed model, else the stay estimate) and prices the reported usage at the same list
prices (plugin/prices.json). It prints a Markdown table: per task, and in total, the estimated and the
reported cost, the error, and the expected vs reported cached and prompt tokens.

Only held-out ids (HELDOUT.md) count unless --all is given. The output is deterministic.
"""

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from results import heldout_ids  # noqa: E402


def read_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def priced(u: dict, p: dict) -> float:
    return (u.get("input", 0) * p["input"] + u.get("cacheRead", 0) * p["cacheRead"] + u.get("cacheWrite", 0) * p["input"] * p["writePremium"] + u.get("output", 0) * p["output"]) / 1e6


def rows_for(trace: list[dict], prices: dict) -> list[dict]:
    """One row per decided call that has an applicable estimate and reported usage."""
    out = []
    for r in trace:
        if r.get("type") != "decision" or not r.get("usage") or not r.get("served"):
            continue
        est = r.get("estimates") or {}
        switched = bool((r.get("decision") or {}).get("switched"))
        e = est.get("switch") if switched else est.get("stay")
        p = prices.get(r["served"])
        # The estimate must be for the model that served the call (a refused or failed-over call is not).
        if not e or not p or e.get("model") != r["served"]:
            continue
        u = r["usage"]
        out.append(
            {
                "kind": "switch" if switched else "stay",
                "estUsd": e["usd"],
                "usd": priced(u, p),
                "estCached": 0 if switched else e.get("expectedCached", 0),
                "cached": u.get("cacheRead", 0),
                "estPrompt": e.get("prefixTokens", 0),
                "prompt": u.get("input", 0) + u.get("cacheRead", 0),
                "model": r["served"],
            }
        )
    return out


def fmt_usd(x: float) -> str:
    return f"${x:.4f}"


def pct(est: float, act: float) -> str:
    return "n/a" if act == 0 else f"{(est - act) / act * 100:+.0f}%"


def render(root: Path, include_all: bool = False, config: str = "Best") -> str:
    prices = json.loads((root / "plugin" / "prices.json").read_text())["models"]
    ids = heldout_ids((root / "HELDOUT.md").read_text())
    if include_all:
        ids = sorted(p.name for p in (root / "traces").iterdir() if (p / f"{config}.jsonl").exists())
    lines = [
        f"| Task | Calls compared (stay / switch) | Estimated | Reported | Error | Cached tokens expected / reported | Prompt tokens expected / reported |",
        "|---|---|---|---|---|---|---|",
    ]
    total: list[dict] = []
    for tid in ids:
        tp = root / "traces" / tid / f"{config}.jsonl"
        if not tp.exists():
            lines.append(f"| {tid} | no trace | | | | | |")
            continue
        rows = rows_for(read_jsonl(tp), prices)
        total += rows
        lines.append(line(tid, rows))
    lines.append(line("**All**", total))
    by_model = sorted({r["model"] for r in total})
    for m in by_model:
        lines.append(line(f"all, {m.split('/')[-1]}", [r for r in total if r["model"] == m]))
    for kind in ("stay", "switch"):
        lines.append(line(f"all, {kind} estimates", [r for r in total if r["kind"] == kind]))
    return "\n".join(lines) + "\n"


def line(name: str, rows: list[dict]) -> str:
    if not rows:
        return f"| {name} | 0 | | | | | |"
    est = sum(r["estUsd"] for r in rows)
    act = sum(r["usd"] for r in rows)
    stay = sum(r["kind"] == "stay" for r in rows)
    ec, c = sum(r["estCached"] for r in rows), sum(r["cached"] for r in rows)
    ep, p = sum(r["estPrompt"] for r in rows), sum(r["prompt"] for r in rows)
    return f"| {name} | {len(rows)} ({stay} / {len(rows) - stay}) | {fmt_usd(est)} | {fmt_usd(act)} | {pct(est, act)} | {ec:,} / {c:,} | {ep:,} / {p:,} |"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    ap.add_argument("--all", action="store_true", help="every task with a trace, not only HELDOUT.md")
    ap.add_argument("--config", default="Best")
    a = ap.parse_args()
    sys.stdout.write(render(a.root, a.all, a.config))
    return 0


if __name__ == "__main__":
    sys.exit(main())
