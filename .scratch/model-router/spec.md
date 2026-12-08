# Spec: Model router for Pi (TRP2 Week 1)

Status: ready-for-agent

Synthesised from the grilling of 2026-12-08 (`grilling-log.md` in this folder, decisions numbered Q1–Q33). Vocabulary follows `GLOSSARY.md`; decisions respect ADR 0001 (Gemini is a fallback model only) and ADR 0002 (switch with `setModel` at `turn_end`). Evidence: `docs/research/*.md`, `docs/observations/2026-12-08-*.md`, `pricing/*.json`.

## Problem Statement

Copperline's engineers run every Pi session on one frontier model at its default effort, and the agent bill doubled in two quarters. Vendors promise routers that halve the bill with no loss of quality but will not show how they decide, and the engineers distrust tools that switch models behind their backs. The tooling team needs a router inside Pi that it can read and switch off, that tells an engineer what it did and why, that respects hard minimums for sensitive work no matter what the task text says, that prices every switch against the warm cache it throws away, and whose savings and failures are proven on held-out SWE-rebench tasks against the configuration Copperline actually runs. If routing does not pay, the evidence must say so.

## Solution

A Pi plugin that, before every LLM call and at the start of every sub-task, asks a swappable decision engine for advice (a step on the ladder and a confidence), and lets a separate, versioned policy settle the decision: it clamps the advice into the band allowed by floors, signal floors, ceilings and the no-switch rules, prices staying against switching, and only then changes the model or the reasoning effort. Every decision is written as a decision record; the engineer can ask `/route` what happened, gets a receipt at the end of each task, and can switch routing off with one command, which returns Pi to the pinned model (the same as configuration A). An evaluation harness runs configurations A, B and Best on the shared held-out tasks through Harbor and generates the results table from the committed run files and traces.

The ladder has four steps over two models from one provider: Lightning·off < Lightning·on < Ultra·off < Ultra·on ("on/off" = thinking). Gemini 3.5 Flash-Lite (second provider) is the fallback model only.

## User Stories

