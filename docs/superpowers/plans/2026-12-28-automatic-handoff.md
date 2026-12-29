# Automatic Session Handoff Implementation Plan

**Status, 2026-12-29:** Implemented and deployed locally on Linux. The original pre-implementation failure checks are historical, not instructions to remove working code. Regression coverage now includes transient read/write failures, concurrent retries, refusal/cancellation and API error results. The coordinator retries a transient operation once and releases failed cache entries. The prior disposable V2 replay used the same target ID, identical synthetic result and no model messages.

**Goal:** Create and link a fresh, pre-seeded OpenCode session whenever Zenith writes a context-rollover handoff, without starting inference.

**Architecture:** A focused coordinator wraps the V2 `session.create` and `session.synthetic` APIs. The existing rollover path calls it only after a YAML handoff is successfully written; deterministic IDs make creation and queued notices idempotent across retries and plugin reloads.

**Tech Stack:** JavaScript ES modules, Bun tests, OpenCode V2 server plugin API.

**Spec:** `docs/superpowers/specs/2026-12-28-automatic-handoff-design.md`

## Global Constraints

- Independent target session only: never pass `parentID`.
- Use `location:{directory:workDir}` and `resume:false`; never call `session.prompt`.
- Derive IDs from source session, directory and turn; regenerated YAML timestamps must not change them.
- Failure returns `null` and preserves the existing YAML and current-session flow.
- Handoff directories are 0700 and YAML files 0600.
- Do not deploy until all tests and the disposable V2 check pass.

### Task 1: Session Handoff Coordinator

**Files:**
- Create: `config/plugins/context-engine/session-handoff.mjs`
- Create: `config/tests/session_handoff.test.mjs`

**Interfaces:**
- Produces: `new SessionHandoffCoordinator(api).create({sourceSessionID, workDir, handoffPath, yaml, turn})`
- Returns: `Promise<{sessionID, link, handoffPath, notice}|null>`.

- [x] **Step 1: Write coordinator tests**

Test that two calls with identical input return the same `opencode://session/<id>` result, the fake API receives independent same-workspace creation, both synthetic calls use `resume:false`, no prompt method is called, and API failure returns `null`. Instantiate a second coordinator with the same input and assert deterministic target/message IDs to cover reloads.

**Historical baseline only: missing module**

Run: `bun test config/tests/session_handoff.test.mjs`
Expected: FAIL because `session-handoff.mjs` does not exist.

- [x] **Step 3: Implement the coordinator**

Use SHA-256 over a purpose label and `JSON.stringify([sourceSessionID, workDir, turn])`. Use distinct 25-character suffixes for target and notice IDs. Cache successful results in a 300-entry map. The target receives the scrubbed YAML and the source receives the link after idle.

- [x] **Step 4: Run coordinator tests**

Run: `bun test config/tests/session_handoff.test.mjs`
Expected: all pass, including idempotency and no-inference assertions.

### Task 2: Connect Context Rollover

**Files:**
- Modify: `config/plugins/context-engine/index.js:1096-1134`
- Modify: `config/tests/context_handoff_v2.test.mjs:458-559`

**Interfaces:**
- Consumes: `SessionHandoffCoordinator.create()` from Task 1.
- Preserves: existing cooldown latch and `/handoff` resume command.

- [x] **Step 1: Extend the rollover integration test**

Add fake `create` and `synthetic` methods to the existing API fixture. Assert one independent target session, two queued notices, a source notice containing `opencode://session/`, and no prompt call. Verify a repeated identical rollover does not duplicate the result.

**Historical baseline only: before integration**

Run: `bun test config/tests/context_handoff_v2.test.mjs`
Expected: the new assertions fail because no target session is created.

- [x] **Step 3: Integrate after successful YAML write**

Instantiate one coordinator per plugin setup. After `writeHandoffFile` returns non-null, await coordinator creation with the exact YAML and current work directory. If successful, replace the generic fresh-session reminder with the concrete link; on failure retain the existing reminder.

- [x] **Step 4: Run integration tests**

Run: `bun test config/tests/context_handoff_v2.test.mjs`
Expected: all pass and the cooldown/latch test still prevents repeated rollover work.

### Task 3: Private Handoff Files

**Files:**
- Modify: `config/plugins/context-engine/handoff.mjs:637-649`
- Modify: `config/tests/context_handoff_v2.test.mjs:342-352`

- [x] **Step 1: Add permission assertions**

On non-Windows platforms assert mode 0700 for `.zenith/handoffs` and 0600 for both YAML files. Pre-create the directory with loose permissions to verify correction.

- [x] **Step 2: Apply minimal permission changes**

Create/chmod the handoff directory to 0700 and write temporary/fallback files with mode 0600. Keep atomic rename and existing error behavior.

- [x] **Step 3: Run handoff tests**

Run: `bun test config/tests/context_handoff_v2.test.mjs config/tests/session_handoff.test.mjs`
Expected: all pass.

### Task 4: Verify and Deploy

**Files:**
- Update: `docs/superpowers/plans/2026-12-28-free-first.md`

- [x] **Step 1: Run complete verification**

Run `python3 scripts/audit.py`, Python discovery, Node skill-router tests, all Bun tests, Linux smoke, and `git diff --check`. Require zero failures.

- [x] **Step 2: Run disposable V2 integration (original rollout)**

Using a temporary HOME and private server, create a handoff through the coordinator against the real API. Verify target existence, deterministic replay, queued synthetic response, deep link, and absence of model turns.

- [x] **Step 3: Deploy locally**

Used a private backup and targeted file replacement instead of reinstalling. Verified file matches, standalone configuration, installed audit and active context-engine plugin.
