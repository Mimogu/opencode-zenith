#!/usr/bin/env bash
set -euo pipefail

# Opencode Zenith Installer for Linux
# Author: Mimogu

echo "=================================================="
echo "          Opencode Zenith Setup (Linux)           "
echo "=================================================="

CONFIG_DIR="${HOME}/.config/opencode"
CLEANUP_TEMP=false
SCRIPT_DIR=""

cleanup_temp_dir() {
  if [ "$CLEANUP_TEMP" = true ] && [ -n "${SCRIPT_DIR:-}" ] && [ -d "$SCRIPT_DIR" ]; then
    rm -rf "$SCRIPT_DIR"
  fi
}
trap cleanup_temp_dir EXIT

if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

if [ -z "$SCRIPT_DIR" ] || [ ! -d "${SCRIPT_DIR}/config" ]; then
  echo "  [+] Fetching Opencode Zenith bundle..."
  TMP_DIR="$(mktemp -d -t opencode-zenith-XXXXXX)"
  if command -v git >/dev/null 2>&1; then
    git clone --depth=1 https://github.com/Mimogu/opencode-zenith.git "$TMP_DIR" >/dev/null 2>&1 || {
      curl -fsSL https://github.com/Mimogu/opencode-zenith/archive/refs/heads/main.tar.gz | tar -xz -C "$TMP_DIR" --strip-components=1
    }
  else
    curl -fsSL https://github.com/Mimogu/opencode-zenith/archive/refs/heads/main.tar.gz | tar -xz -C "$TMP_DIR" --strip-components=1
  fi
  SCRIPT_DIR="$TMP_DIR"
  CLEANUP_TEMP=true
fi

has_cmd() {
  command -v "$1" >/dev/null 2>&1
}

is_interactive() {
  [ "${ZENITH_NON_INTERACTIVE:-0}" != "1" ] && [ "${CI:-0}" != "1" ] && (exec </dev/tty) 2>/dev/null && (exec >/dev/tty) 2>/dev/null
}

# Ensure local user bin paths are available in PATH
mkdir -p "${HOME}/.local/bin" "${HOME}/.npm-global/bin"
export PATH="${HOME}/.local/bin:${HOME}/.npm-global/bin:${HOME}/.bun/bin:${HOME}/.opencode/bin:${PATH}"

for profile in "${HOME}/.bashrc" "${HOME}/.profile" "${HOME}/.zshrc"; do
  if [ -f "$profile" ] && ! grep -q "\.npm-global/bin" "$profile" 2>/dev/null; then
    echo 'export PATH="${HOME}/.local/bin:${HOME}/.npm-global/bin:${HOME}/.bun/bin:${HOME}/.opencode/bin:${PATH}"' >> "$profile"
  fi
done

# 1. Dependency Checks & Setup
if [ "${ZENITH_OFFLINE:-0}" != 1 ]; then
echo "[1/5] Checking prerequisites..."

# System packages Zenith needs. Fresh installs of Ubuntu, Debian, Fedora and Arch all lack git (and often
# unzip, pip, ripgrep, fd); the installer used to stop at "Missing git" there. Now it installs them with the
# system's package manager (sudo asks for the password on the terminal), and only stops if a required one is
# still missing afterwards, printing the exact command.
SUDO=""
if [ "$(id -u)" -ne 0 ] && has_cmd sudo; then SUDO="sudo"; fi
PKG_MGR=""
for m in apt-get dnf pacman zypper apk; do if has_cmd "$m"; then PKG_MGR="$m"; break; fi; done

pkg_names() {  # logical name -> package name for this package manager
  case "$PKG_MGR:$1" in
    apt-get:git|dnf:git|pacman:git|zypper:git|apk:git) echo git ;;
    pacman:python3) echo python ;;
    *:python3) echo python3 ;;
    apt-get:pip|dnf:pip|zypper:pip) echo python3-pip ;;
    pacman:pip) echo python-pip ;;
    apk:pip) echo py3-pip ;;
    *:unzip) echo unzip ;;
    apt-get:xz) echo xz-utils ;;
    *:xz) echo xz ;;
    *:ripgrep) echo ripgrep ;;
    apt-get:fd|dnf:fd) echo fd-find ;;
    *:fd) echo fd ;;
  esac
}
pkg_install() {
  [ -n "$PKG_MGR" ] || return 1
  local names=()
  for n in "$@"; do names+=("$(pkg_names "$n")"); done
  echo "  [+] Installing system packages with ${PKG_MGR}: ${names[*]}"
  [ -n "$SUDO" ] && echo "      (sudo may ask for your password)"
  case "$PKG_MGR" in
    apt-get) $SUDO env DEBIAN_FRONTEND=noninteractive apt-get update -qq || true
             $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${names[@]}" ;;
    dnf)     $SUDO dnf install -y -q "${names[@]}" ;;
    pacman)  $SUDO pacman -Sy --noconfirm --needed "${names[@]}" ;;
    zypper)  $SUDO zypper --non-interactive install "${names[@]}" ;;
    apk)     $SUDO apk add --no-cache "${names[@]}" ;;
  esac
}

