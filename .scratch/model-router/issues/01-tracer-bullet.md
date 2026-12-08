# 01: Tracer bullet: plugin loads, decides, switches, records

**What to build:** The thinnest end-to-end router. An engineer installs the plugin into Pi 1.8.0 with one command. When a session starts, the plugin loads a minimal policy (version, allowed models, pinned model), writes a first trace record proving it was loaded, and applies the first decision before the first call. The rules engine's first phase runs: start on Ultra, and after the first successful edit, advise Lightning; the policy accepts the advice and the switch is applied with `setModel` at `turn_end` (ADR 0002), so it reaches the very next request. Every routed call produces a decision record (id, timestamp, policy version, engine inputs, advice, decision, rule id) and, after the call, the cached, uncached and output tokens Pi reported. The logic lives in a routing core with no Pi imports (input: policy text + event sequence; output: commands for Pi + trace records), and a thin Pi adapter maps Pi events to core events and core commands to Pi calls. This is the seam every later ticket tests through (spec, Testing Decisions).

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] One documented command installs the plugin into the pinned Pi version (1.8.0)
- [ ] The routing core is driven in tests only through its inputs (policy text, event sequence) and asserted only on its outputs (commands, trace records)
- [ ] Core test: an event sequence with a successful edit produces "Ultra" before it and "Lightning" from the next call on
- [ ] Trace records are JSONL, append-only, one file per task and configuration; the first record proves the plugin loaded
- [ ] Each decision record carries the reported usage of the call it decided
- [ ] One container smoke run on a short task (Pi never on the host): the trace shows the plugin loaded and a decided switch reaching the next request's model
- [ ] No raw NVIDIA transcripts are committed (trial terms §4.2); only the trace records
