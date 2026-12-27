---
name: opencode-zenith-ops
description: >-
  Diagnose, audit, sync, and verify OpenCode Zenith (~/.config/opencode and
  opencode-zenith repo), including forensic checks of opencode.db sessions,
  failover.log, Linux/Windows installer parity, and audit.py rules. Use when
  debugging OpenCode sessions, hallucinations, failover, or Zenith changes.
---

# OpenCode Zenith Operations & Forensic Runbook

## 1. Forensic Session Audit (Verify Claims vs. Hallucinations)
1. Query `session_v2` (not legacy `session`) in `~/.local/share/opencode/opencode.db` (read-only URI `file:...?mode=ro`), ordered by `time_updated DESC`.
2. Inspect `session_message` (`type`, `seq`, `data`) and `session_part` (`ordinal`, `type`, `data`).
3. If the user attached an image (`files[].data` base64), decode it to a scratch path and inspect it directly before judging the model's answer.
4. Cross-check `~/.config/opencode/failover.log` for modality downgrades (vision -> text-only) or quota/provider failovers (`402`/`429`/`503`).

## 2. Zenith Repo Invariants & Mandatory Verification Gate
Before deploying or pushing changes in the `opencode-zenith` repository:
- **Test naming:** All Bun test files in `config/tests/` MUST use `*.test.mjs` so `bun test` discovers them automatically.
- **Command & doc parity:** Every `config/commands/<stem>.md` must have LF-only YAML frontmatter (`description:` quoted if containing `:`), valid `agent:`, ZERO invented `zenith-*` CLI tokens (use `.zenith/handoffs/` with a slash), and matching `/<stem>` entries in `README.md` and `docs/skills-catalog.md`.
- **Skill & vault parity:** Every `config/skills/<name>/SKILL.md` must be mapped in `config/vault_sync.py` (`CORE` or `DOMAINS`) and have an `id="skill-<name>"` anchor in `docs/skills-catalog.md`.
- **Cross-module signal tags:** Failure/warning tags (e.g. `<image_visibility_warning>`) must NEVER share the same tag prefix as success tags (e.g. `<image_transcript>`) checked by downstream detectors.
- **Windows safety:** Keep `windows/install.ps1` PowerShell 5.1 compatible (no `??` or `?.`), never interpolate unescaped `.env` values inside `cmd.exe` `set "V=%%B"`, guard Linux-only commands (`systemctl`, `notify-send`) on `win32`, and keep `browse` MCP `timeout` as an object (`startup`/`catalog`/`execution`).
- **Required fresh gate:**
  ```bash
  bun test --timeout 15000 config/tests/ && \
  node --test config/tests/failover_cliff.test.mjs config/tests/test_skill_router.mjs && \
  python3 -m unittest discover -s config/tests -p 'test_*.py' && \
  ruff check config/*.py config/lib/*.py config/scripts/*.py config/tools/*.py config/tests/*.py scripts/*.py && \
  pyright && python3 scripts/audit.py && node config/tools/playbook_eval.mjs && bash -n install.sh
  ```

## 3. Safe Local Deploy (`~/.config/opencode/`)
1. Record `sha256sum` of `~/.config/opencode/{ladders.json,memory-calibration.json}`.
2. Run `python3 config/deploy_bundle.py ~/.config/opencode` (preserves live lab/calibration state and strips retired models).
3. Verify `python3 scripts/audit.py --installed` (`errors: 0`), `python3 ~/.config/opencode/oc-status.py`, and Bun import of all 12 plugins.
