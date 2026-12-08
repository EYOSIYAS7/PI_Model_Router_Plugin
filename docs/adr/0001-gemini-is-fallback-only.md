# Gemini is a fallback model, not a step on the ladder

The pool has three models, but the ladder Best routes on is only Nemotron Lightning < Nemotron Ultra, with reasoning effort as the finer steps. Gemini 3.5 Flash-Lite is the second provider the pool needs, yet it costs more per token than Ultra ($0.30/$2.50 vs $0.25/$2.00 per M), we have no evidence it beats either Nemotron on SWE work, and on the free tier caching is listed as "not available" (Google pricing page, `pricing/gemini-2026-12-08.json`; `docs/research/provider-caching.md`); our experiment saw only intermittent implicit hits (`docs/observations/2026-12-08-model-switch-experiment.md`, finding 5). A Gemini step would be a price step up with no known quality step up and a cache we cannot count on. So Gemini is used only as the fallback model when NVIDIA refuses or fails, and a fallback never goes below the floor: if the floor is Ultra, the plugin waits and retries rather than dropping to Lightning.

## Considered Options

- Three-step ladder Lightning < Gemini < Ultra: rejected for the reasons above.
- Gemini as A (strongest): kept only as the Thursday fallback pool if NVIDIA credits run out (see `docs/agents/handoff-2026-12-08.md`).

## Update 2026-12-08 (experiment)

Switching an NVIDIA history to Gemini in Pi 1.8.0 fails with HTTP 400 ("Function call is missing a thought_signature") because Pi strips other models' signatures; a placeholder `thoughtSignature` added in `before_provider_request` made Gemini accept it, observed but not documented (`docs/observations/2026-12-08-model-switch-experiment.md`, finding 7). So the fallback first backs off and retries NVIDIA for up to 2 minutes, and only then goes to Gemini with the placeholder. Gemini counts as meeting an Ultra floor.
