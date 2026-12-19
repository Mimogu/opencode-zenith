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
export PATH="${HOME}/.local/bin:${HOME}/.npm-global/bin:${HOME}/.bun/bin:${PATH}"

for profile in "${HOME}/.bashrc" "${HOME}/.profile" "${HOME}/.zshrc"; do
  if [ -f "$profile" ] && ! grep -q "\.local/bin" "$profile" 2>/dev/null; then
    echo 'export PATH="${HOME}/.local/bin:${HOME}/.npm-global/bin:${HOME}/.bun/bin:${PATH}"' >> "$profile"
  fi
done

# 1. Dependency Checks & Setup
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
  file="$(curl -fsSL --connect-timeout 15 "$base/SHASUMS256.txt" | grep -oE "node-v[0-9.]+-linux-${arch}\.tar\.xz" | head -n 1)" || return 1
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
oc_works() { opencode --version 2>/dev/null | grep -qE '[0-9]+\.[0-9]+\.[0-9]+'; }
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
  OC_TESTED="2.6.1"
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

# 2. Backup existing configuration
echo "[2/5] Deploying Zenith configuration..."
if [ -L "$CONFIG_DIR/bin" ] || [ -L "$CONFIG_DIR/bin/browser-ctl" ]; then
  echo "  [!] Resolve the symlink at $CONFIG_DIR/bin or bin/browser-ctl before installing." >&2
  exit 1
fi
# only a real setup counts: running `opencode --version` above already creates an empty config folder, which made
# every fresh install report "Existing config found" and back it up
if [ -f "$CONFIG_DIR/opencode.json" ] || [ -f "$CONFIG_DIR/opencode.jsonc" ] || [ -f "$CONFIG_DIR/AGENTS.md" ] || [ -f "$CONFIG_DIR/bin/opencode-loop" ] || [ -d "$CONFIG_DIR/skills" ]; then
  BACKUP_DIR="${CONFIG_DIR}.bak.$(date +%Y%m%d%H%M%S)"
  echo "  [!] Existing config found at $CONFIG_DIR"
  echo "  [+] Creating backup at $BACKUP_DIR"
  cp -r "$CONFIG_DIR" "$BACKUP_DIR"
  # A bundled skill replaces a same-named skill symlink; other links (npm .bin, the user's own skills) stay
  for bundled in "${SCRIPT_DIR}/config/skills/"*/; do
    link="${CONFIG_DIR}/skills/$(basename "$bundled")"
    if [ -L "$link" ]; then rm -f "$link"; fi
  done
fi

mkdir -p "$CONFIG_DIR"
for item in "${SCRIPT_DIR}/config/"*; do
  [ "${item##*/}" = zenith-config.json ] && continue
  cp -r --remove-destination "$item" "$CONFIG_DIR/" 2>/dev/null || cp -r -f "$item" "$CONFIG_DIR/"
done
if [ ! -e "$CONFIG_DIR/zenith-config.json" ]; then
  cp "$CONFIG_DIR/zenith-config.example.json" "$CONFIG_DIR/zenith-config.json"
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
  sed -e 's/#.*//' "${SCRIPT_DIR}/config/retired-skills.txt" | while read -r retired; do
    [[ "$retired" =~ ^[a-zA-Z0-9_-]+$ ]] || continue
    [ ! -L "$CONFIG_DIR/skills" ] || continue
    target="${CONFIG_DIR}/skills/${retired}"
    if [ -d "$target" ] && [ ! -L "$target" ]; then rm -rf "$target" && echo "  [i] Removed retired skill: ${retired}"; fi
  done
fi

# Progressive-disclosure skill vault (~/.agent-vault/):
# Keep only the 8 universal core skills auto-loaded in ~/.config/opencode/skills/
# and store all domain skills in ~/.agent-vault/skills/<domain>/ indexed by INDEX.md.
python3 - "$CONFIG_DIR" "${SCRIPT_DIR}/config/skills" "${HOME}/.agent-vault" <<'VAULT_SYNC'
import os, shutil, sys

config_dir, bundled_dir, vault_dir = sys.argv[1], sys.argv[2], sys.argv[3]
if not os.path.isdir(bundled_dir):
    sys.exit(0)

