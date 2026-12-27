---
description: "Coordinate parallel workers with AGY swarm discipline: right-sized slices, disjoint file ownership, cold-start briefs, author != verifier, and zenith-swarm worktrees."
agent: build
---

# /swarm: Parallel Multi-Worker Swarm Orchestration

Coordinate parallel workers over a shared SQLite WAL board with isolated git worktrees using `zenith-swarm` and AGY coordinator discipline: $ARGUMENTS

## AGY Coordinator Discipline

1. **Right-Size Work into 2–5 Slices**:
   - Decompose the objective into 2–5 cohesive, independently verifiable slices.
   - Do not over-fragment trivial edits into tiny workers, and do not dump unrelated subsystems into one worker.

2. **Strictly Disjoint File Ownership**:
   - Assign every worker an explicit list of **owned files/directories** and **forbidden files**.
   - NEVER allow two write-capable workers to edit the same file concurrently.

3. **Cold-Start Self-Contained Briefs**:
   - Workers start fresh with zero coordinator conversation history.
   - Every slice brief MUST specify: exact objective, owned files, forbidden files, shared interfaces/contracts, exact verification command, and what `[done]` looks like.

4. **Author != Verifier Rule**:
   - No worker signs off on its own changes.
   - Dispatch an independent verifier worker (or run an independent verification pass) to audit merged diffs and execute the full test/audit suite.

5. **Board & `[done]` Hygiene**:
   - No greetings or bare acknowledgments; reference prior posts by `#seq`.
   - Post actionable results (files changed, test output), not bare status.
   - Prefix final deliverable posts with `@coordinator [done] <summary>`.
   - Pull board context progressively with `--summary`, `--since`, `--seqs`, and `--limit`.

6. **Post-Merge Integration Verification**:
   - After merging worker worktrees and before reporting completion, run full repository tests, linters, and audits on the integrated tree and confirm raw exit code `0`.
   - Clean up temporary worktrees in `finally`; never push to a remote unless explicitly asked.

## `zenith-swarm` CLI Usage

```bash
zenith-swarm run --dir <repo> --tasks <tasks.json> --mode code --worktrees --dry-run
zenith-swarm run --dir <repo> --tasks <tasks.json> --mode code --worktrees [--models m1,m2] [--max-workers 4] [--sandbox]
zenith-swarm status --db <board.db>
zenith-swarm board --db <board.db> --since 0 --summary [--seqs 1,4] [--limit 20]
```

## Rules

- Always preview with `--dry-run` before launching a multi-worker code swarm.
- Always pass `--worktrees` for parallel code edits so `.env`/`.worktreeinclude` are handled safely without cross-worker collisions.
