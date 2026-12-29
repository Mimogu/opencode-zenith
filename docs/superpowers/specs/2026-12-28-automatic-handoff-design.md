# Automatic Zenith Handoff Design

## Intent

When a session needs a context handoff, Zenith should save the existing redacted handoff, create a fresh independent OpenCode V2 session in the same workspace, queue its resume instructions, and leave a clickable `opencode://session/<sessionID>` link in the original session. The user can also request the same flow explicitly.

## Goals

- Reuse the existing `zenith.handoff.v2` generation and secret redaction.
- Create an independent session, not a child/subagent session.
- Preserve the workspace and current task state without credentials or provider response bodies.
- Return a desktop deep link and the handoff path.
- Make repeated triggers idempotent so one handoff does not create a session loop.
- Do not start inference in the new session automatically.

## Non-goals

- No automatic deletion, interruption, or archiving of the original session.
- No provider benchmark, extra model response, or paid request as a side effect.
- No credentials, raw prompts, or provider response bodies in handoff metadata.
- No automatic deployment until tests pass and the existing configuration has a private backup.

## Approaches

1. **Reuse the existing handoff hook and V2 session API (selected).** This keeps redaction and task-state generation in one place and uses `ctx.session.create` plus `ctx.session.synthetic({resume:false})` to prepare the new session without inference.
2. Start a new session with `ctx.session.prompt`. Rejected because it immediately spends tokens and can duplicate work.
3. Only write YAML and print a session ID. Rejected because it does not provide the requested ready-to-open session and desktop link.

## Behavior

- The confirmed context-rollover path invokes the flow once per source-session handoff generation, immediately after its YAML write succeeds. Model-switch continuity briefs remain unchanged because they do not write handoff YAML. The existing manual `/handoff` command remains the resume entry point.
- Zenith writes the normal latest and per-source-session YAML files with owner-only permissions.
- Zenith creates an independent session with a clear title, the source workspace location, and non-sensitive handoff metadata.
- A synthetic resume notice containing the handoff instructions is queued in the new session with `resume:false`.
- A synthetic completion notice containing `opencode://session/<newID>` and the handoff path is queued in the source session with `resume:false`.
- If session creation fails, the YAML remains available and the original session continues without retry loops.
- A source-session marker records the created target so repeated delivery of the same trigger returns the existing link instead of creating duplicates.

## Verification

- Unit tests cover rollover triggering, redaction, same-workspace creation, no automatic inference, deep-link format, failure handling, and idempotency.
- The complete Bun/Python/Node suites, audit, and Linux smoke test must pass.
- Deployment must preserve custom configuration and credentials.
- A disposable live V2 check must confirm that the target session exists, contains the queued resume notice, and has not started model work.