CORE = {
    "brainstorming", "code-review", "find-skills", "git-workflow",
    "plans", "skill-creator", "systematic-debugging", "verification-before-completion",
}
DOMAINS = {
    "academic": {"academic-paper", "academic-paper-reviewer", "academic-pipeline", "deep-research", "sr-screener", "web-research"},
    "blender-3d": {"blender-animation", "blender-modeling", "design-game-encounters", "story-sense"},
    "data-science": {
        "data-analyze", "data-build-dashboard", "data-context-extractor", "data-create-viz",
        "data-explore-data", "data-science-tutor", "data-sql-queries", "data-statistical-analysis",
        "data-validate-data", "data-visualization", "data-write-query", "docx",
        "experiment-and-inference", "markitdown", "ml-workflow", "pdf",
        "portfolio-project-builder", "pptx", "xlsx",
    },
    "gamedev-core": {
        "ai-behavior-trees-utility-ai", "audio-design", "camera-systems", "create-game-assets",
        "dialogue-systems", "game-ai", "game-feel", "game-ui-ux", "input-systems", "level-design",
        "performance-optimization", "physics-tuning", "procedural-gen", "procedural-sfx",
        "save-systems", "shader-programming",
    },
    "gamedev-genres": {
        "card-game", "fps-shooter", "platformer", "puzzle", "roguelike",
        "rpg", "survival-crafting", "tower-defense", "visual-novel",
    },
    "gamedev-workflows": {
        "game-docs", "game-jam", "itch-publish", "prototype-fast", "steam-publish",
    },
    "godot": {
        "godot-2d-movement", "godot-3d-essentials", "godot-animation", "godot-audio",
        "godot-csharp", "godot-effekseer", "godot-export", "godot-gdscript",
        "godot-gdscript-headless-testing", "godot-jolt-physics", "godot-multiplayer",
        "godot-navigation-recast", "godot-nodes-scenes", "godot-physics", "godot-resources",
        "godot-shaders", "godot-signals-groups", "godot-terrain3d", "godot-tilemap",
        "godot-ui-control", "godot-voxel-tools", "godot4-dev",
    },
    "media-audio": {"algorithmic-art", "canvas-design", "edge-tts", "ffmpeg", "line-art-animation"},
    "minecraft": {"dual-viewport-ui", "mcfunction-builder", "minecraft-datapack", "minecraft-modding", "minecraft-resource-pack", "voxel-craft-cad"},
    "other-engines": {"bevy-ecs", "defold-core", "ebitengine-game", "love2d-core", "pygame-core"},
    "roblox": {
        "roblox-characters", "roblox-datastores", "roblox-luau", "roblox-networking",
        "roblox-physics", "roblox-simulator-economy", "roblox-studio-dev",
        "roblox-studio-workflow", "roblox-ui",
    },
    "threejs": {
        "threejs-animation", "threejs-fundamentals", "threejs-geometry", "threejs-gltf-loading",
        "threejs-interaction", "threejs-lighting", "threejs-loaders", "threejs-materials",
        "threejs-materials-lighting", "threejs-postprocessing", "threejs-scene-setup",
        "threejs-shaders",
    },
    "unity": {
        "unity-animation", "unity-build-pipeline", "unity-build-size", "unity-csharp-scripting",
        "unity-input-system", "unity-navmesh", "unity-physics", "unity-scriptableobjects",
        "unity-tilemap-2d",
    },
    "unreal": {
        "unreal-behavior-trees", "unreal-blueprints", "unreal-cpp-gameplay",
        "unreal-enhanced-input", "unreal-niagara", "unreal-packaging",
    },
    "verification-debugging": {
        "debugging-and-error-recovery", "debugging-strategies", "parallel-debugging",
        "playwright-best-practices", "test-driven-development", "verification-loop",
        "webapp-testing",
    },
    "web-dev": {
        "browser-automation", "create-design-md", "design-quality", "frontend-design",
        "modern-web-guidance", "schema-to-type", "supabase", "typescript-best-practices",
        "web-artifacts-builder", "web-design-guidelines",
    },
    "web-engines": {"phaser-arcade-physics", "phaser-core", "pixijs-rendering"},
}

def domain_for(name):
    if name in CORE:
        return "core"
    if name.startswith(("omni-", "cli-")) or name == "config-codex-cli":
        return "omniroute"
    for dom, names in DOMAINS.items():
        if name in names:
            return dom
    return "engineering"

vault_skills = os.path.join(vault_dir, "skills")
oc_skills = os.path.join(config_dir, "skills")
os.makedirs(vault_skills, exist_ok=True)
os.makedirs(oc_skills, exist_ok=True)