missing=()
has_cmd git || missing+=(git)
has_cmd python3 || missing+=(python3 pip)
if has_cmd python3 && ! python3 -m pip --version >/dev/null 2>&1; then missing+=(pip); fi
has_cmd unzip || missing+=(unzip)
has_cmd xz || missing+=(xz)
has_cmd rg || missing+=(ripgrep)
{ has_cmd fd || has_cmd fdfind; } || missing+=(fd)
if [ ${#missing[@]} -gt 0 ]; then
  pkg_install "${missing[@]}" || echo "  [!] Could not install all system packages automatically."
  hash -r 2>/dev/null || true
fi
# Debian/Ubuntu name the fd binary fdfind
if ! has_cmd fd && has_cmd fdfind; then ln -sf "$(command -v fdfind)" "${HOME}/.local/bin/fd"; fi

for tool in git python3; do
  if has_cmd "$tool"; then
    echo "  [✓] $tool found"
  else
    echo "  [!] $tool is required and could not be installed automatically."
    if [ -n "$PKG_MGR" ]; then echo "      Install it, then run the installer again:  sudo ${PKG_MGR} install $(pkg_names "$tool")"
    else echo "      Install it with your system package manager, then run the installer again."; fi
    exit 1
  fi
done

# Check search tools (ripgrep / fd)
if has_cmd rg; then
  echo "  [✓] ripgrep (rg) found"
else
  echo "  [i] ripgrep (rg) not found. Highly recommended for code search (e.g. sudo apt install ripgrep / sudo pacman -S ripgrep)."
fi
if has_cmd fd || has_cmd fdfind; then
  echo "  [✓] fd found"
else
  echo "  [i] fd not found. Recommended for file discovery (e.g. sudo apt install fd-find / sudo pacman -S fd)."
fi

# Ensure graphify CLI is available for on-demand knowledge graph extraction
if ! has_cmd graphify; then
  echo "  [+] Installing Graphify CLI for on-demand codebase knowledge graphs..."
  python3 -m pip install -q --user --break-system-packages graphifyy 2>/dev/null || python3 -m pip install -q graphifyy 2>/dev/null || true
fi
if has_cmd graphify; then
  echo "  [✓] Graphify CLI ready (on-demand /graphify skill)."
fi

# Ensure npm doesn't fail with EACCES on root-owned /usr/local
if has_cmd npm; then
  NPM_PREFIX="$(npm config get prefix 2>/dev/null || true)"
  if [ "$NPM_PREFIX" = "/usr" ] || [ "$NPM_PREFIX" = "/usr/local" ]; then
    mkdir -p "${HOME}/.npm-global"
    npm config set prefix "${HOME}/.npm-global" 2>/dev/null || true
  fi
fi

# Node.js: OmniRoute starts with `#!/usr/bin/env node` and needs Node >=22.22.2 <23 or 24-26. Distro packages are
# too old (Ubuntu 24.04 / Debian 12: 18, Fedora 41: 22.21.1), and with only Bun the gateway fails with
# "node: No such file or directory". So the official Node 24 LTS goes into ~/.local (no root) when needed.
node_ok() {
  has_cmd node && node -e 'const [a,b,c]=process.versions.node.split(".").map(Number);process.exit((a===22&&(b>22||(b===22&&c>=2)))||(a>=24&&a<27)?0:1)' 2>/dev/null
}
install_node_local() {
  local arch dest base file
  case "$(uname -m)" in x86_64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) return 1 ;; esac
  base="https://nodejs.org/dist/latest-v24.x"
  file="$(curl -fsSL --connect-timeout 15 "$base/SHASUMS256.txt" | awk -v a="$arch" '!found && match($0, "node-v[0-9.]+-linux-" a "\\.tar\\.xz") { print substr($0, RSTART, RLENGTH); found=1 }')" || return 1
  [ -n "$file" ] || return 1
  dest="${HOME}/.local/share/zenith-node"
  mkdir -p "$dest"
  curl -fsSL --connect-timeout 15 "$base/$file" | tar -xJ -C "$dest" --strip-components=1 || return 1
  for b in node npm npx; do ln -sf "$dest/bin/$b" "${HOME}/.local/bin/$b"; done
  hash -r 2>/dev/null || true
  # global npm packages go to ~/.npm-global/bin (on PATH), not into the Node folder
  mkdir -p "${HOME}/.npm-global"; npm config set prefix "${HOME}/.npm-global" >/dev/null 2>&1 || true
}
if node_ok; then
  echo "  [✓] Node.js $(node --version) found"
else
  if has_cmd node; then echo "  [+] Node.js $(node --version) is too old for the OmniRoute gateway; installing Node.js 24 LTS into ~/.local ..."
  else echo "  [+] Node.js not found; installing Node.js 24 LTS into ~/.local ..."; fi
  if install_node_local && node_ok; then echo "  [✓] Node.js $(node --version) ready"
  else echo "  [!] Could not install Node.js automatically; the OmniRoute gateway needs it (https://nodejs.org)."; fi
fi

if ! has_cmd bun && ! has_cmd node; then
  echo "  [+] Node/Bun missing. Installing Bun..."
  curl -fsSL --connect-timeout 15 --max-time 120 https://bun.sh/install | bash
  export PATH="${HOME}/.bun/bin:${PATH}"
fi

# Check OpenCode version (ensure v2.x)
get_opencode_version() {
  if has_cmd opencode; then
    local v
    v="$(opencode --version 2>/dev/null | head -n 1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' || true)"
    echo "$v"
  fi
}

# Bun blocks packages' install scripts by default; @opencode/cli's postinstall fetches the real program, so
# without this `opencode` only prints "postinstall script was not run" (2026-11-26, fresh Ubuntu/Debian/Arch).
# Global npm install that shows its progress. These downloads are big (OpenCode ~100 MB, OmniRoute more) and took
# 12-13 minutes on a slow link in tests; with output hidden the installer looked frozen and people cancelled it.
npm_global() {
  echo "      (downloading $* - this can take several minutes on a slow connection; progress below)"
  npm install -g --no-fund --no-audit "$@"
}
bun_trust() { has_cmd bun && (cd "$HOME" && bun pm -g trust "$@" >/dev/null 2>&1) || true; }
oc_works() { [ -n "$(get_opencode_version)" ]; }
OC_VER="$(get_opencode_version)"
OC_MAJOR="${OC_VER%%.*}"

if [ -z "$OC_VER" ] || [ "${OC_MAJOR:-0}" -lt 2 ]; then
  if [ -n "$OC_VER" ]; then
    echo "  [!] Found outdated OpenCode $OC_VER. OpenCode Zenith requires OpenCode 2.x."
  fi
  echo "  [+] Installing/upgrading to OpenCode 2 (@opencode/cli)..."
  if has_cmd npm; then
    npm_global @opencode/cli || curl -fsSL https://opencode.ai/install | bash
  elif has_cmd bun; then
    { bun install -g @opencode/cli && bun_trust @opencode/cli; } || curl -fsSL https://opencode.ai/install | bash
  else
    curl -fsSL https://opencode.ai/install | bash
  fi
  export PATH="${HOME}/.local/bin:${HOME}/.npm-global/bin:${HOME}/.bun/bin:${HOME}/.opencode/bin:${PATH}"
  hash -r 2>/dev/null || true
  if ! oc_works; then
    echo "  [!] OpenCode did not start after installing; trying another install method..."
    if has_cmd npm; then npm_global @opencode/cli || true; fi
    hash -r 2>/dev/null || true
    oc_works || curl -fsSL https://opencode.ai/install | bash || true
    export PATH="${HOME}/.opencode/bin:${PATH}"; hash -r 2>/dev/null || true
  fi
  OC_VER="$(get_opencode_version)"
  if oc_works; then
    echo "  [✓] OpenCode ${OC_VER} ready."
  else
    echo "  [!] OpenCode is installed but does not start. Run 'opencode --version' to see why, or install it from https://opencode.ai"
  fi
else
  # Zenith is tested on this OpenCode version; older 2.x installs are brought up to it
  OC_TESTED="2.6.7"
  if [ "$OC_VER" != "$OC_TESTED" ] && [ "$(printf '%s\n%s\n' "$OC_VER" "$OC_TESTED" | sort -V | head -n 1)" = "$OC_VER" ]; then
    OC_PATH="$(readlink -f "$(command -v opencode)" 2>/dev/null || command -v opencode)"
    if [[ "$OC_PATH" == /usr/* || "$OC_PATH" == /opt/* ]]; then
      # a system package: a second copy from npm would shadow it, so the package manager updates it
      echo "  [!] OpenCode $OC_VER is older than $OC_TESTED, the version Zenith is tested on."
      echo "      It came from your system package manager: update it there (e.g. 'sudo pacman -Syu', 'paru -Syu' or 'sudo apt upgrade')."
    else
      echo "  [+] Updating OpenCode $OC_VER -> latest (Zenith is tested on $OC_TESTED)..."
      if has_cmd bun && [[ "$OC_PATH" == *"/.bun/"* ]]; then
        bun install -g @opencode/cli@latest && bun_trust @opencode/cli || true
      elif has_cmd npm && [[ "$OC_PATH" == *node_modules* || "$OC_PATH" == *npm* ]]; then
        npm_global @opencode/cli@latest || true
      else
        curl -fsSL https://opencode.ai/install | bash || true
      fi
      OC_VER="$(get_opencode_version)"
      echo "  [✓] OpenCode ${OC_VER} ready."
    fi
  else
    echo "  [✓] OpenCode $OC_VER found."
  fi
fi

# OmniRoute gateway
if ! has_cmd omniroute; then
  echo "  [+] Installing OmniRoute gateway..."
  if has_cmd npm; then
    npm_global omniroute || true
  elif has_cmd bun; then
    bun install -g omniroute && bun_trust omniroute onnxruntime-node || true
  fi
fi
if has_cmd omniroute; then
  echo "  [✓] OmniRoute gateway ready."
else
  echo "  [i] OmniRoute gateway not installed (optional; install anytime via 'npm install -g omniroute')."
fi

fi
# 2. Backup existing configuration
echo "[2/5] Deploying Zenith configuration..."
if [ -L "$CONFIG_DIR" ] || [ -L "$CONFIG_DIR/skills" ] || [ -L "$CONFIG_DIR/bin" ] || [ -L "$CONFIG_DIR/bin/browser-ctl" ]; then
  echo "  [!] Resolve the symlink at $CONFIG_DIR/bin or bin/browser-ctl before installing." >&2
  exit 1
fi
# only a real setup counts: running `opencode --version` above already creates an empty config folder, which made
# every fresh install report "Existing config found" and back it up
if [ -f "$CONFIG_DIR/opencode.json" ] || [ -f "$CONFIG_DIR/opencode.jsonc" ] || [ -f "$CONFIG_DIR/AGENTS.md" ] || [ -f "$CONFIG_DIR/bin/opencode-loop" ] || [ -d "$CONFIG_DIR/skills" ]; then
  BACKUP_DIR="${CONFIG_DIR}.bak.$(date +%Y%m%d%H%M%S)"
  echo "  [!] Existing config found at $CONFIG_DIR"
  echo "  [+] Creating backup at $BACKUP_DIR"
  cp -a "$CONFIG_DIR" "$BACKUP_DIR"
  chmod 600 "$BACKUP_DIR/free-models.env" 2>/dev/null || true
  # A bundled skill replaces a same-named skill symlink; other links (npm .bin, the user's own skills) stay
  for bundled in "${SCRIPT_DIR}/config/skills/"*/; do
    link="${CONFIG_DIR}/skills/$(basename "$bundled")"
    if [ -L "$link" ]; then rm -f "$link"; fi
  done
fi

mkdir -p "$CONFIG_DIR/skills" "$CONFIG_DIR/state"
python3 "${SCRIPT_DIR}/config/deploy_bundle.py" "$CONFIG_DIR"
ZENITH_CFG_FRESH=0
if [ ! -e "$CONFIG_DIR/zenith-config.json" ]; then
  cp "$CONFIG_DIR/zenith-config.example.json" "$CONFIG_DIR/zenith-config.json"
  ZENITH_CFG_FRESH=1
fi
rm -rf "${CONFIG_DIR}/__pycache__" "${CONFIG_DIR}/tests/__pycache__"
# Retire the Python scheduler and browser sheet generator, not user-owned namesakes.
for name in opencode-loop browser-tools; do
  bundled="$CONFIG_DIR/bin/$name"
  for helper in "$HOME/.local/bin/$name" "$bundled"; do
    [ ! -L "${helper%/*}" ] || continue
    if [ -L "$helper" ]; then
      [ "$helper" != "$bundled" ] && [ "$(readlink -m "$helper")" = "$bundled" ] || continue
    else
      [ -f "$helper" ] || continue
      case "$name" in
        opencode-loop) grep -q '^"""opencode-loop: manage recurring and autonomous loop tasks for OpenCode' "$helper" || continue ;;
        browser-tools) grep -q '^"""browser-tools: exact tool cheat sheets for every browser MCP server' "$helper" || continue ;;
      esac
    fi
    rm -f "$helper"
    echo "  [i] Removed retired helper: $helper"
  done
done
# Skills Zenith removed (config/retired-skills.txt): delete the old copies; a symlink to the user's own copy stays
if [ -f "${SCRIPT_DIR}/config/retired-skills.txt" ]; then
  sed -e 's/#.*//' "${SCRIPT_DIR}/config/retired-skills.txt" | while read -r retired || [ -n "$retired" ]; do
    [[ "$retired" =~ ^[a-zA-Z0-9_-]+$ ]] || continue
    [ ! -L "$CONFIG_DIR/skills" ] || continue
    target="${CONFIG_DIR}/skills/${retired}"
    if [ -d "$target" ] && [ ! -L "$target" ]; then rm -rf "$target" && echo "  [i] Removed retired skill: ${retired}"; fi
  done
fi

# Progressive-disclosure skill vault (~/.agent-vault/):
# Keep only the 8 universal core skills auto-loaded in ~/.config/opencode/skills/
# and store all domain skills in ~/.agent-vault/skills/<domain>/ indexed by INDEX.md.
python3 "$CONFIG_DIR/vault_sync.py" "$CONFIG_DIR" "${SCRIPT_DIR}/config/skills" "${HOME}/.agent-vault"

# Setup OpenCode Browse CLI & MCP (drives real desktop browsers via browser extension)
if [ "${ZENITH_OFFLINE:-0}" != 1 ]; then
echo "  [+] Setting up OpenCode Browse (real browser automation)..."
if ! has_cmd browse; then
  curl -fsSL https://opencode.ai/browse/install | bash -s -- -a opencode --no-wait 2>/dev/null || true
else
  browse install -a opencode --no-wait 2>/dev/null || true
fi
if has_cmd browse; then
  echo "  [✓] OpenCode Browse CLI ready ($(browse version 2>/dev/null || echo 'installed'))."
fi

fi
# 3. Process configuration templates
echo "[3/5] Initializing configuration files..."
if [ -f "${CONFIG_DIR}/opencode.json.template" ]; then
  python3 "${CONFIG_DIR}/deploy_bundle.py" \
    --merge-opencode "$CONFIG_DIR" \
    --backup-json "${BACKUP_DIR:-}/opencode.json" || \
    echo "  [!] Could not merge your previous opencode.json; your previous config is in ${BACKUP_DIR:-the backup}."
fi
SYNC_ARGS=(--sync-providers "$CONFIG_DIR" --align-models)
if [ "$ZENITH_CFG_FRESH" -eq 1 ]; then
  SYNC_ARGS+=(--fresh-zenith-config)
fi
python3 "${CONFIG_DIR}/deploy_bundle.py" "${SYNC_ARGS[@]}" || true

echo "  [+] Validating OpenCode configuration..."
if [ "${ZENITH_OFFLINE:-0}" != 1 ] && has_cmd opencode; then
  if opencode debug config --standalone >/dev/null 2>&1 || opencode debug config >/dev/null 2>&1; then
    echo "  [✓] OpenCode accepts the config."
  else
    echo "  [!] Warning: opencode debug config reported an issue with the configuration:"
    echo "      Inspect locally; configuration output may contain provider credentials."
  fi
fi

# 4. Helper scripts & libraries
mkdir -p "${HOME}/.local/bin" "${HOME}/.local/lib"
for exec_path in \
  "$CONFIG_DIR/bin/"* \
  "$CONFIG_DIR/scripts/"*.py \
  "$CONFIG_DIR/tools/"*.py \
  "$CONFIG_DIR/cooldown.py" \
  "$CONFIG_DIR/memory_mcp.py" \
  "$CONFIG_DIR/model_lab.py" \
  "$CONFIG_DIR/oc-status.py" \
  "$CONFIG_DIR/sentinel.py"; do
  [ -f "$exec_path" ] && chmod +x "$exec_path" 2>/dev/null || true
done
for name in see doc-audit email-check oc-approve oc-lessons oc-skills undo-list zenith-cache zenith-cache-test zenith-doctor zenith-usage browser-ctl; do
  src_bin="$CONFIG_DIR/bin/$name"
  dest_bin="$HOME/.local/bin/$name"
  [ -f "$src_bin" ] || continue
  chmod +x "$src_bin"
  if [ -L "$dest_bin" ]; then
    if [ "$(readlink -m "$dest_bin")" != "$src_bin" ]; then
      echo "  [!] Preserving existing $name link: $dest_bin"
    fi
  elif [ ! -e "$dest_bin" ] || { [ "$name" = "browser-ctl" ] && [ -f "$dest_bin" ] && grep -q '^"""browser-ctl: find the browsers installed' "$dest_bin"; }; then
    ln -sfnT "$src_bin" "$dest_bin"
  else
    echo "  [!] Preserving existing $name: $dest_bin"
  fi
done
for pair in \
  "zenith-dream:zenith_dream.py" \
  "zenith-loop:zenith_loop.py" \
  "zenith-race:zenith_race.py" \
  "zenith-evolve:zenith_evolve.py" \
  "zenith-swarm:zenith_swarm.py"; do
  name="${pair%%:*}"
  script="${pair#*:}"
  src_script="$CONFIG_DIR/scripts/$script"
  dest_bin="$HOME/.local/bin/$name"
  [ -f "$src_script" ] || continue
  chmod +x "$src_script"
  if [ -L "$dest_bin" ]; then
    if [ "$(readlink -m "$dest_bin")" != "$src_script" ]; then
      echo "  [!] Preserving existing $name link: $dest_bin"
    fi
  elif [ ! -e "$dest_bin" ]; then
    ln -sfnT "$src_script" "$dest_bin"
  else
    echo "  [!] Preserving existing $name: $dest_bin"
  fi
done
if [ -f "${SCRIPT_DIR}/scripts/opencode-stack" ]; then
  cp "${SCRIPT_DIR}/scripts/opencode-stack" "${HOME}/.local/bin/"
  chmod +x "${HOME}/.local/bin/opencode-stack"
fi

# Install/update ~/.local/bin/opencode and ~/.local/bin/opencode-desktop wrappers
# with a deleted-CWD (uv_cwd ENOENT) guard and on-demand stack startup.
is_zenith_wrapper() {
  local f="$1"
  [ -f "$f" ] && [ ! -L "$f" ] && grep -qE '(Managed by OpenCode Zenith|opencode-stack|uv_cwd)' "$f" 2>/dev/null
}

extract_wrapper_target() {
  local f="$1" raw=""
  raw="$(sed -n 's/^exec[[:space:]]\+\(.*\)[[:space:]]\+"\$@"[[:space:]]*$/\1/p' "$f" 2>/dev/null | tail -n 1 || true)"
  case "$raw" in
    \'*\')
      raw="${raw#\'}"
      raw="${raw%\'}"
      raw="${raw//\'\\\'\'/\'}"
      ;;
    \"*\")
      raw="${raw#\"}"
      raw="${raw%\"}"
      ;;
  esac
  printf '%s\n' "$raw"
}

resolve_real_binary() {
  local name="$1"
  shift
  local wrapper="${HOME}/.local/bin/${name}"
  local wrapper_real=""
  wrapper_real="$(readlink -m "$wrapper" 2>/dev/null || printf '%s' "$wrapper")"

  if is_zenith_wrapper "$wrapper"; then
    local prev_target=""
    prev_target="$(extract_wrapper_target "$wrapper")"
    if [ -n "$prev_target" ] && [ -x "$prev_target" ]; then
      local prev_real=""
      prev_real="$(readlink -m "$prev_target" 2>/dev/null || printf '%s' "$prev_target")"
      if [ "$prev_real" != "$wrapper_real" ]; then
        printf '%s\n' "$prev_target"
        return 0
      fi
    fi
  fi

  local cand="" cand_real=""
  for cand in "$@"; do
    [ -n "$cand" ] && [ -x "$cand" ] || continue
    cand_real="$(readlink -m "$cand" 2>/dev/null || printf '%s' "$cand")"
    if [ "$cand_real" != "$wrapper_real" ]; then
      printf '%s\n' "$cand"
      return 0
    fi
  done

  local -a _path_dirs=()
  IFS=':' read -ra _path_dirs <<< "${PATH:-}"
  local dir=""
  for dir in "${_path_dirs[@]}"; do
    [ -n "$dir" ] || continue
    cand="${dir%/}/${name}"
    [ -x "$cand" ] && [ ! -d "$cand" ] || continue
    cand_real="$(readlink -m "$cand" 2>/dev/null || printf '%s' "$cand")"
    if [ "$cand_real" != "$wrapper_real" ]; then
      printf '%s\n' "$cand"
      return 0
    fi
  done
  return 1
}

install_opencode_wrapper() {
  local name="$1" mode="$2"
  shift 2
  mkdir -p "${HOME}/.local/bin"
  local wrapper="${HOME}/.local/bin/${name}"
  if [ -L "$wrapper" ] || { [ -e "$wrapper" ] && ! is_zenith_wrapper "$wrapper"; }; then
    echo "  [!] Preserving existing custom ${name}: ${wrapper}"
    return 0
  fi

  local target=""
  target="$(resolve_real_binary "$name" "$@" || true)"
  if [ -z "$target" ]; then
    return 0
  fi

  local escaped_target="${target//\'/\'\\\'\'}"
  local tmp_wrapper="${wrapper}.tmp.$$"
  if [ "$mode" = "cli" ]; then
    cat > "$tmp_wrapper" <<'WRAPEOF'
#!/bin/sh
# Managed by OpenCode Zenith (uv_cwd guard + on-demand stack)
# Guard against ENOENT (uv_cwd) when launched from a deleted working directory.
if [ ! -d "$PWD" ] || ! pwd >/dev/null 2>&1; then
    cd "$HOME" 2>/dev/null || cd /
fi
if [ -r "$HOME/.config/opencode/free-models.env" ]; then
    set -a; . "$HOME/.config/opencode/free-models.env"; set +a
fi
case "${1:-}" in
    --version|-v|--help|-h|--completions)
        ;;
    service)
        case "${2:-}" in
            stop|status) ;;
            *) [ -x "$HOME/.local/bin/opencode-stack" ] && "$HOME/.local/bin/opencode-stack" up >/dev/null 2>&1 || true ;;
        esac
        ;;
    *)
        [ -x "$HOME/.local/bin/opencode-stack" ] && "$HOME/.local/bin/opencode-stack" up >/dev/null 2>&1 || true
        ;;
