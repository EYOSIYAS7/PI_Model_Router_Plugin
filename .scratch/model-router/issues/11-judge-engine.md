# 11: Judge engine (LLM on Lightning)

**What to build:** A second engine behind the same interface: it reads the task text and the session features and asks Lightning for advice (a step and a confidence). It is consulted only at task start, sub-task start and when a step-up signal fires, never on every call. Its own calls count in the cost, the traces and the receipt. Swapping it in changes nothing in the policy, and the policy still clamps its advice. The rules engine remains Best.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] Core test (judge stubbed): the same event sequence runs with either engine and the same policy; only advice differs
- [ ] Core test: an injected sentence that moves the judge's advice cannot take a floored session below its floor
- [ ] The judge is called only at the three decision points (counted in a test)
- [ ] The judge's token usage appears in the decision record and the receipt
