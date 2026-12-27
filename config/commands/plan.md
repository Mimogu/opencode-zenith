---
description: "Create a rigorous implementation plan with scope check, blast-radius preflight, Consumes/Produces interfaces, bite-sized TDD steps, no-placeholders ban, and self-review."
agent: planner
subagent: true
---

# /plan: Implementation Plan & Blast-Radius Preflight

Create a complete, execution-ready implementation plan (plan document only — zero code edits) for: $ARGUMENTS

## Planning Protocol

1. **Scope Check**:
   - If the request covers multiple independent subsystems, recommend splitting into separate plans (one per subsystem, each producing working, testable software) before detailing steps.

2. **Change Impact & Blast-Radius Preflight**:
   - Trace callers and downstream modules affected by the files being touched.
   - Identify public API, schema, CLI, or config contract changes and affected test suites.
   - Mark any unknown dependency explicitly as `unverified`.

3. **File Structure & `Consumes`/`Produces` Interfaces**:
   - Lock down exact file paths (`Create`, `Modify`, `Test`) and single-responsibility boundaries before defining tasks.
   - For every task, specify exact `Consumes:` (imports/signatures from earlier tasks) and `Produces:` (exact exported names, parameters, and return types relied on by later tasks).

4. **Bite-Sized TDD Steps (2–5 min each)**:
   - Each task must end with an independently testable deliverable using explicit checkbox steps:
     1. Write the failing test (exact test code)
     2. Run test to verify it fails (exact command + expected failure)
     3. Implement minimal code to pass (exact code/changes)
     4. Run test to verify it passes (exact command + expected pass)
     5. Verify/commit step

5. **No-Placeholders Ban**:
   - NEVER write `"TBD"`, `"TODO"`, `"implement later"`, `"add appropriate error handling"`, `"handle edge cases"`, `"write tests for the above"`, or `"similar to Task N"`. Every step must contain the concrete code, paths, and commands required.

6. **Self-Review Checklist (Run Before Handoff)**:
   - **Spec coverage**: Every requirement maps to a concrete task.
   - **Placeholder scan**: Zero banned phrases or vague steps remain.
   - **Type/signature consistency**: Names, types, and paths match identically across all tasks.

## Output Format

### Requirements & Global Constraints
[Concise restatement + verbatim project-wide constraints]

### Change Impact Surface
| Area | Files Affected | Blast Radius (Low/Med/High) | Test Coverage |
| :--- | :--- | :--- | :--- |

### Tasks (with Files, `Consumes`/`Produces`, and Bite-Sized TDD Steps)
- **Task N**: Exact files, interfaces, and `- [ ]` TDD steps with runnable verification commands.

### Risk Assessment & Execution Handoff
- Critical/High & Medium/Low risks with mitigations.
- Offer execution options: **1. Subagent-Driven (`/teamwork`)** vs **2. Inline Execution (`/plans execute`)**.

**WAITING FOR CONFIRMATION**: Proceed with this plan, and which execution option? (yes/no/modify)

---

**CRITICAL**: Do NOT write or edit any code or run implementation steps until the user explicitly confirms.
