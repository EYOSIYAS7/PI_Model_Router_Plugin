"""Quota guard for the NVIDIA trial credit (amount not stated by NVIDIA, so we cap call counts).

    python3 harness/quota.py record <job-dir>     add a finished job's calls to the ledger
    python3 harness/quota.py check <max-turns>    exit 1 if a task of up to <max-turns> calls could
                                                  push us past a budget; print what is left
    python3 harness/quota.py status               print the ledger totals

Ledger: $JOBS_DIR/quota-ledger.jsonl (outside the repo). Calls are counted from Pi's own session
files, one assistant message = one LLM call. Budgets (whole week, all configurations):
    NVIDIA_CALL_BUDGET  (default 1500)  all NVIDIA calls
    ULTRA_CALL_BUDGET   (default 800)   calls to Nemotron 3 Ultra, the scarce one. Raised from 600 on
                                        2026-12-11 (user's decision): A needs ~60 Ultra calls a task, and
                                        build.nvidia.com is reported to have no credit system now, only a
                                        per-minute rate limit; both budgets are our own guesses
    ULTRA_RESERVE       (default 0)     Ultra calls kept back, e.g. for the held-out runs: set it
                                        while tuning so tuning can't eat into them
"""

import json
import os
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

JOBS_DIR = Path(os.environ.get("JOBS_DIR", Path.home() / "Documents/week1/harbor-jobs"))
LEDGER = JOBS_DIR / "quota-ledger.jsonl"
NVIDIA_BUDGET = int(os.environ.get("NVIDIA_CALL_BUDGET", 1500))
ULTRA_BUDGET = int(os.environ.get("ULTRA_CALL_BUDGET", 800))
ULTRA_RESERVE = int(os.environ.get("ULTRA_RESERVE", 0))
ULTRA = "nvidia/nemotron-3-ultra-550b-a55b"


def calls_in_job(job: Path) -> Counter:
    calls: Counter = Counter()
    for f in job.glob("*/agent/pi/sessions/*.jsonl"):
        for line in f.read_text().splitlines():
            try:
                m = json.loads(line).get("message") or {}
            except json.JSONDecodeError:
                continue
            if m.get("role") == "assistant" and m.get("usage"):
                calls[m.get("model", "?")] += 1
            # A sub-task's child runs without a session: the plugin adds each of its calls to the
            # parent's session as a usage entry (pi.appendUsage, kind "subtask").
            e = json.loads(line)
            if e.get("type") == "usage" and e.get("kind") == "subtask":
                calls[e.get("model", "?")] += 1
    # The judge engine calls Lightning outside Pi's session: count its engine_call records too,
    # in the session's trace and in each sub-task's (trace-subtask-<id>.jsonl).
    for f in job.glob("*/agent/router/trace*.jsonl"):
        for line in f.read_text().splitlines():
            r = json.loads(line)
            # Count calls that reached the provider: a usage block, or an HTTP error reply.
            reached = r.get("usage") is not None or str(r.get("error", "")).startswith("HTTP")
            if r.get("type") == "engine_call" and reached:
                calls[r.get("model", "?")] += 1
    return calls


def totals() -> Counter:
    t: Counter = Counter()
    if LEDGER.exists():
        for line in LEDGER.read_text().splitlines():
            t.update(json.loads(line)["calls"])
    return t


def main() -> int:
    cmd = sys.argv[1] if len(sys.argv) > 1 else "status"
    if cmd == "record":
        job = Path(sys.argv[2]).expanduser()
        calls = calls_in_job(job)
        LEDGER.parent.mkdir(parents=True, exist_ok=True)
        with LEDGER.open("a") as f:
            f.write(json.dumps({"ts": datetime.now(timezone.utc).isoformat(), "job": job.name, "calls": calls}) + "\n")
        print(f"quota: {job.name} used {sum(calls.values())} calls ({dict(calls)})")
        return 0
    t = totals()
    nvidia = sum(n for m, n in t.items() if m.startswith("nvidia/"))
    ultra = t.get(ULTRA, 0)
    left_nvidia = NVIDIA_BUDGET - nvidia
    left_ultra = ULTRA_BUDGET - ULTRA_RESERVE - ultra
    print(f"quota: NVIDIA {nvidia}/{NVIDIA_BUDGET} calls, Ultra {ultra}/{ULTRA_BUDGET} (reserve {ULTRA_RESERVE})")
    if cmd == "check":
        worst = int(sys.argv[2])  # a task can use at most max_turns calls
        if worst > left_nvidia or worst > left_ultra:
            print(
                f"quota: STOP. A task may use up to {worst} calls; left: NVIDIA {left_nvidia}, Ultra {left_ultra}.",
                file=sys.stderr,
            )
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