esac
WRAPEOF
  else
    cat > "$tmp_wrapper" <<'WRAPEOF'
#!/bin/sh
# Managed by OpenCode Zenith (uv_cwd guard + on-demand stack)
# Guard against ENOENT (uv_cwd) when launched from a deleted working directory.
if [ ! -d "$PWD" ] || ! pwd >/dev/null 2>&1; then
    cd "$HOME" 2>/dev/null || cd /
fi
if [ -r "$HOME/.config/opencode/free-models.env" ]; then
    set -a; . "$HOME/.config/opencode/free-models.env"; set +a
fi
[ -x "$HOME/.local/bin/opencode-stack" ] && "$HOME/.local/bin/opencode-stack" up >/dev/null 2>&1 || true
WRAPEOF
  fi
  printf "exec '%s' \"\$@\"\n" "$escaped_target" >> "$tmp_wrapper"
  chmod +x "$tmp_wrapper"
  mv -f "$tmp_wrapper" "$wrapper"
}

install_opencode_wrapper "opencode" "cli" \
  "/usr/share/opencode/opencode-cli" \
  "/usr/lib/opencode-desktop/opencode-cli" \
  "/usr/bin/opencode" \
  "/usr/local/bin/opencode" \
  "${HOME}/.npm-global/bin/opencode" \
  "${HOME}/.bun/bin/opencode" \
  "${HOME}/.opencode/bin/opencode"