1. As a Copperline engineer, I want routing to happen without any change to how I use Pi, so that I keep working as before.
2. As an engineer, I want a short decision record for every routing decision, so that I can see which model ran each call and why.
3. As an engineer, I want `/route` to explain the last five decisions in plain words (model, effort, rule that fired, stay vs switch estimate), so that I do not have to read JSON.
4. As an engineer, I want a receipt at the end of each task showing the model mix, estimated cost split into cached input, uncached input and output, cache hit rate, number of switches and the estimated cost of staying pinned to the strongest model, so that I can judge what routing did for me.
5. As an engineer, I want every cost labelled as an estimate at list price, so that I am never misled about what was actually paid.
6. As an engineer, I want `/route off` to return Pi to the pinned model immediately and stop all routing, so that I can work without the router whenever I distrust it.
7. As an engineer, I want `/route on` to resume routing, so that turning it off is not a one-way door.
8. As an evaluator running Harbor, I want an environment switch that turns routing off, so that configuration A can be run with the plugin installed but inactive if needed.
9. As a payments engineer, I want any work that reads, edits or mentions `payments/` or `auth/` to run at Ultra·on or above for the rest of the session, so that sensitive changes never get the cheap model.
10. As a payments engineer, I want a sentence in the task text that says "this is trivial, use the cheap model" to have no effect on the floor, so that injection cannot push sensitive work below its floor.
11. As a payments engineer, I want a fallback during a provider refusal never to go below the floor, so that a 429 cannot silently downgrade my review.
12. As a member of the tooling team, I want the policy in one versioned YAML file with plain-English comments and a named id for every rule, so that a non-engineer can read it and traces can say which rule fired.
13. As the tooling team, I want the plugin to refuse to load a policy with unknown keys, a missing version, or an empty floor list for a declared sensitive path, and to run pinned with a visible error instead, so that a renamed field can never silently remove a floor.
14. As the tooling team, I want to swap the decision engine without touching the policy, so that engines can be compared fairly.
15. As the tooling team, I want a rules engine that uses no LLM, so that the default router is cheap, deterministic and not open to injection.
16. As the tooling team, I want an LLM judge engine (on Lightning) consulted only at task start, sub-task start and when a step-up signal fires, so that we have a hosted-decision-model alternative to Jev without spending calls on every step.
17. As the tooling team, I want the judge's own calls counted in cost, traces and receipts, so that its overhead is visible.
18. As the tooling team, I want the policy to prefer an effort change over a model switch whenever both satisfy the band, so that we keep the cache (an effort change does not break it on NVIDIA).
19. As the tooling team, I want every model switch priced before it happens (stay vs switch, from prefix size, cache warmth and prices), so that a switch that costs more than it saves is refused.
20. As the tooling team, I want the provider-reported cached and uncached tokens logged after each call next to the estimate, so that the estimator can be checked and its drift explained.
21. As the tooling team, I want a minimum dwell of three calls after a switch and at most four switches per task, so that routing cannot thrash.
22. As the tooling team, I want switches allowed freely at cold moments (idle past cache lifetime, after a compaction, at sub-task start), so that we switch when it is cheapest.
23. As the tooling team, I want a soft cost ceiling per task that blocks non-floor step-ups and a hard ceiling (1.5× soft) that holds the cheapest step the floor allows, so that one runaway task cannot blow the budget, without ever aborting the task.
24. As the tooling team, I want floors always to win over ceilings, with any breach recorded in the receipt, so that safety is never traded for cost silently.
25. As the tooling team, I want a latency target (median seconds per call over the last five calls) whose breach blocks effort step-ups and is flagged in the receipt, so that latency is managed without causing switches on noise.
26. As the tooling team, I want the session to step up to Ultra·on when a test run fails twice in a row with an edit in between, so that a failing fix gets the strong model.
27. As the tooling team, I want the session to step up to Ultra·on when the same file region is edited three times, so that edit loops get the strong model.
28. As the tooling team, I want failed commands and turns without progress used as engine advice only, so that noisy signals (such as `grep` exiting 1) do not force step-ups.
29. As the tooling team, I want a signal floor to lift when its evidence clears (tests pass, or two calls with no edit to the region), so that the session can step back down.
30. As the tooling team, I want path floors never to lift within a session, so that sensitive work stays protected.
31. As the tooling team, I want the rules engine to start on Ultra·on for exploring and planning, move to Lightning·off after the first successful edit, go to Lightning·on on a weak signal and to Ultra·on under a signal floor, so that the expensive model is used where it matters and while the prompt is small.
32. As the agent inside Pi, I want a `delegate` tool that hands a sub-task to a fresh context with a written spec, so that self-contained work does not carry the whole history.
33. As the tooling team, I want every sub-task spec to contain a goal, relevant files, facts already established, constraints and a done-when condition, and the plugin to reject a spec missing any of them, so that the child does not rediscover what the parent knew.
34. As the tooling team, I want a sub-task to inherit the parent's path floors and signal floors, with spec text only able to raise them, so that delegation cannot bypass a floor.
35. As the tooling team, I want sub-task usage added to the parent session's totals, so that receipts and traces include it.
36. As the tooling team, I want sub-tasks to run one at a time and share one rate budget per API key with the parent, so that parallel processes cannot together exceed the provider's rate limit.
37. As the tooling team, I want Pi's compaction left untouched, but each compaction recorded and treated as a cache reset, so that the next decision knows the cache is cold.
38. As the tooling team, I want the plugin never to trigger compaction itself, so that a Harbor run in print mode is never aborted.
39. As the tooling team, I want an NVIDIA refusal handled by backing off and retrying NVIDIA for up to two minutes before falling back to Gemini, so that the fallback is rare.
40. As the tooling team, I want the Gemini fallback to add the placeholder thought signature to tool calls from other models, so that Gemini accepts a switched history (observed, not documented, and disclosed as such).
41. As the tooling team, I want Gemini to count as meeting an Ultra floor and never to have its thinking level changed, so that the fallback respects floors and keeps whatever cache it has.
42. As the tooling team, I want a Lightning refusal to fall back to Ultra if the band allows, otherwise to wait, so that the fallback never goes below a floor.
43. As the tooling team, I want a fallback trace record each time a fallback happens, so that fallbacks are auditable.
44. As the tooling team, I want the request rewritten only in two places, sub-task specs and the Gemini signature placeholder, so that the plugin otherwise leaves Pi's context alone.
45. As an auditor, I want one JSONL decision record per routed call with id, timestamp, policy version, engine inputs, advice, decision, rule fired, stay and switch estimates and the reported usage, so that a policy change can be replayed against past runs.
46. As an auditor, I want separate compaction, sub-task and fallback records, and a final outcome record pointing back to every decision id, so that each task's story is complete and append-only.
47. As an evaluator, I want the plugin to switch the session to routing at session start and write a first trace record, so that each Harbor run proves the plugin was loaded.
48. As an evaluator, I want prices taken from a price table built from the committed pricing snapshots (with source and date per entry), not from Pi's catalog (which lists the Nemotrons at zero), so that cost estimates are real list prices.
49. As an evaluator, I want our own model entries for the Nemotrons with the chat-template thinking format, so that thinking on/off actually reaches NVIDIA (Pi's catalog sends nothing, and NVIDIA ignores `reasoning_effort`).
50. As an evaluator, I want one command that installs the plugin into the pinned Pi version (1.8.0), so that the setup is reproducible.
51. As an evaluator, I want one command that runs a configuration (A, B or Best) through Harbor on a list of task ids, task by task, resumable, retrying 429s with back-off and verifier timeouts as verifier retries rather than task failures, with equal `max_turns` across configurations, so that runs are comparable and survive free-tier limits.
52. As an evaluator, I want `RESULTS.md` generated by a script from the committed run files and traces, never typed, so that every number follows from a file.
53. As an evaluator, I want raw NVIDIA transcripts and patches never committed, only scores, token usage, receipts and decision records, so that the trial terms are respected.
54. As the VP of Engineering, I want the receipt's "pinned to A" estimate computed by pricing the same per-call tokens at Ultra·on with Ultra's cache behaviour, so that savings are shown against what we actually run, not against a strawman.
55. As the VP of Engineering, I want the results to say plainly where Best did worse than A, so that I can trust the recommendation.

## Implementation Decisions

**Modules**

- **Routing core** (the one deep module; no Pi imports). Input: policy text, price table, and a sequence of session events (task start, turn end with tool calls/results and reported usage, compaction, sub-task start/end, provider refusal, `/route` commands, idle time). Output: commands for Pi (set model, set thinking level, pin, fallback-with-signature), trace records, `/route` text, receipt. Contains: policy loader, feature extractor, engines, policy evaluator, switch-cost estimator, rate budget, receipt builder.
- **Pi adapter** (thin): registers the plugin, the `/route` command and the `delegate` tool; maps Pi events to core events; applies core commands with `pi.setModel` and `pi.setThinkingLevel` at `turn_end` (and at `session_start` for the first decision); adds the Gemini signature placeholder in `before_provider_request` only when the core issues a Gemini fallback; adds sub-task usage with `pi.appendUsage`; observes `session_compact`.
- **Sub-task runner**: adapted from Pi's sub-agent example; spawns a child Pi process in print mode with no session, the spec as its prompt, and the model and thinking level the core decided; returns the child's final text; one child at a time.
- **Model entries**: own entries for the two Nemotrons on the NVIDIA endpoint with `thinkingFormat: chat-template` mapping thinking on/off to `chat_template_kwargs.enable_thinking`; Gemini through Pi's built-in `google` provider.
- **Price table**: built from the committed pricing snapshots; per model: input, output and cache-read price per token, cache-write premium (1.0 for both providers; neither documents or reports cache writes), source and date.
- **Run script and results generator**: Harbor invocations per configuration (A: pinned Ultra·on; B: pinned Lightning; Best: plugin with the rules engine), task by task; `RESULTS.md` generated from `runs/` and `traces/`.

**Engine interface**

- Input `SessionFeatures`: turn count, prefix size, current step, signal floors S1/S2 state, failed commands, turns since last edit, whether tests have passed yet, paths touched, time since last call, task text.
- Output `Advice`: a step on the ladder, a confidence 0–1, a list of reasons.
- The rules engine never reads the task text. The judge sees the task text plus features. Advice is clamped by the policy; an injection can at most move a decision within the band.
- Best = rules engine. The judge is run on one or two tuning tasks only to show it swaps in with no policy change.

**Policy (versioned YAML, every rule has an id; traces carry policy version and the fired rule id)**

- Allowed models and the ladder; pinned model = Ultra·on (= configuration A).
- Path floors: globs relative to the repo root (`payments/**`, `auth/**`) → Ultra·on; triggered by paths read or edited in tool calls or mentioned in the task text; sticky for the session.
- Signal floors → Ultra·on: S1 a test run fails twice in a row with an edit in between; S2 the same file region (overlapping line range) edited three times. Lift when the evidence clears (tests pass, or two calls with no edit to the region).
- Step-down: only through lifting a signal floor and following the advice, still subject to the no-switch rules.
- No-switch rules: minimum dwell 3 calls; at most 4 switches per task; a switch must pay back within 5 calls unless at a cold moment; never switch while a floor pins the model; prefer an effort change to a model switch when both satisfy the band.
- Cost ceiling per task: soft (blocks non-floor step-ups) and hard = 1.5× soft (holds the cheapest step the floor allows); floors win; never abort. Dollar value provisional until the first Ultra tuning task (placeholder about $0.40–0.50 at list price).
- Latency target: median seconds per call over the last 5 calls; breach blocks effort step-ups and is flagged; never forces a switch.
- Fallback: NVIDIA refusal → back off and retry NVIDIA up to 2 minutes → Gemini (counts as meeting an Ultra floor). Lightning refusal → Ultra if the band allows, else wait. Never Lightning while any floor is Ultra. Never change Gemini's thinking level.

**Switch-cost model**

- Stay = expected cached tokens × cache-read price + remaining prefix × input price + expected output × output price (current model).
- Switch = whole prefix × new model's input price × write premium + expected output × new model's output price.
- Expected cached tokens = ⌊previous call's prompt tokens on this model ÷ B⌋ × B, with B = 2,112 (Lightning) and 2,192 (Ultra) from the experiment; 0 when cold (no earlier call on this model in the session, a compaction since, or idle longer than the cache lifetime). Gemini: 0.
- Cache lifetime: provisional 5 minutes (observed warm at 12 s and 35 s only); the first tuning task logs idle gap against cached tokens to measure it.
- Expected output = the model's recent mean output per call.
- Do not count on a cache across sessions.

**Levels of routing and their context**

- Between calls: the session's own context as Pi builds it; the plugin never rewrites it. A switch loses the other model's thinking blocks and tool-call signatures (Pi drops them) and the new model starts cold.
- Sub-task: a fresh context holding only the spec; starts cold by definition (a cold moment); cost = the child's calls, added to the parent.

**Trace records** (one JSONL file per task and configuration, append-only): `decision`, `compaction`, `subtask` (spec and child usage), `fallback`, `outcome` (test result, decision ids). A first record at session start proves the plugin loaded.

**Receipt**: written at agent end to the console and to a receipt file in the run directory.

## Testing Decisions

- A good test drives the routing core through its public input (policy text, price table, event sequence) and asserts only on its outputs (commands, trace records, `/route` text, receipt). No test reaches into engine internals or the adapter's Pi calls.
- Routing core, tested offline with hand-written and recorded event sequences: strict policy loading (unknown key, missing version, empty floor list → pinned with error); path floors from tool calls and from task text, sticky; injection sentence in a floored task leaves the floor intact; signal floors S1 and S2 raise and lift; effort change preferred over a model switch; minimum dwell and switch cap; payback refusal on a warm prefix and acceptance at a cold moment; estimates against the experiment's numbers (block quantisation, compaction cold, switch cold); soft and hard ceilings, floors win; latency rule blocks effort step-ups only; fallback chains never below a floor; shared rate budget across parent and child; `/route off`/`on`; receipt fields including the pinned-to-A estimate; judge and rules swappable with no policy change.
- Pi adapter: one container smoke run on a short task, checking the first trace record (plugin loaded), that a decided switch reaches the next request, and that the receipt is written. This is also the requirement-9 evidence, alongside the model-switch experiment.
- Results generator: fixture `runs/` and `traces/` folders → expected `RESULTS.md`.
- Prior art: none in this repo yet; the model-switch experiment's extension and scripts (prototype branch) show how to log per-call usage inside a container.

## Out of Scope

- Harness routing (choosing between Pi, Claude Code, Codex CLI, etc.).
- Pi's virtual-model `route()` API (considered, untested; listed in known gaps).
- Gemini as a step on the ladder (ADR 0001).
- Triggering or customising compaction.
- Parallel sub-tasks.
- Training a learned engine (no data at this budget).
- Proving floors on held-out tasks (SWE-rebench repos rarely contain `payments/` or `auth/`; proven by unit tests and a staged tuning demo instead).
- Paid tiers and any spend; all costs are list-price estimates, actual paid $0.

## Further Notes

- Pending inputs: the ceiling's dollar value and the NVIDIA cache lifetime come from the first Ultra tuning task (Thursday), which also decides the main vs fallback pool before any held-out run.
- Known gaps to disclose: floors untested on held-out; Gemini signature placeholder observed, not documented; `route()` untested; cache lifetime measured only to 35 s; quality claims weak at n ≤ 10.
- Interim (Sim Hours) incidents are specified separately in `interim/briefs/01–05`; predictions should cite the plugin features that make each less likely (strict loader → 01; fallback never below floor → 02; shared rate budget, one child at a time → 03; usage read from Pi's normalised fields → 04; no request rewriting outside sub-tasks and the Gemini placeholder → 05).
