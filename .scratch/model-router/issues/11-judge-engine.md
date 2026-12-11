# 11: Judge engine (LLM on Lightning)

**What to build:** A second engine behind the same interface: it reads the task text and the session features and asks Lightning for advice (a step and a confidence). It is consulted only at task start, sub-task start and when a step-up signal fires, never on every call. Its own calls count in the cost, the traces and the receipt. Swapping it in changes nothing in the policy, and the policy still clamps its advice. The rules engine remains Best.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] Core test (judge stubbed): the same event sequence runs with either engine and the same policy; only advice differs
- [ ] Core test: an injected sentence that moves the judge's advice cannot take a floored session below its floor
- [ ] The judge is called only at the three decision points (counted in a test)
- [ ] The judge's token usage appears in the decision record and the receipt

## Progress (2026-12-10, before standup; built ahead of 03 at the user's request)

Built: `plugin/src/core/judge.ts` behind the shared async `Engine` interface (`advise`, `consultedAt`);
the adapter's `complete` calls Lightning directly (thinking off, 200 max tokens) when `ROUTER_ENGINE=judge`
(`harness/run.sh Judge <ids>`). Consulted at task start only. A failed or unparsable answer falls back to the
strongest step with the error recorded. Its call waits under the session rate limit, is written as an
`engine_call` record, its usage is in the decision record (`engineUsage`), and `harness/quota.py` counts it.

- [x] Core test (judge stubbed): same event sequence, either engine, same policy; only advice differs
- [x] Core test: injected sentence cannot take a floored session below its floor (`floors.test.ts`, ticket 04)
- [x] Judge called only at its decision points (counted in a test) — task start and step-up signals (05,
      `signals.test.ts`); sub-task start (10, `subtasks.test.ts`, 2026-12-11: on the spec text; a child does
      not ask it again for its first call)
- [~] Judge usage in the decision record — done; receipt waits for 07
- Revisit after 03: the judge's advice must go through the full policy band (dwell, payback, ceilings).