install_opencode_wrapper "opencode-desktop" "desktop" \
  "/usr/bin/opencode-desktop" \
  "/usr/local/bin/opencode-desktop" \
  "/opt/opencode-desktop/opencode-desktop"

for f in "${CONFIG_DIR}/lib/"agy_*.py; do
  [ -f "$f" ] && cp "$f" "${HOME}/.local/lib/" 2>/dev/null || true
done

if [ "${ZENITH_OFFLINE:-0}" = 1 ]; then
  echo "Offline deployment complete. Skipped packages, services and provider setup."
  exit 0
fi

# 5. Local Embedding AI (Ollama + embeddinggemma)
echo "[4/5] Checking local embedding engine..."
if has_cmd ollama; then
  echo "  [✓] Ollama found."
  ollama_up=0
  if curl -s -m 2 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
    ollama_up=1
  else
    systemctl start ollama 2>/dev/null || systemctl --user start ollama 2>/dev/null || true
    sleep 1
    if curl -s -m 2 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
      ollama_up=1
    fi
  fi

  if [ "$ollama_up" -eq 1 ]; then
    if ! ollama list 2>/dev/null | awk '/embeddinggemma/ { found=1 } END { exit !found }'; then
      echo "  [+] Pulling recommended local embedding model (embeddinggemma, ~620MB)..."
      ollama pull embeddinggemma || echo "  [!] Could not pull embeddinggemma automatically. You can run 'ollama pull embeddinggemma' anytime."
    else
      echo "  [✓] embeddinggemma model ready."
    fi
  else
    echo "  [!] Ollama is installed but the background daemon is not running on 127.0.0.1:11434."
    echo "      Zenith will use built-in BM25 keyword matching for skills and memory."
    echo "      To enable semantic embeddings anytime: start Ollama and run 'ollama pull embeddinggemma'."
  fi
