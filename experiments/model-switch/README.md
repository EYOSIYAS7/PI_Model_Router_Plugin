# Model-switch experiment (throwaway)

Pi 1.8.0 extension plus scripts used for `docs/observations/2026-12-08-model-switch-experiment.md` (on `main`).
This is not the plugin.

- `switch-experiment.ts`: changes model or thinking level on a fixed schedule and logs, for each LLM call, the
  request knobs and the usage Pi recorded. Prompt text is hashed, never logged. Pick the schedule with
  `EXP_VARIANT=run2|run3`.
- `agent/`: Pi config dir (`models.json` for NVIDIA with `chat_template_kwargs.enable_thinking`, `settings.json`
  with a low compaction threshold).
- `make-workspace.sh`: a long `AGENTS.md` (a stable prefix over 3,000 tokens) and note files read one per turn.
- `run.sh <name>`: runs one Pi session in `node:22-slim` as the host user. Raw output goes to
  `~/Documents/week1/harbor-jobs/switch-exp/<name>/` and is never committed (NVIDIA trial terms §4.2).
- `summarize.py <exp.jsonl>`: prints the per-call table.

Runs: `./run.sh run1` (first schedule, since replaced), `./run.sh run2`, `EXP_VARIANT=run3 EXP_NOTES=9 ./run.sh run3`.
