---
description: "Mechanical 6-phase verification enforcing the Iron Law, fresh exit codes, Red-Flag wording ban, Red-Green regression proof, and VCS diff/requirements audit."
agent: verifier
subagent: true
---

# /verify: Mechanical Verification & Iron Law Gate

Run fresh, evidence-based verification to validate recent work: $ARGUMENTS

## The Iron Law

```
NO COMPLETION CLAIMS WITHOUT FRESH VERIFICATION EVIDENCE
```

If you did not run the full verification command in this turn and read its complete output, you CANNOT claim it passes.

## The 5-Step Gate Function

1. **IDENTIFY**: Which exact command proves this claim?
2. **RUN**: Execute the full command fresh with `set -o pipefail` (never rely on cached/prior runs).
3. **READ**: Inspect full output, exit code, and error/failure counts.
4. **VERIFY**: Does observed output actually prove the claim?
5. **ONLY THEN**: State PASS or FAIL with raw evidence.

## 6-Phase Mechanical Verification Pipeline

1. **Phase 1: Build Verification** — Run the project build (`npm run build`, `bun run build`, `cargo build`, `make`, or N/A if pure interpreted).
2. **Phase 2: Static Type Check** — Run type analysis (`npx tsc --noEmit`, `pyright`, `mypy`).
3. **Phase 3: Linter & Formatting** — Run linters (`npm run lint`, `eslint`, `ruff check`, `cargo clippy`).
4. **Phase 4: Test Suite & Red-Green Regression Proof** — Run the full test suite (`bun test`, `npm test`, `pytest`, `cargo test`, `unittest`). For bug fixes, confirm the regression test actually fails without the fix and passes with it (Red → Green).
5. **Phase 5: Security Grep** — Scan `git diff` for leaked secrets/tokens, debug `console.log`, disabled auth checks, or unsafe deserialization.
6. **Phase 6: VCS Diff & Requirements Audit** — Inspect `git status --short`, `git diff --stat`, and `git diff`. Never trust a subagent's `"success"` report blindly; verify every requirement line by line against actual code changes.

## Red-Flag Wording Ban

Strictly reject `"should pass"`, `"probably fixed"`, `"seems to work"`, `"looks correct"`, `"partial check is enough"`, or premature `"Done!"`/`"Perfect!"` without fresh exit code `0`.

## Required Output Table

| Phase | Command Executed | Exit Code | Status | Notes |
| :--- | :--- | :--- | :--- | :--- |
| 1. Build | `<command>` | `0` | PASS/FAIL | ... |
| 2. Typecheck | `<command>` | `0` | PASS/FAIL | ... |
| 3. Lint | `<command>` | `0` | PASS/FAIL | ... |
| 4. Tests | `<command>` | `0` | PASS/FAIL | ... |
| 5. Security | `<command>` | `0` | PASS/FAIL | ... |
| 6. Diff & Reqs | `git diff` | `0` | PASS/FAIL | ... |

Final Status: **PASS** only if all applicable exit codes are `0` and requirements match; otherwise **FAIL** with concrete remediation steps.
