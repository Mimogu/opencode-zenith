---
name: prompt-optimizer
description: Audit, debug, compress, and iteratively upgrade existing AI prompts to improve accuracy, reliability, edge-case handling, and token efficiency.
---

# Prompt Optimizer

Use this skill when improving an existing prompt that underperforms, hallucinates, ignores rules, produces inconsistent formatting, or burns too many tokens.

## 1. Diagnostic Audit (6 Failure Modes)
Before rewriting, score the existing prompt against these failure modes:
1. **Ambiguity:** Vague adjectives ("good", "detailed", "professional") instead of measurable criteria.
2. **Contradiction:** Conflicting goals ("be extremely comprehensive" + "keep it under 3 sentences").
3. **Instruction Burial:** Critical constraints hidden in the middle of long paragraphs ("lost in the middle").
4. **Missing Escape Hatch:** No rule for missing data, ambiguity, or impossible requests (forces hallucination).
5. **Bloat / Redundancy:** Repeated rules, filler prose, or unnecessary persona fluff inflating token cost every turn.
6. **Injection / Boundary Leaks:** Unfenced user or web content mixed with instructions.

## 2. Compression & Precision Pass
- Cut filler phrases ("Please make sure that you always remember to...") → imperative verbs ("Always...").
- Merge duplicate rules into one canonical rule in the right section.
- Replace long prose explanations with compact tables or bullet checklists.
- Target **30–60% token reduction** on bloated system prompts while *increasing* rule adherence.

## 3. Evaluation Rubric (Prove the Upgrade)
When optimizing a production prompt, define 4–6 quick test cases covering:
- **Happy path** (standard input)
- **Edge case** (empty, huge, or malformed input)
- **Adversarial / injection** (input trying to override instructions)
- **Format stress test** (verifying strict schema compliance)
- **Ambiguity test** (verifying the model asks or flags `UNKNOWN` instead of guessing)

## 4. Output Structure
1. **Diagnosis:** Top 3–5 specific flaws found in the original prompt.
2. **Upgraded Prompt:** Complete drop-in replacement.
3. **Diff Summary:** Key improvements + estimated token savings.
4. **Test Cases:** 3–5 concrete test prompts to validate the improvement.
