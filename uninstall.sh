#!/usr/bin/env bash
set -euo pipefail

# Opencode Zenith Uninstaller for Linux
# Author: Mimogu

echo "=================================================="
echo "         Opencode Zenith Uninstaller (Linux)      "
echo "=================================================="

CONFIG_DIR="${HOME}/.config/opencode"
AUTO_YES=0
for arg in "$@"; do
  case "$arg" in
    -y|--yes) AUTO_YES=1 ;;
  esac
done
[ "${ZENITH_YES:-0}" = "1" ] && AUTO_YES=1

ask_yes_no() {
  local prompt="$1"
  local default="${2:-N}"
  local reply
  if [ "$AUTO_YES" -eq 1 ]; then
    return 0
  fi
  if (exec </dev/tty) 2>/dev/null && (exec >/dev/tty) 2>/dev/null; then
    printf "  [?] %s [%s]: " "$prompt" "$default" >/dev/tty
    read -r reply </dev/tty || reply="$default"
  else
    reply="$default"
  fi
  [[ "$reply" =~ ^[Yy]$ ]]
}

# 1. Stop and disable systemd user services
echo "[1/5] Stopping background services..."
if [ "${ZENITH_OFFLINE:-0}" != 1 ]; then
if [ -x "${HOME}/.local/bin/opencode-stack" ]; then
  "${HOME}/.local/bin/opencode-stack" down >/dev/null 2>&1 || true
fi
if command -v systemctl >/dev/null 2>&1; then
  for unit in opencode-stack-watch.service opencode-benchmark.timer opencode-benchmark.service opencode-dream.timer opencode-dream.service opencode-evolve.timer opencode-evolve.service opencode-sentinel.service omniroute.service; do
    if systemctl --user is-active --quiet "$unit" 2>/dev/null || systemctl --user is-enabled --quiet "$unit" 2>/dev/null; then
      echo "  [-] Stopping and disabling $unit..."
      systemctl --user stop "$unit" 2>/dev/null || true
      systemctl --user disable "$unit" 2>/dev/null || true
    fi
  done

  SYSTEMD_USER="${HOME}/.config/systemd/user"
  for unit in opencode-stack-watch.service opencode-benchmark.timer opencode-benchmark.service opencode-dream.timer opencode-dream.service opencode-evolve.timer opencode-evolve.service opencode-sentinel.service omniroute.service; do
    if [ -f "${SYSTEMD_USER}/${unit}" ]; then
      rm -f "${SYSTEMD_USER}/${unit}"
      echo "  [-] Removed ${SYSTEMD_USER}/${unit}"
    fi
  done
  systemctl --user daemon-reload 2>/dev/null || true
fi

# Do not kill unrelated processes by substring (including other installations).
fi

# 2. Remove helper scripts & shared libraries
echo "[2/5] Removing Zenith binaries..."
for name in see doc-audit email-check oc-approve oc-lessons oc-skills undo-list zenith-cache zenith-cache-test zenith-doctor zenith-usage browser-ctl opencode-loop browser-tools; do
  helper="$HOME/.local/bin/$name"
  if [ -L "$helper" ]; then
    [ "$(readlink -m "$helper")" = "$CONFIG_DIR/bin/$name" ] || continue
  else
    [ -f "$helper" ] || continue
    case "$name" in
      browser-ctl) grep -q '^"""browser-ctl: find the browsers installed' "$helper" || continue ;;
      opencode-loop) grep -q '^"""opencode-loop: manage recurring and autonomous loop tasks for OpenCode' "$helper" || continue ;;
      browser-tools) grep -q '^"""browser-tools: exact tool cheat sheets for every browser MCP server' "$helper" || continue ;;
      *) continue ;;
    esac
  fi
  rm -f "$helper"
  echo "  [-] Removed $helper"
done

for name in opencode opencode-desktop; do
  wrapper="$HOME/.local/bin/$name"
  [ -f "$wrapper" ] && [ ! -L "$wrapper" ] || continue
  head -c 128 "$wrapper" | grep -Fxq '# Managed by OpenCode Zenith (uv_cwd guard + on-demand stack)' || continue
  rm -f "$wrapper"
  echo "  [-] Removed $wrapper (managed wrapper)"