# The config backup does not include the vault. Archive retired copies outside
# skills/ so the rebuilt index cannot advertise the old generators.
media = os.path.join(vault_skills, "media-audio")
if not any(map(os.path.islink, (vault_dir, vault_skills, media))):
    for name in ("image-gen", "video-gen"):
        old = os.path.join(media, name)
        if os.path.isdir(old) and not os.path.islink(old):
            archive = os.path.join(vault_dir, "retired-" + name)
            if os.path.lexists(archive):
                archive += "-" + str(os.getpid())
            if os.path.lexists(archive):
                sys.exit(f"Cannot archive {old}: {archive} exists")
            os.rename(old, archive)
            print(f"  [i] Archived retired skill at {archive}")

bundled_names = sorted(
    n for n in os.listdir(bundled_dir)
    if os.path.isdir(os.path.join(bundled_dir, n))
)

for name in bundled_names:
    dom = domain_for(name)
    src = os.path.join(bundled_dir, name)
    dst = os.path.join(vault_skills, dom, name)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if os.path.islink(dst) or os.path.isfile(dst):
        os.unlink(dst)
    elif os.path.isdir(dst):
        shutil.rmtree(dst)
    shutil.copytree(src, dst)

    live = os.path.join(oc_skills, name)
    if os.path.islink(live) or os.path.isfile(live):
        os.unlink(live)
    elif os.path.isdir(live):
        shutil.rmtree(live)

    if name in CORE:
        os.symlink(dst, live)

# Generate ~/.agent-vault/INDEX.md from everything currently in the vault
lines = [
    "# Agent Skill Vault Index (~/.agent-vault/)",
    "",
    "Global auto-loaded skills are kept lean (`core/` only). Read any domain skill on-demand at:",
    "`~/.agent-vault/skills/<domain>/<skill-name>/SKILL.md`",
    "",
    "## Domains",
]
for dom in sorted(os.listdir(vault_skills)):
    dom_dir = os.path.join(vault_skills, dom)
    if not os.path.isdir(dom_dir):
        continue
    items = sorted(n for n in os.listdir(dom_dir) if os.path.isdir(os.path.join(dom_dir, n)))
    if items:
        lines.append(f"- **`{dom}/`** ({len(items)}): " + ", ".join(items))

with open(os.path.join(vault_dir, "INDEX.md"), "w", encoding="utf-8") as f:
    f.write("\n".join(lines) + "\n")

print(f"  [✓] Skill vault ready at {vault_dir} ({len(bundled_names)} skills indexed; {len(CORE)} core skills auto-loaded).")
VAULT_SYNC

# Setup OpenCode Browse CLI & MCP (drives real desktop browsers via browser extension)
echo "  [+] Setting up OpenCode Browse (real browser automation)..."
if ! has_cmd browse; then
  curl -fsSL https://opencode.ai/browse/install | bash -s -- -a opencode --no-wait 2>/dev/null || true
else
  browse install -a opencode --no-wait 2>/dev/null || true
fi
if has_cmd browse; then
  echo "  [✓] OpenCode Browse CLI ready ($(browse version 2>/dev/null || echo 'installed'))."
fi

# 3. Process configuration templates
echo "[3/5] Initializing configuration files..."
if [ -f "${CONFIG_DIR}/opencode.json.template" ]; then
  sed "s|{{CONFIG_DIR}}|${CONFIG_DIR}|g" "${CONFIG_DIR}/opencode.json.template" > "${CONFIG_DIR}/opencode.json"

  # On update keep the user's MCP servers, preferences and own providers/models; template settings update
  python3 - "${CONFIG_DIR}/opencode.json" "${BACKUP_DIR:-}/opencode.json" <<'MCP_MERGE' || echo "  [!] Could not merge your MCP servers; your previous config is in ${BACKUP_DIR:-the backup}."
import json, os, shutil, sys

new_path, old_path = sys.argv[1], sys.argv[2]
with open(new_path, encoding='utf-8') as f:
    data = json.load(f)

def servers(cfg):
    mcp = cfg.get('mcp')
    if not isinstance(mcp, dict):
        return {}
    inner = mcp.get('servers')
    return inner if isinstance(inner, dict) else mcp

target = servers(data)
if 'servers' in data.get('mcp', {}) or not target:
    data.setdefault('mcp', {}).setdefault('servers', target)

