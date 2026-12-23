---
name: model-routing-economy
description: Right-size AI models, thinking effort levels, and subagent delegation to minimize quota burn while reserving flagship reasoning models for high-leverage decisions.
---

# Model Routing Economy

Burning flagship quota on file discovery, formatting, or repetitive boilerplate wastes usage limits without improving outcomes.

## 1. Tiered Task Matching
| Task Type | Recommended Tier | Thinking Effort |
|---|---|---|
| Trivial transforms, log parsing, formatting, file listing | `flash_lite` / fast free | Low / None |
| Broad codebase search, doc lookup, boilerplate, simple edits | `flash` / fast mid-tier | Low – Medium |
| Multi-file feature work, debugging, prompt design, code review | Flagship (`Neon` / `Carbon` / Sonnet) | Medium |
| Hard architecture, subtle race conditions, security audits, novel math | Flagship (`Neon` / Opus) | High / Extra |

## 2. Subagent Delegation Rules
- **Fan-out cheap, synthesize smart:** Use `flash` / `flash_lite` subagents to inspect many files, summarize logs, or collect facts in parallel; synthesize and make final edits with the main model.
- **Keep subagent prompts narrow:** Tell each subagent *exact* files/questions and *exact* return format (e.g., "Return a 5-bullet summary with file:line citations only") so it doesn't waste tokens returning essays.
- **Avoid unnecessary retries:** If a tool call or command fails, diagnose the root cause before re-running — blind retry loops burn 3–5× quota.

## 3. Session Hygiene for Quota Preservation
- Start a **new conversation** when switching to an unrelated task (carrying 80k tokens of old context into a simple question wastes quota on every turn).
- Use **progressive disclosure** for skills and docs: read `~/.agent-vault/INDEX.md` first and load only the 1–2 specific `SKILL.md` files needed.
- Reserve high-effort thinking for genuine reasoning bottlenecks, not routine CRUD or shell commands.
