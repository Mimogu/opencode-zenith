# Reliable Agent Reports and Updater Alerts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or plans (execute) to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Ensure bounded agents return reports and failed desktop updates produce visible alerts.

**Architecture:** Agent markdown carries a bounded investigation budget and a mandatory reporting checkpoint. The updater delegates failure reporting to a tiny helper, preserving the original status and launcher.

**Tech Stack:** Markdown agent definitions, Bash, Bun tests, Bubblewrap, libnotify.

**Spec:** `docs/superpowers/specs/2026-12-29-review-reporting-updater-alerts-design.md`

## Global Constraints
No permission, routing, failover, package-version or desktop-binary changes. Preserve live model assignments and unrelated configuration. Test failures in a sandbox before deploying; back up affected live files.

### Task 1: Reporting checkpoints
**Files:** nine `config/agents/*.md` definitions; new `config/tests/agent_step_budgets.test.mjs`.

- [x] Write a table-driven Bun test asserting verifier `64/48`, explorer and docs-lookup `24/18`, and code-reviewer, comment-sicko, database-reviewer, security-reviewer, thermo-quality-review and thermo-review `48/36` for `steps/reporting checkpoint`.
- [x] Run `bun test config/tests/agent_step_budgets.test.mjs`; require failure on old limits and missing checkpoints.
- [x] Set the limits and insert after each YAML frontmatter block: `**Reporting checkpoint:** Stop investigation and return the report by step N, even if incomplete. List verified findings, unfinished checks, and blockers; never end with only an intention to investigate.`
- [x] Run the focused test and full Bun suite.

### Task 2: Updater alerts
**Files:** `contrib/inline-slash/opencode-inline-update`; new executable `contrib/inline-slash/assets/notify-failure`; new `config/tests/inline_update.test.mjs`; update `contrib/inline-slash/README.md`.

- [x] Add a sandboxed Bun test that binds a fake desktop version command and fake notifier, runs the updater, and requires nonzero status, a logged line number, a notification, and the original launcher symlink. Test notifier failure separately.
- [x] Run `bun test config/tests/inline_update.test.mjs`; require failure before the alert implementation.
- [x] Add `report_failure() { local status=$?; trap - ERR; "$assets/notify-failure" "$status" "$BASH_LINENO"; }` and `trap report_failure ERR` after `assets` is set. The helper logs the line/status, invokes `notify-send` when available, ignores notification failure, and exits with the original status.
- [x] Run the focused test, `bash -n`, full suites, audit and Linux smoke test.
- [x] Back up the affected live definitions/updater, deploy only those files while retaining each live `model:` value, and confirm the installed updater's six-scene `--verify` check. Run a real verifier task and require a substantive final report. Commit only these changes and the plan.
