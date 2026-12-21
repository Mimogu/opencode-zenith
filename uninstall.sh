#!/usr/bin/env bash
set -euo pipefail

# Opencode Zenith Uninstaller for Linux
# Author: Mimogu

echo "=================================================="
echo "         Opencode Zenith Uninstaller (Linux)      "
echo "=================================================="

CONFIG_DIR="${HOME}/.config/opencode"

ask_yes_no() {
  local prompt="$1"
  local default="${2:-N}"
  local reply
  if [ -e /dev/tty ] && [ -r /dev/tty ]; then
    printf "  [?] %s [%s]: " "$prompt" "$default"
    read -r reply </dev/tty || reply="$default"
  else
    reply="$default"
  fi
  [[ "$reply" =~ ^[Yy]$ ]]
}

# 1. Stop and disable systemd user services
echo "[1/5] Stopping background services..."
if [ "${ZENITH_OFFLINE:-0}" != 1 ]; then
if command -v systemctl >/dev/null 2>&1; then
  for unit in opencode-stack-watch.service opencode-benchmark.timer opencode-benchmark.service opencode-sentinel.service omniroute.service; do
    if systemctl --user is-active --quiet "$unit" 2>/dev/null || systemctl --user is-enabled --quiet "$unit" 2>/dev/null; then
      echo "  [-] Stopping and disabling $unit..."
      systemctl --user stop "$unit" 2>/dev/null || true
      systemctl --user disable "$unit" 2>/dev/null || true
    fi
  done

  SYSTEMD_USER="${HOME}/.config/systemd/user"
  for unit in opencode-stack-watch.service opencode-benchmark.timer opencode-benchmark.service opencode-sentinel.service omniroute.service; do
    if [ -f "${SYSTEMD_USER}/${unit}" ]; then
      rm -f "${SYSTEMD_USER}/${unit}"
      echo "  [-] Removed ${SYSTEMD_USER}/${unit}"
    fi
  done
  systemctl --user daemon-reload 2>/dev/null || true
fi

# Do not kill unrelated processes by substring (including other installations).
fi

# 2. Remove helper scripts
echo "[2/5] Removing Zenith binaries..."
for name in browser-ctl opencode-loop undo-list zenith-cache zenith-cache-test zenith-usage zenith-doctor; do
  helper="$HOME/.local/bin/$name"
  if [ -L "$helper" ]; then
    [ "$(readlink -m "$helper")" = "$CONFIG_DIR/bin/$name" ] || continue
  else
    [ -f "$helper" ] || continue
    case "$name" in
      undo-list|zenith-*) continue ;;
      browser-ctl) grep -q '^"""browser-ctl: find the browsers installed' "$helper" || continue ;;
      opencode-loop) grep -q '^"""opencode-loop: manage recurring and autonomous loop tasks for OpenCode' "$helper" || continue ;;
    esac
  fi
  rm -f "$helper"
  echo "  [-] Removed $helper"
done
if [ -f "${HOME}/.local/bin/opencode-stack" ] && cmp -s "${HOME}/.local/bin/opencode-stack" "$(dirname "$0")/scripts/opencode-stack"; then
  rm -f "${HOME}/.local/bin/opencode-stack"
  echo "  [-] Removed ${HOME}/.local/bin/opencode-stack"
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
        python3 -c "
with open('${CONFIG_DIR}/free-models.env', 'r', encoding='utf-8') as f: lines = f.readlines()
with open('${CONFIG_DIR}/free-models.env', 'w', encoding='utf-8') as f:
    for line in lines:
        for k in ['NVIDIA_API_KEY', 'OPENROUTER_API_KEY', 'OMNIROUTE_API_KEY']:
            if line.startswith(f'{k}='): line = f'{k}=\n'
        f.write(line)
"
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
  if ollama list 2>/dev/null | grep -q "embeddinggemma"; then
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
