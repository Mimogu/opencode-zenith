# 📖 OpenCode Zenith — User Guide

Welcome to the plain-English walkthrough for OpenCode Zenith's most powerful workflows. If you haven't installed Zenith yet, start with the [60-Second Quick Start](../README.md#-60-second-quick-start). For low-level engineering internals, see [config/HARNESS.md](../config/HARNESS.md).

## Contents
1. [Obsidian Brain-Graph Memory Guide](#1-obsidian-brain-graph-memory-guide)
2. [Autonomous Building with `zenith-loop` (`/ralph-loop`)](#2-autonomous-building-with-zenith-loop-ralph-loop)
3. [Racing Models on Tough Bugs with `zenith-race` (`/race`)](#3-racing-models-on-tough-bugs-with-zenith-race-race)
4. [Making OpenCode Learn From Itself with `zenith-evolve` (`/evolve`)](#4-making-opencode-learn-from-itself-with-zenith-evolve-evolve)
5. [Interactive Swarms with `zenith-swarm` (`/swarm`)](#5-interactive-swarms-with-zenith-swarm-swarm)
6. [Parallel Deep Research with `/deep-research` and Obsidian Vault](#6-parallel-deep-research-with-deep-research-and-obsidian-vault)
7. [Dynamic Self-Healing Engine](#7-dynamic-self-healing-engine)
8. [Troubleshooting & Kill-Switches](#8-troubleshooting--kill-switches)
9. [Installing, Updating & Provider Auto-Detection](#9-installing-updating--provider-auto-detection)

---

## 1. Obsidian Brain-Graph Memory Guide

Zenith stores durable memories in SQLite (`~/.local/share/opencode/upgraded_memory/l2_memory.db`) **and** mirrors them into a human-readable Obsidian Markdown vault at `~/.config/opencode/memory-vault/`. Every 6 hours, `opencode-dream.timer` runs `zenith-dream --consolidate` to clean duplicates, connect `[[wikilinks]]`, retire outdated facts, and refresh your vault.

### Step 1: Export & Open Your Brain Graph in Obsidian
First, make sure the vault is freshly exported:
```bash
zenith-dream --export
```

Now open it in Obsidian:
1. Launch **Obsidian** and click **Open folder as vault**.
2. Navigate to **`~/.config/opencode/memory-vault/`**.
   > [!TIP]
   > **Linux users:** Folders starting with a dot (like `.config`) are hidden by default in the file picker. Press **`Ctrl+H`** inside the file chooser to reveal hidden folders!
3. Once open, press **`Ctrl+G`** to open **Graph View**.
4. In the Graph View **Filters** box, enter:
   ```text
   -file:00-index
   ```
   `00-index.md` links to every note, so hiding it in Graph View turns the graph from a single giant star into a clean, clustered brain map of your projects, architecture, and lessons!

### What's Inside the Vault?
| Folder / File | What Lives Here |
| :--- | :--- |
| `00-index.md` | Auto-generated table of contents for all active memories |
| `procedural/` | Distilled "how to avoid this mistake" guardrails and workflows |
| `architecture/` | System design, ports, services, and repo structure notes |
| `decisions/` | Architectural choices and why you made them |
| `observations/` | General durable facts about your preferences and environment |
| `episodes/` | Summaries of past OpenCode sessions |

### Step 2: Import Your Existing Obsidian Vault (Safely!)
Want Zenith to recall facts and `[[wikilinks]]` from notes you already wrote in another Obsidian vault? Always preview with `--dry-run` first:

```bash
# 1. Preview what will be imported (makes ZERO changes)
zenith-dream --vault ~/Documents/MyObsidianVault --import --dry-run

# 2. Import for real once the preview looks good
zenith-dream --vault ~/Documents/MyObsidianVault --import

# 3. Optional: run sleep-time consolidation right away
zenith-dream --consolidate
```

You can also run `/dream --dry-run` or `/dream` directly inside OpenCode chat.

### Skills vs. Memory: Where Should Giant Guides Go?
> [!IMPORTANT]
> **Keep Memory atomic; put giant guides in Skills.**
> - **Use Memory (`memory-vault/`)** for **short, durable facts, decisions, gotchas, and preferences** (1–5 sentences each). Memory is searched and injected automatically on every matching prompt, so giant 500-line manuals inside Memory waste context tokens.
> - **Use Skills (`~/.agent-vault/skills/<domain>/<skill-name>/SKILL.md`)** for **long step-by-step guides, checklists, API references, and multi-page playbooks**. Zenith's 2-tier Skill Router keeps them at **0 tokens** until you actually need them, then loads the full guide on demand (or when you type `@skill-name`).

---

## 2. Autonomous Building with `zenith-loop` (`/ralph-loop`)

Long AI coding sessions suffer from **context rot**: as the chat grows, models forget earlier constraints and repeat mistakes. `zenith-loop` fixes this by running **one fresh OpenCode process per feature** and only marking a feature complete when your real test command passes.

### Step 1: Initialize `.zenith-loop/feature_list.json`
In your project directory, scaffold the loop workspace:
```bash
zenith-loop init \
  --dir /path/to/your-repo \
  --goal "Build the billing export module" \
  --verify-cmd "pytest"
```

This creates `.zenith-loop/feature_list.json`, `.zenith-loop/init.sh`, and `.zenith-loop/progress.md`. You can edit `.zenith-loop/feature_list.json` (or pass `--tasks my_tasks.json`) with your own checklist:

```json
{
  "features": [
    {
      "id": "F001",
      "title": "Add CSV invoice serializer",
      "description": "Export invoices with UTF-8 BOM and ISO-8601 dates.",
      "verify_cmd": "pytest tests/test_csv_export.py"
    },
    {
      "id": "F002",
      "title": "Add /api/invoices/export endpoint",
      "description": "Stream CSV response and require authenticated user.",
      "verify_cmd": "pytest tests/test_export_api.py"
    }
  ]
}
```

### Step 2: Run the Loop (With Optional `bwrap` Sandbox)
Preview what will execute first:
```bash
zenith-loop run --dir /path/to/your-repo --max-tasks 5 --sandbox --dry-run
```

Run it for real (from your terminal or via `/ralph-loop run --max-tasks 5 --sandbox` in chat):
```bash
zenith-loop run \
  --dir /path/to/your-repo \
  --max-tasks 5 \
  --max-retries 3 \
  --sandbox
```

### How Deterministic Test Gating Works
1. `zenith-loop` picks the first feature where `"passes": false`.
2. It launches a **brand-new `opencode run --archived --format json` session** (wrapped in Bubblewrap `bwrap` when `--sandbox` is set, isolating the worker to your repo and masking `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.kube`, `~/.netrc` and `~/.git-credentials`; if `bwrap` is missing or user namespaces are blocked, as on Windows, it runs unsandboxed and says so).
3. After the worker finishes, `zenith-loop` runs your exact `verify_cmd` itself — it **never trusts the AI's claim that tests passed**.
4. **Exit code `0`:** Marks `"passes": true`, records the commit, logs to `.zenith-loop/progress.md`, and moves to the next feature in a fresh session.
5. **Non-zero exit:** Captures `last_error` and retries up to `--max-retries` (default `3`), feeding the exact failure output into the next fresh session.

---

## 3. Racing Models on Tough Bugs with `zenith-race` (`/race`)

When a tricky bug stumps a single model, `zenith-race` lets multiple models compete in parallel — without touching your current working tree.

### How It Works
1. Creates isolated temporary **`git worktree`** sandboxes (one per candidate model). Each worker runs with `PWD` pinned to its own worktree and stdin closed, so it can never edit your main checkout.
2. Runs all candidate models in parallel against your `--prompt`.
3. Runs your deterministic `--verify` test command in every worktree — any candidate that fails verification is disqualified immediately.
4. Sends the surviving diffs to an independent **cross-model adversarial critic** (`--critic`) to judge cleanliness, edge cases, and regressions.
5. Cleans up temporary worktrees automatically (unless `--keep-worktrees` is set), also after `Ctrl+C`; timed-out candidates are killed with their whole process tree.

### Which Models Race by Default?
Without `--models`, `zenith-race` picks distinct model **families** (e.g. `nemotron`, `gemini`, `qwen`, `deepseek`; gateway prefixes like `omniroute/openrouter/google/…` are stripped) from your `ladders.json` and `opencode.json`, plus an independent critic from a different family, ranked by the `review` ladder. It follows `zenith-config.json`: `excludedModels`, `weakModels` and disabled `providers` are skipped; on `free-only` / `subscription-saver` (or when `paidActions` does not include `subagent`) only free models race; strong paid/Go models are preferred only when your `routingProfile` and `paidActions` allow them (Go also needs `goBalanceOff: true`).

### Example Usage
```bash
# 1. Dry-run to inspect the candidate models and critic
zenith-race \
  --dir /path/to/your-repo \
  --prompt "Fix the deadlock when two workers flush the cache simultaneously" \
  --verify "pytest tests/test_cache.py" \
  --dry-run

# 2. Run the race and rebase the winning branch cleanly onto HEAD
zenith-race \
  --dir /path/to/your-repo \
  --prompt "Fix the deadlock when two workers flush the cache simultaneously" \
  --verify "pytest tests/test_cache.py" \
  --apply
```

Want to specify exact models or a critic?
```bash
zenith-race \
  --dir . \
  --prompt "Optimize SQL query in reports.py" \
  --verify "pytest tests/test_reports.py" \
  --models "omniroute/omni-code,openrouter/qwen/qwen3-coder:free" \
  --critic "omniroute/omni-review" \
  --apply
```

You can also invoke it from OpenCode chat using `/race`.

---

## 4. Making OpenCode Learn From Itself with `zenith-evolve` (`/evolve`)

`zenith-evolve` is Zenith's offline self-improvement engine. By default, `opencode-evolve.timer` runs every **Sunday at 05:00** in **report-only mode** so your config never mutates behind your back.

### Step 1: Mine Recurring Failures
Scan your past OpenCode sessions, `lessons.json`, and logs to find failure patterns that keep repeating:
```bash
zenith-evolve mine
```

### Step 2: Initialize Your Personal Benchmark
Seed the 20-task immutable benchmark at `~/.config/opencode/state/personal-bench.json`:
```bash
zenith-evolve init-bench
```
You can append your own real-world tasks anytime with `zenith-evolve add-task`.

### Step 3: Run Evolution & Read `evolution-report.md`
```bash
# Safe report-only run (writes ~/.config/opencode/state/evolution-report.md)
zenith-evolve run --dry-run

# Optional: promote ONLY eval-gated safe guardrails/routes that improve score
zenith-evolve run --apply-safe
```
Open **`~/.config/opencode/state/evolution-report.md`** to review:
- Top mined failure archetypes from your recent sessions
- Proposed guardrail / skill-route improvements and their benchmark deltas
- Which changes passed Pareto evaluation vs. which were rejected

### Step 4: Catch Weak Tests with Mutation Testing (`mutate`)
Passing tests don't prove your tests actually check anything. `zenith-evolve mutate` introduces small, targeted code mutations (inspired by Meta's ACH) into a Python or JS/TS file and re-runs your test suite to see if your tests **kill** each mutant. Mutants are written only into an **isolated temporary copy** of your workspace, so your real source files are never touched, even if the run crashes or you press `Ctrl+C`:

```bash
zenith-evolve mutate \
  --file src/billing/discounts.py \
  --test-cmd "pytest tests/test_discounts.py" \
  --max-mutants 10
```
- **Killed mutant:** Your test failed when the code was broken — good test!
- **Survived mutant:** Your test still passed even after breaking the code — a real gap in your test coverage.

---

## 5. Interactive Swarms with `zenith-swarm` (`/swarm`)

When a feature or refactor splits cleanly into independent pieces, `zenith-swarm` fans the work out across **parallel headless OpenCode workers** that coordinate over a shared **SQLite WAL message board** — without ever colliding on the same files.

### Why It Stays Fast & Token-Safe (Progressive Disclosure)
- **Scoped worker briefs:** Each worker receives **only** its own task slice and a `#seq` board reference — never full repository trees or giant chat transcripts.
- **2-Tier SkillRouter inherited:** Every spawned worker automatically uses Zenith's progressive-disclosure vault (only **8 core skills** auto-loaded; **282 specialist vault skills** loaded on demand).
- **Safe `git worktree` isolation:** With `--worktrees`, each worker gets its own temporary worktree (with `PWD` pinned to it and stdin closed). Local `.env` / `.worktreeinclude` files are copied safely for tests, while `.env` is explicitly excluded from `git add` so secrets can never leak into a diff or commit. Temporary worktrees are cleaned up automatically when the swarm finishes.

### Step 1: Create a `tasks.json` Slice Plan
Give each worker a distinct name and disjoint files so parallel edits never conflict:
```json
{
  "goal": "Add CSV export and unit tests for billing reports",
  "tasks": [
    {
      "name": "serializer",
      "prompt": "Implement CSV invoice serialization in src/billing/csv_export.py with UTF-8 BOM and ISO-8601 dates."
    },
    {
      "name": "tests",
      "prompt": "Add unit tests for CSV export edge cases in tests/test_csv_export.py."
    }
  ]
}
```

### Step 2: Preview, Then Launch the Swarm
Always preview the plan with `--dry-run` first:
```bash
# 1. Preview worker slices, models, and worktree layout (zero model calls)
zenith-swarm run --dir /path/to/your-repo --tasks tasks.json --mode code --worktrees --dry-run

# 2. Launch parallel workers in isolated git worktrees (optional --sandbox for Bubblewrap)
zenith-swarm run \
  --dir /path/to/your-repo \
  --tasks tasks.json \
  --mode code \
  --worktrees \
  --max-workers 4 \
  --sandbox
```
You can also invoke it from OpenCode chat using `/swarm`.

### Step 3: Inspect the Shared Message Board Progressively
Instead of dumping an entire transcript, pull only the board messages you need:
```bash
# Check swarm & worker states
zenith-swarm status --db /path/to/board.db

# Compact summary of all posts since message #0
zenith-swarm board --db /path/to/board.db --since 0 --summary

# Pull exact messages by sequence number or cap the result count
zenith-swarm board --db /path/to/board.db --seqs 1,4 --limit 10
```

---

## 6. Parallel Deep Research with `/deep-research` and Obsidian Vault

Need a thorough, cited technical report on an architecture decision, library comparison, or unfamiliar topic? `/deep-research` (`zenith-swarm research`) fans out **parallel read-only research workers** across orthogonal angles and synthesizes their findings into one clean Markdown report.

### How It Works
1. **Splits your topic into angles:** Generates **4 orthogonal angles** automatically (or uses your custom `--angles "a1,a2,a3,a4"`).
2. **Parallel read-only research:** Spawns headless workers that post cited findings to the shared SQLite WAL board — strictly read-only, never touching your repository files.
3. **Read-only synthesis:** A dedicated synthesizer combines all worker posts into a single cited Markdown report without creating stray files in your working directory.
4. **Direct Obsidian vault save (`--save-to-vault`):** Optionally writes the synthesized report with clean YAML frontmatter straight into `~/.config/opencode/memory-vault/observations/`, ready for Graph View and `zenith-dream` consolidation.

### Step 1: Preview Your Research Angles
```bash
zenith-swarm research \
  --topic "Compare SQLite WAL vs rollback journal for local AI memory" \
  --dry-run
```

### Step 2: Run Research & Save Directly to Your Obsidian Vault
```bash
# Run 4 parallel researchers, write report.md, and save to ~/.config/opencode/memory-vault/observations/
zenith-swarm research \
  --topic "Compare SQLite WAL vs rollback journal for local AI memory" \
  --angles "concurrency,crash-recovery,disk-overhead,backup-safety" \
  --max-workers 4 \
  --out ./sqlite-wal-report.md \
  --save-to-vault
```
Or run it directly inside OpenCode chat:
```text
/deep-research "Compare SQLite WAL vs rollback journal for local AI memory" --save-to-vault
```

### Step 3: View It in Your Obsidian Brain Graph
After `--save-to-vault`, your report appears immediately in **`~/.config/opencode/memory-vault/observations/`**. To index it into SQLite L2 memory right away (instead of waiting for the 6-hour `zenith-dream` timer):
```bash
zenith-dream --import --dry-run   # Preview the new observation
zenith-dream --import             # Import into l2_memory.db
```

---

## 7. Dynamic Self-Healing Engine

Different AI providers speak slightly different streaming protocols, accept different optional tuning parameters, and think at very different speeds. Zenith adapts to every model and future provider **dynamically at runtime** — without brittle hardcoded model lists or unnecessary downgrades:

### 1. Protocol-Agnostic SSE Progress & Adaptive Reasoning Stall Budgets
- **Universal stream progress detection (`isStreamProgress` + `watchStream`):** Recognizes live token/thought/tool chunks across **OpenAI Chat**, **OpenAI Responses API** (`response.*`, `output_text`), **Anthropic** (`content_block_*`, `thinking_delta`, `input_json_delta`), **Google Gemini / Google AI Plan** (`candidates`, `parts`, `thought`, `functionCall`, `finishReason`, `usageMetadata`), **Ollama NDJSON**, and **unknown future JSON SSE payloads** (handling split multi-chunk UTF-8 boundaries cleanly) while rejecting dead `: keepalive` comments, empty delta frames, and `event: ping` / `keepalive` / `heartbeat` heartbeats.
- **Adaptive stall budgets (`stallMsForModel`):** Paid, OAuth-plan, and frontier reasoning models (`google-ai-plan/*`, `anthropic/*`, `openai/*`, `opencode-go/*`) receive **`360s`**, free/gateway reasoning models receive **`240s`**, and fast non-reasoning models receive **`120s`** (overridable via `OPENCODE_STALL_MS`).
- **Same-model blip retry & capped-free protection:** Transient stalls or network blips on strong/paid models retry the **same model once** before failing over, and capped `opencode/*-free` models are automatically skipped across all failover paths whenever OpenCode Go or the free-tier cap is active.

### 2. Automatic `Unknown parameter` Learning & Stripping
- Whenever a provider rejects an optional request parameter (`Unknown parameter 'reasoningEffort'`, `Unrecognized request argument`, `Extra inputs are not permitted`, `Unsupported/Invalid parameter`), Zenith atomically records that parameter under both the provider and `provider/model` in **`~/.config/opencode/state/unsupported-params.json`**.
- `auto-failover` immediately retries the **same model** (`0 ms` delay, zero cooldown, zero downgrade to a weaker model), strips the learned parameter (and camelCase/snake_case wire aliases) in flight, and `effort-router` omits it automatically on all future turns.
- Core wire-envelope keys (`model`, `messages`, `contents`, `system`, `instructions`, `prompt`, `input`, `tools`, `stream`) are protected and can never be blacklisted by transient schema errors.

### 3. Post-Compaction Active-Context `sessionTokens` Measurement
- Long sessions can accumulate millions of historical tokens across multiple compactions while keeping only ~80k tokens in the active window.
- `sessionTokens()` measures strictly the **post-compaction active context window** (the latest completed assistant step's `input + cache.read + cache.write + output` after the latest completed compaction boundary, or the compaction summary + trailing estimate) — preventing false pre-switch compaction cascades.

### 4. Dynamic Capability-Aware Sentinel Latency Thresholds
- Every 60 seconds, `sentinel.py` evaluates model latency with `slow_threshold_s()` instead of a flat cutoff:
  - **Paid / OAuth-plan / Subscription primary models:** **Exempt from latency benching (`None`)** — deep thinking (`21s`, `47s`, `120s+` per step) never benches your chosen frontier model; failover triggers only on real errors or quota exhaustion, and passive ledger recovery clears expired cooldowns as soon as a real turn succeeds.
  - **Free / Gateway reasoning models:** `max(90s, 2.5 × historical_baseline)`.
  - **Fast non-reasoning free models:** `max(25s, 2.5 × historical_baseline)`.

---

## 8. Troubleshooting & Kill-Switches

### Quick Health Checks
Before changing settings, run Zenith's read-only diagnostics (zero model calls):
```bash
zenith-doctor                    # Checks config, policy, plugins, MCPs, and env
~/.config/opencode/oc-status.py  # Shows live ladders, cooldowns, services, and memory
undo-list                        # Lists undo-guard snapshots available for /rewind
```

### Per-Prompt Opt-Outs
Add any of these tags anywhere in your chat message for a single turn:
- `#noskills` — Skip automatic skill injection for this turn
- `#nomem` — Skip memory recall for this turn
- `#noimgread` — Skip automatic `<image_transcript>` vision lookup
- `#noinstall` — Skip automatic `skills.sh` discovery

### Environment Kill-Switches (`OPENCODE_NO_*`)
Prefix any `opencode` command with one of these flags (or export it in your shell) to disable a specific subsystem:

| Environment Variable | What It Disables |
| :--- | :--- |
| `OPENCODE_CONTEXT_ENGINE=0` | Master switch — disables the entire `context-engine` plugin |
| `OPENCODE_NO_FAILOVER=1` | Automatic model failover & retry switching |
| `OPENCODE_NO_HASHLINE_EDIT=1` | `hashline_read`, `hashline_edit`, and `rlm_analyze` tools |
| `OPENCODE_NO_READONLY_GUARD=1` | Programmatic read-only agent write/shell mutation blocking |
| `OPENCODE_NO_SKILL_ROUTER=1` | Automatic 2-tier skill routing |
| `OPENCODE_NO_SKILL_INSTALL=1` | Background `skills.sh` auto-discovery |
| `OPENCODE_NO_RECALL=1` | Memory recall injection (`l2_memory.db`) |
| `OPENCODE_NO_LESSONS=1` | Procedural guardrails (`lessons.mjs`) |
| `OPENCODE_NO_PRUNE=1` | Cache-aligned observation masking & stale-read tombstoning |
| `OPENCODE_NO_EFFORT_ROUTER=1` | Per-step adaptive reasoning effort (`low`/`medium`/`high`) |
| `OPENCODE_NO_POST_EDIT_SENSOR=1` | `<2 ms` post-edit syntax/symbol checks |
| `OPENCODE_NO_READ_VIEWPORT=1` | Giant-file viewport outlining (`> 28 KB`) |
| `OPENCODE_NO_CIRCUIT_BREAKER=1` | Mechanical thrash circuit breaker |
| `OPENCODE_NO_GUARDS=1` | Loop guard & untrusted-content injection warnings |
| `OPENCODE_NO_PROGRESS=1` | Mid-turn progress notes & tail-recitation |
| `OPENCODE_NO_TAIL_RECITE=1` | `todo.md`-style tail-recitation reminders |
| `OPENCODE_NO_HANDOFF=1` | Model-switch handoff briefs & compaction ledger |
| `OPENCODE_NO_PLAYBOOKS=1` | Task-specific micro-checklists |
| `OPENCODE_NO_VERIFY_CLAIMS=1` | Post-reply claim & outcome verification |
| `OPENCODE_NO_OUTCOME_REVIEW=1` | LLM outcome reviewer (keeps deterministic file checks on) |
| `OPENCODE_NO_ANSWER_CHECK=1` | Post-idle dead-link & unrun-test checker |
| `OPENCODE_NO_LINKCHECK=1` | Automatic URL liveness checks on tool outputs |
| `OPENCODE_NO_UNDO_GUARD=1` | Pre-edit/delete file snapshotting |
| `OPENCODE_NO_APPROVAL_GATE=1` | Browser publish/post/send confirmation prompts |
| `OPENCODE_NO_TAB_GUARD=1` | Protection against navigating/closing your personal tabs |
| `OPENCODE_NO_SUBAGENT_DEDUPE=1` | Deduplicating identical subagent calls |
| `OPENCODE_NO_SECRET_GUARD=1` | Redacting `free-models.env` secrets from model requests |
| `OPENCODE_NO_MEDIA_CAP=1` | Base64 image budget pruning |
| `OPENCODE_NO_VISION=1` | Automatic `<image_transcript>` for attached images |
| `OPENCODE_NO_OLLAMA_START=1` | Auto-starting Ollama for local vector embeddings |
| `OPENCODE_STOP_OLLAMA_ON_IDLE=1` | Also stop an independently started `ollama.service` when OpenCode goes idle |
| `OPENCODE_NO_GODOT_HEADLESS=1` | Auto-injecting `--headless` on agent Godot runs |
| `RTK_DISABLED=1` | `rtk` shell output compression |

### Common Fixes
- **OpenRouter `401: No cookie auth credentials found`:** Open a **new** terminal so `~/.config/opencode/free-models.env` is loaded, restart the daemon with `opencode service restart`, and check `echo "${#OPENROUTER_API_KEY}"`.
- **Services show "inactive" in `oc-status.py`:** Totally normal when no OpenCode window is open! `opencode-stack-watch.service` stops `omniroute` and `sentinel` 45 seconds after you close OpenCode. Run `opencode-stack up` if you want them running manually.
- **Want to reset a bad edit?** Use `/rewind` inside OpenCode, or run `undo-list` in your terminal to inspect snapshots saved in `~/.local/share/opencode/undo/`.
- **Windows: `zenith-doctor` or `see` not found?** Open a new terminal: the installer adds `%USERPROFILE%\.config\opencode\bin` (with `.cmd` shims for every tool) to your user PATH.
- **Isolated or second config folder?** Every plugin, `oclib.py`, `config/bin/*` tool and `zenith-*` CLI honors `OPENCODE_CONFIG_DIR` (the older `OPENCODE_CFG_DIR` still works for the `zenith-*` CLIs).
- **Ollama using VRAM after closing OpenCode?** `opencode-stack-watch.service` automatically sends `keep_alive: 0` for the active embedding model after 45 seconds and stops `ollama.service` when `opencode-stack` started it (set `OPENCODE_STOP_OLLAMA_ON_IDLE=1` if you also want it to stop an externally started `ollama.service`). You can also stop it immediately with `opencode-stack down`.

---

## 9. Installing, Updating & Provider Auto-Detection

### What the Installer Keeps (and What It Updates)
Re-running `./install.sh` (Linux) or `windows\install.bat` (Windows) is the supported way to update. It first backs up `~/.config/opencode` to `~/.config/opencode.bak.<timestamp>` (Windows: `.backup-<timestamp>`), then copies the bundle with `config/deploy_bundle.py`, which **never copies or overwrites**:
- `free-models.env` and any `*.env*`, `*.key`, `*.pem`, `*.token` file
- `zenith-config.json`, `opencode.json`, `paths.json`
- `memory-vault/`, `l2_memory.db` and any `*.db*` / `*.sqlite*`, `state/`, logs, caches (`__pycache__`, `node_modules`)

`ladders.json` (your live model rankings, including paid / `google-ai-plan` routes) and `memory-calibration.json` (your calibrated embedding model) are runtime state: an existing copy is kept, the bundle only adds keys it is missing, and retired models are removed from the ladders.

`opencode.json` is re-rendered from `opencode.json.template` and then merged with your previous file: your default `model` / `small_model` (for example `google-ai-plan/gemini-4-neon`), theme, keybinds, `plugins`, MCP servers, title/compaction agents and your own providers and models are kept. Retired models (`nemotron-3-ultra-550b-a55b`, `ddgw/*`) are dropped from the merge. Scripts in `bin/` and `scripts/` are made executable.

### Provider Auto-Detection in `zenith-config.json`
`providers` in `zenith-config.json` gates which providers automation may use (failover, background fact extraction, races). The installers fill it in for you, without touching a file you edited:

| Detected | Enabled provider |
| :--- | :--- |
| `OMNIROUTE_API_KEY` in the environment / `free-models.env`, or a local `~/.omniroute` folder | `omniroute` |
| `OPENROUTER_API_KEY`, `NVIDIA_API_KEY`, `EXPLABS_API_KEY` | `openrouter`, `nvidia`, `explabs` |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` / `GOOGLE_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY` | `openai`, `anthropic`, `google`, `groq`, `xai` |
| A custom provider block or default model in `opencode.json` (e.g. `google-ai-plan/…`), an entry in `auth.json`, or an active credential in `opencode.db` | that provider ID |

- **Fresh install or untouched file** (still equal to `zenith-config.example.json`): every detected provider is added.
- **Customized file** (you changed `routingProfile`, `providers`, models, or added `goModels`): nothing is rewritten; only a provider whose key you typed during that install run is appended.
- Placeholder keys such as `sk-your-…` are ignored.

### Ollama on Demand
`opencode-stack` (run by `opencode-stack-watch.service`) starts `ollama.service` when OpenCode opens and Ollama is down, and remembers that it did. When OpenCode has been closed for 45 seconds it unloads the active embedding model (`OPENCODE_EMBED_MODEL`, else `_active` in `memory-calibration.json`, else `embeddinggemma`; `OLLAMA_HOST` is honored) and stops only an `ollama.service` it started. Set `OPENCODE_STOP_OLLAMA_ON_IDLE=1` in `free-models.env` to also stop an Ollama you started yourself; `OPENCODE_NO_OLLAMA_START=1` stops it from starting Ollama at all. `opencode-stack status` shows `ollama active (managed:…)` or `(external:…)`.

### Windows Notes
- Shims live in `%USERPROFILE%\.config\opencode\bin` (added to your user PATH): `opencode.cmd`, `zenith-dream|loop|race|evolve|swarm.cmd`, and one `.cmd` per `config/bin` tool (Python tools run with your Python; bash tools through Git Bash).
- Scheduled tasks replace the Linux timers: **OpenCode Model Lab** (daily 04:00), **OpenCode Dream** (every 6 h), **OpenCode Evolve** (Sunday 05:00).
- `uninstall.bat -y` (or `ZENITH_YES=1`) answers yes to every prompt and also removes the `bin` folder from your PATH.
