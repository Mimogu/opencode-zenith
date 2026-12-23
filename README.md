<div align="center">

# 🚀 OpenCode Zenith

**The Turnkey, Self-Healing Multi-Agent Distribution for [OpenCode](https://opencode.ai)**

*Zero-cost resilient failover ladders · Cross-turn prompt-cache locking · 290 progressive-disclosure skills · Mechanical thrash circuit breaker · Daily live capability benchmarks · On-demand background stack · Real desktop browser control*

[![OpenCode](https://img.shields.io/badge/OpenCode-%E2%89%A5%202.6.7-0ea5e9?style=for-the-badge)](https://opencode.ai)
[![Skills](https://img.shields.io/badge/Skills-290%20(8%20Core%20%2B%20282%20Vault)-8b5cf6?style=for-the-badge)](docs/skills-catalog.md)
[![Commands](https://img.shields.io/badge/Slash%20Commands-27-10b981?style=for-the-badge)](#-everyday-commands--cheat-sheet)
[![Agents](https://img.shields.io/badge/Agents-23%20Active-f59e0b?style=for-the-badge)](docs/skills-catalog.md#agent-inventory)
[![Platforms](https://img.shields.io/badge/Platforms-Linux%20%7C%20Windows-64748b?style=for-the-badge)](#-how-to-install)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=for-the-badge)](LICENSE)

Created & Maintained by **[Mimogu](https://github.com/Mimogu)**

[Why Zenith](#-why-opencode-zenith) · [Architecture](#-architecture--how-it-works) · [Frontier Upgrades](#-frontier-agentic-ai-upgrades) · [Install](#-how-to-install) · [Routing & Failover](#-subscription-aware-routing--failover) · [Commands](#-everyday-commands--cheat-sheet) · [Browser](#-browser-remote-control--extension-setup) · [Skills](#-complete-skills-catalog-290-skills) · [Diagnostics](#-diagnostics-testing--release-checks) · [FAQ](#-frequently-asked-questions--troubleshooting)

</div>

---

## ✨ Why OpenCode Zenith?

Standard AI coding assistants either burn through expensive subscriptions, invalidate prompt caches across turns, or spin endlessly on broken edits and free-tier rate limits. **OpenCode Zenith** turns OpenCode v2.6.7+ into a self-healing, cache-locked engineering harness:

| Pillar | What Zenith Does |
| :--- | :--- |
| **🛡️ Self-Healing v2.6.7 Failover & Failback** | Subscribes natively to `session.execution.failed` + `retry` + `experimental.step` to recover automatically from `429`, `5xx`, stalls (`120 s` SSE watchdog), context overflow, `QuotaExceeded`, `provider.chatgpt-limit`, `provider.go-active`, `ModelUnavailableError`, and OmniRoute `ECONNREFUSED` (auto-restarting `omniroute.service`). Safe cross-provider paid failback via `switchModel` and scoped OmniRoute upstream `401` cooldowns prevent cascading outages. |
| **⚡ Cross-Turn Prompt-Cache Locking & Observation Masking** | Pins finalized `<system-reminder>` turn envelopes (`turnEnvelopes`), freezes `ev.system` mid-session, enables native V2 `warming` + Anthropic `cacheFormat`, and applies cache-aligned `CHUNK=10` observation masking with cross-epoch stale-read tombstoning. |
| **🧠 Mechanical Thrash Breaker & Post-Edit Micro-Sensor** | `ThrashCircuitBreaker` intercepts repeated error streaks, blind consecutive edit failures, and `A <-> B` ping-pong loops in `execute.before`; `post-edit-sensor.mjs` checks syntax/symbols in `<2 ms` (`Bun.Transpiler` / `JSON` / `TOML` / `ruff` / `bash -n`) immediately on `execute.after` with zero byte overhead on clean edits. |
| **🤝 Deterministic Handoffs & Compaction Ledger** | `handoff.mjs` injects seamless single-persona model-switch briefs (stripping foreign reasoning signatures) and anchors V2 `compaction` requests with a pre-pruned `## Verified Workspace Ledger` of modified files, todos, exit codes, and session dead ends. |
| **📚 Progressive-Disclosure Skill Vault** | **290 bundled skills** across **24 domains** — only **8 core skills** load at startup (`~/.config/opencode/skills/`); the other **282** stay indexed in `~/.agent-vault/INDEX.md` and load strictly on demand. |
| **📊 Daily Live Capability Benchmarks & Diverse Verification** | `model_lab.py` grades real coding, debugging, exploration, and planning tasks daily, filters `excludedModels` / `weakModels`, and enforces author/verifier model diversity (`sync_agents`) so `verifier` runs on an independent model family from `build`. |
| **🌐 Real Desktop Browser Control & Guardrails** | Drives your logged-in Chromium browser via OpenCode Browse (`browse mcp`) with `tab-guard`, `approval-gate` (refunding approvals if held downstream), `undo-guard` (25 MB cap + `rtk` unwrapping), and `secrets.mjs` redaction. |
| **🔋 On-Demand Stack Auto-Shutdown** | On Linux, `opencode-stack-watch.service` runs `omniroute` and `sentinel` only while an OpenCode client is open, and cleanly stops services + unloads Ollama's `embeddinggemma` (`keep_alive: 0`) **45 seconds** after the last window closes. |

---

## 🏗️ Architecture & How It Works

```mermaid
flowchart TB
    User["User (OpenCode Desktop / CLI v2.6.7+)"] --> CE["Context Engine Plugin<br/>Cache Lock · Memory · Skills · Effort Router · ACI Viewport · Compaction Ledger"]
    CE --> AF["Auto-Failover Plugin<br/>SSE Watchdog · Retry · session.execution.failed · experimental.step · Paid Failback"]
    AF --> Providers["Model Providers<br/>OpenCode Free/Go · OmniRoute (127.0.0.1:20128) · OpenRouter · NVIDIA NIM · Direct APIs"]

    subgraph Background["On-Demand Background Stack (opencode-stack-watch)"]
        Sentinel["sentinel.py (60 s loop)<br/>Health Probes · Direct Service HTTP · Go Meter Sync · Ledger GC"]
        Lab["model_lab.py (Daily 04:00)<br/>Graded Tasks → ladders.json"]
        Omni["OmniRoute Gateway<br/>Cross-Family Combos · Pool Rotation · Quota Tracking"]
    end

    Lab --> Ladders[("ladders.json + .cooldown_state.json")]
    Sentinel <--> Ladders
    AF <--> Ladders
    Providers <--> Omni

    subgraph Guardrails["Execution Guardrails & V2 MCP"]
        Hooks["thrash-breaker · post-edit-sensor · read-viewport · verify-claims<br/>approval-gate · undo-guard · tab-guard · subagent-dedupe · godot-headless · rtk"]
        MCP["V2 MCP Servers (10m exec timeout)<br/>context7 · exa · browse · memory"]
    end

    User --> Guardrails
```

### 1. Three-Tier Progressive Disclosure (Minimal Baseline Tokens)
Instead of stuffing 290 skill descriptions and massive system prompts into every request, Zenith splits context into three tiers:

- **Tier 1 (Always loaded):** The compact `AGENTS.md` and **8 core skills** in `~/.config/opencode/skills/` (symlinked on Linux; copied on Windows when symlinks are unavailable).
- **Tier 2 (On demand):** `docs/FULL_DIRECTIVE.md` and `~/.agent-vault/INDEX.md` when specialized workflows are needed.
- **Tier 3 (Targeted):** `~/.agent-vault/skills/<domain>/<name>/SKILL.md` loaded only when explicitly requested (`@skill-name`) or matched by the hybrid BM25 + semantic router (`90` regex routes + `106` multi-query embedding exemplars).

### 2. Shipped Plugins & Native Tools (`config/plugins/`)

| Plugin | Purpose |
| :--- | :--- |
| **`context-engine`** | Shared singleton memory/skill/playbook/lesson indexes (`embeddinggemma` + BM25 fallback), `turnEnvelopes` cross-turn prompt-cache locking, cache-aligned `CHUNK=10` observation masking & stale-read tombstoning (`prune.mjs`), `ThrashCircuitBreaker` (`guards.mjs`), adaptive reasoning `effort-router.mjs`, `<2 ms` `post-edit-sensor.mjs`, SWE-agent `read-viewport.mjs`, deterministic model-switch handoff & compaction ledger (`handoff.mjs`), secret redaction (`secrets.mjs`), and media caps. |
| **`auto-failover`** | Category ladder failover, 120 s SSE no-progress stall watchdog, context-overflow compaction, `session.execution.failed` non-retryable error recovery, `experimental.step` turn-boundary tracking, account-wide quota batch cooldowns, scoped OmniRoute upstream `401` cooldowns, background `omniroute.service` self-restart on `ECONNREFUSED`, and safe cross-provider paid failback. |
| **`verify-claims`** | Checks edited file mtimes, document figures (`doc-audit`), and video/image outputs (`ffprobe` + frame motion); runs normalized `0–100` lab-calibrated LLM review only on weak free models and automatically skips strong/paid models. |
| **`approval-gate`** | Intercepts `execute.before` to hold browser publishing, posting, bidding, or form-sending actions until explicitly approved in chat (or via `oc-approve`), automatically refunding single-use approvals if a downstream guard holds execution. |
| **`undo-guard`** | Copies targeted config/project files (capped at 25 MB/file, skipping `.git`/`node_modules`/build dirs, and unwrapping `rtk` prefixes) to `~/.local/share/opencode/undo/` before destructive shell `rm`/overwrites or first edits (`undo-list` to inspect). |
| **`tab-guard`** | Protects your existing browser tabs so agents only navigate/close tabs they opened themselves. |
| **`subagent-dedupe`** | Prevents duplicate identical subagent calls when nothing changed in between while preserving configured specialist subagent models (`vision`, reviewers). |
| **`godot-headless.js`** | Automatically adds `--headless` to multiline and `timeout`-prefixed agent Godot commands (except `-e`/`--editor`) so desktop windows never steal focus. |
| **`graphify.js`** & **`rtk.ts`** | Permission-safe post-execution knowledge-graph hints (`execute.after`) and cloned-input `rtk` shell output compression. |

---

## 🧠 Frontier Agentic AI Upgrades

OpenCode Zenith integrates **7 state-of-the-art agentic harness upgrades** built natively for OpenCode v2.6.7 hooks:

1. **Cross-Turn Prompt-Cache Prefix Locking (`turnEnvelopes` + Immutable `ev.system`):** Freezes finalized `<system-reminder>` envelopes per `(sessionID, userMsgId)` across subsequent turns, routes mid-turn step notices through `experimental.step`, and keeps `ev.system` immutable when provider prompt caching is active—eliminating follow-up turn cache invalidations.
2. **Cache-Aligned Observation Masking & Stale-Read Tombstoning (`prune.mjs`):** Uses a `CHUNK = 10` / `KEEP = 10` watermark (activating at `48k` tokens or `35%` utilization) so 9 out of 10 steps retain a 100% byte-identical prefix while replacing obsolete pre-edit file reads with compact tombstones (`[Stale read of <path> superseded at step #<j>]`) and summarizing aged resolved shell error logs.
3. **Mechanical Trajectory Stuck Detector & Thrash Circuit Breaker (`guards.mjs`):** Tracks a 16-event normalized ring buffer per session and mechanically holds execution in `execute.before` on `>= 3` identical normalized error signatures (exempting decreasing test-failure counts), `>= 2` consecutive blind `edit` failures on the same file (locking until `read(path)` is called), and period-2 `A <-> B` ping-pong loops.
4. **Deterministic Ground-Truth Compaction Anchor (`handoff.mjs`):** Runs emergency observation pruning on the compaction view and injects a secret-redacted `## Verified Workspace Ledger` (modified/inspected files, active todos, recent commands + exit codes, `>= 2x` dead-end commands, loaded skills, and recalled memory facts) into native V2 `compaction`.
5. **Cache-Safe Adaptive Reasoning Effort Router (`effort-router.mjs`):** Classifies each step in `<0.2 ms` (`low` for explore/gather/lookup, `medium` for routine authoring, `high` for architecture/review/step-1 debugging or immediately after any failed command/tool step) while keeping Claude thinking blocks active so signed thinking histories stay cache-valid.
6. **Zero-Turn-Waste Post-Edit Syntax & Symbol Micro-Sensor (`post-edit-sensor.mjs`):** Validates edited `.json`, `.toml`, `.js`/`.mjs`/`.ts`/`.tsx` (in-process `Bun.Transpiler` in `<2 ms`), `.py` (`ruff --select=E9,F63,F7,F82` / `py_compile`), and `.sh` (`bash -n`) in `execute.after` before DB persistence—appending **0 bytes** when clean and immediate `<file>:<line>` diagnostics when broken.
7. **SWE-Agent ACI Viewport & Structural Symbol-Outline Guard (`read-viewport.mjs`):** Passes normal reads (`<= 28 KB`) and targeted `offset`/`limit` slices (`<= 60 KB`) untouched, while transforming accidental multi-megabyte full-file dumps into `L1–120 Head + Line-Numbered Symbol/Heading Map + Tail + exact read(offset, limit) coordinates`.

---

## 📥 How to Install

> [!IMPORTANT]
> **Targets OpenCode `2.6.7` or newer.** First installs take **10–30 minutes** because OpenCode and OmniRoute are large downloads. If an install is interrupted, simply re-run the same command — it skips completed steps and repairs the rest.

- **Linux:** Installs Git, Python + pip, unzip, xz, ripgrep, and fd via your package manager (`apt`, `dnf`, `pacman`, `zypper`, `apk`), plus **Node.js 24 LTS** into `~/.local` if missing/outdated. Auto-configures `0600`-protected `free-models.env` for `bash`, `zsh`, and `fish`, and symlinks all 12 Zenith CLI tools into `~/.local/bin`.
- **Isolated Offline Linux Deploy:** Run `ZENITH_OFFLINE=1 ./install.sh` from a local clone to deploy config/skills without package installs, services, or network downloads.
- **Windows:** Installs Git, Node.js LTS, and Python via `winget` (ripgrep and fd optional) and initializes `%USERPROFILE%\.agent-vault`.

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
- **Config merge:** Supported preferences, custom providers, and MCP servers from your existing `opencode.json` are merged automatically into the V2 template (`agents.title`, `agents.compaction`, `warming`, `watcher`, `tool_output`, and 10-minute MCP execution timeouts).

---

## 🔑 Setting Up Free API Keys (Zero-Cost Operation)

All keys are optional — press **Enter** during install to skip any provider you don't use. Keys live in `~/.config/opencode/free-models.env` (`0600` permissions on Linux) or `%USERPROFILE%\.config\opencode\free-models.env` (Windows):

```bash
# OpenRouter — Free tier (Nemotron 3.5 Super VL, Ultra 550B, Flint v1.1, etc.)
# https://openrouter.ai/keys
OPENROUTER_API_KEY=your_key_here

# NVIDIA NIM — Free developer allowance (Nemotron 3.5 Super VL 120B / Ultra 550B)
# https://build.nvidia.com
NVIDIA_API_KEY=your_key_here

# OmniRoute Local Gateway (http://localhost:20128 -> API Keys)
OMNIROUTE_API_KEY=your_key_here
```

- **Rotate keys anytime:** Re-run the installer (press Enter to keep existing keys shown as masked previews) or edit `free-models.env` and restart OpenCode (`opencode service restart`).
- **OmniRoute Dashboard (`http://localhost:20128`):** Connect additional free providers (Gemini AI Studio, NVIDIA NIM, Groq, OpenRouter, xKiro) under **Providers**. `config/omniroute-combos.json` seeds cross-family priority combos (`omni-code`, `omni-review`, `omni-explore`, `omni-quick`, `zenith-free-fallback`).
- **Optional Local Vector Embeddings (Ollama):** Zero-setup BM25 keyword search is enabled by default. For semantic recall, install [Ollama](https://ollama.com) and run `ollama pull embeddinggemma` (~620 MB); `opencode-stack` automatically unloads it 45 s after OpenCode closes.

---

## 🎛️ Subscription-Aware Routing & Failover

Zenith separates **routing authorization** from `opencode.json` via `zenith-config.json` (seeded from [config/zenith-config.example.json](config/zenith-config.example.json) on first install). A missing or invalid policy blocks automated routes.

| `routingProfile` | Allowed Paid Automation | Best For |
| :--- | :--- | :--- |
| **`free-only`** | None | Strict zero-spend operation |
| **`subscription-saver`** *(default)* | None (manual picker only; allows free OpenRouter/NVIDIA/OmniRoute fallback & subagents) | Preserving ChatGPT Plus / OpenCode Go quotas for manual turns |
| **`balanced`** | `subagent` + opt-in `balanced` agent Go meter pacing (`subscription.py`) | Pacing OpenCode Go meters automatically with free fallbacks |
| **`maximum-quality`** | `subagent`, `fallback` (with paid-ladder failover & safe cross-provider failback) | Maximum reliability using authorized paid models first, dropping to free only when exhausted |
| **`custom`** | Explicit `paidActions` (`subagent`, `fallback`; background/default jobs remain strictly free-only) | Explicit per-action control |

### Key Routing & Resilience Guarantees
- **Positive billing classification & explicit exclusions:** `isPaidModel()` classifies paid routes positively (never escalating free `nvidia/*`, `explabs/*`, `opencode/big-pickle`, or `excludedModels` failures onto paid ladders). `excludedModels` and `nonFreeModels` (including `#variant` forms) are blocked across live routing, `bin/see`, `adaptive.py`, and `model_lab.py`.
- **Author/verifier independence:** `oclib.sync_agents()` assigns `review`-category subagents (`verifier`, `code-reviewer`, `security-reviewer`) to an independent healthy model from `build` whenever two or more healthy routes exist.
- **Zero-churn daemon health:** `sentinel.py` and `subscription.py` query the local OpenCode service over direct HTTP (`service.json`) without workspace directory headers—preventing background MCP workspace spawn/evict churn—while garbage-collecting expired `.cooldown_state.json` entries and resetting all `opencode/*-free` account-limit entries together when daily quotas refresh.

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

## 📚 Complete Skills Catalog (290 Skills)

Zenith bundles **290 skills** across **24 vault domains**. See the full per-skill reference in the [Complete Skills Catalog](docs/skills-catalog.md) (including the [alphabetical index of all 290 skills](docs/skills-catalog.md#alphabetical-index-of-all-290-skills)).

- **Auto-loaded Core (8):** [`brainstorming`](docs/skills-catalog.md#skill-brainstorming), [`code-review`](docs/skills-catalog.md#skill-code-review), [`find-skills`](docs/skills-catalog.md#skill-find-skills), [`git-workflow`](docs/skills-catalog.md#skill-git-workflow), [`plans`](docs/skills-catalog.md#skill-plans), [`skill-creator`](docs/skills-catalog.md#skill-skill-creator), [`systematic-debugging`](docs/skills-catalog.md#skill-systematic-debugging), [`verification-before-completion`](docs/skills-catalog.md#skill-verification-before-completion).
- **On-Demand Vault Domains (23 additional domains, 282 skills):**

| Vault Domain | Count | Highlights |
| :--- | :---: | :--- |
| `omniroute` | 45 | `omni-combos-routing`, `omni-providers`, `omni-resilience`, `omni-cache`, `omni-mcp`, `cli-routing`, `cli-health` |
| `engineering` | 42 | `api-and-interface-design`, `context-budget`, `context-engineering`, `docker-infra`, `owasp-security`, `performance-profiling`, `thermo-nuclear-review` |
| `godot` | 22 | `godot4-dev`, `godot-gdscript`, `godot-3d-essentials`, `godot-shaders`, `godot-jolt-physics`, `godot-voxel-tools` |
| `data-science` | 19 | `data-analyze`, `data-build-dashboard`, `ml-workflow`, `experiment-and-inference`, `pdf`, `docx`, `pptx`, `xlsx` |
| `gamedev-core` | 19 | `game-ai`, `game-feel`, `level-design`, `shader-programming`, `procedural-gen`, `save-systems` |
| `media-audio` | 19 | `ffmpeg`, `remotion-best-practices`, `canvas-design`, `algorithmic-art`, `edge-tts`, `kling-t2v-cinematography`, `anime-fight-directing` |
| `academic` | 15 | `academic-paper`, `deep-research`, `web-research`, `scientific-writing`, `statistical-analysis` |
| `threejs` | 12 | `threejs-fundamentals`, `threejs-lighting`, `threejs-shaders`, `threejs-postprocessing` |
| `web-dev` | 10 | `frontend-design`, `modern-web-guidance`, `typescript-best-practices`, `supabase`, `browser-automation` |
| `gamedev-genres` | 9 | `fps-shooter`, `platformer`, `roguelike`, `rpg`, `tower-defense`, `visual-novel` |
| `roblox` | 9 | `roblox-luau`, `roblox-networking`, `roblox-datastores`, `roblox-studio-dev` |
| `unity` | 9 | `unity-csharp-scripting`, `unity-physics`, `unity-build-pipeline`, `unity-navmesh` |
| `gamedev-workflows` | 7 | `game-loop`, `game-jam`, `prototype-fast`, `steam-publish`, `itch-publish` |
| `verification-debugging` | 7 | `debugging-strategies`, `parallel-debugging`, `playwright-best-practices`, `test-driven-development`, `verification-loop` |
| `minecraft` | 6 | `mcfunction-builder`, `minecraft-datapack`, `minecraft-modding`, `minecraft-resource-pack`, `voxel-craft-cad` |
| `unreal` | 6 | `unreal-cpp-gameplay`, `unreal-blueprints`, `unreal-niagara`, `unreal-behavior-trees` |
| `blender-3d` | 5 | `blender-modeling`, `blender-animation`, `blender-image-to-3d`, `design-game-encounters`, `story-sense` |
| `other-engines` | 5 | `bevy-ecs`, `defold-core`, `ebitengine-game`, `love2d-core`, `pygame-core` |
| `productivity` | 4 | `incident-triage`, `problem-decomposition`, `shell-automation`, `technical-writing` |
| `design-creative` | 3 | `creative-direction`, `desktop-ricing-design`, `visual-design-taste` |
| `prompt-engineering` | 3 | `prompt-architect`, `prompt-optimizer`, `visual-media-prompting` |
| `token-efficiency` | 3 | `model-routing-economy`, `prompt-cache-engineering`, `token-budget-playbook` |
| `web-engines` | 3 | `phaser-core`, `phaser-arcade-physics`, `pixijs-rendering` |

> [!NOTE]
> `image-gen` and `video-gen` were retired in favor of native `/img` (`generate_image`) and `/video` (`generate_video`). See `config/retired-skills.txt`.

---

## 🧪 Diagnostics, Testing & Release Checks

### Everyday Diagnostic CLIs (Strictly Read-Only, Zero Model Calls)
```bash
zenith-doctor                  # Policy, config, plugins, V2 MCP, and env health check
~/.config/opencode/oc-status.py # Read-only live ladders, cooldowns, services, memory & Ollama status
zenith-cache --days 7          # Prompt-cache read/write ratios by model
zenith-usage --days 7          # Rolling token & step totals
bun ~/.config/opencode/plugins/context-engine/route-cli.mjs "your prompt"  # Dry-run skill & memory routing
```

### Full Verification Suite (Repository)
The bundle ships **27 commands**, **23 active agent definitions**, and **290 skills** (see [agent inventory](docs/skills-catalog.md#agent-inventory)):

```bash
# Static repo + installed vault audit (JSON/YAML/frontmatter + internal markdown links)
python3 scripts/audit.py --installed

# Type checking & Python linting (0 errors)
pyright
ruff check --select=F,B,PLE,E7,E9 config/*.py config/lib/*.py config/tools/*.py config/tests/*.py

# Python unit suite (120 tests)
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s config/tests

# Node skill-router suite (19 tests) & Bun harness suites (269 tests across 22 files)
node --test config/tests/test_skill_router.mjs
bun test config/tests/*.test.mjs

# Disposable-HOME Linux smoke test (requires bwrap, script, curl, opencode CLI)
scripts/smoke-linux.sh
```

---

## ❓ Frequently Asked Questions & Troubleshooting

<details>
<summary><b>I get <code>401: No cookie auth credentials found</code> from OpenRouter</b></summary>
OpenRouter returns this when no <code>Authorization: Bearer</code> header is present. Open a <b>new</b> terminal so your shell loads <code>~/.config/opencode/free-models.env</code>, restart OpenCode (<code>opencode service restart</code>), and verify <code>echo "${#OPENROUTER_API_KEY}"</code> is non-zero.
</details>

<details>
<summary><b>Do background services or Ollama stay running after I close OpenCode?</b></summary>
On Linux, <code>opencode-stack-watch.service</code> stops <code>omniroute</code>, <code>sentinel</code>, any installed <code>camofox-browser</code> unit, and <code>opencode service</code> <b>45 seconds</b> after the last OpenCode window closes, and sends <code>keep_alive: 0</code> to Ollama so <code>embeddinggemma</code> unloads from RAM/VRAM immediately.
</details>

<details>
<summary><b>How do I invoke a vault skill?</b></summary>
Mention <code>@skill-name</code> in your prompt (or just describe your task—Zenith's hybrid router automatically injects matching skills). The 8 core skills are always loaded; the remaining 282 are indexed in <code>~/.agent-vault/INDEX.md</code> and loaded on demand.
</details>

<details>
<summary><b>Can I use paid models (Claude, GPT, OpenCode Go) alongside free models?</b></summary>
Yes. Add provider keys to <code>free-models.env</code> or connect accounts in OmniRoute (<code>http://localhost:20128</code>), and configure <code>routingProfile</code> + <code>paidModels</code> in <code>zenith-config.json</code>.
</details>

<details>
<summary><b>Why did my session switch models mid-turn?</b></summary>
<code>auto-failover</code> automatically fails over on rate limits, 5xx errors, 120 s SSE stalls, or <code>session.execution.failed</code> events, and <code>handoff.mjs</code> injects a seamless single-persona handoff brief so the new model continues without losing context or mentioning the swap. Check <code>~/.config/opencode/failover.log</code> or run <code>oc-status.py</code> for details.
</details>

<details>
<summary><b>Will OpenCode open Godot windows on my desktop?</b></summary>
No. The <code>godot-headless</code> plugin injects <code>--headless</code> on agent Godot invocations unless <code>-e</code>/<code>--editor</code> is explicitly requested.
</details>

---

## 🗑️ How to Uninstall

Cleanly stops background services (`opencode-stack-watch`, `omniroute`, `sentinel`, benchmark timers), removes managed helpers (`opencode-stack` and `~/.local/bin` symlinks), preserves `~/.agent-vault`, and prompts before deleting `~/.config/opencode` or saved API keys.

> [!NOTE]
> Base runtimes (**Git, Python, Node.js, Bun**) and the `opencode` CLI stay installed.

- **Linux:** `curl -fsSL https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/uninstall.sh | bash`
- **Windows (PowerShell):** `irm https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/windows/uninstall.ps1 | iex`
- **Local Clone / ZIP:** `./uninstall.sh` (Linux) or `uninstall.bat` (Windows)

---

## 📄 License

Distributed under the **MIT License**. See [LICENSE](LICENSE) for details.
