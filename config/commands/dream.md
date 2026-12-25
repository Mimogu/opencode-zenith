---
description: Run offline memory consolidation and Obsidian vault sync (zenith-dream)
agent: build
---

# /dream: Offline Memory Consolidation & Obsidian Vault Sync

Consolidate L2 memories, deduplicate near-identical facts, link entities/`[[wikilinks]]`, distill recurring failures into `procedural/` guardrails, and sync the Obsidian `memory-vault/` using `zenith-dream`: $ARGUMENTS

## Usage

Check available options or preview consolidation safely first:

```bash
zenith-dream --help
zenith-dream --consolidate --dry-run
```

Run sleep-time consolidation or bidirectional vault sync:

```bash
zenith-dream --consolidate [--db <l2_memory.db>] [--vault <memory-vault>] [--json]
zenith-dream --export [--dry-run]
zenith-dream --import [--dry-run]
```

## Rules

- Prefer `--consolidate --dry-run` first when the user asks to preview what would be deduplicated, superseded, distilled, or exported.
- Report a concise summary of deduplicated/superseded facts, distilled procedural guardrails, linked edges, and vault export/import counts.
