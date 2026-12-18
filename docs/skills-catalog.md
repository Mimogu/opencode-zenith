# OpenCode Skills Catalog & Decision Guide

> [!NOTE]
> **How to Use This Guide:** If you are unsure which skill to pick inside a category (e.g. *Which review skill do I use?*), look at the **Decision Guide Table** at the top of each category. It matches your exact real-world goal directly to the best skill and gives you a copy-paste prompt.

---

## Master User Guide & Quick Reference

OpenCode is optimized for high efficiency, deterministic accuracy, and token-saving operation across both local free models (8k–32k context) and frontier cloud models. This guide covers all 191 bundled skills (`config/skills/*/SKILL.md`) — what each does, when to use it, and a copy-paste prompt.

---

### 1. Slash Commands (`/command`)

Slash commands are powerful operational modes that guide the agent through structured engineering workflows:

| Slash Command | What It Does | When to Use It / Scenario | Example Prompt |
| :--- | :--- | :--- | :--- |
| **`/plan <task>`** | **Plans Before Coding:** Deconstructs requirements, identifies architectural risks, breaks work into phases, and **waits for your confirmation** before modifying any code. | Use before starting any major feature, multi-file refactor, or complex change. | `/plan build a REST API endpoint for user profile pictures` |
| **`/goal <task>`** | **Autonomous Objective Mode:** Runs persistently in a deep-dive execution loop. Tests, diagnoses, and iterates autonomously until the objective is objectively verified. | Use for long-running or overnight tasks where you want the agent to resolve all errors without stopping early. | `/goal fix all failing tests in the auth test suite and ensure clean build` |
| **`/loop [interval] <task>`** | **Recurring & Self-Paced Loop:** Schedules `<task>` on a native automation cadence (e.g. `/loop 30m <task>`) via `tools.automation.create`, or runs it self-paced in the current session when no interval is given. Manage schedules with `/loop status` and `/loop pause\|resume\|delete\|update <name>`. | Use for periodic health checks, recurring scans, or tasks requiring continuous unattended execution without yielding. | `/loop 30m check system health and record to scan-report.md` |
| **`/stop [pause\|delete] [name]`** | **Halt a /loop Automation:** Lists native automations and pauses the single match (or deletes it with `delete`); when zero or multiple match it asks for clarification and never claims everything is stopped. | Use whenever you want to terminate a `/loop` schedule; name the automation when several exist. | `/stop` |
| **`/grill-me <idea>`** | **Design Alignment Interview:** Interactively grills you with 3–5 sharp architectural and edge-case questions to stress-test your design decisions before coding. | Use when you have a general idea but want to clarify edge cases, trade-offs, and UX decisions first. | `/grill-me migrate our state management from Redux to Zustand` |
| **`/debug <issue>`** | **4-Phase Root-Cause Debugging:** Systematically gathers evidence, isolates the flaw, applies a surgical fix, and runs regression gates without speculative guessing. | Use whenever an error, crash, or unexpected behavior occurs in code. | `/debug why does the session token expire immediately on reload?` |
| **`/verify`** | **Verification Loop:** Executes comprehensive validation across type-checks (`tsc`), linters (`eslint`), unit tests, integration tests, and build scripts. | Use before committing, creating a pull request, or declaring work finished. | `/verify ensure all TypeScript types and unit tests pass cleanly` |
| **`/explore <topic>`** | **Codebase Reconnaissance:** Fast, read-only survey of repository structure, architecture patterns, and key entry points without modifying files. | Use when orienting yourself in a new repository or unfamiliar module. | `/explore find where user permissions are checked in the backend` |
| **`/code-review [diff]`** | **Deep Quality & Security Audit:** Thoroughly inspects branches or diffs for security holes (OWASP), performance bottlenecks, and code smell. | Use before merging PRs or deploying code to production. | `/code-review audit the changes between main and feature/payments` |
| **`/review-pr [number] [focus]`** | **Multi-Perspective PR Review:** Full adversarial PR review across security, tests, types, silent failures, and simplification, reporting only findings with confidence ≥ 80%. | Use to review external pull requests or cross-branch diffs thoroughly. | `/review-pr 142 focus on auth and migrations` |
| **`/security-scan`** | **Vulnerability & Secret Scanner:** Runs AgentShield against agent, hook, MCP, permission, and secret attack surfaces. | Use to scan repositories for leaked API keys, unsafe file permissions, or command injection risks. | `/security-scan scan config and scripts for leaked credentials` |
| **`/build-fix`** | **Surgical Compiler & Build Resolver:** Fixes TypeScript errors, missing dependencies, and build failures with minimal code churn. | Use when `npm run build`, `tsc`, or `cargo check` fails with syntax or type errors. | `/build-fix resolve all missing import and type errors in src/` |
| **`/refactor-clean`** | **Dead Code & Duplication Cleaner:** Safely eliminates obsolete functions, unused variables, and duplicates without breaking public APIs. | Use to clean up technical debt and reduce codebase surface area after major features. | `/refactor-clean remove deprecated auth handlers in src/auth` |
| **`/tdd <spec>`** | **Test-Driven Development Loop:** Strictly writes failing unit tests first, implements minimal passing code, and refactors cleanly (aiming for 80%+ coverage). | Use when authoring new business logic, algorithms, or utility libraries. | `/tdd implement a token bucket rate limiter with sliding window` |
| **`/test-coverage`** | **Test Gap Analysis:** Analyzes untested branches and generates edge-case unit and integration tests. | Use when test coverage is low or critical edge cases need automated regression tests. | `/test-coverage generate missing unit tests for payment webhook handlers` |
| **`/feature-dev <spec>`** | **Guided Feature Development:** Structured end-to-end workflow covering architecture design, phased coding, and verification. | Use for implementing large features that span multiple modules or database tables. | `/feature-dev add OAuth2 Google login flow with session cookies` |
| **`/graphify [args]`** | **On-Demand Knowledge Graph Engine:** Extracts AST knowledge graphs and runs queries, path traces, and node explanations across repositories. | Use when exploring large codebases to trace call hierarchies or dependency hubs. | `/graphify query "How does request routing reach the database?"` |
| **`/aside <question>`** | **Side-Question Scratchpad:** Answers a quick tangential question without interrupting or losing context from your active main task. | Use when you want to ask a quick syntax or API question without derailing an ongoing plan. | `/aside what is the difference between Array.slice and Array.splice in JS?` |
| **`/scratch [lang]`** | **Isolated Prototyping Script:** Creates and runs a sandboxed scratch script to safely test an API, library, or reproduction snippet. | Use to test an unfamiliar third-party library or reproduce a minimal bug isolate. | `/scratch python test whether urllib.request honors http_proxy env` |
| **`/checkpoint [msg]`** | **Verification Checkpoint:** Saves git snapshot and verification state so you can safely experiment and rollback if needed. | Use before running risky refactors or database migrations. | `/checkpoint before migrating database schema` |
| **`/oc-status`** | **System & Model Health Dashboard:** Displays live benchmark scores, active model ladders, router health, and API quota states. | Use to check current model rankings, latency, and provider availability. | `/oc-status` |
| **`/lab [mode]`** | **Model Benchmark Harness:** Runs live capability tests against free provider models and recalibrates local routing ladders. | Use to test which free models are currently fastest and most reliable. | `/lab daily` |
| **`/eval [criteria]`** | **Acceptance Criteria Evaluator:** Tests implementation against formal test matrices and acceptance criteria. | Use before shipping releases to verify compliance with product requirements. | `/eval check if all endpoints return RFC 7807 error responses` |
| **`/skill-create <name>`** | **Custom Skill Scaffolder:** Generates structured OpenCode skills with YAML frontmatter from repository workflows or git history. | Use when you want to bundle repeatable developer workflows into a reusable skill. | `/skill-create deploy-preview` |
| **`/update-docs`** | **Documentation Synchronizer:** Automatically inspects recent codebase changes and synchronizes `README.md` and API documentation. | Use after major pull requests or breaking API changes. | `/update-docs synchronize README with new CLI flags` |
| **`/img <prompt>`** | **AI Image Generation:** Uses native generate_image. | Use for raster creation and editing. | `/img sunrise logo, 16:9` |
| **`/video <prompt>`** | **AI Video Generation:** Uses native generate_video. | Use for short generated clips. | `/video waves rolling in, 5s` |

