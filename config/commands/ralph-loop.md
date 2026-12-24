---
description: Run a fresh-context-per-task outer loop (zenith-loop / Ralph-over-OpenCode) with deterministic verification gating
agent: build
---

# /ralph-loop: Fresh-Context Outer Loop

Orchestrate multi-feature work with zero context rot using `zenith-loop`: $ARGUMENTS

## How It Works

Each pending feature in `.zenith-loop/feature_list.json` runs in a **100% fresh `opencode run --archived --format json` process**, gated by an independent deterministic `verify_cmd`. A feature is marked `passes: true` (and checkpoint-committed) ONLY when `verify_cmd` exits `0`.

## Workflow

1. **Initialize the loop** in the target repository (if `.zenith-loop/` does not exist):

```bash
zenith-loop init --dir <repo> --goal "<overall goal>" --tasks <tasks.json>
```

Each task entry in `tasks.json` should have:
`{"id": "F001", "title": "...", "description": "...", "verify_cmd": "..."}`

2. **Preview commands safely (dry-run)**:

```bash
zenith-loop run --dir <repo> --dry-run
```

3. **Execute the outer loop** (add `--sandbox` to restrict writes via Bubblewrap `bwrap`):

```bash
zenith-loop run --dir <repo> --max-tasks 5 --max-retries 3 --sandbox
```

## Rules

- Always inspect `.zenith-loop/feature_list.json` and `.zenith-loop/progress.md` after a run to review completed vs blocked features.
- Never manually set `passes: true` without running `verify_cmd` and confirming exit code `0`.
- If the user did not specify `--dir`, default to the current working directory.
