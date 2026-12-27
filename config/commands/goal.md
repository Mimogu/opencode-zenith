---
description: "Autonomous objective execution with upfront verifiable milestones, 3-strike architectural stop rule, clean diff audit, and Iron Law fresh verification."
agent: build
---

# /goal: Autonomous Objective Execution

Execute the user's high-level objective thoroughly, autonomously, and with empirical verification: $ARGUMENTS

## Iron Law

```
NO COMPLETION CLAIMS WITHOUT FRESH VERIFICATION EVIDENCE
```

Never claim success, fixed bugs, or passing checks unless you ran the exact verification command fresh in your final turn and read raw exit code `0`.

## Mission Protocol

1. **Upfront Verifiable Milestone Checklist**:
   - Inspect existing files, tests, and git state BEFORE editing anything.
   - Deconstruct the objective into a numbered checklist of concrete milestones — each listing target files and the exact command that proves it done.

2. **Autonomous Execution Loop**:
   - Execute milestones sequentially with minimal, surgical changes.
   - Verify each milestone immediately after completing it; do not accumulate untested edits.
   - Escalation hints:
     - For long multi-iteration convergence loops against an automated check, consider `/ralph-loop`.
     - When the goal splits into 2–5 independent, disjoint file workstreams, coordinate via `/teamwork` (in-session) or `/swarm` (isolated worktrees).

3. **3-Strike Architectural Stop Rule**:
   - Track fix attempts on any single failure or obstacle.
   - If **3 distinct attempts fail**, **STOP before attempt #4**. Do not keep patching symptoms — question the underlying architecture or assumptions and report the exact blocker, evidence, and options to the user.

4. **Clean Diff & Stub Audit**:
   - Run `git status --short` and `git diff --stat` (plus targeted `git diff` review).
   - Confirm zero unintended file edits, zero placeholder stubs (`TODO`, `TBD`, `FIXME`, empty handlers), zero leftover debug logs, and zero leaked secrets.

5. **Fresh Verification Gate & Final Deliverable**:
   - Run the full relevant build, typecheck, lint, and test commands fresh after the final edit; confirm every command exits `0`.
   - Report:
     - Milestone checklist status with exact file citations
     - Exact verification commands executed, raw exit codes, and pass counts
     - Any remaining risks or follow-up items (never hide failures or skipped checks)