else
  INSTALL_OLLAMA="n"
  if is_interactive; then
    printf "  [?] Ollama not found. Would you like to install Ollama & download embeddinggemma (~620MB) for vector search? [y/N]: " >/dev/tty
    read -r INSTALL_OLLAMA </dev/tty || INSTALL_OLLAMA="n"
  fi
  if [[ "$INSTALL_OLLAMA" =~ ^[Yy]$ ]]; then
    echo "  [+] Installing Ollama..."
    curl -fsSL https://ollama.com/install.sh | sh || true
    if has_cmd ollama; then
      echo "  [✓] Ollama installed. Starting service..."
      systemctl start ollama 2>/dev/null || systemctl --user start ollama 2>/dev/null || true
      sleep 2
      echo "  [+] Pulling embeddinggemma model..."
      ollama pull embeddinggemma || echo "  [!] Could not pull model automatically. Run 'ollama pull embeddinggemma' anytime."
      echo "  [✓] embeddinggemma model ready."
    else
      echo "  [!] Ollama installation did not complete. Continuing with keyword fallback."
    fi
  else
    echo "  [i] Skipping Ollama. Zenith will use fast built-in BM25 keyword matching for memory and skill routing."
    echo "      To enable semantic vector embeddings anytime: install Ollama and run 'ollama pull embeddinggemma'."
  fi
fi

# 6. Service templates
if [ -d "${SCRIPT_DIR}/systemd" ] && has_cmd systemctl; then
  SYSTEMD_USER="${HOME}/.config/systemd/user"
  mkdir -p "$SYSTEMD_USER"
  for unit in \
    omniroute.service \
    opencode-sentinel.service \
    opencode-benchmark.service \
    opencode-benchmark.timer \
    opencode-stack-watch.service \
    opencode-dream.service \
    opencode-dream.timer \
    opencode-evolve.service \
    opencode-evolve.timer; do
    [ -f "${SCRIPT_DIR}/systemd/${unit}" ] && cp "${SCRIPT_DIR}/systemd/${unit}" "$SYSTEMD_USER/"
  done
  systemctl --user daemon-reload 2>/dev/null || true
  systemd_ok=0
  # Keep omniroute and sentinel on-demand via opencode-stack-watch (auto-stops 45s after last OpenCode closes)
  systemctl --user disable omniroute.service opencode-sentinel.service 2>/dev/null || true
  if systemctl --user enable --now opencode-stack-watch.service opencode-benchmark.timer opencode-dream.timer opencode-evolve.timer 2>/dev/null; then
    systemd_ok=1
    systemctl --user restart opencode-stack-watch.service 2>/dev/null || true
    # Start omniroute temporarily so step 5 can configure keys and combos; watcher stops it when idle
    systemctl --user start omniroute.service 2>/dev/null || true
  fi
  if [ "$systemd_ok" -eq 1 ]; then
    echo "  [✓] Systemd user services enabled (on-demand stack watcher + benchmark, dream, and evolve timers; auto-stops 45s after OpenCode closes)."
  else
    echo "  [i] Systemd user services not active (skipped; start services manually or via login script)."
  fi
