# Observation: Harbor + Pi smoke test (2026-12-08)

Harbor 0.28.0, agent `pi`, task `hello-world/hello-world`, `--ak max_turns=10`, one trial each.
Pi version installed by Harbor in the task container: **1.8.0** (`agent_info.version`), latest at run time
(not pinned yet; pin it with `--ak version=1.8.0`).

| Model | Route | Result | LLM calls | Input tokens per call | cacheRead | Wall clock |
|---|---|---|---|---|---|---|
| nvidia/nemotron-3.5-lightning-30b-a3b | NVIDIA NIM, OpenAI-compatible | reward 1.0 | 3 | 1604, 1690, 1751 | 0, 0, 0 | 3 m 20 s |
| nvidia/nemotron-3-ultra-550b-a55b | NVIDIA NIM, OpenAI-compatible | reward 1.0 | 2 | 1604, 1700 | 0, 0 | 2 m 27 s |
| gemini-3.5-flash-lite (`-m gemini/…`) | Harbor maps provider `gemini` | failed before any call: Pi: `Unknown provider "gemini"` | 0 | – | – | 5 m 0 s |
| gemini-3.5-flash-lite (`-m openai/…`) | Gemini OpenAI-compatible endpoint | failed: HTTP 400 `Unknown name "store"` (Pi sends an OpenAI-only field) | 1 (rejected) | – | – | 7 m 11 s |

## Working NVIDIA invocation

```
harbor run -t <task> -a pi \
  -m openai/nvidia/<model-id> --base-url https://integrate.api.nvidia.com/v1 \
  --api-key-name NVIDIA_API_KEY --api-format openai_chat_completions --ak max_turns=<n>
```

## Findings

- Pi's starting context is about **1,600 input tokens** (system prompt + 4 tools + task). Small, consistent with
  the brief's note that Pi's starting context is a fraction of Claude Code's.
- Pi records per-call usage in its session JSONL (`agent/pi/sessions/*.jsonl`): `input`, `output`, `cacheRead`,
  `cacheWrite`, `reasoning`, and a `cost` block (0 here: Harbor's endpoint has no prices configured).
  Harbor's `result.json` sums it as `n_input_tokens`, `n_cache_tokens`, `n_output_tokens`.
- No cache reads on these short sessions (prefixes under about 1,750 tokens). The direct probe the same day saw
  Lightning cache 2,112 of 3,410 tokens, so caching may need a longer prefix (see 2026-12-08-nvidia-nim-probe.md).
- Most wall-clock time is container setup: Harbor installs nvm, Node 22 and Pi in every trial.
- **Gemini fix (same day, later run `smoke-gemini-native`):** a job config (`harbor run -c`) with
  `agents[0].model_name: google/gemini-3.5-flash-lite`, `skip_model_parsing: true` and
  `env: {GEMINI_API_KEY: "${GEMINI_API_KEY}"}` (Harbor resolves `${VAR}` from the host, so no key is written to
  any config file; checked: none in the saved `config.json`). Pi used its native `google` provider: 2 calls
  (input 1,355 and 1,437 tokens, cacheRead 0), wrote `hello.txt` correctly, normal stop.
  The trial still has no reward: **`VerifierTimeoutError` after 120 s**, i.e. Harbor's test step timed out after
  Pi had finished (total 8 m 8 s; the earlier NVIDIA trials verified fine). Treated as a slow-machine/network
  issue in the verifier, not a Gemini issue; give real runs a larger `--verifier-timeout-multiplier`.
- Snap Docker needed path workarounds; see `scripts/harbor-env.sh`.