old, old_full = {}, {}
if os.path.isfile(old_path):
    try:
        with open(old_path, encoding='utf-8') as f:
            old_full = json.load(f)
        old = servers(old_full)
    except (OSError, ValueError) as e:
        print(f'  [!] Previous opencode.json unreadable ({e}); using template MCP servers only.')

# Settings the user chooses; their value survives an update even though the template ships one.
PREFS = ('model', 'small_model', 'theme', 'share', 'autoupdate', 'update', 'username', 'default_agent', 'keybinds', 'tui', 'layout', 'instructions_extra')

def merge_settings(data, old):
    for k, v in old.items():
        if k in ('mcp', 'permission', 'permissions'):
            continue
        if k in ('provider', 'providers') and isinstance(v, dict) and isinstance(data.get(k), dict):
            for pid, pcfg in v.items():
                if pid not in data[k]:
                    data[k][pid] = pcfg
                elif isinstance(pcfg, dict) and isinstance(pcfg.get('models'), dict):
                    models = data[k][pid].setdefault('models', {})
                    for mid, mcfg in pcfg['models'].items():
                        models.setdefault(mid, mcfg)
            continue
        if k in PREFS or k not in data:
            data[k] = v
    return data

if old_full:
    merge_settings(data, old_full)
    print('  [✓] Kept your own settings (default model, theme, your providers and models).')

for name, cfg in old.items():
    if isinstance(cfg, dict):
        target[name] = cfg
if old:
    print(f'  [✓] Kept your {len(old)} MCP server(s): ' + ', '.join(sorted(old)))

def runnable(cfg):
    cmd = cfg.get('command')
    if cfg.get('type') != 'local' or not cmd:
        return True
    exe = cmd[0] if isinstance(cmd, list) else str(cmd).split()[0]
    return os.path.isfile(exe) if os.path.isabs(exe) else shutil.which(exe) is not None

for name, cfg in target.items():
    if isinstance(cfg, dict) and cfg.get('enabled', True) and not runnable(cfg):
        cfg['enabled'] = False
        print(f'  [i] MCP {name}: command not found, disabled (enable it after installing it).')

with open(new_path, 'w', encoding='utf-8') as f:
    json.dump(data, f, indent=2)
MCP_MERGE
fi

echo "  [+] Validating OpenCode configuration..."
if has_cmd opencode; then
  if opencode debug config --standalone >/dev/null 2>&1 || opencode debug config >/dev/null 2>&1; then
    echo "  [✓] OpenCode accepts the config."
  else
    echo "  [!] Warning: opencode debug config reported an issue with the configuration:"
    opencode debug config --standalone 2>&1 || opencode debug config 2>&1 || true
  fi
fi

# 4. Helper scripts & libraries
mkdir -p "${HOME}/.local/bin" "${HOME}/.local/lib"
if [ -x "$CONFIG_DIR/bin/undo-list" ] && [ ! -e "$HOME/.local/bin/undo-list" ] && [ ! -L "$HOME/.local/bin/undo-list" ]; then
  ln -s "$CONFIG_DIR/bin/undo-list" "$HOME/.local/bin/undo-list"
fi
browser="$HOME/.local/bin/browser-ctl"
if [ -f "$CONFIG_DIR/bin/browser-ctl" ]; then
  chmod +x "$CONFIG_DIR/bin/browser-ctl"
  if [ -L "$browser" ]; then
    if [ "$(readlink -m "$browser")" != "$CONFIG_DIR/bin/browser-ctl" ]; then
      echo "  [!] Preserving existing browser-ctl link: $browser"
    fi
  elif [ ! -e "$browser" ] || { [ -f "$browser" ] && grep -q '^"""browser-ctl: find the browsers installed' "$browser"; }; then
    ln -sfnT "$CONFIG_DIR/bin/browser-ctl" "$browser"
  else
    echo "  [!] Preserving existing browser-ctl: $browser"
  fi
fi
if [ -f "${SCRIPT_DIR}/scripts/opencode-stack" ]; then
  cp "${SCRIPT_DIR}/scripts/opencode-stack" "${HOME}/.local/bin/"
  chmod +x "${HOME}/.local/bin/opencode-stack"
fi

for f in "${CONFIG_DIR}/lib/"agy_*.py; do
  [ -f "$f" ] && cp "$f" "${HOME}/.local/lib/" 2>/dev/null || true