fi

# 7. Environment & OmniRoute configuration
echo "[5/5] Finalizing environment & OmniRoute gateway..."
CONFIG_ENV="${CONFIG_DIR}/free-models.env"
if [ ! -f "$CONFIG_ENV" ]; then
  cp "${SCRIPT_DIR}/.env.example" "$CONFIG_ENV"
  echo "  [+] Generated new free-models.env from template."
fi
chmod 600 "$CONFIG_ENV" 2>/dev/null || true

if has_cmd omniroute; then
  for _ in $(seq 1 20); do
    if curl -s -m 1 http://127.0.0.1:20128/ >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  if ! curl -s -m 1 http://127.0.0.1:20128/ >/dev/null 2>&1; then
    omni_unit_state="$(has_cmd systemctl && systemctl --user is-active omniroute.service 2>/dev/null || true)"
    if [ "$omni_unit_state" != "active" ] && [ "$omni_unit_state" != "activating" ]; then
      nohup omniroute serve --no-open >/dev/null 2>&1 &
      for _ in $(seq 1 15); do
        if curl -s -m 1 http://127.0.0.1:20128/ >/dev/null 2>&1; then
          break
        fi
        sleep 1
      done
    fi
  fi
fi

python3 - "$CONFIG_ENV" "$CONFIG_DIR" "$SCRIPT_DIR" "$ZENITH_CFG_FRESH" <<'PYEOF' || true
import getpass
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

config_env = sys.argv[1]
config_dir = sys.argv[2]
script_dir = sys.argv[3]
fresh_zenith_cfg = sys.argv[4] == '1'

sys.path.insert(0, config_dir)
import deploy_bundle

is_interactive = False
if os.environ.get('ZENITH_NON_INTERACTIVE') != '1' and os.environ.get('CI') != '1':
    try:
        with open('/dev/tty', 'r') as _t_in, open('/dev/tty', 'w') as _t_out:
            is_interactive = True
    except OSError:
        is_interactive = False

content = ''
if os.path.isfile(config_env):
    with open(config_env, 'r', encoding='utf-8') as f:
        content = f.read()

def get_key(k):
    return deploy_bundle.parse_env_keys(content).get(k, '')

def mask(v):
    if not v or len(v) <= 8:
        return '***'
    return v[:6] + '...' + v[-4:]

def format_env_val(v):
    clean = v.replace('\r', '').replace('\n', '').strip()
    if any(ch in clean for ch in (' ', '\t', '#', '"', "'")):
        escaped = clean.replace('\\', '\\\\').replace('"', '\\"')
        return f'"{escaped}"'
    return clean

def update_key(k, v):
    global content
    formatted = format_env_val(v)
    pat = re.compile(rf'^(?:export\s+)?{re.escape(k)}\s*=.*$', re.MULTILINE)
    if pat.search(content):
        content = pat.sub(lambda _: f'{k}={formatted}', content, count=1)
    else:
        if content and not content.endswith('\n'):
            content += '\n'
        content += f'{k}={formatted}\n'

def has_cmd(cmd):
    return shutil.which(cmd) is not None

has_omniroute = has_cmd('omniroute')
added_providers = []

def run_omni(*args):
    if not has_omniroute:
        return -1
    res = subprocess.run(['omniroute', *args], capture_output=True)
    return res.returncode

# --- 1. OmniRoute Admin Password ---
if has_omniroute and is_interactive:
    omni_db = os.path.expanduser('~/.omniroute/storage.sqlite')
    is_existing = os.path.isfile(omni_db)
    try:
        import urllib.request
        urllib.request.urlopen('http://127.0.0.1:20128/', timeout=1)
        is_existing = True
    except Exception:
        pass

    if is_existing:
        try:
            pw1 = getpass.getpass('  OmniRoute admin password (Enter = keep current password): ').strip()
            if pw1:
                if len(pw1) < 8:
                    print('  [!] Password must be at least 8 characters. Keeping current password.')
                else:
                    code = run_omni('setup', '--non-interactive', '--password', pw1)
                    if code == 0:
                        print('  [✓] OmniRoute admin password updated.')
                    else:
                        print('  [!] Could not update password; keeping current.')
            else:
                print('  [✓] Current OmniRoute admin password preserved.')
        except Exception:
            pass
    else:
        print('  Choose an admin password for the OmniRoute dashboard (typing is hidden).')
        while True:
            try:
                pw1 = getpass.getpass('  OmniRoute admin password (Enter = skip): ').strip()
                if not pw1:
                    print('  [i] Skipped setting admin password.')
                    break
                if len(pw1) < 8:
                    print('  [!] Use at least 8 characters.')
                    continue
                pw2 = getpass.getpass('  Repeat the password: ').strip()
                if pw1 != pw2:
                    print('  [!] The passwords do not match.')
                    continue
                code = run_omni('setup', '--non-interactive', '--password', pw1)
                if code == 0:
                    print('  [✓] OmniRoute admin password set.')
                else:
                    print(f'  [!] Could not set password (code {code}); set it in the dashboard instead.')
                break
            except Exception:
                break

