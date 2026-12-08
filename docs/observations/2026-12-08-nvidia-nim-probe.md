# Observation: NVIDIA NIM free endpoint probe (2026-12-08)

Endpoint: `https://integrate.api.nvidia.com/v1/chat/completions` (OpenAI-compatible), free trial key (`nvapi-…`).
Method: `curl` from the dev machine, not through Pi or Harbor. 6 requests in total.

## Rate limits

- No rate-limit headers in any response. Headers seen: `content-type`, `nvcf-reqid`, `nvcf-status: fulfilled`, `vary`, `x-request-id`.
- So the per-minute and per-day limits of the free endpoint are **not observable from the API**. They have to be found from NVIDIA's trial terms or by running into a 429.

## Usage reporting and prompt caching

Usage follows the OpenAI shape: `usage.prompt_tokens_details.cached_tokens` and `usage.completion_tokens_details.reasoning_tokens`.

Same 3,410-token prompt (long system prefix + short user turn) sent twice per model, about 2 s apart:

| Model | Call | prompt_tokens | cached_tokens |
|---|---|---|---|
| nvidia/nemotron-3-ultra-550b-a55b | 1 | 3410 | 0 |
| nvidia/nemotron-3-ultra-550b-a55b | 2 | 3410 | 0 |
| nvidia/nemotron-3.5-lightning-30b-a3b | 1 | 3410 | 0 |
| nvidia/nemotron-3.5-lightning-30b-a3b | 2 | 3410 | **2112** |

- Lightning's free endpoint caches a prefix: 2,112 of 3,410 tokens (62%) on the repeat, which suggests block-granular caching.
- Ultra's free endpoint reported **no cache hit** on an identical repeat. One trial only: it may not cache at all, or may need a longer prefix or a warm-up. To re-test with longer prompts and in Pi sessions.
- Both models emit reasoning tokens even for a one-word answer (Ultra 22, Lightning 116), billed as output.

## Account rate limit (seen in the build.nvidia.com account page, 2026-12-08)

- The account page states: "Your API Rate Limit: Up to 40 rpm". No daily cap is shown there.
- Combined with the trial terms (§1.4: credits deducted per use, amount not stated), the binding unknown is the
  trial's total credits, not a per-day limit. The API itself sends no rate-limit headers (see above), so a 429 is
  the only in-band signal.