done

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
    if ! ollama list 2>/dev/null | grep -q "embeddinggemma"; then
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
  [ -f "${SCRIPT_DIR}/systemd/omniroute.service" ] && cp "${SCRIPT_DIR}/systemd/omniroute.service" "$SYSTEMD_USER/"
  [ -f "${SCRIPT_DIR}/systemd/opencode-sentinel.service" ] && cp "${SCRIPT_DIR}/systemd/opencode-sentinel.service" "$SYSTEMD_USER/"
  [ -f "${SCRIPT_DIR}/systemd/opencode-benchmark.service" ] && cp "${SCRIPT_DIR}/systemd/opencode-benchmark.service" "$SYSTEMD_USER/"
  [ -f "${SCRIPT_DIR}/systemd/opencode-benchmark.timer" ] && cp "${SCRIPT_DIR}/systemd/opencode-benchmark.timer" "$SYSTEMD_USER/"
  [ -f "${SCRIPT_DIR}/systemd/opencode-stack-watch.service" ] && cp "${SCRIPT_DIR}/systemd/opencode-stack-watch.service" "$SYSTEMD_USER/"
  systemctl --user daemon-reload 2>/dev/null || true
  systemd_ok=0
  # Keep omniroute and sentinel on-demand via opencode-stack-watch (auto-stops 45s after last OpenCode closes)
  systemctl --user disable omniroute.service opencode-sentinel.service 2>/dev/null || true
  if systemctl --user enable --now opencode-stack-watch.service opencode-benchmark.timer 2>/dev/null; then
    systemd_ok=1
    systemctl --user restart opencode-stack-watch.service 2>/dev/null || true
    # Start omniroute temporarily so step 5 can configure keys and combos; watcher stops it when idle
    systemctl --user start omniroute.service 2>/dev/null || true
  fi
  if [ "$systemd_ok" -eq 1 ]; then
    echo "  [✓] Systemd user services enabled (on-demand stack watcher + benchmark timer; auto-stops 45s after OpenCode closes)."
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

if has_cmd omniroute; then
  for _ in 1 2 3 4 5; do
    if curl -s -m 1 http://127.0.0.1:20128/ >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  if ! curl -s -m 1 http://127.0.0.1:20128/ >/dev/null 2>&1; then
    nohup omniroute serve --no-open >/dev/null 2>&1 &
    sleep 2
  fi
fi

python3 -c "
import sys, re, os, subprocess, json, getpass

config_env = sys.argv[1]
config_dir = sys.argv[2]
script_dir = sys.argv[3]

is_interactive = False
if os.environ.get('ZENITH_NON_INTERACTIVE') != '1' and os.environ.get('CI') != '1':
    try:
        with open('/dev/tty', 'r') as t_in, open('/dev/tty', 'w') as t_out:
            is_interactive = True
    except Exception:
        is_interactive = False

content = ''
if os.path.isfile(config_env):
    with open(config_env, 'r', encoding='utf-8') as f:
        content = f.read()

def get_key(k):
    m = re.search(rf'^{k}=(.*)$', content, re.M)
    v = m.group(1).strip() if m else ''
    if v.startswith(('sk-your-', 'nvapi-your-', 'omni-your-')):
        return ''
    return v

def mask(v):
    if not v or len(v) <= 8:
        return '***'
    return v[:6] + '...' + v[-4:]

def update_key(k, v):
    global content
    pat = re.compile(rf'^{k}=.*$', re.M)
    if pat.search(content):
        content = pat.sub(f'{k}={v}', content)
    else:
        content += f'\n{k}={v}\n'

def has_cmd(cmd):
    return subprocess.run(['which', cmd], capture_output=True).returncode == 0

has_omniroute = has_cmd('omniroute')

