# Provider prompt caching: NVIDIA NIM hosted API and Gemini API

Retrieved 2026-12-08. Primary sources only (vendor docs, API references, pricing pages, and the docs of the
open-source engines NVIDIA names on its model cards). Anything not stated by a source is marked **UNVERIFIED**.

## Direct answers

| Question | NVIDIA NIM hosted (`integrate.api.nvidia.com`) | Gemini API (AI Studio), 3.5 / 3.1 Flash-Lite |
|---|---|---|
| Is prompt caching documented for this API? | **No.** The hosted API reference and both model reference pages say nothing about caching ([1], [2], [3]). Only the self-hosted NIM container docs describe KV cache reuse ([5]). | **Yes.** Implicit caching (automatic) and explicit context caching (`cachedContents`) ([10], [11]). Both model pages list "Context caching: Supported" ([13], [14]). |
| Cache lifetime | **UNVERIFIED** for the hosted API. Engine-level caching (vLLM) evicts LRU when memory is needed, with no TTL ([7]). | Implicit: best effort, "TTL of up to 24 hours in memory (RAM)", no guaranteed retention ([10]). Explicit: TTL defaults to 1 hour, "no minimum or maximum bounds" ([11]). |
| Cached-input price | Not published for the free trial endpoint. OpenRouter list prices (snapshot `pricing/openrouter-2026-12-08.json`): Lightning $0.03/M cached vs $0.06/M input; Ultra $0.10/M cached vs $0.25/M input ([16]). | 3.5 Flash-Lite: $0.03/M (input $0.30). 3.1 Flash-Lite: $0.025/M text/image/video, $0.05/M audio (input $0.25 / $0.50) ([12]). |
| Storage price | None documented. | $1.00 per 1M tokens per hour (Standard tier, both models) ([12]). It applies to explicit caches. Implicit caching has "no storage fees" ([10]). |
| Minimum prefix | None documented. Behaviour comes from the engine: only **full KV blocks** are cached ([7]); for hybrid Mamba models a hit can resume only at a block boundary ([8]). | Implicit: "at least 4,096 input tokens on Gemini 4 and Gemini 3 models" ([10]). Flash-Lite models are not in the per-model table, so 4,096 for them is inferred from the "Gemini 3" sentence. Explicit: "varies by model", no number given (**UNVERIFIED** for Flash-Lite) ([11]). |
| Usage field | API reference documents only `prompt_tokens`, `completion_tokens`, `total_tokens` ([2], [3]). We **observed** `usage.prompt_tokens_details.cached_tokens` and `usage.completion_tokens_details.reasoning_tokens` (undocumented). | Native: `usageMetadata.cachedContentTokenCount` (Python `usage_metadata.cached_content_token_count`), next to `promptTokenCount` ([11]). Interactions API: `usage.total_cached_tokens` ([10]). The OpenAI-compatible endpoint's cached-token field is **UNVERIFIED** ([15]). |
| Free tier | The trial endpoint is free; Lightning showed hits, Ultra did not (our probe). | "Context caching: Not available" on the free tier for both models ([12]). Whether free-tier requests still get implicit hits (with no discount) is **UNVERIFIED**. |
| Does changing reasoning / thinking settings break the cache? | **UNVERIFIED, likely yes, partly.** Reasoning modes are chat-template flags (`chat_template_kwargs: {enable_thinking, medium_effort}`); Ultra's `reasoning_effort` is translated into `chat_template_kwargs` ([3], [4]). They change the rendered prompt, so tokens from the first changed position on would miss. Where in the prompt the template puts them is not documented. | **Yes, fully.** "Changing `thinking_level` invalidates 100% of your cache", because `thinking_config` serializes first in the prefix ([11]). Thinking budgets are not mentioned. On the OpenAI-compatible endpoint, `reasoning_effort` maps 1:1 onto `thinking_level` for 3.1 Flash-Lite ([15]), so the same rule should apply (inferred). |

## NVIDIA NIM hosted API

### What the docs say

