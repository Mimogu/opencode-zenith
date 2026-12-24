---
description: Run a Best-of-N parallel git worktree patch tournament with a cross-model adversarial critic (zenith-race)
agent: build
---

# /race: Best-of-N Parallel Worktree Tournament

Race multiple model families in isolated `git worktree` branches and pick the best verified patch using `zenith-race`: $ARGUMENTS

## How It Works

1. Spawns N isolated `git worktree` branches (defaulting to distinct model families from `zenith-config.json`), copies `.env` / `.worktreeinclude` files, and assigns unique `ZENITH_PORT_OFFSET` values so parallel test servers never collide.
2. Runs N fresh `opencode run --archived --format json` workers in parallel.
3. Independently executes `--verify` in every worktree and filters out failing patches.
4. Runs a fresh-context **cross-model adversarial critic** to hunt subtle bugs, race conditions, and vacuous tests across passing diffs.
5. Prints a leaderboard and (with `--apply`) rebases the winning branch cleanly onto `HEAD` and cleans up temporary worktrees.

## Usage

Preview the tournament plan first:

```bash
zenith-race --dir <repo> --prompt "<bug or feature>" --verify "<test_cmd>" --dry-run
```

Run the tournament (add `--apply` to rebase the winner onto `HEAD`):

```bash
zenith-race --dir <repo> --prompt "<bug or feature>" --verify "<test_cmd>" [--models m1,m2,m3] [--critic <model>] [--apply]
```

## Rules

- Always ensure `--verify` is a deterministic command that fails before the fix and exits `0` only when the task is genuinely solved.
- Only pass `--apply` when the working tree is clean and the user wants the winning patch rebased onto `HEAD`.
