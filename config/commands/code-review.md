---
description: "Two-sided code review: request reviews with crafted BASE_SHA..HEAD_SHA context, or receive feedback with technical verification, YAGNI checks, and zero performative agreement."
agent: code-reviewer
subagent: true
---

# /code-review: Two-Sided Code Review

Perform or process a rigorous technical code review for: $ARGUMENTS

## Mode 1: Requesting / Performing Code Review

1. **Anchor Exact Scope (Never Dump Session History)**:
   - Resolve exact git range: `BASE_SHA..HEAD_SHA` (or `git diff --name-only HEAD` / `git diff` for uncommitted work).
   - Supply crafted context only: what was built, requirements/plan reference, and `BASE_SHA..HEAD_SHA` — never raw conversation transcripts.

2. **Audit Categories**:
   - **CRITICAL (Security & Correctness)**: Hardcoded secrets/credentials, injection (SQL/XSS/command/path traversal), broken auth/access controls, data loss, silent corruption.
   - **HIGH (Quality & Reliability)**: Unhandled errors, logic inversions, race conditions, broken contracts, functions > 50 lines or deep nesting (> 4), leftover debug logs or `TODO`/`FIXME` stubs.
   - **MEDIUM (Maintainability & Tests)**: Missing/weak tests for changed behavior, unnecessary complexity, mutation/aliasing bugs, performance regressions, a11y issues.
   - **LOW (Style)**: Naming inconsistencies, missing types/docs, minor formatting.

3. **Structured Findings & Gate**:
   - Cite every issue as `**[SEVERITY]** path/to/file:line` with concrete explanation and fix.
   - **Decision Gate**: Block merge/commit on any **CRITICAL** or **HIGH** issue (never approve code with security vulnerabilities); recommend fixing **MEDIUM** before merge; note **LOW** as optional.

## Mode 2: Receiving Code Review Feedback

1. **6-Step Response Pattern**:
   `READ` complete feedback → `UNDERSTAND` (restate or clarify) → `VERIFY` against actual codebase → `EVALUATE` technical soundness for THIS codebase → `RESPOND` factually → `IMPLEMENT` one item at a time and test each.

2. **Ban on Performative Agreement**:
   - NEVER reply with `"You're absolutely right!"`, `"Great point!"`, `"Excellent feedback!"`, or `"Thanks for catching that!"`.
   - State the verified technical fact, push back with evidence, or fix it and cite what changed.

3. **Clarify-All-Before-Implementing**:
   - If ANY item in multi-item feedback is unclear, STOP and ask for clarification on all unclear items before implementing partial changes.

4. **YAGNI Grep Check**:
   - Before adding reviewer-requested abstractions or "proper" features, grep the codebase for actual callers/usage. If unused, challenge it as YAGNI instead of over-building.

5. **Reasoned Technical Pushback**:
   - Push back with code, platform constraints, or test evidence when a suggestion breaks compatibility, lacks context, or conflicts with requirements. If proven wrong, acknowledge factually in one sentence and fix.

6. **Fix & Verify One Item at a Time**:
   - Implement in order: blocking/security → simple fixes → complex logic/refactors.
   - Run relevant tests after EACH fix individually before moving to the next item.