- The hosted API reference ([1]) and the per-model endpoint references for
  `nvidia/nemotron-3.5-lightning-30b-a3b` ([2]) and `nvidia/nemotron-3-ultra-550b-a55b` ([3]) do not mention
  prompt caching, prefix caching, cached tokens, pricing or rate limits. Their `Usage` schema lists only
  `completion_tokens`, `prompt_tokens` and `total_tokens`. The `prompt_tokens_details.cached_tokens` field we got back is
  therefore an undocumented extra, probably passed through from the serving engine's OpenAI-compatible server.
- Self-hosted NIM: older NIM for LLMs releases document "KV cache reuse (a.k.a. prefix caching)", enabled with
  `NIM_ENABLE_KV_CACHE_REUSE=1` ([5]). The current release (2.1.7) packages vLLM or SGLang and exposes prefix caching only
  as an engine flag, `--enable-prefix-caching` / `--no-enable-prefix-caching`, passed through to the engine ([6]).
  Neither describes the hosted endpoint.
- No cache price exists for the free trial. The trial is governed by the NVIDIA API Trial Terms of Service ([4]).

### Why Lightning cached 2,112 of 3,410 tokens and Ultra cached 0

NVIDIA does not explain either result. The engine docs make the following explanations likely. None is confirmed
for the hosted deployment.

1. **Both models are hybrid Mamba-2 / attention MoE models** ([3], [4]). In vLLM, prefix caching for hybrid models
   in the default `align` mode stores the Mamba state only "on the Mamba block grid", so a hit can resume only at a
   block boundary ([8]). vLLM also "only cache[s] full blocks" ([7]). The cached count is therefore always a multiple
   of the block size and can be well below the prompt length. 2,112 = 33 × 64 = 66 × 32 = 132 × 16, which fits
   block-granular caching. The block size the hosted Lightning deployment uses is **UNVERIFIED**. That a
   byte-identical repeat hit only 62%, not almost all of the prompt, suggests Mamba-state checkpoints are kept
   only at some boundaries (for example at the end of each chunked-prefill step, which `align` mode is tied to
   ([9])). This is an inference, not documented.
2. **Ultra: the model card's own TensorRT-LLM recipe sets `enable_block_reuse: false`** in `kv_cache_config`, while
   its vLLM recipe sets `--enable-prefix-caching` ([3]). If the hosted Ultra endpoint runs on TRT-LLM with that recipe,
   it would never report a cache hit. Which engine and config the hosted endpoint uses is **UNVERIFIED**. Ultra also
   runs MTP speculative decoding ([3]), which narrows which prefix-cache modes apply to hybrid models in vLLM ([8]).
3. One trial per model: the result for Ultra could also be routing to a different replica (each replica has its own
   KV cache). **UNVERIFIED**; the repeat-with-longer-prompt test in the observation note still stands.

## Gemini API (AI Studio)

`ai.google.dev/gemini-api/docs/*` now redirects (301) to `aistudio.google.com/docs/*`. The URLs below are the redirect targets.

### Implicit caching ([10], [11])

- On by default for "all Gemini 2.5 and newer models", with no setup and no storage fees.
- Minimum: "at least 4,096 input tokens on Gemini 4 and Gemini 3 models". The per-model table lists only Gemini 4,
  3.8 Flash, 3.6 Flash and 3.1 Pro Preview, **not the Flash-Lite models**.
- Discount: "up to 90% less on Gemini 3 and 2.5 models". The Flash-Lite list prices match exactly 90% ([12]).
- "opportunistic and offers no guaranteed retention window or cost savings"; best-effort TTL of up to 24 hours in RAM
  for Gemini 3 and earlier.
- "The first token that differs between two requests breaks the cache for everything after it." Put static content first.
- Cached tokens count 1:1 toward TPM limits and the context window.
- If a request uses an explicit cache, implicit caching does not apply to it ([11]).

### Explicit context caching ([11], [17])

- Supported on Gemini 3 and 2.5 through `generateContent`; not on Gemini 4.
- TTL defaults to 1 hour; set `ttl` or `expireTime`, update later with `PATCH`; "no minimum or maximum bounds on the TTL".
- Storage is billed for the TTL duration ("prorated storage billing"): $1.00 / 1M tokens / hour for both Flash-Lite
  models on the Standard tier ([12]).
