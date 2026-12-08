# Source this before running Harbor on this machine:  . scripts/harbor-env.sh
#
# Docker here is the snap package. Snap confinement gives Docker a private /tmp and blocks hidden
# folders in $HOME (~/.cache, ~/.local, ~/.docker), so Harbor's default paths fail with
# "no such file or directory" or "permission denied". These settings move every path Docker touches
# to non-hidden folders. One-time setup they rely on (done 2026-12-08):
#   - Harbor 0.28.0 installed with UV_TOOL_DIR=~/uv-tools UV_TOOL_BIN_DIR=~/uv-tools/bin
#   - ~/.cache/harbor is a symlink to ~/harbor-cache (Harbor hard-codes ~/.cache/harbor)
export PATH="$HOME/uv-tools/bin:$HOME/.local/bin:$PATH"
export TMPDIR="$HOME/harbor-tmp"
export DOCKER_CONFIG="$HOME/docker-config"
export PYTHONWARNINGS=ignore   # Harbor 0.28.0 emits a harmless SyntaxWarning on Python 3.14
mkdir -p "$TMPDIR" "$DOCKER_CONFIG"
