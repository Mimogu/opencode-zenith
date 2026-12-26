<div align="center">

# 🚀 OpenCode Zenith

**A self-healing, cache-locked, memory-powered engineering harness for [OpenCode](https://opencode.ai) — built to get frontier results without burning your quota.**

[![OpenCode](https://img.shields.io/badge/OpenCode-%E2%89%A5%202.6.7-0ea5e9?style=for-the-badge)](https://opencode.ai)
[![Tests](https://img.shields.io/badge/Tests-Bun%20%2B%20Python-22c55e?style=for-the-badge)](#-reference-hub-click-to-expand)
[![Skills](https://img.shields.io/badge/Skills-290%2B%20Vault-8b5cf6?style=for-the-badge)](docs/skills-catalog.md)
[![Memory](https://img.shields.io/badge/Memory-Obsidian%20Graph-a855f7?style=for-the-badge)](docs/GUIDE.md#1-obsidian-brain-graph-memory-guide)
[![Zero-Key Safe](https://img.shields.io/badge/Routing-Zero--Key%20Safe-10b981?style=for-the-badge)](#-daily-recipes)
[![License: MIT](https://img.shields.io/badge/License-MIT-64748b?style=for-the-badge)](LICENSE)

Created & Maintained by **[Mimogu](https://github.com/Mimogu)**

[Architecture](#-3-layer-hybrid-meta-harness) · [Features](#-what-zenith-actually-does-for-you) · [60s Quick Start](#-60-second-quick-start) · [Daily Recipes](#-daily-recipes) · [User Guide](docs/GUIDE.md) · [Skills Catalog](docs/skills-catalog.md) · [Internals](config/HARNESS.md)

</div>

---

## 🏗️ 3-Layer Hybrid Meta-Harness

Instead of cramming everything into one giant prompt, Zenith wraps OpenCode in **three clean layers** — keeping your active context small, your prompt cache locked, and heavy autonomous work isolated in clean processes:

```mermaid
flowchart TB
    User["👤 You (OpenCode Desktop / CLI)"] --> L1

    subgraph L1["Layer 1 · OpenCode v2.6.7+ Kernel"]
        Core["Native V2 Hooks · Code Mode MCP · Compaction · Tool Execution"]
    end

    L1 <--> L2

    subgraph L2["Layer 2 · In-Process Micro-Harness (12 Plugins)"]
        CE["context-engine<br/>KV-Cache Lock · T0–T4 Context Lifecycle · handoff.v2 · 2-Tier Skill Router · Lessons · Adaptive Effort · Post-Edit Sensor"]
        HE["hashline-edit<br/>hashline_read · hashline_edit · rlm_analyze"]
        AF["auto-failover<br/>Window-Aware Cliff Waterfall · Protocol-Agnostic SSE Watchdog · Param Self-Healing · Paid Failback · Zero-Key Guard"]
        Guards["Safety & Quality Guards<br/>verify-claims (Stub Detector + Downgrade/Combo Audit) · readonly-guard · undo-guard (/rewind) · approval-gate · tab-guard · subagent-dedupe · rtk · graphify · godot-headless"]
    end

    L2 <--> L3

    subgraph L3["Layer 3 · Out-of-Process Macro-Harness & Sleep-Time Daemons"]
        Macro["Autonomous CLIs<br/>zenith-loop (/ralph-loop + bwrap)<br/>zenith-race (/race worktree tournament)<br/>zenith-swarm (/swarm & /deep-research)<br/>zenith-evolve (/evolve + mutation test)"]
        Dream["Sleep-Time Memory<br/>zenith-dream (/dream · every 6h)<br/>SQLite L2 ↔ Obsidian Brain Graph"]
        Stack["On-Demand Stack<br/>Capability-Aware sentinel.py · model_lab.py (04:00)<br/>opencode-stack-watch (auto-sleep 45s)"]
    end

    L3 --> Providers["☁️ Models: OpenCode Free/Go · OmniRoute · OpenRouter · NVIDIA NIM · Direct APIs"]
```

---

## ✨ What Zenith Actually Does For You

| Feature | What It Does In Plain English |
| :--- | :--- |
| **🎯 Hash-Anchored Edits & Large-File Analyzer** | `hashline_read` + `hashline_edit` attach a tiny content hash (`LINE#HASH`) to every line so the model can never corrupt a file if line numbers shift. Relative paths resolve against the session's real project directory (even under `opencode serve --service`). For massive logs or files, `rlm_analyze` runs a sandboxed read-only Python REPL (CPython audit hook; SQLite only `:memory:` or `file:…?mode=ro` with `uri=True`) so giant files never blow up your context window. |
| **🔒 Read-Only Agent Sandbox (`readonly-guard`)** | Read-only agents (`explorer`, `quick`, reviewers, `plan`, or any agent with `edit: deny`) cannot write to disk: direct edits, `hashline_edit` (also via Code Mode `execute`), shell redirections, `tee`, `sed -i`, piped heredocs, `| bash`, `<<<` here-strings and interpreter one-liners that write files are all blocked. Off: `OPENCODE_NO_READONLY_GUARD=1`. |
| **🧭 2-Tier Skill Router (94% Smaller Prompt) & Guardrails** | Bundles **290+ specialist skills** across 24 domains, but loads only **8 core skills** at startup — shrinking baseline skill overhead by ~94%. The 2-tier body-aware router injects matching skills on demand, while `lessons.mjs` automatically remembers past mistakes and warns the model before it repeats them. |
| **⚡ 3-Tier Context Lifecycle (T0–T4) & Prompt-Cache Protection** | Locks prompt prefixes across turns for **>90% KV-cache hit rates** while managing context across five tiers: **T0** offloads `>32 KB` tool outputs to `.zenith/tool-outputs/` (`tool-output.mjs`), **T1** batch-masks at `min(45% W, 100k)`, **T2** compacts with live `git` ground truth at `min(68% W, 175k)`, **T3** latches clean-boundary rollover at `2` compactions or `min(80% W, 190k)` writing `.zenith/handoffs/latest.yaml` (`zenith.handoff.v2`, `≤3 KB` secret-scrubbed YAML) for instant `/handoff` or `zenith-loop --handoff`, and **T4** (`min(90% W, 240k)`) triggers the emergency valve. |
| **🧠 Obsidian Brain-Graph Memory + `zenith-dream`** | Stores durable facts, architecture notes, and past sessions in SQLite (`l2_memory.db`) synced bidirectionally with an **Obsidian Markdown vault** (`~/.config/opencode/memory-vault/`). Every 6 hours, `zenith-dream` wakes up to deduplicate memories, connect `[[wikilinks]]`, retire outdated beliefs, and distill reusable rules. |
| **🔁 Fresh-Context Autonomous Loops (`zenith-loop`)** | Run `/ralph-loop` to work through a `feature_list.json` checklist automatically. Each feature runs in a **brand-new OpenCode process** (zero context rot), optionally inside a Bubblewrap (`bwrap`) sandbox, and only marks a task done when your real test command (`verify_cmd`) passes. |
| **🏁 Parallel Model Races + Critic (`zenith-race`)** | Stuck on a nasty bug? `/race` spins up isolated `git worktree` sandboxes, lets multiple models race to fix it in parallel, gates every candidate with your real test command, and has an independent **cross-model adversarial critic** pick the cleanest patch. |
| **🐝 Parallel Multi-Worker Swarms (`zenith-swarm`)** | Run `/swarm` to coordinate parallel headless OpenCode workers over a shared SQLite WAL message board. Each worker edits in its own isolated `git worktree` (with `.env` safely excluded from commits), receives only its scoped brief + `#seq` board refs (strict progressive disclosure), and cleans up automatically after synthesis. |
| **🔬 Parallel Deep Research (`/deep-research`)** | Need a thorough technical comparison? `/deep-research` splits your topic into orthogonal angles, launches parallel read-only researchers, synthesizes one cited Markdown report (`--out`), and can save findings directly into your Obsidian Brain Graph (`--save-to-vault`). |
| **🧬 Self-Learning Engine (`zenith-evolve`)** | Weekly (or on demand via `/evolve`), Zenith mines recurring failure patterns from your sessions, benchmarks improvements against your personal 20-task suite, writes an actionable `evolution-report.md`, and runs **mutation testing** (`zenith-evolve mutate`) to catch weak tests that pass even when code is broken. |
| **🩺 Dynamic Self-Healing & Cliff-Safe Failover** | Window-aware ladder selection (`contextWindow × 0.70 >= activeTokens`), **3-stage zero-LLM 1M→128k cliff waterfall** (Stage 0 dispatch → Stage 1 `<5 ms` reasoning/tool masking → Stage 2 `<6k`-token `zenith.handoff.v2` clean-room reset), same-provider + `thoughtSignature` reasoning sanitization, anti-loop compaction circuit breaker, protocol-agnostic SSE watchdogs (`120s` / `240s` / `360s`), automatic `Unknown parameter` stripping (`state/unsupported-params.json`), and capability-aware `sentinel.py` thresholds. 👉 [Self-Healing & Context Guide](docs/GUIDE.md#7-dynamic-self-healing-context-lifecycle--verification) |
| **✅ Evidence-First Verification & Guardrails** | `verify-claims` always verifies `omniroute/*` combo routes and mid-session downgraded sessions, runs a zero-cost deterministic stub detector (`todo!()`, `unimplemented!()`, `not yet implemented`, `placeholder`, `NotImplementedError`, `// TODO: implement`), enforces mandatory GUI visual verification (`[GUARDRAIL]` via `grim`/`hyprctl` + `bin/see`), and routes `verifier`/`code-reviewer` cross-family on `omniroute/omni-review`. |
| **🛡️ Zero-Key Safe Routing & Auto-Failover** | Works out of the box with **zero paid API keys**. If a model hits a rate limit (`429`), errors (`5xx`), stalls past its adaptive budget (after 1 same-model retry on strong/paid blips), or runs out of quota, `auto-failover` silently switches to the next healthy model on your ranked ladder (skipping `opencode/*-free` whenever OpenCode Go or the free-tier cap is active) — and never touches paid routes unless your `zenith-config.json` policy allows it. Python (`oclib.py`) and JS (`zenith-config.mjs`) agree on what is free (`nvidia/*`, `explabs/*`, `opencode/*-free`, `openrouter/*:free`) and what is paid (`google-ai-plan/*`, `anthropic/*`, `openai/*`, `opencode-go/*`, …). |

---

## ⚡ 60-Second Quick Start

> [!IMPORTANT]
> Requires **OpenCode `2.6.7+`**. First-time setup installs dependencies and downloads OpenCode/OmniRoute (10–30 min depending on connection). If interrupted, just re-run `./install.sh` — it resumes cleanly.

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
Or inside OpenCode chat: `/ralph-loop run --max-tasks 5 --sandbox` (and `/handoff` to resume a rolled-over interactive session cleanly). 👉 [Full `zenith-loop` Guide](docs/GUIDE.md#2-autonomous-building-with-zenith-loop-ralph-loop)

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
zenith-swarm research \
  --topic "Compare SQLite WAL vs rollback journal for local AI memory" \
  --out report.md \
  --save-to-vault
```
Or inside OpenCode chat: `/deep-research "Compare SQLite WAL vs rollback journal" --save-to-vault`. 👉 [Full `/deep-research` Guide](docs/GUIDE.md#6-parallel-deep-research-with-deep-research-and-obsidian-vault)

### 7. Customize Models & Routing Profiles
- **API Keys (Optional):** Add free or paid keys to `~/.config/opencode/free-models.env` (`OPENROUTER_API_KEY`, `NVIDIA_API_KEY`, `OMNIROUTE_API_KEY`) and run `opencode service restart`.
- **Provider auto-detection:** The installers enable every provider you have actually configured in `zenith-config.json` `providers`: `omniroute` (key set or `~/.omniroute` exists), `openrouter`, `nvidia`, `explabs`, plus custom/OAuth providers found in `opencode.json`, `auth.json` or `opencode.db` (e.g. `google-ai-plan`). A `zenith-config.json` you have customized is never rewritten; only providers whose keys you enter during that install run are appended.
- **Spend & Failover Policy:** Edit `routingProfile` in `~/.config/opencode/zenith-config.json` (template: [config/zenith-config.example.json](config/zenith-config.example.json)):

| `routingProfile` | Paid Automation Allowed | Best For |
| :--- | :--- | :--- |
| **`free-only`** | None | Strict zero-spend operation |
| **`subscription-saver`** *(default)* | None (manual picker only; free fallback & subagents) | Saving paid subscriptions for manual turns |
| **`balanced`** | `subagent` + OpenCode Go meter pacing | Pacing Go quotas with automatic free fallbacks |
| **`maximum-quality`** | `subagent` + `fallback` (with cross-provider failback) | Paid quality first, dropping to free only if exhausted |
| **`custom`** | Explicit `paidActions` (`background` stays free-only) | Granular per-action control |

---

## 📚 Reference Hub (Click to Expand)

<details>
<summary><b>🕹️ All 34 Slash Commands</b> — Build, review, explore, automate, and evolve</summary>

Full usage examples live in the [Complete Skills Catalog](docs/skills-catalog.md#1-slash-commands-command).

| Category | Commands |
| :--- | :--- |
| **Build, Debug & Test** | `/feature-dev` · `/plan` · `/debug` · `/build-fix` · `/tdd` · `/test-coverage` · `/refactor-clean` · `/verify` · `/eval` · `/scratch` |
| **Review & Security** | `/code-review` · `/review-pr` · `/security-scan` · `/grill-me` |
| **Exploration & Docs** | `/explore` · `/deep-research` · `/graphify` · `/update-docs` · `/aside` · `/checkpoint` · `/handoff` |
| **Media & Automation** | `/img` · `/video` · `/loop` · `/stop` · `/goal` · `/ralph-loop` · `/race` · `/swarm` |
| **Harness, Memory & Skills** | `/oc-status` · `/lab` · `/dream` · `/evolve` · `/skill-create` |

| Command | What it does | Example |
| :--- | :--- | :--- |
| `/aside` | Answer a quick side question without derailing the current task | `/aside difference between TCP and UDP?` |
| `/build-fix` | Fix build/compiler errors surgically one at a time | `/build-fix npm run build fails with TS2322` |
| `/checkpoint` | Save verification state and progress checkpoint | `/checkpoint save migration progress` |
| `/code-review` | Review code for quality, security, and maintainability | `/code-review check staged changes` |
| `/debug` | Systematic 4-phase root-cause debugging workflow | `/debug checkout button fails on Safari` |
| `/deep-research` | Parallel multi-angle read-only research & cited report (`zenith-swarm research`) | `/deep-research "SQLite WAL vs rollback" --save-to-vault` |
| `/dream` | Run sleep-time memory consolidation & Obsidian sync (`zenith-dream`) | `/dream --dry-run` |
| `/eval` | Evaluate changes against acceptance criteria | `/eval check this PR against the spec` |
| `/evolve` | Run offline GEPA self-evolution report (`zenith-evolve`) | `/evolve --dry-run` |
| `/explore` | Explore and explain codebase architecture via explorer subagent | `/explore how does auth reach the DB?` |
| `/feature-dev` | Guided feature development with architecture focus | `/feature-dev add CSV export to reports` |
| `/goal` | Autonomous deep-dive execution until objectively verified | `/goal migrate retries and prove tests pass` |
| `/graphify` | Query the project's Graphify knowledge graph | `/graphify query "what calls payments?"` |
| `/grill-me` | Interactive design alignment interview before major changes | `/grill-me stress-test my checkout redesign` |
| `/handoff` | Resume seamlessly from a saved Zenith v2 context handoff YAML snapshot | `/handoff` |
| `/img` | Create or edit an image with native `generate_image` | `/img minimal isometric workshop, square` |
| `/lab` | Run the live model capability lab and recalibrate ladders | `/lab compare free models on fix-bug` |
| `/loop` | Schedule a recurring task with native automations | `/loop 30m check system health` |
| `/oc-status` | Show live harness status (ladders, cooldowns, services, memory) | `/oc-status` |
| `/plan` | Create an implementation plan with blast-radius analysis | `/plan rollout for the auth rewrite` |
| `/race` | Best-of-N parallel git worktree tournament (`zenith-race`) | `/race --prompt "fix race" --verify "pytest"` |
| `/ralph-loop` | Fresh-context-per-task autonomous outer loop (`zenith-loop`) | `/ralph-loop run --max-tasks 5 --sandbox` |
| `/refactor-clean` | Remove dead code and consolidate duplicates | `/refactor-clean src/legacy` |
| `/review-pr` | Review correctness, tests, types, and security | `/review-pr 42 --focus=tests` |
| `/scratch` | Run an isolated scratch script to test an API or repro | `/scratch test date-parsing edge case` |
| `/security-scan` | Audit agents, hooks, MCPs, permissions, and secrets | `/security-scan audit MCP permissions` |
| `/skill-create` | Turn git history or workflows into reusable skills | `/skill-create make release checklist skill` |
| `/stop` | Pause or delete a recurring `/loop` automation | `/stop pause the health-scan loop` |
| `/swarm` | Parallel multi-worker swarm over a shared SQLite board (`zenith-swarm`) | `/swarm run --dir . --tasks tasks.json --worktrees` |
| `/tdd` | Enforce TDD workflow with 80%+ coverage | `/tdd write tests then implement discount` |
| `/test-coverage` | Analyze and improve test coverage | `/test-coverage raise coverage on billing` |
| `/update-docs` | Update documentation for recent changes | `/update-docs document the new CLI flags` |
| `/verify` | Run 6-phase mechanical verification with raw exit codes | `/verify` |
| `/video` | Create a video with native `generate_video` | `/video paper plane over desk, 5s, silent` |

</details>

<details>
<summary><b>🧩 All 12 Shipped Plugins (<code>config/plugins/</code>)</b></summary>

| Plugin | What It Does |
| :--- | :--- |
| **`context-engine`** | Core micro-harness: KV-cache prefix locking (`turnEnvelopes`), T0–T4 context lifecycle (`tool-output.mjs` `>32 KB` disk offloading, `context-budget.mjs` measured-token dual ceilings, `handoff.mjs` `zenith.handoff.v2` `≤3 KB` YAML rollover snapshots + live `git` compaction anchoring + same-provider `thoughtSignature` sanitization), 2-tier body-aware `SkillRouter`, procedural guardrails (`lessons.mjs`), tail-recitation progress (`progress.mjs`), cache-aligned observation masking (`prune.mjs`), `ThrashCircuitBreaker` (`guards.mjs`), adaptive `effort-router.mjs`, `post-edit-sensor.mjs`, `nudge-gate.mjs`, SWE-agent `read-viewport.mjs`, `gui-visual-verify` `[GUARDRAIL]` playbook, `toolhints.mjs`, secret redaction (`secrets.mjs`), and media caps. |
| **`hashline-edit`** | Registers `hashline_read`, `hashline_edit` (`LINE#HASH` zero-drift atomic edits; keeps CRLF, BOM, file mode and symlinks), and `rlm_analyze` (sandboxed read-only Python 3 REPL for oversized files). Relative paths resolve against the session's project directory (optional `workdir` argument). |
| **`auto-failover`** | Window-aware ladder selection (`contextWindow × 0.70 >= activeTokens`), 3-stage zero-LLM 1M→128k cliff waterfall (Stage 0 dispatch, Stage 1 `<5 ms` reasoning/tool masking, Stage 2 `<6k`-token `zenith.handoff.v2` clean-room reset), anti-loop compaction circuit breaker, protocol-agnostic SSE progress watchdog (`120 s` / `240 s` / `360 s` + 1 same-model retry on strong/paid blips), automatic `Unknown parameter` learning & stripping (`state/unsupported-params.json`), post-compaction `sessionTokens` measurement, OpenCode Go free-cap skipping, scoped OmniRoute `401` cooldowns, auto-restarting `omniroute.service` on `ECONNREFUSED`, and safe cross-provider paid failback. |
| **`verify-claims`** | Checks edited file mtimes, zero-cost deterministic stub detection (`todo!()`, `unimplemented!()`, `not yet implemented`, `placeholder`, `NotImplementedError`, `// TODO: implement`), document figures (`doc-audit`), media outputs, and mutation-testing signals (including `hashline_edit` and other `tools[...]` edits inside Code Mode `execute`; aborted edits never count); always verifies `omniroute/*` combo routes and mid-session downgraded sessions, and skips LLM review only on non-downgraded frontier strong/paid models. |
| **`readonly-guard`** | Programmatically blocks file writes, `hashline_edit` (direct or via Code Mode `execute`), and mutating shell commands/redirections for read-only agents (`explorer`, `quick`, `reviewer`, `plan`, or any agent with `edit: deny`). |
| **`approval-gate`** | Holds risky browser publishing, posting, or form-sending actions until you approve in chat (or via `oc-approve`), refunding single-use approvals if blocked downstream. |
| **`undo-guard`** | Snapshots targeted files (≤ 25 MB, skipping `.git`/`node_modules`, unwrapping `rtk`) to `~/.local/share/opencode/undo/` before destructive edits/deletes (direct tools, `apply_patch`/`multiedit`, and edits inside Code Mode `execute`), coupled with `/rewind` (`undo-list` to inspect). |
| **`tab-guard`** | Prevents agents from navigating or closing browser tabs they didn't open themselves. |
| **`subagent-dedupe`** | Stops duplicate identical subagent calls when nothing changed in between (edits inside Code Mode `execute` count as changes). |
| **`godot-headless.js`** | Adds `--headless` to agent Godot commands (except `-e`/`--editor`) so desktop windows never steal focus. |
| **`graphify.js`** | Post-execution knowledge-graph hints without bypassing shell permission rules. |
| **`rtk.ts`** | Compresses noisy shell outputs via `rtk` while preserving permission prompts. |

</details>

<details>
<summary><b>📚 290+ Skills Across 24 Domains</b> — 8 Core + 282 On-Demand Vault</summary>

Browse the full per-skill reference in the **[Complete Skills Catalog](docs/skills-catalog.md)** (including the [23 active agent definitions](docs/skills-catalog.md#agent-inventory)).

- **8 Core Skills (Auto-loaded):** `brainstorming`, `code-review`, `find-skills`, `git-workflow`, `plans`, `skill-creator`, `systematic-debugging`, `verification-before-completion`.
- **282 On-Demand Vault Skills (`~/.agent-vault/INDEX.md`):**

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
| `verification-debugging` | 7 | `debugging-strategies`, `parallel-debugging`, `playwright-best-practices`, `test-driven-development` |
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
| **`opencode-stack-watch.service`** | Always watching | Runs `omniroute.service` & `opencode-sentinel.service` only while OpenCode (or a scheduled timer job) is active; stops them, unloads the active Ollama embed model, and stops `ollama.service` if `opencode-stack` started it (or `OPENCODE_STOP_OLLAMA_ON_IDLE=1`) **45 seconds** after the last window closes. |
| **`opencode-benchmark.timer`** | Daily at `04:00` | Runs `model_lab.py` to grade free/gateway models on real tasks and update `ladders.json`. |
| **`opencode-dream.timer`** | Every `6h` (+10m boot) | Runs `zenith-dream --consolidate` to deduplicate memories, sync `[[wikilinks]]`, and refresh your Obsidian vault. |
| **`opencode-evolve.timer`** | Sundays at `05:00` | Runs report-only `zenith-evolve` to mine failure patterns and write `evolution-report.md`. |

</details>

<details>
<summary><b>🌐 Browser Remote Control & Extension Setup</b></summary>

Zenith routes web tasks cleanly (see [config/CONNECTORS.md](config/CONNECTORS.md)):
- **Discovery / Reading:** Native `websearch` & `webfetch`, plus Exa MCP for batch reads and Context7 (`@docs-lookup`) for library docs.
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
- **Per-prompt tags:** `#noskills`, `#nomem`, `#noimgread`, `#noinstall`
- **Common toggles:** `OPENCODE_NO_FAILOVER=1`, `OPENCODE_NO_HASHLINE_EDIT=1`, `OPENCODE_NO_READONLY_GUARD=1`, `OPENCODE_NO_SKILL_ROUTER=1`, `OPENCODE_NO_RECALL=1`, `OPENCODE_NO_LESSONS=1`, `OPENCODE_NO_PRUNE=1`, `OPENCODE_NO_EFFORT_ROUTER=1`, `OPENCODE_NO_POST_EDIT_SENSOR=1`, `OPENCODE_NO_CIRCUIT_BREAKER=1`, `OPENCODE_NO_VERIFY_CLAIMS=1`, `OPENCODE_NO_UNDO_GUARD=1`, `OPENCODE_NO_APPROVAL_GATE=1`, `OPENCODE_NO_TAB_GUARD=1`, `OPENCODE_STOP_OLLAMA_ON_IDLE=1`, `RTK_DISABLED=1`.

</details>

<details>
<summary><b>🧪 Diagnostics, Tests & Release Checks</b></summary>

**Read-Only Diagnostic CLIs (Zero Model Calls):**
```bash
zenith-doctor                   # Policy, config, plugins, MCP, and env health check
~/.config/opencode/oc-status.py # Live ladders, cooldowns, services, memory & Ollama
zenith-cache --days 7           # Prompt-cache hit rates by model
zenith-usage --days 7           # Rolling token & step totals
```

**Repository Test Suite (Python + Bun + Node)** — `audit.py` **0 errors** (290 skills, 34 commands, 23 agents, 12 plugins):
```bash
python3 scripts/audit.py --installed
pyright
ruff check --select=F,B,PLE,E7,E9 config/*.py config/lib/*.py config/scripts/*.py config/tools/*.py config/tests/*.py scripts/*.py
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s config/tests
node --test config/tests/test_skill_router.mjs
bun test config/tests/*.test.mjs
scripts/smoke-linux.sh
```

</details>

<details>
<summary><b>❓ Quick Troubleshooting & FAQ</b></summary>

- **`401: No cookie auth credentials found` from OpenRouter:** Open a **new** terminal so `free-models.env` is sourced, run `opencode service restart`, and verify `echo "${#OPENROUTER_API_KEY}"` is non-zero.
- **Do services stay running after I close OpenCode?** No — `opencode-stack-watch.service` stops `omniroute`, `sentinel`, and unloads the active Ollama embedding model (`keep_alive: 0`) **45 seconds** after your last OpenCode window closes. It also stops `ollama.service` when `opencode-stack` started it (or when `OPENCODE_STOP_OLLAMA_ON_IDLE=1`); an Ollama you started yourself keeps running. Scheduled benchmark/dream/evolve runs keep the stack up until they finish.
- **How do I invoke a vault skill?** Just describe your task (the 2-tier router injects matching skills automatically) or mention `@skill-name` directly.
- **Want optional semantic memory search?** BM25 keyword search works out of the box with zero setup. For local vector search, install [Ollama](https://ollama.com) and run `ollama pull embeddinggemma` (~620 MB).

👉 See [docs/GUIDE.md](docs/GUIDE.md#8-troubleshooting--kill-switches) for more troubleshooting steps.

</details>

---

## 🔄 Updating & Uninstalling

- **Update:** Re-run `./install.sh` (or `git pull && ./install.sh` on Linux; `windows\install.bat` on Windows). Your API keys (`free-models.env`), `zenith-config.json`, `memory-vault/`, memory database (`l2_memory.db`), custom skills, and your own `opencode.json` providers, models, MCP servers and default model (e.g. `google-ai-plan/gemini-4-neon`) are **never overwritten**; retired models are dropped and your previous config is backed up automatically.
- **Uninstall:** Run `./uninstall.sh` (Linux) or `windows\uninstall.bat` (Windows); add `-y` (or `ZENITH_YES=1`) to answer yes to every prompt. Stops timers/services and the on-demand stack, removes `~/.local/bin` symlinks, preserves `~/.agent-vault`, and prompts before removing `~/.config/opencode`. Base runtimes (Git, Python, Node, Bun, OpenCode CLI) stay installed.
- **Windows commands:** The Windows installer creates `.cmd` shims in `%USERPROFILE%\.config\opencode\bin` (on your PATH) for `opencode`, every `zenith-*` CLI, and every `config/bin/*` tool (`see`, `zenith-doctor`, `oc-skills`, …; bash tools run through Git Bash).

---

## 📄 License

Distributed under the **MIT License**. See [LICENSE](LICENSE) for details.
