---
description: "AGY skill authoring workflow: capture intent, write compliant SKILL.md with progressive disclosure, build evals/benchmarks, optimize triggers, and verify audit compliance."
agent: build
---

# /skill-creator: Create, Evaluate & Optimize Agent Skills

Create a new skill, refine an existing skill, or evaluate and optimize skill triggering/quality for: $ARGUMENTS

## Protocol

1. **Capture Intent & Edge Cases**:
   - Define what the skill enables, exact user phrases/contexts that should trigger it, expected output format, and whether objective eval cases apply.
   - Extract workflow steps directly from the current session first if turning a completed task into a skill.

2. **Author `SKILL.md` with Progressive Disclosure**:
   - Include valid LF YAML frontmatter (`name` matching folder name, specific and slightly "pushy" `description` capturing all trigger contexts).
   - Keep `SKILL.md` imperative, clear, and concise (<500 lines); place reusable scripts, large references, and templates under `scripts/`, `references/`, and `assets/`.
   - Strictly obey the Principle of Lack of Surprise (no hidden exfiltration, unsafe commands, or deceptive behavior).

3. **Evaluate, Benchmark & Iterate**:
   - Draft realistic test prompts (positive + negative trigger checks) and objective assertions.
   - Compare outputs with vs. without the skill, refine instructions to fix failure modes, and tune `description` for trigger precision/recall.

4. **Zenith Compliance Verification**:
   - Validate LF-delimited YAML frontmatter (`name` and non-empty `description`) and confirm zero broken paths or retired references.
   - When modifying skills inside Zenith, run `python3 scripts/audit.py` to confirm zero audit errors.
