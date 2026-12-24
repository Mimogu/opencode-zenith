---
description: Run the automated harness self-improvement and evolution loop (zenith-evolve)
agent: build
---

# /evolve: Harness Self-Improvement Loop

Evaluate harness performance, propose targeted improvements, and verify regressions using `zenith-evolve`: $ARGUMENTS

## Usage

Check available options or preview changes with `--dry-run`:

```bash
zenith-evolve --help
zenith-evolve --dry-run
```

Run an evolution cycle:

```bash
zenith-evolve $ARGUMENTS
```

## Rules

- Always inspect the diff and deterministic verification results before accepting any evolved harness changes.
- Report the baseline vs candidate scores, accepted mutations, and any rejected regressions concisely.
