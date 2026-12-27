---
description: "AGY verification gate: Iron Law fresh verification evidence before any completion claim, 5-step gate function, Red-Flag wording ban, Red-Green proof, and VCS diff audit."
agent: build
---

# /verification-before-completion: Evidence Before Claims

Verify completion rigorously before asserting any work is done, fixed, or passing: $ARGUMENTS

## The Iron Law

```
NO COMPLETION CLAIMS WITHOUT FRESH VERIFICATION EVIDENCE
```

If you have not executed the full verification command fresh in this turn and read its complete output, you CANNOT claim it passes.

## The 5-Step Gate Function

1. **IDENTIFY**: Select the exact command(s) that prove each claim (build, typecheck, lint, tests, audit).
2. **RUN**: Execute the full command fresh (never extrapolate from partial or prior runs).
3. **READ**: Inspect full output, raw exit code, and failure counts.
4. **VERIFY**: Confirm the observed output strictly matches the claim.
5. **ONLY THEN**: State the verified result citing exact commands and exit codes.

## Non-Negotiable Proof Standards

- **Red-Flag Wording Ban**: NEVER use `"should pass"`, `"probably"`, `"seems to"`, `"looks right"`, or `"Done!"` without raw exit code `0`.
- **Red-Green Regression Proof**: Confirm bug-fix tests actually fail without the fix and pass with it.
- **VCS Diff & Requirements Audit**: Independently inspect `git status --short` and `git diff` and verify every requirement line by line — never trust a subagent's `"success"` claim unverified.
