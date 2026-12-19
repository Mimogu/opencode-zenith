# 🚀 OpenCode Zenith

> **The Turnkey, Self-Healing Multi-Agent Distribution for [OpenCode](https://opencode.ai)**  
> *Pre-configured with zero-cost model failover ladders, daily capability benchmarking, 191 curated skills (8 auto-loaded core skills on Linux; the rest on demand from the vault), on-demand background stack auto-shutdown, native image/video generation and automations, and a hardened browser/search stack that drives your real desktop browser.*

**Created & Maintained by [Mimogu](https://github.com/Mimogu)**

---

## 📑 Table of Contents

- [Why OpenCode Zenith?](#-why-opencode-zenith)
- [Architecture: Token Efficiency & Zero Idle Overhead](#-architecture-token-efficiency--zero-idle-overhead)
- [How to Install](#-how-to-install)
- [How to Update](#-how-to-update-opencode-zenith)
- [Setting Up Free API Keys](#-setting-up-free-api-keys-zero-cost-operation)
- [Everyday Commands & Cheat Sheet](#-everyday-commands--cheat-sheet)
- [Browser Remote Control & Extension Setup](#-browser-remote-control--extension-setup)
- [Complete Skills Catalog (191 Skills)](#-complete-skills-catalog-191-skills)
- [Frequently Asked Questions & Troubleshooting](#-frequently-asked-questions--troubleshooting)
- [How to Uninstall](#-how-to-uninstall)
- [License](#-license)

---

## ✨ Why OpenCode Zenith?

Standard AI coding assistants either burn expensive cloud tokens or fail unreliably on free models. **OpenCode Zenith** solves both through practical system design:

* 🔄 **Zero-Cost Automated Fallback Ladders**: Combines free endpoints from OpenRouter, NVIDIA NIM, OpenCode Free, and the local OmniRoute gateway into a resilient chain. Automatically recovers from `429` rate limits, missing-key `401`s (including OpenRouter's `No cookie auth credentials found`), and retired/unavailable `404` models.
* 📂 **Progressive-Disclosure Skill Vault (`~/.agent-vault/`, Linux)**: Bundles **191 curated skills** (every `config/skills/*/SKILL.md` in this repo) across **18 Linux vault domains**, while auto-loading only the **8 universal `core/` skills** and a lean **1,037-byte `AGENTS.md`**. The other 183 stay dormant in the vault until invoked, so low-context free models keep their budget. (The Windows installer copies the whole `config/` tree instead — see Architecture.)
* ⚡ **On-Demand Stack Auto-Shutdown (Linux)**: `opencode-stack-watch.service` starts `omniroute` and `sentinel` (plus `camofox-browser.service` only if you already installed that unit yourself) only while an OpenCode window is open, and automatically stops them, shuts down `opencode service`, and unloads Ollama's `embeddinggemma` model from RAM/VRAM (`keep_alive: 0`) **45 seconds** after the last OpenCode window closes.
* 📊 **Self-Healing Daily Benchmarks**: Runs an automated live capability test every morning at 04:00 AM, scoring available free models on real tasks and promoting the best performers to the top of your ladders.
* 🔐 **Secret Guard**: API keys and tokens from `free-models.env` are redacted to `<redacted:NAME>` before anything is sent to a model, while shell commands using `$NAME` continue working normally.
* 🚦 **Human Review Gates (`#noreview`)**: Built-in `verify-claims` checks prevent models from hallucinating file edits. Append `#noreview` on quick visual or browser tasks to finish cleanly in a single turn.
* 🌐 **Dynamic Desktop Browser Control**: Drives your real desktop browser (Chrome, Brave, Edge, Opera, Arc) with saved logins and tab groups via the official OpenCode Browse extension.

---

## 🏗️ Architecture: Token Efficiency & Zero Idle Overhead

### 1. Progressive-Disclosure Folder Structure
Instead of dumping 191 skill descriptions (and one giant prompt) into every turn, Zenith uses progressive disclosure:

- **Tier 1 — Always in context (lean):** the 1,037-byte `AGENTS.md` plus, **on Linux**, the 8 auto-loaded `core/` skills symlinked into `~/.config/opencode/skills/`: [`brainstorming`](docs/skills-catalog.md#skill-brainstorming), [`code-review`](docs/skills-catalog.md#skill-code-review), [`find-skills`](docs/skills-catalog.md#skill-find-skills), [`git-workflow`](docs/skills-catalog.md#skill-git-workflow), [`plans`](docs/skills-catalog.md#skill-plans), [`skill-creator`](docs/skills-catalog.md#skill-skill-creator), [`systematic-debugging`](docs/skills-catalog.md#skill-systematic-debugging), [`verification-before-completion`](docs/skills-catalog.md#skill-verification-before-completion). **On Windows** the installer copies the whole `config/` tree (including all 191 skill folders) into `~/.config/opencode/skills/` and does **not** run the Linux vault sync — so on Windows every bundled skill folder is live there. Personal (non-bundled) skills you already keep in `~/.config/opencode/skills/` are left untouched on both platforms; a same-named bundled skill replaces the old copy (after backup), and the retired skills in `config/retired-skills.txt` are deleted unless yours is a symlink to your own copy.
- **Tier 2 — On-demand index:** `docs/FULL_DIRECTIVE.md` and (Linux) `~/.agent-vault/INDEX.md` — read only when relevant.
- **Tier 3 — Full skill text:** (Linux) `~/.agent-vault/skills/<domain>/<name>/SKILL.md`, or (Windows) `~/.config/opencode/skills/<name>/SKILL.md` — loaded only when invoked with `@name` or selected by the router.

**Shipped plugins & native tools (no extra config key needed — files live in `config/plugins/`):**

- `context-engine` — per-turn memory recall, skill routing/hints, secret guard, request pruning, playbooks, link check, media-size caps, and browser/tool hints (toggles such as `OPENCODE_CONTEXT_ENGINE=0`, `OPENCODE_NO_SKILL_ROUTER=1` are documented at the top of its `index.js`).
- `auto-failover` (model ladders/cooldowns), `verify-claims` (#noreview reply checker), `approval-gate` (holds any browser publish/send until you approve it in chat), `undo-guard` (backs up files before destructive overwrites/deletes), `subagent-dedupe`, `tab-guard` (protects tabs you already had open), `godot-headless` (forces `--headless` on Godot agent commands), `graphify.js` (knowledge-graph reminder), and `rtk.ts` (command rewriting via your local `rtk` hook, if installed).
- **Media is native, not a skill:** `/img` uses `generate_image` and `/video` uses `generate_video`. The old `image-gen`/`video-gen` skills (and the `lemo-opuscar`/`cartoon-3d-short` test-film skills) are retired — see `config/retired-skills.txt`. Use the `ffmpeg` skill to edit files that already exist.
- **Automation is native:** `/loop` and `/stop` use OpenCode's `tools.automation.*` only — no custom loop binary, shell sleeps, timers, or PID files.
- **Configured MCP servers** (`config/opencode.json.template`): `context7` (library/API docs), `exa` (advanced search / batch page reads), `browse` (local `browse mcp` — drives your connected real browser through the OpenCode Browse extension), and `memory` (local `memory_mcp.py`). `rune` browser tools are discovered in Code Mode via `search({ namespace: "rune" })` when you are in the Rune UI; `browser` is a delegation subagent (`config/agents/browser.md`), not an MCP server.

### 2. On-Demand Background Services (Linux)
On Linux, `install.sh` installs `~/.local/bin/opencode-stack` and enables `opencode-stack-watch.service` while disabling always-on boot for `omniroute.service` and `opencode-sentinel.service`:
- **When you open OpenCode:** The watcher starts `omniroute`, `sentinel` (and `camofox-browser` only if that unit already exists on your system).
- **45 seconds after your last OpenCode window closes:** The watcher runs `opencode-stack down` — stopping `omniroute`, `sentinel`, any existing `camofox-browser` unit, and `opencode service`, and sending `keep_alive: 0` to Ollama so `embeddinggemma` (`llama` runner) immediately releases RAM/VRAM.
- Check or control the stack manually anytime with `opencode-stack status`, `opencode-stack up`, or `opencode-stack down`.

---

## 📥 How to Install

> **Both installers target OpenCode 2.6.1 or newer.** They try to upgrade older 2.x versions when they manage the installation. On Linux, update a system package with your package manager. Native tools depend on your client and account; check availability before relying on scheduled or media tasks.

The installer is **non-destructive**: it skips existing tools without overwriting personal files, creates a timestamped backup of any existing `~/.config/opencode`, and **installs missing dependencies automatically**:
- **Linux:** Git, Python + pip, unzip, xz, ripgrep, and fd via your package manager (`apt`, `dnf`, `pacman`, `zypper`, or `apk`), plus **Node.js 24 LTS** into `~/.local` if Node is missing or too old for OmniRoute. Automatically configures `free-models.env` loading for `bash` (`.bashrc`, `.bash_profile`, `.profile`), `zsh` (`.zshrc`), and `fish` (`~/.config/fish/conf.d/opencode-zenith-env.fish`).
- **Windows:** Git, Node.js LTS, and Python via `winget` (ripgrep and fd are optional).

> **Expect 10–30 minutes on a first install.** OpenCode and OmniRoute are large downloads with live progress output. If an install is interrupted or `opencode` prints *"postinstall script was not run"*, simply re-run the installer — it skips what works and repairs the rest.

### Method 1: 1-Line Terminal Command (Recommended)

#### Linux (Ubuntu, Debian, Arch, Fedora, openSUSE, Alpine)
```bash
curl -fsSL https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/install.sh | bash
```

#### Windows (PowerShell)
```powershell
irm https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/windows/install.ps1 | iex
```

### Method 2: Download & Double-Click (Windows ZIP)
1. Click the green **`<> Code`** button at the top of this repository and select **Download ZIP**.
2. Right-click the `.zip` archive and select **Extract All** (do not run from inside the zip).
3. Open the extracted folder → `windows` → double-click **`install.bat`**.
4. Follow the short on-screen prompts, then open a **new** terminal and run `opencode`.

### Method 3: Standard Git Clone
```bash
git clone https://github.com/Mimogu/opencode-zenith.git
cd opencode-zenith

# Linux:
./install.sh

# Windows:
.\windows\install.bat
```

---

## 🔄 How to Update OpenCode Zenith

**Before upgrading**, back up any edits to bundled files and any customized skills in `~/.agent-vault/`. The config backup does not include that separate vault.

* **Scheduling:** Stop old Python loops before updating. Recreate wanted schedules with `/loop` and check `/loop status`. The installer removes recognized legacy helpers, not running processes or saved schedules.
* **Media:** `/img` and `/video` use native generation. Linux moves old vault generators outside the skill index, under `~/.agent-vault/retired-*`. No generation request is made during installation.
* **Browser:** Tool names come from the current session. The old `browser-tools` cache is no longer required. Linux links `browser-ctl` and `undo-list` from the installed config when their destinations are available.
* 🛡️ **API keys preserved:** `free-models.env` (Linux) and Windows User Environment variables are never overwritten.
* **Config merge:** The installers merge supported preferences, custom providers and MCP servers from a readable `opencode.json`. Check the backup if a merge warning appears. Bundled skills replace same-named copies.
* 📦 **Automatic backup:** Previous config is saved to `~/.config/opencode.bak.<timestamp>` (Linux) or `%USERPROFILE%\.config\opencode.backup-<timestamp>` (Windows).
* ⚡ **Engine & watcher updated:** OpenCode CLI, bundled skills, `~/.agent-vault/`, and `opencode-stack-watch.service` are refreshed automatically.

Re-run whichever method matches how you installed:
- **1-Line Linux:** `curl -fsSL https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/install.sh | bash`
- **1-Line Windows:** `irm https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/windows/install.ps1 | iex`
- **Git Clone:** `cd opencode-zenith && git pull && ./install.sh` (or `windows\install.bat` on Windows)
- **Windows ZIP:** Download and extract the latest ZIP, then double-click `windows\install.bat`.

---

## 🔑 Setting Up Free API Keys (Zero-Cost Operation)

OpenCode Zenith runs completely free using free developer-tier keys stored in:
- **Linux:** `~/.config/opencode/free-models.env` (auto-loaded by `bash`, `zsh`, and `fish` after install)
- **Windows:** `%USERPROFILE%\.config\opencode\free-models.env` (and Windows User Environment variables)

All keys are optional — press **Enter** during setup to skip any provider you don't use. If you skip `NVIDIA_API_KEY`, the installer automatically sets your default model to `openrouter/nvidia/nemotron-3.5-super-vl:free` (if OpenRouter is configured) or `opencode/deepseek-v4.1-flash-free`.

```bash
# 1. OpenRouter (Free models: Nemotron 3.5 Super VL, Gemini Flash, Llama, auto-router)
# Create a free key at: https://openrouter.ai/keys
OPENROUTER_API_KEY=your_key_here

# 2. NVIDIA NIM (Free allowance for Nemotron 3.5 Super VL 120B and Ultra 550B)
# Create a free key at: https://build.nvidia.com
NVIDIA_API_KEY=your_key_here

# 3. OmniRoute Local Gateway (Runs locally on port 20128)
# Create a key at: http://localhost:20128 -> API Keys
OMNIROUTE_API_KEY=your_key_here
```

### Rotating or Updating Keys Anytime
1. **Re-run the installer (`./install.sh` or `windows\install.bat`):** Detects existing keys with a masked preview (`nvapi-...4a2b`). Press **Enter** to keep or paste a new key to update `free-models.env`, shell config, and OmniRoute.
2. **Edit `free-models.env` directly:** `nano ~/.config/opencode/free-models.env` (Linux) or `notepad $env:USERPROFILE\.config\opencode\free-models.env` (Windows), then open a new terminal (or run `opencode service restart`).
3. **OmniRoute Dashboard (`http://localhost:20128`):** Manage additional free accounts (Google/Antigravity OAuth, Gemini, Groq, SambaNova, Cloudflare AI) under **Providers**, and gateway keys under **API Keys**.
4. **Windows PowerShell:**
   ```powershell
   [Environment]::SetEnvironmentVariable('OPENROUTER_API_KEY', 'sk-or-your-key', 'User')
   [Environment]::SetEnvironmentVariable('NVIDIA_API_KEY', 'nvapi-your-key', 'User')
   [Environment]::SetEnvironmentVariable('OMNIROUTE_API_KEY', 'omni-your-key', 'User')
   ```

### 🧠 Local Vector Embeddings (Optional via Ollama)
- **Default Mode (Zero Setup):** Built-in BM25 keyword matching with stemming and synonyms — zero extra software and zero background RAM.
- **Semantic Vector Mode (Optional):** Install [Ollama](https://ollama.com) and run `ollama pull embeddinggemma` (~620 MB). Zenith automatically uses `http://127.0.0.1:11434` when available, unloads `embeddinggemma` 45s after OpenCode closes via `opencode-stack`, and falls back to BM25 seamlessly if Ollama is stopped.

---

## 🕹️ Everyday Commands & Cheat Sheet

Open a **new** terminal (so your shell loads `free-models.env`) and run:
```bash
opencode
```

### Essential Slash Commands (`/command`)

27 commands ship in `config/commands/` (full usage guide in the [Skills Catalog](docs/skills-catalog.md#1-slash-commands-command)):

| Command | What it does | Example |
| :--- | :--- | :--- |
| `/aside` | Answer a quick side question without interrupting or losing context from the current task. Resume work automatically after answering. | `/aside what is the difference between TCP and UDP?` |
| `/build-fix` | Fix build and compiler errors surgically one error at a time | `/build-fix `npm run build` fails with TS2322 in auth.ts` |
| `/checkpoint` | Save verification state and progress checkpoint | `/checkpoint save where we stopped on the migration` |
| `/code-review` | Review code for quality, security, and maintainability | `/code-review review my staged changes for security issues` |
| `/debug` | Systematic 4-phase root-cause debugging workflow | `/debug the checkout button does nothing on Safari` |
| `/eval` | Run evaluation against acceptance criteria | `/eval check this PR against the acceptance criteria` |
| `/explore` | Explore, locate, and explain codebase features using the explorer subagent | `/explore how does request routing reach the database?` |
| `/feature-dev` | Guided feature development with codebase understanding and architecture focus | `/feature-dev add CSV export to the reports page` |
| `/goal` | Autonomous deep-dive execution. Persist until the objective is objectively achieved and verified. | `/goal migrate retries to exponential backoff and prove the tests pass` |
| `/graphify` | Navigate and operate the Graphify knowledge graph for the current project. Provides access to graph extraction, querying, pathfinding, clustering, and export commands… | `/graphify query "what calls the payment service?"` |
| `/grill-me` | Interactive design alignment interview. Grills the user with sharp, targeted questions before major architectural changes. | `/grill-me stress-test my checkout redesign before I build it` |
| `/img` | Create or edit an image with generate_image | `/img a minimal isometric workshop illustration, square, no text` |
| `/lab` | Run the live model capability lab and recalibrate the ladders (daily round, smoke, full, budget, or single model) | `/lab compare the free-model ladders on the fix-bug task` |
| `/loop` | Schedule a recurring task with native automations, or run a self-paced task in this session (/loop [interval] <task>, stop with /stop) | `/loop 30m check system health and record to scan-report.md` |
| `/oc-status` | Show the live state of the OpenCode harness — models, ladders, cooldowns, services, package updates | `/oc-status` |
| `/plan` | Create implementation plan with change-impact blast-radius analysis | `/plan propose a rollout for the auth rewrite` |
| `/refactor-clean` | Remove dead code and consolidate duplicates | `/refactor-clean src/legacy` |
| `/review-pr` | Comprehensive PR review using specialized agents (code-reviewer, comment-analyzer, pr-test-analyzer, silent-failure-hunter, type-design-analyzer, code-simplifier). Use… | `/review-pr 142 focus on auth and migrations` |
| `/scratch` | Create and execute an isolated scratch script to safely test an API, library, or reproduction | `/scratch test the date-parsing edge case in Python` |
| `/security-scan` | Run AgentShield against agent, hook, MCP, permission, and secret surfaces. | `/security-scan audit the MCP servers and permissions` |
| `/skill-create` | Generate skills from git history analysis | `/skill-create turn our release checklist into a skill` |
| `/stop` | Stop a matching native automation scheduled by /loop (pause by default, delete when asked) | `/stop pause the health-scan loop` |
| `/tdd` | Enforce TDD workflow with 80%+ coverage | `/tdd write the tests, then implement the discount rule` |
| `/test-coverage` | Analyze and improve test coverage | `/test-coverage raise coverage on src/billing` |
| `/update-docs` | Update documentation for recent changes | `/update-docs document the new API flags` |
| `/verify` | Run 6-phase mechanical verification pipeline with raw exit codes | `/verify` |
| `/video` | Create a video with generate_video | `/video a paper plane looping over a desk, 5 seconds, silent` |

Scheduling note: `/loop` and `/stop` use only the native `tools.automation.*` tools — never a custom binary, shell loop, or PID file.

### The `#noreview` Tag (Fast Single-Turn Mode)
OpenCode's `verify-claims` plugin audits coding turns so free models never hallucinate edits. For **visual, interactive, or browser tasks** you are watching yourself, append **`#noreview`** to finish cleanly on Attempt 1:
```text
remote control brave to play this video for 30 seconds #noreview
open localhost:3000 in chrome and inspect the navbar #noreview
```

---

## 🌐 Browser Remote Control & Extension Setup

Zenith routes web work by job (the same rules ship in `config/CONNECTORS.md` and the `browser` subagent):

| Job | Tool |
| :--- | :--- |
| Discover sources | Native `websearch` (the shipped template sets its provider to Exa) |
| Read a known URL / file | Native `webfetch` |
| Advanced search, batch URL reads | Exa MCP (`web_search_exa` / `web_fetch_exa`) — discover signatures with `search({ namespace: "exa" })` in Code Mode |
| Library / framework API docs | Context7 MCP via the `docs-lookup` subagent (e.g. `@docs-lookup React useTransition server vs client behavior`) |
| Interactive / signed-in pages in your **real desktop browser** | `browse` MCP (local server `browse mcp`) through the OpenCode Browse extension you connect yourself — work in a new tab and close only that tab; the shipped `tab-guard` plugin enforces this |
| Inspect the page in the **Rune UI** | `rune` browser tools — discover with `search({ namespace: "rune", query: "browser" })` in Code Mode and use the tab you selected |
| Delegate a whole web task | The `browser` **subagent** (`config/agents/browser.md`) — give it URL(s) + goal; it returns findings with evidence/artifact paths |

Rules that matter: confirm the requested browser is the connected one (check `browse` status); if it is not connected, stop and ask — never switch, stop, or restart browsers without permission. Anything that publishes or sends from a browser is held by the `approval-gate` plugin until you approve it in chat. The shipped `browser-ctl` helper (Linux: copied to `~/.local/bin/` by `install.sh`) only **discovers and matches** installed browsers (`list` / `status` / `match`) for routing — the `browse` flow uses your already-connected browser; do not use `browser-ctl start/stop` as the default path.

**Extension setup (one time, Chromium-based browser you want driven):** install the [OpenCode Browse extension](https://chromewebstore.google.com/detail/mfnicocicmmlkpjnaffgihfjhdgjkdjg) (Chrome, Brave, Opera, Vivaldi, Arc, Edge — click *"Allow extensions from other stores"* → *"Add to Edge"* there; Firefox does not support Chromium extensions), open the target site and sign in yourself, then click the extension icon to connect. Optional right-click → **Options**: **Collapse agent groups: `Never`** (agent tabs stay visible) and **Where agents open their tabs: `Your window`** (shared tab group) or **`Own window`**. The installers set up the `browse` CLI/MCP for you (`curl -fsSL https://opencode.ai/browse/install | bash -s -- -a opencode --no-wait` on Linux; the PowerShell equivalent on Windows).

## 📚 Complete Skills Catalog (191 Skills)

Zenith bundles **191 skills** — every `config/skills/<name>/SKILL.md` in this repo (count them: `ls config/skills/*/SKILL.md | wc -l`). The full per-skill guide (what it does, when to use it, example prompt, source folder) lives in the [Complete Skills Catalog](docs/skills-catalog.md); this section is the map.

**Auto-loaded core (8)** — symlinked live on Linux (copied live on Windows), safe to invoke anywhere: [`brainstorming`](docs/skills-catalog.md#skill-brainstorming), [`code-review`](docs/skills-catalog.md#skill-code-review), [`find-skills`](docs/skills-catalog.md#skill-find-skills), [`git-workflow`](docs/skills-catalog.md#skill-git-workflow), [`plans`](docs/skills-catalog.md#skill-plans), [`skill-creator`](docs/skills-catalog.md#skill-skill-creator), [`systematic-debugging`](docs/skills-catalog.md#skill-systematic-debugging), [`verification-before-completion`](docs/skills-catalog.md#skill-verification-before-completion).

**How they ship depends on your OS:**

- **Linux (`install.sh`):** a vault sync copies every bundled skill to `~/.agent-vault/skills/<domain>/` (indexed by `~/.agent-vault/INDEX.md`), then removes the bundled copies from `~/.config/opencode/skills/` except the 8 `core/` symlinks. Domains come from the installer's `domain_for()` table; bundled skills it doesn't list fall back to `engineering`. Your own non-bundled skills in `~/.config/opencode/skills/` are untouched.
- **Windows (`windows/install.ps1`):** copies the whole `config/` tree to `~/.config/opencode/`, so all 191 skill folders land live in `~/.config/opencode/skills/` (no vault folders, no domain split). The 8 core skills are still the recommended always-available set.

**Linux vault domains (18, 191 total):**

| Vault domain | Skills | Examples |
| :--- | :--- | :--- |
| `academic` | 6 | `academic-paper`, `academic-paper-reviewer`, `academic-pipeline`, … |
| `core` | 8 | `brainstorming`, `code-review`, `find-skills`, … |
| `data-science` | 19 | `data-analyze`, `data-build-dashboard`, `data-context-extractor`, … |
| `engineering` | 38 | `agentskills`, `anti-sycophancy`, `benchmark-checklist`, … |
| `gamedev-core` | 16 | `ai-behavior-trees-utility-ai`, `audio-design`, `camera-systems`, … |
| `gamedev-genres` | 9 | `card-game`, `fps-shooter`, `platformer`, … |
| `gamedev-workflows` | 5 | `game-docs`, `game-jam`, `itch-publish`, … |
| `godot` | 22 | `godot-2d-movement`, `godot-3d-essentials`, `godot-animation`, … |
| `media-audio` | 4 | `algorithmic-art`, `canvas-design`, `ffmpeg`, … |
| `minecraft` | 3 | `dual-viewport-ui`, `mcfunction-builder`, `voxel-craft-cad` |
| `other-engines` | 5 | `bevy-ecs`, `defold-core`, `ebitengine-game`, … |
| `roblox` | 9 | `roblox-characters`, `roblox-datastores`, `roblox-luau`, … |
| `threejs` | 12 | `threejs-animation`, `threejs-fundamentals`, `threejs-geometry`, … |
| `unity` | 9 | `unity-animation`, `unity-build-pipeline`, `unity-build-size`, … |
| `unreal` | 6 | `unreal-behavior-trees`, `unreal-blueprints`, `unreal-cpp-gameplay`, … |
| `verification-debugging` | 7 | `debugging-and-error-recovery`, `debugging-strategies`, `parallel-debugging`, … |
| `web-dev` | 10 | `browser-automation`, `create-design-md`, `design-quality`, … |
| `web-engines` | 3 | `phaser-arcade-physics`, `phaser-core`, `pixijs-rendering` |

In the catalog's reader-facing categories the same 191 break down as: Document/Office 6 · Web/UI 7 · Architecture 10 · Testing 13 · Code review/security 7 · Git/devops/deploy 7 · Database/backend/cloud 4 · Data science 12 · Research/academic 8 · Multi-agent orchestration 7 · Creative/media/gaming/3D 101 · System/desktop/browser/tooling 9 (see the [catalog index](docs/skills-catalog.md#alphabetical-index-of-all-191-skills)).

**Not skills anymore:** `image-gen` and `video-gen` were retired (native `generate_image` / `generate_video` replace them — use `/img` and `/video`); `lemo-opuscar` and `cartoon-3d-short` were removed as unusable test films. The installers delete retired non-symlink copies on update (`config/retired-skills.txt`). Editing existing media is still a skill: `ffmpeg`.

## ❓ Frequently Asked Questions & Troubleshooting

<details>
<summary><b>I get <code>401: No cookie auth credentials found</code> from OpenRouter</b></summary>
OpenRouter returns this error when a request arrives without an <code>Authorization: Bearer</code> header (it falls back to checking for a browser cookie and finds none). Make sure:
1. You opened a <b>new</b> terminal after running <code>install.sh</code> (so your shell loads <code>~/.config/opencode/free-models.env</code>).
2. Restart OpenCode's background daemon from that terminal: <code>opencode service stop && opencode service start</code>.
3. Verify your key is loaded: <code>echo "${#OPENROUTER_API_KEY}"</code> (should be ~73, not 0).
</details>

<details>
<summary><b>Do background services or Ollama (<code>llama</code>) stay running after I close OpenCode?</b></summary>
On Linux, <code>opencode-stack-watch.service</code> automatically stops <code>omniroute</code>, <code>sentinel</code>, any existing <code>camofox-browser</code> unit, and <code>opencode service</code> <b>45 seconds</b> after your last OpenCode window closes, and sends <code>keep_alive: 0</code> to Ollama so the heavy <code>embeddinggemma</code> (<code>llama</code>) runner unloads from RAM/VRAM immediately. If Ollama was installed as a system service, its tiny idle HTTP daemon (~20–40 MB, 0% CPU) stays listening until stopped with <code>sudo systemctl stop ollama</code>.
</details>

<details>
<summary><b>How do I use a skill in the progressive-disclosure vault?</b></summary>
Write its name with <code>@</code> in your prompt — e.g. <code>@godot-jolt-physics my CharacterBody3D slides off slopes</code> or <code>@systematic-debugging the login fails after deploy</code>. On Linux only the 8 <code>core/</code> skills are auto-loaded; the other 183 bundled skills live in <code>~/.agent-vault/skills/&lt;domain&gt;/</code> (indexed by <code>~/.agent-vault/INDEX.md</code>) and cost nothing upfront until used. On Windows the installer copies all 191 bundled folders into <code>~/.config/opencode/skills/</code> instead (no vault sync), so they are all present live there.
</details>

<details>
<summary><b>Can I use paid models like Claude or GPT alongside free models?</b></summary>
Yes. Add your Anthropic, OpenAI, or paid OpenRouter keys to <code>free-models.env</code> (or connect accounts in the OmniRoute dashboard at <code>http://localhost:20128</code>) anytime.
</details>

<details>
<summary><b>What happens to my own settings, MCP servers, and skills when I update?</b></summary>
Mostly preserved. Your existing MCP servers, custom providers, preferences, API keys, and your own non-bundled skills in <code>~/.config/opencode/skills/</code> stay intact (on Linux the vault sync never touches skill folders that aren't bundled in this repo). Two exceptions: a bundled skill replaces a same-named old copy, and retired bundled skills (see <code>config/retired-skills.txt</code>) are deleted unless yours is a symlink to your own copy. A timestamped backup (<code>~/.config/opencode.bak.&lt;date&gt;</code>) is created before every update.
</details>

<details>
<summary><b>The installer stopped, showed errors, or some parts are missing</b></summary>
Re-run the same install command: it skips what already works and repairs the rest (including installing Node 24 LTS if yours is too old for OmniRoute). On Windows, if <code>winget</code> is missing, install "App Installer" from the Microsoft Store and re-run <code>install.bat</code>.
</details>

<details>
<summary><b><code>/video</code> fails or produces nothing saved</b></summary>
Videos are generated with the native <code>generate_video</code> tool. Check the reported error and the saved output path; there is no backend chain to fall back to, so report the failure instead of retrying other services.
</details>

<details>
<summary><b>Will OpenCode open Godot windows on my screen?</b></summary>
No. The <code>godot-headless</code> plugin adds <code>--headless</code> to every Godot command the agent runs (except an explicit <code>-e</code> editor launch), so checks and tests never steal focus.
</details>

---

## 🗑️ How to Uninstall

Uninstallation cleanly stops background services (`opencode-stack-watch`, `omniroute`, `sentinel`, and benchmark timers), removes helper scripts (`browser-ctl`, `opencode-stack`), and prompts before deleting `~/.config/opencode` or saved API keys.

> [!NOTE]
> Base runtimes (**Git, Python, Node.js, Bun**) and the `opencode` CLI stay installed so your other workflows aren't disrupted.

### 1-Line Uninstaller
- **Linux:**
  ```bash
  curl -fsSL https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/uninstall.sh | bash
  ```
- **Windows (PowerShell):**
  ```powershell
  irm https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/windows/uninstall.ps1 | iex
  ```
- **Local Clone / ZIP:** Run `./uninstall.sh` (Linux) or double-click `uninstall.bat` (Windows).

### Optional: Remove Global CLI Packages or Ollama
```bash
# Remove OpenCode & OmniRoute CLIs (npm or bun)
npm uninstall -g @opencode/cli omniroute
# bun remove -g @opencode/cli omniroute

# Remove Ollama embedding model (~620 MB)
ollama rm embeddinggemma

# Completely remove Ollama on Linux (optional)
sudo systemctl disable --now ollama 2>/dev/null || true
sudo rm -f /usr/local/bin/ollama && rm -rf ~/.ollama
```

---

## 📄 License

Distributed under the MIT License. See [LICENSE](LICENSE) for details.

## Subscription-aware routing

The installers seed `zenith-config.json` from [the example](config/zenith-config.example.json) only when missing.
For a manual upgrade, copy the example into your OpenCode config directory as `zenith-config.json`.
This is a **Zenith** policy, not part of `opencode.json`. Missing or invalid policy blocks automated routes.
Run `~/.config/opencode/bin/zenith-doctor` to check the policy, `zenith-usage --days 7` for rolling totals,
or `zenith-cache --days 7` for recorded cache counts (Bash, Bun and Python 3). These commands do not call a model.

`providers` lists permitted automatic destinations. `localModels` declares trusted, self-hosted model IDs;
never put a paid cloud model or a gateway with paid upstreams there. To stay local, list only the local
provider and its model IDs. Otherwise automatic routes accept OpenCode `-free` and OpenRouter `:free`
models from listed providers. Naming is not a guarantee of provider pricing. Other routes require both an
exact `paidModels` entry and a `paidActions` entry, subject to these ceilings:

| `routingProfile` | Allowed paid automation |
| --- | --- |
| `free-only` | None |
| `subscription-saver` (default) | None; use the primary model picker for subscription work |
| `balanced` | `subagent` |
| `maximum-quality` | `subagent`, `fallback` |
| `custom` | `subagent`, `fallback`, `background` |

These controls cover Zenith's failover, child-tool routing, reviewer, skill finder, lesson chat, sentinel
and model lab. They don't lock the native model picker, meter subscriptions, control unrelated clients or
guarantee a gateway's upstream choice. Background reviewers without an authorized route are skipped;
mechanical checks remain. Attached images stay in the request; extra automatic transcription requires
an explicit `visionModel` (`omniroute/<model>`) authorized for background work.
Model availability, cache hits and subscription usage require provider-side
verification. `OPENCODE_CACHE_DIAG=1` enables local component change labels, not a cache-hit measurement.
