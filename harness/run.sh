#!/usr/bin/env bash
# Run one configuration through Harbor on a list of SWE-rebench task ids, one task at a time.
#
#   harness/run.sh <A|B|Best> <task-id> [<task-id> ...]
#
#   A    = Pi pinned to Nemotron 3 Ultra, thinking on (what Copperline runs today)
#   B    = Pi pinned to Nemotron 3.5 Lightning, thinking on
#   Best = Pi with the routing plugin (plugin/), rules engine
#   Judge = the same plugin and policy with the judge engine (tuning tasks only)
#
# FORCE_FALLBACK_AFTER=<n> (container check for ticket 09 only): after call n the plugin falls back to
# Gemini as if NVIDIA had refused for two minutes. Use it with a TAG.
#
# Same Pi version, max_turns and rate limit (plugin/policy.yaml) for all three. Before each task
# the quota guard checks that a task of up to max_turns calls still fits the NVIDIA budget. A (task, configuration) pair that already has a
# result is skipped, so an interrupted run can be resumed by re-running the same command.
# After each untagged task, harness/collect.py copies its scores, per-call usage and router trace into
# runs/<id>/<config>.json and traces/<id>/; `python3 harness/results.py` then writes RESULTS.md.
# Raw Harbor output goes to $JOBS_DIR (default ~/Documents/week1/harbor-jobs), outside the repo:
# it holds NVIDIA transcripts, which are never committed (trial terms §4.2).
set -euo pipefail

PI_VERSION=1.8.0
MAX_TURNS="${MAX_TURNS:-60}"
DATASET="${DATASET:-swe-rebench/swe-rebench-leaderboard}"
JOBS_DIR="${JOBS_DIR:-$HOME/Documents/week1/harbor-jobs}"
ULTRA=nvidia/nemotron-3-ultra-550b-a55b
LIGHTNING=nvidia/nemotron-3.5-lightning-30b-a3b

config="${1:?usage: $0 <A|B|Best|Judge> <task-id>...}"; shift
case "$config" in
  A)    agent=harness.router_pi_agent:PinnedPi; model=$ULTRA ;;
  B)    agent=harness.router_pi_agent:PinnedPi; model=$LIGHTNING ;;
  Best) agent=harness.router_pi_agent:RouterPi; model=$ULTRA ;;
  Judge) agent=harness.router_pi_agent:JudgePi; model=$ULTRA ;;  # tuning only: shows the engines swap
  *) echo "unknown configuration: $config" >&2; exit 2 ;;
esac

repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"
. scripts/harbor-env.sh >/dev/null
set -a; . ./.env; set +a
export PYTHONPATH="$repo${PYTHONPATH:+:$PYTHONPATH}"

for task in "$@"; do
  job="$config-$task${TAG:+-$TAG}"  # TAG=<name> keeps a rerun (e.g. a new policy) apart from earlier runs
  # Done = a trial with a verifier reward. A trial that ended in an exception (setup timeout, 429)
  # is moved aside and run again.
  if ls "$JOBS_DIR/$job"/*/verifier/reward.txt >/dev/null 2>&1; then
    echo "skip $job (done)"; continue
  fi
  if [ -d "$JOBS_DIR/$job" ]; then mv "$JOBS_DIR/$job" "$JOBS_DIR/$job.failed-$(date +%s)"; fi
  # Quota guard: don't start a task that could take us past the NVIDIA budget or today's Gemini allowance (harness/quota.py).
  python3 harness/quota.py check "$MAX_TURNS" "$config" || { echo "stopping before $job: quota guard" >&2; exit 3; }
  echo "run  $job"
  # Harbor names dataset tasks "swe-rebench/<id>"; accept the id with or without that prefix.
  harbor run -d "$DATASET" -i "${DATASET%%/*}/${task#*/}" -a "$agent" \
    --ak max_turns="$MAX_TURNS" --ak version="$PI_VERSION" --ak reasoning_effort=medium \
    -m "openai/$model" --base-url https://integrate.api.nvidia.com/v1 \
    --api-key-name NVIDIA_API_KEY --api-format openai_chat_completions \
    --ae 'GEMINI_API_KEY=${GEMINI_API_KEY}' ${FORCE_FALLBACK_AFTER:+--ae ROUTER_FORCE_FALLBACK_AFTER=$FORCE_FALLBACK_AFTER} \
    --verifier-timeout-multiplier 3 --agent-setup-timeout-multiplier 3 \
    -o "$JOBS_DIR" --job-name "$job" || true
  python3 harness/quota.py record "$JOBS_DIR/$job"
  # The committable part (numbers, traces; never the transcript) into runs/ and traces/ for RESULTS.md.
  # A tagged run is an experiment: it stays in $JOBS_DIR only.
  if [ -z "${TAG:-}" ] && ls "$JOBS_DIR/$job"/*/result.json >/dev/null 2>&1; then
    python3 harness/collect.py "$JOBS_DIR/$job" --config "$config" --task "${task#*/}" || true
  fi
done
python3 harness/quota.py status
