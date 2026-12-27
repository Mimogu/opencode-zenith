---
description: "Coordinate multi-role specialist subagents in-session via native task delegation with parallel read-only recon, disjoint edits, crafted briefs, and author != verifier."
agent: build
---

# /teamwork: In-Session Multi-Role Subagent Coordination

Orchestrate specialist subagents via OpenCode's native `task` tool to accomplish: $ARGUMENTS

## Available Specialist Roles

- **Recon & Research (Read-Only)**: `explorer` (codebase mapping), `docs-lookup` (official docs/APIs), `browser` (web/UI inspection)
- **Design & Planning**: `planner` (implementation plans & blast radius), `architect` (system design & trade-offs)
- **Implementation**: `build` (general implementation), `tdd-guide` (test-first implementation)
- **Independent Verification (Author != Verifier)**: `code-reviewer` (code & design review), `security-reviewer` (security audit), `verifier` (6-phase mechanical verification)

## Coordination Protocol

1. **Parallel Read-Only Recon First**:
   - Fan out independent read-only lookups (`explorer`, `docs-lookup`, `browser`) in parallel before writing code so architectural contracts are grounded in facts.

2. **Strictly Disjoint Write Ownership**:
   - When delegating implementation across multiple subagents, assign each subagent an explicit, non-overlapping list of owned files and forbidden files.
   - NEVER let two subagents modify the same file concurrently.

3. **Fresh Crafted Context (Never Dump History)**:
   - Give every subagent a self-contained brief stating: exact objective, owned files, forbidden files, shared interfaces/contracts, and exact verification command.
   - Do not paste full conversation history; keep subagent prompts tight and focused.

4. **Author != Verifier & Diff Verification**:
   - Never rely on an implementing subagent's own `"success"` claim.
   - Dispatch `code-reviewer`, `security-reviewer`, or `verifier` independently, inspect `git status --short` and `git diff`, and run the integrated test/build suite fresh before reporting completion.

5. **When to Escalate**:
   - Need isolated `git worktree` sandboxes or multi-model parallel workers across a shared SQLite board → escalate to `/swarm` (`zenith-swarm`).
   - Need competing candidate implementations judged by an automated test gate → escalate to `/race` (`zenith-race`).
