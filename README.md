# 🚀 OpenCode Zenith

> **The Turnkey, Self-Healing Multi-Agent Distribution for [OpenCode](https://opencode.ai)**  
> *Pre-configured with zero-cost model failover ladders, daily capability benchmarking, 140 curated skills in a progressive-disclosure vault, on-demand background stack auto-shutdown, dynamic browser remote control, and human review gates.*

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
- [Complete Skills Catalog (140 Skills)](#-complete-skills-catalog-140-skills)
- [Frequently Asked Questions & Troubleshooting](#-frequently-asked-questions--troubleshooting)
- [How to Uninstall](#-how-to-uninstall)
- [License](#-license)

---

## ✨ Why OpenCode Zenith?

Standard AI coding assistants either burn expensive cloud tokens or fail unreliably on free models. **OpenCode Zenith** solves both through practical system design:

* 🔄 **Zero-Cost Automated Fallback Ladders**: Combines free endpoints from OpenRouter, NVIDIA NIM, OpenCode Free, and the local OmniRoute gateway into a resilient chain. Automatically recovers from `429` rate limits, missing-key `401`s (including OpenRouter's `No cookie auth credentials found`), and retired/unavailable `404` models.
* 📂 **Progressive-Disclosure Skill Vault (`~/.agent-vault/`)**: Bundles **140 curated skills** across 14 domains while auto-loading only **8 universal `core/` skills** and a lean **874-byte `AGENTS.md`**. All other 132 domain skills stay in cold storage indexed by `~/.agent-vault/INDEX.md` (**0 upfront tokens** until needed).
* ⚡ **On-Demand Stack Auto-Shutdown (Linux)**: `opencode-stack-watch.service` starts `omniroute`, `sentinel`, and `camofox` only while an OpenCode window is open, and automatically stops them, shuts down `opencode service`, and unloads Ollama's `embeddinggemma` model from RAM/VRAM (`keep_alive: 0`) **45 seconds** after the last OpenCode window closes.
* 📊 **Self-Healing Daily Benchmarks**: Runs an automated live capability test every morning at 04:00 AM, scoring available free models on real tasks and promoting the best performers to the top of your ladders.
* 🔐 **Secret Guard**: API keys and tokens from `free-models.env` are redacted to `<redacted:NAME>` before anything is sent to a model, while shell commands using `$NAME` continue working normally.
* 🚦 **Human Review Gates (`#noreview`)**: Built-in `verify-claims` checks prevent models from hallucinating file edits. Append `#noreview` on quick visual or browser tasks to finish cleanly in a single turn.
* 🌐 **Dynamic Desktop Browser Control**: Drives your real desktop browser (Chrome, Brave, Edge, Opera, Arc) with saved logins and tab groups via the official OpenCode Browse extension.

---

## 🏗️ Architecture: Token Efficiency & Zero Idle Overhead

### 1. Progressive-Disclosure Folder Structure
Instead of dumping 140 skill descriptions and a 24 KB prompt into every turn, Zenith uses a 3-tier layout:
- **Tier 1 (Always loaded, minimal tokens):** `~/.config/opencode/AGENTS.md` (874 bytes) + 8 core skill symlinks in `~/.config/opencode/skills/` (`brainstorming`, `code-review`, `find-skills`, `git-workflow`, `plans`, `skill-creator`, `systematic-debugging`, `verification-before-completion`).
- **Tier 2 (Loaded on demand):** `~/.config/opencode/docs/FULL_DIRECTIVE.md` (full harness & routing rules) and `~/.agent-vault/INDEX.md` (1-page map of all domain folders).
- **Tier 3 (Loaded only for the active task):** Individual domain skills at `~/.agent-vault/skills/<domain>/<skill-name>/SKILL.md` (or invoked directly with `@<skill-name>`).

### 2. On-Demand Background Services (Linux)
On Linux, `install.sh` installs `~/.local/bin/opencode-stack` and enables `opencode-stack-watch.service` while disabling always-on boot for `omniroute.service` and `opencode-sentinel.service`:
- **When you open OpenCode:** The watcher starts `omniroute`, `sentinel` (and `camofox` if installed).
- **45 seconds after your last OpenCode window closes:** The watcher runs `opencode-stack down` — stopping `omniroute`, `sentinel`, `camofox`, `opencode service`, and sending `keep_alive: 0` to Ollama so `embeddinggemma` (`llama` runner) immediately releases RAM/VRAM.
- Check or control the stack manually anytime with `opencode-stack status`, `opencode-stack up`, or `opencode-stack down`.

---

## 📥 How to Install

> **Tested with OpenCode 2.4.x.** The installers install the latest OpenCode and upgrade older 2.x installs automatically (on Linux, a system-packaged OpenCode is left to your package manager with a reminder).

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

Updating is **100% safe and non-destructive**:
* 🛡️ **API keys preserved:** `free-models.env` (Linux) and Windows User Environment variables are never overwritten.
* 🔌 **MCP servers & custom skills kept:** Your existing MCP servers, custom providers, default preferences, and personal skills stay intact. Local MCP servers whose binary is missing are cleanly disabled (`"enabled": false`) instead of breaking startup.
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

| Slash Command | What It Does | When to Use It | Example Prompt |
| :--- | :--- | :--- | :--- |
| **`/plan <task>`** | Researches the codebase, creates a step-by-step plan with risk analysis, and **waits for approval** before editing code. | Before any major feature or multi-file refactor. | `/plan build a REST API endpoint for user profile pictures` |
| **`/goal <task>`** | Autonomous objective loop — keeps testing, diagnosing, and iterating until verifiably complete. | Complex or overnight tasks where you want full completion. | `/goal fix all failing tests in the auth suite and ensure clean build` |
| **`/loop [interval] <task>`** | Runs a task on a repeating interval or continuous loop until halted with `/stop`. | Periodic health checks, recurring scans, or unattended automation. | `/loop 30m scan system health and log to ~/scan.md` |
| **`/stop`** | Immediately halts any active `/loop`, schedule, or unattended automation. | Whenever you want to stop a running loop. | `/stop` |
| **`/grill-me <idea>`** | Asks 3–5 sharp architectural questions to stress-test decisions before coding. | Resolving edge cases and trade-offs upfront. | `/grill-me migrate state management from Redux to Zustand` |
| **`/debug <issue>`** | 4-phase systematic root-cause debugging (Evidence → Isolation → Surgical Fix → Verification). | Any bug, crash, or unexpected behavior. | `/debug why does the session token expire immediately on reload?` |
| **`/verify`** | Runs type-checks, linters, unit tests, and build verification before claiming done. | Before committing or opening a PR. | `/verify ensure all TypeScript types and unit tests pass` |
| **`/explore <topic>`** | Fast, read-only survey of repository structure and entry points. | Orienting yourself in an unfamiliar codebase. | `/explore find where user permissions are checked` |
| **`/oc-status`** | Displays live benchmark scores, active model ladders, and router health. | Checking model rankings and provider status. | `/oc-status` |

*(For all 27 slash commands, see [docs/skills-catalog.md](docs/skills-catalog.md).)*

### The `#noreview` Tag (Fast Single-Turn Mode)
OpenCode's `verify-claims` plugin audits coding turns so free models never hallucinate edits. For **visual, interactive, or browser tasks** you are watching yourself, append **`#noreview`** to finish cleanly on Attempt 1:
```text
remote control brave to play this video for 30 seconds #noreview
open localhost:3000 in chrome and inspect the navbar #noreview
```

---

## 🌐 Browser Remote Control & Extension Setup

OpenCode Zenith integrates with the official **OpenCode Browse** extension (`http://127.0.0.1:19988`):

1. **Install the Extension:** [OpenCode Browse (Chrome Web Store)](https://chromewebstore.google.com/detail/mfnicocicmmlkpjnaffgihfjhdgjkdjg)
   - Works on **Chrome, Brave, Opera, Vivaldi, Arc**, and **Edge** (click *"Allow extensions from other stores"* → *"Add to Edge"*).
   - *Firefox does not support Chromium extensions — keep a Chromium-based browser installed for browser automation.*
2. **Recommended Extension Options** (right-click the toolbar icon → **Options**):
   - **Collapse agent groups:** Set to **`Never`** so opened agent tabs remain visible in your tab strip.
   - **Where agents open their tabs:** **`Your window`** (shared tab group) or **`Own window`**.
3. **Usage:**
   - **Real Desktop Browser:** `open news.ycombinator.com in my browser #noreview` (uses your real logins and cookies). Check connection status with `browse status`.
   - **Background Web Search:** `search the web to find solutions for this docker build error` (uses Exa + Context7 quietly without opening windows).

---

## 📚 Complete Skills Catalog (140 Skills)

OpenCode Zenith bundles **140 curated skills** deployed into your progressive-disclosure vault (`~/.agent-vault/skills/<domain>/` + `~/.agent-vault/INDEX.md`). Only **8 universal `core/` skills** are auto-loaded; all other 132 skills consume **zero token budget** until you invoke them with `@<name>` (e.g. `@godot-shaders` or `@test-driven-development`) or read them on demand.

For decision matrices and full prompt recipes, see the [Skills Catalog Guide](docs/skills-catalog.md).

> [!TIP]
> **Why is Graphify run on demand (not as a persistent MCP server)?**
> Persistent MCP servers inject 10+ tool schemas into every turn, lock onto a single repo's `graph.json`, break inside Windows/VM containers, and suffer idle disconnects. Running `/graphify` on demand keeps baseline token overhead at zero and always analyzes your current repository.

### 🗂️ All 140 Bundled Skills by Category

<details>
<summary><b>1. Document, Office & Content Creation</b> (6 skills) — <i>Word, PowerPoint, Excel, PDF, Markdown conversion, and visual posters.</i></summary>

| Skill | Source Repository | When to Use | Example Prompt |
| :--- | :--- | :--- | :--- |
| **`docx`** | [anthropics/skills](https://github.com/anthropics/skills) | Create or edit formatted Word documents and reports. | `@docx create a formatted report from notes.txt and save as report.docx` |
| **`pptx`** | [anthropics/skills](https://github.com/anthropics/skills) | Build polished PowerPoint slide decks. | `@pptx design a 7-slide deck summarizing quarterly progress` |
| **`xlsx`** | [anthropics/skills](https://github.com/anthropics/skills) | Build Excel spreadsheets, financial models, and audit formulas. | `@xlsx build a monthly budget sheet with auto-sum formulas` |
| **`pdf`** | [anthropics/skills](https://github.com/anthropics/skills) | Extract text/tables, merge, split, or inspect PDF layouts. | `@pdf extract all tables from annual_report.pdf` |
| **`markitdown`** | [microsoft/markitdown](https://github.com/microsoft/markitdown) | Convert PDFs, Office files, or HTML into clean Markdown. | `@markitdown convert spec.pdf into clean markdown` |
| **`canvas-design`** | [anthropics/skills](https://github.com/anthropics/skills) | Design posters, banners, certificates, and visual cheat sheets. | `@canvas-design design a minimalist event poster as poster.png` |

</details>

<details>
<summary><b>2. Web, Frontend & UI/UX Design</b> (7 skills) — <i>Modern CSS, UI polish, accessibility, design systems, and single-file web widgets.</i></summary>

| Skill | Source Repository | When to Use | Example Prompt |
| :--- | :--- | :--- | :--- |
| **`modern-web-guidance`** | [anthropics/skills](https://github.com/anthropics/skills) | Modern HTML/CSS patterns (native dialogs, popovers, container queries). | `@modern-web-guidance style this modal using native HTML dialog` |
| **`frontend-design`** | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) | Distinctive, non-generic web UI design. | `@frontend-design redesign the landing page with a dark theme` |
| **`web-design-guidelines`** | [anthropics/skills](https://github.com/anthropics/skills) | Accessibility and UX design audits. | `@web-design-guidelines audit index.html for a11y and UI issues` |
| **`web-artifacts-builder`** | [anthropics/skills](https://github.com/anthropics/skills) | Interactive single-file HTML prototypes and widgets. | `@web-artifacts-builder build an interactive loan calculator in one html file` |
| **`dual-viewport-ui`** | [anthropics/skills](https://github.com/anthropics/skills) | Split-screen 3D visualizers, maps, or CAD-style inspectors. | `@dual-viewport-ui create a 3D viewer with a side inspector panel` |
| **`design-quality`** | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) | Layout, spacing, and visual hierarchy critiques. | `@design-quality review the checkout page layout` |
| **`create-design-md`** | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) | Extract and document a project's design tokens into `DESIGN.md`. | `@create-design-md inspect our frontend and write DESIGN.md` |

</details>

<details>
<summary><b>3. Software Architecture, Coding & Refactoring</b> (10 skills) — <i>Clean architecture, TypeScript safety, debt audits, and boilerplate cleanup.</i></summary>

| Skill | Source Repository | When to Use | Example Prompt |
| :--- | :--- | :--- | :--- |
| **`codebase-onboarding`** | [anthropics/skills](https://github.com/anthropics/skills) | Fast architectural map of an unfamiliar repository. | `@codebase-onboarding explain this repo's architecture and key entry points` |
| **`codebase-design`** | [anthropics/skills](https://github.com/anthropics/skills) | Decoupled service and module architecture design. | `@codebase-design design a decoupled authentication service` |
| **`engineering-principles`** | [anthropics/skills](https://github.com/anthropics/skills) | Simplify over-engineered abstractions and bloat. | `@engineering-principles simplify this module and remove boilerplate` |
| **`ponytail`** | [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) | Minimalist, zero-bloat implementation discipline. | `@ponytail implement this file watcher with zero third-party packages` |
| **`ponytail-debt`** | [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) | Technical debt inventory before cleanup sprints. | `@ponytail-debt scan the repo and build a tech-debt report` |
| **`deslop`** | [anthropics/skills](https://github.com/anthropics/skills) | Strip repetitive AI-generated boilerplate and defensive clutter. | `@deslop clean up this controller file` |
| **`no-comments`** | [anthropics/skills](https://github.com/anthropics/skills) | Remove noisy, obvious comments in favor of self-documenting code. | `@no-comments strip redundant comments from src/parser.ts` |
| **`typescript-best-practices`** | [anthropics/skills](https://github.com/anthropics/skills) | Strict type safety, discriminated unions, and inference. | `@typescript-best-practices refactor these API types with discriminated unions` |
| **`schema-to-type`** | [anthropics/skills](https://github.com/anthropics/skills) | Generate TypeScript types and Zod schemas from JSON payloads. | `@schema-to-type generate TS types and Zod schemas for this payload` |
| **`chisle`** | [anthropics/skills](https://github.com/anthropics/skills) | Lean, minimal-context edits for free/low-context models. | `@chisle refactor this script with minimal context usage` |

</details>

<details>
<summary><b>4. Testing, Verification & Debugging</b> (13 skills) — <i>Root-cause debugging, TDD, Playwright E2E, verification loops, and profiling.</i></summary>

| Skill | Source Repository | When to Use | Example Prompt |
| :--- | :--- | :--- | :--- |
| **`systematic-debugging`** *(core)* | [obra/superpowers](https://github.com/obra/superpowers) | Evidence-first root-cause debugging before proposing fixes. | `@systematic-debugging investigate why session auth fails on reload` |
| **`verification-before-completion`** *(core)* | [obra/superpowers](https://github.com/obra/superpowers) | Require fresh command output before claiming work is done. | `@verification-before-completion run the full test suite and verify` |
| **`test-driven-development`** | [obra/superpowers](https://github.com/obra/superpowers) | Strict Red-Green-Refactor TDD workflow. | `@test-driven-development implement a sliding-window rate limiter` |
| **`webapp-testing`** | [anthropics/skills](https://github.com/anthropics/skills) | Automated browser verification of local web applications. | `@webapp-testing verify the signup and checkout flows on localhost:3000` |
| **`playwright-best-practices`** | [currents-dev/playwright-best-practices-skill](https://github.com/currents-dev/playwright-best-practices-skill) | Flake-free Playwright locators, auth fixtures, and E2E patterns. | `@playwright-best-practices write stable E2E tests for the dashboard` |
| **`debugging-and-error-recovery`** | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) | Structured error triage, isolation, and safe recovery loops. | `@debugging-and-error-recovery diagnose the intermittent 502 timeouts` |
| **`verification-loop`** | [affaan-m/ecc](https://github.com/affaan-m/ecc) | End-to-end build, type, lint, test, and security verification loop. | `@verification-loop run full pre-PR verification on this branch` |
| **`debugging-strategies`** | [wshobson/agents](https://github.com/wshobson/agents) | Binary search, bisection, and multi-layer debugging strategies. | `@debugging-strategies bisect the regression introduced since v2.1` |
| **`parallel-debugging`** | [wshobson/agents](https://github.com/wshobson/agents) | Hypothesis-driven parallel root-cause investigation for hard bugs. | `@parallel-debugging test competing hypotheses for the memory spike` |
| **`test-quality`** | [anthropics/skills](https://github.com/anthropics/skills) | Strengthen weak test suites and eliminate brittle mocks. | `@test-quality audit and improve unit tests for user registration` |
| **`performance-profiling`** | [anthropics/skills](https://github.com/anthropics/skills) | Diagnose slow loops, high RAM usage, and latency spikes. | `@performance-profiling find why the CSV parser takes 8 seconds` |
| **`benchmark-checklist`** | [anthropics/skills](https://github.com/anthropics/skills) | Ensure microbenchmarks and comparisons are statistically valid. | `@benchmark-checklist audit our latency benchmark script` |
| **`correct`** | [anthropics/skills](https://github.com/anthropics/skills) | Turn recurring agent mistakes into durable project guardrails. | `@correct add guardrails against our recurring build failures` |

</details>

<details>
<summary><b>5. Code Review, Auditing & Security</b> (7 skills) — <i>PR audits, OWASP security checks, blast-radius analysis, and critical reviews.</i></summary>

| Skill | Source Repository | When to Use | Example Prompt |
| :--- | :--- | :--- | :--- |
| **`code-review`** *(core)* | [anthropics/skills](https://github.com/anthropics/skills) | Structured branch/PR code reviews. | `@code-review review the diff between main and feature-auth` |
| **`thermo-nuclear-review`** | [anthropics/skills](https://github.com/anthropics/skills) | Maximum-rigor audit for critical security or billing code. | `@thermo-nuclear-review audit the payment processing branch` |
| **`thermo-nuclear-code-quality-review`** | [anthropics/skills](https://github.com/anthropics/skills) | Deep architectural and maintainability review. | `@thermo-nuclear-code-quality-review audit this new backend module` |
| **`thermos`** | [anthropics/skills](https://github.com/anthropics/skills) | All-angles review of a major feature branch in one pass. | `@thermos perform a full audit of the latest pull request` |
| **`owasp-security`** | [anthropics/skills](https://github.com/anthropics/skills) | OWASP Top 10 security hardening and vulnerability checks. | `@owasp-security audit our API endpoints for injection and auth bypass` |
| **`blast-radius`** | [anthropics/skills](https://github.com/anthropics/skills) | Impact analysis before modifying shared schemas or APIs. | `@blast-radius check impact of changing User.id from int to UUID` |
| **`anti-sycophancy`** | [anthropics/skills](https://github.com/anthropics/skills) | Candid, unvarnished critique of a design or plan. | `@anti-sycophancy critically evaluate this migration plan` |

</details>

<details>
<summary><b>6. Git, DevOps, Containers & Deployment</b> (7 skills) — <i>Git workflows, conflict resolution, worktrees, Docker, and CI/CD.</i></summary>

| Skill | Source Repository | When to Use | Example Prompt |
| :--- | :--- | :--- | :--- |
| **`git-workflow`** *(core)* | [anthropics/skills](https://github.com/anthropics/skills) | Branching, clean commit history, and PR preparation. | `@git-workflow organize staged changes into clean commits` |
| **`git-conflict-resolver`** | [anthropics/skills](https://github.com/anthropics/skills) | Resolve complex rebase or merge conflicts safely. | `@git-conflict-resolver resolve the merge conflicts in src/app.ts` |
| **`using-git-worktrees`** | [anthropics/skills](https://github.com/anthropics/skills) | Isolated parallel worktrees without disturbing your checkout. | `@using-git-worktrees create an isolated worktree for bugfix-auth` |
| **`docker-infra`** | [anthropics/skills](https://github.com/anthropics/skills) | Multi-stage Dockerfiles, image slimming, and Compose setups. | `@docker-infra write a multi-stage Dockerfile for this FastAPI app` |
| **`deployment-patterns`** | [anthropics/skills](https://github.com/anthropics/skills) | CI/CD pipelines and safe rollout strategies. | `@deployment-patterns create a GitHub Actions test & build workflow` |
| **`publishing-release`** | [anthropics/skills](https://github.com/anthropics/skills) | Versioning, tagging, and changelog generation. | `@publishing-release prepare v1.2.0 with a changelog` |
| **`production-hardening`** | [anthropics/skills](https://github.com/anthropics/skills) | Production readiness checklists for reliability and security. | `@production-hardening audit this service for production readiness` |

</details>

<details>
<summary><b>7. Database, Backend & Cloud</b> (4 skills) — <i>Zero-downtime migrations, SQL tuning, and Supabase.</i></summary>

| Skill | Source Repository | When to Use | Example Prompt |
| :--- | :--- | :--- | :--- |
| **`database-migrations`** | [anthropics/skills](https://github.com/anthropics/skills) | Safe, zero-downtime schema migrations. | `@database-migrations add email_verified to users without locking` |
| **`data-sql-queries`** | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) | Complex analytical SQL (CTEs, window functions, cohorts). | `@data-sql-queries write a Postgres query for 30-day retention cohorts` |
| **`data-write-query`** | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) | Tune slow queries and execution plans. | `@data-write-query optimize this slow orders report query` |
| **`supabase`** | [supabase/cli](https://github.com/supabase/cli) | Supabase Auth, RLS policies, Edge Functions, and client SDKs. | `@supabase configure Row-Level Security for multi-tenant notes` |

</details>

<details>
<summary><b>8. Data Science, Analytics & Visualization</b> (12 skills) — <i>EDA, statistics, A/B testing, ML workflows, and interactive dashboards.</i></summary>

| Skill | Source Repository | When to Use | Example Prompt |
| :--- | :--- | :--- | :--- |
| **`data-analyze`** | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) | End-to-end dataset analysis and insight summaries. | `@data-analyze identify the top drivers in customer_churn.csv` |
| **`data-explore-data`** | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) | Profile new datasets (missing values, distributions, outliers). | `@data-explore-data profile sales_data.csv` |
| **`data-statistical-analysis`** | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) | Hypothesis testing and statistical significance checks. | `@data-statistical-analysis test conversion significance between A and B` |
| **`experiment-and-inference`** | [anthropics/skills](https://github.com/anthropics/skills) | Power analysis, sample sizing, and A/B test design. | `@experiment-and-inference calculate sample size for a 5% lift` |
| **`data-validate-data`** | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) | QA analytical findings and numbers before sharing. | `@data-validate-data QA our segmentation report before review` |
| **`data-visualization`** | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) | Publication-grade Python charts (Matplotlib/Seaborn). | `@data-visualization plot monthly revenue growth cleanly` |
| **`data-create-viz`** | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) | Quick visual plots from tables or series. | `@data-create-viz plot a histogram of session durations` |
| **`data-build-dashboard`** | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) | Standalone interactive HTML dashboards. | `@data-build-dashboard build an interactive sales dashboard from CSV` |
| **`ml-workflow`** | [anthropics/skills](https://github.com/anthropics/skills) | Leak-free ML training, cross-validation, and evaluation. | `@ml-workflow train an XGBoost churn model with cross-validation` |
| **`portfolio-project-builder`** | [anthropics/skills](https://github.com/anthropics/skills) | Structure showcase data science portfolio projects. | `@portfolio-project-builder outline a bike-share analytics project` |
| **`data-science-tutor`** | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) | Plain-English explanations of stats and ML concepts. | `@data-science-tutor explain gradient descent intuitively` |
| **`data-context-extractor`** | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) | Document warehouse schemas and business metric definitions. | `@data-context-extractor document our warehouse metric definitions` |

</details>

<details>
<summary><b>9. Web Research, Academic & Document Intelligence</b> (8 skills) — <i>Web search, deep research dossiers, peer-review pipelines, and geolocation.</i></summary>

| Skill | Source Repository | When to Use | Example Prompt |
| :--- | :--- | :--- | :--- |
| **`web-research`** | [anthropics/skills](https://github.com/anthropics/skills) | Current web docs, pricing, release notes, and fact checks. | `@web-research compare current pricing of Supabase vs Firebase` |
| **`deep-research`** | [Imbad0202/academic-research-skills](https://github.com/Imbad0202/academic-research-skills) | Multi-source deep research dossiers with citations. | `@deep-research survey local LLM quantization methods` |
| **`academic-paper`** | [Imbad0202/academic-research-skills](https://github.com/Imbad0202/academic-research-skills) | Draft and format academic papers and rebuttals. | `@academic-paper draft the literature review for our GNN paper` |
| **`academic-paper-reviewer`** | [Imbad0202/academic-research-skills](https://github.com/Imbad0202/academic-research-skills) | Rigorous simulated peer review before submission. | `@academic-paper-reviewer simulate a peer review of draft.pdf` |
| **`academic-pipeline`** | [Imbad0202/academic-research-skills](https://github.com/Imbad0202/academic-research-skills) | End-to-end research, drafting, and review coordination. | `@academic-pipeline coordinate our paper from outline to review` |
| **`sr-screener`** | [anthropics/skills](https://github.com/anthropics/skills) | Systematic literature review abstract screening. | `@sr-screener screen these 50 abstracts against inclusion criteria` |
| **`geo-sleuth`** | [anthropics/skills](https://github.com/anthropics/skills) | Photo geolocation and visual clue analysis. | `@geo-sleuth identify the location of photo.jpg` |
| **`documentation-lookup`** | [anthropics/skills](https://github.com/anthropics/skills) | Look up current SDK/framework APIs without hallucinating. | `@documentation-lookup check Next.js 15 App Router caching API` |

</details>

<details>
<summary><b>10. Autonomous Multi-Agent & Orchestration</b> (7 skills) — <i>Planning, brainstorming, subagent execution, and prompt sharpening.</i></summary>

| Skill | Source Repository | When to Use | Example Prompt |
| :--- | :--- | :--- | :--- |
| **`plans`** *(core)* | [anthropics/skills](https://github.com/anthropics/skills) | Write and execute structured implementation plans. | `/plan design and implement a token-bucket rate limiter` |
| **`brainstorming`** *(core)* | [anthropics/skills](https://github.com/anthropics/skills) | Explore design trade-offs and requirements before coding. | `@brainstorming explore caching options for our query layer` |
| **`agentskills`** | [agentskills/agentskills](https://github.com/agentskills/agentskills) | Multi-stage project workflow orchestration. | `@agentskills route this feature through plan, build, and verify` |
| **`subagent-driven-development`** | [anthropics/skills](https://github.com/anthropics/skills) | Execute modular multi-file plans with subagents. | `@subagent-driven-development execute the tasks in PLAN.md` |
| **`ruflo`** | [ruvnet/ruflo](https://github.com/ruvnet/ruflo) | Coordinate multi-agent swarms via the Ruflo CLI. | `@ruflo coordinate a multi-agent audit of this repo` |
| **`rea`** | [rea-agent/rea](https://github.com/rea-agent/rea) | Agent evaluation and benchmark harnesses. | `@rea run evaluation benchmarks on our current setup` |
| **`sharpen`** | [anthropics/skills](https://github.com/anthropics/skills) | Turn a rough idea into a crisp engineering specification. | `@sharpen turn "make a dashboard" into a clear spec` |

</details>

<details>
<summary><b>11. Game Development — Core Design, Godot 4, Unity, Unreal & Three.js</b> (45 skills) — <i>Complete cross-engine game development suite covering game feel, AI, level design, Godot 4 + add-ons, Unity, Unreal Engine, Three.js/WebGL, and voxel/Minecraft tooling.</i></summary>

#### Game Design & Core Systems (8 skills — [gamedev-skills/awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills))
- **`game-feel`** — Camera shake, hitstop, particles, easing, and responsive tactile feedback.
- **`game-ui-ux`** — HUDs, menus, controller navigation, and responsive game UI flows.
- **`level-design`** — Pacing, sightlines, encounter flow, and blockout iteration.
- **`audio-design`** — Adaptive music, SFX layering, spatial audio, and mixing.
- **`performance-optimization`** — Frame budgets, draw calls, pooling, and profiling.
- **`create-game-assets`** — Art direction briefs, raster/3D pipelines, and asset manifests.
- **`game-ai`** — FSMs, steering behaviors, perception, and pathfinding.
- **`camera-systems`** — Follow cams, framing, smoothing, and collision avoidance.

#### Godot 4 & Add-Ons (15 skills)
- **Core Godot 4** ([gamedev-skills/awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills)): **`godot-gdscript`**, **`godot-nodes-scenes`**, **`godot-signals-groups`**, **`godot-resources`**, **`godot-ui-control`**, **`godot-animation`**, **`godot-physics`**, **`godot-shaders`**, **`godot-3d-essentials`**.
- **Godot Engine & Add-Ons**: **`godot4-dev`** ([godotengine/godot](https://github.com/godotengine/godot)), **`godot-jolt-physics`** & **`godot-navigation-recast`** ([godotengine/godot-docs](https://github.com/godotengine/godot-docs)), **`godot-terrain3d`** ([TokisanGames/Terrain3D](https://github.com/TokisanGames/Terrain3D)), **`godot-voxel-tools`** ([Zylann/godot_voxel](https://github.com/Zylann/godot_voxel)), **`godot-effekseer`** ([effekseer/EffekseerForGodot4](https://github.com/effekseer/EffekseerForGodot4)).

#### Unity (5 skills — [gamedev-skills/awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills))
- **`unity-csharp-scripting`**, **`unity-scriptableobjects`**, **`unity-input-system`**, **`unity-animation`**, **`unity-physics`**.

#### Unreal Engine (6 skills — [gamedev-skills/awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills))
- **`unreal-blueprints`**, **`unreal-cpp-gameplay`**, **`unreal-behavior-trees`**, **`unreal-niagara`**, **`unreal-enhanced-input`**, **`unreal-packaging`**.

#### Three.js & WebGL (9 skills — [cloudai-x/threejs-skills](https://github.com/cloudai-x/threejs-skills))
- **`threejs-fundamentals`**, **`threejs-geometry`**, **`threejs-materials`**, **`threejs-lighting`**, **`threejs-shaders`**, **`threejs-animation`**, **`threejs-postprocessing`**, **`threejs-interaction`**, **`threejs-loaders`**.

#### Voxel & Minecraft Tooling (2 skills)
- **`voxel-craft-cad`** ([anthropics/skills](https://github.com/anthropics/skills)) — Procedural voxel structures and algorithmic generators.
- **`mcfunction-builder`** ([anthropics/skills](https://github.com/anthropics/skills)) — Minecraft command/datapack functions and build calculators.

</details>

<details>
<summary><b>12. Creative Media, Video & Audio</b> (5 skills) — <i>AI image/video generation, FFmpeg editing, line-art animation, and generative art.</i></summary>

| Skill | Source Repository | When to Use | Example Prompt |
| :--- | :--- | :--- | :--- |
| **`image-gen`** | [anthropics/skills](https://github.com/anthropics/skills) | Generate illustrations, icons, textures, or avatars. | `@image-gen generate an illustration of a cozy cyberpunk cafe` |
| **`video-gen`** | [anthropics/skills](https://github.com/anthropics/skills) | Generate short AI video clips with ffprobe verification. | `@video-gen generate a 5-second clip of ocean waves at sunset` |
| **`ffmpeg`** | [kajisho5/ffmpeg-skill](https://github.com/kajisho5/ffmpeg-skill) | Local video/audio editing (cut, join, captions, loudness, exports). | `@ffmpeg cut clip.mp4 from 0:05 to 0:20 and export for TikTok` |
| **`line-art-animation`** | [JDhruv14/line-art-animation](https://github.com/JDhruv14/line-art-animation) | Frame-by-frame animated SVG/TypeScript ink illustrations exported to video. | `@line-art-animation animate a character walking in rain and export mp4` |
| **`algorithmic-art`** | [anthropics/skills](https://github.com/anthropics/skills) | Generative visuals, flow fields, and interactive p5.js art. | `@algorithmic-art create an interactive flow-field simulation in p5.js` |

</details>

<details>
<summary><b>13. System, Desktop, Browser & Tooling</b> (10 skills) — <i>Linux desktop control, browser automation, knowledge graphs, MCP builders, and skill creation.</i></summary>

| Skill | Source Repository | When to Use | Example Prompt |
| :--- | :--- | :--- | :--- |
| **`find-skills`** *(core)* | [agentskills/agentskills](https://github.com/agentskills/agentskills) | Discover and install community skills from `skills.sh`. | `@find-skills search for Rust web development skills` |
| **`skill-creator`** *(core)* | [anthropics/skills](https://github.com/anthropics/skills) | Create, optimize, and benchmark custom skills. | `@skill-creator scaffold a skill for managing Kubernetes clusters` |
| **`desktop-control`** | [anthropics/anthropic-quickstarts](https://github.com/anthropics/anthropic-quickstarts) | Interact with GUI desktop applications on Linux. | `@desktop-control screenshot the active window and inspect its UI` |
| **`browser-automation`** | [anomalyco/browse](https://github.com/anomalyco/browse) | Automate web tasks in your real desktop browser. | `@browser-automation open staging and verify the login flow` |
| **`graphify`** | [Graphify-Labs/graphify](https://github.com/Graphify-Labs/graphify) | On-demand AST knowledge graph queries and dependency tracing. | `/graphify query "How does request routing reach the database?"` |
| **`mcp-builder`** | [modelcontextprotocol/servers](https://github.com/modelcontextprotocol/servers) | Build custom MCP servers for external integrations. | `@mcp-builder build a Python MCP server for weather tools` |
| **`memory-import`** | [anthropics/skills](https://github.com/anthropics/skills) | Import exported ChatGPT/assistant memories into OpenCode. | `@memory-import import my memories from memories.json` |
| **`context-budget`** | [anthropics/skills](https://github.com/anthropics/skills) | Audit token overhead for low-context free models. | `@context-budget audit our active config and report token usage` |
| **`output-skill`** | [anthropics/skills](https://github.com/anthropics/skills) | Output large files completely without mid-file truncation. | `@output-skill output the full 500-line config without truncation` |

</details>

---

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
On Linux, <code>opencode-stack-watch.service</code> automatically stops <code>omniroute</code>, <code>sentinel</code>, <code>camofox</code>, and <code>opencode service</code> <b>45 seconds</b> after your last OpenCode window closes, and sends <code>keep_alive: 0</code> to Ollama so the heavy <code>embeddinggemma</code> (<code>llama</code>) runner unloads from RAM/VRAM immediately. If Ollama was installed as a system service, its tiny idle HTTP daemon (~20–40 MB, 0% CPU) stays listening until stopped with <code>sudo systemctl stop ollama</code>.
</details>

<details>
<summary><b>How do I use a skill in the progressive-disclosure vault?</b></summary>
Write its name with <code>@</code> in your prompt — e.g. <code>@godot-jolt-physics my CharacterBody3D slides off slopes</code> or <code>@test-driven-development build a parser</code>. Only the 8 universal <code>core/</code> skills are auto-loaded; all other 132 skills live in <code>~/.agent-vault/skills/&lt;domain&gt;/</code> (indexed by <code>~/.agent-vault/INDEX.md</code>) and cost 0 upfront tokens until used.
</details>

<details>
<summary><b>Can I use paid models like Claude or GPT alongside free models?</b></summary>
Yes. Add your Anthropic, OpenAI, or paid OpenRouter keys to <code>free-models.env</code> (or connect accounts in the OmniRoute dashboard at <code>http://localhost:20128</code>) anytime.
</details>

<details>
<summary><b>What happens to my own settings, MCP servers, and skills when I update?</b></summary>
They are preserved. Your existing MCP servers, custom providers, preferences, API keys, and custom skills in <code>~/.config/opencode/skills/</code> stay intact, and a timestamped backup (<code>~/.config/opencode.bak.&lt;date&gt;</code>) is created before every update.
</details>

<details>
<summary><b>The installer stopped, showed errors, or some parts are missing</b></summary>
Re-run the same install command: it skips what already works and repairs the rest (including installing Node 24 LTS if yours is too old for OmniRoute). On Windows, if <code>winget</code> is missing, install "App Installer" from the Microsoft Store and re-run <code>install.bat</code>.
</details>

<details>
<summary><b><code>@video-gen</code> says "all video tiers failed" or "Authentication required: login to veoaifree.com"</b></summary>
The two OmniRoute video tiers use <code>veo-free</code>, which needs your veoaifree.com login cookie. Sign in at veoaifree.com, press F12 → Application → Cookies → <code>https://veoaifree.com</code>, copy the full <code>wordpress_logged_in_…</code> value, and paste <code>wordpress_logged_in_…=VALUE</code> in the OmniRoute dashboard (<code>http://localhost:20128</code>) → Providers → Veo AI Free → Add PAT. Keep the cookie private. If <code>generate-video</code> is installed, <code>@video-gen</code> falls back to Hugging Face LTX-Video (<code>HF_TOKEN</code>).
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
