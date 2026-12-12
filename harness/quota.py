"""Quota guard for the NVIDIA trial credit (amount not stated by NVIDIA, so we cap call counts).

    python3 harness/quota.py record <job-dir>     add a finished job's calls to the ledger
    python3 harness/quota.py check <max-turns> [<config>]
                                                  exit 1 if a task of up to <max-turns> calls could
                                                  push us past a budget; print what is left. With
                                                  config B (Lightning only) the Gemini check is skipped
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

Gemini (added 2026-12-12, when Flash-Lite became configuration A): Google's free tier limits requests
per day **per model**, and the day resets at 08:00 UTC (11:00 EAT). Calls are counted per model since
the last reset, from the same ledger:
    GEMINI_DAILY_LIMIT  (default 500)   requests a day for each Gemini model (3.5 and 3.1 Flash-Lite)
    GEMINI_RESERVE      (default 0)     3.5 Flash-Lite calls kept back for the held-out A runs: set it
                                        while tuning (e.g. 320) so tuning can't eat into them
The check assumes the worst: every one of the task's <max-turns> calls goes to 3.5 Flash-Lite (A is
pinned to it; Best may sit on it for a whole task under a floor). Failed attempts that Google still
counts are not in Pi's session files, so keep a margin.
"""

import json
import os
import sys
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

JOBS_DIR = Path(os.environ.get("JOBS_DIR", Path.home() / "Documents/week1/harbor-jobs"))
LEDGER = JOBS_DIR / "quota-ledger.jsonl"
NVIDIA_BUDGET = int(os.environ.get("NVIDIA_CALL_BUDGET", 1500))
ULTRA_BUDGET = int(os.environ.get("ULTRA_CALL_BUDGET", 800))
ULTRA_RESERVE = int(os.environ.get("ULTRA_RESERVE", 0))
ULTRA = "nvidia/nemotron-3-ultra-550b-a55b"
GEMINI_DAILY_LIMIT = int(os.environ.get("GEMINI_DAILY_LIMIT", 500))
GEMINI_RESERVE = int(os.environ.get("GEMINI_RESERVE", 0))
GEMINI_A = "gemini-3.5-flash-lite"  # configuration A's model: the one the guard protects
GEMINI_RESET_HOUR_UTC = 8  # 11:00 EAT
# Which Gemini API key a run uses: "first" (GEMINI_API_KEY) or "second" (SECOND_GEMINI_API_KEY, from a
# second Google Cloud project; run.sh swaps it in when GEMINI_KEY=second). Google's daily limit is per
# project, so each key has its own 500: the ledger labels every job with its key and the guard counts
# only this key's calls. Entries written before the label existed are the first key's.
GEMINI_KEY = os.environ.get("GEMINI_KEY", "first")


def gemini_day_start(now: datetime) -> datetime:
    """The last daily reset of Google's free-tier counters at or before `now` (UTC)."""
    reset = now.astimezone(timezone.utc).replace(hour=GEMINI_RESET_HOUR_UTC, minute=0, second=0, microsecond=0)
    return reset if reset <= now else reset - timedelta(days=1)


def gemini_name(model: str) -> str | None:
    """'google/gemini-3.5-flash-lite' and 'gemini-3.5-flash-lite' are the same model; others: None."""
    name = model.split("/")[-1]
    return name if name.startswith("gemini") else None


def gemini_today(lines: list[str], now: datetime, key: str = "first") -> Counter:
    """Gemini calls per model, on one API key, in ledger entries written since the last daily reset."""
    start = gemini_day_start(now)
    out: Counter = Counter()
    for line in lines:
        e = json.loads(line)
        if datetime.fromisoformat(e["ts"]) < start or e.get("geminiKey", "first") != key:
            continue
        for model, n in e["calls"].items():
            g = gemini_name(model)
            if g:
                out[g] += n
    return out


def gemini_check(today: Counter, worst: int) -> str | None:
    """Why a task of up to `worst` calls must not start, or None if it fits."""
    left = GEMINI_DAILY_LIMIT - GEMINI_RESERVE - today.get(GEMINI_A, 0)
    if worst > left:
        return (
            f"quota: STOP. A task may use up to {worst} {GEMINI_A} calls; left today: {left} "
            f"(limit {GEMINI_DAILY_LIMIT}, reserve {GEMINI_RESERVE}, used {today.get(GEMINI_A, 0)})."
        )
    return None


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
            f.write(json.dumps({"ts": datetime.now(timezone.utc).isoformat(), "job": job.name, "calls": calls, "geminiKey": GEMINI_KEY}) + "\n")
        print(f"quota: {job.name} used {sum(calls.values())} calls ({dict(calls)})")
        return 0
    t = totals()
    nvidia = sum(n for m, n in t.items() if m.startswith("nvidia/"))
    ultra = t.get(ULTRA, 0)
    left_nvidia = NVIDIA_BUDGET - nvidia
    left_ultra = ULTRA_BUDGET - ULTRA_RESERVE - ultra
    print(f"quota: NVIDIA {nvidia}/{NVIDIA_BUDGET} calls, Ultra {ultra}/{ULTRA_BUDGET} (reserve {ULTRA_RESERVE})")
    lines = LEDGER.read_text().splitlines() if LEDGER.exists() else []
    today = gemini_today(lines, datetime.now(timezone.utc), GEMINI_KEY)
    used = ", ".join(f"{m} {n}/{GEMINI_DAILY_LIMIT}" for m, n in sorted(today.items())) or "none"
    print(f"quota: Gemini today on the {GEMINI_KEY} key (since {gemini_day_start(datetime.now(timezone.utc)):%Y-%m-%d %H:%M} UTC): {used} (reserve {GEMINI_RESERVE})")
    if cmd == "check":
        worst = int(sys.argv[2])  # a task can use at most max_turns calls
        config = sys.argv[3] if len(sys.argv) > 3 else None
        if worst > left_nvidia or worst > left_ultra:
            print(
                f"quota: STOP. A task may use up to {worst} calls; left: NVIDIA {left_nvidia}, Ultra {left_ultra}.",
                file=sys.stderr,
            )
            return 1
        stop = None if config == "B" else gemini_check(today, worst)  # B is Lightning only
        if stop:
            print(stop, file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
