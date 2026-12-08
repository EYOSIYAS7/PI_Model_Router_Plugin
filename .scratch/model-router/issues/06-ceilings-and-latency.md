# 06: Cost ceilings and latency target

**What to build:** A task cannot run away with the budget, and slow calls stop effort from climbing. At the soft cost ceiling per task, step-ups not required by a floor are blocked; at the hard ceiling (1.5× soft) the session is held at the cheapest step the floor allows. Floors always win over ceilings, the task is never aborted, and any breach is flagged for the receipt. The latency target is the median seconds per call over the last five calls; a breach blocks effort step-ups (never a model step-up a floor requires) and is flagged; latency never causes a switch on its own. The ceiling's dollar value stays a provisional policy value until ticket 14 measures it.

**Blocked by:** 02, 03

**Status:** ready-for-agent

- [ ] Core test: past the soft ceiling, an engine step-up is blocked (rule id recorded); a floor step-up still happens
- [ ] Core test: past the hard ceiling, the decision is the cheapest step the floor allows
- [ ] Core test: no ceiling path ends or aborts the task
- [ ] Core test: a latency breach blocks an effort step-up but not a signal-floor model step-up
- [ ] Breaches appear as flags available to the receipt
