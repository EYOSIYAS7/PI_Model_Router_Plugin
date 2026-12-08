# Model Router

A Pi plugin that chooses, call by call and sub-task by sub-task, which model and reasoning effort does the next piece of work for Copperline's engineers, under a policy they can read and switch off.

## Language

### Deciding

**Policy**:
The one versioned file of rules that has the final say on every routing choice: allowed models, floors, ceilings, the latency target, and the step-up, step-down and no-switch rules.
_Avoid_: config, settings, router rules

**Decision engine**:
A swappable component that looks at the session and offers advice; it never has the final say.
_Avoid_: router, classifier, judge (except for the LLM engine's own name)

**Advice**:
What a decision engine offers: a model, an effort and a confidence.
_Avoid_: suggestion, recommendation, decision

**Decision**:
The model and effort the policy settles on for the next call or sub-task, after clamping the advice.
_Avoid_: choice, route

**Band**:
The range of model-and-effort steps the policy allows at a given moment; advice outside it is clamped to its nearest edge.
_Avoid_: window, range

### Models and steps

**Ladder**:
The ordered steps from the cheapest to the strongest model, with reasoning effort as the steps within each model.
_Avoid_: tiers (as a list), hierarchy

**Step**:
One rung of the ladder: a model at a given reasoning effort.
_Avoid_: tier, level

**Fallback model**:
An allowed model used only when the decided model's provider refuses or fails; never chosen for its own merits, and never below the floor.
_Avoid_: backup, middle tier

**Switch**:
A change of model between two calls in one session. A change of effort alone is an effort change, not a switch.
_Avoid_: reroute, swap

### Limits

**Floor**:
The lowest step the policy allows for a session; nothing in the task text or the advice can go below it.
_Avoid_: minimum tier, guard

**Path floor**:
A floor raised because the work touches a sensitive path (such as `payments/` or `auth/`), by tool call or by mention in the task; it holds for the rest of the session.
_Avoid_: sensitive-path rule

**Signal floor**:
A floor raised by evidence from the run itself, such as repeated failing tests.
_Avoid_: escalation, auto-upgrade

**Soft ceiling**:
The cost per task at which step-ups not required by a floor stop.
_Avoid_: budget, cap

**Hard ceiling**:
The cost per task at which the session is held at the cheapest step the floor allows.
_Avoid_: kill limit, budget cap

**Latency target**:
The median seconds per call the policy aims for; breaching it blocks effort step-ups, never forces a switch.
_Avoid_: SLA, timeout

### Switching economics

**Minimum dwell**:
The number of calls a session must stay on a model after a switch before switching again.
_Avoid_: cooldown

**Payback horizon**:
The number of following calls over which a switch's extra cost must be recovered for the switch to be allowed.
_Avoid_: break-even window

**Cold moment**:
A point where the current model's cache is already lost (an idle gap past the cache lifetime, just after a compaction, or the start of a sub-task), so a switch costs no extra.
_Avoid_: reset point, free switch

### Levels of routing

**Sub-task**:
A piece of work handed by the main session to a fresh context, which receives a spec instead of the conversation history.
_Avoid_: sub-agent, child task, delegation

**Spec**:
The written hand-over a sub-task receives: its goal, the relevant files, the facts already established, its constraints and when it is done.
_Avoid_: brief, prompt, instructions

### Explanation

**Decision record**:
The short account of one decision: the advice, the rule that fired, the stay and switch estimates, and later the usage the provider reported.
_Avoid_: log line, trace entry

**Receipt**:
The end-of-task summary an engineer sees: model mix, estimated cost, cache hit rate, switches, and the estimated cost of staying pinned to the strongest model.
_Avoid_: report, summary, bill

**Pinned model**:
The single model Pi returns to when routing is switched off; the same model and effort as configuration A.
_Avoid_: default model, safe mode
