---
description: Resume seamlessly from a Zenith v2 context handoff snapshot
agent: build
---

# Handoff Resume Command

Resume work cleanly from a saved Zenith context handoff: $ARGUMENTS

## Steps

1. **Locate and read the handoff YAML**:
   - If `$ARGUMENTS` specifies a session ID (e.g. `ses_abc123`), read `.zenith/handoffs/<sessionID>.yaml`.
   - Otherwise, read `.zenith/handoffs/latest.yaml`.
   - If neither exists, check `.zenith/handoffs/` for the most recent `.yaml` file and report if none is found.

2. **Verify live Git ground truth**:
   - Run `git status --short` and `git diff --stat` in the workspace.
   - Compare the live branch, `HEAD`, modified files, and diff against the handoff's `git` and `workspace_ledger` sections.
   - Note any drift before editing files.

3. **Restore invariants and working context**:
   - Honor every rule under `invariants` — especially any `[downgrade_guard]` invariant if `downgraded: true`.
   - Treat every entry in `workspace_ledger.dead_ends` as a known failure; **do NOT retry unchanged**.
   - Re-inspect only the specific `modified_files` or `active_todos` needed for the immediate next step, and reload any critical `loaded_skills` if required.

4. **Continue execution immediately**:
   - Pick up directly from `last_user_goal` / `next_feature` + `workspace_ledger.active_todos` + `last_assistant_summary`.
   - Do not ask the user to restate the goal or re-explain prior context unless a real blocker or ambiguity remains.
