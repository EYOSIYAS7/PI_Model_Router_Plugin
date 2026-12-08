# Observation: model switch, effort change and compaction inside one Pi session (2026-12-08)

Pi **1.8.0** in a `node:22-slim` container. A throwaway extension (branch `prototype/model-switch-experiment`,
folder `experiments/model-switch/`) changes the model or thinking level on a fixed schedule. For every LLM call
it logs the request knobs (prompt text hashed, not logged) and the usage Pi recorded (`input`, `cacheRead`,
`cacheWrite`, `reasoning`). Raw logs stay in `~/Documents/week1/harbor-jobs/switch-exp/` and are not committed
(NVIDIA trial terms §4.2).

## Method

- Workspace: a long `AGENTS.md` (about 3,700 tokens, so the stable prefix is about 5,300 tokens with Pi's own
  prompt) and note files of about 860 tokens each. The task: read the notes **one per response**, then write
  the code words to `answers.txt`. Each LLM call then appends roughly 900 tokens of history.
- Models: Lightning `nvidia/nemotron-3.5-lightning-30b-a3b` and Ultra `nvidia/nemotron-3-ultra-550b-a55b` through
  `models.json` (`openai-completions`, `https://integrate.api.nvidia.com/v1`); `google/gemini-3.5-flash-lite` through
  Pi's built-in `google` provider.
- Switches use `pi.setModel()` and `pi.setThinkingLevel()` inside the `turn_end` handler of call N, so they should
  take effect at call N+1. One late switch is made inside the `context` hook instead.
- In the tables, "in" is uncached input tokens and "cached" is `cacheRead`. `cacheWrite` was 0 on every call
  (neither provider reports it).
- Three runs. Run 1 tested a different schedule; its two failures shaped runs 2 and 3.

## Run 2 (main run: effort change, switch away and back, compaction)

| Call | Model | Event before the call | in | cached | Notes |
|---|---|---|---|---|---|
| 1 | Lightning | start | 1,181 | 4,224 | cache hit from run 1, 1 m 54 s earlier (see below) |
| 2 | Lightning | | 2,264 | 4,224 | |
| 3 | Lightning | | 1,218 | 6,336 | |
| 4 | Lightning | **thinking medium → off** (`enable_thinking: false` sent) | 2,189 | **6,336** | reasoning 0 |
| 5 | Lightning | | 1,025 | 8,448 | reasoning 0 |
| 6 | Lightning | **thinking off → medium** | 1,973 | **8,448** | reasoning back on |
| 7 | Lightning | | 2,931 | 8,448 | |
| 8 | **Ultra** | **setModel(Ultra)** at turn_end of 7 | **12,044** | **0** | request went to Ultra: switch effective at the next call |
| 9 | Ultra | | 4,233 | 8,768 | |
| 10 | Ultra | | 5,191 | 8,768 | |
| 11 | **Lightning** | **setModel(Lightning)**, 12 s after Lightning's last call | 4,672 | **10,560** | Lightning's cache was still warm |
| — | Lightning | **threshold compaction** at 16,145 context tokens (took 28 s) | 4,708 | 0 | summary call: own prompt, 3,141 output tokens (2,768 of them reasoning) |
| 12 | Lightning | first call after compaction | **8,728** | **0** | cache reset |
| 13 | Lightning | | 1,287 | 8,448 | warm again after one call |
| 14 | Lightning | | 2,294 | 8,448 | |
| 15 | Lightning | | 1,191 | 10,560 | |
| 16 | **Gemini** | **setModel(Gemini)** | – | – | **HTTP 400:** "Function call is missing a thought_signature in functionCall parts". Run ended. |

## Run 3 (Gemini switch with a fix, late switch)

| Call | Model | Event before the call | in | cached | Notes |
|---|---|---|---|---|---|
| 1 | Lightning | start, 1 m 31 s after run 2's last Lightning call | 5,407 | **0** | no hit across sessions this time |
| 2 | Lightning | | 2,203 | 4,224 | |
| 3 | Lightning | | 1,073 | 6,336 | |
| 4 | **Gemini** | setModel(Gemini) + placeholder signature on 3 unsigned `functionCall` parts | 8,085 | 0 | **accepted** |
| 5 | Gemini | | 2,931 | 6,089 | implicit cache hit on the free tier |
| 6 | Gemini | | 9,955 | **0** | hit not repeated |
| 7 | Gemini (!) | **setModel(Lightning) inside the `context` hook of call 7** | 2,773 | 8,117 | `ctx.model` already Lightning, but the request was built for and sent to Gemini |
| 8 | Lightning | (late switch takes effect here) | 5,906 | 6,336 | Lightning's cache from 35 s earlier was still warm for the pre-Gemini prefix |
| 9–12 | Lightning | | 1,641–2,793 | 10,560–12,672 | task finished, `answers.txt` correct (9/9) |

## Run 1 (first schedule; two problems)

- `pi.setThinkingLevel("high")` on Lightning changed **nothing on the wire**. Pi sends no reasoning field to
  `integrate.api.nvidia.com` unless `compat.thinkingFormat` is set, so the cache stayed warm for the trivial reason.
  A direct probe (4 curl calls) then showed that NVIDIA **ignores `reasoning_effort`** (low and high both gave
  about 1,025 reasoning tokens). It honours `chat_template_kwargs.enable_thinking` (false: 0 reasoning tokens;
  true: 1,198). Runs 2 and 3 use `"thinkingFormat": "chat-template"` and
  `"chatTemplateKwargs": {"enable_thinking": {"$var": "thinking.enabled"}}`.
