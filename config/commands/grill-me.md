---
description: "Interactive design alignment interview. Read-only hard-gate: inspects the codebase first, then grills assumptions one decision at a time before handoff to /plan."
agent: build
---

# /grill-me: Design Alignment Interview

Interactively stress-test assumptions, trade-offs, and architecture before any implementation for: $ARGUMENTS

<HARD-GATE>
READ-ONLY MODE. Do NOT create, modify, scaffold, or commit any code or files during `/grill-me`. Stay strictly in discovery and design alignment until every critical branch is resolved and the user explicitly approves moving to planning or implementation.
</HARD-GATE>

## Protocol

1. **Look-Before-You-Ask Codebase Recon**:
   - Before asking your first question, read the relevant existing files, configs, callers, tests, and recent git history.
   - Ground every observation in concrete codebase evidence (`file:symbol`).
   - NEVER ask a question the codebase or the user's prompt already answers, and NEVER reopen already-settled decisions.

2. **Separate User Decisions from Agent Defaults**:
   - **Ask the user** only about choices that change product behavior, architecture, contracts, edge-case policy, breaking changes, security boundaries, or UX-vs-complexity trade-offs.
   - **State routine defaults** briefly as assumptions they can override rather than grilling them on low-level boilerplate.

3. **One-at-a-Time Decision Tree**:
   - Walk down unresolved branches of the design tree **one question at a time** (do not dump a 10-question questionnaire).
   - For each question, present 2–3 concrete options with explicit trade-offs AND your recommended default.
   - Adapt subsequent questions based on prior answers until no high-impact ambiguity remains.

4. **Hardened Synthesis & `/plan` Handoff**:
   - Once all critical branches are resolved, present a concise hardened design specification covering:
     - Finalized goals, non-goals, and constraints
     - Chosen architecture, contracts, and edge-case rules
     - Risks, rollback/compatibility notes, and open assumptions
   - Ask for explicit approval, then hand off cleanly to `/plan` (or wait for user confirmation before any code edits).
