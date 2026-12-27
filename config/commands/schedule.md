---
description: "Create, inspect, pause, resume, update, or delete cron and recurring automations strictly via native tools.automation.* (no shell sleep or daemon hacks)."
agent: build
---

# /schedule: Native Cron & Recurring Automation Wizard

Manage scheduled cron or recurring automations strictly via OpenCode's native `tools.automation.*` APIs: $ARGUMENTS

## Hard Rules

- **Native Scheduler Only**: Use ONLY `tools.automation.create`, `tools.automation.list`, `tools.automation.pause`, `tools.automation.resume`, `tools.automation.update`, and `tools.automation.delete`.
- **Forbidden**: NEVER implement schedules via shell `sleep` loops, background subshells, `nohup`, `crontab` edits, custom daemons, or PID/state files.
- **Timezone Fidelity**: Always preserve the user's explicit timezone; never silently convert or drop it.

## Protocol

1. **Inspect / List (`list` or `status`)**:
   - Call `tools.automation.list()`.
   - Report each automation's `id`, `name`, `status`, `trigger`, timezone, next due time, and run count.

2. **Manage Existing (`pause`, `resume`, `update`, `delete`)**:
   - Call `tools.automation.list()` first and match by `id` or `name`.
   - Act ONLY when there is a single unambiguous match; if zero or multiple match, list candidates and ask the user to disambiguate.
   - After calling `pause`/`resume`/`update`/`delete`, re-run `tools.automation.list()` to verify the new state before reporting success.

3. **Create New Schedule**:
   - Clarify any missing fields BEFORE calling `tools.automation.create`:
     - **Cadence**: Exact 5-field cron expression (`{ type: "cron", cron: "..." }`) or interval (`{ type: "every", every: "..." }`)
     - **Timezone**: Explicit timezone if cron/wall-clock time is requested
     - **Self-Contained Prompt**: Exact paths, commands, and expected deliverable for each single run
     - **Name**: Concise descriptive label
   - Call `tools.automation.create({ name, trigger, action })`, then verify with `tools.automation.list()` and report the returned `id`, `name`, `trigger`, and next due time.
   - Remind the user that `/stop` or `/schedule pause|delete <name>` halts the automation.
