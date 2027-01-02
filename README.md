<div align="center">

# 🚀 OpenCode Zenith

**A self-healing, cache-locked, memory-powered engineering harness for [OpenCode](https://opencode.ai) — built to get frontier results without burning your quota.**

[![OpenCode](https://img.shields.io/badge/OpenCode-%E2%89%A5%202.7.0-0ea5e9?style=for-the-badge)](https://opencode.ai)
[![Tests](https://img.shields.io/badge/Tests-803%20Passing-22c55e?style=for-the-badge)](#-reference-hub-click-to-expand)
[![Skills](https://img.shields.io/badge/Skills-291%20Vault-8b5cf6?style=for-the-badge)](docs/skills-catalog.md)
[![Commands](https://img.shields.io/badge/Commands-48%20Slash-6366f1?style=for-the-badge)](docs/skills-catalog.md#1-slash-commands-command)
[![Zero-Key Safe](https://img.shields.io/badge/Routing-Zero--Key%20Safe-10b981?style=for-the-badge)](#-daily-recipes)
[![License: MIT](https://img.shields.io/badge/License-MIT-64748b?style=for-the-badge)](LICENSE)

Created & Maintained by **[Mimogu](https://github.com/Mimogu)**

[Architecture](#-3-layer-hybrid-meta-harness) · [Features](#-what-zenith-actually-does-for-you) · [60s Quick Start](#-60-second-quick-start) · [Daily Recipes](#-daily-recipes) · [User Guide](docs/GUIDE.md) · [Skills Catalog](docs/skills-catalog.md) · [Internals](config/HARNESS.md)

</div>

| Plugins | Slash Commands | Bundled Skills | Active Agents | Verified Test Suite | Playbook Eval |
| :---: | :---: | :---: | :---: | :---: | :---: |
| **12** | **48** | **291** *(8 core + 283 vault)* | **23** | **803 passing** *(500 Bun · 35 Node · 268 Py)* | **45 / 45** |

---

## 🏗️ 3-Layer Hybrid Meta-Harness

Instead of cramming everything into one giant prompt, Zenith wraps OpenCode in **three clean layers** — keeping your active context small, your prompt cache locked, and heavy autonomous work isolated in clean processes:

```mermaid
flowchart LR
    User["User (OpenCode Desktop / CLI)"] --> L1

    subgraph L1["Layer 1: OpenCode v2.7.0+ Kernel"]
        Core["V2 Hooks, Code Mode MCP, Compaction & Tool Execution"]
    end

    L1 <--> L2

    subgraph L2["Layer 2: In-Process Micro-Harness (12 Plugins)"]
        CE["context-engine: KV-Cache Lock, 48 /commands, T0-T4 & 2-Tier Router"]
        AF["auto-failover: TTFB/SSE Watchdogs, Cliff Waterfall & Vision Guard"]
        HE["hashline-edit: LINE#HASH Edits & Sandboxed rlm_analyze"]
        Guards["Quality & Safety: verify-claims, readonly-guard, undo-guard & secrets"]
    end

    L2 <--> L3

    subgraph L3["Layer 3: Macro-Harness & On-Demand Daemons"]
        Macro["Autonomous CLIs: zenith-loop, zenith-race, zenith-swarm & zenith-evolve"]
        Dream["Sleep-Time Memory: zenith-dream (6h) <-> Obsidian Brain Graph"]
        Stack["On-Demand Stack: sentinel.py (2-probe), model_lab.py & stack-watch"]
    end

    L3 --> Providers["Providers: OpenCode Free/Go, OmniRoute, OpenRouter, NVIDIA & Direct APIs"]
```

---

## ✨ What Zenith Actually Does For You

| Feature | What It Does In Plain English |
| :--- | :--- |
| **🎯 Hash-Anchored Edits & Large-File Analyzer** | `hashline_read` + `hashline_edit` attach a tiny content hash (`LINE#HASH`) to every line so the model can never corrupt a file if line numbers shift. Relative paths resolve against the session's real project directory (even under `opencode serve --service`). For massive logs or files, `rlm_analyze` runs a sandboxed read-only Python REPL (CPython audit hook; SQLite only `:memory:` or `file:…?mode=ro` with `uri=True`) so giant files never blow up your context window. |
| **🔒 Read-Only Agent Sandbox (`readonly-guard`)** | Read-only agents (`explorer`, `quick`, reviewers, `plan`, or any agent with `edit: deny`) cannot write to disk: direct edits, `hashline_edit` (also via Code Mode `execute`), shell redirections, `tee`, `sed -i`, piped heredocs, `| bash`, `<<<` here-strings and interpreter one-liners that write files are all blocked. Off: `OPENCODE_NO_READONLY_GUARD=1`. |
| **🧭 2-Tier Skill Router (94% Smaller Prompt) & Guardrails** | Bundles **291 specialist skills** across 24 domains, but loads only **8 core skills** at startup — shrinking baseline skill overhead by ~94%. Both the **2-tier body-aware Skill Router** and task **Playbooks** are **enabled by default**, automatically suppressing non-essential injections on **`<64k` context-window models** (and supporting **`OPENCODE_LEXICAL_ONLY=1`** zero-RAM pure BM25 mode on low-spec laptops without Ollama), while `lessons.mjs` warns the model before repeating past mistakes and `ThrashCircuitBreaker` (`sameAlternating`) halts real ping-pong loops without false trips on unrelated errors. |
| **⚡ Five-tier context lifecycle (T0–T4)** | Zenith keeps prompt prefixes stable, offloads large tool outputs, masks older results, and compacts with live Git context. At **T3**, it saves a snapshot and prepares a fresh session in the same workspace. Open the link and type `continue` when ready. **T4** adds emergency pruning. [How handoffs work](docs/GUIDE.md#resuming-a-session) |
| **🧠 Obsidian Brain-Graph Memory + `zenith-dream`** | Stores durable facts, architecture notes, and past sessions in SQLite (`l2_memory.db`) synced bidirectionally with an **Obsidian Markdown vault** (`~/.config/opencode/memory-vault/`). Every 6 hours, `zenith-dream` wakes up to deduplicate memories, connect `[[wikilinks]]`, retire outdated beliefs, and distill reusable rules. |
| **🔁 Fresh-Context Autonomous Loops (`zenith-loop`)** | Run `/ralph-loop` to work through a `feature_list.json` checklist automatically. Each feature runs in a **brand-new OpenCode process** (zero context rot), optionally inside a Bubblewrap (`bwrap`) sandbox, and only marks a task done when your real test command (`verify_cmd`) passes. |
| **🏁 Parallel Model Races + Critic (`zenith-race`)** | Stuck on a nasty bug? `/race` spins up isolated `git worktree` sandboxes, lets multiple models race to fix it in parallel, gates every candidate with your real test command, and has an independent **cross-model adversarial critic** pick the cleanest patch. |
| **🐝 Parallel Multi-Worker Swarms (`zenith-swarm`)** | Run `/swarm` to coordinate parallel headless OpenCode workers over a shared SQLite WAL message board. Each worker edits in its own isolated `git worktree` (with `.env` safely excluded from commits), receives only its scoped brief + `#seq` board refs (strict progressive disclosure), and cleans up automatically after synthesis. |
| **🔬 Parallel Deep Research (`/deep-research`)** | Need a thorough technical comparison? `/deep-research` splits your topic into orthogonal angles, launches parallel read-only researchers (with per-provider concurrency caps), synthesizes one cited Markdown report (`--out` never clobbers an existing non-empty file unless **`--force`** / `--overwrite` is passed, and synthesis is skipped if zero workers succeed), and can save findings directly into your Obsidian Brain Graph (`--save-to-vault`). |
| **🧬 Self-Learning Engine (`zenith-evolve`)** | Weekly (or on demand via `/evolve`), Zenith mines recurring failure patterns from your sessions, benchmarks improvements against your personal 20-task suite, writes an actionable `evolution-report.md`, and runs **mutation testing** (`zenith-evolve mutate`) to catch weak tests that pass even when code is broken. |
| **⚡ Inline & Stacked `/commands` + AGY Parity (48 Commands)** | `slash-commands.mjs` dynamically expands all **48 slash commands** (including 13 AGY workflow & skill-mirror commands such as `/teamwork`, `/boost`, `/learn`, `/compact`, `/schedule`, `/browser`, `/brainstorming`) **mid-message** (`this is a test /code-review`) and **stacked** (`/grill-me /goal /swarm ...`) across stock OpenCode CLI & Desktop on Linux and Windows — with false-positive guards for paths, URLs, and code blocks, KV-cache-safe injection, and `/boost` `xhigh` + policy-respecting `strongStart` escalation. |
| **👁️ Modality-Aware Vision Failover & Anti-Hallucination Guard** | `provider-capabilities.mjs` (`supportsVision`) + `media.mjs` (`hasImageInput`/`hasVisionTranscript`, failing closed if any `<image_visibility_warning>` is present) route image turns exclusively to vision-capable models and the dedicated **`omni-vision`** combo. `vision.mjs` auto-transcribes attached images via `bin/see` in full `"auto"` fallback mode (excluding `dva/*`, per-model >7d staleness filtering, `omni-vision`/`auto/vision` prioritization, `45 s` total auto wall-clock budget with `55 s` guard timeout, `120 s` per-hash negative cache, and `try/catch` fs safety), and if zero vision models are healthy, `auto-failover` injects **`[VISION_UNAVAILABLE_GUARD]`** so text-only fallbacks never hallucinate image content. |
| **🩺 Dynamic Self-Healing & Cliff-Safe Failover** | Full dynamic model resolution across `agent-categories.mjs` (all 23 agents), `deploy_bundle.py`, `oclib.py` (`subscription_free_capped`, normalized `enrich_model_meta`), `strong-model.mjs` (tier-aware paid-frontier anti-downgrade & double-prefix fix), `verify-claims` (dynamic reviewer pool + direct endpoints), `zenith-race`, and `zenith-swarm`. Pairs window-aware ladder selection (`contextWindow × 0.70 >= activeTokens`), **3-stage zero-LLM 1M→128k cliff waterfall**, same-provider `thoughtSignature` sanitization, **pre-header TTFB hang guard (`45 s` / `60 s` via `ev.response` fetch intercept)** + protocol-agnostic SSE watchdogs (`120s`/`240s`/`360s`), 5xx safety-screening + regional 400 / NVIDIA `DEGRADED` / `401` / `empty-response` / compaction recovery failover, cross-instance `globalThis` recovery locking + `nudge-gate` same-source dedup (with trailing-user stale-event protection), ISO/HTTP-date/duration `Retry-After` fidelity (up to 24h), nested/gateway-scoped `Unknown parameter` self-healing, lockfile-protected monotonic cooldowns (with corruption guard, expiry pruning & exact `30 s` `ECONNREFUSED`), and 2-probe recovery hysteresis + capped-free exponential backoff in `sentinel.py`. 👉 [Self-Healing & Context Guide](docs/GUIDE.md#7-dynamic-self-healing-context-lifecycle--verification) |
| **✅ Evidence-First Verification & Guardrails** | `verify-claims` dynamically resolves its reviewer pool from `reviewer-ranking.json`, `lab_results.json`, and `ladders.json` (falling back to direct OpenAI-compatible endpoints from `opencode.json` when OmniRoute is absent, with a `15 s` straggler grace cap, timeout/truncation reviewer cooldowns, verdict-first JSON prompts, and `<image_transcript>` reviewer context), always verifies `omniroute/*` combos and mid-session downgraded sessions (clearing stale downgrade flags once a turn completes cleanly on a paid frontier model, and guarding `ESCALATE_AT` so a paid frontier model never downgrades to a free or `omniroute/*` route), runs a zero-cost deterministic repo-relative stub detector (`todo!()`, `unimplemented!()`, `not yet implemented`, `placeholder`, `NotImplementedError`, `// TODO: implement`), detects plain-text fake tool calls & XKiro leaks (`answercheck.mjs`), enforces mandatory GUI visual verification (`[GUARDRAIL]` via `grim`/`hyprctl` + `bin/see`), and routes `verifier`/`code-reviewer` cross-family on `omniroute/omni-review`. |
| **🛡️ Zero-Key Safe & `paid-first` Routing + Credential Vault Guard** | Works out of the box with **zero paid API keys**, or leads every turn with your subscriptions under **`paid-first`** (preserving manual model pins and failing over automatically to free ladders). **`secrets.mjs` credential-vault read protection** blocks direct tools, `grep`, shell, and Code Mode `execute` from reading raw credential vaults (`free-models.env`, `storage.sqlite`, `auth.json`, `~/.ssh`, `~/.gnupg`, `~/.aws/credentials`, `.netrc`, `/proc/*/environ`) into session storage, redacts `KEY=value` secrets in project `.env` reads, and applies pattern-based redaction for unconfigured live-looking API tokens (`sk-ant-api03-`, `ghp_`, `github_pat_`, `AKIA`, `nvapi-`, `sk-proj-`, `sk-or-v1-`). Includes resilient `oc-status.py` OmniRoute probing (`5.5s` + `/api/health` fallback under CPU load), `uv_cwd` deleted-CWD guards, and full Linux/Windows `-NoOmniRoute` parity. |

---

## ⚡ 60-Second Quick Start

> [!IMPORTANT]
> Requires **OpenCode `2.7.0+`** (compatible with `2.6.7+`; in `v2.7.0`, standalone `webfetch` moved into Code Mode `fetch()` and `opencode_api` gates `fetch("opencode:///api/...")`). First-time setup installs dependencies and downloads OpenCode/OmniRoute (10–30 min depending on connection). If interrupted, just re-run `./install.sh` — it resumes cleanly.

### 3-Step Install (Linux & Windows)

```bash
# 1. Clone the repository
git clone https://github.com/Mimogu/opencode-zenith.git
cd opencode-zenith

# 2. Run the turnkey installer (symlinks CLIs, plugins, skills, and timers)
./install.sh                  # Linux (Ubuntu, Debian, Arch, Fedora, openSUSE, Alpine)
# .\windows\install.bat       # Windows

# 3. Open a new terminal and launch OpenCode
opencode
```

<details>
<summary><b>Alternative install methods (one-liner, offline deploy, Windows ZIP)</b></summary>

- **Linux one-liner:**
  ```bash
  curl -fsSL https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/install.sh | bash
  ```
- **Windows PowerShell one-liner:**
  ```powershell
  irm https://raw.githubusercontent.com/Mimogu/opencode-zenith/main/windows/install.ps1 | iex
  ```
- **Isolated Offline Linux Deploy (no package installs or downloads):**
  ```bash
  ZENITH_OFFLINE=1 ./install.sh
  ```
- **Windows ZIP (No Git):** Download ZIP → extract all files → run `windows\install.bat` → open a new terminal and run `opencode`.

</details>

> [!TIP]
> **Low-RAM laptops & Wayland desktops:** Set `OPENCODE_LEXICAL_ONLY=1` in `~/.config/opencode/free-models.env` for zero-RAM pure BM25 recall without Ollama. Optional `camofox-browser.service` stays off by default (saving ~400–720 MB RSS) unless `OPENCODE_START_CAMOFOX=1` is set or an enabled `camofox` MCP exists in `opencode.json` (and stays inside `Xvfb` via `virtual-display.conf`).

---

## 📖 Daily Recipes

Want step-by-step walkthroughs with screenshots-worth of detail? Read the full **[Beginner-Friendly User Guide (docs/GUIDE.md)](docs/GUIDE.md)**.

### 1. Open Your Obsidian Brain Graph & Import Your Vault
```bash
# Export Zenith's memory database into your Obsidian vault
zenith-dream --export

# Preview importing notes + [[wikilinks]] from your own Obsidian vault (safe dry run)
zenith-dream --vault ~/Documents/MyObsidianVault --import --dry-run

# Run full sleep-time consolidation now (dedup, link, supersede, distill, export)
zenith-dream --consolidate
```
Then open **`~/.config/opencode/memory-vault/`** in Obsidian (on Linux, press **`Ctrl+H`** in the file picker to see `.config`), press **`Ctrl+G`** for Graph View, and type `-file:00-index` in the filter for a clean brain map. 👉 [Full Obsidian Memory Guide](docs/GUIDE.md#1-obsidian-brain-graph-memory-guide)

### 2. Build Features Autonomously with `/ralph-loop` (`zenith-loop`)
```bash
# Initialize .zenith-loop/feature_list.json in your repo
zenith-loop init --dir . --goal "Add dark mode toggle" --verify-cmd "npm test"

# Run pending features in fresh contexts inside a Bubblewrap sandbox (optionally seed from a handoff)
zenith-loop run --dir . --max-tasks 5 --sandbox
zenith-loop run --dir . --max-tasks 5 --handoff .zenith/handoffs/latest.yaml
```
Or inside OpenCode chat: `/ralph-loop run --max-tasks 5 --sandbox`. [Full `zenith-loop` guide](docs/GUIDE.md#2-autonomous-building-with-zenith-loop-ralph-loop)

**Moving a conversation to a fresh session?** Use `/handoff-new` to prepare one early. The new session waits for your first message. If you have a saved snapshot but no link, open a new session in the same directory and run `/handoff`.

### 3. Race Multiple Models on a Tough Bug with `/race` (`zenith-race`)
```bash
# Preview the tournament plan first
zenith-race --dir . --prompt "Fix the race condition in cache.py" --verify "pytest" --dry-run

# Run the race and cleanly rebase the winning patch onto HEAD
zenith-race --dir . --prompt "Fix the race condition in cache.py" --verify "pytest" --apply
```
Or inside OpenCode chat: `/race --prompt "fix cache race" --verify "pytest" --apply`. 👉 [Full `zenith-race` Guide](docs/GUIDE.md#3-racing-models-on-tough-bugs-with-zenith-race-race)

### 4. Make OpenCode Learn From Your Sessions with `/evolve` (`zenith-evolve`)
```bash
zenith-evolve mine                                              # Mine recurring failure archetypes
zenith-evolve init-bench                                        # Seed 20-task personal benchmark
zenith-evolve run --dry-run                                     # Generate evolution-report.md safely
zenith-evolve mutate --file src/auth.py --test-cmd "pytest"     # Run mutation testing on a file
```
Or inside OpenCode chat: `/evolve --dry-run`. 👉 [Full `zenith-evolve` Guide](docs/GUIDE.md#4-making-opencode-learn-from-itself-with-zenith-evolve-evolve)

### 5. Coordinate Parallel Workers with `/swarm` (`zenith-swarm`)
```bash
# Preview the worker fan-out plan first
zenith-swarm run --dir . --tasks tasks.json --mode code --worktrees --dry-run

# Run parallel workers in isolated git worktrees and inspect the board progressively
zenith-swarm run --dir . --tasks tasks.json --mode code --worktrees --max-workers 4
zenith-swarm board --db .zenith-swarm/board.db --since 0 --summary
```
Or inside OpenCode chat: `/swarm run --dir . --tasks tasks.json --mode code --worktrees`. 👉 [Full `zenith-swarm` Guide](docs/GUIDE.md#5-interactive-swarms-with-zenith-swarm-swarm)

### 6. Run Parallel Deep Research with `/deep-research`
```bash
# Fan out 4 parallel read-only research angles, write a cited report, and save to your Obsidian vault
# (existing non-empty --out files are preserved via a .swarm-<id> sidecar unless --force is passed)
zenith-swarm research \
  --topic "Compare SQLite WAL vs rollback journal for local AI memory" \
  --out report.md \
  --save-to-vault

# Explicitly overwrite an existing report.md
zenith-swarm research --topic "Compare SQLite WAL vs rollback journal" --out report.md --force
```
Or inside OpenCode chat: `/deep-research "Compare SQLite WAL vs rollback journal" --save-to-vault`. 👉 [Full `/deep-research` Guide](docs/GUIDE.md#6-parallel-deep-research-with-deep-research-and-obsidian-vault)

### 7. Customize Models & Routing Profiles
- **API Keys (Optional):** Add free or paid keys to `~/.config/opencode/free-models.env` (`OPENROUTER_API_KEY`, `NVIDIA_API_KEY`, `OMNIROUTE_API_KEY`; optional `EXPLABS_API_KEY` if you have a verified card on file with Experiential Labs) and run `opencode service restart`.
- **Provider auto-detection:** Out of the box, `zenith-config.json` enables only zero-card providers (`["opencode", "nvidia"]`). During install/update, Zenith auto-enables each additional provider you have actually configured: `omniroute` (key set or `~/.omniroute` exists), `openrouter`, **`explabs` (strictly opt-in — enabled only when `EXPLABS_API_KEY` is set and not blocked by `402 card_required`)**, plus custom/OAuth providers found in `opencode.json`, `auth.json` or `opencode.db` (e.g. `google-ai-plan`). A `zenith-config.json` you have customized is never rewritten; only providers whose keys you enter during that install run are appended.
- **Spend & Failover Policy:** Edit `routingProfile` in `~/.config/opencode/zenith-config.json` (template: [config/zenith-config.example.json](config/zenith-config.example.json)):

| `routingProfile` | Paid Automation Allowed | Best For |
| :--- | :--- | :--- |
| **`free-only`** | No routes classified as paid | Users who want free automation only |
| **`subscription-saver`** *(default)* | None (manual picker only; free fallback & subagents) | Saving paid subscriptions for manual turns |
| **`balanced`** | `subagent` + OpenCode Go meter pacing | Pacing Go quotas with automatic free fallbacks |
| **`maximum-quality`** | `subagent` + `fallback` (with cross-provider failback) | Paid subagents & fallback while keeping `default`/`chore` free |
| **`paid-first`** | `default` + `subagent` + `chore` + `fallback` (listed in `paidActions`; `background` stays free-only) | Paid/OAuth/Go subscribers who want frontier models leading every turn (`goEconomy` for `quick`), preserving manual model pins and failing over automatically to free ladders on quota/cooldown |
| **`custom`** | Explicit `paidActions` (`background` stays free-only) | Granular per-action control |

**A provider key grants access, not spending permission.** Keep keys on your own machine. For automatic paid fallback, authorize the provider, list the model in `paidModels`, include `fallback` in `paidActions`, and select a profile that permits it. Manual model selection is separate.

**Paid main model, free routine work:** In your existing `zenith-config.json`, use `"routingProfile": "paid-first"` and `"paidActions": ["default", "subagent", "fallback"]`. Omitting `chore` keeps the small model, titles, quick tasks and compaction on free routes. Specialist agents can still use paid models. Add `chore` back to opt into paid routine work.

No model IDs need to be pinned for these tasks. Zenith selects quick work and titles from the `quick` ranking and compaction from `explore`. The sentinel updates the selected models as rankings, availability and cooldowns change. The IDs in `opencode.json` show current selections, not permanent defaults. See [routing details](config/HARNESS.md#failover-and-failback).

Zenith treats positive input or output prices in `ladders.json` as evidence that a route is paid. It cannot see every gateway's billing rules. Without price data, NVIDIA, Explabs and OmniRoute routes can still be classified as free. For a strict spending limit, use provider-side caps and disable unverified providers or list their metered routes in `nonFreeModels`.

Retry and recovery share a limit of five automatic switch attempts per user turn (resetting on `<background-result>` subagent wakeups or after a 2-minute idle gap) within a running plugin instance. NVIDIA NIM safety-screening 503 outages cool all NVIDIA-backed routes together (`nvidia/*`, `omniroute/nvidia/*`, `openrouter/nvidia/*`, min 5 min) so failover skips directly to healthy non-NVIDIA models, while explicit 4xx content rejections stop rather than moving the request to another provider. Helpers check cooldowns and shared OpenCode quota limits before using a configured model.

---

## 📚 Reference Hub (Click to Expand)

<details>
<summary><b>🕹️ All 48 Slash Commands</b> — Build, review, explore, automate, and evolve (inline &amp; stacked supported)</summary>

Every command works at the start of a message, **inline mid-message** (`this is a test /code-review`), or **stacked** (`/grill-me /goal /swarm ...`) across stock OpenCode CLI & Desktop on Linux and Windows (guarded against paths, URLs, and code blocks; opt out with `#nocmds` or `OPENCODE_NO_SLASH_EXPANDER=1`). Full usage examples live in the [Complete Skills Catalog](docs/skills-catalog.md#1-slash-commands-command).

| Category | Commands |
| :--- | :--- |
| **Build, Plan & Debug** | `/feature-dev` · `/plan` · `/plans` · `/brainstorming` · `/debug` · `/systematic-debugging` · `/build-fix` · `/tdd` · `/test-coverage` · `/refactor-clean` · `/verify` · `/verification-before-completion` · `/eval` · `/scratch` |
| **Review, Security & Git** | `/code-review` · `/review-pr` · `/security-scan` · `/grill-me` · `/git-workflow` |
| **Exploration, Context & Docs** | `/explore` · `/deep-research` · `/graphify` · `/update-docs` · `/aside` · `/checkpoint` · `/compact` · `/handoff` · `/handoff-new` |
| **Multi-Agent, Media & Automation** | `/teamwork` · `/boost` · `/browser` · `/img` · `/video` · `/loop` · `/schedule` · `/stop` · `/goal` · `/ralph-loop` · `/race` · `/swarm` |
| **Harness, Memory & Skills** | `/oc-status` · `/lab` · `/learn` · `/dream` · `/evolve` · `/find-skills` · `/skill-create` · `/skill-creator` |

| Command | What it does | Example |
| :--- | :--- | :--- |
| `/aside` | Answer a quick side question without derailing the current task | `/aside difference between TCP and UDP?` |
| `/boost` | Max-rigor escalation mode: deep analysis, edge-case audit, and policy-respecting `xhigh` effort + `strongStart` routing | `/boost audit the payment lock logic` |
| `/brainstorming` | AGY design discovery with read-only `<HARD-GATE>`, codebase recon first, 2–3 approaches, and `/plan` handoff | `/brainstorming redesign notification routing` |
| `/browser` | Interactive browser automation & inspection: lightest tool first, single new tab hygiene, `see` visual checks, and approval gates | `/browser inspect staging checkout flow` |
| `/build-fix` | Fix build/compiler errors surgically one at a time | `/build-fix npm run build fails with TS2322` |
| `/checkpoint` | Save verification state and progress checkpoint | `/checkpoint save migration progress` |
| `/code-review` | Two-sided AGY code review: crafted `BASE_SHA..HEAD_SHA` requests and technical verification / YAGNI pushback when receiving feedback | `/code-review check staged changes` |
| `/compact` | Proactively compress context into a Verified Workspace Ledger and persist `.zenith/handoffs/latest.yaml` (`zenith.handoff.v2`) | `/compact before switching to integration tests` |
| `/debug` | AGY systematic debugging: Iron Law root-cause first, boundary instrumentation, failing test first, and 3-strike architectural gate | `/debug checkout button fails on Safari` |
| `/deep-research` | Parallel multi-angle read-only research & cited report (`zenith-swarm research`) | `/deep-research "SQLite WAL vs rollback" --save-to-vault` |
| `/dream` | Run sleep-time memory consolidation & Obsidian sync (`zenith-dream`) | `/dream --dry-run` |
| `/eval` | Evaluate changes against acceptance criteria | `/eval check this PR against the spec` |
| `/evolve` | Run offline GEPA self-evolution report (`zenith-evolve`) | `/evolve --dry-run` |
| `/explore` | Explore and explain codebase architecture via explorer subagent | `/explore how does auth reach the DB?` |
| `/feature-dev` | Guided feature development with architecture focus | `/feature-dev add CSV export to reports` |
| `/find-skills` | Check local `~/.agent-vault/INDEX.md` first, search via non-interactive `oc-skills find`, and install with security scanning | `/find-skills playwright visual testing` |
| `/git-workflow` | AGY end-to-end Git discipline: branching, conventional commits, safe merge/rebase, worktree isolation, and verified branch finishing | `/git-workflow prepare feature/auth for PR` |
| `/goal` | Autonomous deep-dive execution with Iron Law fresh verification, milestones, 3-strike stop rule, and `/ralph-loop`/`/swarm` escalation | `/goal migrate retries and prove tests pass` |
| `/graphify` | Query the project's Graphify knowledge graph | `/graphify query "what calls payments?"` |
| `/grill-me` | Read-only design alignment interview (`<HARD-GATE>`) with codebase recon first and clean `/plan` handoff | `/grill-me stress-test my checkout redesign` |
| `/handoff` | Resume seamlessly from a saved Zenith v2 context handoff YAML snapshot | `/handoff` |
| `/handoff-new` | Prepare the same linked session that Zenith creates automatically at context rollover. Open the link and type `continue`; the target waits without running. | `/handoff-new` |
| `/img` | Create or edit an image with native `generate_image` | `/img minimal isometric workshop, square` |
| `/lab` | Run the live model capability lab and recalibrate ladders | `/lab compare free models on fix-bug` |
| `/learn` | Curate session learnings: manage procedural guardrails via `oc-lessons`, save verified L2 facts, and preview `zenith-dream` | `/learn record the SQLite WAL lock fix` |
| `/loop` | Schedule a recurring task with native automations | `/loop 30m check system health` |
| `/oc-status` | Show live harness status (`<1s`: ladders, cooldowns, services, memory) | `/oc-status` |
| `/plan` | AGY implementation plan: scope check, `Consumes`/`Produces` interfaces, bite-sized TDD steps, no placeholders, and self-review | `/plan rollout for the auth rewrite` |
| `/plans` | AGY dual-verb planning workflow (`write` plan-only with zero edits, or `execute` an approved plan with review checkpoints) | `/plans write billing webhook retry architecture` |
| `/race` | Best-of-N parallel git worktree tournament (`zenith-race`) | `/race --prompt "fix race" --verify "pytest"` |
| `/ralph-loop` | Fresh-context-per-task autonomous outer loop (`zenith-loop`) | `/ralph-loop run --max-tasks 5 --sandbox` |
| `/refactor-clean` | Remove dead code and consolidate duplicates | `/refactor-clean src/legacy` |
| `/review-pr` | Review correctness, tests, types, and security | `/review-pr 42 --focus=tests` |
| `/schedule` | Create, inspect, pause, resume, update, or delete cron/recurring automations strictly via native `tools.automation.*` | `/schedule every weekday 09:00 run health audit` |
| `/scratch` | Run an isolated scratch script to test an API or repro | `/scratch test date-parsing edge case` |
| `/security-scan` | Audit agents, hooks, MCPs, permissions, and secrets | `/security-scan audit MCP permissions` |
| `/skill-create` | Turn git history or workflows into reusable skills | `/skill-create make release checklist skill` |
| `/skill-creator` | AGY skill authoring workflow: compliant `SKILL.md`, progressive disclosure, evals/benchmarks, trigger optimization, and audit check | `/skill-creator build and benchmark a dbt skill` |
| `/stop` | Pause or delete a recurring `/loop` or `/schedule` automation | `/stop pause the health-scan loop` |
| `/swarm` | Parallel multi-worker swarm (`zenith-swarm`) with right-sizing, disjoint ownership, cold-start briefs, and author != verifier | `/swarm run --dir . --tasks tasks.json --worktrees` |
| `/systematic-debugging` | AGY root-cause debugging protocol: Iron Law first, multi-component instrumentation, single-variable hypotheses, and 3-strike gate | `/systematic-debugging isolate flaky websocket test` |
| `/tdd` | Enforce TDD workflow with 80%+ coverage | `/tdd write tests then implement discount` |
| `/teamwork` | Coordinate specialist subagents in-session via native `task` (parallel read-only recon, disjoint edits, crafted briefs, author != verifier) | `/teamwork audit API, implement pagination, verify` |
| `/test-coverage` | Analyze and improve test coverage | `/test-coverage raise coverage on billing` |
| `/update-docs` | Update documentation for recent changes | `/update-docs document the new CLI flags` |
| `/verification-before-completion` | AGY verification gate: Iron Law fresh command evidence before any completion claim, Red-Flag wording ban, and VCS diff audit | `/verification-before-completion check auth fix` |
| `/verify` | 6-phase mechanical verification with Iron Law fresh evidence, Red-Flag ban, Red-Green regression proof, and VCS diff audit | `/verify` |
| `/video` | Create a video with native `generate_video` | `/video paper plane over desk, 5s, silent` |

</details>

<details>
<summary><b>🧩 All 12 Shipped Plugins (<code>config/plugins/</code>)</b></summary>

| Plugin | What It Does |
| :--- | :--- |
| **`context-engine`** | Core micro-harness: OpenCode `v2.4.0+` `session_part` hydration (`lib/session-parts.mjs`, `XDG_DATA_HOME`-aware `resolveOpencodeDb`), KV-cache prefix locking (`turnEnvelopes`, cache-aware `linkcheck` & per-turn `progress`/recitation scoping), **inline & stacked `/command` expander (`slash-commands.mjs`, 48 commands + `/boost` `xhigh`/`strongStart`)**, T0–T4 context lifecycle (`tool-output.mjs` `>32 KB` disk offloading, `context-budget.mjs` dual ceilings, `handoff.mjs` `zenith.handoff.v2` `≤3 KB` YAML rollover + `SessionNotFoundError` `_tag` detection + live `git` compaction anchoring + same-provider `thoughtSignature` sanitization), **default-on 2-tier body-aware `SkillRouter` & `Playbooks` with automatic `<64k` context-window suppression** + **`OPENCODE_LEXICAL_ONLY=1`** zero-RAM BM25 mode, tier-aware `strong-model.mjs` (never downgrades paid frontier models to free/`omniroute/*`) & `skill-finder.mjs`, `vision.mjs` auto-transcription via `bin/see` (`"auto"` fallback with `45 s` budget / `dva/*` exclusion / `try/catch` fs safety + `120 s` negative failure cache), `browsers.mjs` 15m TTL + intent gating, **`secrets.mjs` credential-vault read guard (`guardVaultRead`) + project `.env` & unconfigured live-token pattern redaction**, procedural guardrails (`lessons.mjs`), plain-text fake tool-call / XKiro leak detection (`answercheck.mjs`), tail-recitation (`progress.mjs`), `10`/`10` cache-aligned observation masking (`prune.mjs`), alternating-safe `ThrashCircuitBreaker` (`guards.mjs`), adaptive `effort-router.mjs`, `post-edit-sensor.mjs`, same-source deduped `nudge-gate.mjs`, `read-viewport.mjs`, `gui-visual-verify` `[GUARDRAIL]`, `toolhints.mjs`, and `media.mjs`. |
| **`hashline-edit`** | Registers `hashline_read`, `hashline_edit` (`LINE#HASH` zero-drift atomic edits; keeps CRLF, BOM, file mode and symlinks), and `rlm_analyze` (sandboxed read-only Python 3 REPL for oversized files). Relative paths resolve against the session's project directory (optional `workdir` argument). |
| **`auto-failover`** | **Modality-aware vision failover** (`provider-capabilities.mjs` `supportsVision`, `omni-vision` combo, and single-use **`[VISION_UNAVAILABLE_GUARD]`** when zero vision models are healthy), canonical `agent-categories.mjs` (all 23 agents), window-aware ladder selection (`contextWindow × 0.70 >= activeTokens`), 3-stage zero-LLM 1M→128k cliff waterfall, anti-loop compaction circuit breaker, **pre-header TTFB hang guard (`45 s` / `60 s`, LIFO cleanup on pre-header failures)** + protocol-agnostic SSE progress watchdog (`120 s` / `240 s` / `360 s` + 1 same-model retry on strong/paid blips), 5xx safety-screening + regional 400 / NVIDIA `DEGRADED` / function-not-found / generic `401` / `empty-response` / compaction recovery failover (preserving genuine 4xx content-rejection stops), cross-instance shared recovery locking (`globalThis` scoped by `configDir` + trailing-user stale-event guards), ISO 8601 / RFC 7231 / duration `retryAfter` cooldown honoring (clamped up to 24h) + unified `6 h` 404/geo cooldown, nested & gateway-scoped `Unknown parameter` learning & stripping (`state/unsupported-params.json`), **exclusive-lockfile monotonic cooldown writes** (`writeCooldownFallback` + expired-entry pruning + async ledger sync), paid-recovery clearing of `__zenithDowngradedSessions`, dynamic `experimental.model.resolve` pin recovery, post-compaction `sessionTokens`, OpenCode Go / `subscription_free_capped` skipping, scoped OmniRoute `401` cooldowns, exact `30 s` `ECONNREFUSED` gateway cooldown + `omniroute.service` auto-restart, and safe cross-provider paid failback. |
| **`verify-claims`** | Checks edited file mtimes, zero-cost deterministic repo-relative stub detection (`todo!()`, `unimplemented!()`, `not yet implemented`, `placeholder`, `NotImplementedError`, `// TODO: implement`), document figures (`doc-audit`), media outputs, and mutation-testing signals (including `hashline_edit` and Code Mode `execute` edits); dynamically builds its reviewer pool (`reviewer-ranking.json` + `lab_results.json` + `ladders.json` + `opencode.json`), discovers direct OpenAI-compatible endpoints (`directProviders()`) so reviews work even when OmniRoute is offline, caps straggler grace at `15 s`, cools down timed-out or truncated (`finish === "length"`) reviewers, includes `<image_transcript>` context for screenshot-based answers, always verifies `omniroute/*` combos and downgraded sessions while recovering cleanly on paid frontier turns (`isRecoveredPaidTurn`), guards `ESCALATE_AT` (`canEscalateTo`) so paid frontier models never escalate downward to free/`omniroute/*` routes, and skips LLM review only on non-downgraded frontier strong/paid models. |
| **`readonly-guard`** | Programmatically blocks file writes, `hashline_edit` (direct or via Code Mode `execute`), and mutating shell commands/redirections for read-only agents (`explorer`, `quick`, `reviewer`, `plan`, or any agent with `edit: deny`). |
| **`approval-gate`** | Holds risky browser publishing, posting, or form-sending actions until you approve in chat (or via `oc-approve`), refunding single-use approvals if blocked downstream. |
| **`undo-guard`** | Snapshots targeted files (≤ 25 MB, skipping `.git`/`node_modules`, unwrapping `rtk`) to `~/.local/share/opencode/undo/` before destructive edits/deletes (direct tools, `apply_patch`/`multiedit`, and edits inside Code Mode `execute`), coupled with `/rewind` (`undo-list` to inspect). |
| **`tab-guard`** | Prevents agents from navigating or closing browser tabs they didn't open themselves. |
| **`subagent-dedupe`** | Stops duplicate identical subagent calls when nothing changed in between (edits inside Code Mode `execute` count as changes), using shared `agent-categories.mjs` and strictly vision-filtering `vision` subagents via `isVisionModel()`. |
| **`godot-headless.js`** | Adds `--headless` to agent Godot commands (except `-e`/`--editor`) so desktop windows never steal focus. |
| **`graphify.js`** | Post-execution knowledge-graph hints without bypassing shell permission rules. |
| **`rtk.ts`** | Compresses noisy shell outputs via `rtk` while preserving permission prompts. |

</details>

<details>
<summary><b>📚 291 Skills Across 24 Domains</b> — 8 Core + 283 On-Demand Vault</summary>

Browse the full per-skill reference in the **[Complete Skills Catalog](docs/skills-catalog.md)** (including the [23 active agent definitions](docs/skills-catalog.md#agent-inventory)).

- **8 Core Skills (Auto-loaded):** `brainstorming`, `code-review`, `find-skills`, `git-workflow`, `plans`, `skill-creator`, `systematic-debugging`, `verification-before-completion`.
- **283 On-Demand Vault Skills (`~/.agent-vault/INDEX.md`):**

| Domain | Count | Highlights |
| :--- | :---: | :--- |
| `omniroute` | 45 | `omni-combos-routing`, `omni-providers`, `omni-resilience`, `omni-cache`, `cli-health` |
| `engineering` | 42 | `api-and-interface-design`, `context-engineering`, `docker-infra`, `owasp-security` |
| `godot` | 22 | `godot4-dev`, `godot-gdscript`, `godot-3d-essentials`, `godot-shaders`, `godot-jolt-physics` |
| `data-science` | 19 | `data-analyze`, `ml-workflow`, `pdf`, `docx`, `pptx`, `xlsx` |
| `gamedev-core` | 19 | `game-ai`, `game-feel`, `level-design`, `shader-programming`, `procedural-gen` |
| `media-audio` | 19 | `ffmpeg`, `remotion-best-practices`, `canvas-design`, `edge-tts` |
| `academic` | 15 | `academic-paper`, `deep-research`, `scientific-writing`, `statistical-analysis` |
| `threejs` | 12 | `threejs-fundamentals`, `threejs-lighting`, `threejs-shaders`, `threejs-postprocessing` |
| `web-dev` | 10 | `frontend-design`, `modern-web-guidance`, `typescript-best-practices`, `supabase` |
| `gamedev-genres` | 9 | `fps-shooter`, `platformer`, `roguelike`, `rpg`, `tower-defense` |
| `roblox` | 9 | `roblox-luau`, `roblox-networking`, `roblox-datastores`, `roblox-studio-dev` |
| `unity` | 9 | `unity-csharp-scripting`, `unity-physics`, `unity-build-pipeline`, `unity-navmesh` |
| `gamedev-workflows` | 7 | `game-loop`, `game-jam`, `prototype-fast`, `steam-publish`, `itch-publish` |
| `verification-debugging` | 8 | `debugging-strategies`, `opencode-zenith-ops`, `parallel-debugging`, `playwright-best-practices`, `test-driven-development` |
| `minecraft` | 6 | `mcfunction-builder`, `minecraft-datapack`, `minecraft-modding`, `voxel-craft-cad` |
| `unreal` | 6 | `unreal-cpp-gameplay`, `unreal-blueprints`, `unreal-niagara`, `unreal-behavior-trees` |
| `blender-3d` | 5 | `blender-modeling`, `blender-animation`, `blender-image-to-3d` |
| `other-engines` | 5 | `bevy-ecs`, `defold-core`, `ebitengine-game`, `love2d-core`, `pygame-core` |
| `productivity` | 4 | `incident-triage`, `problem-decomposition`, `shell-automation`, `technical-writing` |
| `design-creative` | 3 | `creative-direction`, `desktop-ricing-design`, `visual-design-taste` |
| `prompt-engineering` | 3 | `prompt-architect`, `prompt-optimizer`, `visual-media-prompting` |
| `token-efficiency` | 3 | `model-routing-economy`, `prompt-cache-engineering`, `token-budget-playbook` |
| `web-engines` | 3 | `phaser-core`, `phaser-arcade-physics`, `pixijs-rendering` |

</details>

<details>
<summary><b>⏱️ Background Systemd Services & Timers (Linux)</b></summary>

| Unit | Schedule | Purpose |
| :--- | :--- | :--- |
| **`opencode-stack-watch.service`** | Always watching | Runs `omniroute.service` & `opencode-sentinel.service` only while OpenCode (or a scheduled timer job) is active; gates optional `camofox-browser.service` on `OPENCODE_START_CAMOFOX=1` or an enabled `camofox` MCP (isolated inside `Xvfb` via `virtual-display.conf` so it never leaks onto Wayland); stops services, unloads the active Ollama embed model, and stops `ollama.service` if `opencode-stack` started it (or `OPENCODE_STOP_OLLAMA_ON_IDLE=1`) **45 seconds** after the last window closes. |
| **`opencode-benchmark.timer`** | Daily at `04:00` | Runs `model_lab.py` to grade free/gateway models on real tasks and update `ladders.json`. |
| **`opencode-dream.timer`** | Every `6h` (+10m boot) | Runs `zenith-dream --consolidate` to deduplicate memories, sync `[[wikilinks]]`, and refresh your Obsidian vault. |
| **`opencode-evolve.timer`** | Sundays at `05:00` | Runs report-only `zenith-evolve` to mine failure patterns and write `evolution-report.md`. |

</details>

<details>
<summary><b>🌐 Browser Remote Control & Extension Setup</b></summary>

Zenith routes web tasks cleanly (see [config/CONNECTORS.md](config/CONNECTORS.md)):
- **Discovery / Reading:** Native `websearch` & Code Mode `fetch()` (gated by `webfetch`; standalone `webfetch` on `2.6.x`), plus Exa MCP for batch reads and Context7 (`@docs-lookup`) for library docs.
- **Interactive / Signed-In Sites:** Drives your real Chromium browser via `browse` MCP with `tab-guard` and `approval-gate` protection.

**One-time extension setup (Chrome, Brave, Edge, Opera, Vivaldi, Arc):**
1. Install the [OpenCode Browse extension](https://chromewebstore.google.com/detail/mfnicocicmmlkpjnaffgihfjhdgjkdjg).
2. Open your target site, sign in yourself, and click the extension icon to connect.
3. Optional: in extension **Options**, set **Collapse agent groups** to `Never`.

</details>

<details>
<summary><b>🎛️ Environment Kill-Switches (<code>OPENCODE_NO_*</code>)</b></summary>

Disable any individual harness layer without editing files (see [docs/GUIDE.md](docs/GUIDE.md#8-troubleshooting--kill-switches) for the full table):

- **Master switch:** `OPENCODE_CONTEXT_ENGINE=0` (disables the entire context engine)
- **Zero-RAM lexical mode (low-spec laptops without Ollama):** `OPENCODE_LEXICAL_ONLY=1` (pure BM25 recall & skill routing; never starts Ollama)
- **Per-prompt tags:** `#nocmds`, `#noskills`, `#nomem`, `#noimgread`, `#noinstall`
- **Common toggles:** `OPENCODE_NO_SLASH_EXPANDER=1`, `OPENCODE_NO_FAILOVER=1`, `OPENCODE_NO_HASHLINE_EDIT=1`, `OPENCODE_NO_READONLY_GUARD=1`, `OPENCODE_NO_SKILL_ROUTER=1`, `OPENCODE_NO_PLAYBOOKS=1`, `OPENCODE_NO_RECALL=1`, `OPENCODE_NO_LESSONS=1`, `OPENCODE_NO_PRUNE=1`, `OPENCODE_NO_EFFORT_ROUTER=1`, `OPENCODE_NO_POST_EDIT_SENSOR=1`, `OPENCODE_NO_CIRCUIT_BREAKER=1`, `OPENCODE_NO_VERIFY_CLAIMS=1`, `OPENCODE_NO_UNDO_GUARD=1`, `OPENCODE_NO_APPROVAL_GATE=1`, `OPENCODE_NO_TAB_GUARD=1`, `OPENCODE_STOP_OLLAMA_ON_IDLE=1`, `RTK_DISABLED=1`.
- **Service & timeout tuning:** `OPENCODE_START_CAMOFOX=1` (opt into auto-starting `camofox-browser.service` with `opencode-stack`), `OPENCODE_TTFB_TIMEOUT_MS` (override pre-header TTFB hang guard; default `45000` / `60000` paid), `OPENCODE_STALL_MS` (override SSE stream watchdog; default `120000` / `240000` / `360000`).

</details>

<details>
<summary><b>🧪 Diagnostics, Tests & Release Checks</b></summary>

**Read-Only Diagnostic CLIs (Zero Model Calls):**
```bash
zenith-doctor                   # Policy, opencode.json, plugins, runnable MCPs & browse.timeout check
~/.config/opencode/oc-status.py # Fast (<1s) live ladders, cooldowns, services, memory & Ollama
zenith-cache --days 7           # Prompt-cache hit rates by model
zenith-usage --days 7           # Rolling token & step totals
```

**Repository test suite (803 passing tests: 500 Bun across 38 suites + 35 Node + 268 Python, plus 45/45 playbook eval)** — Run from the repository root. Use `python3 scripts/audit.py` without `--installed` to audit only the checkout (including 12/12 Bun plugin export checks, `bash -n`, and PowerShell 5.1 static checks). The Linux smoke test and desktop updater tests require Bubblewrap.
```bash
python3 scripts/audit.py --installed
pyright
ruff check config/*.py config/lib/*.py config/scripts/*.py config/tools/*.py config/tests/*.py scripts/*.py config/bin/see
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s config/tests -p 'test_*.py'
node --test config/tests/failover_cliff.test.mjs config/tests/test_skill_router.mjs
bun test --timeout 15000 config/tests/*.test.mjs
node config/tools/playbook_eval.mjs
scripts/smoke-linux.sh
```

</details>

<details>
<summary><b>❓ Quick Troubleshooting & FAQ</b></summary>

- **`401: No cookie auth credentials found` from OpenRouter:** Open a **new** terminal so `free-models.env` is sourced, run `opencode service restart`, and verify `echo "${#OPENROUTER_API_KEY}"` is non-zero.
- **Do services stay running after I close OpenCode?** No — `opencode-stack-watch.service` stops `omniroute`, `sentinel`, and unloads the active Ollama embedding model (`keep_alive: 0`) **45 seconds** after your last OpenCode window closes. It also stops `ollama.service` when `opencode-stack` started it (or when `OPENCODE_STOP_OLLAMA_ON_IDLE=1`); an Ollama you started yourself keeps running. Scheduled benchmark/dream/evolve runs keep the stack up until they finish.
- **How do I invoke a vault skill?** Just describe your task (the 2-tier router injects matching skills automatically) or mention `@skill-name` directly.
- **Want optional semantic memory search (or zero-RAM lexical mode on low-spec hardware)?** BM25 keyword search works out of the box with zero setup (`OPENCODE_LEXICAL_ONLY=1` forces pure zero-RAM BM25 recall & skill routing without ever starting Ollama). For local vector search, install [Ollama](https://ollama.com) and run `ollama pull embeddinggemma` (~620 MB).

👉 See [docs/GUIDE.md](docs/GUIDE.md#8-troubleshooting--kill-switches) for more troubleshooting steps.

</details>

---

## 🔄 Updating & Uninstalling

- **Update:** Re-run `./install.sh` (or `git pull && ./install.sh` on Linux; `windows\install.bat` on Windows). Your API keys (`free-models.env`), `zenith-config.json`, `memory-vault/`, memory database (`l2_memory.db`), custom skills, and your own `opencode.json` providers, models, MCP servers and manually pinned default model (e.g. `google-ai-plan/gemini-4-neon`) are **never overwritten**; legacy `.env.example` flags (`OPENCODE_NO_SKILL_ROUTER=1`, `OPENCODE_NO_PLAYBOOKS=1`, `6`/`6` pruning) are migrated automatically while preserving `0600` permissions, retired models (`nemotron-3-ultra-550b-a55b`, `step-5-preview`, `laguna-xs-2.1`, `ddgw/*`) are dropped dynamically, and your previous config is backed up automatically.
- **Uninstall:** Run `./uninstall.sh` (Linux) or `windows\uninstall.bat` (Windows); add `-y` (or `ZENITH_YES=1`) to answer yes to every prompt. Stops timers/services and the on-demand stack, removes `~/.local/bin` symlinks, preserves `~/.agent-vault`, and prompts before removing `~/.config/opencode`. Base runtimes (Git, Python, Node, Bun, OpenCode CLI) stay installed.
- **Cross-platform launcher & Windows parity:** On Linux, `install.sh` wraps `~/.local/bin/opencode` and `~/.local/bin/opencode-desktop` with a **`uv_cwd` deleted-CWD crash guard** (falling back to `$HOME` if your shell's working directory was deleted while preserving custom wrappers) and symlinks `~/.local/lib/agy_*.py` cleanly into `~/.config/opencode/lib/`. On Windows, `windows\install.ps1` (strictly PowerShell 5.1 compatible, with unconditional startup TLS 1.2 and `-UseBasicParsing` on all web requests) creates `.cmd` shims in `%USERPROFILE%\.config\opencode\bin` (on your PATH) for `opencode` (with the same deleted-CWD guard and quote-breakout-safe `deploy_bundle.py --print-env` loader rejecting literal `"` values for `cmd.exe` `set`), every `zenith-*` CLI, and every `config/bin/*` tool (`see`, `zenith-doctor`, `oc-skills`, …; bash tools run through Git Bash), runs provider sync / legacy `free-models.env` & Windows User env migration / model alignment even when `-NoOmniRoute` is passed on low-spec laptops, uses the canonical `browse` MCP object timeout (`startup`/`catalog`/`execution`), and applies `Test-RetiredModel` filtering to `omniroute-combos.json`.

---

## 📄 License

Distributed under the **MIT License**. See [LICENSE](LICENSE) for details.
