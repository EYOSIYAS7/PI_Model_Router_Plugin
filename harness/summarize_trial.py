"""Print one Harbor job's outcome and, for Best, its decision records (one line per routed call).

    python3 harness/summarize_trial.py ~/Documents/week1/harbor-jobs/<job-name>
"""

import json
import sys
from pathlib import Path

job = Path(sys.argv[1]).expanduser()
for trial in sorted(p for p in job.iterdir() if p.is_dir()):
    res_file = trial / "result.json"
    res = json.loads(res_file.read_text()) if res_file.exists() else {}
    vr = res.get("verifier_result") or {}
    ar = res.get("agent_result") or {}
    print(f"== {trial.name}")
    print(f"   reward={(vr.get('rewards') or {}).get('reward')}  exception={(res.get('exception_info') or {}).get('exception_type')}")
    print(
        f"   tokens: input={ar.get('n_input_tokens')} cached={ar.get('n_cache_tokens')} output={ar.get('n_output_tokens')}"
    )
    trace = trial / "agent" / "router" / "trace.jsonl"
    if not trace.exists():
        continue
    for line in trace.read_text().splitlines():
        r = json.loads(line)
        if r["type"] == "decision":
            u = r.get("usage") or {}
            dec = r["decision"]
            label = dec.get("step") or dec["model"].split("/")[-1]
            sent = (r.get("sent") or {}).get("thinking")
            change = "switch" if dec.get("switched") else "effort" if dec.get("effortChanged") else ""
            print(
                f"   {r['id']:>4} call {r['call']:>3}  {label:<30} rule={r['rule']:<15} {change:<6} "
                f"sent_thinking={str(sent):<5} applied={r['applied']}  "
                f"in={u.get('input')} cached={u.get('cacheRead')} out={u.get('output')} reasoning={u.get('reasoning')}"
            )
            est = r.get("estimates") or {}
            stay, sw = est.get("stay"), est.get("switch")
            extra = []
            if stay:
                extra.append(f"stay ${stay['usd']:.5f} (exp. cached {stay['expectedCached']}{', cold: ' + stay['cold'] if stay.get('cold') else ''})")
            if sw:
                extra.append(f"switch to {sw['model'].split('/')[-1]} ${sw['usd']:.5f}")
            if r.get("refused"):
                extra.append(f"REFUSED {r['refused']['step']} by {r['refused']['rule']}")
            if extra:
                print("            " + "; ".join(extra))
        else:
            print(f"   [{r['type']}] " + json.dumps({k: v for k, v in r.items() if k not in ('type',)})[:200])
