# 📖 OpenCode Zenith — User Guide

> [!NOTE]
> **Plain-English Walkthrough:** Start with the [60-Second Quick Start](../README.md#-60-second-quick-start) to install Zenith (`OpenCode ≥ 2.7.0`), browse all **48 commands & 291 skills** in the [Skills Catalog](skills-catalog.md), or dive into engineering internals in [config/HARNESS.md](../config/HARNESS.md).

## Contents
1. [Obsidian Brain-Graph Memory Guide](#1-obsidian-brain-graph-memory-guide)
2. [Autonomous Building with `zenith-loop` (`/ralph-loop`)](#2-autonomous-building-with-zenith-loop-ralph-loop)
3. [Racing Models on Tough Bugs with `zenith-race` (`/race`)](#3-racing-models-on-tough-bugs-with-zenith-race-race)
4. [Making OpenCode Learn From Itself with `zenith-evolve` (`/evolve`)](#4-making-opencode-learn-from-itself-with-zenith-evolve-evolve)
5. [Interactive Swarms with `zenith-swarm` (`/swarm`)](#5-interactive-swarms-with-zenith-swarm-swarm)
6. [Parallel Deep Research with `/deep-research` and Obsidian Vault](#6-parallel-deep-research-with-deep-research-and-obsidian-vault)
7. [Dynamic Self-Healing, Context Lifecycle & Verification](#7-dynamic-self-healing-context-lifecycle--verification)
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

To name a skill explicitly, write `use the xlsx skill` or `skill: xlsx` near the start of your prompt. Explicit matching scans the first 8,192 characters. Repeating the same keywords in a prompt does not increase their search weight.

> [!IMPORTANT]
> **Keep Memory atomic; put giant guides in Skills.**
> - **Use Memory (`memory-vault/`)** for **short, durable facts, decisions, gotchas, and preferences** (1–5 sentences each). Memory is searched and injected automatically on every matching prompt, so giant 500-line manuals inside Memory waste context tokens.
> - **Use Skills (`~/.agent-vault/skills/<domain>/<skill-name>/SKILL.md`)** for **long step-by-step guides, checklists, API references, and multi-page playbooks**. Zenith's 2-tier Skill Router and task Playbooks are **enabled by default** (keeping specialist skills at **0 tokens** until needed, and **automatically suppressing non-essential skill/playbook/lesson injections on `<64k` context-window models** so small free models never overflow). On low-spec laptops without Ollama, set **`OPENCODE_LEXICAL_ONLY=1`** in `free-models.env` for zero-RAM pure BM25 lexical recall and skill routing.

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

# Optional: seed the first fresh iteration from a zenith.handoff.v2 YAML snapshot
zenith-loop run \
  --dir /path/to/your-repo \
  --max-tasks 5 \
  --handoff .zenith/handoffs/latest.yaml
```

### How Deterministic Test Gating & Handoff Rollover Work
1. `zenith-loop` picks the first feature where `"passes": false`.
2. If `--handoff <path>` is passed (or `.zenith/handoffs/latest.yaml` exists from a prior iteration), it injects that `zenith.handoff.v2` YAML snapshot into the fresh worker prompt so invariants, git state, and dead-ends carry over cleanly.
3. It launches a **brand-new `opencode run --archived --format json` session** (wrapped in Bubblewrap `bwrap` when `--sandbox` is set, isolating the worker to your repo and masking `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.kube`, `~/.netrc` and `~/.git-credentials`; if `bwrap` is missing or user namespaces are blocked, as on Windows, it runs unsandboxed and says so).
4. After the worker finishes, `zenith-loop` runs your exact `verify_cmd` itself — it **never trusts the AI's claim that tests passed**.
5. **Exit code `0`:** Marks `"passes": true`, records the commit, writes a fresh `zenith.handoff.v2` snapshot to `.zenith/handoffs/latest.yaml`, logs to `.zenith-loop/progress.md`, and moves to the next feature in a fresh session.
6. **Non-zero exit:** Captures `last_error`, writes an updated `zenith.handoff.v2` snapshot with the failure trace, and retries up to `--max-retries` (default `3`) in the next fresh session.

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
Without `--models`, `zenith-race` picks distinct model **families** (e.g. `nemotron`, `gemini`, `qwen`, `deepseek`; gateway prefixes like `omniroute/openrouter/google/…` are stripped) from your `ladders.json` and `opencode.json`, plus an independent critic from a different family, ranked by the `review` ladder. It follows `zenith-config.json`: `excludedModels`, `weakModels` and disabled `providers` are skipped; on `free-only` / `subscription-saver` (or when `paidActions` does not include `subagent`) only free models race; strong paid/Go models are preferred only when your `routingProfile` and `paidActions` allow them (under **`paid-first`**, `goModels` are included automatically while Go meters have quota; under other profiles, Go also requires `goBalanceOff: true`).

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
- **2-Tier SkillRouter inherited:** Every spawned worker automatically uses Zenith's progressive-disclosure vault (only **8 core skills** auto-loaded; **283 specialist vault skills** loaded on demand).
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
2. **Parallel read-only research:** Spawns headless workers (respecting `--max-per-provider` concurrency caps so free-tier APIs do not thrash on 429s) that post cited findings to the shared SQLite WAL board — strictly read-only, never touching your repository files.
3. **Read-only synthesis & non-clobbering `--out`:** A dedicated synthesizer combines all worker posts into a single cited Markdown report (skipping synthesis automatically if zero workers succeeded). If `--out <path>` already exists and is non-empty, Zenith preserves your file untouched and writes a `.swarm-<id>` sidecar instead — pass **`--force`** (or `--overwrite`) to replace an existing `--out` file explicitly.
4. **Direct Obsidian vault save (`--save-to-vault`):** Optionally writes the synthesized report with clean YAML frontmatter straight into `~/.config/opencode/memory-vault/observations/`, ready for Graph View and `zenith-dream` consolidation.

### Step 1: Preview Your Research Angles
```bash
zenith-swarm research \
  --topic "Compare SQLite WAL vs rollback journal for local AI memory" \
  --dry-run
```

### Step 2: Run Research & Save Directly to Your Obsidian Vault
```bash
# Run 4 parallel researchers, write report.md (non-clobbering by default), and save to memory-vault/observations/
zenith-swarm research \
  --topic "Compare SQLite WAL vs rollback journal for local AI memory" \
  --angles "concurrency,crash-recovery,disk-overhead,backup-safety" \
  --max-workers 4 \
  --out ./sqlite-wal-report.md \
  --save-to-vault

# Add --force (or --overwrite) to replace an existing non-empty --out file
zenith-swarm research \
  --topic "Compare SQLite WAL vs rollback journal for local AI memory" \
  --out ./sqlite-wal-report.md \
  --force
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

## 7. Dynamic Self-Healing, Context Lifecycle & Verification

Different AI providers speak slightly different streaming protocols, expose different context windows (from 128k to 1M+ tokens), accept different optional tuning parameters, and think at very different speeds. Zenith adapts dynamically at runtime — protecting your context window, surviving mid-session model cliffs without losing state, and verifying work mechanically:

```mermaid
flowchart LR
    Req["LLM Request"] --> TTFB["Pre-Header TTFB Guard (45s / 60s)"]
    TTFB --> Stream["SSE Progress Watchdog (120s / 240s / 360s)"]
    TTFB -->|"504 Timeout"| Classify["Error & Modality Classifier"]
    Stream -->|"Stall / 400 / 401 / 429 / 5xx"| Classify
    Classify -->|"Unknown Param"| Strip["Learn & Strip Param (Same Model Retry)"]
    Classify -->|"4xx Content Policy"| Stop["Stop Safely (No Retry)"]
    Classify -->|"5xx / Geo 400 / 401 / 429 / Empty"| Lock["Shared Lock & Monotonic Cooldown (.jslock)"]
    Lock --> Ladder["Window-Aware + Vision-Aware Ladder"]
    Ladder --> Cliff["3-Stage 1M->128k Cliff Waterfall"]
    Cliff --> Next["Dispatch Next Healthy Route"]
    Lock -.-> Sentinel["sentinel.py (2-Probe Hysteresis + 1200s Affinity)"]
```

| Resilience Mechanism | Default Budget / Rule | Override / Scope |
| :--- | :--- | :--- |
| **Pre-header TTFB hang guard** | `45 s` default · `60 s` paid/frontier (`504` failover via `ev.response` intercept) | `OPENCODE_TTFB_TIMEOUT_MS` |
| **SSE stream progress watchdog** | `120 s` fast · `240 s` free reasoning · `360 s` paid/frontier reasoning | `OPENCODE_STALL_MS` |
| **Provider `Retry-After` fidelity** | Honors `retryAfterMs`, `reset_seconds`, ISO 8601, RFC 7231 HTTP-date & durations (clamped `1 s..24 h`) | Automatic per model |
| **404 / regional geo-block / `ECONNREFUSED`** | `6 h` (`21600 s`) for 404 / geo-block / NVIDIA `DEGRADED` · exact `30 s` for `omniroute/*` `ECONNREFUSED` | `.jslock` monotonic writes + expiry pruning |
| **NVIDIA safety-screening 503 & switch budget** | Cools all `nvidia/*` / `omniroute/nvidia/*` / `openrouter/nvidia/*` routes together (`≥ 5 min`, honoring longer `Retry-After`) · `5` switches/turn (resets on `<background-result>` wakeups or `2 min` idle) | `providerOutageCooldown` / `createSwitchBudget` |
| **Vision `"auto"` pipeline (`bin/see`)** | `45 s` total budget (`15 s`/attempt, `55 s` guard) · `120 s` negative hash cache · `7 d` per-model staleness · `dva/*` excluded | `OPENCODE_NO_VISION=1` / `#noimgread` |
| **`sentinel.py` recovery & cap skip** | `2` consecutive healthy probes + `1200 s` sticky affinity · skips `opencode/*-free` under Go/cap (`1 h → 6 h` backoff) | Automatic (`60 s` tick) |

### 1. Five-tier context lifecycle (T0–T4) and `zenith.handoff.v2`
Zenith measures real provider-reported `input + cache_read` tokens (falling back to a code-safe `3.2 chars/token` heuristic) against **dual-ceiling thresholds** (percentage of context window `W` capped by an absolute ceiling) so long sessions stay crisp and KV-cache friendly:

| Tier | Trigger | What Zenith Does |
| :--- | :--- | :--- |
| **T0 (Disk Offload)** | Tool output `> 32 KB` (`tool-output.mjs`) | Writes full output to `.zenith/tool-outputs/<sha256>.log` and replaces inline text with `40` head lines + `40` tail lines + offload pointer (`read`/`grep` on demand). |
| **T1 (Batch Mask)** | `min(45% W, 100k)` | Cache-aligned observation masking (`prune.mjs`) trims stale tool outputs and superseded notices in step chunks so prompt caches keep hitting. |
| **T2 (Anchored Compaction)** | `min(68% W, 175k)` *(or `110k` in `failoverSafeMode`)* | Compacts with live `git` ground truth (`branch`, `HEAD`, `git status --short`, `git diff --stat`), dead-ends, loaded skills, and recalled facts (`buildCompactionAnchor`). |
| **T3 (Clean-Boundary Rollover)** | `2` compactions **or** `min(80% W, 190k)` | Saves a scrubbed YAML snapshot (≤ 3 KB) in `.zenith/handoffs/<sessionID>.yaml` and `.zenith/handoffs/latest.yaml`, then prepares a linked session. |
| **T4 (Emergency Valve)** | `min(90% W, 240k)` *(or `≥ 90%` utilization)* | Aggressive emergency pruning + rollover latch to prevent hard overflow loops. |

#### Resuming a session

1. At rollover, or when you run `/handoff-new`, Zenith prepares an independent session in the same workspace. It attaches the snapshot without starting a model request.
2. Open **Continue in the new session** and type `continue`. The new session uses the attached snapshot even if `latest.yaml` has since changed.
3. If the snapshot was saved but you received no link, open a fresh session in that directory. Use `/handoff <source_session_id>` for a specific conversation or `/handoff` for the latest snapshot. If the write failed, check directory permissions before trying `/handoff-new` again.

Zenith retries a failed local handoff operation once, reusing the same session and message IDs. It skips automatic retries for cancellations and HTTP 4xx responses other than 408. A failed snapshot attachment does not produce a link. Keep `.zenith/handoffs/` out of version control: even scrubbed snapshots can contain project details.

- **Autonomous rollover (`zenith-loop --handoff`):** Pass `--handoff .zenith/handoffs/latest.yaml` to `zenith-loop run` to seed the first fresh worker from an interactive rollover snapshot; each loop iteration also writes an updated `zenith.handoff.v2` file for the next worker.

### 2. Window-Aware Failover & 1M→128k Cliff Waterfall
When a 1M-context primary model hits a quota wall or error mid-session, dropping blindly into a 128k fallback would crash with immediate context overflow. `auto-failover` handles the cliff cleanly with **zero extra LLM calls**:
- **Window-aware ladder selection:** Picks the first healthy candidate whose `contextWindow × 0.70 >= activeTokens` (falling back to the largest-window candidate when none fit).
- **3-stage zero-LLM failover compression (`prepareFailoverPayload`):** Evaluated against `targetSafeBudget = max(4000, floor(0.75 × targetWindow) - maxOutputReserve)`:
  - **Stage 0 (`dispatch`):** Fits inside `targetSafeBudget` — dispatched untouched.
  - **Stage 1 (`masked`, `< 5 ms`):** Strips reasoning blocks and `thoughtSignature`/`thought_signature`/`providerMetadata`, and masks tool outputs older than the last 2 turns (`[omitted: <tool>(<target>) <bytes>B]`).
  - **Stage 2 (`clean_room`, `< 6k` tokens):** Emergency zero-LLM clean-room reset emitting a `zenith.handoff.v2` header (`≤ 18,000` chars) with verified modified/inspected files, commands, dead-ends, git summary, and the last 2 exchanges.
- **Same-provider + `thoughtSignature` reasoning sanitization:** `sanitizeForeignReasoning()` strips foreign `reasoning` blocks and provider-bound `thoughtSignature` / `thought_signature` / `providerMetadata` fields whenever `msgModel !== curModel` (even within the same provider), preventing `400 thought_signature` rejections.
- **Anti-loop compaction circuit breaker (`mayCompact`):** Caps compactions at `2` per `10 min`, requires at least `5` turns or `25,000` new tokens between non-overflow compactions, and halts compaction loops automatically if a compaction still leaves `≥ 70%` of `targetWindow`.

### 3. Protocol-Agnostic SSE Progress, Adaptive Stall Budgets & Param Self-Healing
- **Universal stream progress detection (`isStreamProgress` + `watchStream`):** Recognizes live token/thought/tool chunks across **OpenAI Chat**, **OpenAI Responses API** (`response.*`, `output_text`), **Anthropic** (`content_block_*`, `thinking_delta`, `input_json_delta`), **Google Gemini / Google AI Plan** (`candidates`, `parts`, `thought`, `functionCall`, `finishReason`, `usageMetadata`), **Ollama NDJSON**, and **unknown future JSON SSE payloads** while rejecting dead `: keepalive` comments, empty deltas, and `ping`/`heartbeat` frames.
- **Pre-header TTFB hang guard & adaptive stall budgets (`ttfbMsForModel` / `stallMsForModel`), 5xx/400/401/empty-response resilience & shared recovery locking:** `http.request` arms a pre-header TTFB guard (**`45 s`** default, **`60 s`** paid/frontier, overridable via `OPENCODE_TTFB_TIMEOUT_MS`) with LIFO cleanup on pre-header failures so hanging upstream models fail over cleanly instead of wedging indefinitely. Once streaming starts, paid/OAuth-plan/frontier reasoning models receive **`360s`**, free/gateway reasoning models receive **`240s`**, and fast non-reasoning models receive **`120s`** (overridable via `OPENCODE_STALL_MS`). Transient blips on strong/paid models retry the **same model once** before failing over; 5xx safety-screening outages (`503` / `provider.internal` / `temporarily unavailable`), regional 400 geo-blocks (`hosted outside Europe and the United States`), NVIDIA `DEGRADED function` / missing function-ID errors, generic `401`/`provider.auth`, `empty-response`, and trailing failed `compaction` turns cool and fail over normally instead of halting the session (while genuine 4xx content-policy rejections still stop without retry). Provider `retryAfterMs`, `reset_seconds`, ISO 8601 timestamps, RFC 7231 HTTP-dates, and English durations are honored (up to 24h, with unified `6 h` 404/geo cooldowns and `.jslock`-protected monotonic cooldown writes + expired-entry pruning). Recovery state is shared across multi-folder plugin instances with trailing-user stale-event protection (`nudge-gate.mjs` deduplicates rapid same-source claims), NVIDIA NIM safety-screening outages cool all NVIDIA-backed routes (`nvidia/*`, `omniroute/nvidia/*`, `openrouter/nvidia/*`) together for `≥ 5 min` (`providerOutageCooldown`), the shared per-turn switch budget allows `5` automatic switches and resets cleanly on `<background-result>` subagent wakeups or after a `2 min` idle gap (while ignoring `auto-failover` `Seamless continuation` messages), and capped `opencode/*-free` models are skipped whenever OpenCode Go or the free cap is active.
- **Automatic `Unknown parameter` learning & stripping:** Rejected optional parameters (`Unknown parameter`, `Unrecognized request argument`, `Extra inputs are not permitted`, `Unsupported/Invalid parameter`) are recorded atomically in **`~/.config/opencode/state/unsupported-params.json`** (scoped per model, never polluting bare gateway keys like `omniroute`), stripped in flight (including nested dotted paths like `generationConfig.thinkingConfig`) and via `effort-router`, and retried immediately on the same model (`0 ms` delay, zero downgrade). Core wire-envelope keys (`model`, `messages`, `contents`, `system`, `instructions`, `prompt`, `input`, `tools`, `stream`) are protected.
- **Post-compaction `sessionTokens`, `sentinel.py` hysteresis & capped-free probe skip:** `sessionTokens()` measures strictly the active post-compaction window. `sentinel.py` exempts paid/OAuth-plan primary models from slow-step benching (`None`), uses `max(90s, 2.5 × baseline)` for free/gateway reasoning models and `max(25s, 2.5 × baseline)` for fast non-reasoning free models, requires **2 consecutive healthy probes** (`RECOVERY_PROBES = 2`) plus `20 min` sticky affinity (`AFFINITY_S = 1200`) before promoting a demoted route back over a healthy lead, and skips `opencode/*-free` probes whenever OpenCode Go or the free-tier cap is active (with `1 h → 6 h` exponential backoff on post-window `"capped"` probes).

### 4. Evidence-First Verification & Guardrails
- **Always verify `omniroute/*` combos & downgraded sessions (without downward escalation):** `verify-claims` never blindly skips `omniroute/*` proxy/combo routes or any session that suffered a mid-session capability/window downgrade (which also receives a `[downgrade_guard]` invariant). Once a subsequent turn completes cleanly on a paid frontier model (`isRecoveredPaidTurn`, plus paid-recovery clearing in `auto-failover`), stale downgrade flags clear automatically, and `ESCALATE_AT` + `strong-model.mjs` tier-aware ranking (`canEscalateTo`) guarantee a paid frontier model is never "escalated" downward to a free or `omniroute/*` route. Only truly frontier non-downgraded paid/strong models skip LLM outcome review automatically.
- **Zero-cost deterministic stub detector (`detectIntroducedStubs`) & fake tool-call guard (`answercheck.mjs`):** When the assistant claims completion (`done`, `completed`, `implemented`, `fixed`, `ready`, `finished`, `all set`), Zenith inspects newly added `git diff` lines (or untracked edited files, matching `STUB_TEST_FILE_RE` strictly against repo-relative paths and ignoring HTML `placeholder=` attributes) for `todo!()`, `unimplemented!()`, `not yet implemented`, `placeholder`, `raise NotImplementedError`, `throw new Error("not implemented")`, `// TODO: implement`, and `# TODO: implement` — catching incomplete work with zero LLM calls. `answercheck.mjs` also detects plain-text fake tool calls (`[Assistant tool call]:`, `<system>The system is invoked with tool recipient`, `<tool_call>`) and XKiro server-side tool-execution leaks (`⚠ Could not execute tool(s):`) so the model is nudged to actually invoke tools.
- **Mandatory GUI visual verification (`[GUARDRAIL]`):** The `gui-visual-verify` playbook (and `change-code` checklist) requires launching the real app for any GUI/frontend change (GTK, egui, WebKit, QML, QuickShell, Tauri, Electron, ImGui, Qt, web UI), capturing a screenshot (`grim`/`hyprctl` or headless), and inspecting it with `bin/see` for clipping, overlap, and alignment before claiming done.
- **Cross-family `verifier` & `code-reviewer` routing:** Both `verifier` and `code-reviewer` default to `omniroute/omni-review` with evidence-first rules (never trusting builder summaries, auditing diffs for stubs, and requiring GUI visual verification). `verify-claims` dynamically discovers its reviewer pool from `reviewer-ranking.json`, `lab_results.json`, `ladders.json`, and `opencode.json` (including direct OpenAI-compatible endpoints via `directProviders()` when OmniRoute is offline, with a `15 s` straggler grace cap, cooldowns on timed-out or `finish === "length"` truncated reviewers, verdict-first JSON prompts, and `<image_transcript>` context for screenshot-based answers).

The verifier is instructed to report by step 48 of 64. Other bounded reviewers target step 36 of 48, and `explorer` and `docs-lookup` target step 18 of 24. These are reporting instructions, not a guarantee. If a review ends without findings or a verdict, treat it as incomplete.

### 5. Inline & Stacked `/commands` (48 Commands) & `/boost` Escalation

Zenith expands commands when you send a message. To see suggestions while you type mid-message in OpenCode Desktop, see the [optional Linux desktop patch](../contrib/inline-slash/README.md). The standard installer does not apply that patch.

- **Mid-message & stacked syntax:** Write `this is a test /code-review` or stack multiple workflows (`/grill-me /goal /swarm fix the retry race`). Zenith expands up to 4 commands per turn (capped at `16,000` chars) with cleaned `$ARGUMENTS` substitution and injects them KV-cache-safely via `turnEnvelopes` without mutating `ev.system`.
- **False-positive guards:** Code fences, inline backticks, URLs/URIs, POSIX/Windows file paths (`/usr/bin/python`, `src/app/debug`), unknown `/tokens`, and already-expanded native commands are ignored cleanly.
- **`/boost` escalation:** Including `/boost` anywhere in your message automatically raises `effort-router.mjs` to `xhigh` (preserving Anthropic `xhigh → high` and Google wire safety) and triggers policy-respecting `strongStart` strong-model routing.
- **Opt-outs:** Add `#nocmds` to a single message or set `OPENCODE_NO_SLASH_EXPANDER=1`.

### 6. Modality-Aware Vision Failover, Anti-Hallucination Safety Net & Full Dynamic Resolution
- **Modality-aware vision failover:** `provider-capabilities.mjs` (`supportsVision` / `isVisionModel`) and `media.mjs` (`hasImageInput` / `hasVisionTranscript`) detect attached images across `m.files[]`, `m.attachments[]`, `m.content[]`, and nested tool results. When a turn carries an untranscribed image, `auto-failover` restricts failover strictly to vision-capable candidates across your category ladder, `ladders.vision`, the dedicated **`omni-vision`** combo, and `state/vision-models.json`.
- **Auto-transcription, negative failure caching & direct vision fallback:** `vision.mjs` transcribes attached images via `bin/see` in full `"auto"` fallback mode (omitting `--model` unless `cfg.visionModel` is explicitly set, filtering rankings per model at `<= 7` days, excluding `dva/*` from auto selection/calibration, prioritizing `omni-vision`/`auto/vision` when rankings are stale/empty, wrapping sync fs/spawn errors cleanly inside `try/catch`, and caching failed lookups in memory for `120 s` per image hash so rapid tool steps never respawn failing processes). `bin/see` enforces a `45 s` total auto wall-clock budget (`15 s` per attempt, `55 s` guard timeout, `5 s` gateway model list) and short-circuits remaining OmniRoute hops on transport/timeout failures straight to direct OpenAI-compatible vision endpoints discovered from `opencode.json` + `free-models.env` + `ladders.json`. `media.mjs` `hasVisionTranscript()` fails closed (`false`) whenever any `<image_visibility_warning>` is present.
- **`[VISION_UNAVAILABLE_GUARD]` anti-hallucination net:** If zero vision models are healthy and failover must drop to a text-only model, `auto-failover` injects a single-use `[VISION_UNAVAILABLE_GUARD]` reminder instructing the model never to guess or fabricate what an image contains (and `vision.mjs` emits an anti-hallucination warning if transcription fails on a non-vision model).
- **Full dynamic resolution, `session_part` hydration & credential-vault protection:** A single canonical `config/lib/agent-categories.mjs` maps all **23 agents** across `auto-failover` and `subagent-dedupe`, while `config/lib/session-parts.mjs` hydrates OpenCode `v2.4.0+` normalized `session_part` rows across `context-engine` (`resolveOpencodeDb` honoring `XDG_DATA_HOME`), `verify-claims`, `tab-guard`, `approval-gate`, and `subagent-dedupe`. `secrets.mjs` (`guardVaultRead` + `scrubToolResultEvent` + `scrubPatterns`) blocks direct file tools, `grep`, shell commands, and Code Mode `execute` from reading raw credential vaults (`free-models.env`, `free-models.fish`, `~/.omniroute/storage.sqlite`, `opencode/auth.json`, `opencode.db` `credential`, `~/.ssh`, `~/.gnupg`, `~/.aws/credentials`, `.netrc`, `.git-credentials`, `/proc/*/environ`, including symlinks/globs) so secrets never land in `opencode.db`, redacts `KEY=value` secrets (`<redacted:NAME>`) when reading project `.env` files, and scrubs unconfigured live-looking API token prefixes (`sk-ant-api03-`, `ghp_`, `github_pat_`, `AKIA`, `nvapi-`, `sk-proj-`, `sk-or-v1-`, skipping AWS doc placeholders).

---

## 8. Troubleshooting & Kill-Switches

### Quick Health Checks
Before changing settings, run Zenith's read-only diagnostics (zero model calls):
```bash
zenith-doctor                    # Validates opencode.json, policy, plugins, runnable MCPs & browse.timeout
~/.config/opencode/oc-status.py  # Fast (<1s) live ladders, cooldowns, services, and memory
undo-list                        # Lists undo-guard snapshots available for /rewind
```

### Per-Prompt Opt-Outs
Add any of these tags anywhere in your chat message for a single turn:
- `#nocmds` — Skip inline/stacked `/command` expansion for this turn
- `#noskills` — Skip automatic skill injection for this turn
- `#nomem` — Skip memory recall for this turn
- `#noimgread` — Skip automatic `<image_transcript>` vision lookup
- `#noinstall` — Skip automatic `skills.sh` discovery

### Runtime Tuning & On-Demand Service Toggles
Set any of these in `~/.config/opencode/free-models.env` (or prefix a single `opencode` launch) to tune behavior without editing code:

| Environment Variable | Effect |
| :--- | :--- |
| `OPENCODE_LEXICAL_ONLY=1` | Zero-RAM pure BM25 lexical recall & skill routing (never starts or queries Ollama) |
| `OPENCODE_START_CAMOFOX=1` | Opt into auto-starting `camofox-browser.service` with `opencode-stack` (also enabled automatically if a `camofox` MCP is enabled in `opencode.json`) |
| `OPENCODE_STOP_OLLAMA_ON_IDLE=1` | Also stop an independently started `ollama.service` 45 s after OpenCode closes |
| `OPENCODE_TTFB_TIMEOUT_MS` | Override pre-header TTFB hang guard in milliseconds (defaults: `45000`, `60000` paid/frontier) |
| `OPENCODE_STALL_MS` | Override SSE stream progress watchdog in milliseconds (defaults: `120000` / `240000` / `360000`) |

### Environment Kill-Switches (`OPENCODE_NO_*`)
Prefix any `opencode` command with one of these flags (or export it in your shell) to disable a specific subsystem:

<details>
<summary><b>Show all 35 <code>OPENCODE_NO_*</code> &amp; subsystem kill-switches</b></summary>

| Environment Variable | What It Disables |
| :--- | :--- |
| `OPENCODE_CONTEXT_ENGINE=0` | Master switch — disables the entire `context-engine` plugin |
| `OPENCODE_NO_SLASH_EXPANDER=1` | Inline & stacked `/command` expansion (`slash-commands.mjs`) |
| `OPENCODE_NO_FAILOVER=1` | Automatic model failover & retry switching |
| `OPENCODE_NO_HASHLINE_EDIT=1` | `hashline_read`, `hashline_edit`, and `rlm_analyze` tools |
| `OPENCODE_NO_READONLY_GUARD=1` | Programmatic read-only agent write/shell mutation blocking |
| `OPENCODE_NO_SKILL_ROUTER=1` | Automatic 2-tier skill routing *(enabled by default; auto-suppressed on `<64k` context models)* |
| `OPENCODE_NO_SKILL_INSTALL=1` | Background `skills.sh` auto-discovery |
| `OPENCODE_LEXICAL_ONLY=1` | Vector embeddings & Ollama calls — runs zero-RAM pure BM25 lexical recall & skill routing |
| `OPENCODE_NO_RECALL=1` | Memory recall injection (`l2_memory.db`) |
| `OPENCODE_NO_LESSONS=1` | Procedural guardrails (`lessons.mjs`) |
| `OPENCODE_NO_PRUNE=1` | Cache-aligned observation masking & stale-read tombstoning |
| `OPENCODE_NO_EFFORT_ROUTER=1` | Per-step adaptive reasoning effort (`low`/`medium`/`high`) |
| `OPENCODE_NO_POST_EDIT_SENSOR=1` | `<2 ms` post-edit syntax/symbol checks |
| `OPENCODE_NO_READ_VIEWPORT=1` | Giant-file viewport outlining (`> 28 KB`) |
| `OPENCODE_NO_CIRCUIT_BREAKER=1` | Mechanical thrash circuit breaker (`ThrashCircuitBreaker` with `sameAlternating` guard) |
| `OPENCODE_NO_GUARDS=1` | Loop guard & untrusted-content injection warnings |
| `OPENCODE_NO_PROGRESS=1` | Mid-turn progress notes & tail-recitation |
| `OPENCODE_NO_TAIL_RECITE=1` | `todo.md`-style tail-recitation reminders |
| `OPENCODE_NO_HANDOFF=1` | Model-switch handoff briefs & compaction ledger |
| `OPENCODE_NO_PLAYBOOKS=1` | Task-specific micro-checklists *(enabled by default; auto-suppressed on `<64k` context models)* |
| `OPENCODE_NO_VERIFY_CLAIMS=1` | Post-reply claim & outcome verification |
| `OPENCODE_NO_OUTCOME_REVIEW=1` | LLM outcome reviewer (keeps deterministic file checks on) |
| `OPENCODE_NO_ANSWER_CHECK=1` | Post-idle dead-link, unrun-test & fake tool-call / XKiro leak checker |
| `OPENCODE_NO_LINKCHECK=1` | Automatic URL liveness checks on tool outputs |
| `OPENCODE_NO_UNDO_GUARD=1` | Pre-edit/delete file snapshotting |
| `OPENCODE_NO_APPROVAL_GATE=1` | Browser publish/post/send confirmation prompts |
| `OPENCODE_NO_TAB_GUARD=1` | Protection against navigating/closing your personal tabs |
| `OPENCODE_NO_SUBAGENT_DEDUPE=1` | Deduplicating identical subagent calls |
| `OPENCODE_NO_SECRET_GUARD=1` | Credential-vault read blocking, `.env` redaction & unconfigured live-token pattern scrubbing |
| `OPENCODE_NO_MEDIA_CAP=1` | Base64 image budget pruning |
| `OPENCODE_NO_VISION=1` | Automatic `<image_transcript>` for attached images |
| `OPENCODE_NO_OLLAMA_START=1` | Auto-starting Ollama for local vector embeddings |
| `OPENCODE_STOP_OLLAMA_ON_IDLE=1` | Also stop an independently started `ollama.service` when OpenCode goes idle |
| `OPENCODE_NO_GODOT_HEADLESS=1` | Auto-injecting `--headless` on agent Godot runs |
| `RTK_DISABLED=1` | `rtk` shell output compression |

</details>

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

`opencode.json` is re-rendered from `opencode.json.template` and then merged with your previous file: your manually pinned default `model` / `small_model` (for example `google-ai-plan/gemini-4-neon`), theme, keybinds, `plugins`, MCP servers, title/compaction agents and your own providers and models are kept. When defaults need alignment, `deploy_bundle.py` resolves models dynamically from `ladders.json`, configured env keys, `zenith-config.json` (including **`paid-first`** when configured), `.cooldown_state.json`, and `state/subscription.json` (skipping capped `opencode/*-free` when OpenCode Go is active). Legacy `.env.example` override blocks (`OPENCODE_NO_SKILL_ROUTER=1`, `OPENCODE_NO_PLAYBOOKS=1`, `6`/`6` pruning) are automatically commented out by `migrate_legacy_env_defaults` while preserving your API keys and `0600` permissions. Retired models (`nemotron-3-ultra-550b-a55b`, `step-5-preview`, `laguna-xs-2.1`, `ddgw/*`) are dropped from the merge, and legacy flat-int `browse` MCP timeouts are auto-upgraded to the canonical object form `{"startup": 60000, "catalog": 60000, "execution": 600000}`. Scripts in `bin/` and `scripts/` are made executable.

### Deleted-CWD Crash Guard (`uv_cwd`)
Launching OpenCode from a shell whose working directory was deleted causes Node/libuv `uv_cwd` crashes. Both installers protect against this automatically:
- **Linux (`install.sh`):** wraps `~/.local/bin/opencode` and `~/.local/bin/opencode-desktop` (preserving custom non-Zenith wrappers) to fall back to `$HOME` (or `/`) when `$PWD` no longer exists.
- **Windows (`windows/install.ps1`):** `opencode.cmd` / `opencode2.cmd` check `if not exist "%CD%\." cd /d "%USERPROFILE%"` and load `free-models.env` before launching OpenCode.

### Provider Auto-Detection in `zenith-config.json`
`providers` in `zenith-config.json` gates which providers automation may use (failover, background fact extraction, races). The installers fill it in for you, without touching a file you edited:

| Detected | Enabled provider |
| :--- | :--- |
| `OMNIROUTE_API_KEY` in the environment / `free-models.env`, or a local `~/.omniroute` folder | `omniroute` |
| `OPENROUTER_API_KEY`, `NVIDIA_API_KEY` | `openrouter`, `nvidia` |
| `EXPLABS_API_KEY` *(opt-in only; skipped if `.cooldown_state.json` records `402 card_required`)* | `explabs` |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` / `GOOGLE_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY` | `openai`, `anthropic`, `google`, `groq`, `xai` |
| A custom provider block or default model in `opencode.json` (e.g. `google-ai-plan/…`), an entry in `auth.json`, or an active credential in `opencode.db` | that provider ID |

- **Default zero-card baseline:** `zenith-config.example.json` enables only `["opencode", "nvidia"]` by default; `explabs` is never enabled unless you explicitly provide `EXPLABS_API_KEY`.
- **Routing profiles (`routingProfile`):** Choose `free-only`, `subscription-saver` *(default)*, `balanced`, `maximum-quality`, **`paid-first`** (leads `default`, `subagent`, `chore`, and `fallback` with your configured `paidModels` / `goModels` / `goEconomy`, preserves manual pins outside auto-managed ladders, and fails over automatically to free ladders on cooldown/quota), or `custom`.
- **Fresh install or untouched file** (still equal to `zenith-config.example.json`): every detected provider is added.
- **Customized file** (you changed `routingProfile`, `providers`, models, or added `goModels`): nothing is rewritten; only a provider whose key you typed during that install run is appended.
- Placeholder keys such as `sk-your-…` are ignored.

### Ollama on Demand
`opencode-stack` (run by `opencode-stack-watch.service`) starts `ollama.service` when OpenCode opens and Ollama is down, and remembers that it did. When OpenCode has been closed for 45 seconds it unloads the active embedding model (`OPENCODE_EMBED_MODEL`, else `_active` in `memory-calibration.json`, else `embeddinggemma`; `OLLAMA_HOST` is honored) and stops only an `ollama.service` it started. Set `OPENCODE_STOP_OLLAMA_ON_IDLE=1` in `free-models.env` to also stop an Ollama you started yourself; `OPENCODE_NO_OLLAMA_START=1` stops it from starting Ollama at all. `opencode-stack status` shows `ollama active (managed:…)` or `(external:…)`.

### On-Demand Camofox & Wayland Virtual-Display Isolation
`camofox-browser.service` is **not** started automatically by `opencode-stack up` unless **`OPENCODE_START_CAMOFOX=1`** is set in `free-models.env` (or environment) **or** an enabled `camofox` MCP server is configured in `opencode.json` — saving ~400–720 MB RSS when unused (`opencode-stack status` reports `inactive (on-demand)`), while `opencode-stack down` and the 45-second idle watcher still stop it cleanly if started manually. On Wayland desktops (e.g. Hyprland), the systemd drop-in `~/.config/systemd/user/camofox-browser.service.d/virtual-display.conf` unsets Wayland/display variables and forces `MOZ_ENABLE_WAYLAND=0` + `GDK_BACKEND=x11` so `camoufox-bin` stays strictly inside its own `Xvfb` virtual display and never opens stray windows on your desktop.

### Windows Notes
- Shims live in `%USERPROFILE%\.config\opencode\bin` (added to your user PATH): `opencode.cmd` / `opencode2.cmd` (with deleted-CWD `uv_cwd` crash guard + `deploy_bundle.py --print-env` loader that rejects literal double quotes `"` alongside `\r`/`\n`/`\x00` to prevent `cmd.exe` `set` quote breakout), `zenith-dream|loop|race|evolve|swarm.cmd`, and one `.cmd` per `config/bin` tool (Python tools run with your Python; bash tools through Git Bash).
- `windows\install.ps1` (100% PowerShell 5.1 compatible, enabling TLS 1.2 unconditionally at startup and passing `-UseBasicParsing` on all web requests) configures the `browse` MCP server with the canonical object timeout `@{ startup = 60000; catalog = 60000; execution = 600000 }`, strips retired models (`nemotron-3-ultra-550b-a55b`, `step-5-preview`, `laguna-xs-2.1`, `ddgw/*`) from `omniroute-combos.json` via `Test-RetiredModel`, runs direct-provider key setup + `deploy_bundle.py --sync-providers --align-models` even when **`-NoOmniRoute`** is passed on low-spec laptops, and clears stale legacy Windows User env overrides (`OPENCODE_NO_SKILL_ROUTER=1`, `OPENCODE_NO_PLAYBOOKS=1`, `OPENCODE_PRUNE_KEEP=6`, `OPENCODE_PRUNE_CHUNK=6`, `OPENCODE_SILENT_EVERY=7`) when migrating legacy defaults.
- Scheduled tasks replace the Linux timers: **OpenCode Model Lab** (daily 04:00), **OpenCode Dream** (every 6 h), **OpenCode Evolve** (Sunday 05:00).
- `windows\uninstall.bat -y` (or `ZENITH_YES=1`) answers yes to every prompt and also removes the `bin` folder from your PATH.
