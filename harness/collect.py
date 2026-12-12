"""Copy what may be committed from one Harbor job into runs/ and traces/ (tickets 12 and 13).

    python3 harness/collect.py <harbor-job-dir> [--config A|B|Best|Judge] [--task <id>] [--root <repo>]

Writes
  runs/<task-id>/<config>.json      reward, timings, Pi and plugin versions, and each LLM call's model,
                                    token usage, duration and thinking level: numbers only, no message
                                    text (the session file is a raw NVIDIA transcript and is never
                                    copied; trial terms 4.2)
  traces/<task-id>/<config>.jsonl   the router's trace, ending with an `outcome` record (reward and the
                                    ids of every decision record); every decision record also carries the
                                    task outcome (`taskOutcome`: reward, exception), so each record stands
                                    alone ("one JSONL record per decision ... and the task outcome").
                                    Plus traces/<task-id>/<config>.<sub>.jsonl for each sub-task's child
                                    trace

Model-written text is removed from the copied traces (scrub): a sub-task's spec (written by the parent
model) becomes each field's length in characters; the judge engine's reasons become empty and an
unparsable judge answer is not quoted. The rules engine's reasons are the plugin's own words and stay.

The configuration comes from the job name's prefix (A-, B-, Best-, Judge-) unless given; the task id
from Harbor's result.json. Re-running overwrites both files.
"""

import argparse
import json
import sys
from pathlib import Path

CONFIGS = ("A", "B", "Best", "Judge")
USAGE_KEYS = ("input", "output", "cacheRead", "cacheWrite", "reasoning")


def usage_of(u: dict) -> dict:
    return {k: int(u.get(k) or 0) for k in USAGE_KEYS}


def read_jsonl(path: Path) -> list[dict]:
    out = []
    for line in path.read_text().splitlines():
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return out


def session_calls(trial: Path) -> tuple[list[dict], list[dict], list[str]]:
    """Answered and failed calls of the main session, and the sub-task calls added with appendUsage."""
    calls, subtask_calls, files = [], [], []
    for f in sorted(trial.glob("agent/pi/sessions/*.jsonl")):
        files.append(f.name)
        for e in read_jsonl(f):
            m = e.get("message") or {}
            if e.get("type") == "message" and m.get("role") == "assistant" and m.get("usage"):
                calls.append(
                    {
                        "model": m.get("model"),
                        "provider": m.get("provider"),
                        "usage": usage_of(m["usage"]),
                        "durationMs": m.get("durationMs"),
                        "thinkingLevel": m.get("thinkingLevel"),
                        "stopReason": m.get("stopReason"),
                        "ts": m.get("timestamp"),
                    }
                )
            elif e.get("type") == "usage" and e.get("kind") == "subtask":
                subtask_calls.append(
                    {"subtask": e.get("note"), "model": e.get("model"), "provider": e.get("provider"), "usage": usage_of(e.get("usage") or {})}
                )
    return calls, subtask_calls, files


def _text_len(v) -> int:
    return len("\n".join(map(str, v)) if isinstance(v, list) else str(v if v is not None else ""))


def scrub(r):
    """A copy of a trace record with the text models wrote taken out (see the module docstring)."""
    if isinstance(r, list):
        return [scrub(x) for x in r]
    if not isinstance(r, dict):
        return r
    out = {}
    for k, v in r.items():
        if k == "spec" and isinstance(v, dict):
            out[k] = {f: _text_len(x) for f, x in v.items()}
        else:
            out[k] = scrub(v)
    if out.get("engine") == "judge":
        adv = out.get("advice")
        if isinstance(adv, dict) and "reasons" in adv:
            out["advice"] = {**adv, "reasons": []}
        if isinstance(out.get("error"), str) and out["error"].startswith("unparsable"):
            out["error"] = "unparsable (answer not copied)"
    return out


def seconds(span: dict | None) -> float | None:
    from datetime import datetime

    if not span or not span.get("started_at") or not span.get("finished_at"):
        return None
    a = datetime.fromisoformat(span["started_at"].replace("Z", "+00:00"))
    b = datetime.fromisoformat(span["finished_at"].replace("Z", "+00:00"))
    return round((b - a).total_seconds(), 3)


