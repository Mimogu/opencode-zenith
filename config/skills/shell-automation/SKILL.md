---
name: shell-automation
description: Write safe, idempotent, token-efficient Bash and Python automation scripts with strict error handling, proper quoting, atomic writes, and bounded output.
---

# Shell Automation

Use this skill when writing or running non-trivial shell commands, CLI wrappers, cron jobs, or automation scripts.

## 1. Safety & Idempotency Defaults
- Start Bash scripts with `set -euo pipefail`.
- Quote all variable expansions (`"$var"`), handle spaces/globs safely, and avoid parsing `ls`.
- Use **atomic writes** for config/state files (write to temp file in same directory + `mv`/`os.replace`).
- Make scripts idempotent: safe to re-run without duplicating entries or failing on already-created dirs (`mkdir -p`, `ln -sfn`).
- Pass `</dev/null` (`stdin=DEVNULL`) when invoking CLIs in non-interactive pipelines so they never hang waiting on stdin.

## 2. Output & Token Discipline
- Bound output in diagnostic one-liners (`head -n 60`, `tail -n 60`, `rg -n`, `--stat`).
- Emit structured JSON or compact TSV when output will be consumed by another script or agent.
- Suppress noisy progress bars (`--quiet`, `--no-progress`, `curl -sS`) so logs stay clean and parseable.

## 3. Destructive Command Guardrails
- Support a `--dry-run` mode or print target paths before bulk deletes/moves.
- Never run unguarded `rm -rf "$DIR/"*` without asserting `DIR` is non-empty and expected (`${DIR:?}`).