---

### 2. Review Control & The `#noreview` Tag

OpenCode includes an automated reviewer (`verify-claims`) designed to keep free and low-context models honest by preventing them from hallucinating that a task was completed when no changes were made on disk.

#### When to Use `#noreview`:
For **interactive, visual, or ephemeral tasks** (such as watching a video in a browser, checking website layout, testing audio, or asking quick questions), you are already watching the screen and know whether it worked. The automated reviewer does not need to run background log audits or order duplicate re-runs.

* Simply append **`#noreview`** anywhere in your prompt:
  ```text
  remote control brave to play this video for 30 seconds #noreview
  open localhost:3000 in firefox and inspect the navigation bar #noreview
  quick check of the api response status #noreview
  ```
* **Result**: OpenCode executes your task, outputs the answer, and cleanly stops on **Attempt 1** without any background reviewer delays or repeated loops.
* **When to leave `#noreview` OFF**: For serious code editing, bug fixes, or system configuration, omit `#noreview` so the reviewer can automatically catch missed file edits or broken tests.

---

### 3. Browser, Search & Library Docs

Zenith routes web work by job. Nothing here needs a browser started or stopped by hand as the default path:

| Job | Tool |
| :--- | :--- |
| Discover sources | Native `websearch` (the shipped template sets its provider to Exa) |
| Read a known URL / file | Native `webfetch` |
| Advanced search or batch URL reads | Exa MCP (`web_search_exa` / `web_fetch_exa`) — discover signatures in Code Mode with `search({ namespace: "exa" })` |
| Library / framework API documentation | Context7 MCP via the `docs-lookup` subagent |
| Interactive or signed-in pages in your **real desktop browser** | `browse` MCP (local server `browse mcp`) through the OpenCode Browse extension you connect yourself. Confirm the requested browser is connected (check `browse` status); if it is not, stop and ask — never switch, stop, or restart browsers without permission. Work in a new tab and close only tabs you opened (the shipped `tab-guard` plugin enforces this; publish/send actions are held by `approval-gate` until you approve in chat). |
| Inspect a page in the **Rune UI** | `rune` browser tools — discover with `search({ namespace: "rune", query: "browser" })` in Code Mode and use only returned paths/signatures, on the tab you selected |
| Delegate a whole web task | The `browser` **subagent** (`config/agents/browser.md`): give it URL(s) + goal; it returns findings with evidence and artifact paths |

The shipped `browser-ctl` helper (Linux: `~/.local/bin/browser-ctl`, copied by `install.sh`; source in `config/bin/browser-ctl`) **discovers and matches** installed browsers for routing (`list` / `status` / `match`, `--json` for the context engine). It is not the default way to drive the `browse` flow — that uses your already-connected browser.

#### C. Image, video & scheduled automations (native tools, not skills)

- **Images:** `/img <request>` calls the native `generate_image` tool once per image; **video:** `/video <request>` calls `generate_video`. The old `image-gen` / `video-gen` skills are retired (see `config/retired-skills.txt`) — there is no backend chain to fall back to, so report a tool failure instead of retrying other services. Editing existing files is still the `ffmpeg` skill.
- **Automations:** `/loop` and `/stop` use only OpenCode's native `tools.automation.create/list/pause/resume/delete/update`. Never recreate scheduling with shell loops, sleeps, timers, or PID/state files, and never use the removed custom loop binary.

### 4. How to Invoke Any Skill in OpenCode (Progressive-Disclosure Vault)

OpenCode Zenith bundles **191 skills** (every `config/skills/<name>/SKILL.md`) and deploys them by platform:

