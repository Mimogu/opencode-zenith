# OpenCode Skills Catalog & Decision Guide

[README](../README.md) · [User Guide](GUIDE.md) · [Internals](../config/HARNESS.md) · [48 Slash Commands](#1-slash-commands-command) · [Quick Category Index](#quick-category-index) · [Alphabetical Index](#alphabetical-index-of-all-291-skills) · [23 Agents](#agent-inventory)

> [!NOTE]
> **How to Use This Guide:** If you are unsure which skill to pick inside a category (e.g. *Which review skill do I use?*), look at the **Decision Guide Table** at the top of each category. It matches your exact real-world goal directly to the best skill and gives you a copy-paste prompt.

| Slash Commands | Bundled Skills | Core (Auto-Loaded) | On-Demand Vault | Vault Domains | Active Agents |
| :---: | :---: | :---: | :---: | :---: | :---: |
| **48** | **291** | **8** | **283** | **24** | **23** |

---

## Master User Guide & Quick Reference

OpenCode is optimized for high efficiency, deterministic accuracy, and token-saving operation across both local free models (8k–32k context) and frontier cloud models. This guide covers all **291 bundled skills** (`config/skills/*/SKILL.md`) across **24 vault domains** (**8 Core** auto-loaded + **283 Vault** on-demand) — what each does, when to use it, and a copy-paste prompt.

---

### 1. Slash Commands (`/command`)

Zenith ships **48 slash commands** (`config/commands/*.md`) covering structured engineering, multi-agent coordination, and all AGY core workflows. Through `context-engine/slash-commands.mjs`, every command works at the start of a prompt, **inline mid-message** (e.g. `this is a test /code-review`), or **stacked** (e.g. `/grill-me /goal /swarm ...`) across stock OpenCode CLI & Desktop on Linux and Windows — with false-positive guards for POSIX/Windows paths, URLs, and code blocks, KV-cache-safe injection, and `/boost` `xhigh` + policy-respecting `strongStart` escalation (opt out via `#nocmds` or `OPENCODE_NO_SLASH_EXPANDER=1`):

| Slash Command | What It Does | When to Use It / Scenario | Example Prompt |
| :--- | :--- | :--- | :--- |
| **`/plan <task>`** | **AGY Implementation Plan:** Performs a Scope Check, maps File Structure with `Consumes`/`Produces` interfaces, writes bite-sized TDD steps (zero placeholders), self-reviews, and **waits for your confirmation** before modifying code. | Use before starting any major feature, multi-file refactor, or complex change. | `/plan build a REST API endpoint for user profile pictures` |
| **`/plans [write\|execute] <spec>`** | **AGY Dual-Verb Plans Workflow:** Runs `write` (default, zero code edits: scope check, interfaces, bite-sized TDD plan) or `execute` (executes an approved plan with review checkpoints). | Use when you want an explicit write-vs-execute planning lifecycle matching AGY's `plans` skill. | `/plans write billing webhook retry architecture` |
| **`/brainstorming <idea>`** | **AGY Design Discovery & Alignment:** Enforces a read-only `<HARD-GATE>` (zero edits), runs codebase recon first, asks one-at-a-time questions, compares 2–3 approaches, and hands off an approved spec to `/plan`. | Use before creative work, new features, or architecture shifts to validate requirements before writing code. | `/brainstorming design a multi-tenant notification system` |
| **`/goal <task>`** | **Autonomous Objective Mode:** Runs persistently with upfront verifiable milestones, the Iron Law fresh-verification gate (raw exit code 0), 3-strike stop rule, clean diff/stub audit, and `/ralph-loop` or `/swarm` escalation. | Use for long-running tasks where you want the agent to resolve all errors without stopping early. | `/goal fix all failing tests in the auth test suite and ensure clean build` |
| **`/boost <task>`** | **Max-Rigor Escalation Mode:** Applies deep first-principles analysis, exhaustive edge-case scrutiny, and independent verification — and automatically triggers `effort-router.mjs` `xhigh` effort + policy-respecting `strongStart` strong-model routing. | Use on high-stakes debugging, security-critical logic, or subtle concurrency bugs (also stackable with other commands). | `/boost audit the distributed lock implementation` |
| **`/teamwork <task>`** | **In-Session Multi-Role Subagent Coordination:** Orchestrates specialist subagents (`explorer`, `planner`, `architect`, `build`, `tdd-guide`, `code-reviewer`, `security-reviewer`, `verifier`, `browser`, `docs-lookup`) via native `task` with parallel read-only recon, disjoint edits, crafted briefs, and author != verifier. | Use when one session benefits from parallel read-only exploration and specialized review/verification roles. | `/teamwork map auth flow, implement rate limiting, and verify` |
| **`/loop [interval] <task>`** | **Recurring & Self-Paced Loop:** Schedules `<task>` on a native automation cadence (e.g. `/loop 30m <task>`) via `tools.automation.create`, or runs it self-paced in the current session when no interval is given. Manage schedules with `/loop status` and `/loop pause\|resume\|delete\|update <name>`. | Use for periodic health checks, recurring scans, or tasks requiring continuous unattended execution without yielding. | `/loop 30m check system health and record to scan-report.md` |
| **`/schedule [args]`** | **Native Cron & Recurring Automation Wizard:** Creates, inspects, pauses, resumes, updates, or deletes cron and recurring automations strictly via OpenCode's native `tools.automation.*` APIs (zero shell sleep or daemon hacks). | Use whenever you want a structured cron schedule or need to audit/edit existing recurring automations. | `/schedule every Monday 08:00 audit dependencies and summarize` |
| **`/stop [pause\|delete] [name]`** | **Halt a `/loop` or `/schedule` Automation:** Lists native automations and pauses the single match (or deletes it with `delete`); when zero or multiple match it asks for clarification and never claims everything is stopped. | Use whenever you want to terminate a `/loop` or `/schedule` automation; name it when several exist. | `/stop` |
| **`/grill-me <idea>`** | **Read-Only Design Alignment Interview:** Enforces a read-only `<HARD-GATE>`, performs Look-Before-You-Ask codebase recon, walks a one-at-a-time decision tree separating user decisions from defaults, and hands off cleanly to `/plan`. | Use when you have an idea and want to stress-test edge cases, trade-offs, and UX decisions before coding. | `/grill-me migrate our state management from Redux to Zustand` |
| **`/debug <issue>`** | **AGY Root-Cause Debugging:** Enforces the Iron Law (`NO FIXES WITHOUT ROOT CAUSE INVESTIGATION FIRST`), multi-component boundary instrumentation, single-variable hypotheses, failing test first, and the 3-Strike Architectural Escalation Gate. | Use whenever an error, crash, or unexpected behavior occurs in code. | `/debug why does the session token expire immediately on reload?` |
| **`/systematic-debugging <issue>`** | **AGY Systematic Debugging Protocol:** Explicit slash command mirror of the `systematic-debugging` core skill (Iron Law root-cause first, boundary tracing, reference comparison, failing test before fix, 3-strike gate). | Use when you want strict root-cause discipline invoked directly from `/` or mid-message. | `/systematic-debugging isolate why the websocket reconnect loops` |
| **`/verify`** | **AGY 6-Phase Verification Loop:** Enforces the Iron Law (`NO COMPLETION CLAIMS WITHOUT FRESH VERIFICATION EVIDENCE`), 5-step Gate Function, Red-Flag wording ban, Red-Green regression proof, and VCS diff/requirements audit. | Use before committing, creating a pull request, or declaring work finished. | `/verify ensure all TypeScript types and unit tests pass cleanly` |
| **`/verification-before-completion [scope]`** | **AGY Evidence-First Verification Gate:** Explicit slash command mirror of `verification-before-completion` enforcing fresh command output, raw exit codes, Red-Flag wording ban, and diff audit before any completion claim. | Use right before claiming a task is fixed, passing, or ready to ship (stackable with any workflow). | `/verification-before-completion prove the billing fix passes` |
| **`/explore <topic>`** | **Codebase Reconnaissance:** Fast, read-only survey of repository structure, architecture patterns, and key entry points without modifying files. | Use when orienting yourself in a new repository or unfamiliar module. | `/explore find where user permissions are checked in the backend` |
| **`/code-review [diff]`** | **Two-Sided AGY Quality & Security Audit:** Supports both **Request** (crafted `BASE_SHA..HEAD_SHA` context, never raw dumps) and **Receive** (technical codebase verification, YAGNI grep check, ban on performative agreement, reasoned pushback, one-item-at-a-time fix & test). | Use before merging PRs or when evaluating and acting on review feedback. | `/code-review audit the changes between main and feature/payments` |
| **`/review-pr [number] [focus]`** | **Multi-Perspective PR Review:** Full adversarial PR review across security, tests, types, silent failures, and simplification, reporting only findings with confidence ≥ 80%. | Use to review external pull requests or cross-branch diffs thoroughly. | `/review-pr 142 focus on auth and migrations` |
| **`/security-scan`** | **Vulnerability & Secret Scanner:** Runs AgentShield against agent, hook, MCP, permission, and secret attack surfaces. | Use to scan repositories for leaked API keys, unsafe file permissions, or command injection risks. | `/security-scan scan config and scripts for leaked credentials` |
| **`/git-workflow [task]`** | **AGY End-to-End Git Discipline:** Guides branching strategies, conventional commits, clean history, merge vs rebase conflict resolution, `git worktree` isolation, and verified branch finishing/cleanup. | Use when cutting branches, rebasing, resolving conflicts, or preparing a clean PR/merge. | `/git-workflow tidy commits and finish feature/oauth cleanly` |
| **`/build-fix`** | **Surgical Compiler & Build Resolver:** Fixes TypeScript errors, missing dependencies, and build failures with minimal code churn. | Use when `npm run build`, `tsc`, or `cargo check` fails with syntax or type errors. | `/build-fix resolve all missing import and type errors in src/` |
| **`/refactor-clean`** | **Dead Code & Duplication Cleaner:** Safely eliminates obsolete functions, unused variables, and duplicates without breaking public APIs. | Use to clean up technical debt and reduce codebase surface area after major features. | `/refactor-clean remove deprecated auth handlers in src/auth` |
| **`/tdd <spec>`** | **Test-Driven Development Loop:** Strictly writes failing unit tests first, implements minimal passing code, and refactors cleanly (aiming for 80%+ coverage). | Use when authoring new business logic, algorithms, or utility libraries. | `/tdd implement a token bucket rate limiter with sliding window` |
| **`/test-coverage`** | **Test Gap Analysis:** Analyzes untested branches and generates edge-case unit and integration tests. | Use when test coverage is low or critical edge cases need automated regression tests. | `/test-coverage generate missing unit tests for payment webhook handlers` |
| **`/feature-dev <spec>`** | **Guided Feature Development:** Structured end-to-end workflow covering architecture design, phased coding, and verification. | Use for implementing large features that span multiple modules or database tables. | `/feature-dev add OAuth2 Google login flow with session cookies` |
| **`/browser <task>`** | **Interactive Browser Automation & Web Inspection:** Follows the lightest-tool-first ladder (`websearch`/`webfetch` → `browse`/`rune`), enforces single-tab hygiene, fresh snapshot refs + `bin/see` visual checks, auth handoff, and approval gates. | Use for testing live web UIs, inspecting signed-in pages, or automating browser flows safely. | `/browser verify checkout layout on localhost:3000` |
| **`/graphify [args]`** | **On-Demand Knowledge Graph Engine:** Extracts AST knowledge graphs and runs queries, path traces, and node explanations across repositories. | Use when exploring large codebases to trace call hierarchies or dependency hubs. | `/graphify query "How does request routing reach the database?"` |
| **`/aside <question>`** | **Side-Question Scratchpad:** Answers a quick tangential question without interrupting or losing context from your active main task. | Use when you want to ask a quick syntax or API question without derailing an ongoing plan. | `/aside what is the difference between Array.slice and Array.splice in JS?` |
| **`/scratch [lang]`** | **Isolated Prototyping Script:** Creates and runs a sandboxed scratch script to safely test an API, library, or reproduction snippet. | Use to test an unfamiliar third-party library or reproduce a minimal bug isolate. | `/scratch python test whether urllib.request honors http_proxy env` |
| **`/checkpoint [msg]`** | **Verification Checkpoint:** Saves git snapshot and verification state so you can safely experiment and rollback if needed. | Use before running risky refactors or database migrations. | `/checkpoint before migrating database schema` |
| **`/compact [notes]`** | **Verified Workspace Ledger & Handoff Compression:** Captures live `git status`/`git diff --stat`, emits a high-density Verified Workspace Ledger, and persists a compact `zenith.handoff.v2` snapshot to `.zenith/handoffs/latest.yaml`. | Use proactively before switching phases or when context grows heavy so you can roll over cleanly via `/handoff`. | `/compact save auth refactor state before E2E tests` |
| **`/handoff [session_id]`** | **Context Handoff Resume:** Reads `.zenith/handoffs/latest.yaml` (or `<session_id>.yaml`), verifies live `git status` & `git diff --stat`, restores invariants and dead-ends, and continues immediately in a clean context window. | Use when rolling over a long session or resuming after `/compact` or a T3 context-budget handoff. | `/handoff` |
| **`/handoff-new`** | Prepare an independent session with the current snapshot and a desktop link. | Use before automatic rollover. Open the link and type `continue`. | `/handoff-new` |
| **`/learn [args]`** | **Session Learning & Memory Curation:** Inspects/adds/retires procedural rules via `oc-lessons` (scoped guardrails), saves verified L2 facts via `memory_save`/`memory_supersede`, and optionally previews `zenith-dream --consolidate --dry-run`. | Use after solving a tricky bug or discovering a durable convention you want Zenith to remember permanently. | `/learn capture the SQLite busy_timeout guardrail` |
| **`/oc-status`** | **System & Model Health Dashboard:** Displays live benchmark scores, active model ladders, router health, and API quota states (`<1s` with cached package version checks). | Use to check current model rankings, latency, and provider availability. | `/oc-status` |
| **`/lab [mode]`** | **Model Benchmark Harness:** Runs live capability tests against free provider models and recalibrates local routing ladders. | Use to test which free models are currently fastest and most reliable. | `/lab daily` |
| **`/eval [criteria]`** | **Acceptance Criteria Evaluator:** Tests implementation against formal test matrices and acceptance criteria. | Use before shipping releases to verify compliance with product requirements. | `/eval check if all endpoints return RFC 7807 error responses` |
| **`/find-skills <query>`** | **Discover & Safely Install Agent Skills:** Checks local `~/.agent-vault/INDEX.md` first, searches remote skills via non-interactive `oc-skills find`, and installs with security scanning. | Use when looking for specialist skills before building custom instructions from scratch. | `/find-skills stripe webhook verification` |
| **`/skill-create <name>`** | **Custom Skill Scaffolder:** Generates structured OpenCode skills with YAML frontmatter from repository workflows or git history. | Use when you want to bundle repeatable developer workflows into a reusable skill. | `/skill-create deploy-preview` |
| **`/skill-creator <name>`** | **AGY Skill Authoring & Evaluation Workflow:** Captures intent, authors progressive-disclosure `SKILL.md`, builds evals/benchmarks, optimizes trigger descriptions, and verifies `audit.py` compliance. | Use when creating, refining, or benchmarking a high-rigor skill matching AGY's `skill-creator` standard. | `/skill-creator create and benchmark a release-triage skill` |
| **`/update-docs`** | **Documentation Synchronizer:** Automatically inspects recent codebase changes and synchronizes `README.md` and API documentation. | Use after major pull requests or breaking API changes. | `/update-docs synchronize README with new CLI flags` |
| **`/img <prompt>`** | **AI Image Generation:** Uses native generate_image. | Use for raster creation and editing. | `/img sunrise logo, 16:9` |
| **`/video <prompt>`** | **AI Video Generation:** Uses native generate_video. | Use for short generated clips. | `/video waves rolling in, 5s` |
| **`/ralph-loop [args]`** | **Fresh-Context Autonomous Outer Loop:** Guides invoking `zenith-loop` (`feature_list.json` + `init.sh` + optional `bwrap` sandbox) so every feature builds in a clean session with deterministic test gating. | Use for multi-feature builds where a single chat session would suffer context rot. | `/ralph-loop initialize a 3-feature checklist and run with --sandbox` |
| **`/race [args]`** | **Best-of-N Parallel Worktree Tournament:** Guides invoking `zenith-race` to race 2–3 distinct model families in isolated `git worktree`s, verify independently, and let a cross-model critic pick the winner. | Use on hard bugs or tricky refactors where single-shot attempts struggle. | `/race fix the deadlock in worker.py verified by pytest` |
| **`/dream [args]`** | **Obsidian Vault & Sleep-Time Consolidation:** Guides invoking `zenith-dream` (`--export`, `--import`, `--consolidate`) to sync `l2_memory.db` with your Obsidian `.md` vault and rebuild PPR graph edges. | Use to inspect/edit memories in Obsidian, import notes, or run consolidation on demand. | `/dream consolidate and show summary` |
| **`/evolve [args]`** | **Offline Self-Improvement & Mutation Testing:** Guides invoking `zenith-evolve` (`mine`, `init-bench`, `run`, `mutate`) to mine failure traces, run GEPA Pareto evals, or check test strength via mutation testing. | Use to audit harness health, review proposed improvements, or verify test quality. | `/evolve run a dry-run evolution report` |
| **`/swarm [args]`** | **Parallel Multi-Worker Swarm Orchestration:** Guides invoking `zenith-swarm` (`run`, `status`, `board`) with AGY coordinator rigor: right-sizing (2–5 slices), disjoint file ownership, cold-start self-contained briefs, author != verifier, `[done]` board hygiene, and post-merge verification. | Use when a feature or refactor splits into independent slices that can run concurrently without file conflicts. | `/swarm run --dir . --tasks tasks.json --mode code --worktrees` |
| **`/deep-research [args]`** | **Parallel Multi-Angle Deep Research:** Guides invoking `zenith-swarm research` to fan out parallel read-only researchers across orthogonal angles, synthesize one cited Markdown report (`--out`), and optionally save to your Obsidian vault (`--save-to-vault`). | Use for deep technical comparisons, architecture research, or literature surveys you want cited and saved to memory. | `/deep-research "Compare SQLite WAL vs rollback journal" --save-to-vault` |

---

### 2. Automatic Verification & Stub Detection (`verify-claims`)

`verify-claims` checks reported work against tool evidence, runs a **zero-cost deterministic repo-relative stub detector** (`todo!()`, `unimplemented!()`, `not yet implemented`, `placeholder`, `raise NotImplementedError`, `throw new Error("not implemented")`, `// TODO: implement`, `# TODO: implement` on newly added diff lines whenever completion is claimed, matching test/mock exclusions strictly against repo-relative paths and ignoring HTML `placeholder=` attributes), and runs a dynamic LLM outcome review (`reviewerPool()` built dynamically from `reviewer-ranking.json`, `lab_results.json`, `ladders.json`, and `opencode.json`, discovering direct OpenAI-compatible endpoints via `directProviders()` so reviews still run when OmniRoute is offline, with a `15 s` straggler grace cap, cooldowns on timed-out or truncated `finish === "length"` reviewers, verdict-first JSON prompts, and `<image_transcript>` context for screenshot-based answers). Meanwhile, `answercheck.mjs` catches plain-text fake tool calls (`[Assistant tool call]:`, `<tool_call>`) and XKiro leaks (`⚠ Could not execute tool(s):`) alongside dead links and unrun test claims.

* **Always verified (with anti-downgrade escalation guard):** Weak free models, **`omniroute/*` proxy/combo routes** (including `omniroute/omni-code`), and **any session that suffered a mid-session model/window downgrade** are always verified by `verify-claims`. Once a turn completes cleanly on a paid frontier model (`isRecoveredPaidTurn`), stale downgrade flags clear automatically, and tier-aware `strongModel()` + `canEscalateTo` ensure paid frontier sessions never downgrade onto free or `omniroute/*` routes.
* **Frontier non-downgraded models skip automatically:** Truly frontier direct/paid models (e.g. `openai/gpt-6.3-astra`, Claude Opus/Sonnet/Fable, Gemini Pro/Carbon, and top-ranked direct paid models) bypass `verify-claims` automatically when the session has not downgraded — zero extra wait time, zero extra quota, and no cache-breaking model switches.
* **Cross-family reviewers:** `verifier` and `code-reviewer` default to `omniroute/omni-review` with evidence-first rules (auditing actual `git diff`, blocking stubs, and requiring `grim`/`hyprctl` + `bin/see` visual verification on GUI/frontend changes).
* **Custom overrides:** You can force any model into or out of the strong tier via `"strongModels"` / `"weakModels"` in `zenith-config.json`.

---

### 3. Browser, Search & Library Docs

Zenith routes web work by job. Nothing here needs a browser started or stopped by hand as the default path:

| Job | Tool |
| :--- | :--- |
| Discover sources | Native `websearch` (the shipped template sets its provider to Exa) |
| Read a known URL / file | Code Mode `fetch()` on OpenCode `v2.7.0+` (gated by `webfetch`; standalone `webfetch` on `2.6.x`) |
| Advanced search or batch URL reads | Exa MCP (`web_search_exa` / `web_fetch_exa`) — discover signatures in Code Mode with `search({ namespace: "exa" })` |
| Library / framework API documentation | Context7 MCP via the `docs-lookup` subagent |
| Interactive or signed-in pages in your **real desktop browser** | `browse` MCP (local server `browse mcp`) through the OpenCode Browse extension you connect yourself. Confirm the requested browser is connected (check `browse` status); if it is not, stop and ask — never switch, stop, or restart browsers without permission. Work in a new tab and close only tabs you opened (the shipped `tab-guard` plugin enforces this; publish/send actions are held by `approval-gate` until you approve in chat). |
| Inspect a page in the **Rune UI** | `rune` browser tools — discover with `search({ namespace: "rune", query: "browser" })` in Code Mode and use only returned paths/signatures, on the tab you selected |
| Delegate a whole web task | The `browser` **subagent** (`config/agents/browser.md`): give it URL(s) + goal; it returns findings with evidence and artifact paths |

The shipped `browser-ctl` helper (Linux: `~/.local/bin/browser-ctl`, copied by `install.sh`; source in `config/bin/browser-ctl`) **discovers and matches** installed browsers for routing (`list` / `status` / `match`, `--json` for the context engine). It is not the default way to drive the `browse` flow — that uses your already-connected browser. Optional `camofox-browser.service` stays off by default (`opencode-stack` starts it only when `OPENCODE_START_CAMOFOX=1` is set or an enabled `camofox` MCP exists in `opencode.json`, isolated inside `Xvfb` via `virtual-display.conf`).

#### C. Image, video & scheduled automations (native tools, not skills)

- **Images:** `/img <request>` calls the native `generate_image` tool once per image; **video:** `/video <request>` calls `generate_video`. The old `image-gen` / `video-gen` skills are retired (see `config/retired-skills.txt`) — there is no backend chain to fall back to, so report a tool failure instead of retrying other services. Editing existing files is still the `ffmpeg` skill.
- **Automations:** `/loop` and `/stop` use only OpenCode's native `tools.automation.create/list/pause/resume/delete/update`. Never recreate scheduling with shell loops, sleeps, timers, or PID/state files, and never use the removed custom loop binary.

### 4. How to Invoke Any Skill in OpenCode (Progressive-Disclosure Vault)

OpenCode Zenith bundles **291 skills** across **24 domains** (every `config/skills/<name>/SKILL.md`) and deploys them by platform:

- **Linux:** all 291 land in the progressive-disclosure vault at `~/.agent-vault/skills/<domain>/<skill-name>/SKILL.md` across 24 domains, indexed by `~/.agent-vault/INDEX.md`. Only the **8 `core/` skills** are auto-loaded live (symlinks in `~/.config/opencode/skills/`): [`brainstorming`](#skill-brainstorming), [`code-review`](#skill-code-review), [`find-skills`](#skill-find-skills), [`git-workflow`](#skill-git-workflow), [`plans`](#skill-plans), [`skill-creator`](#skill-skill-creator), [`systematic-debugging`](#skill-systematic-debugging), [`verification-before-completion`](#skill-verification-before-completion). The other **283 bundled skills** are vault-only on Linux — invoke them by name and they're read on demand.
- **Windows:** the same vault layout; the eight core folders are copied if symlinks are unavailable.

**Your own skills:** the 291 count excludes personal additions. Updates replace same-named bundled copies and remove retired folders listed in `config/retired-skills.txt` from the live skill directory, preserving retired skill symlinks. Linux archives old `image-gen` and `video-gen` vault copies under `~/.agent-vault/retired-*`. Back up any customized vault files separately before updating.

**To invoke a skill:** mention `@skill-name` and the request. The skill router locates its `SKILL.md` in the shared vault.

## Quick Category Index

1. [Document, Office & Content Creation](#document-office-content-creation) *(6 skills)* — Tools for generating, editing, and converting Word, PowerPoint, Excel, PDF, and Markdown files.
2. [Web, Frontend & UI/UX Design](#web-frontend-ui-ux-design) *(7 skills)* — Tools and design standards for modern HTML/CSS, UI polish, design systems, and web widgets.
3. [Software Architecture, Coding & Refactoring](#software-architecture-coding-refactoring) *(10 skills)* — Engineering principles, minimalist architectures, TypeScript practices, and code cleaners.
4. [Testing, Verification & Debugging](#testing-verification-debugging) *(14 skills)* — Root-cause debugging, TDD, Playwright E2E, verification loops, OpenCode Zenith forensic ops, benchmarks, and profiling.
5. [Code Review, Auditing & Security](#code-review-auditing-security) *(7 skills)* — Deep branch audits, OWASP security checks, impact analysis, and critical objective reviews.
6. [Git, DevOps, Containers & Deployment](#git-devops-containers-deployment) *(7 skills)* — Git workflows, merge conflict resolutions, Docker optimization, and CI/CD pipelines.
7. [Database, Backend & Cloud](#database-backend-cloud) *(4 skills)* — Safe migrations, high-performance SQL, query tuning, and Supabase integrations.
8. [Data Science, Analytics & Visualizations](#data-science-analytics-visualizations) *(12 skills)* — Exploratory data analysis, statistics, A/B testing, dashboards, machine learning, and plotting.
9. [Web Research, Academic & Document Intelligence](#web-research-academic-document-intelligence) *(8 skills)* — Web queries, deep research dossiers, academic paper pipelines, and photo geolocation.
10. [Autonomous Multi-Agent & Orchestration](#autonomous-multi-agent-orchestration) *(7 skills)* — Lifecycle planning, subagent task execution, prompt sharpening, and structured ideation.
11. [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) *(101 skills)* — Game design & core systems, Godot 4 + add-ons, Unity, Unreal Engine, Three.js/WebGL, voxel/Minecraft tooling, FFmpeg media editing, line-art animation, and generative art. (Image/video generation is a native tool, not a skill — see §3C.)
12. [System, Desktop, Browser & Tooling](#system-desktop-browser-tooling) *(9 skills)* — Linux desktop control, browser automation, knowledge graphs, MCP builders, and memory tools.
13. [Prompt Engineering, Token Efficiency, Productivity, Creative, 3D & Scientific Vault Skills](#prompt-token-productivity-creative-scientific-vault) *(54 skills)* — System prompt design & optimization, prompt caching, model routing economy, incident triage, technical writing, sakuga/Kling cinematography, Blender 3D, Minecraft modding, Remotion/HyperFrames, and scientific research.
14. [OmniRoute Gateway & CLI Management Suite](#omniroute-gateway-cli-suite) *(45 skills)* — Complete REST API and CLI operational skills for OmniRoute combos, providers, resilience, RTK compression, caching, tunnels, and A2A orchestration.

---

<a id="document-office-content-creation"></a>
## 1. Document, Office & Content Creation

*Tools for generating, editing, and converting Word, PowerPoint, Excel, PDF, and Markdown files.*

### 🧭 Which One Should I Pick? (Decision Guide)

| If your goal is... | Choose this skill | Copy-Paste Example Prompt |
| :--- | :--- | :--- |
| Need to create, edit, or format a Word document? | [`docx`](#skill-docx) | `@docx create a formatted report` |
| Need to build a PowerPoint presentation or pitch deck? | [`pptx`](#skill-pptx) | `@pptx design a 6-slide presentation` |
| Need an Excel spreadsheet with clean formulas and headers? | [`xlsx`](#skill-xlsx) | `@xlsx build a financial model` |
| Need to read, inspect, split, or merge PDF documents? | [`pdf`](#skill-pdf) | `@pdf extract tables from annual_report.pdf` |
| Need to convert ANY file (PDF, Word, PPTX, image, audio) into clean Markdown? | [`markitdown`](#skill-markitdown) | `@markitdown convert file.pdf to markdown` |
| Need to design visual graphics, posters, or certificates (PNG/PDF)? | [`canvas-design`](#skill-canvas-design) | `@canvas-design design a minimalist event poster` |

### Detailed Breakdown of Skills in Document, Office & Content Creation

<a id="skill-canvas-design"></a>
#### `canvas-design` — Visual Art & Poster Designer (PNG/PDF)
- **Source Folder:** [canvas-design](../config/skills/canvas-design)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Generates visual artwork, posters, infographics, and book covers rendered into high-resolution PNG or PDF files.
- **When to Use:** When you want visually designed certificates, posters, social media banners, or graphical cheat sheets.
- **Example Prompt:**
  ```text
  @canvas-design design a modern minimalist event poster and save as poster.png
  ```

<a id="skill-docx"></a>
#### `docx` — Word Document (.docx) Creator & Editor
- **Source Folder:** [docx](../config/skills/docx)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Creates, formats, reads, and updates Microsoft Word (.docx) documents with clean typography, styled headings, tables, callout boxes, and headers/footers.
- **When to Use:** When you need to generate professional Word reports, transform markdown notes into formatted DOCX files, or edit existing Word docs.
- **Example Prompt:**
  ```text
  @docx create a comprehensive report from these notes and export to report.docx
  ```

<a id="skill-markitdown"></a>
#### `markitdown` — Universal File to Markdown Converter
- **Source Folder:** [markitdown](../config/skills/markitdown)
- **Upstream Repository:** [microsoft/markitdown](https://github.com/microsoft/markitdown)
- **What It Does:** Converts virtually any document or media format (PDF, Word, PPTX, Excel, HTML, CSV, audio, images, ZIP) into clean, readable Markdown.
- **When to Use:** When you have non-text files and want their full contents extracted into plain text or markdown for easy editing and analysis.
- **Most Commonly Used Commands:**
  ```bash
  markitdown document.pdf                  # Convert and print Markdown to stdout
  markitdown presentation.pptx -o out.md   # Convert PPTX and save directly to Markdown file
  markitdown spreadsheet.xlsx --page 1     # Convert specific sheet of an Excel workbook
  ```
- **Example Prompt:**
  ```text
  @markitdown convert annual_report.pdf into clean markdown
  ```

<a id="skill-pdf"></a>
#### `pdf` — PDF Document Inspector & Tools
- **Source Folder:** [pdf](../config/skills/pdf)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Inspects PDF documents, extracts text and tables, merges or splits pages, fills forms, and renders visual previews of pages.
- **When to Use:** When you need to read content out of a PDF file, combine multiple PDFs, or inspect a PDF's visual layout.
- **Example Prompt:**
  ```text
  @pdf extract the text and tables from document.pdf
  ```

<a id="skill-pptx"></a>
#### `pptx` — PowerPoint Presentation (.pptx) Designer
- **Source Folder:** [pptx](../config/skills/pptx)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Designs high-quality PowerPoint slide decks (.pptx) from scratch or edits existing presentations with consistent color palettes, visual hierarchies, and modern layouts.
- **When to Use:** When you want to turn a project summary, pitch deck, or lecture into a polished PowerPoint slide presentation.
- **Example Prompt:**
  ```text
  @pptx design a 7-slide presentation summarizing our quarterly progress
  ```

<a id="skill-xlsx"></a>
#### `xlsx` — Excel Spreadsheet (.xlsx) Specialist
- **Source Folder:** [xlsx](../config/skills/xlsx)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Builds and audits Excel spreadsheets (.xlsx) with clean formulas, formatted headers, zebra striping, currency/date number formatting, and multi-sheet workbooks.
- **When to Use:** When you need to export data tables to Excel, build financial models, or check existing sheets for broken formulas.
- **Example Prompt:**
  ```text
  @xlsx build a monthly budget sheet with auto-sum formulas and formatted headers
  ```

---

<a id="web-frontend-ui-ux-design"></a>
## 2. Web, Frontend & UI/UX Design

*Tools and design standards for modern HTML/CSS, UI polish, design systems, and web widgets.*

### 🧭 Which One Should I Pick? (Decision Guide)

| If your goal is... | Choose this skill | Copy-Paste Example Prompt |
| :--- | :--- | :--- |
| Writing HTML/CSS and want modern, zero-hack standards (:has, dialog, view transitions)? | [`modern-web-guidance`](#skill-modern-web-guidance) | `@modern-web-guidance style this modal dialog` |
| Building a new UI and want it to look distinctive, polished, and human-designed? | [`frontend-design`](#skill-frontend-design) | `@frontend-design design a clean landing page` |
| Auditing an existing website for accessibility (WCAG, contrast, focus) and UX flaws? | [`web-design-guidelines`](#skill-web-design-guidelines) | `@web-design-guidelines audit index.html` |
| Need a quick interactive single-file tool, calculator, or widget? | [`web-artifacts-builder`](#skill-web-artifacts-builder) | `@web-artifacts-builder build a mortgage calculator` |
| Building a 3D WebGL scene synchronized with a 2D control panel side-by-side? | [`dual-viewport-ui`](#skill-dual-viewport-ui) | `@dual-viewport-ui build a 3D model inspector` |
| UI looks ugly or messy and you want a visual critique and redesign advice? | [`design-quality`](#skill-design-quality) | `@design-quality review the checkout UI` |
| Want to inspect an existing site and extract its typography/colors into a DESIGN.md? | [`create-design-md`](#skill-create-design-md) | `@create-design-md document our design tokens` |

### Detailed Breakdown of Skills in Web, Frontend & UI/UX Design

<a id="skill-create-design-md"></a>
#### `create-design-md` — Design System Extractor (DESIGN.md)
- **Source Folder:** [create-design-md](../config/skills/create-design-md)
- **Upstream Repository:** [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)
- **What It Does:** Inspects an existing website or code repository and generates a comprehensive DESIGN.md documenting its typography, colors, spacing, and components.
- **When to Use:** When onboarding onto a frontend project or building new pages that must strictly match the existing design tokens.
- **Example Prompt:**
  ```text
  @create-design-md inspect our frontend and write a DESIGN.md design system document
  ```

<a id="skill-design-quality"></a>
#### `design-quality` — Unified Visual Artifact & UI Quality Review
- **Source Folder:** [design-quality](../config/skills/design-quality)
- **Upstream Repository:** [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)
- **What It Does:** Audits, critiques, and refines visual components, UI layouts, color palettes, and typography to eliminate amateurish design flaws.
- **When to Use:** When your UI feels cluttered, misaligned, or visually unappealing and needs a design review.
- **Example Prompt:**
  ```text
  @design-quality review the checkout page layout and suggest design improvements
  ```

<a id="skill-dual-viewport-ui"></a>
#### `dual-viewport-ui` — 3D + 2D Synchronized Dual-Viewport UI
- **Source Folder:** [dual-viewport-ui](../config/skills/dual-viewport-ui)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Architects synchronized dual-pane web interfaces that combine an interactive 3D WebGL scene with a reactive 2D parameter control panel.
- **When to Use:** When building 3D product visualizers, interactive maps, or CAD-like tools with side-by-side controls.
- **Example Prompt:**
  ```text
  @dual-viewport-ui create a 3D model viewer with a side property inspector panel
  ```

<a id="skill-frontend-design"></a>
#### `frontend-design` — Distinctive Frontend & UI Design
- **Source Folder:** [frontend-design](../config/skills/frontend-design)
- **Upstream Repository:** [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)
- **What It Does:** Helps create visually distinctive, polished, and personality-driven web interfaces with cohesive color schemes, micro-interactions, and typography.
- **When to Use:** When building new web pages or apps and you want them to look premium, modern, and human-designed rather than generic AI templates.
- **Example Prompt:**
  ```text
  @frontend-design redesign the dashboard landing page with a modern dark theme
  ```

<a id="skill-modern-web-guidance"></a>
#### `modern-web-guidance` — Modern Web & CSS Standards Guide
- **Source Folder:** [modern-web-guidance](../config/skills/modern-web-guidance)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Provides cutting-edge standards for HTML, CSS, and modern browser APIs (dialogs, popovers, view transitions, container queries, :has selectors).
- **When to Use:** When building or styling websites and you want modern, accessible, zero-dependency CSS patterns rather than outdated hacks.
- **Example Prompt:**
  ```text
  @modern-web-guidance style this modal dialog using native HTML dialog and modern CSS
  ```

<a id="skill-web-artifacts-builder"></a>
#### `web-artifacts-builder` — Interactive Single-File Web Widget Builder
- **Source Folder:** [web-artifacts-builder](../config/skills/web-artifacts-builder)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Builds standalone, self-contained single-page HTML/JS applications, calculators, visualizers, and interactive prototypes that run directly in any browser.
- **When to Use:** When you need a quick, clickable web tool, interactive prototype, or simulation in a single HTML file.
- **Example Prompt:**
  ```text
  @web-artifacts-builder build an interactive mortgage payment calculator in a single html file
  ```

<a id="skill-web-design-guidelines"></a>
#### `web-design-guidelines` — Web UI Best Practices & Accessibility Auditor
- **Source Folder:** [web-design-guidelines](../config/skills/web-design-guidelines)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Audits website code against official Web Interface Guidelines, checking accessibility (contrast, keyboard focus, screen readers) and UX design standards.
- **When to Use:** When reviewing frontend code to ensure it meets accessibility standards and best UX design practices.
- **Example Prompt:**
  ```text
  @web-design-guidelines audit index.html for accessibility and UI flaws
  ```

---

<a id="software-architecture-coding-refactoring"></a>
## 3. Software Architecture, Coding & Refactoring

*Engineering principles, minimalist architectures, TypeScript practices, and code cleaners.*

### 🧭 Which One Should I Pick? (Decision Guide)

| If your goal is... | Choose this skill | Copy-Paste Example Prompt |
| :--- | :--- | :--- |
| Just opened an unfamiliar repo and need an architecture guide and entry points? | [`codebase-onboarding`](#skill-codebase-onboarding) | `@codebase-onboarding explain this repository` |
| Designing clean module boundaries and deep classes to avoid spaghetti code? | [`codebase-design`](#skill-codebase-design) | `@codebase-design design the auth module` |
| General principles to simplify code, remove bloat, and fix root causes? | [`engineering-principles`](#skill-engineering-principles) | `@engineering-principles debloat this module` |
| Want the simplest, zero-dependency, standard-library-first solution (YAGNI)? | [`ponytail`](#skill-ponytail) | `@ponytail implement a file watcher with zero dependencies` |
| Want to scan the codebase for all shortcut comments and build a tech debt ledger? | [`ponytail-debt`](#skill-ponytail-debt) | `@ponytail-debt scan for tech debt` |
| Code written by AI feels repetitive, bloated, or has robot boilerplate? | [`deslop`](#skill-deslop) | `@deslop clean up this controller file` |
| Code is cluttered with obvious, useless comments like '// increment i'? | [`no-comments`](#skill-no-comments) | `@no-comments remove noisy comments` |
| Writing TypeScript and want strict type safety, discriminated unions, and zero 'any'? | [`typescript-best-practices`](#skill-typescript-best-practices) | `@typescript-best-practices type this API` |
| Have API JSON or database tables and need TypeScript interfaces or Zod schemas? | [`schema-to-type`](#skill-schema-to-type) | `@schema-to-type generate types for this JSON` |
| Using weak or free models and need fast, token-efficient, low-context edits? | [`chisle`](#skill-chisle) | `@chisle refactor this script with minimal context` |

### Detailed Breakdown of Skills in Software Architecture, Coding & Refactoring

<a id="skill-chisle"></a>
#### `chisle` — High-Efficiency Minimalist Dev Mode
- **Source Folder:** [chisle](../config/skills/chisle)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** A hyper-efficient, minimal-overhead development and audit mode designed to execute changes cleanly with the least tokens possible.
- **When to Use:** When working with low-context or free models and you need focused, fast edits without conversational fluff.
- **Example Prompt:**
  ```text
  @chisle refactor this script with minimal context usage
  ```

<a id="skill-codebase-design"></a>
#### `codebase-design` — Deep Module & Clean Architecture Designer
- **Source Folder:** [codebase-design](../config/skills/codebase-design)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Guides the design of deep classes and modules (simple public interfaces hiding powerful internal complexity) based on clean architecture principles.
- **When to Use:** When refactoring messy spaghetti code or designing a new service to prevent tight coupling and high cognitive load.
- **Example Prompt:**
  ```text
  @codebase-design design a clean, decoupled service architecture for user authentication
  ```

<a id="skill-codebase-onboarding"></a>
#### `codebase-onboarding` — Codebase Architecture & Onboarding Guide
- **Source Folder:** [codebase-onboarding](../config/skills/codebase-onboarding)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Scans an unfamiliar codebase, maps its architecture, entry points, data flows, and key abstractions, and writes a clear developer onboarding guide.
- **When to Use:** When you first open a new repository and want a fast, high-level map of how everything connects and where to start.
- **Example Prompt:**
  ```text
  @codebase-onboarding analyze this repo and explain the architecture and key components
  ```

<a id="skill-deslop"></a>
#### `deslop` — AI Code Slop & Boilerplate Cleaner
- **Source Folder:** [deslop](../config/skills/deslop)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Cleans up repetitive, overly verbose, or hallucinated AI boilerplate, restoring idiomatic patterns and concise, clean coding style.
- **When to Use:** When code written by AI models feels bloated, repetitive, or cluttered with unnecessary defensive checks.
- **Example Prompt:**
  ```text
  @deslop clean up this controller file and remove AI-generated boilerplate
  ```

<a id="skill-engineering-principles"></a>
#### `engineering-principles` — Clean, Debloated Code Engineering Principles
- **Source Folder:** [engineering-principles](../config/skills/engineering-principles)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Enforces pragmatic software craftsmanship: subtract unnecessary code before adding, fix root causes, avoid over-engineering, and keep codebase lean.
- **When to Use:** When reviewing code for bloat, unnecessary abstractions, or overly complex designs.
- **Example Prompt:**
  ```text
  @engineering-principles simplify this module and remove unnecessary boilerplate
  ```

<a id="skill-no-comments"></a>
#### `no-comments` — Useless Comment Remover & Clean Code Polisher
- **Source Folder:** [no-comments](../config/skills/no-comments)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Finds and deletes redundant, obvious, or noisy comments that state what code clearly does, keeping only indispensable architectural explanations.
- **When to Use:** When code is polluted with comments like '// increment i' or redundant docstrings that obscure the actual logic.
- **Example Prompt:**
  ```text
  @no-comments strip obvious comments and make the code self-documenting
  ```

<a id="skill-ponytail"></a>
#### `ponytail` — Radical Simplicity & YAGNI Architecture
- **Source Folder:** [ponytail](../config/skills/ponytail)
- **Upstream Repository:** [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail)
- **What It Does:** Forces the simplest, laziest working solution: standard library first, zero extra dependencies, native platform features, and one line before fifty.
- **When to Use:** When you want to stop over-engineering and implement a feature with minimal lines and zero bloated dependencies.
- **Example Prompt:**
  ```text
  @ponytail implement this file watcher with zero third-party packages
  ```

<a id="skill-ponytail-debt"></a>
#### `ponytail-debt` — Technical Debt & Shortcut Ledger
- **Source Folder:** [ponytail-debt](../config/skills/ponytail-debt)
- **Upstream Repository:** [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail)
- **What It Does:** Scans the codebase for deliberate shortcuts (e.g., `# ponytail:` comments) and compiles them into a prioritized technical debt roadmap.
- **When to Use:** When planning a cleanup sprint and you want to know all shortcuts taken across the project.
- **Example Prompt:**
  ```text
  @ponytail-debt scan the repository and build a technical debt report
  ```

<a id="skill-schema-to-type"></a>
#### `schema-to-type` — Schema to Strongly-Typed Code Generator
- **Source Folder:** [schema-to-type](../config/skills/schema-to-type)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Converts raw JSON data, OpenAPI specifications, or database schemas into type-safe code structures (TypeScript interfaces, Zod schemas, or Pydantic models).
- **When to Use:** When integrating with an external API and you need typed models matching the API's JSON responses.
- **Example Prompt:**
  ```text
  @schema-to-type generate TypeScript types and Zod schemas for this user API payload
  ```

<a id="skill-typescript-best-practices"></a>
#### `typescript-best-practices` — TypeScript Idioms & Type Safety Guide
- **Source Folder:** [typescript-best-practices](../config/skills/typescript-best-practices)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Enforces strict, idiomatic TypeScript practices: eliminating 'any', proper discriminated unions, type narrowing, and sound async error handling.
- **When to Use:** When writing or refactoring TypeScript code and you want bulletproof type safety and great autocomplete.
- **Example Prompt:**
  ```text
  @typescript-best-practices refactor these API interfaces to use discriminated unions
  ```

---

<a id="testing-verification-debugging"></a>
## 4. Testing, Verification & Debugging

*Root-cause debugging, test suites, benchmarks, and pre-completion proof enforcers.*

### 🧭 Which One Should I Pick? (Decision Guide)

| If your goal is... | Choose this skill | Copy-Paste Example Prompt |
| :--- | :--- | :--- |
| Something is broken, crashing, or throwing errors and you need the real root cause? | [`systematic-debugging`](#skill-systematic-debugging) | `@systematic-debugging debug why auth fails` |
| Need to write unit tests, mocks, fixtures, or integration test suites? | [`test-quality`](#skill-test-quality) | `@test-quality write tests for user registration` |
| Want absolute proof (running tests/linters) before accepting work is done? | [`verification-before-completion`](#skill-verification-before-completion) | `@verification-before-completion verify all tests pass` |
| Application runs slowly, has CPU spikes, or leaks memory? | [`performance-profiling`](#skill-performance-profiling) | `@performance-profiling find the latency bottleneck` |
| Running a performance benchmark and want to verify the numbers are accurate? | [`benchmark-checklist`](#skill-benchmark-checklist) | `@benchmark-checklist audit our benchmark` |
| The AI keeps making the same mistake repeatedly on this project? | [`correct`](#skill-correct) | `@correct add rules preventing this recurring bug` |

### Detailed Breakdown of Skills in Testing, Verification & Debugging

<a id="skill-benchmark-checklist"></a>
#### `benchmark-checklist` — Rigorous Benchmark & Perf Audit Checklist
- **Source Folder:** [benchmark-checklist](../config/skills/benchmark-checklist)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Vets performance measurements against systematic criteria: warm-up runs, system limits, measurement noise, and statistical significance.
- **When to Use:** When running benchmarks or comparing two implementations to make sure the speed numbers are genuine.
- **Example Prompt:**
  ```text
  @benchmark-checklist audit our latency benchmark methodology
  ```

<a id="skill-correct"></a>
#### `correct` — Repeated Mistake Prevention & Rule Guard
- **Source Folder:** [correct](../config/skills/correct)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Analyzes recurring coding or configuration errors made by AI agents in your repository and encodes preventative rules so they never happen again.
- **When to Use:** When the AI keeps making the same mistake or bad assumption on a specific project.
- **Example Prompt:**
  ```text
  @correct diagnose our recurring build failures and add guardrails against them
  ```

<a id="skill-performance-profiling"></a>
#### `performance-profiling` — Performance Profiling & Bottleneck Analyzer
- **Source Folder:** [performance-profiling](../config/skills/performance-profiling)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Diagnoses CPU hotspots, memory leaks, event loop delays, and unoptimized I/O loops using profilers and flamegraphs.
- **When to Use:** When your application runs slowly, consumes too much RAM, or suffers from high latency spikes.
- **Example Prompt:**
  ```text
  @performance-profiling find why the data parsing loop is taking 8 seconds
  ```

<a id="skill-systematic-debugging"></a>
#### `systematic-debugging` — Root-Cause Systematic Debugger
- **Source Folder:** [systematic-debugging](../config/skills/systematic-debugging)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Enforces disciplined debugging: reproduce the issue first, form testable hypotheses, isolate root cause, and verify fixes before writing code.
- **When to Use:** When an error, test failure, or unexpected bug occurs and you want to fix the real cause instead of guessing.
- **Example Prompt:**
  ```text
  @systematic-debugging investigate why the session authentication fails
  ```

<a id="skill-test-quality"></a>
#### `test-quality` — Comprehensive Test Suite & Mocking Specialist
- **Source Folder:** [test-quality](../config/skills/test-quality)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Designs and writes high-coverage unit, integration, and end-to-end tests with realistic edge cases, clean fixtures, and proper mocking.
- **When to Use:** When adding tests for an existing feature, fixing brittle tests, or improving overall test coverage.
- **Example Prompt:**
  ```text
  @test-quality write comprehensive unit and integration tests for user registration
  ```

<a id="skill-verification-before-completion"></a>
#### `verification-before-completion` — Strict Pre-Completion Proof Enforcer
- **Source Folder:** [verification-before-completion](../config/skills/verification-before-completion)
- **Upstream Repository:** [obra/superpowers](https://github.com/obra/superpowers)
- **What It Does:** Requires running tests, linters, or build commands and verifying positive output before asserting that a task is finished or working.
- **When to Use:** When you want absolute proof that everything compiles and passes tests before finishing a turn.
- **Example Prompt:**
  ```text
  @verification-before-completion run test suites and verify all checks pass
  ```

### Additional Verification & Debugging Skills (Vault: `verification-debugging/`)

| Skill | Source Folder | Upstream Repository | What It Does |
| :--- | :--- | :--- | :--- |
| <a id="skill-test-driven-development"></a>**`test-driven-development`** | [test-driven-development](../config/skills/test-driven-development) | [obra/superpowers](https://github.com/obra/superpowers) | Strict Red-Green-Refactor TDD workflow: write failing tests before production code. |
| <a id="skill-webapp-testing"></a>**`webapp-testing`** | [webapp-testing](../config/skills/webapp-testing) | [anthropics/skills](https://github.com/anthropics/skills) | Automated browser-level verification of local web apps, forms, and flows. |
| <a id="skill-playwright-best-practices"></a>**`playwright-best-practices`** | [playwright-best-practices](../config/skills/playwright-best-practices) | [currents-dev/playwright-best-practices-skill](https://github.com/currents-dev/playwright-best-practices-skill) | Flake-free Playwright E2E patterns, resilient locators, auth fixtures, and debugging. |
| <a id="skill-debugging-and-error-recovery"></a>**`debugging-and-error-recovery`** | [debugging-and-error-recovery](../config/skills/debugging-and-error-recovery) | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) | Structured error triage, minimal reproductions, and safe recovery loops. |
| <a id="skill-verification-loop"></a>**`verification-loop`** | [verification-loop](../config/skills/verification-loop) | [affaan-m/ecc](https://github.com/affaan-m/ecc) | End-to-end build, type, lint, test, security, and diff verification loop. |
| <a id="skill-debugging-strategies"></a>**`debugging-strategies`** | [debugging-strategies](../config/skills/debugging-strategies) | [wshobson/agents](https://github.com/wshobson/agents) | Binary search, bisection, log tracing, and multi-layer debugging methodologies. |
| <a id="skill-parallel-debugging"></a>**`parallel-debugging`** | [parallel-debugging](../config/skills/parallel-debugging) | [wshobson/agents](https://github.com/wshobson/agents) | Parallel hypothesis testing and isolation for complex or intermittent bugs. |
| <a id="skill-opencode-zenith-ops"></a>**`opencode-zenith-ops`** | [opencode-zenith-ops](../config/skills/opencode-zenith-ops) | OpenCode Zenith | Forensic auditing of `opencode.db` sessions & `failover.log`, Linux/Windows installer parity, `audit.py` invariants, and safe `~/.config/opencode/` deploys. |

---

<a id="code-review-auditing-security"></a>
## 5. Code Review, Auditing & Security

*Deep branch audits, OWASP security checks, impact analysis, and critical objective reviews.*

### 🧭 Which One Should I Pick? (Decision Guide)

| If your goal is... | Choose this skill | Copy-Paste Example Prompt |
| :--- | :--- | :--- |
| Standard, friendly peer code review for readability, logic, and style? | [`code-review`](#skill-code-review) | `@code-review review my branch diff` |
| Ruthless, uncompromising security & correctness audit before production? | [`thermo-nuclear-review`](#skill-thermo-nuclear-review) | `@thermo-nuclear-review audit the payment branch` |
| Ruthless audit hunting for oversized files, bloat, and messy abstractions? | [`thermo-nuclear-code-quality-review`](#skill-thermo-nuclear-code-quality-review) | `@thermo-nuclear-code-quality-review audit this module` |
| Want BOTH ruthless security AND code quality audits run in parallel? | [`thermos`](#skill-thermos) | `@thermos perform a dual audit of the PR` |
| Specifically checking for web security holes (SQL injection, XSS, auth flaws)? | [`owasp-security`](#skill-owasp-security) | `@owasp-security audit API endpoints for vulnerabilities` |
| Want to check what other files or services will break if you make a change? | [`blast-radius`](#skill-blast-radius) | `@blast-radius check the impact of changing User.id` |
| Want the AI to critically challenge your bad assumptions instead of agreeing? | [`anti-sycophancy`](#skill-anti-sycophancy) | `@anti-sycophancy critically evaluate this design` |

### Detailed Breakdown of Skills in Code Review, Auditing & Security

<a id="skill-anti-sycophancy"></a>
#### `anti-sycophancy` — Objective Critical Thinker & Truth Enforcer
- **Source Folder:** [anti-sycophancy](../config/skills/anti-sycophancy)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Forces the assistant to remain rigorously truthful, challenging flawed assumptions, false claims, and invalid logic instead of politely agreeing.
- **When to Use:** When you want an honest, unvarnished critical assessment of an idea, design, or architecture plan.
- **Example Prompt:**
  ```text
  @anti-sycophancy critically evaluate this database migration strategy
  ```

<a id="skill-blast-radius"></a>
#### `blast-radius` — Change Impact & Blast Radius Calculator
- **Source Folder:** [blast-radius](../config/skills/blast-radius)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Calculates downstream dependencies and side effects of a code change to reveal what elsewhere could break before you ship.
- **When to Use:** When modifying shared database schemas, common utilities, or core API contracts.
- **Example Prompt:**
  ```text
  @blast-radius check what parts of the app will be affected if we change User.id to UUID
  ```

<a id="skill-code-review"></a>
#### `code-review` — Two-Sided Peer Code Reviewer
- **Source Folder:** [code-review](../config/skills/code-review)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Conducts thorough code reviews examining correctness, security vulnerabilities, edge cases, maintainability, and code style.
- **When to Use:** When preparing a pull request or reviewing changes before merging into your main branch.
- **Example Prompt:**
  ```text
  @code-review review the changes between main and feature-branch
  ```

<a id="skill-owasp-security"></a>
#### `owasp-security` — OWASP Top 10 Security & Vulnerability Auditor
- **Source Folder:** [owasp-security](../config/skills/owasp-security)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Audits application code against OWASP Top 10 vulnerabilities: injection, broken authentication, sensitive data exposure, and security misconfigurations.
- **When to Use:** When writing security-sensitive code (auth, payment, sessions, APIs) or doing a security hardening sweep.
- **Example Prompt:**
  ```text
  @owasp-security audit our API endpoints for SQL injection and auth bypass risks
  ```

<a id="skill-thermo-nuclear-code-quality-review"></a>
#### `thermo-nuclear-code-quality-review` — Extreme Maintainability & Abstraction Review
- **Source Folder:** [thermo-nuclear-code-quality-review](../config/skills/thermo-nuclear-code-quality-review)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** A ruthless code maintainability review hunting down oversized files, abstraction sprawl, god objects, and unneeded complexity.
- **When to Use:** When reviewing code for long-term health and architectural cleanliness before it becomes tech debt.
- **Example Prompt:**
  ```text
  @thermo-nuclear-code-quality-review audit this new backend module
  ```

<a id="skill-thermo-nuclear-review"></a>
#### `thermo-nuclear-review` — Deep Security & Correctness Branch Auditor
- **Source Folder:** [thermo-nuclear-review](../config/skills/thermo-nuclear-review)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** An exhaustive, uncompromising audit of git branch diffs looking for hidden race conditions, auth bypasses, resource leaks, and data hazards.
- **When to Use:** When reviewing mission-critical code changes where security or stability failures are unacceptable.
- **Example Prompt:**
  ```text
  @thermo-nuclear-review audit our payment processing branch before deployment
  ```

<a id="skill-thermos"></a>
#### `thermos` — Dual-Auditor Parallel Security & Quality Review
- **Source Folder:** [thermos](../config/skills/thermos)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Runs both thermo-nuclear security and code-quality reviews in parallel, synthesizing their findings into a single prioritized report.
- **When to Use:** When you want the ultimate, all-angles review of a major feature branch in one pass.
- **Example Prompt:**
  ```text
  @thermos perform a comprehensive audit of the latest pull request
  ```

---

<a id="git-devops-containers-deployment"></a>
## 6. Git, DevOps, Containers & Deployment

*Git workflows, merge conflict resolutions, Docker optimization, and CI/CD pipelines.*

### 🧭 Which One Should I Pick? (Decision Guide)

| If your goal is... | Choose this skill | Copy-Paste Example Prompt |
| :--- | :--- | :--- |
| Organizing git commits, conventional commits, and clean PR histories? | [`git-workflow`](#skill-git-workflow) | `@git-workflow organize our staged commits` |
| Stuck in a nasty merge conflict, rebase collision, or detached HEAD? | [`git-conflict-resolver`](#skill-git-conflict-resolver) | `@git-conflict-resolver resolve merge conflicts in app.ts` |
| Want to work on another branch in parallel without stashing or switching directories? | [`using-git-worktrees`](#skill-using-git-worktrees) | `@using-git-worktrees create a worktree for bugfix` |
| Creating or shrinking Dockerfiles, multi-stage builds, or compose setups? | [`docker-infra`](#skill-docker-infra) | `@docker-infra optimize our Dockerfile` |
| Setting up GitHub Actions, CI/CD pipelines, or automated deployment scripts? | [`deployment-patterns`](#skill-deployment-patterns) | `@deployment-patterns create a CI pipeline` |
| Ready to bump SemVer, generate a changelog, and tag a software release? | [`publishing-release`](#skill-publishing-release) | `@publishing-release prepare a v1.2.0 release` |
| Auditing an app for production readiness (rate limits, timeouts, crash recovery)? | [`production-hardening`](#skill-production-hardening) | `@production-hardening audit this service` |

### Detailed Breakdown of Skills in Git, DevOps, Containers & Deployment

<a id="skill-deployment-patterns"></a>
#### `deployment-patterns` — CI/CD Pipelines & Deployment Architectures
- **Source Folder:** [deployment-patterns](../config/skills/deployment-patterns)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Configures end-to-end deployment workflows: GitHub Actions, automated testing pipelines, Docker publishing, and blue/green deployments.
- **When to Use:** When setting up continuous integration/continuous deployment (CI/CD) pipelines from scratch.
- **Example Prompt:**
  ```text
  @deployment-patterns create a GitHub Actions workflow that tests and builds our app
  ```

<a id="skill-docker-infra"></a>
#### `docker-infra` — Docker, Compose & Container Infrastructure
- **Source Folder:** [docker-infra](../config/skills/docker-infra)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Creates and optimizes production-ready Dockerfiles, multi-stage builds, docker-compose.yml files, and health checks with minimal image size.
- **When to Use:** When containerizing a new application, reducing huge image sizes, or configuring local development compose setups.
- **Example Prompt:**
  ```text
  @docker-infra write a multi-stage Dockerfile and docker-compose.yml for this FastAPI app
  ```

<a id="skill-git-conflict-resolver"></a>
#### `git-conflict-resolver` — Git Merge Conflict & Rebase Resolver
- **Source Folder:** [git-conflict-resolver](../config/skills/git-conflict-resolver)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Resolves complex git merge conflicts, rebase collisions, and detached HEAD states systematically without losing code changes.
- **When to Use:** When git rebase or merge runs into gnarly file conflicts with lots of overlapping changes.
- **Example Prompt:**
  ```text
  @git-conflict-resolver resolve the merge conflict in src/app.ts
  ```

<a id="skill-git-workflow"></a>
#### `git-workflow` — Git Branching, Commit Conventions & PRs
- **Source Folder:** [git-workflow](../config/skills/git-workflow)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Guides clean Git practices: conventional commit messages, feature branch workflows, PR templates, and maintaining clean git history.
- **When to Use:** When organizing git commits, setting up git branching workflows, or preparing a clean PR history.
- **Example Prompt:**
  ```text
  @git-workflow organize our staged commits into conventional commit format
  ```

<a id="skill-production-hardening"></a>
#### `production-hardening` — Production Readiness & Hardening Audit
- **Source Folder:** [production-hardening](../config/skills/production-hardening)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Audits applications before production launch: configuring crash recovery, rate limiting, secure HTTP headers, timeouts, and error handling.
- **When to Use:** When taking a prototype to real production traffic and ensuring it won't crash or leak sensitive data.
- **Example Prompt:**
  ```text
  @production-hardening audit this web service for production readiness
  ```

<a id="skill-publishing-release"></a>
#### `publishing-release` — Software Release & Publishing Checklist
- **Source Folder:** [publishing-release](../config/skills/publishing-release)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Automates the release process: version bumping (SemVer), changelog generation from git commits, git tagging, and package publishing.
- **When to Use:** When your code is tested and ready to release as a new version or package.
- **Example Prompt:**
  ```text
  @publishing-release prepare a v1.2.0 release with a generated changelog
  ```

<a id="skill-using-git-worktrees"></a>
#### `using-git-worktrees` — Git Worktrees Parallel Branch Manager
- **Source Folder:** [using-git-worktrees](../config/skills/using-git-worktrees)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Sets up and manages Git worktrees to work on multiple branches simultaneously in isolated directories without stashing or switching branches.
- **When to Use:** When you need to review a bug fix or test a branch without interrupting your active working directory.
- **Most Commonly Used Commands:**
  ```bash
  git worktree add ../<branch-name> <branch>  # Create an isolated workspace directory
  git worktree list                           # View all active worktrees and checked out branches
  git worktree remove ../<branch-name>        # Safely remove worktree after merge
  ```
- **Example Prompt:**
  ```text
  @using-git-worktrees create an isolated worktree for bugfix-auth
  ```

---

<a id="database-backend-cloud"></a>
## 7. Database, Backend & Cloud

*Safe migrations, high-performance SQL, query tuning, and Supabase integrations.*

### 🧭 Which One Should I Pick? (Decision Guide)

| If your goal is... | Choose this skill | Copy-Paste Example Prompt |
| :--- | :--- | :--- |
| Modifying database tables with zero downtime, defaults, and rollbacks? | [`database-migrations`](#skill-database-migrations) | `@database-migrations add a column safely` |
| Writing complex, high-performance SQL queries (joins, window functions, CTEs)? | [`data-sql-queries`](#skill-data-sql-queries) | `@data-sql-queries write a user cohort query` |
| An existing database query is running slow and needs EXPLAIN ANALYZE tuning? | [`data-write-query`](#skill-data-write-query) | `@data-write-query optimize this query` |
| Building with Supabase (Auth, Row-Level Security, Edge Functions, Realtime)? | [`supabase`](#skill-supabase) | `@supabase configure RLS policies for notes` |

### Detailed Breakdown of Skills in Database, Backend & Cloud

<a id="skill-data-sql-queries"></a>
#### `data-sql-queries` — Multi-Dialect SQL Query Specialist
- **Source Folder:** [data-sql-queries](../config/skills/data-sql-queries)
- **Upstream Repository:** [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)
- **What It Does:** Writes accurate, high-performance SQL queries across major database engines (PostgreSQL, MySQL, SQLite, Snowflake, BigQuery, DuckDB).
- **When to Use:** When writing complex joins, window functions, CTEs, or aggregations for reports and backend queries.
- **Example Prompt:**
  ```text
  @data-sql-queries write a PostgreSQL query calculating 30-day user retention cohorts
  ```

<a id="skill-data-write-query"></a>
#### `data-write-query` — SQL Query Optimization & Performance Tuning
- **Source Folder:** [data-write-query](../config/skills/data-write-query)
- **Upstream Repository:** [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)
- **What It Does:** Diagnoses slow SQL queries using query execution plans (EXPLAIN ANALYZE), missing indexes, and query restructuring.
- **When to Use:** When a database query takes too long to run and needs to be optimized for low latency.
- **Example Prompt:**
  ```text
  @data-write-query optimize this slow orders report query
  ```

<a id="skill-database-migrations"></a>
#### `database-migrations` — Safe Database Schema Migrations
- **Source Folder:** [database-migrations](../config/skills/database-migrations)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Designs safe, non-locking database migrations with zero downtime, proper rollback scripts, column defaults, and index creation.
- **When to Use:** When altering production database tables, adding foreign keys, or altering large tables without downtime.
- **Example Prompt:**
  ```text
  @database-migrations create a zero-downtime migration for adding email_verified to users table
  ```

<a id="skill-supabase"></a>
#### `supabase` — Supabase Backend & Database Platform
- **Source Folder:** [supabase](../config/skills/supabase)
- **Upstream Repository:** [supabase/cli](https://github.com/supabase/cli)
- **What It Does:** Comprehensive guide for Supabase: PostgreSQL database, Auth, Row-Level Security (RLS) policies, Realtime, Storage, and Edge Functions.
- **When to Use:** When building apps with Supabase, setting up RLS policies, configuring Auth, or debugging Supabase client libraries.
- **Most Commonly Used Commands:**
  ```bash
  supabase db diff                         # Inspect uncommitted declarative schema changes
  supabase migration new <name>            # Scaffold a new SQL migration file
  supabase gen types typescript --local    # Generate TypeScript types from local database
  supabase functions serve <name>          # Test a Supabase Edge Function locally
  ```
- **Example Prompt:**
  ```text
  @supabase configure Row-Level Security policies for our multi-tenant notes table
  ```

---

<a id="data-science-analytics-visualizations"></a>
## 8. Data Science, Analytics & Visualizations

*Exploratory data analysis, statistics, A/B testing, dashboards, machine learning, and plotting.*

### 🧭 Which One Should I Pick? (Decision Guide)

| If your goal is... | Choose this skill | Copy-Paste Example Prompt |
| :--- | :--- | :--- |
| Have a dataset and need answers to business and trend questions? | [`data-analyze`](#skill-data-analyze) | `@data-analyze analyze customer_churn.csv` |
| Just received a new dataset and want to explore nulls, shapes, and distributions? | [`data-explore-data`](#skill-data-explore-data) | `@data-explore-data profile sales_data.csv` |
| Need formal statistical hypothesis tests, regressions, ANOVA, or p-values? | [`data-statistical-analysis`](#skill-data-statistical-analysis) | `@data-statistical-analysis test significance` |
| Designing an A/B test or calculating statistical power and sample size? | [`experiment-and-inference`](#skill-experiment-and-inference) | `@experiment-and-inference calculate sample size` |
| Auditing a data report for math bugs, calculation errors, or bias before presenting? | [`data-validate-data`](#skill-data-validate-data) | `@data-validate-data QA our segmentation findings` |
| Creating publication-ready charts in Python (Matplotlib, Seaborn, Plotly)? | [`data-visualization`](#skill-data-visualization) | `@data-visualization plot revenue trends` |
| Need a quick visual chart generated fast with minimal code? | [`data-create-viz`](#skill-data-create-viz) | `@data-create-viz generate a histogram` |
| Building a standalone interactive HTML dashboard with charts and filters? | [`data-build-dashboard`](#skill-data-build-dashboard) | `@data-build-dashboard build an interactive dashboard` |
| Training machine learning models (classification/regression with Scikit-Learn/XGBoost)? | [`ml-workflow`](#skill-ml-workflow) | `@ml-workflow train a churn prediction model` |
| Building an end-to-end data analytics project to showcase in a portfolio? | [`portfolio-project-builder`](#skill-portfolio-project-builder) | `@portfolio-project-builder build a portfolio project` |
| Want an interactive teacher to explain data science or math concepts simply? | [`data-science-tutor`](#skill-data-science-tutor) | `@data-science-tutor explain gradient descent` |
| Documenting company data definitions, warehouse rules, and tribal knowledge? | [`data-context-extractor`](#skill-data-context-extractor) | `@data-context-extractor document metric definitions` |

### Detailed Breakdown of Skills in Data Science, Analytics & Visualizations

<a id="skill-data-analyze"></a>
#### `data-analyze` — End-to-End Data Analysis Specialist
- **Source Folder:** [data-analyze](../config/skills/data-analyze)
- **Upstream Repository:** [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)
- **What It Does:** Conducts complete data analyses from raw CSV/database records: data cleaning, summarization, trend detection, and answering business questions.
- **When to Use:** When you have a dataset and need actionable answers, business summaries, or pattern discoveries.
- **Example Prompt:**
  ```text
  @data-analyze analyze customer_churn.csv and identify the top drivers of churn
  ```

<a id="skill-data-build-dashboard"></a>
#### `data-build-dashboard` — Interactive HTML Analytics Dashboard
- **Source Folder:** [data-build-dashboard](../config/skills/data-build-dashboard)
- **Upstream Repository:** [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)
- **What It Does:** Builds interactive, self-contained HTML dashboards containing charts, date range filters, KPI cards, and sortable data tables.
- **When to Use:** When you want to deliver an interactive reporting tool to stakeholders that runs without requiring a backend server.
- **Example Prompt:**
  ```text
  @data-build-dashboard build an interactive sales dashboard from monthly_sales.csv
  ```

<a id="skill-data-context-extractor"></a>
#### `data-context-extractor` — Domain Knowledge & Warehouse Context Extractor
- **Source Folder:** [data-context-extractor](../config/skills/data-context-extractor)
- **Upstream Repository:** [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)
- **What It Does:** Extracts organizational tribal knowledge, table definitions, and business logic from analysts into a reusable domain skill.
- **When to Use:** When documenting data warehouse schemas and metric calculation rules for a company or project.
- **Example Prompt:**
  ```text
  @data-context-extractor document our company data warehouse business definitions
  ```

<a id="skill-data-create-viz"></a>
#### `data-create-viz` — Fast Python Visual Chart Generator
- **Source Folder:** [data-create-viz](../config/skills/data-create-viz)
- **Upstream Repository:** [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)
- **What It Does:** Quickly generates focused charts and plots for data exploration and reporting with minimal code.
- **When to Use:** When you want a quick visual representation of a table or series without manual plotting setup.
- **Example Prompt:**
  ```text
  @data-create-viz generate a histogram of user session durations
  ```

<a id="skill-data-explore-data"></a>
#### `data-explore-data` — Exploratory Data Analysis (EDA) & Profiling
- **Source Folder:** [data-explore-data](../config/skills/data-explore-data)
- **Upstream Repository:** [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)
- **What It Does:** Profiles raw datasets to inspect shapes, null values, distributions, anomalies, data types, and correlation structures.
- **When to Use:** When you receive a new dataset and want to understand what is inside before starting any modeling or reporting.
- **Example Prompt:**
  ```text
  @data-explore-data profile sales_data.csv and summarize missing values and distributions
  ```

<a id="skill-data-science-tutor"></a>
#### `data-science-tutor` — Personal Data Science & Statistics Tutor
- **Source Folder:** [data-science-tutor](../config/skills/data-science-tutor)
- **Upstream Repository:** [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)
- **What It Does:** An interactive tutor that explains machine learning, math, and data science concepts in simple, intuitive terms with practical examples.
- **When to Use:** When learning a complex statistical or machine learning concept and you want plain-English explanations.
- **Example Prompt:**
  ```text
  @data-science-tutor explain how gradient descent works in simple terms
  ```

<a id="skill-data-statistical-analysis"></a>
#### `data-statistical-analysis` — Rigorous Statistical Analysis & Testing
- **Source Folder:** [data-statistical-analysis](../config/skills/data-statistical-analysis)
- **Upstream Repository:** [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)
- **What It Does:** Applies classical and modern statistical methods: hypothesis testing (t-tests, chi-square), ANOVA, regression models, and confidence intervals.
- **When to Use:** When you need to mathematically prove whether differences in data are statistically significant.
- **Example Prompt:**
  ```text
  @data-statistical-analysis test if conversion rates between version A and B are statistically significant
  ```

<a id="skill-data-validate-data"></a>
#### `data-validate-data` — Data Analysis QA & Bias Check
- **Source Folder:** [data-validate-data](../config/skills/data-validate-data)
- **Upstream Repository:** [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)
- **What It Does:** Audits data conclusions and methodologies before sharing: checks for sampling bias, survivorship bias, metric calculation errors, and outliers.
- **When to Use:** When you want to verify that an analysis or executive report is mathematically sound and error-free.
- **Example Prompt:**
  ```text
  @data-validate-data QA our customer segmentation findings before the executive meeting
  ```

<a id="skill-data-visualization"></a>
#### `data-visualization` — Data Visualization Expert (Matplotlib, Seaborn, Plotly)
- **Source Folder:** [data-visualization](../config/skills/data-visualization)
- **Upstream Repository:** [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)
- **What It Does:** Builds clear, publication-ready charts and graphs in Python with proper labels, legible axes, clean color scales, and high DPI.
- **When to Use:** When creating charts for reports, articles, or presentations using Python.
- **Example Prompt:**
  ```text
  @data-visualization plot monthly revenue growth using Seaborn with a clean theme
  ```

<a id="skill-experiment-and-inference"></a>
#### `experiment-and-inference` — A/B Testing & Causal Inference Design
- **Source Folder:** [experiment-and-inference](../config/skills/experiment-and-inference)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Designs controlled experiments and A/B tests: sample size calculations, power analysis, randomization, and causal effect estimation.
- **When to Use:** When designing an experiment or interpreting A/B test results without falling for statistical traps.
- **Example Prompt:**
  ```text
  @experiment-and-inference calculate the sample size required for a 5% detectable lift
  ```

<a id="skill-ml-workflow"></a>
#### `ml-workflow` — Machine Learning Pipeline (Scikit-Learn / XGBoost)
- **Source Folder:** [ml-workflow](../config/skills/ml-workflow)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Guides sound machine learning workflows: feature engineering, train/validation/test splits, cross-validation, hyperparameter tuning, and metric evaluation.
- **When to Use:** When building predictive models (classification, regression) without data leakage.
- **Example Prompt:**
  ```text
  @ml-workflow train an XGBoost model predicting customer churn with cross-validation
  ```

<a id="skill-portfolio-project-builder"></a>
#### `portfolio-project-builder` — Data Analyst Portfolio Project Builder
- **Source Folder:** [portfolio-project-builder](../config/skills/portfolio-project-builder)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Helps build end-to-end, interview-ready data science and analytics portfolio projects with clean code, READMEs, and executive summaries.
- **When to Use:** When assembling showcase projects for job applications, resumes, or public GitHub portfolios.
- **Example Prompt:**
  ```text
  @portfolio-project-builder outline a portfolio project analyzing public bike share data
  ```

---

<a id="web-research-academic-document-intelligence"></a>
## 9. Web Research, Academic & Document Intelligence

*Web queries, deep research dossiers, academic paper pipelines, and photo geolocation.*

### 🧭 Which One Should I Pick? (Decision Guide)

| If your goal is... | Choose this skill | Copy-Paste Example Prompt |
| :--- | :--- | :--- |
| Quick web search for facts, library docs, or competitor comparisons? | [`web-research`](#skill-web-research) | `@web-research compare Supabase vs Firebase` |
| Comprehensive multi-source topic research creating an exhaustive dossier? | [`deep-research`](#skill-deep-research) | `@deep-research research local LLM quantization` |
| Drafting, formatting, or revising an academic journal paper or literature review? | [`academic-paper`](#skill-academic-paper) | `@academic-paper draft the literature review` |
| Simulating a harsh 5-seat peer review panel to critique your paper draft? | [`academic-paper-reviewer`](#skill-academic-paper-reviewer) | `@academic-paper-reviewer simulate a review of draft.pdf` |
| Full academic research lifecycle (research -> draft -> review -> revise -> publish)? | [`academic-pipeline`](#skill-academic-pipeline) | `@academic-pipeline coordinate the paper workflow` |
| Screening paper abstracts against inclusion/exclusion criteria for systematic reviews? | [`sr-screener`](#skill-sr-screener) | `@sr-screener screen these 50 paper abstracts` |
| Finding where or at what time of day a photo was taken? | [`geo-sleuth`](#skill-geo-sleuth) | `@geo-sleuth identify the location of photo.jpg` |
| Fetching current, up-to-date documentation for modern libraries and frameworks? | [`documentation-lookup`](#skill-documentation-lookup) | `@documentation-lookup check Next.js 15 caching API` |

### Detailed Breakdown of Skills in Web Research, Academic & Document Intelligence

<a id="skill-academic-paper"></a>
#### `academic-paper` — 12-Agent Academic Paper Writing Pipeline
- **Source Folder:** [academic-paper](../config/skills/academic-paper)
- **Upstream Repository:** [Imbad0202/academic-research-skills](https://github.com/Imbad0202/academic-research-skills)
- **What It Does:** Full academic manuscript writing assistant supporting 11 modes (literature reviews, outlines, drafts, citations, LaTeX/Pandoc formatting).
- **When to Use:** When writing or formatting academic papers, journal submissions, or conference responses.
- **Most Commonly Used Modes:**
  ```text
  academic-paper full                      # Run complete 12-agent research and writing pipeline
  academic-paper plan                      # Deconstruct research questions into paper outline
  academic-paper draft <section>           # Deep-dive draft for a specific section (e.g. Methodology)
  academic-paper review                    # Multi-perspective peer review simulation
  ```
- **Example Prompt:**
  ```text
  @academic-paper draft the literature review section for our graph neural network paper
  ```

<a id="skill-academic-paper-reviewer"></a>
#### `academic-paper-reviewer` — Multi-Perspective Peer Review Simulator
- **Source Folder:** [academic-paper-reviewer](../config/skills/academic-paper-reviewer)
- **Upstream Repository:** [Imbad0202/academic-research-skills](https://github.com/Imbad0202/academic-research-skills)
- **What It Does:** Simulates a rigorous 5-seat journal peer review panel (Journal-Fit Reviewer + 3 domain experts + Devil's Advocate) providing actionable critiques.
- **When to Use:** When you want harsh, realistic feedback on an academic paper draft before submitting to a real journal or conference.
- **Example Prompt:**
  ```text
  @academic-paper-reviewer simulate a peer review of draft.pdf
  ```

<a id="skill-academic-pipeline"></a>
#### `academic-pipeline` — End-to-End Academic Research Pipeline
- **Source Folder:** [academic-pipeline](../config/skills/academic-pipeline)
- **Upstream Repository:** [Imbad0202/academic-research-skills](https://github.com/Imbad0202/academic-research-skills)
- **What It Does:** Orchestrates the entire academic journey: literature search, paper drafting, integrity/citation checks, peer review simulation, and revision.
- **When to Use:** When embarking on an end-to-end research paper project from initial idea to final submission-ready PDF.
- **Example Prompt:**
  ```text
  @academic-pipeline coordinate researching, writing, and reviewing our research topic
  ```

<a id="skill-deep-research"></a>
#### `deep-research` — Deep Topic Research & Multi-Source Synthesis
- **Source Folder:** [deep-research](../config/skills/deep-research)
- **Upstream Repository:** [Imbad0202/academic-research-skills](https://github.com/Imbad0202/academic-research-skills)
- **What It Does:** Executes thorough, exhaustive research on complex topics, cross-referencing multiple authoritative sources to produce a structured dossier.
- **When to Use:** When preparing a comprehensive research brief, market analysis, or deep technical investigation.
- **Example Prompt:**
  ```text
  @deep-research research state-of-the-art methods in local LLM quantization
  ```

<a id="skill-documentation-lookup"></a>
#### `documentation-lookup` — Up-to-Date Official Documentation Lookup
- **Source Folder:** [documentation-lookup](../config/skills/documentation-lookup)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Fetches current, up-to-date documentation for libraries, frameworks, and APIs directly instead of relying on outdated training memory.
- **When to Use:** When using new library versions, recently changed APIs, or SDKs that change frequently.
- **Example Prompt:**
  ```text
  @documentation-lookup check the latest Next.js 15 App Router caching API
  ```

<a id="skill-geo-sleuth"></a>
#### `geo-sleuth` — Photo Geolocation & Chronolocation Sleuth
- **Source Folder:** [geo-sleuth](../config/skills/geo-sleuth)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Geolocates or chronolocates photos using tool-verified evidence: camera metadata (EXIF), landmarks, sun shadow math, street view, and OCR signs.
- **When to Use:** When you have a photo and want to pinpoint where or at what time of day it was taken.
- **Example Prompt:**
  ```text
  @geo-sleuth identify the location of this photo photo.jpg
  ```

<a id="skill-sr-screener"></a>
#### `sr-screener` — Systematic & Scoping Review Study Screener
- **Source Folder:** [sr-screener](../config/skills/sr-screener)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Screen scientific studies and papers against strict inclusion/exclusion criteria according to PRISMA protocols for systematic reviews.
- **When to Use:** When conducting medical, clinical, or scientific systematic literature reviews.
- **Example Prompt:**
  ```text
  @sr-screener screen these 50 paper abstracts against our inclusion criteria
  ```

<a id="skill-web-research"></a>
#### `web-research` — Fast Web Research & Information Gathering
- **Source Folder:** [web-research](../config/skills/web-research)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Searches the web across multiple sources, extracts key facts, and compiles concise, cited summaries with direct source URLs.
- **When to Use:** When you need to look up current documentation, pricing, release notes, or factual answers from the internet.
- **Example Prompt:**
  ```text
  @web-research find the latest pricing and features of Supabase vs Firebase
  ```

---

<a id="autonomous-multi-agent-orchestration"></a>
## 10. Autonomous Multi-Agent & Orchestration

*Lifecycle planning, subagent task execution, prompt sharpening, and structured ideation.*

### 🧭 Which One Should I Pick? (Decision Guide)

| If your goal is... | Choose this skill | Copy-Paste Example Prompt |
| :--- | :--- | :--- |
| Routing a project across lifecycle stages (planning, coding, testing, release)? | [`agentskills`](#skill-agentskills) | `@agentskills route this feature across SDLC` |
| Breaking a complex plan into tasks executed by focused subagents? | [`subagent-driven-development`](#skill-subagent-driven-development) | `@subagent-driven-development execute PLAN.md` |
| Running a multi-agent swarm via the local Ruflo CLI? | [`ruflo`](#skill-ruflo) | `@ruflo coordinate a multi-agent review` |
| Running automated evaluation benchmarks via the REA CLI? | [`rea`](#skill-rea) | `@rea run evaluation benchmarks` |
| Drafting a comprehensive implementation plan before touching code? | [`plans`](#skill-plans) | `/plan design a rate limiter for our API` |
| Taking a vague prompt and sharpening it into a deep, precise specification? | [`sharpen`](#skill-sharpen) | `@sharpen turn my rough idea into a spec` |
| Exploring multiple technical approaches and tradeoffs before deciding? | [`brainstorming`](#skill-brainstorming) | `@brainstorming explore caching strategies` |

### Detailed Breakdown of Skills in Autonomous Multi-Agent & Orchestration

<a id="skill-agentskills"></a>
#### `agentskills` — Universal Software Lifecycle (SDLC) Router
- **Source Folder:** [agentskills](../config/skills/agentskills)
- **Upstream Repository:** [agentskills/agentskills](https://github.com/agentskills/agentskills)
- **What It Does:** Orchestrates the software development lifecycle: detects whether you are Planning, Coding, Testing, or Releasing and applies the right disciplined workflow.
- **When to Use:** When managing complex software projects across multiple stages.
- **Example Prompt:**
  ```text
  @agentskills route this new feature through planning, coding, and verification
  ```

<a id="skill-brainstorming"></a>
#### `brainstorming` — Structured Design Ideation & Tradeoff Explorer
- **Source Folder:** [brainstorming](../config/skills/brainstorming)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Facilitates structured brainstorming: explores multiple technical approaches, weighs pros and cons, and clarifies requirements before deciding.
- **When to Use:** When exploring alternative architectural patterns or feature designs before committing to code.
- **Example Prompt:**
  ```text
  @brainstorming explore options for caching database queries
  ```

<a id="skill-plans"></a>
#### `plans` — Detailed Implementation Plan Creator
- **Source Folder:** [plans](../config/skills/plans)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Drafts structured, phased implementation plans before writing any code: outlines architectural decisions, risks, steps, and verification criteria.
- **When to Use:** When starting a non-trivial project or complex refactor and you want to align on the blueprint first.
- **Example Prompt:**
  ```text
  /plan design and implement a token-bucket rate limiter for our API
  ```

<a id="skill-rea"></a>
#### `rea` — REA Evaluation & Verification Engine
- **Source Folder:** [rea](../config/skills/rea)
- **Upstream Repository:** [rea-agent/rea](https://github.com/rea-agent/rea)
- **What It Does:** Runs automated evaluations, test suites, and capability verification benchmarks via the REA CLI tool.
- **When to Use:** When benchmarking agent performance or evaluating system metrics.
- **Example Prompt:**
  ```text
  @rea run evaluation benchmarks on our current setup
  ```

<a id="skill-ruflo"></a>
#### `ruflo` — Ruflo Multi-Agent Swarm Orchestrator
- **Source Folder:** [ruflo](../config/skills/ruflo)
- **Upstream Repository:** [ruvnet/ruflo](https://github.com/ruvnet/ruflo)
- **What It Does:** Invokes the Ruflo multi-agent CLI system to coordinate agent teams for complex parallel tasks.
- **When to Use:** When running multi-agent swarms using the local Ruflo command-line tool.
- **Example Prompt:**
  ```text
  @ruflo coordinate a multi-agent review of the repository
  ```

<a id="skill-sharpen"></a>
#### `sharpen` — Prompt Sharpener & Task Depth Enhancer
- **Source Folder:** [sharpen](../config/skills/sharpen)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Takes vague or broad prompts and sharpens them into concrete, actionable, deeply detailed specifications with defined boundaries.
- **When to Use:** When you have a rough idea and want the AI to refine it into a crystal-clear, high-quality prompt.
- **Example Prompt:**
  ```text
  @sharpen turn my rough idea 'make a dashboard' into a detailed specification
  ```

<a id="skill-subagent-driven-development"></a>
#### `subagent-driven-development` — Subagent Task Decomposition & Execution
- **Source Folder:** [subagent-driven-development](../config/skills/subagent-driven-development)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Takes an implementation plan and executes it by dispatching focused, independent subagents for each subtask with strict verification gates.
- **When to Use:** When tackling large multi-file refactors or implementations that benefit from modular execution.
- **Example Prompt:**
  ```text
  @subagent-driven-development execute the tasks outlined in PLAN.md
  ```

---

<a id="creative-media-gaming-3d"></a>
## 11. Creative, Media, Gaming & 3D

*101 bundled skills: cross-engine game systems, genre & workflow guides, Godot 4 (core + Jolt/navigation/Terrain3D/Voxel/Effekseer specialties), Roblox, other engines, Three.js/Unity/Unreal/Minecraft, media editing (FFmpeg, line-art, algorithmic art, posters) and 3D voxel modelling. Image/video **generation** itself is a native tool, not a skill — see §3C. Grouped entries for the full bundled set are at the end of the detailed breakdown below.*

### 🧭 Which One Should I Pick? (Decision Guide)

| If your goal is... | Choose this skill | Copy-Paste Example Prompt |
| :--- | :--- | :--- |
| Editing an existing video/audio file (cut, captions, reframe, loudness, exports)? | [`ffmpeg`](#skill-ffmpeg) | `@ffmpeg cut clip.mp4 to 15 seconds and add burned-in captions` |
| Animated line-art / ink illustrations (walking people, day-night scenes) as an SVG component or video? | [`line-art-animation`](#skill-line-art-animation) | `@line-art-animation a little ink scene of a baker opening his shop at dawn` |
| Creating interactive generative art, flow fields, or math patterns with p5.js? | [`algorithmic-art`](#skill-algorithmic-art) | `@algorithmic-art build a particle flow field in p5.js` |
| Developing 2D/3D game mechanics or UI in Godot 4 with GDScript 2.0? | [`godot4-dev`](#skill-godot4-dev) | `@godot4-dev build a character controller script` |
| Particle effects made in the Effekseer editor in a Godot game? | [`godot-effekseer`](#skill-godot-effekseer) | `@godot-effekseer add a slash effect when the sword hits an enemy` |
| 3D physics, collisions, ragdolls or a character controller in Godot? | [`godot-jolt-physics`](#skill-godot-jolt-physics) | `@godot-jolt-physics my CharacterBody3D slides off slopes` |
| Enemies or NPCs that find paths in a Godot game? | [`godot-navigation-recast`](#skill-godot-navigation-recast) | `@godot-navigation-recast make enemies chase the player around obstacles` |
| A large open-world terrain in a Godot game? | [`godot-terrain3d`](#skill-godot-terrain3d) | `@godot-terrain3d add an open-world terrain with a heightmap and collision` |
| A Minecraft-like or destructible voxel world in Godot? | [`godot-voxel-tools`](#skill-godot-voxel-tools) | `@godot-voxel-tools make a Minecraft-like block world that players can dig` |
| Generating procedural 3D voxel structures and architectural math models? | [`voxel-craft-cad`](#skill-voxel-craft-cad) | `@voxel-craft-cad generate a spiral tower in voxels` |
| Calculating Minecraft survival crafting stacks (64-item math) and chest layouts? | [`mcfunction-builder`](#skill-mcfunction-builder) | `@mcfunction-builder calculate pyramid stacks` |

### Detailed Breakdown of Skills in Creative, Media, Gaming & 3D

<a id="skill-algorithmic-art"></a>
#### `algorithmic-art` — Generative & Algorithmic Art (p5.js)
- **Source Folder:** [algorithmic-art](../config/skills/algorithmic-art)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Creates interactive generative art, flow fields, particle simulations, and geometric patterns using p5.js and canvas code.
- **When to Use:** When creating creative coding projects, generative backgrounds, or interactive math visualizers.
- **Example Prompt:**
  ```text
  @algorithmic-art create an interactive flow field particle simulation in p5.js
  ```

<a id="skill-ffmpeg"></a>
#### `ffmpeg` — Local Video & Audio Editing (FFmpeg)
- **Source Folder:** [ffmpeg](../config/skills/ffmpeg)
- **Upstream Repository:** [kajisho5/ffmpeg-skill](https://github.com/kajisho5/ffmpeg-skill) (MIT)
- **What It Does:** 40+ deterministic Python scripts around local FFmpeg: cut, join, reframe/fit, speed, captions, overlays, silence removal, sync, loudness, HDR to SDR, platform exports and checks. Needs FFmpeg 6.1+ and Python 3.10+; no cloud, no pip packages.
- **When to Use:** When you already have a video or audio file and want it edited or checked. For a brand-new clip from a text prompt use `/video` (native `generate_video`).
- **How it stays reliable on small models:** run the script with `--dry-run` first (prints the exact ffmpeg command, writes nothing), then for real, then verify with `scripts/probe.py` / `scripts/verify.py`.
- **Most-used commands:**
  ```bash
  python3 ~/.config/opencode/skills/ffmpeg/scripts/probe.py clip.mp4
  python3 ~/.config/opencode/skills/ffmpeg/scripts/cut.py clip.mp4 --start 5 --duration 15 -o out.mp4 --dry-run
  python3 ~/.config/opencode/skills/ffmpeg/scripts/render.py --list-templates
  ```
- **Example Prompt:**
  ```text
  @ffmpeg cut clip.mp4 from 0:05 to 0:20 and export it for TikTok
  ```

<a id="skill-line-art-animation"></a>
#### `line-art-animation` — Animated Line-Art SVG Components
- **Source Folder:** [line-art-animation](../config/skills/line-art-animation)
- **Upstream Repository:** [JDhruv14/line-art-animation](https://github.com/JDhruv14/line-art-animation) (MIT)
- **What It Does:** Thin-pen line-art scenes in SVG + TypeScript: people and animals that walk and react with a real gait solver (planted feet, no sliding), springs for scarves and lanterns, wind from the pointer, and a day/night palette. Exports deterministic video frame by frame through headless Chrome/Brave + ffmpeg.
- **When To Use It:** an animated illustration, doodle or ink scene for a page, or a short line-art video.
- **How it stays reliable on small models:** a `?debug` mode steps time exactly, so frames can be checked one by one; `scripts/capture.ts` finds Chrome or Brave by itself.
- **Example Prompt:**
  ```text
  @line-art-animation a hand-drawn delivery rider cycling past a row of shops, as a 10 s video
  ```

<a id="skill-godot-effekseer"></a>
#### `godot-effekseer` — Effekseer VFX for Godot 4
- **Source Folder:** [godot-effekseer](../config/skills/godot-effekseer)
- **Upstream Repository:** [effekseer/EffekseerForGodot4](https://github.com/effekseer/EffekseerForGodot4) (its official docs are bundled in `references/`)
- **What It Does:** Plays particle effects made in the free Effekseer editor (slashes, hits, spells, ultimates) in Godot 4: install, importing .efkefc effects, the EffekseerEmitter3D/2D API, triggers, pooling.
- **How it stays reliable on small models:** look APIs up in `references/` instead of guessing, and check the project with `godot --headless --path <project> --import`.
- **Example Prompt:**
  ```text
  @godot-effekseer add a slash effect when the sword hits an enemy
  ```

<a id="skill-godot-jolt-physics"></a>
#### `godot-jolt-physics` — Jolt Physics in Godot 4
- **Source Folder:** [godot-jolt-physics](../config/skills/godot-jolt-physics)
- **Upstream Repository:** [godotengine/godot-docs](https://github.com/godotengine/godot-docs) (its official docs are bundled in `references/`)
- **What It Does:** Godot's built-in Jolt 3D physics: switching engines, the settings that cause bugs (margins, joints, ghost collisions), character controllers, ragdolls, fast projectiles, queries.
- **How it stays reliable on small models:** look APIs up in `references/` instead of guessing, and check the project with `godot --headless --path <project> --import`.
- **Example Prompt:**
  ```text
  @godot-jolt-physics my CharacterBody3D slides off slopes
  ```

<a id="skill-godot-navigation-recast"></a>
#### `godot-navigation-recast` — Godot 4 Navigation & Navmesh Baking
- **Source Folder:** [godot-navigation-recast](../config/skills/godot-navigation-recast)
- **Upstream Repository:** [godotengine/godot-docs](https://github.com/godotengine/godot-docs) (its official docs are bundled in `references/`)
- **What It Does:** Pathfinding in Godot 4: navmesh baking in the editor and at runtime, NavigationAgent, avoidance, links for jumps and ladders, different agent sizes, large worlds.
- **How it stays reliable on small models:** look APIs up in `references/` instead of guessing, and check the project with `godot --headless --path <project> --import`.
- **Example Prompt:**
  ```text
  @godot-navigation-recast make enemies chase the player around obstacles
  ```

<a id="skill-godot-terrain3d"></a>
#### `godot-terrain3d` — Terrain3D for Godot 4
- **Source Folder:** [godot-terrain3d](../config/skills/godot-terrain3d)
- **Upstream Repository:** [TokisanGames/Terrain3D](https://github.com/TokisanGames/Terrain3D) (its official docs are bundled in `references/`)
- **What It Does:** Large editable terrains with the Terrain3D add-on: regions, sculpting and texture painting, heightmap import, foliage, collision and height queries, navigation baking.
- **How it stays reliable on small models:** look APIs up in `references/` instead of guessing, and check the project with `godot --headless --path <project> --import`.
- **Example Prompt:**
  ```text
  @godot-terrain3d add an open-world terrain with a heightmap and collision
  ```

<a id="skill-godot-voxel-tools"></a>
#### `godot-voxel-tools` — Voxel Tools for Godot 4
- **Source Folder:** [godot-voxel-tools](../config/skills/godot-voxel-tools)
- **Upstream Repository:** [Zylann/godot_voxel](https://github.com/Zylann/godot_voxel) (its official docs are bundled in `references/`)
- **What It Does:** Voxel terrain with Zylann's Voxel Tools: blocky (Minecraft-like) or smooth diggable terrain, generators, editing, saving, LOD and performance.
- **How it stays reliable on small models:** look APIs up in `references/` instead of guessing, and check the project with `godot --headless --path <project> --import`.
- **Example Prompt:**
  ```text
  @godot-voxel-tools make a Minecraft-like block world that players can dig
  ```

<a id="skill-godot4-dev"></a>
#### `godot4-dev` — Godot 4 Game Engine & GDScript 2.0
- **Source Folder:** [godot4-dev](../config/skills/godot4-dev)
- **Upstream Repository:** [godotengine/godot](https://github.com/godotengine/godot)
- **What It Does:** Engineering guidelines and best practices for Godot 4: GDScript 2.0 static typing, scene hierarchy, state machines, physics, and shader code.
- **When to Use:** When developing 2D or 3D games, mechanics, or UI inside the Godot 4 engine.
- **Example Prompt:**
  ```text
  @godot4-dev create a character controller script with double-jump in GDScript
  ```

<a id="skill-mcfunction-builder"></a>
#### `mcfunction-builder` — Minecraft Inventory & Survival Math Calculator
- **Source Folder:** [mcfunction-builder](../config/skills/mcfunction-builder)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Calculates Minecraft survival crafting stacks (64-item base stacks + remainders), chest layout math, and resource gathering quantities.
- **When to Use:** When planning large Minecraft survival construction projects and calculating required stacks.
- **Example Prompt:**
  ```text
  @mcfunction-builder calculate how many shulker boxes of cobblestone are needed for a 50x50 pyramid
  ```

<a id="skill-voxel-craft-cad"></a>
#### `voxel-craft-cad` — Procedural Voxel Generation & 3D CAD Modeling
- **Source Folder:** [voxel-craft-cad](../config/skills/voxel-craft-cad)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Writes parametric math code to generate procedural 3D voxel structures, architectural blueprints, and voxel models.
- **When to Use:** When building procedural voxel worlds, 3D structures, or algorithmic building generators.
- **Example Prompt:**
  ```text
  @voxel-craft-cad generate a procedural spiral castle tower in voxels
  ```

### Cross-Engine Game Development Suite (Vault: `gamedev-core/`, `godot/`, `unity/`, `unreal/`, `threejs/`)

#### Game Design & Core Systems (`gamedev-core/` — [gamedev-skills/awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills))
- <a id="skill-game-feel"></a>**[`game-feel`](../config/skills/game-feel)** — Camera shake, hitstop, particles, easing, and responsive tactile juice.
- <a id="skill-game-ui-ux"></a>**[`game-ui-ux`](../config/skills/game-ui-ux)** — HUDs, menus, focus/gamepad navigation, and responsive UI flow.
- <a id="skill-level-design"></a>**[`level-design`](../config/skills/level-design)** — Pacing, sightlines, encounter flow, and blockout iteration.
- <a id="skill-audio-design"></a>**[`audio-design`](../config/skills/audio-design)** — Adaptive music, SFX layering, spatial audio, and bus mixing.
- <a id="skill-performance-optimization"></a>**[`performance-optimization`](../config/skills/performance-optimization)** — Frame budgets, draw-call reduction, pooling, and profiling.
- <a id="skill-create-game-assets"></a>**[`create-game-assets`](../config/skills/create-game-assets)** — Art direction briefs, raster/3D pipelines, and asset manifests.
- <a id="skill-game-ai"></a>**[`game-ai`](../config/skills/game-ai)** — Finite state machines, perception, steering, and pathfinding.
- <a id="skill-camera-systems"></a>**[`camera-systems`](../config/skills/camera-systems)** — Follow cameras, framing, damping, and collision avoidance.

#### Godot 4 Core (`godot/` — [gamedev-skills/awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills))
- <a id="skill-godot-gdscript"></a>**[`godot-gdscript`](../config/skills/godot-gdscript)**, <a id="skill-godot-nodes-scenes"></a>**[`godot-nodes-scenes`](../config/skills/godot-nodes-scenes)**, <a id="skill-godot-signals-groups"></a>**[`godot-signals-groups`](../config/skills/godot-signals-groups)**, <a id="skill-godot-resources"></a>**[`godot-resources`](../config/skills/godot-resources)**, <a id="skill-godot-ui-control"></a>**[`godot-ui-control`](../config/skills/godot-ui-control)**, <a id="skill-godot-animation"></a>**[`godot-animation`](../config/skills/godot-animation)**, <a id="skill-godot-physics"></a>**[`godot-physics`](../config/skills/godot-physics)**, <a id="skill-godot-shaders"></a>**[`godot-shaders`](../config/skills/godot-shaders)**, <a id="skill-godot-3d-essentials"></a>**[`godot-3d-essentials`](../config/skills/godot-3d-essentials)**.

#### Unity (`unity/` — [gamedev-skills/awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills))
- <a id="skill-unity-csharp-scripting"></a>**[`unity-csharp-scripting`](../config/skills/unity-csharp-scripting)**, <a id="skill-unity-scriptableobjects"></a>**[`unity-scriptableobjects`](../config/skills/unity-scriptableobjects)**, <a id="skill-unity-input-system"></a>**[`unity-input-system`](../config/skills/unity-input-system)**, <a id="skill-unity-animation"></a>**[`unity-animation`](../config/skills/unity-animation)**, <a id="skill-unity-physics"></a>**[`unity-physics`](../config/skills/unity-physics)**.

#### Unreal Engine (`unreal/` — [gamedev-skills/awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills))
- <a id="skill-unreal-blueprints"></a>**[`unreal-blueprints`](../config/skills/unreal-blueprints)**, <a id="skill-unreal-cpp-gameplay"></a>**[`unreal-cpp-gameplay`](../config/skills/unreal-cpp-gameplay)**, <a id="skill-unreal-behavior-trees"></a>**[`unreal-behavior-trees`](../config/skills/unreal-behavior-trees)**, <a id="skill-unreal-niagara"></a>**[`unreal-niagara`](../config/skills/unreal-niagara)**, <a id="skill-unreal-enhanced-input"></a>**[`unreal-enhanced-input`](../config/skills/unreal-enhanced-input)**, <a id="skill-unreal-packaging"></a>**[`unreal-packaging`](../config/skills/unreal-packaging)**.

#### Three.js & WebGL (`threejs/` — [cloudai-x/threejs-skills](https://github.com/cloudai-x/threejs-skills))
- <a id="skill-threejs-fundamentals"></a>**[`threejs-fundamentals`](../config/skills/threejs-fundamentals)**, <a id="skill-threejs-geometry"></a>**[`threejs-geometry`](../config/skills/threejs-geometry)**, <a id="skill-threejs-materials"></a>**[`threejs-materials`](../config/skills/threejs-materials)**, <a id="skill-threejs-lighting"></a>**[`threejs-lighting`](../config/skills/threejs-lighting)**, <a id="skill-threejs-shaders"></a>**[`threejs-shaders`](../config/skills/threejs-shaders)**, <a id="skill-threejs-animation"></a>**[`threejs-animation`](../config/skills/threejs-animation)**, <a id="skill-threejs-postprocessing"></a>**[`threejs-postprocessing`](../config/skills/threejs-postprocessing)**, <a id="skill-threejs-interaction"></a>**[`threejs-interaction`](../config/skills/threejs-interaction)**, <a id="skill-threejs-loaders"></a>**[`threejs-loaders`](../config/skills/threejs-loaders)**.

#### Bundled game-development skills — grouped entries (53)


**Cross-engine game systems (additions)** (vault domain `gamedev-core`):

- <a id="skill-ai-behavior-trees-utility-ai"></a> **[`ai-behavior-trees-utility-ai`](../config/skills/ai-behavior-trees-utility-ai)** — Engine-neutral behavior tree and utility AI code for NPCs in any language: Blackboard, reactive composites, decorators and response-curve scoring.
- <a id="skill-dialogue-systems"></a> **[`dialogue-systems`](../config/skills/dialogue-systems)** — Builds engine-neutral branching dialogue with Ink, Yarn Spinner or a small JSON graph runner: lines, choices, conditions, variables and localization IDs.
- <a id="skill-input-systems"></a> **[`input-systems`](../config/skills/input-systems)** — Engine-neutral input architecture with Godot InputMap code: named actions, stick deadzones, buffered presses and rebinding with conflict checks.
- <a id="skill-physics-tuning"></a> **[`physics-tuning`](../config/skills/physics-tuning)** — Engine-neutral physics tuning with Godot checks: fixed timestep and interpolation, CCD against tunnelling, damping, solver iterations and collision layer matrices.
- <a id="skill-procedural-gen"></a> **[`procedural-gen`](../config/skills/procedural-gen)** — Engine-neutral procedural generation in Python with Godot and Unity mappings: seeded RNG, dungeon layouts, wave function collapse, noise terrain and loot tables.
- <a id="skill-procedural-sfx"></a> **[`procedural-sfx`](../config/skills/procedural-sfx)** — Studio-grade procedural game SFX synthesis and high-density combat mixing (bullet heavens, action roguelites, arcade games): 44.1 kHz biquad-filtered layered WAV synthesis (sub-bass thump, filtered transient, warm harmonic body, soft-clipping), pentatonic pickup chimes, Godot 4 SFX bus LowPass + Limiter DSP chain, per-SFX cooldown throttling, and tight pitch control.
- <a id="skill-save-systems"></a> **[`save-systems`](../config/skills/save-systems)** — Engine-neutral save and load with Godot and Python code: what to serialize, slots and autosave, atomic writes and versioned migration.
- <a id="skill-shader-programming"></a> **[`shader-programming`](../config/skills/shader-programming)** — Engine-neutral shader technique in GLSL with HLSL equivalents: how dissolve, outline, fresnel rim and post effects work, and porting GLSL to HLSL.

**Genre design** (vault domain `gamedev-genres`):

- <a id="skill-card-game"></a> **[`card-game`](../config/skills/card-game)** — Designs card games and deckbuilders in any engine: cards as data with one effect interpreter, deck zones, a trigger stack and seeded shuffles.
- <a id="skill-fps-shooter"></a> **[`fps-shooter`](../config/skills/fps-shooter)** — Designs first-person shooter combat in any engine: hitscan vs projectiles, time-to-kill, damage falloff, recoil patterns, ADS sensitivity and lag-compensated hits.
- <a id="skill-platformer"></a> **[`platformer`](../config/skills/platformer)** — Designs 2D platformers in any engine: jump feel (coyote time, jump buffering, variable height, fall gravity, corner correction), wall jumps, hazards, checkpoints and one-way platforms.
- <a id="skill-puzzle"></a> **[`puzzle`](../config/skills/puzzle)** — Designs grid and logic puzzle games in any engine: match-3 cascades, Sokoban pushing, unique-solution grids (nonogram, Sudoku), exact undo and solver-checked levels.
- <a id="skill-roguelike"></a> **[`roguelike`](../config/skills/roguelike)** — Designs run-based roguelikes and roguelites in any engine: run structure, permadeath, meta-progression, seeded and daily runs, turn order and symmetric field of view.
- <a id="skill-rpg"></a> **[`rpg`](../config/skills/rpg)** — Designs RPG progression and combat numbers in any engine: stats with a modifier stack, XP curves, damage formulas, items and equipment (slots, rarity, affixes) and quests.
- <a id="skill-survival-crafting"></a> **[`survival-crafting`](../config/skills/survival-crafting)** — Designs survival-crafting loops in any engine: gathering, recipes and tech trees, carry weight, spoilage, hunger and temperature, and base building.
- <a id="skill-tower-defense"></a> **[`tower-defense`](../config/skills/tower-defense)** — Designs tower defense games in any engine: lane and maze pathing, wave pacing, targeting priorities, armoured and flying counters, and the gold economy, with a wave-curve checker.
- <a id="skill-visual-novel"></a> **[`visual-novel`](../config/skills/visual-novel)** — Builds visual novels and choice-driven stories in Ren'Py or any engine: routes and endings, save-anywhere, backlog, skip-read-only and typewriter text.

**Game workflows** (vault domain `gamedev-workflows`):

- <a id="skill-game-docs"></a> **[`game-docs`](../config/skills/game-docs)** — Writes and maintains a game's design docs: a one-page GDD with a feature index and short feature notes, kept true to the code by a link and status checker.
- <a id="skill-game-jam"></a> **[`game-jam`](../config/skills/game-jam)** — Plans and ships a game jam entry against a fixed deadline: reads the jam rules, scopes to the clock, keeps a cut list and checks the build before submitting.
- <a id="skill-itch-publish"></a> **[`itch-publish`](../config/skills/itch-publish)** — Publishes and updates games on itch.io with the butler CLI: butler push to user/game:channel, channel platform tags, HTML5 builds, --userversion and CI uploads.
- <a id="skill-prototype-fast"></a> **[`prototype-fast`](../config/skills/prototype-fast)** — Builds a throwaway playable prototype in about an hour to answer one question, usually "is this mechanic fun?": a one-question brief, a greybox, a debug HUD, a playtest and a keep, kill or retune call.
- <a id="skill-steam-publish"></a> **[`steam-publish`](../config/skills/steam-publish)** — Publishes or updates a game on Steam with Steamworks and SteamPipe: depots, app_build .vdf scripts, steamcmd uploads, beta branches, SetLive, store review and Coming Soon.

**Godot 4 (additions)** (vault domain `godot`):

- <a id="skill-godot-2d-movement"></a> **[`godot-2d-movement`](../config/skills/godot-2d-movement)** — Godot 4.7 CharacterBody2D movement in GDScript: platformer run and jump, top-down 8-direction motion, slopes and one-way platforms, with a headless landing test.
- <a id="skill-godot-audio"></a> **[`godot-audio`](../config/skills/godot-audio)** — Godot 4.7 audio APIs: AudioStreamPlayer 2D and 3D, the bus layout, AudioServer volume and mute, polyphony, looping imports and playback position for beat sync.
- <a id="skill-godot-csharp"></a> **[`godot-csharp`](../config/skills/godot-csharp)** — C# and .NET in Godot 4.7: partial node classes, the PascalCase lifecycle, [Export] and [Signal], signals as C# events, the .csproj and calling GDScript.
- <a id="skill-godot-export"></a> **[`godot-export`](../config/skills/godot-export)** — Exports Godot 4.7 projects: templates, export_presets.cfg for desktop, Web and Android, command-line exports and web COOP/COEP headers.
- <a id="skill-godot-gdscript-headless-testing"></a> **[`godot-gdscript-headless-testing`](../config/skills/godot-gdscript-headless-testing)** — Runs Godot 4.7 GDScript tests with godot --headless and a SceneTree runner that exits non-zero on failure, so CI can gate merges.
- <a id="skill-godot-multiplayer"></a> **[`godot-multiplayer`](../config/skills/godot-multiplayer)** — Godot 4.7 high-level multiplayer: ENet host and join, @rpc with rpc_id(), MultiplayerSpawner and MultiplayerSynchronizer, with a two-instance headless test.
- <a id="skill-godot-tilemap"></a> **[`godot-tilemap`](../config/skills/godot-tilemap)** — Godot 4.7 tile maps with TileMapLayer and TileSet: atlas sources, data layers, terrain autotiling and set_cell or local_to_map at runtime.

**Roblox** (vault domain `roblox`):

- <a id="skill-roblox-characters"></a> **[`roblox-characters`](../config/skills/roblox-characters)** — Roblox player characters: CharacterAdded lifecycle, Humanoid and HumanoidRootPart, R6, R15 and custom rigs, respawn and Tools.
- <a id="skill-roblox-datastores"></a> **[`roblox-datastores`](../config/skills/roblox-datastores)** — Roblox DataStoreService persistence: load on join, save on leave and BindToClose, UpdateAsync vs SetAsync, session locking and OrderedDataStore leaderboards.
- <a id="skill-roblox-luau"></a> **[`roblox-luau`](../config/skills/roblox-luau)** — Roblox Luau scripting and code structure: services, Instances, Script vs LocalScript vs ModuleScript, the task library and typed Luau, with selene and luau-lsp checks.
- <a id="skill-roblox-networking"></a> **[`roblox-networking`](../config/skills/roblox-networking)** — Roblox client-server networking and anti-exploit: RemoteEvent and RemoteFunction contracts, server authority, rate limits, hit validation and replication.
- <a id="skill-roblox-physics"></a> **[`roblox-physics`](../config/skills/roblox-physics)** — Roblox physics and spatial queries: assemblies, constraints, collision groups, Raycast and Shapecast, and network ownership.
- <a id="skill-roblox-simulator-economy"></a> **[`roblox-simulator-economy`](../config/skills/roblox-simulator-economy)** — Roblox simulator, tycoon and idle-game economies in Luau: upgrade cost curves, income per second, rebirth pacing, big-number formatting and paid-egg odds, with a Lune calculator.
- <a id="skill-roblox-studio-dev"></a> **[`roblox-studio-dev`](../config/skills/roblox-studio-dev)** — Build, script, debug, and playtest Roblox games in Roblox Studio (running under Vinegar Flatpak on Linux) via the native lazy-loaded `roblox-studio` MCP server.
- <a id="skill-roblox-studio-workflow"></a> **[`roblox-studio-workflow`](../config/skills/roblox-studio-workflow)** — Safely edits an existing Roblox place or Rojo project: finds the source of truth and proves changes with the right test mode or Studio MCP (execute_luau).
- <a id="skill-roblox-ui"></a> **[`roblox-ui`](../config/skills/roblox-ui)** — Roblox UI with ScreenGui and PlayerGui: ResetOnSpawn, UDim2 scale and offset, UIListLayout flex, safe areas, StyleSheet, gamepad selection and touch controls.

**Other engines** (vault domain `other-engines`):

- <a id="skill-bevy-ecs"></a> **[`bevy-ecs`](../config/skills/bevy-ecs)** — Builds and debugs Bevy 0.20 games in Rust: components, Query and Commands systems, schedules, States, observers and headless tests.
- <a id="skill-defold-core"></a> **[`defold-core`](../config/skills/defold-core)** — Builds and debugs Defold 1.14 games in Lua: collections, game objects, input focus, msg.post messaging, factories, collection proxies and Bob builds.
- <a id="skill-ebitengine-game"></a> **[`ebitengine-game`](../config/skills/ebitengine-game)** — Creates, debugs and packages 2D games in Go with Ebitengine v2: a play-and-retry loop, input, pixel-art scaling, text, audio and desktop, WASM or mobile builds.
- <a id="skill-love2d-core"></a> **[`love2d-core`](../config/skills/love2d-core)** — Builds and debugs LÖVE (Love2D) 11.x games in Lua: main.lua callbacks, conf.lua, fixed steps, crisp pixel-art scaling, love.filesystem saves and a scripted run.
- <a id="skill-pygame-core"></a> **[`pygame-core`](../config/skills/pygame-core)** — Builds and debugs 2D games in Python with pygame-ce (imported as pygame): the event-update-draw loop, delta time, Surfaces and Rects, Sprite groups and headless tests.

**Web engines** (vault domain `web-engines`):

- <a id="skill-phaser-arcade-physics"></a> **[`phaser-arcade-physics`](../config/skills/phaser-arcade-physics)** — Phaser 4 Arcade Physics movement and collision: bodies, velocity, gravity, colliders vs overlaps, groups and bullet pools.
- <a id="skill-phaser-core"></a> **[`phaser-core`](../config/skills/phaser-core)** — Sets up and debugs Phaser 4 games (and pinned Phaser 3.90): Game config, Scene lifecycle, the loader, scene transitions and Phaser 3 to 4 migration.
- <a id="skill-pixijs-rendering"></a> **[`pixijs-rendering`](../config/skills/pixijs-rendering)** — Builds and debugs 2D browser game rendering with PixiJS v8: async init, Assets loading, the Container and Sprite scene graph, pointer dragging and v7-to-v8 migration.

**Three.js (additions)** (vault domain `threejs`):

- <a id="skill-threejs-gltf-loading"></a> **[`threejs-gltf-loading`](../config/skills/threejs-gltf-loading)** — Loads glTF/GLB models into three.js r187 and plays their animations: GLTFLoader, DRACO, Meshopt and KTX2 decoders, AnimationMixer cross-fades and SkeletonUtils clones.
- <a id="skill-threejs-materials-lighting"></a> **[`threejs-materials-lighting`](../config/skills/threejs-materials-lighting)** — Lights and shades three.js r187 scenes: standard, physical and unlit materials, lights, shadows, HDR environment lighting and tone mapping.
- <a id="skill-threejs-scene-setup"></a> **[`threejs-scene-setup`](../config/skills/threejs-scene-setup)** — Sets up and debugs a plain three.js r187 game or 3D scene: import maps, Scene, PerspectiveCamera and WebGLRenderer, setAnimationLoop with Timer, resize, OrbitControls and WebGPURenderer.

**Unity (additions)** (vault domain `unity`):

- <a id="skill-unity-build-pipeline"></a> **[`unity-build-pipeline`](../config/skills/unity-build-pipeline)** — Builds and ships Unity 6.3 LTS players: Build Profiles, IL2CPP vs Mono, managed stripping with link.xml, scripted BuildPlayer, Addressables and CI or headless builds.
- <a id="skill-unity-build-size"></a> **[`unity-build-size`](../config/skills/unity-build-size)** — Finds and shrinks what makes a Unity 6.3 LTS build too big: Build Report reading, uncompressed textures, glTFast models, PCM audio and per-platform levers.
- <a id="skill-unity-navmesh"></a> **[`unity-navmesh`](../config/skills/unity-navmesh)** — Unity 6.3 LTS pathfinding with the AI Navigation package: NavMeshSurface baking, NavMeshAgent, NavMeshLink jumps and runtime rebakes.
- <a id="skill-unity-tilemap-2d"></a> **[`unity-tilemap-2d`](../config/skills/unity-tilemap-2d)** — Unity 6.3 LTS 2D tilemaps: the Tile Palette, Tilemap Collider 2D with a Composite Collider, Rule Tiles and runtime SetTile.

---

<a id="system-desktop-browser-tooling"></a>
## 12. System, Desktop, Browser & Tooling

*Linux desktop control, browser automation, knowledge graphs, MCP builders, and memory tools.*

### 🧭 Which One Should I Pick? (Decision Guide)

| If your goal is... | Choose this skill | Copy-Paste Example Prompt |
| :--- | :--- | :--- |
| Operating the Linux desktop (capturing screen, clicking buttons, moving windows)? | [`desktop-control`](#skill-desktop-control) | `@desktop-control inspect the active desktop window` |
| Controlling a real desktop browser (Chrome/Brave/Edge) with OpenCode Browse? | [`browser-automation`](#skill-browser-automation) | `@browser-automation test our staging login flow` |
| Mapping an entire codebase into a searchable graph of functions and calls? | [`graphify`](#skill-graphify) | `@graphify build a knowledge graph of this repo` |
| Building a custom Model Context Protocol (MCP) server for AI tools? | [`mcp-builder`](#skill-mcp-builder) | `@mcp-builder build a Python MCP server` |
| Importing saved chat memories from ChatGPT, Claude, or Gemini into local memory? | [`memory-import`](#skill-memory-import) | `@memory-import import memories from memories.json` |
| Discovering and installing new agent skills from online repositories? | [`find-skills`](#skill-find-skills) | `@find-skills search for Rust skills` |
| Creating or scaffolding brand new custom skills for OpenCode? | [`skill-creator`](#skill-skill-creator) | `@skill-creator scaffold a new skill` |
| Auditing how many tokens your system prompt and active tools consume? | [`context-budget`](#skill-context-budget) | `@context-budget audit token consumption` |
| Preventing the model from truncating or cutting off large output files? | [`output-skill`](#skill-output-skill) | `@output-skill ensure the full file is printed` |

### Detailed Breakdown of Skills in System, Desktop, Browser & Tooling

<a id="skill-browser-automation"></a>
#### `browser-automation` — Real Browser Driving & Automation (OpenCode Browse)
- **Source Folder:** [browser-automation](../config/skills/browser-automation)
- **Upstream Repository:** [anomalyco/browse](https://github.com/anomalyco/browse)
- **What It Does:** Drives the user's real desktop browser (Chrome, Brave, Edge, Opera, Arc) via the official OpenCode Browse extension and MCP relay: navigates pages, reads compact accessibility snapshots with element refs, clicks, fills forms, executes Playwright scripts, and hands off CAPTCHAs/2FA.
- **When to Use:** When automating web workflows, testing sites with logged-in sessions, reading web content with interactive refs, or completing multi-step forms.
- **Most Commonly Used Commands:**
  ```text
  navigate <url>                           # Open a URL in a connected browser tab
  snapshot                                 # Return compact text outline with element refs (e1, e2...)
  click <ref>                              # Click element matching ref (e.g. e1)
  fill <ref> "<value>"                     # Fill text input or textarea
  handoff                                  # Prompt user to solve CAPTCHA/2FA and resume
  execute "<js>"                           # Execute Playwright-style script on page
  ```
- **Example Prompt:**
  ```text
  @browser-automation open our staging site and verify the login flow
  ```

<a id="skill-context-budget"></a>
#### `context-budget` — OpenCode Context Overhead & Token Auditor
- **Source Folder:** [context-budget](../config/skills/context-budget)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Audits token overhead consumed by system prompts, AGENTS.md, active skills, tools, and commands, providing optimization tips for smaller models.
- **When to Use:** When tuning your setup for low-context free models and checking where your token budget is spent.
- **Example Prompt:**
  ```text
  @context-budget audit our active configuration and report token consumption
  ```

<a id="skill-desktop-control"></a>
#### `desktop-control` — Linux Desktop Automation (Wayland/Hyprland)
- **Source Folder:** [desktop-control](../config/skills/desktop-control)
- **Upstream Repository:** [anthropics/anthropic-quickstarts](https://github.com/anthropics/anthropic-quickstarts)
- **What It Does:** Inspects and operates the Linux desktop: captures screen regions, manipulates windows (Hyprland/Wayland), clicks buttons, and types keys.
- **When to Use:** When you want the AI to interact directly with desktop GUI applications on your Linux desktop.
- **Most Commonly Used Commands:**
  ```text
  screenshot                               # Capture desktop screen state
  click <x> <y>                            # Click at specific screen coordinates
  type "<text>"                            # Send keystrokes to the focused window
  key <combination>                        # Press hotkeys (e.g. Super+Return, Alt+Tab)
  ```
- **Example Prompt:**
  ```text
  @desktop-control take a screenshot of the active window and inspect its UI
  ```

<a id="skill-find-skills"></a>
#### `find-skills` — Skill Discovery & Online Installer
- **Source Folder:** [find-skills](../config/skills/find-skills)
- **Upstream Repository:** [agentskills/agentskills](https://github.com/agentskills/agentskills)
- **What It Does:** Discovers and installs new agent skills from online repositories (skills.sh, GitHub) matching tasks you want to accomplish.
- **When to Use:** When you need a specialized capability that isn't currently installed and want to search for community skills.
- **Most Commonly Used Commands:**
  ```bash
  find-skills search "<topic>"             # Search online GitHub repositories for agent skills
  find-skills inspect <repo/skill>         # View skill contents and security score before installing
  find-skills install <repo/skill>         # Download and register skill into local OpenCode config
  ```
- **Example Prompt:**
  ```text
  @find-skills search for skills related to Rust web development
  ```

<a id="skill-graphify"></a>
#### `graphify` — Codebase Knowledge Graph & Architecture Map
- **Source Folder:** [graphify](../config/skills/graphify)
- **Upstream Repository:** [Graphify-Labs/graphify](https://github.com/Graphify-Labs/graphify)
- **Execution Mode:** On-Demand Skill (`/graphify`) — *Operated strictly on-demand (not as a background MCP server) to eliminate context window token schema bloat, multi-project locking, and port conflicts.*
- **What It Does:** Converts an entire codebase into a persistent knowledge graph mapping all functions, classes, imports, and calls for fast architectural queries.
- **When to Use:** When exploring a project and you need to query caller/callee graphs, dependency paths, or architectural hub nodes.
- **Most Commonly Used Commands:**
  ```bash
  /graphify .                              # Build knowledge graph for the current repository
  /graphify query "<question>"             # Broad architectural query using BFS graph traversal
  /graphify path "<Source>" "<Target>"     # Find shortest dependency/call path between two components
  /graphify explain "<Node>"               # Plain-language breakdown of a class/function/module
  /graphify --update                       # Incrementally re-index only newly created or modified files
  /graphify <path>                         # Build knowledge graph for a specific subfolder or project
  ```
- **Example Prompt:**
  ```text
  @graphify trace the shortest path between "AuthService" and "DatabasePool"
  ```

<a id="skill-mcp-builder"></a>
#### `mcp-builder` — Model Context Protocol (MCP) Server Builder
- **Source Folder:** [mcp-builder](../config/skills/mcp-builder)
- **Upstream Repository:** [modelcontextprotocol/servers](https://github.com/modelcontextprotocol/servers)
- **What It Does:** Guides the creation of robust, standard-compliant Model Context Protocol (MCP) servers (Python/Node.js) to give AI agents custom tools and resources.
- **When to Use:** When developing a new MCP server or tool integration to connect external services to OpenCode.
- **Most Commonly Used Commands:**
  ```bash
  mcp-builder init python                  # Scaffold FastMCP Python server with standard schema
  mcp-builder init typescript              # Scaffold Node.js / TypeScript MCP server
  mcp-builder test                         # Run automated compliance check against local MCP server
  ```
- **Example Prompt:**
  ```text
  @mcp-builder build a Python MCP server that provides weather tools
  ```

<a id="skill-memory-import"></a>
#### `memory-import` — AI Assistant Memory & History Importer
- **Source Folder:** [memory-import](../config/skills/memory-import)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Imports exported memories and chat histories from ChatGPT, Claude, or Gemini into OpenCode's local long-term memory engine.
- **When to Use:** When migrating to OpenCode from another assistant and you want to bring over your personal preferences and context.
- **Example Prompt:**
  ```text
  @memory-import import my exported ChatGPT memories from memories.json
  ```

<a id="skill-output-skill"></a>
#### `output-skill` — LLM Truncation Override & Long Output Handler
- **Source Folder:** [output-skill](../config/skills/output-skill)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Overrides default model truncation behavior when generating massive code files or lengthy reports to ensure nothing gets cut off.
- **When to Use:** When requesting very large outputs and you want to prevent the model from stopping halfway or truncating code.
- **Example Prompt:**
  ```text
  @output-skill ensure the full 500-line configuration file is output without truncation
  ```

<a id="skill-skill-creator"></a>
#### `skill-creator` — New Skill Authoring & Benchmarking Kit
- **Source Folder:** [skill-creator](../config/skills/skill-creator)
- **Upstream Repository:** [anthropics/skills](https://github.com/anthropics/skills)
- **What It Does:** Guides creating new SKILL.md packages, structuring tools and scripts, writing clear triggers, and benchmarking skill performance.
- **When to Use:** When building a brand new custom skill for OpenCode to automate a recurring workflow.
- **Example Prompt:**
  ```text
  @skill-creator scaffold a new skill for managing local Kubernetes clusters
  ```

---

<a id="prompt-token-productivity-creative-scientific-vault"></a>
## 13. Prompt Engineering, Token Efficiency, Productivity, Creative, 3D & Scientific Vault Skills

*54 vault skills spanning prompt engineering, token & cache optimization, incident triage, technical writing, anime/Kling cinematography, Blender 3D, Minecraft modding, HyperFrames/Remotion video pipelines, visual taste, and scientific research.*

### 🧭 Which One Should I Pick? (High-Signal Vault Decision Guide)

| If your goal is... | Choose this skill | Copy-Paste Example Prompt |
| :--- | :--- | :--- |
| Designing a brand-new system prompt, agent persona, or structured task template? | [`prompt-architect`](#skill-prompt-architect) | `@prompt-architect design a system prompt for a SQL triage agent` |
| Auditing, debugging, or compressing a bloated prompt that hallucinates or drops rules? | [`prompt-optimizer`](#skill-prompt-optimizer) | `@prompt-optimizer compress and harden this 2,500-token prompt` |
| Crafting cinematography-grade prompts for Flux, Imagen, Nano Banana, Veo, or Seedance? | [`visual-media-prompting`](#skill-visual-media-prompting) | `@visual-media-prompting craft a 35mm neon rim-lit Flux prompt` |
| Right-sizing model tiers, subagent fan-out, and thinking effort to save flagship quota? | [`model-routing-economy`](#skill-model-routing-economy) | `@model-routing-economy design tiered subagent routing` |
| Maximizing provider prompt-cache hit rates (60–90% savings) and eliminating cache-busters? | [`prompt-cache-engineering`](#skill-prompt-cache-engineering) | `@prompt-cache-engineering audit why cache_read drops on step 2` |
| Cutting session token burn, round-trips, and tool-output context bloat? | [`token-budget-playbook`](#skill-token-budget-playbook) | `@token-budget-playbook optimize our workflow for low token burn` |
| Rapid log-first root-cause isolation for a production incident, 502 spike, or crash loop? | [`incident-triage`](#skill-incident-triage) | `@incident-triage triage why the checkout service returns 502s` |
| Breaking an ambiguous multi-system epic into risk-ordered vertical milestones? | [`problem-decomposition`](#skill-problem-decomposition) | `@problem-decomposition slice this offline-sync epic into milestones` |
| Writing idempotent, properly quoted Bash/Python automation scripts with atomic writes? | [`shell-automation`](#skill-shell-automation) | `@shell-automation write an idempotent backup rotation script` |
| Authoring crisp READMEs, ADRs, RFCs, operational runbooks, or developer API guides? | [`technical-writing`](#skill-technical-writing) | `@technical-writing draft an ADR comparing SQLite WAL vs Postgres` |
| Directing back-and-forth 2D theatrical sakuga anime duels or multi-hero boss fights? | [`anime-fight-directing`](#skill-anime-fight-directing) | `@anime-fight-directing stage a 3-hero vs colossal boss exchange` |
| Structuring high-velocity Kling 4.5 / 3.0 pure Text-to-Video anime action with timestamps? | [`kling-t2v-cinematography`](#skill-kling-t2v-cinematography) | `@kling-t2v-cinematography write a multi-shot Kling 4.5 T2V prompt` |

### Vault Skills Breakdown (54 Skills)

| Skill | Vault Domain | Source Folder | What It Does |
| :--- | :--- | :--- | :--- |
| <a id="skill-anime-fight-directing"></a>**`anime-fight-directing`** | `media-audio` | [anime-fight-directing](../config/skills/anime-fight-directing) | Direct real, lethal, back-and-forth 2D theatrical anime fight choreography (1v1 sakuga duels and multi-hero vs. 1 colossal boss battles) with zero static solo ski... |
| <a id="skill-api-and-interface-design"></a>**`api-and-interface-design`** | `engineering` | [api-and-interface-design](../config/skills/api-and-interface-design) | Guides stable API and interface design. Use when designing APIs, module boundaries, or any public interface. Use when creating REST or GraphQL endpoints, defining... |
| <a id="skill-blender-animation"></a>**`blender-animation`** | `blender-3d` | [blender-animation](../config/skills/blender-animation) | Animate objects, cameras, lights, and properties in Blender — keyframes, F-curves, easing (Bezier, Linear, Sine, Bounce, Elastic), shape keys (morph targets / ble... |
| <a id="skill-blender-image-to-3d"></a>**`blender-image-to-3d`** | `blender-3d` | [blender-image-to-3d](../config/skills/blender-image-to-3d) | Build a game-ready 3D asset in Blender from reference images (concept art, photos, turnarounds, sketches, screenshots) for any category, including characters, cre... |
| <a id="skill-blender-modeling"></a>**`blender-modeling`** | `blender-3d` | [blender-modeling](../config/skills/blender-modeling) | Create and edit 3D meshes in Blender — primitives, hard-surface modeling, mesh operators, modifier stacks (Bevel, Subdivision, Boolean, Mirror, Array, Solidify),... |
| <a id="skill-code-simplification"></a>**`code-simplification`** | `engineering` | [code-simplification](../config/skills/code-simplification) | Simplifies code for clarity. Use when refactoring code for clarity without changing behavior. Use when code works but is harder to read, maintain, or extend than... |
| <a id="skill-context-engineering"></a>**`context-engineering`** | `engineering` | [context-engineering](../config/skills/context-engineering) | Optimizes agent context setup. Use when starting a new session, when agent output quality degrades, when switching between tasks, or when you need to configure ru... |
| <a id="skill-creative-direction"></a>**`creative-direction`** | `design-creative` | [creative-direction](../config/skills/creative-direction) | Framework for escaping generic templates by committing to a distinct aesthetic archetype, diversification rules, and deliberate mood/material choices. |
| <a id="skill-design-game-encounters"></a>**`design-game-encounters`** | `blender-3d` | [design-game-encounters](../config/skills/design-game-encounters) | Design, implement, tune, or test Three.js action-game encounters. Use for arena layout, enemy composition, spawn pacing, objectives, boss phases, reward cadence,... |
| <a id="skill-desktop-ricing-design"></a>**`desktop-ricing-design`** | `design-creative` | [desktop-ricing-design](../config/skills/desktop-ricing-design) | Practical visual design and engineering playbook for Hyprland, Wayland, and Quickshell (end4-pC) desktop setups—balancing high-craft aesthetics with screen resolu... |
| <a id="skill-doubt-driven-development"></a>**`doubt-driven-development`** | `engineering` | [doubt-driven-development](../config/skills/doubt-driven-development) | Subjects every non-trivial decision to a fresh-context adversarial review before it stands. Use when you want every assumption cross-examined before proceeding, w... |
| <a id="skill-edge-tts"></a>**`edge-tts`** | `media-audio` | [edge-tts](../config/skills/edge-tts) | Text-to-speech conversion using `uvx edge-tts` for generating audio from text. Use when (1) User requests audio/voice output with the "tts" trigger or keyword. (2... |
| <a id="skill-game-loop"></a>**`game-loop`** | `gamedev-workflows` | [game-loop](../config/skills/game-loop) | Builds a complete playable game from a short idea, or keeps playing and improving an existing game autonomously. Use for "make me a game", "surprise me with a gam... |
| <a id="skill-game-visuals"></a>**`game-visuals`** | `gamedev-core` | [game-visuals](../config/skills/game-visuals) | Turns everyday requests for a game's look into lighting, materials, particles and rendering choices. Use for "make it feel rainy", "sparkles in the air", "wet str... |
| <a id="skill-godogen-asset-gen"></a>**`godogen-asset-gen`** | `gamedev-core` | [godogen-asset-gen](../config/skills/godogen-asset-gen) | Generate assets for a game, a video or any other project: images, transparent sprites and animated GIF sprites (GPT-Image-2.6, batched at half price), textured GL... |
| <a id="skill-godogen-engine-guide"></a>**`godogen-engine-guide`** | `gamedev-core` | [godogen-engine-guide](../config/skills/godogen-engine-guide) | Building on Godot 4 (C# or GDScript), Bevy, Babylon.js, three.js or HTML: which to choose, installing its toolchain, the project sketch, build commands, headless... |
| <a id="skill-higgsfield-video-explainer"></a>**`higgsfield-video-explainer`** | `media-audio` | [higgsfield-video-explainer](../config/skills/higgsfield-video-explainer) | Compatibility entry for the former video explainer skill. Use when: the user explicitly invokes higgsfield-video-explainer or continues its existing workflow. NOT... |
| <a id="skill-hyperframes"></a>**`hyperframes`** | `media-audio` | [hyperframes](../config/skills/hyperframes) | Read first to make, edit, animate or render any video with HyperFrames (HTML rendered to video), including launch films, explainers, music videos, charts, maps, v... |
| <a id="skill-image-to-video"></a>**`image-to-video`** | `media-audio` | [image-to-video](../config/skills/image-to-video) | Animate any still image on RunComfy — this skill is a smart router that matches the user's intent to the right i2v model in the RunComfy catalog. Picks HappyHorse... |
| <a id="skill-incident-triage"></a>**`incident-triage`** | `productivity` | [incident-triage](../config/skills/incident-triage) | Rapidly isolate root causes for broken builds, crashing services, failing pipelines, or degraded systems using log-first evidence, blast-radius checks, and safe r... |
| <a id="skill-kling-t2v-cinematography"></a>**`kling-t2v-cinematography`** | `media-audio` | [kling-t2v-cinematography](../config/skills/kling-t2v-cinematography) | Structure high-velocity, silky-smooth pure Text-to-Video (T2V) prompts for Kling 4.5 / Kling 3.0 theatrical 2D anime action with native multi-shot timestamps and... |
| <a id="skill-minecraft-datapack"></a>**`minecraft-datapack`** | `minecraft` | [minecraft-datapack](../config/skills/minecraft-datapack) | Create, edit, and debug vanilla Minecraft 26.x and 1.21.x datapacks, including functions, advancements, recipes, loot tables, predicates, tags, and pack metadata.... |
| <a id="skill-minecraft-modding"></a>**`minecraft-modding`** | `minecraft` | [minecraft-modding](../config/skills/minecraft-modding) | Create, modify, debug, or migrate Minecraft mods for current NeoForge or Fabric 26.x, legacy 1.21.x, and Forge 1.20.1. Use for loader-based gameplay code and asse... |
| <a id="skill-minecraft-resource-pack"></a>**`minecraft-resource-pack`** | `minecraft` | [minecraft-resource-pack](../config/skills/minecraft-resource-pack) | Create and debug Minecraft 26.x and 1.21.x resource packs, including pack metadata, textures, models, blockstates, item definitions, sounds, fonts, animations, an... |
| <a id="skill-model-routing-economy"></a>**`model-routing-economy`** | `token-efficiency` | [model-routing-economy](../config/skills/model-routing-economy) | Right-size AI models, thinking effort levels, and subagent delegation to minimize quota burn while reserving flagship reasoning models for high-leverage decisions. |
| <a id="skill-motion-doctrine"></a>**`motion-doctrine`** | `media-audio` | [motion-doctrine](../config/skills/motion-doctrine) | GATEWAY — load FIRST before composing any HyperFrames animation or video. The high-level motion law that makes a multi-scene video feel like ONE continuous camera... |
| <a id="skill-problem-decomposition"></a>**`problem-decomposition`** | `productivity` | [problem-decomposition](../config/skills/problem-decomposition) | Break complex, ambiguous goals into minimal, verifiable, risk-ordered milestones with explicit invariants and clear completion criteria before execution. |
| <a id="skill-prompt-architect"></a>**`prompt-architect`** | `prompt-engineering` | [prompt-architect](../config/skills/prompt-architect) | Design top-tier system prompts, agent instructions, and complex task prompts with crisp structure, explicit constraints, output schemas, failure guards, and model... |
| <a id="skill-prompt-cache-engineering"></a>**`prompt-cache-engineering`** | `token-efficiency` | [prompt-cache-engineering](../config/skills/prompt-cache-engineering) | Structure system prompts, tool catalogs, and multi-turn agent workflows to maximize provider prompt-cache hit rates and cut input token costs by 60–90%. |
| <a id="skill-prompt-optimizer"></a>**`prompt-optimizer`** | `prompt-engineering` | [prompt-optimizer](../config/skills/prompt-optimizer) | Audit, debug, compress, and iteratively upgrade existing AI prompts to improve accuracy, reliability, edge-case handling, and token efficiency. |
| <a id="skill-remotion-best-practices"></a>**`remotion-best-practices`** | `media-audio` | [remotion-best-practices](../config/skills/remotion-best-practices) | Router for all Remotion skills |
| <a id="skill-remotion-create"></a>**`remotion-create`** | `media-audio` | [remotion-create](../config/skills/remotion-create) | Create a new Remotion video |
| <a id="skill-remotion-markup"></a>**`remotion-markup`** | `media-audio` | [remotion-markup](../config/skills/remotion-markup) | Content, animation and effects best practices |
| <a id="skill-remotion-render"></a>**`remotion-render`** | `media-audio` | [remotion-render](../config/skills/remotion-render) | Export a Remotion video, still image, or editable OpenTimelineIO timeline |
| <a id="skill-remotion-studio"></a>**`remotion-studio`** | `media-audio` | [remotion-studio](../config/skills/remotion-studio) | Preview a Remotion video |
| <a id="skill-research-deep"></a>**`research-deep`** | `academic` | [research-deep](../config/skills/research-deep) | Read research outline, launch independent agent for each item for deep research. Disable task output. |
| <a id="skill-research-lookup"></a>**`research-lookup`** | `academic` | [research-lookup](../config/skills/research-lookup) | Compiles current scholarly evidence for a scientific manuscript or research brief when the user explicitly asks to gather literature, references, background evide... |
| <a id="skill-research-report"></a>**`research-report`** | `academic` | [research-report](../config/skills/research-report) | Summarize deep research results into markdown report, cover all fields, skip uncertain values. |
| <a id="skill-reverse-any-video"></a>**`reverse-any-video`** | `media-audio` | [reverse-any-video](../config/skills/reverse-any-video) | Rebuild any video file as an editable HyperFrames project - motion graphics, talking heads, live action or AI-generated footage - checked against the original fra... |
| <a id="skill-scientific-brainstorming"></a>**`scientific-brainstorming`** | `academic` | [scientific-brainstorming](../config/skills/scientific-brainstorming) | Facilitates evidence-aware scientific ideation with independent generation, structured discussion, explicit assumptions, transparent evaluation, adversarial revie... |
| <a id="skill-scientific-critical-thinking"></a>**`scientific-critical-thinking`** | `academic` | [scientific-critical-thinking](../config/skills/scientific-critical-thinking) | Evaluates scientific claims and evidence quality. Applies to experimental design validity, biases and confounders, statistical interpretation, evidence grading fr... |
| <a id="skill-scientific-slides"></a>**`scientific-slides`** | `academic` | [scientific-slides](../config/skills/scientific-slides) | Builds slide decks and presentations for research talks. Used for making PowerPoint slides, conference presentations, seminar talks, research presentations, thesi... |
| <a id="skill-scientific-visualization"></a>**`scientific-visualization`** | `academic` | [scientific-visualization](../config/skills/scientific-visualization) | Creates and audits truthful, accessible, publication-ready scientific figures with Matplotlib, Seaborn, or Plotly. Use it for figure design, multi-panel layouts,... |
| <a id="skill-scientific-writing"></a>**`scientific-writing`** | `academic` | [scientific-writing](../config/skills/scientific-writing) | Drafts, revises, and audits scientific manuscripts or reports with explicit evidence provenance, reporting-guideline coverage, authorship accountability, confiden... |
| <a id="skill-seedance-v2"></a>**`seedance-v2`** | `media-audio` | [seedance-v2](../config/skills/seedance-v2) | Generate cinematic short-form video with ByteDance Seedance 2.0 Pro on RunComfy. Documents Seedance 2.0 Pro's strengths (multi-modal references — up to 9 images,... |
| <a id="skill-shell-automation"></a>**`shell-automation`** | `productivity` | [shell-automation](../config/skills/shell-automation) | Write safe, idempotent, token-efficient Bash and Python automation scripts with strict error handling, proper quoting, atomic writes, and bounded output. |
| <a id="skill-statistical-analysis"></a>**`statistical-analysis`** | `academic` | [statistical-analysis](../config/skills/statistical-analysis) | Guided statistical analysis for research data - test selection, assumption checking, effect sizes, power analysis, Bayesian alternatives, and APA-formatted report... |
| <a id="skill-story-sense"></a>**`story-sense`** | `blender-3d` | [story-sense](../config/skills/story-sense) | Diagnose what any story needs regardless of its current state. This skill should be used when a writer is stuck, evaluating story problems, when narrative feels b... |
| <a id="skill-technical-writing"></a>**`technical-writing`** | `productivity` | [technical-writing](../config/skills/technical-writing) | Write clear, scannable, high-signal technical documentation including READMEs, ADRs, RFCs, runbooks, changelogs, and API guides. |
| <a id="skill-token-budget-playbook"></a>**`token-budget-playbook`** | `token-efficiency` | [token-budget-playbook](../config/skills/token-budget-playbook) | Concrete strategies to minimize token consumption, context-window bloat, and quota burn during agentic coding and research sessions without sacrificing quality. |
| <a id="skill-video-edit"></a>**`video-edit`** | `media-audio` | [video-edit](../config/skills/video-edit) | Edit existing video on RunComfy — this skill is a smart router that matches the user's intent to the right edit model in the RunComfy catalog. Picks Wan 2.7 Edit-... |
| <a id="skill-visual-design-taste"></a>**`visual-design-taste`** | `design-creative` | [visual-design-taste](../config/skills/visual-design-taste) | Core visual design principles, perceptual color theory, typography hierarchy, negative space, and anti-slop critique rubric for judging and crafting high-craft in... |
| <a id="skill-visual-media-prompting"></a>**`visual-media-prompting`** | `prompt-engineering` | [visual-media-prompting](../config/skills/visual-media-prompting) | Craft high-precision prompts for AI image and video generation models (Imagen, Nano Banana, Flux, Kling, Veo, Seedance) using cinematography, lighting, compositio... |
| <a id="skill-web-game-playtest"></a>**`web-game-playtest`** | `gamedev-workflows` | [web-game-playtest](../config/skills/web-game-playtest) | Playtests a browser game through real inputs and verifies the result with screenshots, game state and browser errors. Use for a playable web build, a canvas smoke... |

---

<a id="omniroute-gateway-cli-suite"></a>
## 14. OmniRoute Gateway & CLI Management Suite

*45 operational skills (`omniroute/` vault domain) for configuring, monitoring, and automating the local OmniRoute AI gateway (`http://127.0.0.1:20128`) via its REST API (`omni-*`) and CLI (`cli-*`).*

| Skill | Vault Domain | Source Folder | What It Does |
| :--- | :--- | :--- | :--- |
| <a id="skill-cli-a2a"></a>**`cli-a2a`** | `omniroute` | [cli-a2a](../config/skills/cli-a2a) | Interact with the OmniRoute A2A server from the CLI. Send tasks, inspect skill execution history, and test the JSON-RPC 2.0 agent-to-agent protocol interactively. |
| <a id="skill-cli-backup-sync"></a>**`cli-backup-sync`** | `omniroute` | [cli-backup-sync](../config/skills/cli-backup-sync) | Backup and restore OmniRoute data from the CLI. Trigger incremental snapshots, sync to cloud storage, manage backup schedules, and restore from archive files. |
| <a id="skill-cli-batches"></a>**`cli-batches`** | `omniroute` | [cli-batches](../config/skills/cli-batches) | Submit and monitor batch inference jobs from the CLI. Upload and manage files for batch processing, retrieve results, and integrate batch pipelines with CI/CD wor... |
| <a id="skill-cli-chat"></a>**`cli-chat`** | `omniroute` | [cli-chat](../config/skills/cli-chat) | Send chat completions, stream responses, and start an interactive REPL session from the CLI. Supports all OmniRoute providers, combo routing, and system prompt co... |
| <a id="skill-cli-compression"></a>**`cli-compression`** | `omniroute` | [cli-compression](../config/skills/cli-compression) | Configure and test prompt compression from the CLI. Manage RTK filters, Caveman rules, stacked compression modes, and preview compression output with real prompts. |
| <a id="skill-cli-contexts"></a>**`cli-contexts`** | `omniroute` | [cli-contexts](../config/skills/cli-contexts) | Manage context engineering configurations, RTK filter sets, and conversation sessions from the CLI. Apply context-relay settings and inspect active context pipeli... |
| <a id="skill-cli-cost-usage"></a>**`cli-cost-usage`** | `omniroute` | [cli-cost-usage](../config/skills/cli-cost-usage) | View cost breakdowns, token usage, and call logs from the CLI. Filter by provider, model, or date range. Export usage reports and inspect per-connection spending. |
| <a id="skill-cli-eval"></a>**`cli-eval`** | `omniroute` | [cli-eval](../config/skills/cli-eval) | Create and run evaluation suites, watch live benchmark progress, view scorecards, compare model performance, and integrate eval runs with CI workflows from the CLI. |
| <a id="skill-cli-health"></a>**`cli-health`** | `omniroute` | [cli-health](../config/skills/cli-health) | Check server health, component status, and live metrics from the CLI. Run `health`, `health components`, and `health watch` for a real-time dashboard of circuit b... |
| <a id="skill-cli-keys"></a>**`cli-keys`** | `omniroute` | [cli-keys](../config/skills/cli-keys) | Create, list, rotate, and revoke OmniRoute API keys from the CLI. Manage OAuth flows for provider authentication and inspect key scopes and expiration. |
| <a id="skill-cli-mcp"></a>**`cli-mcp`** | `omniroute` | [cli-mcp](../config/skills/cli-mcp) | Inspect the MCP server status, list registered tools and scopes, run tool invocations, and manage MCP audit logs from the CLI. |
| <a id="skill-cli-models"></a>**`cli-models`** | `omniroute` | [cli-models](../config/skills/cli-models) | Query available AI models, list model aliases, and browse the full model catalog from the CLI. Filter by provider, search by capability, and resolve model name va... |
| <a id="skill-cli-plugins-skills"></a>**`cli-plugins-skills`** | `omniroute` | [cli-plugins-skills](../config/skills/cli-plugins-skills) | Manage Omni Skills (list, install, test, remove), plugins (create, configure), and persistent memory (search, add, clear) from the CLI. |
| <a id="skill-cli-policy-audit"></a>**`cli-policy-audit`** | `omniroute` | [cli-policy-audit](../config/skills/cli-policy-audit) | Inspect audit logs, manage access policies, view telemetry data, and review request history from the CLI. Filter by event type, user, or time range for compliance... |
| <a id="skill-cli-providers"></a>**`cli-providers`** | `omniroute` | [cli-providers](../config/skills/cli-providers) | Manage provider connections from the CLI: list available/configured providers, add, test, test-all, validate, rotate API keys, and view per-provider metrics. |
| <a id="skill-cli-resilience"></a>**`cli-resilience`** | `omniroute` | [cli-resilience](../config/skills/cli-resilience) | Inspect and manage circuit-breaker states, connection cooldowns, quota limits, and backoff levels from the CLI. Reset stuck providers and configure resilience thr... |
| <a id="skill-cli-routing"></a>**`cli-routing`** | `omniroute` | [cli-routing](../config/skills/cli-routing) | Create, list, update, and delete routing combos from the CLI. Test routing strategies, inspect combo metrics, and configure fallback chains interactively. |
| <a id="skill-cli-serve"></a>**`cli-serve`** | `omniroute` | [cli-serve](../config/skills/cli-serve) | Start, stop, and restart the OmniRoute server from the CLI. Manage daemon mode, port configuration, auto-recovery, system tray integration, and the dashboard open... |
| <a id="skill-cli-setup"></a>**`cli-setup`** | `omniroute` | [cli-setup](../config/skills/cli-setup) | Run initial setup, configure global CLI settings, manage environment variables, check for updates, and configure autostart via the CLI setup and config commands. |
| <a id="skill-cli-skill-collector"></a>**`cli-skill-collector`** | `omniroute` | [cli-skill-collector](../config/skills/cli-skill-collector) | Detect installed CLI coding tools (Claude Code, Codex, Cursor, Copilot, Cline and more), search GitHub for matching agent skills, and install them to the detected... |
| <a id="skill-cli-tunnel"></a>**`cli-tunnel`** | `omniroute` | [cli-tunnel](../config/skills/cli-tunnel) | Start and stop tunnel connections (ngrok, Cloudflare, custom) from the CLI. Inspect active tunnel URLs, configure authentication, and test external reachability. |
| <a id="skill-config-codex-cli"></a>**`config-codex-cli`** | `omniroute` | [config-codex-cli](../config/skills/config-codex-cli) | Step-by-step agent workflow to configure the OpenAI Codex CLI on any machine (Linux, macOS, Windows) to use OmniRoute as an OpenAI-compatible backend. Detects OS... |
| <a id="skill-omni-agents-a2a"></a>**`omni-agents-a2a`** | `omniroute` | [omni-agents-a2a](../config/skills/omni-agents-a2a) | Interact with OmniRoute via JSON-RPC 2.0 agent-to-agent protocol. 6 built-in A2A skills: smart-routing, quota-management, provider-discovery, cost-analysis, healt... |
| <a id="skill-omni-api-keys"></a>**`omni-api-keys`** | `omniroute` | [omni-api-keys](../config/skills/omni-api-keys) | Create, list, rotate, and revoke OmniRoute API keys. Control per-key scopes, spending limits, and expiration. Keys gate access to all proxy and management endpoints. |
| <a id="skill-omni-auth"></a>**`omni-auth`** | `omniroute` | [omni-auth](../config/skills/omni-auth) | Manage API key authentication and session tokens. Start here to authenticate requests via Bearer token, obtain session cookies, and configure login requirements f... |
| <a id="skill-omni-budget"></a>**`omni-budget`** | `omniroute` | [omni-budget](../config/skills/omni-budget) | Configure spending limits, token quotas, and rate-limit policies per API key or globally. Inspect current consumption and enforce cost controls across providers. |
| <a id="skill-omni-cache"></a>**`omni-cache`** | `omniroute` | [omni-cache](../config/skills/omni-cache) | Manage the LLM response cache. View cache statistics, clear entries, configure TTL policies, and control semantic-similarity caching thresholds. |
| <a id="skill-omni-cli-tools"></a>**`omni-cli-tools`** | `omniroute` | [omni-cli-tools](../config/skills/omni-cli-tools) | Manage CLI tool integrations exposed via the API. List, configure, and invoke CLI tool plugins that extend OmniRoute's automation surface. |
| <a id="skill-omni-combos-routing"></a>**`omni-combos-routing`** | `omniroute` | [omni-combos-routing](../config/skills/omni-combos-routing) | Create and manage routing combos with 19 strategies (priority, weighted, round-robin, Auto-combo, and more). Configure fallback chains, test routing outcomes, and... |
| <a id="skill-omni-compression"></a>**`omni-compression`** | `omniroute` | [omni-compression](../config/skills/omni-compression) | Configure RTK (command output), Caveman (prose), and stacked compression modes. Manage language packs, custom rules, and test prompt compression reducing tokens b... |
| <a id="skill-omni-context-rtk"></a>**`omni-context-rtk`** | `omniroute` | [omni-context-rtk](../config/skills/omni-context-rtk) | Configure RTK filters, context engineering rules, and context relay settings. Test compression with real prompt samples and manage context transformation pipelines. |
| <a id="skill-omni-db-backups"></a>**`omni-db-backups`** | `omniroute` | [omni-db-backups](../config/skills/omni-db-backups) | Trigger system backups, restore from backup files, and manage the SQLite database lifecycle. Supports export, import, and incremental snapshot strategies. |
| <a id="skill-omni-github-skills"></a>**`omni-github-skills`** | `omniroute` | [omni-github-skills](../config/skills/omni-github-skills) | Search, score, scan, and import agent skills from GitHub repositories that contain SKILL.md, CLAUDE.md, .cursorrules, and similar agent skill files. Discover comm... |
| <a id="skill-omni-inference"></a>**`omni-inference`** | `omniroute` | [omni-inference](../config/skills/omni-inference) | The core OpenAI-compatible inference endpoints: chat completions, embeddings, images, audio (TTS/STT), moderations, rerank, and the Responses API. The primary int... |
| <a id="skill-omni-mcp"></a>**`omni-mcp`** | `omniroute` | [omni-mcp](../config/skills/omni-mcp) | Connect to the OmniRoute MCP server (110 tools, 3 transports: SSE/stdio/HTTP). Covers routing, cache, compression, memory, skills, providers, and audit tools acro... |
| <a id="skill-omni-models"></a>**`omni-models`** | `omniroute` | [omni-models](../config/skills/omni-models) | Query available AI models across all configured providers. List models, resolve model aliases, and browse the full model catalog including provider-specific varia... |
| <a id="skill-omni-providers"></a>**`omni-providers`** | `omniroute` | [omni-providers](../config/skills/omni-providers) | Manage provider connections, API keys, OAuth flows, and connection tests via the REST API. List, add, update, remove, and test AI provider integrations across Omn... |
| <a id="skill-omni-proxies"></a>**`omni-proxies`** | `omniroute` | [omni-proxies](../config/skills/omni-proxies) | Configure HTTP/HTTPS/SOCKS proxies for upstream provider requests. Set per-provider or global proxy rules, test connectivity, and manage proxy rotation. |
| <a id="skill-omni-resilience"></a>**`omni-resilience`** | `omniroute` | [omni-resilience](../config/skills/omni-resilience) | Monitor provider health, circuit-breaker states, p50/p95/p99 latency metrics, and budget guard alerts. Inspect connection cooldowns and model lockouts in real time. |
| <a id="skill-omni-settings"></a>**`omni-settings`** | `omniroute` | [omni-settings](../config/skills/omni-settings) | Read and update global application settings: system prompts, thinking budget, IP filters, payload rules, combo defaults, and require-login configuration. |
| <a id="skill-omni-sync-cloud"></a>**`omni-sync-cloud`** | `omniroute` | [omni-sync-cloud](../config/skills/omni-sync-cloud) | Synchronise OmniRoute configuration, provider connections, and settings to/from cloud storage. Manage cloud worker authentication and remote backup targets. |
| <a id="skill-omni-tunnels"></a>**`omni-tunnels`** | `omniroute` | [omni-tunnels](../config/skills/omni-tunnels) | Create and manage secure tunnels (ngrok, Cloudflare Tunnel, custom) to expose OmniRoute to the internet or share access with remote agents and CI pipelines. |
| <a id="skill-omni-usage-logs"></a>**`omni-usage-logs`** | `omniroute` | [omni-usage-logs](../config/skills/omni-usage-logs) | Access detailed call logs and usage analytics. Filter by provider, model, time range, status, and cost. Export logs and aggregate token usage across all connections. |
| <a id="skill-omni-version-manager"></a>**`omni-version-manager`** | `omniroute` | [omni-version-manager](../config/skills/omni-version-manager) | Install, start, stop, restart, and update embedded services (9Router, CLIProxyAPI). Monitor service status, retrieve logs, and configure auto-start for local-only... |
| <a id="skill-omni-webhooks"></a>**`omni-webhooks`** | `omniroute` | [omni-webhooks](../config/skills/omni-webhooks) | Register, list, test, and remove webhook endpoints. Configure event subscriptions (request.completed, request.failed, quota.exceeded, etc.) and manage delivery re... |

---

## Alphabetical Index of All 291 Skills

All 291 bundled skill definitions across 24 vault domains, A–Z. Eight `core` skills load automatically on both platforms; the remaining 283 vault skills load on demand for progressive-disclosure token efficiency.

<details>
<summary><b>Expand complete A–Z table of all 291 bundled skills</b></summary>

| Skill | Vault domain | Install status | Bundled folder | Catalog entry |
| :--- | :--- | :--- | :--- | :--- |
| [`academic-paper`](#skill-academic-paper) | `academic` | on demand | [academic-paper](../config/skills/academic-paper) | [Details](#skill-academic-paper) |
| [`academic-paper-reviewer`](#skill-academic-paper-reviewer) | `academic` | on demand | [academic-paper-reviewer](../config/skills/academic-paper-reviewer) | [Details](#skill-academic-paper-reviewer) |
| [`academic-pipeline`](#skill-academic-pipeline) | `academic` | on demand | [academic-pipeline](../config/skills/academic-pipeline) | [Details](#skill-academic-pipeline) |
| [`agentskills`](#skill-agentskills) | `engineering` | on demand | [agentskills](../config/skills/agentskills) | [Details](#skill-agentskills) |
| [`ai-behavior-trees-utility-ai`](#skill-ai-behavior-trees-utility-ai) | `gamedev-core` | on demand | [ai-behavior-trees-utility-ai](../config/skills/ai-behavior-trees-utility-ai) | [Details](#skill-ai-behavior-trees-utility-ai) |
| [`algorithmic-art`](#skill-algorithmic-art) | `media-audio` | on demand | [algorithmic-art](../config/skills/algorithmic-art) | [Details](#skill-algorithmic-art) |
| [`anime-fight-directing`](#skill-anime-fight-directing) | `media-audio` | on demand | [anime-fight-directing](../config/skills/anime-fight-directing) | [Details](#skill-anime-fight-directing) |
| [`anti-sycophancy`](#skill-anti-sycophancy) | `engineering` | on demand | [anti-sycophancy](../config/skills/anti-sycophancy) | [Details](#skill-anti-sycophancy) |
| [`api-and-interface-design`](#skill-api-and-interface-design) | `engineering` | on demand | [api-and-interface-design](../config/skills/api-and-interface-design) | [Details](#skill-api-and-interface-design) |
| [`audio-design`](#skill-audio-design) | `gamedev-core` | on demand | [audio-design](../config/skills/audio-design) | [Details](#skill-audio-design) |
| [`benchmark-checklist`](#skill-benchmark-checklist) | `engineering` | on demand | [benchmark-checklist](../config/skills/benchmark-checklist) | [Details](#skill-benchmark-checklist) |
| [`bevy-ecs`](#skill-bevy-ecs) | `other-engines` | on demand | [bevy-ecs](../config/skills/bevy-ecs) | [Details](#skill-bevy-ecs) |
| [`blast-radius`](#skill-blast-radius) | `engineering` | on demand | [blast-radius](../config/skills/blast-radius) | [Details](#skill-blast-radius) |
| [`blender-animation`](#skill-blender-animation) | `blender-3d` | on demand | [blender-animation](../config/skills/blender-animation) | [Details](#skill-blender-animation) |
| [`blender-image-to-3d`](#skill-blender-image-to-3d) | `blender-3d` | on demand | [blender-image-to-3d](../config/skills/blender-image-to-3d) | [Details](#skill-blender-image-to-3d) |
| [`blender-modeling`](#skill-blender-modeling) | `blender-3d` | on demand | [blender-modeling](../config/skills/blender-modeling) | [Details](#skill-blender-modeling) |
| [`brainstorming`](#skill-brainstorming) | `core` | core (auto-loaded) | [brainstorming](../config/skills/brainstorming) | [Details](#skill-brainstorming) |
| [`browser-automation`](#skill-browser-automation) | `web-dev` | on demand | [browser-automation](../config/skills/browser-automation) | [Details](#skill-browser-automation) |
| [`camera-systems`](#skill-camera-systems) | `gamedev-core` | on demand | [camera-systems](../config/skills/camera-systems) | [Details](#skill-camera-systems) |
| [`canvas-design`](#skill-canvas-design) | `media-audio` | on demand | [canvas-design](../config/skills/canvas-design) | [Details](#skill-canvas-design) |
| [`card-game`](#skill-card-game) | `gamedev-genres` | on demand | [card-game](../config/skills/card-game) | [Details](#skill-card-game) |
| [`chisle`](#skill-chisle) | `engineering` | on demand | [chisle](../config/skills/chisle) | [Details](#skill-chisle) |
| [`cli-a2a`](#skill-cli-a2a) | `omniroute` | on demand | [cli-a2a](../config/skills/cli-a2a) | [Details](#skill-cli-a2a) |
| [`cli-backup-sync`](#skill-cli-backup-sync) | `omniroute` | on demand | [cli-backup-sync](../config/skills/cli-backup-sync) | [Details](#skill-cli-backup-sync) |
| [`cli-batches`](#skill-cli-batches) | `omniroute` | on demand | [cli-batches](../config/skills/cli-batches) | [Details](#skill-cli-batches) |
| [`cli-chat`](#skill-cli-chat) | `omniroute` | on demand | [cli-chat](../config/skills/cli-chat) | [Details](#skill-cli-chat) |
| [`cli-compression`](#skill-cli-compression) | `omniroute` | on demand | [cli-compression](../config/skills/cli-compression) | [Details](#skill-cli-compression) |
| [`cli-contexts`](#skill-cli-contexts) | `omniroute` | on demand | [cli-contexts](../config/skills/cli-contexts) | [Details](#skill-cli-contexts) |
| [`cli-cost-usage`](#skill-cli-cost-usage) | `omniroute` | on demand | [cli-cost-usage](../config/skills/cli-cost-usage) | [Details](#skill-cli-cost-usage) |
| [`cli-eval`](#skill-cli-eval) | `omniroute` | on demand | [cli-eval](../config/skills/cli-eval) | [Details](#skill-cli-eval) |
| [`cli-health`](#skill-cli-health) | `omniroute` | on demand | [cli-health](../config/skills/cli-health) | [Details](#skill-cli-health) |
| [`cli-keys`](#skill-cli-keys) | `omniroute` | on demand | [cli-keys](../config/skills/cli-keys) | [Details](#skill-cli-keys) |
| [`cli-mcp`](#skill-cli-mcp) | `omniroute` | on demand | [cli-mcp](../config/skills/cli-mcp) | [Details](#skill-cli-mcp) |
| [`cli-models`](#skill-cli-models) | `omniroute` | on demand | [cli-models](../config/skills/cli-models) | [Details](#skill-cli-models) |
| [`cli-plugins-skills`](#skill-cli-plugins-skills) | `omniroute` | on demand | [cli-plugins-skills](../config/skills/cli-plugins-skills) | [Details](#skill-cli-plugins-skills) |
| [`cli-policy-audit`](#skill-cli-policy-audit) | `omniroute` | on demand | [cli-policy-audit](../config/skills/cli-policy-audit) | [Details](#skill-cli-policy-audit) |
| [`cli-providers`](#skill-cli-providers) | `omniroute` | on demand | [cli-providers](../config/skills/cli-providers) | [Details](#skill-cli-providers) |
| [`cli-resilience`](#skill-cli-resilience) | `omniroute` | on demand | [cli-resilience](../config/skills/cli-resilience) | [Details](#skill-cli-resilience) |
| [`cli-routing`](#skill-cli-routing) | `omniroute` | on demand | [cli-routing](../config/skills/cli-routing) | [Details](#skill-cli-routing) |
| [`cli-serve`](#skill-cli-serve) | `omniroute` | on demand | [cli-serve](../config/skills/cli-serve) | [Details](#skill-cli-serve) |
| [`cli-setup`](#skill-cli-setup) | `omniroute` | on demand | [cli-setup](../config/skills/cli-setup) | [Details](#skill-cli-setup) |
| [`cli-skill-collector`](#skill-cli-skill-collector) | `omniroute` | on demand | [cli-skill-collector](../config/skills/cli-skill-collector) | [Details](#skill-cli-skill-collector) |
| [`cli-tunnel`](#skill-cli-tunnel) | `omniroute` | on demand | [cli-tunnel](../config/skills/cli-tunnel) | [Details](#skill-cli-tunnel) |
| [`code-review`](#skill-code-review) | `core` | core (auto-loaded) | [code-review](../config/skills/code-review) | [Details](#skill-code-review) |
| [`code-simplification`](#skill-code-simplification) | `engineering` | on demand | [code-simplification](../config/skills/code-simplification) | [Details](#skill-code-simplification) |
| [`codebase-design`](#skill-codebase-design) | `engineering` | on demand | [codebase-design](../config/skills/codebase-design) | [Details](#skill-codebase-design) |
| [`codebase-onboarding`](#skill-codebase-onboarding) | `engineering` | on demand | [codebase-onboarding](../config/skills/codebase-onboarding) | [Details](#skill-codebase-onboarding) |
| [`config-codex-cli`](#skill-config-codex-cli) | `omniroute` | on demand | [config-codex-cli](../config/skills/config-codex-cli) | [Details](#skill-config-codex-cli) |
| [`context-budget`](#skill-context-budget) | `engineering` | on demand | [context-budget](../config/skills/context-budget) | [Details](#skill-context-budget) |
| [`context-engineering`](#skill-context-engineering) | `engineering` | on demand | [context-engineering](../config/skills/context-engineering) | [Details](#skill-context-engineering) |
| [`correct`](#skill-correct) | `engineering` | on demand | [correct](../config/skills/correct) | [Details](#skill-correct) |
| [`create-design-md`](#skill-create-design-md) | `web-dev` | on demand | [create-design-md](../config/skills/create-design-md) | [Details](#skill-create-design-md) |
| [`create-game-assets`](#skill-create-game-assets) | `gamedev-core` | on demand | [create-game-assets](../config/skills/create-game-assets) | [Details](#skill-create-game-assets) |
| [`creative-direction`](#skill-creative-direction) | `design-creative` | on demand | [creative-direction](../config/skills/creative-direction) | [Details](#skill-creative-direction) |
| [`data-analyze`](#skill-data-analyze) | `data-science` | on demand | [data-analyze](../config/skills/data-analyze) | [Details](#skill-data-analyze) |
| [`data-build-dashboard`](#skill-data-build-dashboard) | `data-science` | on demand | [data-build-dashboard](../config/skills/data-build-dashboard) | [Details](#skill-data-build-dashboard) |
| [`data-context-extractor`](#skill-data-context-extractor) | `data-science` | on demand | [data-context-extractor](../config/skills/data-context-extractor) | [Details](#skill-data-context-extractor) |
| [`data-create-viz`](#skill-data-create-viz) | `data-science` | on demand | [data-create-viz](../config/skills/data-create-viz) | [Details](#skill-data-create-viz) |
| [`data-explore-data`](#skill-data-explore-data) | `data-science` | on demand | [data-explore-data](../config/skills/data-explore-data) | [Details](#skill-data-explore-data) |
| [`data-science-tutor`](#skill-data-science-tutor) | `data-science` | on demand | [data-science-tutor](../config/skills/data-science-tutor) | [Details](#skill-data-science-tutor) |
| [`data-sql-queries`](#skill-data-sql-queries) | `data-science` | on demand | [data-sql-queries](../config/skills/data-sql-queries) | [Details](#skill-data-sql-queries) |
| [`data-statistical-analysis`](#skill-data-statistical-analysis) | `data-science` | on demand | [data-statistical-analysis](../config/skills/data-statistical-analysis) | [Details](#skill-data-statistical-analysis) |
| [`data-validate-data`](#skill-data-validate-data) | `data-science` | on demand | [data-validate-data](../config/skills/data-validate-data) | [Details](#skill-data-validate-data) |
| [`data-visualization`](#skill-data-visualization) | `data-science` | on demand | [data-visualization](../config/skills/data-visualization) | [Details](#skill-data-visualization) |
| [`data-write-query`](#skill-data-write-query) | `data-science` | on demand | [data-write-query](../config/skills/data-write-query) | [Details](#skill-data-write-query) |
| [`database-migrations`](#skill-database-migrations) | `engineering` | on demand | [database-migrations](../config/skills/database-migrations) | [Details](#skill-database-migrations) |
| [`debugging-and-error-recovery`](#skill-debugging-and-error-recovery) | `verification-debugging` | on demand | [debugging-and-error-recovery](../config/skills/debugging-and-error-recovery) | [Details](#skill-debugging-and-error-recovery) |
| [`debugging-strategies`](#skill-debugging-strategies) | `verification-debugging` | on demand | [debugging-strategies](../config/skills/debugging-strategies) | [Details](#skill-debugging-strategies) |
| [`deep-research`](#skill-deep-research) | `academic` | on demand | [deep-research](../config/skills/deep-research) | [Details](#skill-deep-research) |
| [`defold-core`](#skill-defold-core) | `other-engines` | on demand | [defold-core](../config/skills/defold-core) | [Details](#skill-defold-core) |
| [`deployment-patterns`](#skill-deployment-patterns) | `engineering` | on demand | [deployment-patterns](../config/skills/deployment-patterns) | [Details](#skill-deployment-patterns) |
| [`design-game-encounters`](#skill-design-game-encounters) | `blender-3d` | on demand | [design-game-encounters](../config/skills/design-game-encounters) | [Details](#skill-design-game-encounters) |
| [`design-quality`](#skill-design-quality) | `web-dev` | on demand | [design-quality](../config/skills/design-quality) | [Details](#skill-design-quality) |
| [`desktop-control`](#skill-desktop-control) | `engineering` | on demand | [desktop-control](../config/skills/desktop-control) | [Details](#skill-desktop-control) |
| [`desktop-ricing-design`](#skill-desktop-ricing-design) | `design-creative` | on demand | [desktop-ricing-design](../config/skills/desktop-ricing-design) | [Details](#skill-desktop-ricing-design) |
| [`deslop`](#skill-deslop) | `engineering` | on demand | [deslop](../config/skills/deslop) | [Details](#skill-deslop) |
| [`dialogue-systems`](#skill-dialogue-systems) | `gamedev-core` | on demand | [dialogue-systems](../config/skills/dialogue-systems) | [Details](#skill-dialogue-systems) |
| [`docker-infra`](#skill-docker-infra) | `engineering` | on demand | [docker-infra](../config/skills/docker-infra) | [Details](#skill-docker-infra) |
| [`documentation-lookup`](#skill-documentation-lookup) | `engineering` | on demand | [documentation-lookup](../config/skills/documentation-lookup) | [Details](#skill-documentation-lookup) |
| [`docx`](#skill-docx) | `data-science` | on demand | [docx](../config/skills/docx) | [Details](#skill-docx) |
| [`doubt-driven-development`](#skill-doubt-driven-development) | `engineering` | on demand | [doubt-driven-development](../config/skills/doubt-driven-development) | [Details](#skill-doubt-driven-development) |
| [`dual-viewport-ui`](#skill-dual-viewport-ui) | `minecraft` | on demand | [dual-viewport-ui](../config/skills/dual-viewport-ui) | [Details](#skill-dual-viewport-ui) |
| [`ebitengine-game`](#skill-ebitengine-game) | `other-engines` | on demand | [ebitengine-game](../config/skills/ebitengine-game) | [Details](#skill-ebitengine-game) |
| [`edge-tts`](#skill-edge-tts) | `media-audio` | on demand | [edge-tts](../config/skills/edge-tts) | [Details](#skill-edge-tts) |
| [`engineering-principles`](#skill-engineering-principles) | `engineering` | on demand | [engineering-principles](../config/skills/engineering-principles) | [Details](#skill-engineering-principles) |
| [`experiment-and-inference`](#skill-experiment-and-inference) | `data-science` | on demand | [experiment-and-inference](../config/skills/experiment-and-inference) | [Details](#skill-experiment-and-inference) |
| [`ffmpeg`](#skill-ffmpeg) | `media-audio` | on demand | [ffmpeg](../config/skills/ffmpeg) | [Details](#skill-ffmpeg) |
| [`find-skills`](#skill-find-skills) | `core` | core (auto-loaded) | [find-skills](../config/skills/find-skills) | [Details](#skill-find-skills) |
| [`fps-shooter`](#skill-fps-shooter) | `gamedev-genres` | on demand | [fps-shooter](../config/skills/fps-shooter) | [Details](#skill-fps-shooter) |
| [`frontend-design`](#skill-frontend-design) | `web-dev` | on demand | [frontend-design](../config/skills/frontend-design) | [Details](#skill-frontend-design) |
| [`game-ai`](#skill-game-ai) | `gamedev-core` | on demand | [game-ai](../config/skills/game-ai) | [Details](#skill-game-ai) |
| [`game-docs`](#skill-game-docs) | `gamedev-workflows` | on demand | [game-docs](../config/skills/game-docs) | [Details](#skill-game-docs) |
| [`game-feel`](#skill-game-feel) | `gamedev-core` | on demand | [game-feel](../config/skills/game-feel) | [Details](#skill-game-feel) |
| [`game-jam`](#skill-game-jam) | `gamedev-workflows` | on demand | [game-jam](../config/skills/game-jam) | [Details](#skill-game-jam) |
| [`game-loop`](#skill-game-loop) | `gamedev-workflows` | on demand | [game-loop](../config/skills/game-loop) | [Details](#skill-game-loop) |
| [`game-ui-ux`](#skill-game-ui-ux) | `gamedev-core` | on demand | [game-ui-ux](../config/skills/game-ui-ux) | [Details](#skill-game-ui-ux) |
| [`game-visuals`](#skill-game-visuals) | `gamedev-core` | on demand | [game-visuals](../config/skills/game-visuals) | [Details](#skill-game-visuals) |
| [`geo-sleuth`](#skill-geo-sleuth) | `engineering` | on demand | [geo-sleuth](../config/skills/geo-sleuth) | [Details](#skill-geo-sleuth) |
| [`git-conflict-resolver`](#skill-git-conflict-resolver) | `engineering` | on demand | [git-conflict-resolver](../config/skills/git-conflict-resolver) | [Details](#skill-git-conflict-resolver) |
| [`git-workflow`](#skill-git-workflow) | `core` | core (auto-loaded) | [git-workflow](../config/skills/git-workflow) | [Details](#skill-git-workflow) |
| [`godogen-asset-gen`](#skill-godogen-asset-gen) | `gamedev-core` | on demand | [godogen-asset-gen](../config/skills/godogen-asset-gen) | [Details](#skill-godogen-asset-gen) |
| [`godogen-engine-guide`](#skill-godogen-engine-guide) | `gamedev-core` | on demand | [godogen-engine-guide](../config/skills/godogen-engine-guide) | [Details](#skill-godogen-engine-guide) |
| [`godot-2d-movement`](#skill-godot-2d-movement) | `godot` | on demand | [godot-2d-movement](../config/skills/godot-2d-movement) | [Details](#skill-godot-2d-movement) |
| [`godot-3d-essentials`](#skill-godot-3d-essentials) | `godot` | on demand | [godot-3d-essentials](../config/skills/godot-3d-essentials) | [Details](#skill-godot-3d-essentials) |
| [`godot-animation`](#skill-godot-animation) | `godot` | on demand | [godot-animation](../config/skills/godot-animation) | [Details](#skill-godot-animation) |
| [`godot-audio`](#skill-godot-audio) | `godot` | on demand | [godot-audio](../config/skills/godot-audio) | [Details](#skill-godot-audio) |
| [`godot-csharp`](#skill-godot-csharp) | `godot` | on demand | [godot-csharp](../config/skills/godot-csharp) | [Details](#skill-godot-csharp) |
| [`godot-effekseer`](#skill-godot-effekseer) | `godot` | on demand | [godot-effekseer](../config/skills/godot-effekseer) | [Details](#skill-godot-effekseer) |
| [`godot-export`](#skill-godot-export) | `godot` | on demand | [godot-export](../config/skills/godot-export) | [Details](#skill-godot-export) |
| [`godot-gdscript`](#skill-godot-gdscript) | `godot` | on demand | [godot-gdscript](../config/skills/godot-gdscript) | [Details](#skill-godot-gdscript) |
| [`godot-gdscript-headless-testing`](#skill-godot-gdscript-headless-testing) | `godot` | on demand | [godot-gdscript-headless-testing](../config/skills/godot-gdscript-headless-testing) | [Details](#skill-godot-gdscript-headless-testing) |
| [`godot-jolt-physics`](#skill-godot-jolt-physics) | `godot` | on demand | [godot-jolt-physics](../config/skills/godot-jolt-physics) | [Details](#skill-godot-jolt-physics) |
| [`godot-multiplayer`](#skill-godot-multiplayer) | `godot` | on demand | [godot-multiplayer](../config/skills/godot-multiplayer) | [Details](#skill-godot-multiplayer) |
| [`godot-navigation-recast`](#skill-godot-navigation-recast) | `godot` | on demand | [godot-navigation-recast](../config/skills/godot-navigation-recast) | [Details](#skill-godot-navigation-recast) |
| [`godot-nodes-scenes`](#skill-godot-nodes-scenes) | `godot` | on demand | [godot-nodes-scenes](../config/skills/godot-nodes-scenes) | [Details](#skill-godot-nodes-scenes) |
| [`godot-physics`](#skill-godot-physics) | `godot` | on demand | [godot-physics](../config/skills/godot-physics) | [Details](#skill-godot-physics) |
| [`godot-resources`](#skill-godot-resources) | `godot` | on demand | [godot-resources](../config/skills/godot-resources) | [Details](#skill-godot-resources) |
| [`godot-shaders`](#skill-godot-shaders) | `godot` | on demand | [godot-shaders](../config/skills/godot-shaders) | [Details](#skill-godot-shaders) |
| [`godot-signals-groups`](#skill-godot-signals-groups) | `godot` | on demand | [godot-signals-groups](../config/skills/godot-signals-groups) | [Details](#skill-godot-signals-groups) |
| [`godot-terrain3d`](#skill-godot-terrain3d) | `godot` | on demand | [godot-terrain3d](../config/skills/godot-terrain3d) | [Details](#skill-godot-terrain3d) |
| [`godot-tilemap`](#skill-godot-tilemap) | `godot` | on demand | [godot-tilemap](../config/skills/godot-tilemap) | [Details](#skill-godot-tilemap) |
| [`godot-ui-control`](#skill-godot-ui-control) | `godot` | on demand | [godot-ui-control](../config/skills/godot-ui-control) | [Details](#skill-godot-ui-control) |
| [`godot-voxel-tools`](#skill-godot-voxel-tools) | `godot` | on demand | [godot-voxel-tools](../config/skills/godot-voxel-tools) | [Details](#skill-godot-voxel-tools) |
| [`godot4-dev`](#skill-godot4-dev) | `godot` | on demand | [godot4-dev](../config/skills/godot4-dev) | [Details](#skill-godot4-dev) |
| [`graphify`](#skill-graphify) | `engineering` | on demand | [graphify](../config/skills/graphify) | [Details](#skill-graphify) |
| [`higgsfield-video-explainer`](#skill-higgsfield-video-explainer) | `media-audio` | on demand | [higgsfield-video-explainer](../config/skills/higgsfield-video-explainer) | [Details](#skill-higgsfield-video-explainer) |
| [`hyperframes`](#skill-hyperframes) | `media-audio` | on demand | [hyperframes](../config/skills/hyperframes) | [Details](#skill-hyperframes) |
| [`image-to-video`](#skill-image-to-video) | `media-audio` | on demand | [image-to-video](../config/skills/image-to-video) | [Details](#skill-image-to-video) |
| [`incident-triage`](#skill-incident-triage) | `productivity` | on demand | [incident-triage](../config/skills/incident-triage) | [Details](#skill-incident-triage) |
| [`input-systems`](#skill-input-systems) | `gamedev-core` | on demand | [input-systems](../config/skills/input-systems) | [Details](#skill-input-systems) |
| [`itch-publish`](#skill-itch-publish) | `gamedev-workflows` | on demand | [itch-publish](../config/skills/itch-publish) | [Details](#skill-itch-publish) |
| [`kling-t2v-cinematography`](#skill-kling-t2v-cinematography) | `media-audio` | on demand | [kling-t2v-cinematography](../config/skills/kling-t2v-cinematography) | [Details](#skill-kling-t2v-cinematography) |
| [`level-design`](#skill-level-design) | `gamedev-core` | on demand | [level-design](../config/skills/level-design) | [Details](#skill-level-design) |
| [`line-art-animation`](#skill-line-art-animation) | `media-audio` | on demand | [line-art-animation](../config/skills/line-art-animation) | [Details](#skill-line-art-animation) |
| [`love2d-core`](#skill-love2d-core) | `other-engines` | on demand | [love2d-core](../config/skills/love2d-core) | [Details](#skill-love2d-core) |
| [`markitdown`](#skill-markitdown) | `data-science` | on demand | [markitdown](../config/skills/markitdown) | [Details](#skill-markitdown) |
| [`mcfunction-builder`](#skill-mcfunction-builder) | `minecraft` | on demand | [mcfunction-builder](../config/skills/mcfunction-builder) | [Details](#skill-mcfunction-builder) |
| [`mcp-builder`](#skill-mcp-builder) | `engineering` | on demand | [mcp-builder](../config/skills/mcp-builder) | [Details](#skill-mcp-builder) |
| [`memory-import`](#skill-memory-import) | `engineering` | on demand | [memory-import](../config/skills/memory-import) | [Details](#skill-memory-import) |
| [`minecraft-datapack`](#skill-minecraft-datapack) | `minecraft` | on demand | [minecraft-datapack](../config/skills/minecraft-datapack) | [Details](#skill-minecraft-datapack) |
| [`minecraft-modding`](#skill-minecraft-modding) | `minecraft` | on demand | [minecraft-modding](../config/skills/minecraft-modding) | [Details](#skill-minecraft-modding) |
| [`minecraft-resource-pack`](#skill-minecraft-resource-pack) | `minecraft` | on demand | [minecraft-resource-pack](../config/skills/minecraft-resource-pack) | [Details](#skill-minecraft-resource-pack) |
| [`ml-workflow`](#skill-ml-workflow) | `data-science` | on demand | [ml-workflow](../config/skills/ml-workflow) | [Details](#skill-ml-workflow) |
| [`model-routing-economy`](#skill-model-routing-economy) | `token-efficiency` | on demand | [model-routing-economy](../config/skills/model-routing-economy) | [Details](#skill-model-routing-economy) |
| [`modern-web-guidance`](#skill-modern-web-guidance) | `web-dev` | on demand | [modern-web-guidance](../config/skills/modern-web-guidance) | [Details](#skill-modern-web-guidance) |
| [`motion-doctrine`](#skill-motion-doctrine) | `media-audio` | on demand | [motion-doctrine](../config/skills/motion-doctrine) | [Details](#skill-motion-doctrine) |
| [`no-comments`](#skill-no-comments) | `engineering` | on demand | [no-comments](../config/skills/no-comments) | [Details](#skill-no-comments) |
| [`omni-agents-a2a`](#skill-omni-agents-a2a) | `omniroute` | on demand | [omni-agents-a2a](../config/skills/omni-agents-a2a) | [Details](#skill-omni-agents-a2a) |
| [`omni-api-keys`](#skill-omni-api-keys) | `omniroute` | on demand | [omni-api-keys](../config/skills/omni-api-keys) | [Details](#skill-omni-api-keys) |
| [`omni-auth`](#skill-omni-auth) | `omniroute` | on demand | [omni-auth](../config/skills/omni-auth) | [Details](#skill-omni-auth) |
| [`omni-budget`](#skill-omni-budget) | `omniroute` | on demand | [omni-budget](../config/skills/omni-budget) | [Details](#skill-omni-budget) |
| [`omni-cache`](#skill-omni-cache) | `omniroute` | on demand | [omni-cache](../config/skills/omni-cache) | [Details](#skill-omni-cache) |
| [`omni-cli-tools`](#skill-omni-cli-tools) | `omniroute` | on demand | [omni-cli-tools](../config/skills/omni-cli-tools) | [Details](#skill-omni-cli-tools) |
| [`omni-combos-routing`](#skill-omni-combos-routing) | `omniroute` | on demand | [omni-combos-routing](../config/skills/omni-combos-routing) | [Details](#skill-omni-combos-routing) |
| [`omni-compression`](#skill-omni-compression) | `omniroute` | on demand | [omni-compression](../config/skills/omni-compression) | [Details](#skill-omni-compression) |
| [`omni-context-rtk`](#skill-omni-context-rtk) | `omniroute` | on demand | [omni-context-rtk](../config/skills/omni-context-rtk) | [Details](#skill-omni-context-rtk) |
| [`omni-db-backups`](#skill-omni-db-backups) | `omniroute` | on demand | [omni-db-backups](../config/skills/omni-db-backups) | [Details](#skill-omni-db-backups) |
| [`omni-github-skills`](#skill-omni-github-skills) | `omniroute` | on demand | [omni-github-skills](../config/skills/omni-github-skills) | [Details](#skill-omni-github-skills) |
| [`omni-inference`](#skill-omni-inference) | `omniroute` | on demand | [omni-inference](../config/skills/omni-inference) | [Details](#skill-omni-inference) |
| [`omni-mcp`](#skill-omni-mcp) | `omniroute` | on demand | [omni-mcp](../config/skills/omni-mcp) | [Details](#skill-omni-mcp) |
| [`omni-models`](#skill-omni-models) | `omniroute` | on demand | [omni-models](../config/skills/omni-models) | [Details](#skill-omni-models) |
| [`omni-providers`](#skill-omni-providers) | `omniroute` | on demand | [omni-providers](../config/skills/omni-providers) | [Details](#skill-omni-providers) |
| [`omni-proxies`](#skill-omni-proxies) | `omniroute` | on demand | [omni-proxies](../config/skills/omni-proxies) | [Details](#skill-omni-proxies) |
| [`omni-resilience`](#skill-omni-resilience) | `omniroute` | on demand | [omni-resilience](../config/skills/omni-resilience) | [Details](#skill-omni-resilience) |
| [`omni-settings`](#skill-omni-settings) | `omniroute` | on demand | [omni-settings](../config/skills/omni-settings) | [Details](#skill-omni-settings) |
| [`omni-sync-cloud`](#skill-omni-sync-cloud) | `omniroute` | on demand | [omni-sync-cloud](../config/skills/omni-sync-cloud) | [Details](#skill-omni-sync-cloud) |
| [`omni-tunnels`](#skill-omni-tunnels) | `omniroute` | on demand | [omni-tunnels](../config/skills/omni-tunnels) | [Details](#skill-omni-tunnels) |
| [`omni-usage-logs`](#skill-omni-usage-logs) | `omniroute` | on demand | [omni-usage-logs](../config/skills/omni-usage-logs) | [Details](#skill-omni-usage-logs) |
| [`omni-version-manager`](#skill-omni-version-manager) | `omniroute` | on demand | [omni-version-manager](../config/skills/omni-version-manager) | [Details](#skill-omni-version-manager) |
| [`omni-webhooks`](#skill-omni-webhooks) | `omniroute` | on demand | [omni-webhooks](../config/skills/omni-webhooks) | [Details](#skill-omni-webhooks) |
| [`opencode-zenith-ops`](#skill-opencode-zenith-ops) | `verification-debugging` | on demand | [opencode-zenith-ops](../config/skills/opencode-zenith-ops) | [Details](#skill-opencode-zenith-ops) |
| [`output-skill`](#skill-output-skill) | `engineering` | on demand | [output-skill](../config/skills/output-skill) | [Details](#skill-output-skill) |
| [`owasp-security`](#skill-owasp-security) | `engineering` | on demand | [owasp-security](../config/skills/owasp-security) | [Details](#skill-owasp-security) |
| [`parallel-debugging`](#skill-parallel-debugging) | `verification-debugging` | on demand | [parallel-debugging](../config/skills/parallel-debugging) | [Details](#skill-parallel-debugging) |
| [`pdf`](#skill-pdf) | `data-science` | on demand | [pdf](../config/skills/pdf) | [Details](#skill-pdf) |
| [`performance-optimization`](#skill-performance-optimization) | `gamedev-core` | on demand | [performance-optimization](../config/skills/performance-optimization) | [Details](#skill-performance-optimization) |
| [`performance-profiling`](#skill-performance-profiling) | `engineering` | on demand | [performance-profiling](../config/skills/performance-profiling) | [Details](#skill-performance-profiling) |
| [`phaser-arcade-physics`](#skill-phaser-arcade-physics) | `web-engines` | on demand | [phaser-arcade-physics](../config/skills/phaser-arcade-physics) | [Details](#skill-phaser-arcade-physics) |
| [`phaser-core`](#skill-phaser-core) | `web-engines` | on demand | [phaser-core](../config/skills/phaser-core) | [Details](#skill-phaser-core) |
| [`physics-tuning`](#skill-physics-tuning) | `gamedev-core` | on demand | [physics-tuning](../config/skills/physics-tuning) | [Details](#skill-physics-tuning) |
| [`pixijs-rendering`](#skill-pixijs-rendering) | `web-engines` | on demand | [pixijs-rendering](../config/skills/pixijs-rendering) | [Details](#skill-pixijs-rendering) |
| [`plans`](#skill-plans) | `core` | core (auto-loaded) | [plans](../config/skills/plans) | [Details](#skill-plans) |
| [`platformer`](#skill-platformer) | `gamedev-genres` | on demand | [platformer](../config/skills/platformer) | [Details](#skill-platformer) |
| [`playwright-best-practices`](#skill-playwright-best-practices) | `verification-debugging` | on demand | [playwright-best-practices](../config/skills/playwright-best-practices) | [Details](#skill-playwright-best-practices) |
| [`ponytail`](#skill-ponytail) | `engineering` | on demand | [ponytail](../config/skills/ponytail) | [Details](#skill-ponytail) |
| [`ponytail-debt`](#skill-ponytail-debt) | `engineering` | on demand | [ponytail-debt](../config/skills/ponytail-debt) | [Details](#skill-ponytail-debt) |
| [`portfolio-project-builder`](#skill-portfolio-project-builder) | `data-science` | on demand | [portfolio-project-builder](../config/skills/portfolio-project-builder) | [Details](#skill-portfolio-project-builder) |
| [`pptx`](#skill-pptx) | `data-science` | on demand | [pptx](../config/skills/pptx) | [Details](#skill-pptx) |
| [`problem-decomposition`](#skill-problem-decomposition) | `productivity` | on demand | [problem-decomposition](../config/skills/problem-decomposition) | [Details](#skill-problem-decomposition) |
| [`procedural-gen`](#skill-procedural-gen) | `gamedev-core` | on demand | [procedural-gen](../config/skills/procedural-gen) | [Details](#skill-procedural-gen) |
| [`procedural-sfx`](#skill-procedural-sfx) | `gamedev-core` | on demand | [procedural-sfx](../config/skills/procedural-sfx) | [Details](#skill-procedural-sfx) |
| [`production-hardening`](#skill-production-hardening) | `engineering` | on demand | [production-hardening](../config/skills/production-hardening) | [Details](#skill-production-hardening) |
| [`prompt-architect`](#skill-prompt-architect) | `prompt-engineering` | on demand | [prompt-architect](../config/skills/prompt-architect) | [Details](#skill-prompt-architect) |
| [`prompt-cache-engineering`](#skill-prompt-cache-engineering) | `token-efficiency` | on demand | [prompt-cache-engineering](../config/skills/prompt-cache-engineering) | [Details](#skill-prompt-cache-engineering) |
| [`prompt-optimizer`](#skill-prompt-optimizer) | `prompt-engineering` | on demand | [prompt-optimizer](../config/skills/prompt-optimizer) | [Details](#skill-prompt-optimizer) |
| [`prototype-fast`](#skill-prototype-fast) | `gamedev-workflows` | on demand | [prototype-fast](../config/skills/prototype-fast) | [Details](#skill-prototype-fast) |
| [`publishing-release`](#skill-publishing-release) | `engineering` | on demand | [publishing-release](../config/skills/publishing-release) | [Details](#skill-publishing-release) |
| [`puzzle`](#skill-puzzle) | `gamedev-genres` | on demand | [puzzle](../config/skills/puzzle) | [Details](#skill-puzzle) |
| [`pygame-core`](#skill-pygame-core) | `other-engines` | on demand | [pygame-core](../config/skills/pygame-core) | [Details](#skill-pygame-core) |
| [`rea`](#skill-rea) | `engineering` | on demand | [rea](../config/skills/rea) | [Details](#skill-rea) |
| [`remotion-best-practices`](#skill-remotion-best-practices) | `media-audio` | on demand | [remotion-best-practices](../config/skills/remotion-best-practices) | [Details](#skill-remotion-best-practices) |
| [`remotion-create`](#skill-remotion-create) | `media-audio` | on demand | [remotion-create](../config/skills/remotion-create) | [Details](#skill-remotion-create) |
| [`remotion-markup`](#skill-remotion-markup) | `media-audio` | on demand | [remotion-markup](../config/skills/remotion-markup) | [Details](#skill-remotion-markup) |
| [`remotion-render`](#skill-remotion-render) | `media-audio` | on demand | [remotion-render](../config/skills/remotion-render) | [Details](#skill-remotion-render) |
| [`remotion-studio`](#skill-remotion-studio) | `media-audio` | on demand | [remotion-studio](../config/skills/remotion-studio) | [Details](#skill-remotion-studio) |
| [`research-deep`](#skill-research-deep) | `academic` | on demand | [research-deep](../config/skills/research-deep) | [Details](#skill-research-deep) |
| [`research-lookup`](#skill-research-lookup) | `academic` | on demand | [research-lookup](../config/skills/research-lookup) | [Details](#skill-research-lookup) |
| [`research-report`](#skill-research-report) | `academic` | on demand | [research-report](../config/skills/research-report) | [Details](#skill-research-report) |
| [`reverse-any-video`](#skill-reverse-any-video) | `media-audio` | on demand | [reverse-any-video](../config/skills/reverse-any-video) | [Details](#skill-reverse-any-video) |
| [`roblox-characters`](#skill-roblox-characters) | `roblox` | on demand | [roblox-characters](../config/skills/roblox-characters) | [Details](#skill-roblox-characters) |
| [`roblox-datastores`](#skill-roblox-datastores) | `roblox` | on demand | [roblox-datastores](../config/skills/roblox-datastores) | [Details](#skill-roblox-datastores) |
| [`roblox-luau`](#skill-roblox-luau) | `roblox` | on demand | [roblox-luau](../config/skills/roblox-luau) | [Details](#skill-roblox-luau) |
| [`roblox-networking`](#skill-roblox-networking) | `roblox` | on demand | [roblox-networking](../config/skills/roblox-networking) | [Details](#skill-roblox-networking) |
| [`roblox-physics`](#skill-roblox-physics) | `roblox` | on demand | [roblox-physics](../config/skills/roblox-physics) | [Details](#skill-roblox-physics) |
| [`roblox-simulator-economy`](#skill-roblox-simulator-economy) | `roblox` | on demand | [roblox-simulator-economy](../config/skills/roblox-simulator-economy) | [Details](#skill-roblox-simulator-economy) |
| [`roblox-studio-dev`](#skill-roblox-studio-dev) | `roblox` | on demand | [roblox-studio-dev](../config/skills/roblox-studio-dev) | [Details](#skill-roblox-studio-dev) |
| [`roblox-studio-workflow`](#skill-roblox-studio-workflow) | `roblox` | on demand | [roblox-studio-workflow](../config/skills/roblox-studio-workflow) | [Details](#skill-roblox-studio-workflow) |
| [`roblox-ui`](#skill-roblox-ui) | `roblox` | on demand | [roblox-ui](../config/skills/roblox-ui) | [Details](#skill-roblox-ui) |
| [`roguelike`](#skill-roguelike) | `gamedev-genres` | on demand | [roguelike](../config/skills/roguelike) | [Details](#skill-roguelike) |
| [`rpg`](#skill-rpg) | `gamedev-genres` | on demand | [rpg](../config/skills/rpg) | [Details](#skill-rpg) |
| [`ruflo`](#skill-ruflo) | `engineering` | on demand | [ruflo](../config/skills/ruflo) | [Details](#skill-ruflo) |
| [`save-systems`](#skill-save-systems) | `gamedev-core` | on demand | [save-systems](../config/skills/save-systems) | [Details](#skill-save-systems) |
| [`schema-to-type`](#skill-schema-to-type) | `web-dev` | on demand | [schema-to-type](../config/skills/schema-to-type) | [Details](#skill-schema-to-type) |
| [`scientific-brainstorming`](#skill-scientific-brainstorming) | `academic` | on demand | [scientific-brainstorming](../config/skills/scientific-brainstorming) | [Details](#skill-scientific-brainstorming) |
| [`scientific-critical-thinking`](#skill-scientific-critical-thinking) | `academic` | on demand | [scientific-critical-thinking](../config/skills/scientific-critical-thinking) | [Details](#skill-scientific-critical-thinking) |
| [`scientific-slides`](#skill-scientific-slides) | `academic` | on demand | [scientific-slides](../config/skills/scientific-slides) | [Details](#skill-scientific-slides) |
| [`scientific-visualization`](#skill-scientific-visualization) | `academic` | on demand | [scientific-visualization](../config/skills/scientific-visualization) | [Details](#skill-scientific-visualization) |
| [`scientific-writing`](#skill-scientific-writing) | `academic` | on demand | [scientific-writing](../config/skills/scientific-writing) | [Details](#skill-scientific-writing) |
| [`seedance-v2`](#skill-seedance-v2) | `media-audio` | on demand | [seedance-v2](../config/skills/seedance-v2) | [Details](#skill-seedance-v2) |
| [`shader-programming`](#skill-shader-programming) | `gamedev-core` | on demand | [shader-programming](../config/skills/shader-programming) | [Details](#skill-shader-programming) |
| [`sharpen`](#skill-sharpen) | `engineering` | on demand | [sharpen](../config/skills/sharpen) | [Details](#skill-sharpen) |
| [`shell-automation`](#skill-shell-automation) | `productivity` | on demand | [shell-automation](../config/skills/shell-automation) | [Details](#skill-shell-automation) |
| [`skill-creator`](#skill-skill-creator) | `core` | core (auto-loaded) | [skill-creator](../config/skills/skill-creator) | [Details](#skill-skill-creator) |
| [`sr-screener`](#skill-sr-screener) | `academic` | on demand | [sr-screener](../config/skills/sr-screener) | [Details](#skill-sr-screener) |
| [`statistical-analysis`](#skill-statistical-analysis) | `academic` | on demand | [statistical-analysis](../config/skills/statistical-analysis) | [Details](#skill-statistical-analysis) |
| [`steam-publish`](#skill-steam-publish) | `gamedev-workflows` | on demand | [steam-publish](../config/skills/steam-publish) | [Details](#skill-steam-publish) |
| [`story-sense`](#skill-story-sense) | `blender-3d` | on demand | [story-sense](../config/skills/story-sense) | [Details](#skill-story-sense) |
| [`subagent-driven-development`](#skill-subagent-driven-development) | `engineering` | on demand | [subagent-driven-development](../config/skills/subagent-driven-development) | [Details](#skill-subagent-driven-development) |
| [`supabase`](#skill-supabase) | `web-dev` | on demand | [supabase](../config/skills/supabase) | [Details](#skill-supabase) |
| [`survival-crafting`](#skill-survival-crafting) | `gamedev-genres` | on demand | [survival-crafting](../config/skills/survival-crafting) | [Details](#skill-survival-crafting) |
| [`systematic-debugging`](#skill-systematic-debugging) | `core` | core (auto-loaded) | [systematic-debugging](../config/skills/systematic-debugging) | [Details](#skill-systematic-debugging) |
| [`technical-writing`](#skill-technical-writing) | `productivity` | on demand | [technical-writing](../config/skills/technical-writing) | [Details](#skill-technical-writing) |
| [`test-driven-development`](#skill-test-driven-development) | `verification-debugging` | on demand | [test-driven-development](../config/skills/test-driven-development) | [Details](#skill-test-driven-development) |
| [`test-quality`](#skill-test-quality) | `engineering` | on demand | [test-quality](../config/skills/test-quality) | [Details](#skill-test-quality) |
| [`thermo-nuclear-code-quality-review`](#skill-thermo-nuclear-code-quality-review) | `engineering` | on demand | [thermo-nuclear-code-quality-review](../config/skills/thermo-nuclear-code-quality-review) | [Details](#skill-thermo-nuclear-code-quality-review) |
| [`thermo-nuclear-review`](#skill-thermo-nuclear-review) | `engineering` | on demand | [thermo-nuclear-review](../config/skills/thermo-nuclear-review) | [Details](#skill-thermo-nuclear-review) |
| [`thermos`](#skill-thermos) | `engineering` | on demand | [thermos](../config/skills/thermos) | [Details](#skill-thermos) |
| [`threejs-animation`](#skill-threejs-animation) | `threejs` | on demand | [threejs-animation](../config/skills/threejs-animation) | [Details](#skill-threejs-animation) |
| [`threejs-fundamentals`](#skill-threejs-fundamentals) | `threejs` | on demand | [threejs-fundamentals](../config/skills/threejs-fundamentals) | [Details](#skill-threejs-fundamentals) |
| [`threejs-geometry`](#skill-threejs-geometry) | `threejs` | on demand | [threejs-geometry](../config/skills/threejs-geometry) | [Details](#skill-threejs-geometry) |
| [`threejs-gltf-loading`](#skill-threejs-gltf-loading) | `threejs` | on demand | [threejs-gltf-loading](../config/skills/threejs-gltf-loading) | [Details](#skill-threejs-gltf-loading) |
| [`threejs-interaction`](#skill-threejs-interaction) | `threejs` | on demand | [threejs-interaction](../config/skills/threejs-interaction) | [Details](#skill-threejs-interaction) |
| [`threejs-lighting`](#skill-threejs-lighting) | `threejs` | on demand | [threejs-lighting](../config/skills/threejs-lighting) | [Details](#skill-threejs-lighting) |
| [`threejs-loaders`](#skill-threejs-loaders) | `threejs` | on demand | [threejs-loaders](../config/skills/threejs-loaders) | [Details](#skill-threejs-loaders) |
| [`threejs-materials`](#skill-threejs-materials) | `threejs` | on demand | [threejs-materials](../config/skills/threejs-materials) | [Details](#skill-threejs-materials) |
| [`threejs-materials-lighting`](#skill-threejs-materials-lighting) | `threejs` | on demand | [threejs-materials-lighting](../config/skills/threejs-materials-lighting) | [Details](#skill-threejs-materials-lighting) |
| [`threejs-postprocessing`](#skill-threejs-postprocessing) | `threejs` | on demand | [threejs-postprocessing](../config/skills/threejs-postprocessing) | [Details](#skill-threejs-postprocessing) |
| [`threejs-scene-setup`](#skill-threejs-scene-setup) | `threejs` | on demand | [threejs-scene-setup](../config/skills/threejs-scene-setup) | [Details](#skill-threejs-scene-setup) |
| [`threejs-shaders`](#skill-threejs-shaders) | `threejs` | on demand | [threejs-shaders](../config/skills/threejs-shaders) | [Details](#skill-threejs-shaders) |
| [`token-budget-playbook`](#skill-token-budget-playbook) | `token-efficiency` | on demand | [token-budget-playbook](../config/skills/token-budget-playbook) | [Details](#skill-token-budget-playbook) |
| [`tower-defense`](#skill-tower-defense) | `gamedev-genres` | on demand | [tower-defense](../config/skills/tower-defense) | [Details](#skill-tower-defense) |
| [`typescript-best-practices`](#skill-typescript-best-practices) | `web-dev` | on demand | [typescript-best-practices](../config/skills/typescript-best-practices) | [Details](#skill-typescript-best-practices) |
| [`unity-animation`](#skill-unity-animation) | `unity` | on demand | [unity-animation](../config/skills/unity-animation) | [Details](#skill-unity-animation) |
| [`unity-build-pipeline`](#skill-unity-build-pipeline) | `unity` | on demand | [unity-build-pipeline](../config/skills/unity-build-pipeline) | [Details](#skill-unity-build-pipeline) |
| [`unity-build-size`](#skill-unity-build-size) | `unity` | on demand | [unity-build-size](../config/skills/unity-build-size) | [Details](#skill-unity-build-size) |
| [`unity-csharp-scripting`](#skill-unity-csharp-scripting) | `unity` | on demand | [unity-csharp-scripting](../config/skills/unity-csharp-scripting) | [Details](#skill-unity-csharp-scripting) |
| [`unity-input-system`](#skill-unity-input-system) | `unity` | on demand | [unity-input-system](../config/skills/unity-input-system) | [Details](#skill-unity-input-system) |
| [`unity-navmesh`](#skill-unity-navmesh) | `unity` | on demand | [unity-navmesh](../config/skills/unity-navmesh) | [Details](#skill-unity-navmesh) |
| [`unity-physics`](#skill-unity-physics) | `unity` | on demand | [unity-physics](../config/skills/unity-physics) | [Details](#skill-unity-physics) |
| [`unity-scriptableobjects`](#skill-unity-scriptableobjects) | `unity` | on demand | [unity-scriptableobjects](../config/skills/unity-scriptableobjects) | [Details](#skill-unity-scriptableobjects) |
| [`unity-tilemap-2d`](#skill-unity-tilemap-2d) | `unity` | on demand | [unity-tilemap-2d](../config/skills/unity-tilemap-2d) | [Details](#skill-unity-tilemap-2d) |
| [`unreal-behavior-trees`](#skill-unreal-behavior-trees) | `unreal` | on demand | [unreal-behavior-trees](../config/skills/unreal-behavior-trees) | [Details](#skill-unreal-behavior-trees) |
| [`unreal-blueprints`](#skill-unreal-blueprints) | `unreal` | on demand | [unreal-blueprints](../config/skills/unreal-blueprints) | [Details](#skill-unreal-blueprints) |
| [`unreal-cpp-gameplay`](#skill-unreal-cpp-gameplay) | `unreal` | on demand | [unreal-cpp-gameplay](../config/skills/unreal-cpp-gameplay) | [Details](#skill-unreal-cpp-gameplay) |
| [`unreal-enhanced-input`](#skill-unreal-enhanced-input) | `unreal` | on demand | [unreal-enhanced-input](../config/skills/unreal-enhanced-input) | [Details](#skill-unreal-enhanced-input) |
| [`unreal-niagara`](#skill-unreal-niagara) | `unreal` | on demand | [unreal-niagara](../config/skills/unreal-niagara) | [Details](#skill-unreal-niagara) |
| [`unreal-packaging`](#skill-unreal-packaging) | `unreal` | on demand | [unreal-packaging](../config/skills/unreal-packaging) | [Details](#skill-unreal-packaging) |
| [`using-git-worktrees`](#skill-using-git-worktrees) | `engineering` | on demand | [using-git-worktrees](../config/skills/using-git-worktrees) | [Details](#skill-using-git-worktrees) |
| [`verification-before-completion`](#skill-verification-before-completion) | `core` | core (auto-loaded) | [verification-before-completion](../config/skills/verification-before-completion) | [Details](#skill-verification-before-completion) |
| [`verification-loop`](#skill-verification-loop) | `verification-debugging` | on demand | [verification-loop](../config/skills/verification-loop) | [Details](#skill-verification-loop) |
| [`video-edit`](#skill-video-edit) | `media-audio` | on demand | [video-edit](../config/skills/video-edit) | [Details](#skill-video-edit) |
| [`visual-design-taste`](#skill-visual-design-taste) | `design-creative` | on demand | [visual-design-taste](../config/skills/visual-design-taste) | [Details](#skill-visual-design-taste) |
| [`visual-media-prompting`](#skill-visual-media-prompting) | `prompt-engineering` | on demand | [visual-media-prompting](../config/skills/visual-media-prompting) | [Details](#skill-visual-media-prompting) |
| [`visual-novel`](#skill-visual-novel) | `gamedev-genres` | on demand | [visual-novel](../config/skills/visual-novel) | [Details](#skill-visual-novel) |
| [`voxel-craft-cad`](#skill-voxel-craft-cad) | `minecraft` | on demand | [voxel-craft-cad](../config/skills/voxel-craft-cad) | [Details](#skill-voxel-craft-cad) |
| [`web-artifacts-builder`](#skill-web-artifacts-builder) | `web-dev` | on demand | [web-artifacts-builder](../config/skills/web-artifacts-builder) | [Details](#skill-web-artifacts-builder) |
| [`web-design-guidelines`](#skill-web-design-guidelines) | `web-dev` | on demand | [web-design-guidelines](../config/skills/web-design-guidelines) | [Details](#skill-web-design-guidelines) |
| [`web-game-playtest`](#skill-web-game-playtest) | `gamedev-workflows` | on demand | [web-game-playtest](../config/skills/web-game-playtest) | [Details](#skill-web-game-playtest) |
| [`web-research`](#skill-web-research) | `academic` | on demand | [web-research](../config/skills/web-research) | [Details](#skill-web-research) |
| [`webapp-testing`](#skill-webapp-testing) | `verification-debugging` | on demand | [webapp-testing](../config/skills/webapp-testing) | [Details](#skill-webapp-testing) |
| [`xlsx`](#skill-xlsx) | `data-science` | on demand | [xlsx](../config/skills/xlsx) | [Details](#skill-xlsx) |

</details>

## Agent inventory

23 active agent definitions (`explorer` replaces the retired `explore` alias).

- [`architect`](../config/agents/architect.md): subagent
- [`balanced`](../config/agents/balanced.md): primary
- [`browser`](../config/agents/browser.md): subagent
- [`build-error-resolver`](../config/agents/build-error-resolver.md): subagent
- [`build`](../config/agents/build.md): primary
- [`code-reviewer`](../config/agents/code-reviewer.md): subagent
- [`comment-sicko`](../config/agents/comment-sicko.md): subagent
- [`database-reviewer`](../config/agents/database-reviewer.md): subagent
- [`doc-updater`](../config/agents/doc-updater.md): subagent
- [`docs-lookup`](../config/agents/docs-lookup.md): subagent
- [`e2e-runner`](../config/agents/e2e-runner.md): subagent
- [`explorer`](../config/agents/explorer.md): subagent
- [`harness-optimizer`](../config/agents/harness-optimizer.md): subagent
- [`local`](../config/agents/local.md): all
- [`planner`](../config/agents/planner.md): subagent
- [`quick`](../config/agents/quick.md): primary
- [`refactor-cleaner`](../config/agents/refactor-cleaner.md): subagent
- [`security-reviewer`](../config/agents/security-reviewer.md): subagent
- [`tdd-guide`](../config/agents/tdd-guide.md): subagent
- [`thermo-quality-review`](../config/agents/thermo-quality-review.md): subagent
- [`thermo-review`](../config/agents/thermo-review.md): subagent
- [`verifier`](../config/agents/verifier.md): subagent
- [`vision`](../config/agents/vision.md): subagent