# --- 2. API Keys & Provider Connections ---
if is_interactive:
    try:
        with open('/dev/tty', 'r') as tty, open('/dev/tty', 'w') as tty_out:
            def prompt(text):
                tty_out.write(text)
                tty_out.flush()
                return tty.readline().strip()

            # NVIDIA_API_KEY
            curr_nv = os.environ.get('NVIDIA_API_KEY', '').strip()
            if deploy_bundle.is_placeholder_key(curr_nv):
                curr_nv = ''
            curr_nv = curr_nv or get_key('NVIDIA_API_KEY')
            if curr_nv:
                m = mask(curr_nv)
                val = prompt(f'  Existing NVIDIA_API_KEY detected ({m}).\n  Enter new key to update (Enter = keep current): ')
                if val:
                    update_key('NVIDIA_API_KEY', val)
                    os.environ['NVIDIA_API_KEY'] = val
                    curr_nv = val
                    added_providers.append('nvidia')
                    print('  [✓] NVIDIA_API_KEY updated.')
                else:
                    update_key('NVIDIA_API_KEY', curr_nv)
                    print('  [✓] Current NVIDIA_API_KEY preserved.')
            else:
                tty_out.write('  NVIDIA NIM powers the flagship Nemotron 3.5 Super VL model (free tier).\n  Create a free key at https://build.nvidia.com, or press Enter to skip.\n')
                val = prompt('  Enter NVIDIA API key (Enter = skip): ')
                if val:
                    update_key('NVIDIA_API_KEY', val)
                    os.environ['NVIDIA_API_KEY'] = val
                    curr_nv = val
                    added_providers.append('nvidia')
                    print('  [✓] NVIDIA_API_KEY saved.')
                else:
                    print('  [i] Skipped NVIDIA_API_KEY (existing settings preserved).')

            if curr_nv and has_omniroute:
                run_omni('setup', '--non-interactive', '--add-provider', '--provider', 'nvidia', '--provider-name', 'NVIDIA NIM', '--api-key', curr_nv)

            # OPENROUTER_API_KEY
            curr_or = os.environ.get('OPENROUTER_API_KEY', '').strip()
            if deploy_bundle.is_placeholder_key(curr_or):
                curr_or = ''
            curr_or = curr_or or get_key('OPENROUTER_API_KEY')
            if curr_or:
                m = mask(curr_or)
                val = prompt(f'  Existing OPENROUTER_API_KEY detected ({m}).\n  Enter new key to update (Enter = keep current): ')
                if val:
                    update_key('OPENROUTER_API_KEY', val)
                    os.environ['OPENROUTER_API_KEY'] = val
                    curr_or = val
                    added_providers.append('openrouter')
                    print('  [✓] OPENROUTER_API_KEY updated.')
                else:
                    update_key('OPENROUTER_API_KEY', curr_or)
                    print('  [✓] Current OPENROUTER_API_KEY preserved.')
            else:
                tty_out.write('  OpenRouter gives free fallback models when the OpenCode free allowance runs out.\n  Create a free key at https://openrouter.ai/keys, or press Enter to skip.\n')
                val = prompt('  Enter OpenRouter API key (Enter = skip): ')
                if val:
                    update_key('OPENROUTER_API_KEY', val)
                    os.environ['OPENROUTER_API_KEY'] = val
                    curr_or = val
                    added_providers.append('openrouter')
                    print('  [✓] OPENROUTER_API_KEY saved.')
                else:
                    print('  [i] Skipped OPENROUTER_API_KEY (existing settings preserved).')

            if curr_or and has_omniroute:
                run_omni('setup', '--non-interactive', '--add-provider', '--provider', 'openrouter', '--provider-name', 'OpenRouter', '--api-key', curr_or, '--test-provider')

            # OMNIROUTE_API_KEY
            curr_omni = os.environ.get('OMNIROUTE_API_KEY', '').strip()
            if deploy_bundle.is_placeholder_key(curr_omni):
                curr_omni = ''
            curr_omni = curr_omni or get_key('OMNIROUTE_API_KEY')
            if curr_omni:
                m = mask(curr_omni)
                val = prompt(f'  Existing OMNIROUTE_API_KEY detected ({m}).\n  Enter new key to update (Enter = keep current): ')
                if val:
                    update_key('OMNIROUTE_API_KEY', val)
                    os.environ['OMNIROUTE_API_KEY'] = val
                    curr_omni = val
                    added_providers.append('omniroute')
                    print('  [✓] OMNIROUTE_API_KEY updated.')
                else:
                    update_key('OMNIROUTE_API_KEY', curr_omni)
                    print('  [✓] Current OMNIROUTE_API_KEY preserved.')
            else:
                tty_out.write('  Now the OmniRoute dashboard opens in your browser (http://localhost:20128).\n    1. Log in with your admin password.\n    2. Optional: Providers -> add the AI accounts you want to route through OmniRoute\n       (for example Antigravity / Google login).\n    3. API Keys -> create a key, copy it, and paste it below.\n')
                if (os.environ.get('DISPLAY') or os.environ.get('WAYLAND_DISPLAY')) and has_cmd('xdg-open'):
                    subprocess.Popen(['xdg-open', 'http://localhost:20128'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                val = prompt('  Paste the OmniRoute API key (Enter = skip): ')
                if val:
                    update_key('OMNIROUTE_API_KEY', val)
                    os.environ['OMNIROUTE_API_KEY'] = val
                    curr_omni = val
                    added_providers.append('omniroute')
                    print('  [✓] OMNIROUTE_API_KEY saved.')
                else:
                    print('  [i] Skipped OMNIROUTE_API_KEY.')
    except Exception:
        pass
else:
    print('  [✓] Existing free-models.env preserved (your API keys are safe).')

# Write updated keys back to free-models.env with strict 0600 permissions
if content:
    fd = os.open(config_env, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(content)
if os.path.isfile(config_env):
    os.chmod(config_env, 0o600)

# Auto-enable configured providers in zenith-config.json, then align opencode.json defaults dynamically
cfg_path = Path(config_dir)
synced_providers, synced_changed = deploy_bundle.sync_zenith_providers(
    cfg_path,
    fresh=fresh_zenith_cfg,
    added_providers=added_providers,
)
if synced_changed:
    print('  [✓] Enabled configured providers in zenith-config.json: ' + ', '.join(synced_providers))
if deploy_bundle.align_opencode_models(cfg_path):
    print('  [✓] Aligned default models with configured provider keys.')

def parse_combo_names(raw_out):
    raw = (raw_out or '').strip()
    if not raw:
        return []
    candidates = [raw]
    arr_s, arr_e = raw.find('['), raw.rfind(']')
    obj_s, obj_e = raw.find('{'), raw.rfind('}')
    if arr_s != -1 and arr_e > arr_s and (obj_s == -1 or arr_s < obj_s):
        candidates.append(raw[arr_s:arr_e + 1])
    if obj_s != -1 and obj_e > obj_s:
        candidates.append(raw[obj_s:obj_e + 1])
    for cand in candidates:
        try:
            parsed = json.loads(cand)
        except ValueError:
            continue
        items = parsed if isinstance(parsed, list) else (parsed.get('combos', []) if isinstance(parsed, dict) else [])
        if isinstance(items, list):
            return [c['name'] for c in items if isinstance(c, dict) and isinstance(c.get('name'), str)]
    return []

# --- 3. OmniRoute Combos ---
if has_omniroute:
    combos_file = ''
    for cand in [os.path.join(script_dir, 'config', 'omniroute-combos.json'), os.path.join(config_dir, 'omniroute-combos.json')]:
        if os.path.isfile(cand):
            combos_file = cand
            break

    if combos_file:
        try:
            with open(combos_file, 'r', encoding='utf-8') as cf:
                target_combos = json.load(cf)

            res = subprocess.run(['omniroute', 'combo', 'list', '--output', 'json'], capture_output=True, text=True)
            if not res.stdout.strip():
                res = subprocess.run(['omniroute', 'combo', 'list', '--json'], capture_output=True, text=True)
            existing = parse_combo_names(res.stdout)

            for c in target_combos:
                cname = c.get('name')
                if not cname or cname in existing:
                    continue
                models_list = [m for m in c.get('models', []) if not deploy_bundle.is_retired_model(str(m))]
                if not models_list:
                    continue
                models_str = ','.join(models_list)
                strat = c.get('strategy', 'priority')
                c_res = subprocess.run(['omniroute', 'combo', 'create', cname, '--strategy', strat, '--models', models_str], capture_output=True, text=True)
                if c_res.returncode == 0 or 'already exists' in (c_res.stdout + c_res.stderr):
                    print(f'  [✓] Combo {cname} ready.')
        except Exception:
            pass
PYEOF

echo ""
echo "To view or update your free model keys anytime: ${CONFIG_ENV}"

# Persist free-models.env loading into user shell configs (bash, zsh, profile, fish)
# and load it now so restarted background services immediately inherit the keys.
if [ -r "$CONFIG_ENV" ]; then
  set -a; . "$CONFIG_ENV" 2>/dev/null || true; set +a
  for profile in "${HOME}/.bashrc" "${HOME}/.bash_profile" "${HOME}/.profile" "${HOME}/.zshrc"; do
    if [ -f "$profile" ] && ! grep -q "free-models\.env" "$profile" 2>/dev/null; then
      cat >> "$profile" <<'ENVEOF'

# OpenCode Zenith: load provider API keys
if [ -r "$HOME/.config/opencode/free-models.env" ]; then
  set -a; . "$HOME/.config/opencode/free-models.env"; set +a
fi
ENVEOF
    fi
  done
  if has_cmd fish || [ -d "${HOME}/.config/fish" ] || [[ "${SHELL:-}" == *fish* ]]; then
    mkdir -p "${HOME}/.config/fish/conf.d"
    cat > "${HOME}/.config/fish/conf.d/opencode-zenith-env.fish" <<'FISHEOF'
# OpenCode Zenith: ensure local bin paths and provider API keys are loaded
for dir in "$HOME/.local/bin" "$HOME/.npm-global/bin" "$HOME/.bun/bin" "$HOME/.opencode/bin"
  if test -d "$dir"
    fish_add_path -g "$dir"
  end
end
if test -r "$HOME/.config/opencode/free-models.env"
  while read -l raw_line
    set -l line (string trim -- $raw_line)
    if test -z "$line"; or string match -qr '^#' -- "$line"
      continue
    end
    set line (string replace -r '^export\s+' '' -- "$line")
    if not string match -qr '^[A-Za-z_][A-Za-z0-9_]*=' -- "$line"
      continue
    end
    set -l kv (string split -m1 '=' -- "$line")
    set -l k $kv[1]
    set -l v (string trim -- $kv[2])
    if string match -qr '^"[^"]*"(\s+#.*)?$' -- "$v"
      set v (string replace -r '^"([^"]*)"(?:\s+#.*)?$' '$1' -- "$v")
    else if string match -qr "^'[^']*'(\s+#.*)?\$" -- "$v"
      set v (string replace -r "^'([^']*)'(?:\s+#.*)?\$" '$1' -- "$v")
    else
      set v (string trim -- (string replace -r '\s+#.*$' '' -- "$v"))
    end
    if test -n "$v"
      set -gx $k "$v"
    end
  end < "$HOME/.config/opencode/free-models.env"
end
FISHEOF
  fi
  echo "  [✓] Shell environment configured to load free-models.env automatically."
fi

# Restart OpenCode background services so new MCP servers, config, and env keys take effect
if has_cmd opencode; then
  SERVICE_STATUS="$(timeout 2 opencode service status 2>/dev/null || echo 'stopped')"
  if [[ "$SERVICE_STATUS" == http* ]]; then
    timeout 5 opencode service restart >/dev/null 2>&1 || true
  fi
fi
if has_cmd opencode-stack; then
  opencode-stack down >/dev/null 2>&1 || true
  opencode-stack up >/dev/null 2>&1 || true
elif has_cmd pkill; then
  # only the background service (exact command line); "opencode-cli serve --stdio" belongs to open sessions
  pkill -fx "/usr/lib/opencode-desktop/opencode-cli serve --service" 2>/dev/null || true
fi

if [ "$CLEANUP_TEMP" = true ]; then
  rm -rf "$SCRIPT_DIR"
  CLEANUP_TEMP=false
fi

echo ""
echo "=========================================================================="
echo "               🌐 OpenCode Browser Extension Setup Guide                 "
echo "=========================================================================="
echo "OpenCode uses the official 'OpenCode Browse' extension to drive your real"
echo "browser without port conflicts or losing your login sessions."
echo ""
echo "1. Install the Extension (Chrome Web Store):"
echo "   https://chromewebstore.google.com/detail/mfnicocicmmlkpjnaffgihfjhdgjkdjg"
echo ""
echo "2. Browser Compatibility:"
echo "   • Google Chrome & Chromium : Click 'Add to Chrome'"
echo "   • Brave                    : Click 'Add to Brave'"
echo "   • Microsoft Edge           : Click 'Allow extensions from other stores',"
echo "                                then click 'Add to Edge'"
echo "   • Opera / Vivaldi / Arc    : Installs directly from Chrome Web Store"
echo ""
echo "   * Note for Firefox users: Firefox does not support Chromium extensions."
echo "     Keep a Chromium-based browser (Chrome, Brave, Edge) installed on your"
echo "     system for OpenCode browser automation tasks."
echo ""
echo "3. Activation:"
echo "   Once installed, click the OpenCode Browse icon in your browser toolbar"
echo "   once to connect it to OpenCode."
echo ""
echo "4. Recommended Extension Settings:"
echo "   • Right-click the Browse extension icon -> Options:"
echo "     - Set 'Collapse agent groups' to 'Never' to keep tabs expanded and visible"
echo "       in your tab strip (otherwise Chromium folds them into a collapsed dot)."
echo "     - 'Where agents open their tabs': 'Your window' (shared) or 'Own window'."
echo "=========================================================================="

if is_interactive && [ -n "${DISPLAY:-${WAYLAND_DISPLAY:-}}" ] && has_cmd xdg-open; then
  printf "Open the extension link in your default browser now? [y/N]: " >/dev/tty
  read -r open_ext </dev/tty || open_ext="n"
  case "$open_ext" in
    [yY]*) xdg-open "https://chromewebstore.google.com/detail/mfnicocicmmlkpjnaffgihfjhdgjkdjg" >/dev/null 2>&1 & ;;
  esac
fi

echo ""
echo "=================================================="
echo "          Opencode Zenith Ready to Use!           "
echo "=================================================="
echo "Run 'opencode' in a new terminal to start (or reload your shell first if you just added API keys)."
