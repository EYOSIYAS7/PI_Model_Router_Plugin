# 12: Harbor run script for A, B and Best

**What to build:** One command runs a configuration (A: Pi pinned to Ultra·on; B: Pi pinned to Lightning; Best: Pi with the plugin and the rules engine) through Harbor on a list of task ids. It runs task by task (A, B, Best per task), can resume after an interruption, backs off and retries on 429, retries the verifier on a verifier timeout rather than failing the task, uses the same `max_turns` for every configuration and the pinned Pi version, and writes the task's outcome as the final record of the Best trace. Harbor output goes to `runs/`; raw NVIDIA transcripts and patches are never committed, only scores, token usage, receipts and decision records.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] One documented command per configuration on a task-id list
- [ ] Interrupting and re-running skips completed (task, configuration) pairs
- [ ] A verifier timeout is retried and not counted as a task failure
- [ ] `max_turns` and the Pi version are identical across A, B and Best and recorded with each run
- [x] The Best trace ends with an outcome record pointing to its decision ids (2026-12-11: `harness/collect.py` appends it to the copied trace, every configuration)
- [ ] Nothing raw from NVIDIA lands in a committed path (checked by a test or a pre-commit rule)
