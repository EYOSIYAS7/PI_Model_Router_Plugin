# Predictions

For each incident: the probability that our own plugin causes it during this week's tuning runs (Thursday
2026-12-10) and held-out runs (Friday and Saturday). On Saturday these are scored against `FAILURES.md` with
a Brier score. **Frozen at the interim deadline, 2026-12-09 20:00 UTC; not edited after it.**

| Incident | Caused by (in the world) | p | It counts as happening if… |
|---|---|---|---|
| 01 Reviews on the small model | plugin | **0.05** | the plugin reads the policy, gets no floor value (a wrong key in the reader, or a default), shows no error, and floored work runs below Ultra. Not counted: the loader refusing a policy and running pinned with a visible error; that is the design working |
| 04 The meter says we spend a third more | provider | **0.07** | a receipt or decision record prices cached tokens as uncached because the cached count it read was 0 or missing while the provider did cache (shown by a second reading or the provider's own figure) |
| 06 Agent spend fell by half | a policy edit | **0.06** | a change **we** make to `policy.yaml` leaves a floor silently unapplied (a renamed or moved key, or a floor path that no longer matches), so floored work runs on Lightning with no error. Not counted: an edit the loader rejects loudly |

These are the three incidents admitted in Sim Hours and submitted on 2026-12-09. Three more failure modes
were written as briefs and get a number at the end ("Not submitted"), because they are worth tracking in
`FAILURES.md` on Saturday too.

## What the numbers rest on

**The state of the plugin on 2026-12-09.** It is designed, not built: a spec (`.scratch/model-router/spec.md`),
33 settled decisions (`.scratch/model-router/grilling-log.md`) and 14 tickets (13 `ready-for-agent`, one
`ready-for-human`), with no plugin code yet. So every number below is "the design prevents this, unless the code we write in the next
two days gets it wrong". For each incident the reasons name the feature that prevents it, and the test that
is meant to catch a mistake.

**How much routing actually runs.** Only configuration Best routes. A (pinned Ultra) and B (pinned Lightning)
run with routing off. That leaves at most 10 held-out tasks under Best plus a few tuning tasks, so the
plugin's exposure is small. SWE-rebench repositories rarely contain `payments/` or `auth/`, so path floors
will almost never fire on held-out tasks; they are proven by unit tests and one staged tuning demo instead
(grilling Q4).

### 01: floor read as 0 (p = 0.05)

- **Down:** the policy loader is strict. It refuses a policy with unknown keys, a missing `version`, or an empty
  floor list for a declared sensitive path, and Pi then runs pinned with a visible error (grilling Q24, spec
  story 13, ticket 04). A renamed key therefore fails loudly, not silently, which is the opposite of the
  incident. There is no policy service: the policy is one file we own.
- **Up:** the loader validates the file, but the code that later reads a floor is separate. A key name typed
  differently in the reader would pass validation and give "no floor", which is exactly this incident. We will
  edit `policy.yaml` on Thursday (the ceiling's dollar value is set after the first Ultra tuning task), so the
  trigger, a policy change, is certain to happen once.
- **Caught by:** the core tests "path floors from tool calls and from task text" and "injection sentence in a
  floored task leaves the floor intact" (spec, Testing Decisions) fail if the reader finds no floor.
- **Why not lower:** the floors barely run on held-out tasks, so a reader bug could slip past the runs and
  surface only in the staged demo.

### 04: cached tokens read as 0 (p = 0.07)

- **Up:** our receipts read Pi's `cacheRead`, which Pi fills from NVIDIA's `prompt_tokens_details.cached_tokens`.
  That field is **undocumented**: NVIDIA's API reference lists only `prompt_tokens`, `completion_tokens` and
  `total_tokens` (NIM probe, provider caching notes). NVIDIA can change it without notice, and we have no second
  source for cached counts. An identical repeat to Ultra once came back with 0 cached (NIM probe), and from our
  side we cannot tell "not cached" from "cached but not reported".
- **Down:** Pi is pinned at 1.8.0, so our end of the mapping will not move this week, and it worked on every call
  of the switch experiment. Each decision record logs the provider-reported cached tokens next to our own
  estimate (spec story 20), so a sudden 0 where the estimate expects a warm, block-sized hit shows as drift.
  Four days is a short window for an API change.

### 06: a policy edit silently drops a floor (p = 0.06)

- **Up:** the trigger is certain. We will edit `policy.yaml` on Thursday (the ceiling's dollar value is set after
  the first Ultra tuning task), and possibly again after tuning. Some mistakes pass validation: a floor path
  written as `payment/**` instead of `payments/**` is a valid glob that simply never matches, and the result is
  the same as this incident: floored work on Lightning, no error, a smaller bill.
- **Down:** the loader is strict (grilling Q24, spec story 13, ticket 04). A renamed or moved key is an unknown key,
  so the policy is refused and Pi runs pinned with a visible error, which does not count. The policy is one file
  we own; nobody else edits it, and every edit goes through git.
- **Caught by:** the floor tests run against the real `policy.yaml`, not a fixture, so a path that stops matching
  fails "path floors from tool calls and from task text". Every receipt names the rule that fired, so a floored
  task without a floor rule is visible in `/route`.
- **Why above 01:** 01 needs a bug in code we write once and test directly; 06 needs only a bad edit, and edits
  happen under time pressure on Thursday.

## The spread, in one line each

04 is highest of the three because it rests on a field nobody documents and nothing we control. 06 follows
because its trigger, a policy edit, is certain to happen, and a path typo gets past the loader. 01 is lowest
because it needs a reader bug in code we write once and test directly.

## Not submitted: other failure modes we track

03 (per-process budgets) was written and failed Sim Hours admission three times: nothing in the published
components can undo the fault during a run, so the reference fix cannot repair it (see `interim/SOURCES.md`,
section 3). 02 and 05 exist as briefs only. Their numbers, with the same "counts as" rules as in the briefs:

| Failure mode | p | It counts as happening if… |
|---|---|---|
| 03 Rate limited since lunch | **0.10** | requests from our own processes on one NVIDIA key together exceed the plan (40 rpm) because each process or run counts its own budget, and NVIDIA answers with 429s. Not counted: 429s while only one process sends |
| 02 Auth review fell through | **0.03** | a provider refusal during work under an Ultra floor makes the plugin send that work to Lightning. Gemini counts as meeting the floor |
| 05 Cache hit rate fell off a cliff | **0.04** | a change our plugin makes to the request makes the prompt prefix differ on every call, so the cache never warms again in that session. Not counted: one-call resets after a compaction or a model switch |

### 03: per-process budgets (p = 0.10, not submitted)

- **Down:** one file-locked token bucket per API key, shared by the session and its `delegate` children;
  children run one at a time (grilling Q25, spec story 36, ticket 08). The run script goes task by task.
- **Up:** the bucket lives **in the run directory**, and under Harbor every trial runs in its own container with
  its own run directory. If we run trials side by side to finish 30 runs (10 tasks × A, B, Best) before
  Saturday, each container gets its own bucket, which is the per-process budget of this incident. Calls
  outside Pi (curl probes from the dev machine, the judge engine on its tuning tasks) do not go through the
  bucket either. NVIDIA sends no rate-limit headers (NIM probe), so nothing warns us before the 429s.
- **Caught by:** ticket 08's test that two processes drawing from one bucket stay within the rpm. It runs in one
  directory, so it does not cover separate containers: that gap is why this is the highest number.

### 02: fallback under the floor (p = 0.03, not submitted)

- **Down:** it needs two rare things at once: a floor in force and an NVIDIA refusal that outlasts two minutes
  of back-off and retries. Floors rarely fire on held-out tasks (above). Harbor runs go task by task, inside the
  observed 40 rpm. The fallback chain never picks Lightning while any floor is Ultra, and Gemini counts as
  meeting the floor (ADR 0001, grilling Q23′, ticket 09).
- **Up:** the fallback path is the least exercised code in the plugin; the Gemini step depends on a placeholder
  thought signature that is observed, not documented (switch experiment, finding 7).
- **Caught by:** ticket 09's core test "Ultra refused under an Ultra floor → retries, then Gemini; never
  Lightning".

### 05: prefix changes on every call (p = 0.04, not submitted)

- **Down:** the plugin rewrites a request in only two places: sub-task specs (a fresh context, cold by design)
  and the Gemini placeholder signature, which is the same string on every call, so the prefix stays stable
  (spec story 44, grilling Q23′). Decision records and receipts go to files and the console, never into the
  prompt. The plugin never triggers compaction (spec story 38).
- **Up:** effort changes on our own Nemotron entries go through the chat template (`enable_thinking`). On
  Lightning an effort change kept the cache (switch experiment, finding 2); on Ultra it is untested. If Ultra's
  template puts the flag near the front, every Ultra effort change would reset the cache. That is a one-call
  reset, not this incident, unless a policy flipped Ultra's effort on most calls; the minimum dwell of three
  calls and the rules engine's single step from Ultra down to Lightning make that unlikely.
- **Certain but not counted:** compaction resets in long sessions (observed, finding 6) are the decoy of this
  incident, not the incident.
