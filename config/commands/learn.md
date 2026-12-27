---
description: "Curate session learnings: manage procedural guardrails via oc-lessons, save verified L2 facts, and optionally preview zenith-dream consolidation."
agent: build
---

# /learn: Session Learning & Memory Curation

Inspect, distill, and curate durable learnings from this session or workspace: $ARGUMENTS

## Memory Layers (Keep Distinct)

### 1. Procedural Guardrails (`oc-lessons`)
Use `oc-lessons` for concise, reusable rules that prevent recurring mistakes:

```bash
oc-lessons                           # list active lessons
oc-lessons all                       # include retired lessons + reasons
oc-lessons add <scope> "<rule>"      # add a concise imperative guardrail
oc-lessons retire <id>               # retire an obsolete or harmful lesson
oc-lessons restore <id>              # re-enable a retired lesson
```

- **Valid scopes**: `general`, `git`, `python`, `js-ts`, `shell`, `testing`, `editing`, `routing`, `ui`, `pb:<playbook>`, `skill:<skill>`.
- Check existing active lessons first so you do not add duplicates or contradictions.

### 2. Verified L2 Facts (`memory_save` / `memory_supersede`)
- Use L2 memory tools (`memory_save` or `memory_supersede` when replacing outdated facts) ONLY for empirically verified repository facts, architectural decisions, or environment truths.
- NEVER store guesses, transient debugging output, raw stack traces, or credentials/secrets.

### 3. Optional Offline Consolidation (`zenith-dream`)
- If asked to deduplicate L2 memories, distill recurring patterns, or sync the memory vault, always preview safely first:

```bash
zenith-dream --consolidate --dry-run
```

- Only run `zenith-dream --consolidate` after reviewing the dry-run summary or when explicitly requested.

## Rules

- Distill 1–3 high-signal, actionable rules rather than noisy commentary.
- Report exact lesson IDs/scopes added or retired, L2 facts saved/superseded, and any dry-run consolidation counts.
