<div align="center">

# 🚀 OpenCode Zenith

**The Turnkey, Self-Healing Multi-Agent Distribution for [OpenCode](https://opencode.ai)**

*Zero-cost resilient failover ladders · Daily live capability benchmarks · 213 progressive-disclosure skills · Deterministic model-switch handoffs · On-demand background stack · Real desktop browser control*

[![OpenCode](https://img.shields.io/badge/OpenCode-%E2%89%A5%202.6.1-0ea5e9?style=for-the-badge)](https://opencode.ai)
[![Skills](https://img.shields.io/badge/Skills-213%20(8%20Core%20%2B%20205%20Vault)-8b5cf6?style=for-the-badge)](docs/skills-catalog.md)
[![Commands](https://img.shields.io/badge/Slash%20Commands-27-10b981?style=for-the-badge)](#-everyday-commands--cheat-sheet)
[![Agents](https://img.shields.io/badge/Agents-24%20(23%20Active)-f59e0b?style=for-the-badge)](docs/skills-catalog.md#agent-inventory)
[![Platforms](https://img.shields.io/badge/Platforms-Linux%20%7C%20Windows-64748b?style=for-the-badge)](#-how-to-install)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=for-the-badge)](LICENSE)

Created & Maintained by **[Mimogu](https://github.com/Mimogu)**

[Why Zenith](#-why-opencode-zenith) · [Architecture](#-architecture--how-it-works) · [Install](#-how-to-install) · [Routing & Failover](#-subscription-aware-routing--failover) · [Commands](#-everyday-commands--cheat-sheet) · [Browser](#-browser-remote-control--extension-setup) · [Skills](#-complete-skills-catalog-213-skills) · [Diagnostics](#-diagnostics-testing--release-checks) · [FAQ](#-frequently-asked-questions--troubleshooting)

</div>

---

## ✨ Why OpenCode Zenith?

Standard AI coding assistants either burn through expensive subscriptions or stall unpredictably on free models. **OpenCode Zenith** turns OpenCode into a self-healing, cache-efficient engineering harness:

| Pillar | What Zenith Does |
| :--- | :--- |
| **🛡️ Self-Healing Failover & Failback** | Automatic session failover on `429`, `5xx`, stalls (`120 s` SSE watchdog), context overflow, media limits, `provider.chatgpt-limit`, `provider.go-active`, and `provider.no-route` / `ModelUnavailableError`. Safe cross-provider paid failback via `switchModel` and scoped OmniRoute upstream `401` cooldowns prevent cascading outages. |
| **🤝 Deterministic Model-Switch Handoffs** | When failover or routing switches models mid-session, `handoff.mjs` injects a compact, deterministic handoff brief so the incoming model continues seamlessly without losing goals or edited files. |
| **📊 Daily Live Capability Benchmarks** | `model_lab.py` grades real tasks (`code_multi`, `review_hunt`, `explore_trace`, `plan_puzzle`, `instruction_multi`) across free providers, blends quality with real-session latency, and updates category ladders automatically. |
| **📚 Progressive-Disclosure Skill Vault** | **213 bundled skills** across **19 domains** — only **8 core skills** load at startup (`~/.config/opencode/skills/`); the other **205** stay indexed in `~/.agent-vault/INDEX.md` and load strictly on demand. |
| **⚡ On-Demand Stack Auto-Shutdown** | On Linux, `opencode-stack-watch.service` starts `omniroute` and `sentinel` (plus `camofox-browser` if installed) only while an OpenCode client is open, and cleanly stops everything + unloads Ollama's `embeddinggemma` (`keep_alive: 0`) **45 seconds** after the last window closes. |
| **🔍 Evidence-Based Reply Verification** | `verify-claims` mechanically verifies file edits, rendered media, and document figures (`doc-audit`) and runs LLM review **only on weak free models** — strong and paid models skip automatically with zero overhead. |
| **🌐 Real Desktop Browser Control** | Drives your logged-in Chromium browser (Chrome, Brave, Edge, Opera, Vivaldi, Arc) via the official OpenCode Browse extension with `tab-guard` and `approval-gate` protection. |
| **🔒 Secret & Undo Guardrails** | `secrets.mjs` redacts known environment keys from supported request views; `undo-guard` backs up config/project files before destructive writes or `rm` commands; `approval-gate` holds browser publish/send actions until approved in chat. |

---

## 🏗️ Architecture & How It Works

```mermaid
flowchart TB
    User["User (OpenCode Desktop / CLI)"] --> CE["Context Engine Plugin<br/>Memory · Skills · Pruning · Handoff · Secret Guard"]
    CE --> AF["Auto-Failover Plugin<br/>SSE Watchdog · Retry · Idle Recovery · Paid Failback"]
    AF --> Providers["Model Providers<br/>OpenCode Free/Go · OpenRouter · OmniRoute (127.0.0.1:20128) · Direct APIs"]

    subgraph Background["On-Demand Background Stack (opencode-stack-watch)"]
        Sentinel["sentinel.py (60 s loop)<br/>Health Probes · Slow Detection · Go Meter Sync · Memory Index"]
        Lab["model_lab.py (Daily 04:00)<br/>Graded Tasks → ladders.json"]
        Omni["OmniRoute Gateway<br/>Combos · Pool Rotation · Quota Tracking"]
    end

    Lab --> Ladders[("ladders.json + .cooldown_state.json")]
    Sentinel <--> Ladders
    AF <--> Ladders
    Providers <--> Omni

    subgraph Guardrails["Execution Guardrails & MCP"]
        Hooks["verify-claims · approval-gate · undo-guard<br/>tab-guard · subagent-dedupe · godot-headless · rtk"]
        MCP["MCP Servers<br/>context7 · exa · browse · memory"]
    end

    User --> Guardrails
```

### 1. Three-Tier Progressive Disclosure (Minimal Baseline Tokens)
Instead of stuffing 213 skill descriptions and massive system prompts into every request, Zenith splits context into three tiers:

- **Tier 1 (Always loaded):** The 930-byte `AGENTS.md` and **8 core skills** in `~/.config/opencode/skills/` (symlinked on Linux; copied on Windows when symlinks are unavailable).
- **Tier 2 (On demand):** `docs/FULL_DIRECTIVE.md` and `~/.agent-vault/INDEX.md` when specialized workflows are needed.
- **Tier 3 (Targeted):** `~/.agent-vault/skills/<domain>/<name>/SKILL.md` loaded only when explicitly requested (`@skill-name`) or selected by the router.

### 2. Shipped Plugins & Native Tools (`config/plugins/`)

| Plugin | Purpose |
| :--- | :--- |
| **`context-engine`** | Per-turn memory recall (Ollama `embeddinggemma` + BM25 fallback), skill routing/hints, deterministic model-switch handoff (`handoff.mjs`), secret redaction (`secrets.mjs`), cache-aware request pruning (`prune.mjs`), task playbooks, link checks, media-size caps, lesson learning (with `omni-review` → `auto/best-reasoning` → `auto/best-fast` fallback), and browser/tool hints. |
| **`auto-failover`** | Category ladder failover, 120 s SSE no-progress stall watchdog, context-overflow compaction (capped at 2×/10 min), media-budget halving, account-wide quota batch cooldowns, scoped OmniRoute upstream `401` cooldowns, non-chat model exclusion (`omni-image`), `experimental.idle` recovery (`provider.chatgpt-limit`, `provider.quota`, `provider.go-active`, `provider.no-route`), and safe cross-provider paid failback. |
| **`verify-claims`** | Checks edited file mtimes, document figures (`doc-audit`), and video/image outputs (`ffprobe` + frame motion); runs LLM review only on weak free models and automatically skips strong/paid models. |
| **`approval-gate`** | Intercepts `execute.before` to hold browser publishing, posting, bidding, or form-sending actions until explicitly approved in chat (or via `oc-approve`). |
| **`undo-guard`** | Copies targeted config/user files to `~/.local/share/opencode/undo/` before destructive shell `rm`/overwrites or first edits (`undo-list` to inspect). |
| **`tab-guard`** | Protects your existing browser tabs so agents only navigate/close tabs they opened themselves. |
| **`subagent-dedupe`** | Prevents duplicate identical subagent calls when nothing changed in between. |
| **`godot-headless.js`** | Automatically adds `--headless` to agent Godot commands (except `-e`/`--editor`) so desktop alert dialogs never steal focus. |
| **`graphify.js`** & **`rtk.ts`** | Knowledge-graph reminders and `rtk` shell output compression (respecting OpenCode permission rules). |

- **Native media & automation:** `/img` uses native `generate_image`, `/video` uses native `generate_video`, and `/loop` + `/stop` use native `tools.automation.*` (no custom loop binaries or shell sleeps).
- **Configured MCP servers** (`config/opencode.json.template`): `context7` (library/API docs), `exa` (advanced search & batch page reads), `browse` (local `browse mcp` driving your connected browser), and `memory` (local `memory_mcp.py`).

### 3. On-Demand Background Services (Linux)
`install.sh` installs `~/.local/bin/opencode-stack` and enables `opencode-stack-watch.service` while keeping `omniroute.service` and `opencode-sentinel.service` off at boot:
- **When you open OpenCode:** Starts `omniroute`, `sentinel`, and `camofox-browser` (only if you already installed that unit).
- **45 seconds after your last OpenCode window closes:** Runs `opencode-stack down` — stops the services and `opencode service`, and sends `keep_alive: 0` to Ollama so `embeddinggemma` releases RAM/VRAM immediately.
- **Manual control:** `opencode-stack status` · `opencode-stack up` · `opencode-stack down`.

---

## 📥 How to Install

> [!IMPORTANT]
> **Targets OpenCode `2.6.1` or newer.** First installs take **10–30 minutes** because OpenCode and OmniRoute are large downloads. If an install is interrupted, simply re-run the same command — it skips completed steps and repairs the rest.

- **Linux:** Installs Git, Python + pip, unzip, xz, ripgrep, and fd via your package manager (`apt`, `dnf`, `pacman`, `zypper`, `apk`), plus **Node.js 24 LTS** into `~/.local` if missing/outdated. Auto-configures `free-models.env` for `bash`, `zsh`, and `fish`.
- **Isolated Offline Linux Deploy:** Run `ZENITH_OFFLINE=1 ./install.sh` from a local clone to deploy config/skills without package installs, services, or network downloads.
- **Windows:** Installs Git, Node.js LTS, and Python via `winget` (ripgrep and fd optional).

### Method 1: One-Line Installer (Recommended)

**Linux (Ubuntu, Debian, Arch, Fedora, openSUSE, Alpine):**
```bash
curl -fsSL https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/install.sh | bash
```

**Windows (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/windows/install.ps1 | iex
```

### Method 2: Git Clone
```bash
git clone https://github.com/Mimogu/opencode-zenith.git
cd opencode-zenith

# Linux
./install.sh

# Windows
.\windows\install.bat
```

### Method 3: Windows ZIP (No Git Required)
1. Click **`<> Code`** → **Download ZIP** and extract all files (do not run from inside the zip).
2. Open `windows/` → double-click **`install.bat`**.
3. Open a **new** terminal and run `opencode`.

---

## 🔄 How to Update OpenCode Zenith

> [!TIP]
> **API keys are always preserved** (`free-models.env` and Windows User Environment variables are never overwritten), and your previous config is backed up automatically to `~/.config/opencode.bak.<timestamp>` (Linux) or `%USERPROFILE%\.config\opencode.backup-<timestamp>` (Windows).

Re-run the same command you used to install:
- **Linux:** `curl -fsSL https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/install.sh | bash` (or `git pull && ./install.sh`)
- **Windows:** `irm https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/windows/install.ps1 | iex` (or `windows\install.bat`)

Upgrade notes:
- **Vault sync (`config/vault_sync.py`):** Replaced bundled skill folders are backed up under `~/.agent-vault/previous-*`; retired skills (`config/retired-skills.txt`) are moved to `~/.agent-vault/retired-*`. Your own custom skills are untouched.
- **Config merge:** Supported preferences, custom providers, and MCP servers from your existing `opencode.json` are merged automatically.
- **Scheduling:** Stop any legacy Python loop scripts before updating and recreate recurring tasks with `/loop`.

---

## 🔑 Setting Up Free API Keys (Zero-Cost Operation)

All keys are optional — press **Enter** during install to skip any provider you don't use. Keys live in `~/.config/opencode/free-models.env` (Linux) or `%USERPROFILE%\.config\opencode\free-models.env` (Windows):

```bash
# OpenRouter — Free tier (Nemotron 3.5 Super VL, Gemini Flash, Llama, etc.)
# https://openrouter.ai/keys
OPENROUTER_API_KEY=your_key_here

# NVIDIA NIM — Free developer allowance (Nemotron 3.5 Super VL 120B / Ultra 550B)
# https://build.nvidia.com
NVIDIA_API_KEY=your_key_here

# OmniRoute Local Gateway (http://localhost:20128 -> API Keys)
OMNIROUTE_API_KEY=your_key_here
```

- **Rotate keys anytime:** Re-run the installer (press Enter to keep existing keys shown as masked previews) or edit `free-models.env` and restart OpenCode (`opencode service restart`).
- **OmniRoute Dashboard (`http://localhost:20128`):** Connect additional free providers (Google/Antigravity OAuth, Gemini, Groq, SambaNova, Cloudflare Workers AI) under **Providers**.
- **Optional Local Vector Embeddings (Ollama):** Zero-setup BM25 keyword search is enabled by default. For semantic recall, install [Ollama](https://ollama.com) and run `ollama pull embeddinggemma` (~620 MB); `opencode-stack` automatically unloads it 45 s after OpenCode closes.

---

## 🎛️ Subscription-Aware Routing & Failover

Zenith separates **routing authorization** from `opencode.json` via `zenith-config.json` (seeded from [config/zenith-config.example.json](config/zenith-config.example.json) on first install). A missing or invalid policy blocks automated routes.

| `routingProfile` | Allowed Paid Automation | Best For |
| :--- | :--- | :--- |
| **`free-only`** | None | Strict zero-spend operation |
| **`subscription-saver`** *(default)* | None (manual picker only; allows free OpenRouter fallback/subagent when OpenCode is enabled) | Preserving ChatGPT Plus / OpenCode Go quotas for manual turns |
| **`balanced`** | `subagent` + opt-in `balanced` agent Go meter pacing (`subscription.py`) | Pacing OpenCode Go meters automatically with free fallbacks |
| **`maximum-quality`** | `subagent`, `fallback` (with paid-ladder failover & safe cross-provider failback) | Maximum reliability using authorized paid models first, dropping to free only when exhausted |
| **`custom`** | `subagent`, `fallback`, `background` (still excludes `nonFreeModels` from background jobs) | Explicit per-action control |

### Key Routing & Resilience Guarantees
- **Explicit consent:** `providers` lists permitted automatic destinations; `localModels` declares self-hosted models; `nonFreeModels` excludes any gateway/paid route (including `#variant` forms) from free automation and background jobs even under `custom`.
- **Non-chat protection:** `NON_CHAT_MODEL` / `NON_CHAT_RE` prevents image/video/embedding/guard models (such as `omniroute/omni-image`) from entering chat failover chains or sticking as `opencode.json["model"]`.
- **Paid-to-free failover & safe failback:** Under `maximum-quality`, exhausted paid models walk `paidModels` first, drop to free ladders when all paid models are cooling, and fail back safely via `api.session.switchModel` (never mutating `ev.model` across providers inside `experimental.model.resolve`).
- **OpenCode Go meter tracking:** `subscription.py` refreshes `state/subscription.json` under both `balanced` and `maximum-quality` (never under `free-only`), so `goMeterExhausted()` avoids hitting exhausted Go rolling/weekly/monthly meters.
- **Scoped gateway 401s:** A `401` on a single OmniRoute upstream (`omniroute/sambanova/...`) while `OMNIROUTE_API_KEY` is set cools only that upstream prefix, keeping the rest of OmniRoute online.
- **Idle recovery safety net:** `experimental.idle` catches non-retryable `provider.chatgpt-limit`, `provider.quota`, `provider.go-active`, and `provider.no-route` / `ModelUnavailableError` failures, switches to a healthy fallback, and resumes the turn automatically.

---

## 🕹️ Everyday Commands & Cheat Sheet

Open a **new** terminal (so `free-models.env` is loaded) and launch:
```bash
opencode
```

### Essential Slash Commands (27 Shipped)

Full usage examples live in the [Complete Skills Catalog](docs/skills-catalog.md#1-slash-commands-command).

| Category | Commands |
| :--- | :--- |
| **Build, Debug & Test** | `/feature-dev` · `/plan` · `/debug` · `/build-fix` · `/tdd` · `/test-coverage` · `/refactor-clean` · `/verify` · `/eval` · `/scratch` |
| **Review & Security** | `/code-review` · `/review-pr` · `/security-scan` · `/grill-me` |
| **Exploration & Docs** | `/explore` · `/graphify` · `/update-docs` · `/aside` · `/checkpoint` |
| **Media & Automation** | `/img` (`generate_image`) · `/video` (`generate_video`) · `/loop` (`tools.automation.*`) · `/stop` · `/goal` |
| **Harness & Skills** | `/oc-status` · `/lab` · `/skill-create` |

<details>
<summary><b>Expand all 27 slash commands with descriptions & examples</b></summary>

| Command | What it does | Example |
| :--- | :--- | :--- |
| `/aside` | Answer a quick side question without losing context from the current task | `/aside what is the difference between TCP and UDP?` |
| `/build-fix` | Fix build and compiler errors surgically one error at a time | `/build-fix npm run build fails with TS2322 in auth.ts` |
| `/checkpoint` | Save verification state and progress checkpoint | `/checkpoint save where we stopped on the migration` |
| `/code-review` | Review code for quality, security, and maintainability | `/code-review review my staged changes for security issues` |
| `/debug` | Systematic 4-phase root-cause debugging workflow | `/debug the checkout button does nothing on Safari` |
| `/eval` | Run evaluation against acceptance criteria | `/eval check this PR against the acceptance criteria` |
| `/explore` | Explore, locate, and explain codebase features using the explorer subagent | `/explore how does request routing reach the database?` |
| `/feature-dev` | Guided feature development with architecture focus | `/feature-dev add CSV export to the reports page` |
| `/goal` | Autonomous deep-dive execution until objectively verified | `/goal migrate retries to exponential backoff and prove tests pass` |
| `/graphify` | Navigate and query the project's Graphify knowledge graph | `/graphify query "what calls the payment service?"` |
| `/grill-me` | Interactive design alignment interview before major changes | `/grill-me stress-test my checkout redesign before I build it` |
| `/img` | Create or edit an image with native `generate_image` | `/img minimal isometric workshop illustration, square, no text` |
| `/lab` | Run the live model capability lab and recalibrate ladders | `/lab compare the free-model ladders on the fix-bug task` |
| `/loop` | Schedule a recurring task with native automations | `/loop 30m check system health and record to scan-report.md` |
| `/oc-status` | Show live harness status (models, ladders, cooldowns, services, memory) | `/oc-status` |
| `/plan` | Create implementation plan with blast-radius analysis | `/plan propose a rollout for the auth rewrite` |
| `/refactor-clean` | Remove dead code and consolidate duplicates | `/refactor-clean src/legacy` |
| `/review-pr` | Review correctness, tests, types, and security with bundled reviewers | `/review-pr 42 --focus=tests` |
| `/scratch` | Run an isolated scratch script to test an API or reproduction | `/scratch test the date-parsing edge case in Python` |
| `/security-scan` | Audit agent, hook, MCP, permission, and secret surfaces | `/security-scan audit the MCP servers and permissions` |
| `/skill-create` | Generate reusable skills from git history or workflows | `/skill-create turn our release checklist into a skill` |
| `/stop` | Pause or delete a native automation scheduled by `/loop` | `/stop pause the health-scan loop` |
| `/tdd` | Enforce TDD workflow with 80%+ coverage | `/tdd write the tests, then implement the discount rule` |
| `/test-coverage` | Analyze and improve test coverage | `/test-coverage raise coverage on src/billing` |
| `/update-docs` | Update documentation for recent changes | `/update-docs document the new API flags` |
| `/verify` | Run 6-phase mechanical verification pipeline with raw exit codes | `/verify` |
| `/video` | Create a video with native `generate_video` | `/video a paper plane looping over a desk, 5 seconds, silent` |

</details>

---

## 🌐 Browser Remote Control & Extension Setup

Zenith routes web tasks by tool (defined in [config/CONNECTORS.md](config/CONNECTORS.md) and `config/agents/browser.md`):

| Job | Tool |
| :--- | :--- |
| **Discover sources** | Native `websearch` (Exa provider) |
| **Read a known URL** | Native `webfetch` |
| **Advanced search / batch reads** | Exa MCP (`web_search_exa` / `web_fetch_exa`) |
| **Library / API docs** | Context7 MCP via `@docs-lookup` subagent |
| **Interactive / signed-in pages in your real browser** | `browse` MCP via the OpenCode Browse extension (`tab-guard` + `approval-gate` enforced) |
| **Inspect page in Rune UI** | `rune` browser tools (`search({ namespace: "rune", query: "browser" })`) |
| **Delegate a full web task** | `browser` subagent (`config/agents/browser.md`) |

**One-time extension setup (Chromium browsers — Chrome, Brave, Edge, Opera, Vivaldi, Arc):**
1. Install the [OpenCode Browse extension](https://chromewebstore.google.com/detail/mfnicocicmmlkpjnaffgihfjhdgjkdjg) (on Edge, click *"Allow extensions from other stores"* → *"Add to Edge"*).
2. Open your target site, sign in yourself, and click the extension icon to connect.
3. Optional extension **Options**: set **Collapse agent groups** to `Never` and choose whether agents open tabs in `Your window` or `Own window`.

---

## 📚 Complete Skills Catalog (213 Skills)

Zenith bundles **213 skills** across **19 vault domains**. See the full per-skill reference in the [Complete Skills Catalog](docs/skills-catalog.md) (including the [alphabetical index of all 213 skills](docs/skills-catalog.md#alphabetical-index-of-all-213-skills)).

- **Auto-loaded Core (8):** [`brainstorming`](docs/skills-catalog.md#skill-brainstorming), [`code-review`](docs/skills-catalog.md#skill-code-review), [`find-skills`](docs/skills-catalog.md#skill-find-skills), [`git-workflow`](docs/skills-catalog.md#skill-git-workflow), [`plans`](docs/skills-catalog.md#skill-plans), [`skill-creator`](docs/skills-catalog.md#skill-skill-creator), [`systematic-debugging`](docs/skills-catalog.md#skill-systematic-debugging), [`verification-before-completion`](docs/skills-catalog.md#skill-verification-before-completion).
- **On-Demand Vault Domains (18 additional domains, 205 skills):**

| Vault Domain | Count | Highlights |
| :--- | :---: | :--- |
| `engineering` | 42 | `api-and-interface-design`, `context-budget`, `context-engineering`, `docker-infra`, `owasp-security`, `performance-profiling`, `thermo-review` |
| `godot` | 22 | `godot4-dev`, `godot-gdscript`, `godot-3d-essentials`, `godot-shaders`, `godot-jolt-physics`, `godot-voxel-tools` |
| `data-science` | 19 | `data-analyze`, `data-build-dashboard`, `ml-workflow`, `experiment-and-inference`, `pdf`, `docx`, `pptx`, `xlsx` |
| `gamedev-core` | 19 | `game-ai`, `game-feel`, `level-design`, `shader-programming`, `procedural-gen`, `save-systems` |
| `academic` | 15 | `academic-paper`, `deep-research`, `web-research`, `scientific-writing`, `statistical-analysis` |
| `threejs` | 12 | `threejs-fundamentals`, `threejs-lighting`, `threejs-shaders`, `threejs-postprocessing` |
| `web-dev` | 10 | `frontend-design`, `modern-web-guidance`, `typescript-best-practices`, `supabase`, `browser-automation` |
| `gamedev-genres` | 9 | `fps-shooter`, `platformer`, `roguelike`, `rpg`, `tower-defense`, `visual-novel` |
| `roblox` | 9 | `roblox-luau`, `roblox-networking`, `roblox-datastores`, `roblox-studio-dev` |
| `unity` | 9 | `unity-csharp-scripting`, `unity-physics`, `unity-build-pipeline`, `unity-navmesh` |
| `gamedev-workflows` | 7 | `game-loop`, `game-jam`, `prototype-fast`, `steam-publish`, `itch-publish` |
| `media-audio` | 7 | `ffmpeg`, `canvas-design`, `algorithmic-art`, `edge-tts`, `remotion-best-practices` |
| `verification-debugging` | 7 | `debugging-strategies`, `parallel-debugging`, `playwright-best-practices`, `test-driven-development`, `verification-loop` |
| `unreal` | 6 | `unreal-cpp-gameplay`, `unreal-blueprints`, `unreal-niagara`, `unreal-behavior-trees` |
| `other-engines` | 5 | `bevy-ecs`, `defold-core`, `ebitengine-game`, `love2d-core`, `pygame-core` |
| `minecraft` | 3 | `mcfunction-builder`, `dual-viewport-ui`, `voxel-craft-cad` |
| `web-engines` | 3 | `phaser-core`, `phaser-arcade-physics`, `pixijs-rendering` |
| `blender-3d` | 1 | `blender-image-to-3d` |

> [!NOTE]
> `image-gen` and `video-gen` were retired in favor of native `/img` (`generate_image`) and `/video` (`generate_video`). See `config/retired-skills.txt`.

---

## 🧪 Diagnostics, Testing & Release Checks

### Everyday Diagnostic CLIs (Zero Model Calls)
```bash
~/.config/opencode/bin/zenith-doctor           # Policy, config, plugins, MCP, and env health check
~/.config/opencode/oc-status.py                # Live ladders, cooldowns, services, memory & Ollama status
~/.config/opencode/bin/zenith-cache --days 7   # Prompt-cache read/write ratios by model
~/.config/opencode/bin/zenith-usage --days 7   # Rolling token & step totals
bun ~/.config/opencode/plugins/context-engine/route-cli.mjs "your prompt"  # Dry-run skill & memory routing
```

### Full Verification Suite (Repository)
The bundle ships **27 commands**, **24 agent definitions** (23 active + 1 retired alias `explore`), and **213 skills** (see [agent inventory](docs/skills-catalog.md#agent-inventory) and [audit report](docs/audit-report.md)):

```bash
# Static repo audit (JSON/YAML/frontmatter + internal markdown links)
python3 scripts/audit.py

# Type checking (0 errors)
pyright

# Python unit suites
cd config && for t in tests/test_*.py; do PYTHONPATH=. python3 "$t"; done

# Node skill-router suite (19 tests) & Bun harness suites (229 tests across 19 files)
node --test tests/test_skill_router.mjs
bun test ./tests/*.test.mjs

# Disposable-HOME Linux smoke test (requires bwrap, script, curl, opencode CLI)
cd .. && scripts/smoke-linux.sh
```

---

## ❓ Frequently Asked Questions & Troubleshooting

<details>
<summary><b>I get <code>401: No cookie auth credentials found</code> from OpenRouter</b></summary>
OpenRouter returns this when no <code>Authorization: Bearer</code> header is present. Open a <b>new</b> terminal so your shell loads <code>~/.config/opencode/free-models.env</code>, restart OpenCode (<code>opencode service stop && opencode service start</code>), and verify <code>echo "${#OPENROUTER_API_KEY}"</code> is non-zero.
</details>

<details>
<summary><b>Do background services or Ollama stay running after I close OpenCode?</b></summary>
On Linux, <code>opencode-stack-watch.service</code> stops <code>omniroute</code>, <code>sentinel</code>, any installed <code>camofox-browser</code> unit, and <code>opencode service</code> <b>45 seconds</b> after the last OpenCode window closes, and sends <code>keep_alive: 0</code> to Ollama so <code>embeddinggemma</code> unloads from RAM/VRAM immediately.
</details>

<details>
<summary><b>How do I invoke a vault skill?</b></summary>
Mention <code>@skill-name</code> in your prompt. The 8 core skills are always loaded; the remaining 205 are indexed in <code>~/.agent-vault/INDEX.md</code> and loaded on demand.
</details>

<details>
<summary><b>Can I use paid models (Claude, GPT, OpenCode Go) alongside free models?</b></summary>
Yes. Add provider keys to <code>free-models.env</code> or connect accounts in OmniRoute (<code>http://localhost:20128</code>), and configure <code>routingProfile</code> + <code>paidModels</code> in <code>zenith-config.json</code>.
</details>

<details>
<summary><b>Why did my session switch models mid-turn?</b></summary>
<code>auto-failover</code> automatically fails over on rate limits, 5xx errors, 120 s SSE stalls, or unavailable routes, and <code>handoff.mjs</code> injects a deterministic handoff brief so the new model continues without losing context. Check <code>~/.config/opencode/failover.log</code> or run <code>oc-status.py</code> for details.
</details>

<details>
<summary><b>Will OpenCode open Godot windows on my desktop?</b></summary>
No. The <code>godot-headless</code> plugin injects <code>--headless</code> on agent Godot invocations unless <code>-e</code>/<code>--editor</code> is explicitly requested.
</details>

---

## 🗑️ How to Uninstall

Cleanly stops background services (`opencode-stack-watch`, `omniroute`, `sentinel`, benchmark timers), removes managed helpers (`browser-ctl`, `opencode-stack`), preserves `~/.agent-vault`, and prompts before deleting `~/.config/opencode` or saved API keys.

> [!NOTE]
> Base runtimes (**Git, Python, Node.js, Bun**) and the `opencode` CLI stay installed.

- **Linux:** `curl -fsSL https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/uninstall.sh | bash`
- **Windows (PowerShell):** `irm https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/windows/uninstall.ps1 | iex`
- **Local Clone / ZIP:** `./uninstall.sh` (Linux) or `uninstall.bat` (Windows)

---

## 📄 License

Distributed under the **MIT License**. See [LICENSE](LICENSE) for details.
