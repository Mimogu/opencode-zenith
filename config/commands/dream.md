---
description: Run offline memory consolidation and session synthesis (zenith-dream)
agent: build
---

# /dream: Offline Memory & Lesson Consolidation

Consolidate recent OpenCode sessions, distill reusable lessons, and prune stale memory entries using `zenith-dream`: $ARGUMENTS

## Usage

Check available options or run a dry-run first:

```bash
zenith-dream --help
zenith-dream --dry-run
```

Run consolidation:

```bash
zenith-dream $ARGUMENTS
```

## Rules

- Prefer `--dry-run` first when the user asks to preview what would be consolidated or pruned.
- Report a concise summary of synthesized lessons, updated memory files, and any skipped or failed sessions.
