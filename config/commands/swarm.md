---
description: Coordinate parallel headless OpenCode workers over a shared SQLite message board with isolated git worktrees (zenith-swarm)
agent: build
---

# /swarm: Parallel Multi-Worker Swarm Orchestration

Coordinate parallel headless `opencode run --archived --format json --auto` workers over a shared SQLite WAL board using `zenith-swarm`: $ARGUMENTS

## How It Works

1. Initializes a shared SQLite WAL board (`swarms`, `workers`, `messages`) with atomic `@mention` posts and `busy_timeout=15000`.
2. Fans out `tasks.json` slices in parallel (`ThreadPoolExecutor`), isolating each worker in its own `git worktree` (`--worktrees`) with `.env`/`.worktreeinclude` copied safely and excluded from `git add`.
3. Enforces **progressive disclosure**: each worker receives only its scoped slice + `#seq` ref (never full repo trees or full board dumps), and inherits OpenCode's 2-Tier SkillRouter (only 8 core skills auto-loaded; 282 vault skills loaded on demand).
4. Runs a synthesis pass and cleans up temporary worktrees in `finally`.

## Usage

```bash
zenith-swarm run --dir <repo> --tasks <tasks.json> --mode code --worktrees --dry-run
zenith-swarm run --dir <repo> --tasks <tasks.json> --mode code --worktrees [--models m1,m2] [--max-workers 4] [--sandbox]
zenith-swarm status --db <board.db>
zenith-swarm board --db <board.db> --since 0 --summary [--seqs 1,4] [--limit 20]
```

## Rules

- Preview with `--dry-run` before running a multi-worker code swarm.
- Always pass `--worktrees` for parallel code edits and keep owned files disjoint.
- Pull board context progressively with `--summary`, `--since`, `--seqs`, and `--limit`.
