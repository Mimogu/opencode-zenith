---
description: Run the offline GEPA harness self-improvement engine and mutation tester (zenith-evolve)
agent: build
---

# /evolve: Offline GEPA Harness Self-Improvement & Mutation Testing

Mine recurring failure archetypes, evaluate the 20-task immutable personal benchmark, run Pareto-gated GEPA evolution, or run isolated mutation testing using `zenith-evolve`: $ARGUMENTS

## Usage

Check available subcommands or preview an evolution cycle safely:

```bash
zenith-evolve --help
zenith-evolve mine
zenith-evolve init-bench
zenith-evolve run --dry-run
```

Promote only Pareto-accepted safe guardrails/routes, or run isolated mutation testing on a target file:

```bash
zenith-evolve run [--apply-safe]
zenith-evolve mutate --file <target.py|target.ts> --test-cmd "<test_command>" [--json]
```

## Rules

- Always run `zenith-evolve run --dry-run` (or inspect `state/evolution-report.md`) before passing `--apply-safe`.
- Report baseline vs post-gate Pareto metrics (accuracy, token efficiency, latency), accepted vs rejected proposals, or mutation kill scores concisely.
