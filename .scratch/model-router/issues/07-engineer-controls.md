# 07: Engineer controls: /route, receipt, off switch

**What to build:** The engineer can see and stop the router. `/route` explains the last five decisions in plain words (model, effort, the rule that fired, the stay vs switch estimate). At the end of each task a receipt goes to the console and to a receipt file in the run directory: model mix, estimated cost split into cached input, uncached input and output, cache hit rate, number of switches, breaches, and the estimated cost of staying pinned to A (the same per-call token counts priced at Ultra·on with the Ultra block estimator), every cost labelled as a list-price estimate. `/route off` returns Pi to the pinned model at once and stops routing; `/route on` resumes; an environment switch does the same for Harbor runs.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] Core test: the `/route` text for a recorded event sequence names model, effort, rule and estimates for the last five decisions
- [ ] Core test: receipt figures follow from the decision records (cost split, cache hit rate, switches, pinned-to-A estimate)
- [ ] Core test: after `/route off`, every later call is on the pinned model and no routing decision is made until `/route on`
- [ ] The environment switch disables routing for a whole Harbor run
- [ ] Container check: the receipt file is written at the end of the smoke task
