---
description: Fan out parallel read-only deep-research workers and synthesize one cited Markdown report (zenith-swarm research)
agent: build
---

# /deep-research: Parallel Multi-Angle Deep Research

Fan out parallel read-only research workers across orthogonal angles and synthesize one cited Markdown report using `zenith-swarm research`: $ARGUMENTS

## How It Works

1. Splits the topic into 4 auto-generated angles (or custom `--angles "a1,a2,a3,a4"`).
2. Spawns parallel read-only headless workers posting cited findings to a shared SQLite WAL board; each worker receives only its scoped angle + `#seq` ref and inherits OpenCode's progressive-disclosure 2-Tier SkillRouter (only 8 core skills auto-loaded; 282 vault skills loaded on demand).
3. Synthesizes one cited Markdown report (skipping synthesis if zero workers succeed), optionally writing `--out <report.md>` (non-clobbering by default; pass `--force` / `--overwrite` to replace an existing non-empty file) and/or saving YAML-frontmatter notes to `~/.config/opencode/memory-vault/observations/` via `--save-to-vault`.

## Usage

```bash
zenith-swarm research --topic "<topic>" --dry-run
zenith-swarm research --topic "<topic>" [--angles "a1,a2,a3,a4"] [--model <model>] [--max-workers 4] [--out report.md] [--force] [--save-to-vault]
```

## Rules

- Keep `/deep-research` strictly read-only; use `/swarm --mode code --worktrees` for repository edits.
- Pass `--save-to-vault` when findings should be retained in `memory-vault/observations/`.
