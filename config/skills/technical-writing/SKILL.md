---
name: technical-writing
description: Write clear, scannable, high-signal technical documentation including READMEs, ADRs, RFCs, runbooks, changelogs, and API guides.
---

# Technical Writing

Use this skill when authoring or polishing technical documentation, architecture decision records, runbooks, or developer guides.

## 1. Core Principles
- **Inverted pyramid:** Put the conclusion, TL;DR, or working quickstart at the very top. Details and rationale come below.
- **Concrete over abstract:** Show a working command, config snippet, or input→output example before explaining edge cases.
- **Scannable structure:** Use short paragraphs (2–3 lines max), bullet lists with **bold lead-ins**, and compact comparison tables.
- **One source of truth:** Link to canonical code/config instead of duplicating values that will drift.
- **Zero filler:** Cut throat-clearing ("In this document, we will explore...", "It is important to note that...").

## 2. Standard Templates
- **README:** What it does (1 sentence) → Quickstart (copy-pasteable) → Architecture/Usage → Configuration → Troubleshooting.
- **ADR (Architecture Decision Record):** Status → Context → Decision → Alternatives Considered → Consequences/Trade-offs.
- **Runbook:** Trigger/Symptom → Fast Triage Commands → Mitigation Steps → Verification → Escalation/Rollback.
- **Changelog:** Group by Added / Changed / Fixed / Removed; lead with user-visible impact, not internal refactors.

## 3. Quality Pass
- Verify every command, path, and flag actually exists.
- Remove jargon or define acronyms on first use.
- Check that a reader skimming only headings + code blocks still gets 80% of the value.
