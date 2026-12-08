# 09: Fallback chain

**What to build:** A provider refusal never drops work below its floor. On an NVIDIA refusal the plugin backs off and retries NVIDIA for up to two minutes, then falls back to Gemini 3.5 Flash-Lite (the fallback model, ADR 0001), which counts as meeting an Ultra floor. Because Pi strips other models' thought signatures and Gemini then rejects the history with HTTP 400, the fallback adds the placeholder thought signature to unsigned tool calls; this and sub-task specs are the only places the plugin rewrites a request. A Lightning refusal falls back to Ultra if the band allows, otherwise waits. Never Lightning while any floor is Ultra. Gemini's thinking level is never changed. Each fallback writes a fallback record.

**Blocked by:** 04, 08

**Status:** ready-for-agent

- [ ] Core test: Ultra refused under an Ultra floor → retries, then Gemini; never Lightning
- [ ] Core test: Lightning refused with no floor → Ultra; with a band that excludes Ultra → wait
- [ ] Each fallback writes a fallback record with the reason and the model chosen
- [ ] Container check: a forced fallback from an NVIDIA history to Gemini is accepted (no HTTP 400) and the task continues
- [ ] The request rewrite happens only when the core issues a Gemini fallback