def run_omni(*args):
    if not has_omniroute:
        return -1
    res = subprocess.run(['omniroute'] + list(args), capture_output=True)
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
            curr_nv = os.environ.get('NVIDIA_API_KEY', '') or get_key('NVIDIA_API_KEY')
            if curr_nv:
                m = mask(curr_nv)
                val = prompt(f'  Existing NVIDIA_API_KEY detected ({m}).\n  Enter new key to update (Enter = keep current): ')
                if val:
                    update_key('NVIDIA_API_KEY', val)
                    os.environ['NVIDIA_API_KEY'] = val
                    curr_nv = val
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
                    print('  [✓] NVIDIA_API_KEY saved.')
                else:
                    print('  [i] Skipped NVIDIA_API_KEY (existing settings preserved).')

            if curr_nv and has_omniroute:
                run_omni('setup', '--non-interactive', '--add-provider', '--provider', 'nvidia', '--provider-name', 'NVIDIA NIM', '--api-key', curr_nv)

            # OPENROUTER_API_KEY
            curr_or = os.environ.get('OPENROUTER_API_KEY', '') or get_key('OPENROUTER_API_KEY')
            if curr_or:
                m = mask(curr_or)
                val = prompt(f'  Existing OPENROUTER_API_KEY detected ({m}).\n  Enter new key to update (Enter = keep current): ')
                if val:
                    update_key('OPENROUTER_API_KEY', val)
                    os.environ['OPENROUTER_API_KEY'] = val
                    curr_or = val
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
                    print('  [✓] OPENROUTER_API_KEY saved.')
                else:
                    print('  [i] Skipped OPENROUTER_API_KEY (existing settings preserved).')

            if curr_or and has_omniroute:
                run_omni('setup', '--non-interactive', '--add-provider', '--provider', 'openrouter', '--provider-name', 'OpenRouter', '--api-key', curr_or, '--test-provider')

            # OMNIROUTE_API_KEY
            curr_omni = os.environ.get('OMNIROUTE_API_KEY', '') or get_key('OMNIROUTE_API_KEY')
            if curr_omni:
                m = mask(curr_omni)
                val = prompt(f'  Existing OMNIROUTE_API_KEY detected ({m}).\n  Enter new key to update (Enter = keep current): ')
                if val:
                    update_key('OMNIROUTE_API_KEY', val)
                    os.environ['OMNIROUTE_API_KEY'] = val
                    curr_omni = val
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
                    print('  [✓] OMNIROUTE_API_KEY saved.')
                else:
                    print('  [i] Skipped OMNIROUTE_API_KEY.')
    except Exception:
        pass
else:
    print('  [✓] Existing free-models.env preserved (your API keys are safe).')

# Write updated keys back to free-models.env
if content:
    with open(config_env, 'w', encoding='utf-8') as f:
        f.write(content)

# If NVIDIA_API_KEY was skipped and opencode.json still defaults to nvidia/*,
# switch default model to a working free model so the first turn doesn't 401.
try:
    has_nv = bool(os.environ.get('NVIDIA_API_KEY', '') or get_key('NVIDIA_API_KEY'))
    has_or = bool(os.environ.get('OPENROUTER_API_KEY', '') or get_key('OPENROUTER_API_KEY'))
    oc_cfg_path = os.path.join(config_dir, 'opencode.json')
    if not has_nv and os.path.isfile(oc_cfg_path):
        with open(oc_cfg_path, 'r', encoding='utf-8') as f:
            oc_cfg = json.load(f)
        fallback_model = 'openrouter/nvidia/nemotron-3.5-super-vl:free' if has_or else 'opencode/deepseek-v4.1-flash-free'
        changed = False
        for field in ('model', 'small_model'):
            if isinstance(oc_cfg.get(field), str) and oc_cfg[field].startswith('nvidia/'):
                oc_cfg[field] = fallback_model
                changed = True
        if changed:
            with open(oc_cfg_path, 'w', encoding='utf-8') as f:
                json.dump(oc_cfg, f, indent=2)
            print(f'  [✓] NVIDIA skipped; default model set to {fallback_model}.')
except Exception:
    pass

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
            existing = []
            s = res.stdout
            start = s.find('{')
            end = s.rfind('}')
            if start != -1 and end != -1:
                d = json.loads(s[start:end+1])
                existing = [c['name'] for c in d.get('combos', [])]

            for c in target_combos:
                cname = c.get('name')
                if cname in existing:
                    continue
                models_str = ','.join(c.get('models', []))
                strat = c.get('strategy', 'priority')
                c_res = subprocess.run(['omniroute', 'combo', 'create', cname, '--strategy', strat, '--models', models_str], capture_output=True, text=True)
                if c_res.returncode == 0 or 'already exists' in c_res.stdout:
                    print(f'  [✓] Combo {cname} ready.')
        except Exception:
            pass
" "$CONFIG_ENV" "$CONFIG_DIR" "$SCRIPT_DIR" 2>/dev/null || true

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
  for line in (string match -r '^[A-Za-z_][A-Za-z0-9_]*=.+' < "$HOME/.config/opencode/free-models.env")
    set -l kv (string split -m1 '=' -- $line)
    set -gx $kv[1] $kv[2]
  end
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
