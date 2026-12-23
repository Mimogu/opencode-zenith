---
name: problem-decomposition
description: Break complex, ambiguous goals into minimal, verifiable, risk-ordered milestones with explicit invariants and clear completion criteria before execution.
---

# Problem Decomposition

Use this skill when facing a large, vague, or multi-system task where jumping straight into implementation risks wasted work or dead ends.

## 1. Clarify the Contract First
Before breaking down work, pin down 4 things:
1. **Goal:** What observable outcome proves success?
2. **Constraints:** Hard limits (time, budget, backwards compatibility, OS/runtime, forbidden changes).
3. **Invariants:** What must *never* break while making changes?
4. **Unknowns:** What assumptions need a 2-minute spike or check before committing?

## 2. Risk-First Milestone Slicing
- **De-risk first:** Tackle the highest-uncertainty interface, API, or data constraint in Milestone 1 (fail fast before building scaffolding on a wrong assumption).
- **Vertical slices over horizontal layers:** Each milestone should produce a testable, end-to-end working increment rather than 5 half-finished layers.
- **Keep slices small:** 3–7 distinct milestones, each with a concrete verification check (test command, live probe, or diff check).

## 3. Anti-Patterns to Avoid
- Over-engineering abstractions before the second concrete use case exists.
- Bundling unrelated refactors into a bug-fix or feature slice.
- Starting implementation while core requirements are still contradictory — ask 1–3 focused clarifying questions first.
