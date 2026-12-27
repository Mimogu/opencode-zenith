---
description: "Structured design discovery before creative work: read-only hard-gate, codebase recon first, one-at-a-time questions, 2-3 approaches, and approved design handoff to /plan."
agent: build
---

# /brainstorming: Design Discovery & Alignment

Explore requirements, trade-offs, and architecture before building: $ARGUMENTS

<HARD-GATE>
ZERO CODE, FILE EDITS, OR SCAFFOLDING until the user has explicitly approved the chosen approach and design specification.
</HARD-GATE>

## Protocol

1. **Look Before You Ask**:
   - Inspect relevant codebase files, existing specs, and constraints before your first question.
   - Never ask what the project or prompt already answers, and never reopen decided constraints.

2. **One-at-a-Time Discovery**:
   - Clarify missing intent ("what" and "why") one focused question at a time in the user's terms.
   - Prefer concrete choices with trade-offs and a clear recommended default.

3. **Present 2–3 Concrete Approaches**:
   - Lay out 2–3 viable architectural approaches with explicit trade-offs, complexity, and your recommendation.
   - Have the user select an approach before writing the design.

4. **Size the Work & Play It Back**:
   - Write a right-sized design spec (short summary for focused changes; structured design doc for complex features) covering components, interfaces, edge cases, and non-goals.
   - Play back key decisions and ask for explicit approval, then hand off cleanly to `/plan` (or `/plans`).