done
for pair in \
  "zenith-dream:zenith_dream.py" \
  "zenith-loop:zenith_loop.py" \
  "zenith-race:zenith_race.py" \
  "zenith-evolve:zenith_evolve.py" \
  "zenith-swarm:zenith_swarm.py"; do
  name="${pair%%:*}"
  script="${pair#*:}"
  helper="$HOME/.local/bin/$name"
  if [ -L "$helper" ] && [ "$(readlink -m "$helper")" = "$CONFIG_DIR/scripts/$script" ]; then
    rm -f "$helper"
    echo "  [-] Removed $helper"
  fi
done
stack_bin="${HOME}/.local/bin/opencode-stack"
repo_stack="$(dirname "$0")/scripts/opencode-stack"
if [ -f "$stack_bin" ] && { { [ -f "$repo_stack" ] && cmp -s "$stack_bin" "$repo_stack"; } || grep -q '^# opencode-stack — run the OpenCode background stack' "$stack_bin" 2>/dev/null; }; then
  rm -f "$stack_bin"
  echo "  [-] Removed $stack_bin"
fi
for libf in "${HOME}/.local/lib/agy_keywords.py" "${HOME}/.local/lib/agy_memory_engine.py" "${HOME}/.local/lib/agy_recall.py"; do
  if [ -f "$libf" ] || [ -L "$libf" ]; then
    rm -f "$libf"
    echo "  [-] Removed $libf"
  fi
done
fish_env="${HOME}/.config/fish/conf.d/opencode-zenith-env.fish"
if [ -f "$fish_env" ]; then
  rm -f "$fish_env"
  echo "  [-] Removed $fish_env"
fi

# 3. Clean configuration folder
echo "[3/5] Cleaning OpenCode configuration..."
if [ -d "$CONFIG_DIR" ]; then
  if ask_yes_no "Delete the OpenCode Zenith configuration folder ($CONFIG_DIR)?" "n"; then
    rm -rf "$CONFIG_DIR"
    echo "  [✓] Configuration removed."
  else
    echo "  [i] Configuration preserved at $CONFIG_DIR."
    if [ -f "${CONFIG_DIR}/free-models.env" ]; then
      if ask_yes_no "Scrub saved API keys from ${CONFIG_DIR}/free-models.env?" "n"; then
        python3 - "$CONFIG_DIR" <<'PYEOF'
import os, sys
env_path = os.path.join(sys.argv[1], "free-models.env")
with open(env_path, "r", encoding="utf-8") as f:
    lines = f.readlines()
fd = os.open(env_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as f:
    for line in lines:
        stripped = line.lstrip()
        if stripped.startswith("export "):
            stripped = stripped[7:].lstrip()
        for k in ("NVIDIA_API_KEY", "OPENROUTER_API_KEY", "OMNIROUTE_API_KEY"):
            if stripped.startswith(f"{k}="):
                line = f"{k}=\n"
        f.write(line)
PYEOF
        echo "  [✓] Saved API keys cleared from free-models.env."
      fi
    fi
  fi
else
  echo "  [i] No configuration folder found at $CONFIG_DIR."
fi

# 4. Local Embedding AI cleanup (optional)
echo "[4/5] Checking local embedding models..."
if [ "${ZENITH_OFFLINE:-0}" != 1 ] && command -v ollama >/dev/null 2>&1; then
  if ollama list 2>/dev/null | awk '/embeddinggemma/ { found=1 } END { exit !found }'; then
    if ask_yes_no "Remove the local embedding model (embeddinggemma, ~620MB) to reclaim disk space?" "n"; then
      echo "  [-] Removing embeddinggemma model..."
      ollama rm embeddinggemma 2>/dev/null || true
      echo "  [✓] embeddinggemma removed."
    else
      echo "  [i] embeddinggemma model kept."
    fi
  else
    echo "  [i] No embeddinggemma model found in Ollama."
  fi
fi

# 5. Completion notice
echo "[5/5] Cleanup complete."
echo "The shared ~/.agent-vault and its backups are preserved."
echo ""
echo "=================================================="
echo "          Opencode Zenith Uninstalled             "
echo "=================================================="
echo "Base programs (Git, Python, Node, Bun, OpenCode CLI, OmniRoute, Ollama)"
echo "remain installed. If you wish to remove them completely:"
echo "  - CLI packages: npm uninstall -g @opencode/cli omniroute (or bun remove -g)"
echo "  - Ollama model: ollama rm embeddinggemma"
echo "  - Ollama service (Linux): sudo systemctl stop ollama && sudo rm /usr/local/bin/ollama"
