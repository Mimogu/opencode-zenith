---
description: "Systematic 4-phase root-cause debugging enforcing the Iron Law, multi-component boundary instrumentation, single-variable hypotheses, failing test first, and 3-strike gate."
agent: build
---

# /debug: Systematic Root-Cause Debugging

Diagnose and fix the reported issue by finding the true root cause first: $ARGUMENTS

## The Iron Law

```
NO FIXES WITHOUT ROOT CAUSE INVESTIGATION FIRST
```

Symptom fixes are failure. Do NOT propose or apply any code fix until Phase 1 is complete.

## The Four Phases

### Phase 1: Root Cause Investigation
1. **Read Errors Completely**: Inspect exact error messages, stack traces, exit codes, and line numbers — never skim.
2. **Reproduce Consistently**: Establish minimal, deterministic reproduction steps before editing application code.
3. **Inspect Recent Changes**: Check `git status`, `git diff`, recent commits, config, and environment deltas.
4. **Multi-Component Boundary Instrumentation**: When the bug crosses boundaries (CLI → plugin → API → DB/filesystem), log inputs, outputs, env, and state at **each component boundary** and run once to prove WHICH layer fails before changing logic.
5. **Trace Backward**: Trace bad values up the call stack to their original source; fix at the source, never the symptom.

### Phase 2: Pattern Analysis & Reference Comparison
1. Locate similar working code in the same repository.
2. Read the working reference implementation **completely** (do not skim).
3. List every difference (config, types, order of operations, dependencies) between working and broken paths.

### Phase 3: Single-Variable Hypothesis Testing
1. State one specific hypothesis explicitly: `"I think X is the root cause because Y."`
2. Test with the **smallest possible single-variable change**; never bundle multiple speculative edits.
3. If disproven, revert and form a new hypothesis — do not stack fixes on top of failed attempts.

### Phase 4: Surgical Implementation & 3-Strike Architectural Gate
1. **Failing Test First**: Create the simplest automated failing test reproducing the root cause BEFORE applying the fix.
2. **Single Root-Cause Fix**: Apply one clean, minimal fix with no bundled refactors.
3. **Fresh Verification**: Confirm the new test now passes (Red → Green) and run the full test suite with raw exit code `0`.
4. **3-Strike Architectural Escalation Gate**: If **3 fix attempts fail**, **STOP before Fix #4**. Multiple failures signal an architectural flaw, not a missed typo — question fundamentals and escalate to the user before attempting more edits.

## Red Flags & Rationalizations — STOP and Return to Phase 1

| Excuse | Reality |
| :--- | :--- |
| "Quick fix for now, investigate later" | Symptom patches hide root causes and multiply rework. |
| "Try changing X and Y together" | Multi-variable edits prevent isolating what worked. |
| "Skip the test, I'll check manually" | Write the failing test first; prove Red → Green. |
| "One more fix attempt" (after 3 failures) | Hit the 3-Strike Gate — stop and reassess architecture. |
