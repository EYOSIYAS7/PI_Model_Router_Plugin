# 08: Shared rate budget

**What to build:** All Pi processes in one run (the session and any sub-task) share one request budget per API key, so together they never exceed the provider's limit (NVIDIA: 40 rpm). The budget is a file-locked token bucket kept in the run directory. A 429 backs off and retries instead of failing the task.

**Blocked by:** 01

**Status:** done (offline; no real 429 seen yet)

- [x] Test: two processes drawing from the same bucket together stay within the configured rpm
- [x] Test: a 429 leads to back-off and a retry, recorded in the trace, not a task failure
- [x] The bucket survives a process exiting mid-minute (no lost or double-counted tokens beyond one request)

## Progress (2026-12-10, night)

Done offline: `plugin/test/rate.test.ts` (5 tests; 76 passing in all). The two-process test spawns two real
Node processes on one budget file (`test/fixtures/draw.ts`); it passed 6 runs out of 6.

- `src/core/rate-budget.ts` (core, no file access): the sliding one-minute window as a budget interface
  (`reserve`, `blockUntil`), an in-memory budget (the default, and what the tests use for the core), and the
  back-off schedule. `src/rate-file.ts`: the same window in a JSON file, under a lock file (exclusive create;
  a lock older than 2 s is taken as left by a dead process and broken); writes go to a temporary file and are
  renamed into place.
- The adapter uses `ROUTER_RATE_FILE`, default `rate-budget-nvidia.json` next to the trace (Harbor:
  `/logs/agent/router/`), and sets the variable for its own process so sub-task children (ticket 10) inherit it.
- 429: Pi's `after_provider_response` → core `provider_response`. A 429 writes a `rate_limited` record and
  blocks the budget for everyone until the back-off ends: Retry-After if the provider sends it (capped at
  60 s), else 10, 20, 40, then 60 s for 429s in a row. Pi's own retry (3 tries, 2/4/8 s) then waits in
  `before_provider_request` until the back-off ends; that wait is a `rate_wait` record with `backoffUntil`.
- A failed attempt (`turn_end` with stopReason `error`) is a `call_failed` record, not a call: the decision
  made for it stands for the retry, and call numbers, dwell and signals are unchanged.
- Receipt timing: Pi fires `agent_end` before it retries a failed run, so the adapter skips `agent_end`
  when the last assistant message is an error and writes the receipt at `agent_settled` instead (fired once
  no retry is left). Otherwise it still writes at `agent_end`, once per run.

Design decisions (say so if you disagree):

- **First come, first served:** a slot is never reserved ahead of one already reserved, so the reserved times
  stay in order and only the window ending at the new slot needs checking.
- **One budget per provider, not per key hash:** we have one NVIDIA key. Ticket 09 (Gemini) gets its own file
  and limit.
- **A slot reserved by a process that dies before sending is lost** for that minute (at most one request per
  process, as the ticket allows).
- **Bug fixed on the way:** every consult of the rules engine took a rate slot, though it makes no request, so
  Best runs used about twice the slots they needed (the 5 rate waits in the p070 run). Engines now say
  `callsLLM`; only the judge takes a slot.
- Not covered: retries inside the provider's SDK (below Pi's hooks), if Pi's OpenAI client does any. A real 429
  in a container run would show whether `after_provider_response` sees every one.
- No version bump (policy file unchanged).
