import json,sys
for l in open(sys.argv[1]):
    r=json.loads(l); ev=r["ev"]; t=r["t"][11:19]
    if ev=="request":
        k={k:v for k,v in r["knobs"].items() if k not in ("stream","stream_options","model","max_tokens")}
        print(f'{t} REQ  c{r["call"]:>2} ctx={r["ctxModel"].split("/")[-1]} tl={r["thinkingLevel"]} pm={(r["payloadModel"] or "").split("/")[-1]} n={r["nMessages"]} chars={r["payloadChars"]} sys={r["hashSystem"][:6]} f3={r["hashFirst3"][:6]} {k}')
    elif ev=="response":
        u=r["usage"] or {}
        print(f'{t} RESP c{r["call"]:>2} {r["model"].split("/")[-1]} stop={r["stopReason"]} in={u.get("input")} cR={u.get("cacheRead")} cW={u.get("cacheWrite")} out={u.get("output")} reas={u.get("reasoning")} tools={r["toolCalls"]} think={r["hasThinking"]}')
    elif ev=="turn_end":
        print(f'{t}      turn_end c{r["call"]} ctx={r["contextTokens"]}')
    else:
        print(f'{t}     ', {k:v for k,v in r.items() if k!="t"})