- `CachedContent.model` is required and immutable: "Cached content can be only used with model it was created for" ([17]).
- Minimum token count "varies by model". No figure is given for Flash-Lite (**UNVERIFIED**).

### Usage fields ([10], [11])

- `generateContent`: `usageMetadata.cachedContentTokenCount`, `usageMetadata.promptTokenCount`.
- Interactions API: `usage.total_cached_tokens`, `usage.total_input_tokens`, `usage.total_thought_tokens`.
- `cachedContents` resources report `usageMetadata.totalTokenCount` ([17]).

### Thinking settings ([11], [15])

- "Changing `thinking_level` invalidates 100% of your cache"; keep one level per session or route different levels
  to separate workflows.
- Thinking budget is not mentioned. Reasoning cannot be turned off on Gemini 3 models ([15]).

## Switch-cost implications

Caches are per model on both providers. Gemini states it outright: an explicit cache is bound to one immutable
`model` ([17]), and implicit caching matches prompt prefixes, which in practice are per model. On NVIDIA the
KV cache lives inside each model's serving engine, so it cannot be shared across models. A model switch therefore
starts the new model **cold**. The first turn after a switch pays full input price on the whole context
(on Gemini Flash-Lite that is 10× the cached rate, on OpenRouter-priced Nemotron 2–2.5×), and the old model's
cache keeps cooling. Switching back within its lifetime (Gemini implicit: up to 24 h best effort; NVIDIA: until LRU
eviction) may still hit, but nothing guarantees it. Changing reasoning effort without changing the model is also a
switch as far as the cache goes on Gemini (100% invalidated), and probably at least a partial one on Nemotron
(UNVERIFIED). Two more things for the router: (a) on Gemini, prompts under 4,096 tokens never cache, so our 3,410-token
probe prompt would show no hits there; (b) on NVIDIA, hits are block-granular and Ultra may not cache at all, so its
switch cost is simply its uncached input price.

## Sources

1. NVIDIA API reference, LLM APIs: https://docs.api.nvidia.com/nim/reference/llm-apis
2. Nemotron 3.5 Lightning 30B-A3B endpoint reference: https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3-5-lightning-30b-a3b-infer
3. Nemotron 3 Ultra 550B-A55B model card and endpoint: https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3-ultra-550b-a55b , https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3-ultra-550b-a55b-infer
4. Nemotron 3.5 Lightning model card: https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3-5-lightning-30b-a3b
5. NIM for LLMs 1.13 KV cache reuse: https://docs.nvidia.com/nim/large-language-models/1.13.0/kv-cache-reuse.html
6. NIM for LLMs 2.1.7 advanced configuration / environment variables: https://docs.nvidia.com/nim/large-language-models/2.1.7/reference/advanced-configuration.md , https://docs.nvidia.com/nim/large-language-models/2.1.7/reference/environment-variables.md
7. vLLM prefix caching design: https://docs.vllm.ai/en/latest/design/prefix_caching.html
8. vLLM v0.30 automatic prefix caching (hybrid / Mamba): https://docs.vllm.ai/en/v0.30.0/features/automatic_prefix_caching/
9. vLLM cache config (`mamba_cache_mode`): https://docs.vllm.ai/en/latest/api/vllm/config/cache/
10. Gemini API context caching (Interactions view): https://aistudio.google.com/docs/caching
11. Gemini API context caching (GenerateContent view): https://aistudio.google.com/docs/caching?generate-content=true
12. Gemini API pricing: https://aistudio.google.com/docs/pricing
13. Gemini 3.5 Flash-Lite model page: https://aistudio.google.com/docs/models/gemini-3.5-flash-lite
14. Gemini 3.1 Flash-Lite model page: https://aistudio.google.com/docs/models/gemini-3.1-flash-lite
15. Gemini OpenAI compatibility: https://aistudio.google.com/docs/openai
16. OpenRouter models API (snapshot in `pricing/openrouter-2026-12-08.json`): https://openrouter.ai/api/v1/models
17. Gemini API reference, caching (`CachedContent`): https://aistudio.google.com/api-reference/caching
