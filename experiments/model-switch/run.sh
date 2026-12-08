#!/usr/bin/env bash
# Run one Pi 1.8.0 session in a node:22 container with switch-experiment.ts loaded.
# Usage: ./run.sh <run-name>      Output (raw logs, never committed): ~/Documents/week1/harbor-jobs/switch-exp/<run-name>/
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
. "$repo/scripts/harbor-env.sh"
base="$HOME/Documents/week1/harbor-jobs/switch-exp"
out="$base/$1"; mkdir -p "$out/logs" "$out/sessions" "$out/home" "$base/pi-install"
"$here/make-workspace.sh" "$out/ws"
cp -r "$here/agent" "$out/agent"; cp "$here/switch-experiment.ts" "$out/agent/"
set -a; . "$repo/.env"; set +a
n="${EXP_NOTES:-18}"
prompt="Read the files notes/01.txt to notes/$(printf %02d "$n").txt in order, exactly ONE file per response: each response must contain exactly one read tool call and nothing else, and you must wait for its result before reading the next file. Do not use bash to read files, and never read two files in one response. After reading all $n, write a file answers.txt with the $n code words, one per line in order, then reply DONE."
docker run --rm -i \
  --user "$(id -u):$(id -g)" -e HOME=/exp/home \
  -e NVIDIA_API_KEY -e GEMINI_API_KEY \
  -e EXP_VARIANT="${EXP_VARIANT:-run2}" -e PI_CODING_AGENT_DIR=/exp/agent -e EXP_LOG=/exp/logs/exp.jsonl -e npm_config_cache=/opt/pi/.npm \
  -v "$base/pi-install:/opt/pi" -v "$out:/exp" -w /exp/ws \
  -e PROMPT="$prompt" node:22-slim bash -c '
    set -e
    [ -x /opt/pi/node_modules/.bin/pi ] || npm install --prefix /opt/pi --no-audit --no-fund @earendil-works/pi-coding-agent@1.8.0 >/dev/null
    /opt/pi/node_modules/.bin/pi --version
    printf "%s" "$PROMPT" | /opt/pi/node_modules/.bin/pi --print --mode json --session-dir /exp/sessions \
      --model nvidia/nvidia/nemotron-3.5-lightning-30b-a3b --thinking medium \
      --extension /exp/agent/switch-experiment.ts > /exp/logs/pi.jsonl 2> /exp/logs/pi.stderr
  '
