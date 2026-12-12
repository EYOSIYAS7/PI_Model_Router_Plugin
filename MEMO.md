# Memo: model routing for Pi

**To:** VP of Engineering, Copperline · **From:** the routing project · **Date:** 2026-12-12

## Recommendation

**Don't turn the router on for everyone yet. Let one team try it first, and decide after a bigger test of 30 or
more tasks.** The router looks promising: on our five test tasks it solved 2, while the strong model alone and
the cheap model alone each solved 1. But five tasks is too few to trust, and Google's servers were overloaded
during two of the strong model's runs, which made it stop early on exactly the two tasks the router won. So we
can't yet promise that the router saves money without losing quality.

## What routing saved and cost on these tasks

Five SWE-rebench tasks, one run each, list-price estimates (the runs cost us $0 on free tiers):

| | Tasks passed | Total cost | Cost per passed task | Median time per task |
|---|---|---|---|---|
| Strong model alone (Gemini 3.5 Flash-Lite) | 1 of 5 | $0.97 | $0.97 | 18 min |
| Cheap model alone (Nemotron 3.5 Lightning) | 1 of 5 | $0.19 | $0.19 | 4.5 min |
| **Router** | **2 of 5** | **$0.75** | **$0.38** | 9 min |

- **Against the cheap model**, the router cost 4x as much and solved one more task. On that task the cheap
  model got stuck reading code; the router noticed (15 calls without an edit) and handed it to the strong model,
  which finished it.
- **Against the strong model**, the router cost less in total, but this is not a clean saving. Two of the strong
  model's failures came from Google's servers refusing 45 of 75 and 23 of 32 requests ("high demand"), and a
  third from free-tier rate limits. On the one task the strong model solved cleanly, the router failed: the cheap
  model kept making edits that looked like progress but were wrong, so the router never stepped up in time.
- The router's own cost estimates came within 2% of what the providers reported, though that total hides
  errors that offset (details in `CLAIMS.md`).

## What an engineer will see

- Nothing in the chat changes. Pi works as usual; the model under it changes between calls.
- **`/route`** shows the last five decisions in plain words: which model, thinking on or off, which policy rule
  decided it, and what staying would have cost.
- **A receipt** at the end of every task: cost split, cache hit rate, how many calls went to each model,
  switches, any cost-ceiling breach, and an estimate of the same work on the strong model alone.
- **Sensitive paths** (`payments/`, `auth/` by default) always get the strong model, whatever the task text says.
- **When a provider refuses**, the task moves to the other model or, after two minutes, to a fallback model; it
  does not stop. The trace records every such move.

## How to turn it off

- **One session:** type `/route off` in Pi. Pi returns at once to the pinned model (the strong one) with no
  routing; `/route on` resumes.
- **A whole run or a whole team:** set `ROUTER_ROUTING=off` in the environment, or remove the plugin
  (`pi remove ./plugin`).
- If the policy file is missing or invalid, the router turns itself off and says so in the first trace line;
  it never runs on half a policy.

## Before a wider rollout

A pool served by one platform (two companies' models through one API) would avoid the free-tier outages and
rate limits that spoiled our strong-model baseline; the router needs a step-up signal for "edits succeed but
the fix is wrong"; and the switch-cost estimate should count a cache that is still warm. All three are in
`KNOWN_GAPS.md`.
