---
description: "Proactively compress session context into a Verified Workspace Ledger and persist a compact zenith.handoff.v2 snapshot at .zenith/handoffs/latest.yaml."
agent: build
---

# /compact: Verified Workspace Ledger & Handoff Compression

Proactively compress current working context into a verified, high-density handoff snapshot: $ARGUMENTS

## Protocol

1. **Capture Live Workspace Ground Truth**:
   - Run live git inspection commands first (never rely on memory of earlier state):
     ```bash
     git rev-parse --abbrev-ref HEAD && git rev-parse --short HEAD
     git status --short
     git diff --stat
     ```

2. **Emit High-Density Verified Workspace Ledger**:
   Present a crisp, factual ledger containing:
   - **Objective**: Current user goal and acceptance criteria.
   - **Locked Decisions & Invariants**: Design decisions and constraints that must not be regressed.
   - **Modified Files**: Exact paths from live `git status --short` with a 1-line summary of each change.
   - **Verification Evidence**: Exact commands executed and their observed raw exit codes / pass counts.
   - **Dead Ends**: Failed approaches or ruled-out hypotheses (so the next turn/session never retries them unchanged).
   - **Next Concrete Step**: Exact file, symbol, and next verification command to run.

3. **Persist Compact Snapshot (`.zenith/handoffs/latest.yaml`)**:
   - Write `.zenith/handoffs/latest.yaml` in `zenith.handoff.v2` YAML format capturing the live git state, objective, invariants, modified files, dead ends, active todos, and next step.
   - Keep the file compact (**≤ 3 KB**) and strictly verify it contains **zero secrets, API keys, tokens, or `.env` values**.

4. **Resume Guidance**:
   - Confirm `.zenith/handoffs/latest.yaml` was written cleanly.
   - Note that the user can now run native context compaction or open a fresh session and run `/handoff` to resume seamlessly with zero lost invariants.
