---
description: "AGY end-to-end Git workflow: branching strategy, conventional commits, safe merge/rebase conflict resolution, git worktree isolation, and verified branch finishing."
agent: build
---

# /git-workflow: End-to-End Git Discipline

Apply disciplined branching, history hygiene, worktree isolation, and verified branch integration for: $ARGUMENTS

## Protocol

1. **Branching & Worktree Isolation**:
   - Choose the right strategy (GitHub Flow default; Trunk-Based or GitFlow when appropriate).
   - Use `git worktree` for parallel or risky feature work so workspaces stay isolated; never commit directly to `main`/`master` without explicit user consent.

2. **Clean History & Conventional Commits**:
   - Keep commits atomic and scoped using Conventional Commits (`feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `perf`, `ci`, `revert`) with concise `<type>(<scope>): <subject>`.
   - Never rewrite or force-push shared/remote history without explicit approval.

3. **Safe Merge, Rebase & Conflict Resolution**:
   - Inspect `git status`, `git diff`, and both sides of every conflict before resolving; never blindly accept ours/theirs.
   - Re-run build and test suites fresh after any merge or rebase.

4. **Finishing a Branch (Verified Gate)**:
   - Run the full test/lint/verification suite fresh and confirm exit code `0` BEFORE presenting integration choices.
   - Present explicit options — **merge locally**, **open PR**, **keep branch**, or **discard & clean up worktree** — and never push to a remote or delete remote branches unless the user explicitly asks.
