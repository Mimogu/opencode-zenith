---
description: "AGY systematic debugging protocol: Iron Law root-cause investigation first, boundary instrumentation, single-variable hypotheses, failing test first, and 3-strike gate."
agent: build
---

# /systematic-debugging: Root-Cause Debugging

Investigate and resolve the defect using strict root-cause discipline: $ARGUMENTS

## The Iron Law

```
NO FIXES WITHOUT ROOT CAUSE INVESTIGATION FIRST
```

Proposing or applying fixes before Phase 1 is complete violates this protocol.

## Four Mandatory Phases

1. **Phase 1 — Root Cause Investigation**:
   - Read complete error messages, stack traces, exit codes, and recent `git diff` changes.
   - Reproduce consistently; in multi-component systems, add boundary instrumentation (log inputs, outputs, env, state at each boundary) to prove WHICH layer fails before changing code.
   - Trace bad values backward to their origin.
2. **Phase 2 — Pattern Analysis**:
   - Compare against a complete working reference implementation in the codebase and list every difference.
3. **Phase 3 — Single-Variable Hypothesis**:
   - State one explicit hypothesis (`"X causes Y because Z"`), test the smallest single-variable change, and verify before proceeding — never stack multiple speculative edits.
4. **Phase 4 — Failing Test, Minimal Fix & 3-Strike Gate**:
   - Write a failing automated test reproducing the root cause BEFORE applying one minimal fix; verify Red → Green and full test suite pass.
   - **3-Strike Architectural Gate**: If **3 fixes fail**, **STOP before Fix #4** — question the architecture and escalate to the user instead of patching symptoms.