- **Linux:** all 191 land in the progressive-disclosure vault at `~/.agent-vault/skills/<domain>/<skill-name>/SKILL.md`, indexed by `~/.agent-vault/INDEX.md`. Only the **8 `core/` skills** are auto-loaded live (symlinks in `~/.config/opencode/skills/`): [`brainstorming`](#skill-brainstorming), [`code-review`](#skill-code-review), [`find-skills`](#skill-find-skills), [`git-workflow`](#skill-git-workflow), [`plans`](#skill-plans), [`skill-creator`](#skill-skill-creator), [`systematic-debugging`](#skill-systematic-debugging), [`verification-before-completion`](#skill-verification-before-completion). The other **183 bundled skills** are vault-only on Linux — invoke them by name and they're read on demand.
- **Windows:** the installer copies the whole `config/` tree, so all 191 skill folders land live in `~/.config/opencode/skills/` (no vault sync, no domain folders). The 8 core skills are still the recommended always-available set.

**Your own skills:** the 191 count excludes personal additions. Updates replace same-named bundled copies and remove retired folders listed in `config/retired-skills.txt` from the live skill directory, preserving retired skill symlinks. Linux archives old `image-gen` and `video-gen` vault copies under `~/.agent-vault/retired-*`. Back up any customized vault files separately before updating.

**To invoke a skill:** type `@skill-name` followed by your request, e.g. `@svelte-best-practices build a form with runes`. Once invoked, the agent reads that skill's `SKILL.md` from the vault (Linux) or live folder (Windows) and follows it. The `context-engine` plugin may also surface a matched vault skill as a hint/snippet before you invoke it; full text is still loaded only on use.

## Quick Category Index

1. [Document, Office & Content Creation](#document-office-content-creation) *(6 skills)* — Tools for generating, editing, and converting Word, PowerPoint, Excel, PDF, and Markdown files.
2. [Web, Frontend & UI/UX Design](#web-frontend-ui-ux-design) *(7 skills)* — Tools and design standards for modern HTML/CSS, UI polish, design systems, and web widgets.
3. [Software Architecture, Coding & Refactoring](#software-architecture-coding-refactoring) *(10 skills)* — Engineering principles, minimalist architectures, TypeScript practices, and code cleaners.
4. [Testing, Verification & Debugging](#testing-verification-debugging) *(13 skills)* — Root-cause debugging, TDD, Playwright E2E, verification loops, benchmarks, and profiling.
5. [Code Review, Auditing & Security](#code-review-auditing-security) *(7 skills)* — Deep branch audits, OWASP security checks, impact analysis, and critical objective reviews.
6. [Git, DevOps, Containers & Deployment](#git-devops-containers-deployment) *(7 skills)* — Git workflows, merge conflict resolutions, Docker optimization, and CI/CD pipelines.
7. [Database, Backend & Cloud](#database-backend-cloud) *(4 skills)* — Safe migrations, high-performance SQL, query tuning, and Supabase integrations.
8. [Data Science, Analytics & Visualizations](#data-science-analytics-visualizations) *(12 skills)* — Exploratory data analysis, statistics, A/B testing, dashboards, machine learning, and plotting.
9. [Web Research, Academic & Document Intelligence](#web-research-academic-document-intelligence) *(8 skills)* — Web queries, deep research dossiers, academic paper pipelines, and photo geolocation.
10. [Autonomous Multi-Agent & Orchestration](#autonomous-multi-agent-orchestration) *(7 skills)* — Lifecycle planning, subagent task execution, prompt sharpening, and structured ideation.
11. [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) *(101 skills)* — Game design & core systems, Godot 4 + add-ons, Unity, Unreal Engine, Three.js/WebGL, voxel/Minecraft tooling, FFmpeg media editing, line-art animation, and generative art. (Image/video generation is a native tool, not a skill — see §3C.)
12. [System, Desktop, Browser & Tooling](#system-desktop-browser-tooling) *(9 skills)* — Linux desktop control, browser automation, knowledge graphs, MCP builders, and memory tools.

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

## Alphabetical Index of All 191 Skills

Every bundled `config/skills/<name>/SKILL.md`, A–Z. **Vault domain** is the Linux installer's `domain_for()` folder under `~/.agent-vault/skills/` (bundled skills the installer doesn't list fall back to `engineering`); on Windows all 191 folders are copied live to `~/.config/opencode/skills/` instead. **Core** rows are the 8 auto-loaded skills; all other rows are vault-only on Linux until invoked.

| Skill | Linux vault domain | Install status | Bundled folder | Catalog category |
| :--- | :--- | :--- | :--- | :--- |
| [`academic-paper`](#skill-academic-paper) | `academic` | vault (Linux) / copied (Windows) | [academic-paper](../config/skills/academic-paper) | [Category](#skill-academic-paper) |
| [`academic-paper-reviewer`](#skill-academic-paper-reviewer) | `academic` | vault (Linux) / copied (Windows) | [academic-paper-reviewer](../config/skills/academic-paper-reviewer) | [Category](#skill-academic-paper-reviewer) |
| [`academic-pipeline`](#skill-academic-pipeline) | `academic` | vault (Linux) / copied (Windows) | [academic-pipeline](../config/skills/academic-pipeline) | [Category](#skill-academic-pipeline) |
| [`agentskills`](#skill-agentskills) | `engineering` | vault (Linux) / copied (Windows) | [agentskills](../config/skills/agentskills) | [Category](#skill-agentskills) |
| [`ai-behavior-trees-utility-ai`](#skill-ai-behavior-trees-utility-ai) | `gamedev-core` | vault (Linux) / copied (Windows) | [ai-behavior-trees-utility-ai](../config/skills/ai-behavior-trees-utility-ai) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`algorithmic-art`](#skill-algorithmic-art) | `media-audio` | vault (Linux) / copied (Windows) | [algorithmic-art](../config/skills/algorithmic-art) | [Category](#skill-algorithmic-art) |
| [`anti-sycophancy`](#skill-anti-sycophancy) | `engineering` | vault (Linux) / copied (Windows) | [anti-sycophancy](../config/skills/anti-sycophancy) | [Category](#skill-anti-sycophancy) |
| [`audio-design`](#skill-audio-design) | `gamedev-core` | vault (Linux) / copied (Windows) | [audio-design](../config/skills/audio-design) | [Category](#skill-audio-design) |
| [`benchmark-checklist`](#skill-benchmark-checklist) | `engineering` | vault (Linux) / copied (Windows) | [benchmark-checklist](../config/skills/benchmark-checklist) | [Category](#skill-benchmark-checklist) |
| [`bevy-ecs`](#skill-bevy-ecs) | `other-engines` | vault (Linux) / copied (Windows) | [bevy-ecs](../config/skills/bevy-ecs) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`blast-radius`](#skill-blast-radius) | `engineering` | vault (Linux) / copied (Windows) | [blast-radius](../config/skills/blast-radius) | [Category](#skill-blast-radius) |
| [`brainstorming`](#skill-brainstorming) | `core` | core (auto-loaded) | [brainstorming](../config/skills/brainstorming) | [Category](#skill-brainstorming) |
| [`browser-automation`](#skill-browser-automation) | `web-dev` | vault (Linux) / copied (Windows) | [browser-automation](../config/skills/browser-automation) | [Category](#skill-browser-automation) |
| [`camera-systems`](#skill-camera-systems) | `gamedev-core` | vault (Linux) / copied (Windows) | [camera-systems](../config/skills/camera-systems) | [Category](#skill-camera-systems) |
| [`canvas-design`](#skill-canvas-design) | `media-audio` | vault (Linux) / copied (Windows) | [canvas-design](../config/skills/canvas-design) | [Category](#skill-canvas-design) |
| [`card-game`](#skill-card-game) | `gamedev-genres` | vault (Linux) / copied (Windows) | [card-game](../config/skills/card-game) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`chisle`](#skill-chisle) | `engineering` | vault (Linux) / copied (Windows) | [chisle](../config/skills/chisle) | [Category](#skill-chisle) |
| [`code-review`](#skill-code-review) | `core` | core (auto-loaded) | [code-review](../config/skills/code-review) | [Category](#skill-code-review) |
| [`codebase-design`](#skill-codebase-design) | `engineering` | vault (Linux) / copied (Windows) | [codebase-design](../config/skills/codebase-design) | [Category](#skill-codebase-design) |
| [`codebase-onboarding`](#skill-codebase-onboarding) | `engineering` | vault (Linux) / copied (Windows) | [codebase-onboarding](../config/skills/codebase-onboarding) | [Category](#skill-codebase-onboarding) |
| [`context-budget`](#skill-context-budget) | `engineering` | vault (Linux) / copied (Windows) | [context-budget](../config/skills/context-budget) | [Category](#skill-context-budget) |
| [`correct`](#skill-correct) | `engineering` | vault (Linux) / copied (Windows) | [correct](../config/skills/correct) | [Category](#skill-correct) |
| [`create-design-md`](#skill-create-design-md) | `web-dev` | vault (Linux) / copied (Windows) | [create-design-md](../config/skills/create-design-md) | [Category](#skill-create-design-md) |
| [`create-game-assets`](#skill-create-game-assets) | `gamedev-core` | vault (Linux) / copied (Windows) | [create-game-assets](../config/skills/create-game-assets) | [Category](#skill-create-game-assets) |
| [`data-analyze`](#skill-data-analyze) | `data-science` | vault (Linux) / copied (Windows) | [data-analyze](../config/skills/data-analyze) | [Category](#skill-data-analyze) |
| [`data-build-dashboard`](#skill-data-build-dashboard) | `data-science` | vault (Linux) / copied (Windows) | [data-build-dashboard](../config/skills/data-build-dashboard) | [Category](#skill-data-build-dashboard) |
| [`data-context-extractor`](#skill-data-context-extractor) | `data-science` | vault (Linux) / copied (Windows) | [data-context-extractor](../config/skills/data-context-extractor) | [Category](#skill-data-context-extractor) |
| [`data-create-viz`](#skill-data-create-viz) | `data-science` | vault (Linux) / copied (Windows) | [data-create-viz](../config/skills/data-create-viz) | [Category](#skill-data-create-viz) |
| [`data-explore-data`](#skill-data-explore-data) | `data-science` | vault (Linux) / copied (Windows) | [data-explore-data](../config/skills/data-explore-data) | [Category](#skill-data-explore-data) |
| [`data-science-tutor`](#skill-data-science-tutor) | `data-science` | vault (Linux) / copied (Windows) | [data-science-tutor](../config/skills/data-science-tutor) | [Category](#skill-data-science-tutor) |
| [`data-sql-queries`](#skill-data-sql-queries) | `data-science` | vault (Linux) / copied (Windows) | [data-sql-queries](../config/skills/data-sql-queries) | [Category](#skill-data-sql-queries) |
| [`data-statistical-analysis`](#skill-data-statistical-analysis) | `data-science` | vault (Linux) / copied (Windows) | [data-statistical-analysis](../config/skills/data-statistical-analysis) | [Category](#skill-data-statistical-analysis) |
| [`data-validate-data`](#skill-data-validate-data) | `data-science` | vault (Linux) / copied (Windows) | [data-validate-data](../config/skills/data-validate-data) | [Category](#skill-data-validate-data) |
| [`data-visualization`](#skill-data-visualization) | `data-science` | vault (Linux) / copied (Windows) | [data-visualization](../config/skills/data-visualization) | [Category](#skill-data-visualization) |
| [`data-write-query`](#skill-data-write-query) | `data-science` | vault (Linux) / copied (Windows) | [data-write-query](../config/skills/data-write-query) | [Category](#skill-data-write-query) |
| [`database-migrations`](#skill-database-migrations) | `engineering` | vault (Linux) / copied (Windows) | [database-migrations](../config/skills/database-migrations) | [Category](#skill-database-migrations) |
| [`debugging-and-error-recovery`](#skill-debugging-and-error-recovery) | `verification-debugging` | vault (Linux) / copied (Windows) | [debugging-and-error-recovery](../config/skills/debugging-and-error-recovery) | [Category](#skill-debugging-and-error-recovery) |
| [`debugging-strategies`](#skill-debugging-strategies) | `verification-debugging` | vault (Linux) / copied (Windows) | [debugging-strategies](../config/skills/debugging-strategies) | [Category](#skill-debugging-strategies) |
| [`deep-research`](#skill-deep-research) | `academic` | vault (Linux) / copied (Windows) | [deep-research](../config/skills/deep-research) | [Category](#skill-deep-research) |
| [`defold-core`](#skill-defold-core) | `other-engines` | vault (Linux) / copied (Windows) | [defold-core](../config/skills/defold-core) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`deployment-patterns`](#skill-deployment-patterns) | `engineering` | vault (Linux) / copied (Windows) | [deployment-patterns](../config/skills/deployment-patterns) | [Category](#skill-deployment-patterns) |
| [`design-quality`](#skill-design-quality) | `web-dev` | vault (Linux) / copied (Windows) | [design-quality](../config/skills/design-quality) | [Category](#skill-design-quality) |
| [`desktop-control`](#skill-desktop-control) | `engineering` | vault (Linux) / copied (Windows) | [desktop-control](../config/skills/desktop-control) | [Category](#skill-desktop-control) |
| [`deslop`](#skill-deslop) | `engineering` | vault (Linux) / copied (Windows) | [deslop](../config/skills/deslop) | [Category](#skill-deslop) |
| [`dialogue-systems`](#skill-dialogue-systems) | `gamedev-core` | vault (Linux) / copied (Windows) | [dialogue-systems](../config/skills/dialogue-systems) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`docker-infra`](#skill-docker-infra) | `engineering` | vault (Linux) / copied (Windows) | [docker-infra](../config/skills/docker-infra) | [Category](#skill-docker-infra) |
| [`documentation-lookup`](#skill-documentation-lookup) | `engineering` | vault (Linux) / copied (Windows) | [documentation-lookup](../config/skills/documentation-lookup) | [Category](#skill-documentation-lookup) |
| [`docx`](#skill-docx) | `data-science` | vault (Linux) / copied (Windows) | [docx](../config/skills/docx) | [Category](#skill-docx) |
| [`dual-viewport-ui`](#skill-dual-viewport-ui) | `minecraft` | vault (Linux) / copied (Windows) | [dual-viewport-ui](../config/skills/dual-viewport-ui) | [Category](#skill-dual-viewport-ui) |
| [`ebitengine-game`](#skill-ebitengine-game) | `other-engines` | vault (Linux) / copied (Windows) | [ebitengine-game](../config/skills/ebitengine-game) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`engineering-principles`](#skill-engineering-principles) | `engineering` | vault (Linux) / copied (Windows) | [engineering-principles](../config/skills/engineering-principles) | [Category](#skill-engineering-principles) |
| [`experiment-and-inference`](#skill-experiment-and-inference) | `data-science` | vault (Linux) / copied (Windows) | [experiment-and-inference](../config/skills/experiment-and-inference) | [Category](#skill-experiment-and-inference) |
| [`ffmpeg`](#skill-ffmpeg) | `media-audio` | vault (Linux) / copied (Windows) | [ffmpeg](../config/skills/ffmpeg) | [Category](#skill-ffmpeg) |
| [`find-skills`](#skill-find-skills) | `core` | core (auto-loaded) | [find-skills](../config/skills/find-skills) | [Category](#skill-find-skills) |
| [`fps-shooter`](#skill-fps-shooter) | `gamedev-genres` | vault (Linux) / copied (Windows) | [fps-shooter](../config/skills/fps-shooter) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`frontend-design`](#skill-frontend-design) | `web-dev` | vault (Linux) / copied (Windows) | [frontend-design](../config/skills/frontend-design) | [Category](#skill-frontend-design) |
| [`game-ai`](#skill-game-ai) | `gamedev-core` | vault (Linux) / copied (Windows) | [game-ai](../config/skills/game-ai) | [Category](#skill-game-ai) |
| [`game-docs`](#skill-game-docs) | `gamedev-workflows` | vault (Linux) / copied (Windows) | [game-docs](../config/skills/game-docs) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`game-feel`](#skill-game-feel) | `gamedev-core` | vault (Linux) / copied (Windows) | [game-feel](../config/skills/game-feel) | [Category](#skill-game-feel) |
| [`game-jam`](#skill-game-jam) | `gamedev-workflows` | vault (Linux) / copied (Windows) | [game-jam](../config/skills/game-jam) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`game-ui-ux`](#skill-game-ui-ux) | `gamedev-core` | vault (Linux) / copied (Windows) | [game-ui-ux](../config/skills/game-ui-ux) | [Category](#skill-game-ui-ux) |
| [`geo-sleuth`](#skill-geo-sleuth) | `engineering` | vault (Linux) / copied (Windows) | [geo-sleuth](../config/skills/geo-sleuth) | [Category](#skill-geo-sleuth) |
| [`git-conflict-resolver`](#skill-git-conflict-resolver) | `engineering` | vault (Linux) / copied (Windows) | [git-conflict-resolver](../config/skills/git-conflict-resolver) | [Category](#skill-git-conflict-resolver) |
| [`git-workflow`](#skill-git-workflow) | `core` | core (auto-loaded) | [git-workflow](../config/skills/git-workflow) | [Category](#skill-git-workflow) |
| [`godot-2d-movement`](#skill-godot-2d-movement) | `godot` | vault (Linux) / copied (Windows) | [godot-2d-movement](../config/skills/godot-2d-movement) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`godot-3d-essentials`](#skill-godot-3d-essentials) | `godot` | vault (Linux) / copied (Windows) | [godot-3d-essentials](../config/skills/godot-3d-essentials) | [Category](#skill-godot-3d-essentials) |
| [`godot-animation`](#skill-godot-animation) | `godot` | vault (Linux) / copied (Windows) | [godot-animation](../config/skills/godot-animation) | [Category](#skill-godot-animation) |
| [`godot-audio`](#skill-godot-audio) | `godot` | vault (Linux) / copied (Windows) | [godot-audio](../config/skills/godot-audio) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`godot-csharp`](#skill-godot-csharp) | `godot` | vault (Linux) / copied (Windows) | [godot-csharp](../config/skills/godot-csharp) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`godot-effekseer`](#skill-godot-effekseer) | `godot` | vault (Linux) / copied (Windows) | [godot-effekseer](../config/skills/godot-effekseer) | [Category](#skill-godot-effekseer) |
| [`godot-export`](#skill-godot-export) | `godot` | vault (Linux) / copied (Windows) | [godot-export](../config/skills/godot-export) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`godot-gdscript`](#skill-godot-gdscript) | `godot` | vault (Linux) / copied (Windows) | [godot-gdscript](../config/skills/godot-gdscript) | [Category](#skill-godot-gdscript) |
| [`godot-gdscript-headless-testing`](#skill-godot-gdscript-headless-testing) | `godot` | vault (Linux) / copied (Windows) | [godot-gdscript-headless-testing](../config/skills/godot-gdscript-headless-testing) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`godot-jolt-physics`](#skill-godot-jolt-physics) | `godot` | vault (Linux) / copied (Windows) | [godot-jolt-physics](../config/skills/godot-jolt-physics) | [Category](#skill-godot-jolt-physics) |
| [`godot-multiplayer`](#skill-godot-multiplayer) | `godot` | vault (Linux) / copied (Windows) | [godot-multiplayer](../config/skills/godot-multiplayer) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`godot-navigation-recast`](#skill-godot-navigation-recast) | `godot` | vault (Linux) / copied (Windows) | [godot-navigation-recast](../config/skills/godot-navigation-recast) | [Category](#skill-godot-navigation-recast) |
| [`godot-nodes-scenes`](#skill-godot-nodes-scenes) | `godot` | vault (Linux) / copied (Windows) | [godot-nodes-scenes](../config/skills/godot-nodes-scenes) | [Category](#skill-godot-nodes-scenes) |
| [`godot-physics`](#skill-godot-physics) | `godot` | vault (Linux) / copied (Windows) | [godot-physics](../config/skills/godot-physics) | [Category](#skill-godot-physics) |
| [`godot-resources`](#skill-godot-resources) | `godot` | vault (Linux) / copied (Windows) | [godot-resources](../config/skills/godot-resources) | [Category](#skill-godot-resources) |
| [`godot-shaders`](#skill-godot-shaders) | `godot` | vault (Linux) / copied (Windows) | [godot-shaders](../config/skills/godot-shaders) | [Category](#skill-godot-shaders) |
| [`godot-signals-groups`](#skill-godot-signals-groups) | `godot` | vault (Linux) / copied (Windows) | [godot-signals-groups](../config/skills/godot-signals-groups) | [Category](#skill-godot-signals-groups) |
| [`godot-terrain3d`](#skill-godot-terrain3d) | `godot` | vault (Linux) / copied (Windows) | [godot-terrain3d](../config/skills/godot-terrain3d) | [Category](#skill-godot-terrain3d) |
| [`godot-tilemap`](#skill-godot-tilemap) | `godot` | vault (Linux) / copied (Windows) | [godot-tilemap](../config/skills/godot-tilemap) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`godot-ui-control`](#skill-godot-ui-control) | `godot` | vault (Linux) / copied (Windows) | [godot-ui-control](../config/skills/godot-ui-control) | [Category](#skill-godot-ui-control) |
| [`godot-voxel-tools`](#skill-godot-voxel-tools) | `godot` | vault (Linux) / copied (Windows) | [godot-voxel-tools](../config/skills/godot-voxel-tools) | [Category](#skill-godot-voxel-tools) |
| [`godot4-dev`](#skill-godot4-dev) | `godot` | vault (Linux) / copied (Windows) | [godot4-dev](../config/skills/godot4-dev) | [Category](#skill-godot4-dev) |
| [`graphify`](#skill-graphify) | `engineering` | vault (Linux) / copied (Windows) | [graphify](../config/skills/graphify) | [Category](#skill-graphify) |
| [`input-systems`](#skill-input-systems) | `gamedev-core` | vault (Linux) / copied (Windows) | [input-systems](../config/skills/input-systems) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`itch-publish`](#skill-itch-publish) | `gamedev-workflows` | vault (Linux) / copied (Windows) | [itch-publish](../config/skills/itch-publish) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`level-design`](#skill-level-design) | `gamedev-core` | vault (Linux) / copied (Windows) | [level-design](../config/skills/level-design) | [Category](#skill-level-design) |
| [`line-art-animation`](#skill-line-art-animation) | `media-audio` | vault (Linux) / copied (Windows) | [line-art-animation](../config/skills/line-art-animation) | [Category](#skill-line-art-animation) |
| [`love2d-core`](#skill-love2d-core) | `other-engines` | vault (Linux) / copied (Windows) | [love2d-core](../config/skills/love2d-core) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`markitdown`](#skill-markitdown) | `data-science` | vault (Linux) / copied (Windows) | [markitdown](../config/skills/markitdown) | [Category](#skill-markitdown) |
| [`mcfunction-builder`](#skill-mcfunction-builder) | `minecraft` | vault (Linux) / copied (Windows) | [mcfunction-builder](../config/skills/mcfunction-builder) | [Category](#skill-mcfunction-builder) |
| [`mcp-builder`](#skill-mcp-builder) | `engineering` | vault (Linux) / copied (Windows) | [mcp-builder](../config/skills/mcp-builder) | [Category](#skill-mcp-builder) |
| [`memory-import`](#skill-memory-import) | `engineering` | vault (Linux) / copied (Windows) | [memory-import](../config/skills/memory-import) | [Category](#skill-memory-import) |
| [`ml-workflow`](#skill-ml-workflow) | `data-science` | vault (Linux) / copied (Windows) | [ml-workflow](../config/skills/ml-workflow) | [Category](#skill-ml-workflow) |
| [`modern-web-guidance`](#skill-modern-web-guidance) | `web-dev` | vault (Linux) / copied (Windows) | [modern-web-guidance](../config/skills/modern-web-guidance) | [Category](#skill-modern-web-guidance) |
| [`no-comments`](#skill-no-comments) | `engineering` | vault (Linux) / copied (Windows) | [no-comments](../config/skills/no-comments) | [Category](#skill-no-comments) |
| [`output-skill`](#skill-output-skill) | `engineering` | vault (Linux) / copied (Windows) | [output-skill](../config/skills/output-skill) | [Category](#skill-output-skill) |
| [`owasp-security`](#skill-owasp-security) | `engineering` | vault (Linux) / copied (Windows) | [owasp-security](../config/skills/owasp-security) | [Category](#skill-owasp-security) |
| [`parallel-debugging`](#skill-parallel-debugging) | `verification-debugging` | vault (Linux) / copied (Windows) | [parallel-debugging](../config/skills/parallel-debugging) | [Category](#skill-parallel-debugging) |
| [`pdf`](#skill-pdf) | `data-science` | vault (Linux) / copied (Windows) | [pdf](../config/skills/pdf) | [Category](#skill-pdf) |
| [`performance-optimization`](#skill-performance-optimization) | `gamedev-core` | vault (Linux) / copied (Windows) | [performance-optimization](../config/skills/performance-optimization) | [Category](#skill-performance-optimization) |
| [`performance-profiling`](#skill-performance-profiling) | `engineering` | vault (Linux) / copied (Windows) | [performance-profiling](../config/skills/performance-profiling) | [Category](#skill-performance-profiling) |
| [`phaser-arcade-physics`](#skill-phaser-arcade-physics) | `web-engines` | vault (Linux) / copied (Windows) | [phaser-arcade-physics](../config/skills/phaser-arcade-physics) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`phaser-core`](#skill-phaser-core) | `web-engines` | vault (Linux) / copied (Windows) | [phaser-core](../config/skills/phaser-core) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`physics-tuning`](#skill-physics-tuning) | `gamedev-core` | vault (Linux) / copied (Windows) | [physics-tuning](../config/skills/physics-tuning) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`pixijs-rendering`](#skill-pixijs-rendering) | `web-engines` | vault (Linux) / copied (Windows) | [pixijs-rendering](../config/skills/pixijs-rendering) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`plans`](#skill-plans) | `core` | core (auto-loaded) | [plans](../config/skills/plans) | [Category](#skill-plans) |
| [`platformer`](#skill-platformer) | `gamedev-genres` | vault (Linux) / copied (Windows) | [platformer](../config/skills/platformer) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`playwright-best-practices`](#skill-playwright-best-practices) | `verification-debugging` | vault (Linux) / copied (Windows) | [playwright-best-practices](../config/skills/playwright-best-practices) | [Category](#skill-playwright-best-practices) |
| [`ponytail`](#skill-ponytail) | `engineering` | vault (Linux) / copied (Windows) | [ponytail](../config/skills/ponytail) | [Category](#skill-ponytail) |
| [`ponytail-debt`](#skill-ponytail-debt) | `engineering` | vault (Linux) / copied (Windows) | [ponytail-debt](../config/skills/ponytail-debt) | [Category](#skill-ponytail-debt) |
| [`portfolio-project-builder`](#skill-portfolio-project-builder) | `data-science` | vault (Linux) / copied (Windows) | [portfolio-project-builder](../config/skills/portfolio-project-builder) | [Category](#skill-portfolio-project-builder) |
| [`pptx`](#skill-pptx) | `data-science` | vault (Linux) / copied (Windows) | [pptx](../config/skills/pptx) | [Category](#skill-pptx) |
| [`procedural-gen`](#skill-procedural-gen) | `gamedev-core` | vault (Linux) / copied (Windows) | [procedural-gen](../config/skills/procedural-gen) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`procedural-sfx`](#skill-procedural-sfx) | `gamedev-core` | vault (Linux) / copied (Windows) | [procedural-sfx](../config/skills/procedural-sfx) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`production-hardening`](#skill-production-hardening) | `engineering` | vault (Linux) / copied (Windows) | [production-hardening](../config/skills/production-hardening) | [Category](#skill-production-hardening) |
| [`prototype-fast`](#skill-prototype-fast) | `gamedev-workflows` | vault (Linux) / copied (Windows) | [prototype-fast](../config/skills/prototype-fast) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`publishing-release`](#skill-publishing-release) | `engineering` | vault (Linux) / copied (Windows) | [publishing-release](../config/skills/publishing-release) | [Category](#skill-publishing-release) |
| [`puzzle`](#skill-puzzle) | `gamedev-genres` | vault (Linux) / copied (Windows) | [puzzle](../config/skills/puzzle) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`pygame-core`](#skill-pygame-core) | `other-engines` | vault (Linux) / copied (Windows) | [pygame-core](../config/skills/pygame-core) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`rea`](#skill-rea) | `engineering` | vault (Linux) / copied (Windows) | [rea](../config/skills/rea) | [Category](#skill-rea) |
| [`roblox-characters`](#skill-roblox-characters) | `roblox` | vault (Linux) / copied (Windows) | [roblox-characters](../config/skills/roblox-characters) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`roblox-datastores`](#skill-roblox-datastores) | `roblox` | vault (Linux) / copied (Windows) | [roblox-datastores](../config/skills/roblox-datastores) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`roblox-luau`](#skill-roblox-luau) | `roblox` | vault (Linux) / copied (Windows) | [roblox-luau](../config/skills/roblox-luau) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`roblox-networking`](#skill-roblox-networking) | `roblox` | vault (Linux) / copied (Windows) | [roblox-networking](../config/skills/roblox-networking) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`roblox-physics`](#skill-roblox-physics) | `roblox` | vault (Linux) / copied (Windows) | [roblox-physics](../config/skills/roblox-physics) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`roblox-simulator-economy`](#skill-roblox-simulator-economy) | `roblox` | vault (Linux) / copied (Windows) | [roblox-simulator-economy](../config/skills/roblox-simulator-economy) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`roblox-studio-dev`](#skill-roblox-studio-dev) | `roblox` | vault (Linux) / copied (Windows) | [roblox-studio-dev](../config/skills/roblox-studio-dev) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`roblox-studio-workflow`](#skill-roblox-studio-workflow) | `roblox` | vault (Linux) / copied (Windows) | [roblox-studio-workflow](../config/skills/roblox-studio-workflow) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`roblox-ui`](#skill-roblox-ui) | `roblox` | vault (Linux) / copied (Windows) | [roblox-ui](../config/skills/roblox-ui) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`roguelike`](#skill-roguelike) | `gamedev-genres` | vault (Linux) / copied (Windows) | [roguelike](../config/skills/roguelike) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`rpg`](#skill-rpg) | `gamedev-genres` | vault (Linux) / copied (Windows) | [rpg](../config/skills/rpg) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`ruflo`](#skill-ruflo) | `engineering` | vault (Linux) / copied (Windows) | [ruflo](../config/skills/ruflo) | [Category](#skill-ruflo) |
| [`save-systems`](#skill-save-systems) | `gamedev-core` | vault (Linux) / copied (Windows) | [save-systems](../config/skills/save-systems) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`schema-to-type`](#skill-schema-to-type) | `web-dev` | vault (Linux) / copied (Windows) | [schema-to-type](../config/skills/schema-to-type) | [Category](#skill-schema-to-type) |
| [`shader-programming`](#skill-shader-programming) | `gamedev-core` | vault (Linux) / copied (Windows) | [shader-programming](../config/skills/shader-programming) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`sharpen`](#skill-sharpen) | `engineering` | vault (Linux) / copied (Windows) | [sharpen](../config/skills/sharpen) | [Category](#skill-sharpen) |
| [`skill-creator`](#skill-skill-creator) | `core` | core (auto-loaded) | [skill-creator](../config/skills/skill-creator) | [Category](#skill-skill-creator) |
| [`sr-screener`](#skill-sr-screener) | `academic` | vault (Linux) / copied (Windows) | [sr-screener](../config/skills/sr-screener) | [Category](#skill-sr-screener) |
| [`steam-publish`](#skill-steam-publish) | `gamedev-workflows` | vault (Linux) / copied (Windows) | [steam-publish](../config/skills/steam-publish) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`subagent-driven-development`](#skill-subagent-driven-development) | `engineering` | vault (Linux) / copied (Windows) | [subagent-driven-development](../config/skills/subagent-driven-development) | [Category](#skill-subagent-driven-development) |
| [`supabase`](#skill-supabase) | `web-dev` | vault (Linux) / copied (Windows) | [supabase](../config/skills/supabase) | [Category](#skill-supabase) |
| [`survival-crafting`](#skill-survival-crafting) | `gamedev-genres` | vault (Linux) / copied (Windows) | [survival-crafting](../config/skills/survival-crafting) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`systematic-debugging`](#skill-systematic-debugging) | `core` | core (auto-loaded) | [systematic-debugging](../config/skills/systematic-debugging) | [Category](#skill-systematic-debugging) |
| [`test-driven-development`](#skill-test-driven-development) | `verification-debugging` | vault (Linux) / copied (Windows) | [test-driven-development](../config/skills/test-driven-development) | [Category](#skill-test-driven-development) |
| [`test-quality`](#skill-test-quality) | `engineering` | vault (Linux) / copied (Windows) | [test-quality](../config/skills/test-quality) | [Category](#skill-test-quality) |
| [`thermo-nuclear-code-quality-review`](#skill-thermo-nuclear-code-quality-review) | `engineering` | vault (Linux) / copied (Windows) | [thermo-nuclear-code-quality-review](../config/skills/thermo-nuclear-code-quality-review) | [Category](#skill-thermo-nuclear-code-quality-review) |
| [`thermo-nuclear-review`](#skill-thermo-nuclear-review) | `engineering` | vault (Linux) / copied (Windows) | [thermo-nuclear-review](../config/skills/thermo-nuclear-review) | [Category](#skill-thermo-nuclear-review) |
| [`thermos`](#skill-thermos) | `engineering` | vault (Linux) / copied (Windows) | [thermos](../config/skills/thermos) | [Category](#skill-thermos) |
| [`threejs-animation`](#skill-threejs-animation) | `threejs` | vault (Linux) / copied (Windows) | [threejs-animation](../config/skills/threejs-animation) | [Category](#skill-threejs-animation) |
| [`threejs-fundamentals`](#skill-threejs-fundamentals) | `threejs` | vault (Linux) / copied (Windows) | [threejs-fundamentals](../config/skills/threejs-fundamentals) | [Category](#skill-threejs-fundamentals) |
| [`threejs-geometry`](#skill-threejs-geometry) | `threejs` | vault (Linux) / copied (Windows) | [threejs-geometry](../config/skills/threejs-geometry) | [Category](#skill-threejs-geometry) |
| [`threejs-gltf-loading`](#skill-threejs-gltf-loading) | `threejs` | vault (Linux) / copied (Windows) | [threejs-gltf-loading](../config/skills/threejs-gltf-loading) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`threejs-interaction`](#skill-threejs-interaction) | `threejs` | vault (Linux) / copied (Windows) | [threejs-interaction](../config/skills/threejs-interaction) | [Category](#skill-threejs-interaction) |
| [`threejs-lighting`](#skill-threejs-lighting) | `threejs` | vault (Linux) / copied (Windows) | [threejs-lighting](../config/skills/threejs-lighting) | [Category](#skill-threejs-lighting) |
| [`threejs-loaders`](#skill-threejs-loaders) | `threejs` | vault (Linux) / copied (Windows) | [threejs-loaders](../config/skills/threejs-loaders) | [Category](#skill-threejs-loaders) |
| [`threejs-materials`](#skill-threejs-materials) | `threejs` | vault (Linux) / copied (Windows) | [threejs-materials](../config/skills/threejs-materials) | [Category](#skill-threejs-materials) |
| [`threejs-materials-lighting`](#skill-threejs-materials-lighting) | `threejs` | vault (Linux) / copied (Windows) | [threejs-materials-lighting](../config/skills/threejs-materials-lighting) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`threejs-postprocessing`](#skill-threejs-postprocessing) | `threejs` | vault (Linux) / copied (Windows) | [threejs-postprocessing](../config/skills/threejs-postprocessing) | [Category](#skill-threejs-postprocessing) |
| [`threejs-scene-setup`](#skill-threejs-scene-setup) | `threejs` | vault (Linux) / copied (Windows) | [threejs-scene-setup](../config/skills/threejs-scene-setup) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`threejs-shaders`](#skill-threejs-shaders) | `threejs` | vault (Linux) / copied (Windows) | [threejs-shaders](../config/skills/threejs-shaders) | [Category](#skill-threejs-shaders) |
| [`tower-defense`](#skill-tower-defense) | `gamedev-genres` | vault (Linux) / copied (Windows) | [tower-defense](../config/skills/tower-defense) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`typescript-best-practices`](#skill-typescript-best-practices) | `web-dev` | vault (Linux) / copied (Windows) | [typescript-best-practices](../config/skills/typescript-best-practices) | [Category](#skill-typescript-best-practices) |
| [`unity-animation`](#skill-unity-animation) | `unity` | vault (Linux) / copied (Windows) | [unity-animation](../config/skills/unity-animation) | [Category](#skill-unity-animation) |
| [`unity-build-pipeline`](#skill-unity-build-pipeline) | `unity` | vault (Linux) / copied (Windows) | [unity-build-pipeline](../config/skills/unity-build-pipeline) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`unity-build-size`](#skill-unity-build-size) | `unity` | vault (Linux) / copied (Windows) | [unity-build-size](../config/skills/unity-build-size) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`unity-csharp-scripting`](#skill-unity-csharp-scripting) | `unity` | vault (Linux) / copied (Windows) | [unity-csharp-scripting](../config/skills/unity-csharp-scripting) | [Category](#skill-unity-csharp-scripting) |
| [`unity-input-system`](#skill-unity-input-system) | `unity` | vault (Linux) / copied (Windows) | [unity-input-system](../config/skills/unity-input-system) | [Category](#skill-unity-input-system) |
| [`unity-navmesh`](#skill-unity-navmesh) | `unity` | vault (Linux) / copied (Windows) | [unity-navmesh](../config/skills/unity-navmesh) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`unity-physics`](#skill-unity-physics) | `unity` | vault (Linux) / copied (Windows) | [unity-physics](../config/skills/unity-physics) | [Category](#skill-unity-physics) |
| [`unity-scriptableobjects`](#skill-unity-scriptableobjects) | `unity` | vault (Linux) / copied (Windows) | [unity-scriptableobjects](../config/skills/unity-scriptableobjects) | [Category](#skill-unity-scriptableobjects) |
| [`unity-tilemap-2d`](#skill-unity-tilemap-2d) | `unity` | vault (Linux) / copied (Windows) | [unity-tilemap-2d](../config/skills/unity-tilemap-2d) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`unreal-behavior-trees`](#skill-unreal-behavior-trees) | `unreal` | vault (Linux) / copied (Windows) | [unreal-behavior-trees](../config/skills/unreal-behavior-trees) | [Category](#skill-unreal-behavior-trees) |
| [`unreal-blueprints`](#skill-unreal-blueprints) | `unreal` | vault (Linux) / copied (Windows) | [unreal-blueprints](../config/skills/unreal-blueprints) | [Category](#skill-unreal-blueprints) |
| [`unreal-cpp-gameplay`](#skill-unreal-cpp-gameplay) | `unreal` | vault (Linux) / copied (Windows) | [unreal-cpp-gameplay](../config/skills/unreal-cpp-gameplay) | [Category](#skill-unreal-cpp-gameplay) |
| [`unreal-enhanced-input`](#skill-unreal-enhanced-input) | `unreal` | vault (Linux) / copied (Windows) | [unreal-enhanced-input](../config/skills/unreal-enhanced-input) | [Category](#skill-unreal-enhanced-input) |
| [`unreal-niagara`](#skill-unreal-niagara) | `unreal` | vault (Linux) / copied (Windows) | [unreal-niagara](../config/skills/unreal-niagara) | [Category](#skill-unreal-niagara) |
| [`unreal-packaging`](#skill-unreal-packaging) | `unreal` | vault (Linux) / copied (Windows) | [unreal-packaging](../config/skills/unreal-packaging) | [Category](#skill-unreal-packaging) |
| [`using-git-worktrees`](#skill-using-git-worktrees) | `engineering` | vault (Linux) / copied (Windows) | [using-git-worktrees](../config/skills/using-git-worktrees) | [Category](#skill-using-git-worktrees) |
| [`verification-before-completion`](#skill-verification-before-completion) | `core` | core (auto-loaded) | [verification-before-completion](../config/skills/verification-before-completion) | [Category](#skill-verification-before-completion) |
| [`verification-loop`](#skill-verification-loop) | `verification-debugging` | vault (Linux) / copied (Windows) | [verification-loop](../config/skills/verification-loop) | [Category](#skill-verification-loop) |
| [`visual-novel`](#skill-visual-novel) | `gamedev-genres` | vault (Linux) / copied (Windows) | [visual-novel](../config/skills/visual-novel) | [Creative, Media, Gaming & 3D](#creative-media-gaming-3d) |
| [`voxel-craft-cad`](#skill-voxel-craft-cad) | `minecraft` | vault (Linux) / copied (Windows) | [voxel-craft-cad](../config/skills/voxel-craft-cad) | [Category](#skill-voxel-craft-cad) |
| [`web-artifacts-builder`](#skill-web-artifacts-builder) | `web-dev` | vault (Linux) / copied (Windows) | [web-artifacts-builder](../config/skills/web-artifacts-builder) | [Category](#skill-web-artifacts-builder) |
| [`web-design-guidelines`](#skill-web-design-guidelines) | `web-dev` | vault (Linux) / copied (Windows) | [web-design-guidelines](../config/skills/web-design-guidelines) | [Category](#skill-web-design-guidelines) |
| [`web-research`](#skill-web-research) | `academic` | vault (Linux) / copied (Windows) | [web-research](../config/skills/web-research) | [Category](#skill-web-research) |
| [`webapp-testing`](#skill-webapp-testing) | `verification-debugging` | vault (Linux) / copied (Windows) | [webapp-testing](../config/skills/webapp-testing) | [Category](#skill-webapp-testing) |
| [`xlsx`](#skill-xlsx) | `data-science` | vault (Linux) / copied (Windows) | [xlsx](../config/skills/xlsx) | [Category](#skill-xlsx) |
