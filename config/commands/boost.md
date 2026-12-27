---
description: "Max-rigor escalation mode: deep first-principles analysis, exhaustive edge-case audit, policy-respecting strong-model/high-effort boost, and independent verification."
agent: build
---

# /boost: Max-Rigor Escalation Mode

Apply maximum analytical rigor, edge-case scrutiny, and independent verification to: $ARGUMENTS

*(When active, Zenith's context engine automatically escalates reasoning effort and strong-model routing within your configured policy.)*

## Protocol

1. **First-Principles Deep Inspection**:
   - Read every relevant source file, config, schema, caller, and test directly — zero skimming, assumptions, or surface-level pattern matching.
   - Explicitly list invariants, contracts, and failure modes before proposing changes.

2. **Exhaustive Edge-Case & Adversarial Audit**:
   - Evaluate boundary inputs (empty, null, huge, malformed, Unicode/BOM/CRLF), concurrency/ordering hazards, error propagation, platform differences (Linux + Windows), security boundaries, and backward compatibility.
   - Identify hidden coupling or subtle regressions that a routine pass would miss.

3. **Clean Root-Cause Implementation**:
   - Choose the simplest, most durable architecture that satisfies all invariants without hacks, stubs, or silent fallbacks.
   - Keep changes surgical and well-factored; write explicit tests covering both happy paths and adversarial/failure cases.

4. **Independent Verification Gate**:
   - Run full build, typecheck, lint, and test suites fresh and confirm raw exit code `0`.
   - Inspect `git diff` line by line for unintended side effects.
   - For high-blast-radius changes, dispatch `verifier` or `code-reviewer` to independently audit the diff before claiming completion.
