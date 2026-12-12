"""Brier score of PREDICTIONS.md against FAILURES.md (Brier 1950).

    python3 harness/brier.py [--root <repo>]

The forecasts are the first table in PREDICTIONS.md (the incidents submitted at the interim deadline, frozen):
rows `| 01 Name | caused by | **0.05** | ... |`. The outcomes are the "Scoring the predictions" table in
FAILURES.md: rows `| 01 Name | 0.05 | 0 | why |`, Happened 0 or 1. Every forecast needs an outcome and the
probabilities must agree, so a prediction can't be changed after the fact. Prints each incident and the score:
the mean of (p - outcome)^2, 0 best, 1 worst.
"""

import argparse
import re
import sys
from pathlib import Path

ROW = re.compile(r"^\|\s*(\d{2})\b")


def first_table(text: str) -> list[list[str]]:
    rows, started = [], False
    for line in text.splitlines():
        if line.startswith("|"):
            started = True
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if ROW.match(line):
                rows.append(cells)
        elif started:
            break
    return rows


def forecasts(text: str) -> dict[str, float]:
    out = {}
    for cells in first_table(text):
        p = next((c for c in cells[1:] if re.fullmatch(r"\**[01](\.\d+)?\**", c)), None)
        if p is None:
            raise ValueError(f"no probability in row {cells[0]!r}")
        out[cells[0][:2]] = float(p.strip("*"))
    return out


def outcomes(text: str) -> dict[str, tuple[float, int]]:
    section = text.split("## Scoring the predictions", 1)
    if len(section) < 2:
        raise ValueError('FAILURES.md has no "## Scoring the predictions" section')
    out = {}
    for cells in first_table(section[1]):
        out[cells[0][:2]] = (float(cells[1]), int(cells[2]))
    return out


def score(pred: dict[str, float], obs: dict[str, tuple[float, int]]) -> tuple[float, list[str]]:
    lines = []
    for k, p in sorted(pred.items()):
        if k not in obs:
            raise ValueError(f"incident {k} has no outcome in FAILURES.md")
        p_f, o = obs[k]
        if abs(p_f - p) > 1e-9:
            raise ValueError(f"incident {k}: FAILURES.md says p={p_f}, PREDICTIONS.md says p={p}")
        if o not in (0, 1):
            raise ValueError(f"incident {k}: outcome must be 0 or 1, not {o}")
        lines.append(f"{k}: p={p:.2f} happened={o} (p-o)^2={(p - o) ** 2:.4f}")
    brier = sum((p - obs[k][1]) ** 2 for k, p in pred.items()) / len(pred)
    return brier, lines


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    a = ap.parse_args()
    brier, lines = score(forecasts((a.root / "PREDICTIONS.md").read_text()), outcomes((a.root / "FAILURES.md").read_text()))
    print("\n".join(lines))
    print(f"Brier score over {len(lines)} incidents: {brier:.4f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
