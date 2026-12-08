# 08: Shared rate budget

**What to build:** All Pi processes in one run (the session and any sub-task) share one request budget per API key, so together they never exceed the provider's limit (NVIDIA: 40 rpm). The budget is a file-locked token bucket kept in the run directory. A 429 backs off and retries instead of failing the task.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Test: two processes drawing from the same bucket together stay within the configured rpm
- [ ] Test: a 429 leads to back-off and a retry, recorded in the trace, not a task failure
- [ ] The bucket survives a process exiting mid-minute (no lost or double-counted tokens beyond one request)
