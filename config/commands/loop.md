---
description: Schedule a recurring task with native automations, or run a self-paced task in this session (/loop [interval] <task>, stop with /stop)
agent: build
---

# /loop: Recurring & Self-Paced Execution

Manage recurring or self-paced tasks: $ARGUMENTS

Scheduling is native to OpenCode. Use `tools.automation.create`, `tools.automation.list`, `tools.automation.pause`, `tools.automation.resume`, `tools.automation.delete`, and `tools.automation.update` (called via the `execute` tool). Never implement scheduling yourself: no `sleep` loops, timers, daemons, background shell loops, PID or state files, or custom log files, and never use or recreate the removed custom loop binary.

## Choose an action

1. **Status (`status`)**:
   Call `tools.automation.list()`. Show each automation's name, id, status, trigger, next due time, and run count. If there are none, say so plainly.

2. **Pause / resume / delete / update (`pause|resume|delete|update <name-or-id> ...`)**:
   - Call `tools.automation.list()` first and match by automation id or by name.
   - Exactly one match: call the matching tool — `tools.automation.pause({ id })`, `tools.automation.resume({ id })`, `tools.automation.delete({ id })`, or `tools.automation.update({ id, ... })` changing only the fields the user asked for. Then re-list and verify, and report that automation's name, id, and new status.
   - Zero or multiple matches: show the candidates (name, id, status, trigger) and ask the user which one they mean. Do not guess and do not claim anything was changed.

3. **Interval cadence (`/loop <interval> <task>`, e.g. `/loop 30m <task>`, `/loop 5m <task>`, `/loop 1h <task>`)**:
   The user wants this task executed repeatedly on a fixed timer (e.g. periodic health scan, repository watcher, metric logger), or on a cron schedule.
   - If an interval is given but no task, ask for the task and create nothing.
   - Create the automation with `tools.automation.create({ name, trigger, action })`:
     - `name`: a short label derived from the task, e.g. `loop: check system health` (task truncated to ~40 characters).
     - `trigger`: `{ type: "every", every: "<duration>" }` for intervals (`30s` → `30 seconds`, `5m` → `5 minutes`, `1h` → `1 hour`); or `{ type: "cron", cron: "<5-field expression>" }` for cron. Preserve the requested interval and timezone. If rejected, report the error rather than changing the cadence.
     - `action`: `{ type: "prompt", prompt: "<task>" }` targets the creating session by default. Make the task self-contained: include relevant paths and context and ask for one run per trigger.
   - Report the returned automation id, name, trigger, and next due time. If the create result is ambiguous, verify with `tools.automation.list()`.
   - Tell the user it can be paused or deleted with `/stop` or `/loop pause|delete <name>`. It runs on the native scheduler — there is no background process or log file started here.

4. **Self-paced autonomous mode (`<task>` without interval)**:
   Create no automation. Execute the objective thoroughly and continuously in the current session:
   - Work through the task and verify the result with appropriate checks.
   - If blocked by permissions, missing input or a failed dependency, report the blocker rather than retrying indefinitely.

5. **Stop request (`stop`)**:
   Follow the `/stop` protocol: list automations, act only on a single unambiguous match, and ask for clarification when there are zero or multiple matches.

## Rules

- Recurring cadence is created and managed only with `tools.automation.*`. Never claim an automation was scheduled, paused, resumed, updated, or deleted unless the tool returned success — and for pause/resume/delete/update, confirm by listing again.
- Remind the user that `/stop` is available to halt a scheduled loop.
