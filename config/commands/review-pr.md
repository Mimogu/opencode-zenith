---
description: Review a PR for correctness, tests, types, maintainability, documentation and security. Use /code-review for a standalone checklist.
---

Run a comprehensive multi-perspective review of a pull request.

## Usage

`/review-pr [PR-number-or-URL] [--focus=comments|tests|errors|types|code|simplify]`

If no PR is specified, review the current branch's PR. If no focus is specified, run the full review stack.

## Steps

1. Identify the PR:
   - use `gh pr view` to get PR details, changed files, and diff
2. Find project guidance:
   - look for `AGENTS.md` (and `CLAUDE.md` if present in the repo), lint config, TypeScript config, repo conventions
3. Use the requested focus. For a full pass, group checks by specialist:
   - `code-reviewer`: correctness, comments, types and simplification
   - `verifier`: tests, edge cases and silent failures
   - `security-reviewer`: permissions, sensitive data and unsafe inputs
   - Review directly if delegation is unavailable. Do not change the PR.
4. Aggregate results:
   - dedupe overlapping findings
   - rank by severity
5. Report findings grouped by severity

## Confidence Rule

Only report issues with confidence >= 80:

- Critical: bugs, security, data loss
- Important: missing tests, quality problems, style violations
- Advisory: suggestions only when explicitly requested
