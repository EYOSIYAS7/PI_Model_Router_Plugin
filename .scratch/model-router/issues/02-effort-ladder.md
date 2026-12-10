# 02: Effort ladder: thinking on/off

**What to build:** The ladder gets its four steps: Lightning·off < Lightning·on < Ultra·off < Ultra·on. Our own model entries for the two Nemotrons use the chat-template thinking format so that thinking on/off actually reaches NVIDIA (Pi's catalog sends nothing, and NVIDIA ignores `reasoning_effort`; see the model-switch observation). The policy prefers an effort change over a model switch whenever both stay inside the band, because an effort change keeps the NVIDIA cache. The rules engine moves to Lightning·off after the first successful edit and to Lightning·on on a weak signal (a failed command or turns without progress). Ultra·on stays the pinned model.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Core test: when advice and band allow both an effort change and a model switch to the same capability, the decision is the effort change, with the rule id recorded
- [ ] Core test: first successful edit → Lightning·off; a failed command or N turns without progress → Lightning·on
- [ ] Decision records show the thinking level chosen and the one Pi reports it sent
- [ ] Container check: with thinking off, the provider reports 0 reasoning tokens; with thinking on, more than 0

## Progress (2026-12-10)

Built in policy 0.3.0 (`ladder`, `pinned: ultra-on`, rules `start-strong`, `follow-advice`, `prefer-effort`
with `within_steps: 1`). "Same capability" is read as: the advised step is on the other model and a step on the
current model is within `within_steps` rungs of it. Thinking "on" = Pi's `medium` (what A runs).

- [x] Core test: effort change preferred over a model switch, rule `prefer-effort` recorded (`router.test.ts`)
- [x] Core test: first successful edit → Lightning·off; failed command or 3 calls without an edit → Lightning·on
- [x] Decision records show the chosen step/thinking and `sent.thinking` read from Pi's payload
- [x] Container check (`Best-networkx__networkx-7804-p030`): every Lightning·off call sent
      `enable_thinking: false` and reported 0 reasoning tokens; thinking-on calls 8–173. Effort changes kept the
      cache (6,336 cached across calls 6–11).
- Watch: a non-zero test run counts as a "failed command", so thinking flips often (that run: 4 effort changes,
  11 calls vs 6 under 0.1.0; n = 1).
