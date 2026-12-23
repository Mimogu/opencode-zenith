---
name: incident-triage
description: Rapidly isolate root causes for broken builds, crashing services, failing pipelines, or degraded systems using log-first evidence, blast-radius checks, and safe recovery.
---

# Incident Triage

Use this skill when something is actively broken, timing out, crashing, or behaving unexpectedly in production or a local environment.

## 1. Evidence Before Hypotheses (First 60 Seconds)
1. **Capture exact failure signal:** Exact error message, stack trace, exit code, HTTP status, and timestamp.
2. **Check what changed recently:** `git log -n 5`, recent config edits, package updates, or expired credentials/quotas.
3. **Correlate across layers:** App logs, service/systemd logs, gateway/proxy logs, and DB/state files around the exact failure timestamp.

## 2. Isolate & Minimize
- Separate **trigger** (what happened right before) from **root cause** (why the system couldn't handle it) and **amplifiers** (why recovery failed).
- Reproduce with the smallest possible command or test case before editing code.
- Check **blast radius**: What else shares this config, state file, port, or credential?

## 3. Fix, Verify, Prevent
- Prefer the smallest safe fix (or clean rollback if urgent) over a speculative rewrite.
- Verify with both a regression test reproducing the exact failure *and* a live check of the running service.
- Leave no test debris (temporary files, test sessions, debug flags).
