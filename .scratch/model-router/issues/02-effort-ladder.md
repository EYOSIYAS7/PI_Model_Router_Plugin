# 02: Effort ladder: thinking on/off

**What to build:** The ladder gets its four steps: Lightning·off < Lightning·on < Ultra·off < Ultra·on. Our own model entries for the two Nemotrons use the chat-template thinking format so that thinking on/off actually reaches NVIDIA (Pi's catalog sends nothing, and NVIDIA ignores `reasoning_effort`; see the model-switch observation). The policy prefers an effort change over a model switch whenever both stay inside the band, because an effort change keeps the NVIDIA cache. The rules engine moves to Lightning·off after the first successful edit and to Lightning·on on a weak signal (a failed command or turns without progress). Ultra·on stays the pinned model.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Core test: when advice and band allow both an effort change and a model switch to the same capability, the decision is the effort change, with the rule id recorded
- [ ] Core test: first successful edit → Lightning·off; a failed command or N turns without progress → Lightning·on
- [ ] Decision records show the thinking level chosen and the one Pi reports it sent
- [ ] Container check: with thinking off, the provider reports 0 reasoning tokens; with thinking on, more than 0
