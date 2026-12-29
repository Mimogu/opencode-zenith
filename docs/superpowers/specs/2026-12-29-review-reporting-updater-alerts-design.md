# Review reporting and updater alerts

## Intent
Prevent bounded agents from exhausting their tool budget without returning a report, and make unattended desktop updater failures visible.

## Evidence and scope
Four recent verifier sessions reached `steps: 24` without a substantive report. A fifth verifier was interrupted while its shared server restarted repeatedly; failover is not changed. The updater preserves the previous launcher on failures but reports some failures only through an exit status.

## Chosen approach
- Verifier: 64 steps, stop investigation and report by step 48.
- Code, security, database, comment and thermo reviewers: 48 steps, report by step 36.
- Explorer and docs lookup: 24 steps, report by step 18.
- Every changed agent returns verified findings plus unfinished checks and blockers when it reaches its reporting checkpoint.
- The updater gets an `ERR` trap that logs a concise failure and calls the existing desktop notification tool. Notification failure must not replace the updater's exit status or affect the existing launcher.
- Keep permission ordering, model routing, failover, package versions and the running desktop binary unchanged.

## Alternatives
Only changing the verifier leaves the same reporting hazard in other bounded agents. Raising caps without a reporting checkpoint can still exhaust the budget. Changing failover is not supported by the interruption evidence.

## Verification
Add regression checks for all agent limits/checkpoints and for updater failure logging, notification, exit status, and an unchanged launcher. Run the new checks before implementation to establish failure, then the relevant Zenith suites, audit, Linux smoke test, installed updater verification, and a real verifier task with a substantive report. Back up affected live files before deployment and preserve unrelated configuration.
