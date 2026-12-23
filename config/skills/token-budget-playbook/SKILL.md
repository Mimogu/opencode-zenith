---
name: token-budget-playbook
description: Concrete strategies to minimize token consumption, context-window bloat, and quota burn during agentic coding and research sessions without sacrificing quality.
---

# Token Budget Playbook

Every turn in an agentic session re-sends the entire conversation history. Reducing round-trips and payload size multiplies savings across the whole session.

## 1. Cut Turn Count (Biggest Multiplier)
- **Batch parallel reads & searches:** Issue all independent `read_file`, grep, and status calls in a single turn instead of 1 file per turn.
- **Chain shell commands:** Combine dependent steps with `&&` and independent read-only checks with `;` so build + test + diff run in 1 turn instead of 4.
- **Fix all errors before re-running:** Read the full error list and patch every issue in one batch before re-running tests/builds.

## 2. Shrink Tool Outputs Before They Enter Context
- **Never dump huge files or logs:** Use `StartLine`/`EndLine` on `read_file`, and pipe shell outputs through `rg`, `head -n 60`, `tail -n 60`, or `--stat` / `--oneline`.
- **Search before reading:** Locate exact line numbers with `rg -n` / `grep -n`, then read only the relevant 40–100 line window.
- **Avoid re-reading unchanged files:** Keep track of what you already read in the current session.

## 3. Delegate Noisy Work & Compact Early
- **Offload broad exploration:** Send multi-file codebase surveys or web research to a lightweight subagent (`flash` / `flash_lite` / `research`) and have it return a compact structured summary (file paths, line numbers, key facts) instead of polluting the main context with raw files.
- **Compact at phase boundaries:** Run `/compact` (or start a fresh session with a brief handoff summary) once a major investigation/implementation phase is complete.
- **Keep replies tight:** Concise, structured answers save both output tokens and future input tokens on every subsequent turn.

## 4. Red Flags (Stop & Optimize)
- Reading > 500 lines of a file when you only need one function.
- Running `cat` on lockfiles, minified bundles, `node_modules`, or multi-MB logs.
- Taking 5 sequential turns to inspect 5 independent files.
- Keeping a 100-turn session alive after switching to an unrelated task.