def collect(job: Path, root: Path, config: str | None = None, task: str | None = None) -> list[Path]:
    trials = sorted(p for p in job.iterdir() if p.is_dir() and (p / "result.json").exists())
    if not trials:
        raise SystemExit(f"{job}: no trial with a result.json")
    # The last trial with a reward (run.sh moves failed jobs aside; a job holds one trial).
    trial = trials[-1]
    res = json.loads((trial / "result.json").read_text())
    cfg = config or job.name.split("-", 1)[0]
    if cfg not in CONFIGS:
        raise SystemExit(f"{job.name}: configuration not in {CONFIGS}; pass --config")
    tid = task or (res.get("task_id") or {}).get("name") or res["task_name"].split("/")[-1]
    calls, subtask_calls, session_files = session_calls(trial)
    trace_file = trial / "agent" / "router" / "trace.jsonl"
    trace = read_jsonl(trace_file) if trace_file.exists() else []
    # The router's end-of-task receipt (cost split, cache hit rate, model mix, switches, breaches, pinned-to-A
    # estimate): numbers only, written by the plugin next to its trace.
    receipt_file = trial / "agent" / "router" / "receipt.json"
    receipt = scrub(json.loads(receipt_file.read_text())) if receipt_file.exists() else None
    loaded = next((r for r in trace if r.get("type") == "loaded"), {})
    kwargs = ((res.get("config") or {}).get("agent") or {}).get("kwargs") or {}
    reward = ((res.get("verifier_result") or {}).get("rewards") or {}).get("reward")
    run = {
        "task": tid,
        "config": cfg,
        "job": job.name,
        "trial": trial.name,
        "reward": reward,
        "exception": (res.get("exception_info") or {}).get("exception_type"),
        "agentSeconds": seconds(res.get("agent_execution")),
        "startedAt": (res.get("agent_execution") or {}).get("started_at"),
        "maxTurns": kwargs.get("max_turns"),
        "piVersion": kwargs.get("version") or (res.get("agent_info") or {}).get("version"),
        "model": (res.get("config") or {}).get("agent", {}).get("model_name"),
        "plugin": loaded.get("plugin"),
        "policyVersion": loaded.get("policyVersion"),
        "routing": loaded.get("routing"),
        "engine": loaded.get("engine"),
        "env": {k: v for k, v in ((res.get("config") or {}).get("agent") or {}).get("env", {}).items() if k.startswith("ROUTER_")},
        "calls": calls,
        "subtaskCalls": subtask_calls,
        "receipt": receipt,
        "sources": {
            "result": "result.json",
            "sessions": session_files,
            "trace": "agent/router/trace.jsonl" if trace else None,
            "receipt": "agent/router/receipt.json" if receipt is not None else None,
        },
    }
    out_run = root / "runs" / tid / f"{cfg}.json"
    out_run.parent.mkdir(parents=True, exist_ok=True)
    out_run.write_text(json.dumps(run, indent=1) + "\n")
    written = [out_run]
    if trace:
        decisions = [r["id"] for r in trace if r.get("type") == "decision"]
        outcome = {"type": "outcome", "task": tid, "config": cfg, "reward": reward, "exception": run["exception"], "decisions": decisions}
        stamp = {"task": tid, "config": cfg, "reward": reward, "exception": run["exception"]}
        stamped = [{**r, "taskOutcome": stamp} if r.get("type") == "decision" else r for r in trace]
        out_trace = root / "traces" / tid / f"{cfg}.jsonl"
        out_trace.parent.mkdir(parents=True, exist_ok=True)
        out_trace.write_text("".join(json.dumps(scrub(r)) + "\n" for r in [*stamped, outcome]))
        written.append(out_trace)
        for sub in sorted(trace_file.parent.glob("trace-subtask-*.jsonl")):
            sid = sub.stem.split("-subtask-")[-1]
            dst = out_trace.with_name(f"{cfg}.{sid}.jsonl")
            sub_trace = [{**r, "taskOutcome": stamp} if r.get("type") == "decision" else r for r in read_jsonl(sub)]
            dst.write_text("".join(json.dumps(scrub(r)) + "\n" for r in sub_trace))
            written.append(dst)
    return written


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("job", type=Path)
    ap.add_argument("--config")
    ap.add_argument("--task")
    ap.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    a = ap.parse_args()
    for p in collect(a.job.expanduser(), a.root, a.config, a.task):
        print(p)
    return 0


if __name__ == "__main__":
    sys.exit(main())
