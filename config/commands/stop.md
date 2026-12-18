---
description: Stop a matching native automation scheduled by /loop (pause by default, delete when asked)
agent: build
---

# /stop: Stop a /loop Automation

Arguments: $ARGUMENTS

Stop a scheduled automation using only the native tools `tools.automation.list`, `tools.automation.pause`, and `tools.automation.delete` (called via the `execute` tool). Never implement scheduling or stopping yourself, and never use the removed custom loop binary, shell `kill`, or PID/state files.

1. **List first.** Call `tools.automation.list()`. For `status`, report the list and return immediately without making changes.

2. **Find matches.**
   - Parse any leading `delete` or `remove` verb separately. Match an exact `aut_` id or name first, then a unique substring. Never delete without a target.
   - Without arguments, match `active` automations whose name starts with `loop:` (the ones `/loop` creates); when a `sessionID` is present on the automation, prefer the ones bound to this session. Exclude `done` automations.

3. **Exactly one match:**
   - Default action is `tools.automation.pause({ id })` — reversible. Tell the user it can be resumed with `/loop resume <name>` or deleted permanently with `/stop delete <name>`.
   - For an explicit deletion request (e.g. `/stop delete <name>`), use `tools.automation.delete({ id })` instead.
   - Re-list and verify the result (status `paused`, or absent after delete). Report only that one automation by name and id. Never claim any other automation was stopped.

4. **Multiple matches:** List them (name, id, trigger, next due, run count) and ask the user for a single ID. Make no changes.

5. **No match:** Report that nothing was stopped. If any automations exist, list them with their status and ask the user to name the one they mean.