- `ctx.compact()` called from `turn_end` **aborted the in-flight turn** (`stopReason: aborted`). Compaction then
  failed ("Nothing to compact (session too small)" under the default `keepRecentTokens` of 20,000), and in
  `--print` mode, which is what Harbor runs, **the session ended**. Run 2 relies on Pi's threshold compaction
  instead (`reserveTokens` 112,000, `keepRecentTokens` 3,000).
- Run 1 confirmed the switch to Ultra (cold, 5,702 uncached tokens; then 4,384 cached) and the warm return to
  Lightning.

## Findings

1. **A switch from `turn_end` takes effect at the next LLM call** (requirement 9): every scheduled `setModel`
   changed the very next request's `model` field and provider. A `setModel` made **inside the `context` hook**
   (after the turn started) is **one call late**: that request still goes to the old model. The plugin should
   decide at `turn_end` (or earlier), not in request-time hooks.
2. **An effort-only change keeps the NVIDIA cache.** Turning `enable_thinking` off and on again on Lightning left
   `cacheRead` unchanged (6,336 → 6,336; 8,448 → 8,448). Reasoning tokens dropped to 0 while thinking was off.
   That makes a thinking change a cheap step up or down. `reasoning_effort` itself does nothing on NVIDIA.
3. **A model switch starts cold on the new model, and the whole history is billed uncached** (Ultra call 8:
   12,044 tokens, 0 cached). Ultra caches from its second call (run 1: 4,384; run 2: 8,768), which corrects the
   earlier probe that saw no Ultra caching on one repeat. The new model is cold for two reasons:
   provider caches are per model, and Pi rewrites the history for a different model. Pi drops other models'
   thinking blocks and tool-call signatures (`transformMessages` in pi-ai, `api/transform-messages.js`: "Thinking
   from another model is dropped"; the hash of the first 3 messages changed on every switch and came back on
   return).
4. **Switching back finds the old model's cache still warm** after short excursions: 12 s (run 2) and 35 s
   (run 3). Lightning got 10,560 and 6,336 cached tokens on the first call back. Longer lifetimes were not measured.
   Across sessions the result was mixed: a hit after 1 m 54 s (run 1 → run 2) and a miss after 1 m 31 s
   (run 2 → run 3). This looks like replica routing, not expiry, so **do not count on a cache across sessions**.
5. **Caching is block-quantised.** Lightning's `cacheRead` is always a multiple of **2,112 tokens** (4,224,
   6,336, 8,448, 10,560, 12,672). Ultra's is a multiple of **2,192** (4,384, 8,768). The cached share lags the
   prompt by up to one block plus the newest turn, so with ~900 tokens added per call it is about 55–85% of
   input. Gemini's hits are not block-shaped (6,089; 8,117) and are intermittent (calls 5 and 7 hit, call 6 missed).
   This fits Google calling implicit caching "opportunistic"
   ([aistudio.google.com/docs/caching](https://aistudio.google.com/docs/caching)).
6. **Compaction resets the cache.** The first call after threshold compaction paid 8,728 uncached tokens, and
   the cache was warm again from the next call. The summary call is a separate prompt with no cache hit
   (4,708 in, 0 cached, 3,141 out, mostly reasoning). It took 28 s, and Pi charges it to the active model.
   **Never call `ctx.compact()` mid-run under Harbor**: it aborts the turn and the print-mode session exits.
7. **Switching an NVIDIA history to Gemini 3.5 Flash-Lite fails in Pi 1.8.0 without a fix.** Pi strips
   signatures from tool calls made by another model (`resolveThoughtSignature` in `api/google-shared.js` keeps
   only same-provider-and-model signatures), and Gemini rejects unsigned `functionCall` parts with HTTP 400.
   Adding `thoughtSignature: "skip_thought_signature_validator"` to each unsigned `functionCall` part in
   `before_provider_request` made Gemini accept the history, and the task completed. **Caveat:** this value came
   from memory of Google's earlier thought-signature docs. The current pages (`aistudio.google.com/docs/thinking`,
   `/docs/function-calling`, read 2026-12-08) do not show it, so it is observed to work, not documented.
   The reverse switch, Gemini → NVIDIA, needed no fix.
8. Gemini 3.5 Flash-Lite reported **0 reasoning tokens** at `thinkingLevel: MEDIUM` on these trivial steps.

## Switch-cost numbers for the plugin

Switch cost ≈ tokens the new model must read uncached × (its input price − its cache-read price), plus the same
penalty again when switching back if the old model's cache has expired. Ultra call 8 at list prices
($0.25 in / $0.10 cache read per M): 12,044 uncached tokens = $0.0030, against about $0.0017 had 8,768 of them
been cached. The penalty (cacheable tokens × $0.15/M on Ultra) grows linearly with context length: about $0.0013
per switch at 8.8K tokens, about $0.015 at 100K. An effort change costs nothing in cache terms (finding 2). A compaction costs one cold call plus
the summary call (finding 6).

## Calls used

NVIDIA: 34 Pi calls (run 1: 10, run 2: 16 including the compaction summary, run 3: 8), plus 4 curl probes. Gemini: 5 (one
rejected). OpenRouter: 0.
