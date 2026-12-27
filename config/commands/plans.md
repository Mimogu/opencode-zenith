---
description: "AGY dual-verb plans workflow (write or execute): scope check, file structure with Consumes/Produces interfaces, bite-sized TDD steps, no-placeholders gate, and execution handoff."
agent: build
---

# /plans: Write & Execute Implementation Plans

Write a comprehensive implementation plan (`write`, default) or execute an approved plan (`execute`) for: $ARGUMENTS

## Verb 1: `write` (Plan Only — Zero Code Edits)

1. **Scope Check**: If the spec spans multiple independent subsystems, split into separate plans — one per independently testable subsystem.
2. **File Structure & Interfaces**: Map exact `Create`, `Modify`, and `Test` paths plus explicit `Consumes:` and `Produces:` signatures for every task.
3. **Bite-Sized TDD Steps (2–5 min each)**: Write each task as `- [ ]` steps: failing test → run & observe FAIL → minimal implementation → run & observe PASS → commit.
4. **No-Placeholders Gate**: Ban `"TBD"`, `"TODO"`, `"implement later"`, `"add validation"`, `"write tests for the above"`, and `"similar to Task N"`. Every step must include exact code, paths, and commands.
5. **Self-Review & Execution Handoff**: Audit spec coverage, placeholder scan, and cross-task type/name consistency, then offer **Subagent-Driven (`/teamwork`)** vs **Inline Execution (`/plans execute`)**. Do NOT edit code until confirmed.

## Verb 2: `execute` (Run an Approved Plan)

1. **Load & Critically Review First**: Read the plan completely; raise any gaps or blockers before editing. Use an isolated worktree if appropriate — never implement directly on `main`/`master` without explicit consent.
2. **Execute Task-by-Task**: Follow each task's exact steps and run its verification command fresh before moving to the next task.
3. **Stop on Blockers**: If a dependency is missing, instructions are unclear, or verification fails repeatedly, STOP and ask rather than guessing.
4. **Finish Cleanly**: Once all tasks pass verification, finish integration via `/git-workflow`.
