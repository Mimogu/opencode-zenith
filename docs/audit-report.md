# Audit report

Date: 2026-12-21. This report covers the live personal install and the public repository. It contains no credentials, prompts, conversation IDs or private facts.

## Baseline

- Backup: `~/.config/opencode/backups/20261221T083732Z/snapshot.tar`; SHA-256 verified before any change.
- Live status at checkpoint: OpenCode v2.6.6, four MCP servers enabled, gateway healthy, no cooldown entries, daily lab completed.
- Initial tests: Bun 208 passed / 5 failed; Python 63 passed.
- The five Bun failures came from stale routing-policy fixtures in the skill-finder, subagent-dedupe and verify-claims tests (missing required policy `version`/profile fields).

## Routing authorization fixes

Three live paths could select a model without current routing consent. All now check the policy at call time:

1. Same-provider paid retry: `paidNeighbor` required only a saved paid ranking. It now requires `allowed(model, "fallback", policy)`. Content-safety fallthrough also stops instead of selecting another safety-prone route, and `nextSafetyModel` filters its chain through `fallbackChain`.
2. Background reviewers: a saved reviewer ranking or the `VERIFY_REVIEWER` environment override could grant review calls. `permittedReviewer` now returns only the policy check; declarations and rankings are no longer evidence of consent. `tools/reviewer_eval.mjs` filters its pool the same way and exits without calls when nobody is authorized.
3. Memory extraction: `agy_recall.refresh()` could send session text to a gateway model. `extraction_allowed()` now checks background permission for `omniroute/<EXTRACT_MODEL>` before opening the session database or making a request. Local keyword/vector recall is unaffected.

Related hardening:

- A direct `sentinel.py probe <model>` invocation now rechecks background permission and returns `blocked` without running the model.
- An unspecified subagent no longer silently selects an authorized paid model; it blocks with an explanation. An explicitly requested model is still honored when the policy allows it.
- A local-only profile (`providers: ["local"]`) no longer permits public `opencode/*-free` or `openrouter/*:free` routes. Subscription Saver keeps its narrow OpenRouter-free allowance for fallback/subagent actions only, never background.

## Lab, adaptive metadata and status

- `adaptive.classify()` no longer treats a lab-budgeted declared route as free; a budget is not evidence of zero cost. `oclib.is_free()` is narrowed to `opencode/*-free` and `openrouter/*:free`. Paid rankings are stored separately in `ladders["paid"]` as reference data only.
- `public_scores()` reuses a source result younger than 24 hours without network calls; otherwise it fetches with an identifying user-agent and keeps a previous result younger than 14 days on failure.
- `oc-status` prints the routing profile and eligible/listed model counts per category, and no longer prints stored error text from the cooldown ledger.
- `pyrightconfig.json` adds `config` and `config/lib` to the type-checker search path, resolving the bundled memory modules.

## Install, vault and rollout

- `config/deploy_bundle.py` copies the bundle while excluding credentials, logs, locks, databases, `node_modules`, `state`, backups and archives, and refuses symlinked destinations.
- `config/vault_sync.py` (extracted from `install.sh`, now shared by Linux and Windows) moves replaced skill folders to a `previous-*` backup inside the vault, archives retired skills outside the indexed tree, indexes only folders containing `SKILL.md`, and rewrites relative document links for the vault depth.
- `ZENITH_OFFLINE=1 ./install.sh` performs an isolated deployment: no package installs, services, downloads or credential prompts. The generated `opencode.json` is validated as JSON before writing.
- `uninstall.sh` no longer kills processes by name substring. It removes only helpers that link into the config or match shipped content, asks before deleting the config folder, defaults the optional Ollama model removal to "no", and always preserves `~/.agent-vault`.
- systemd units gained a restrictive `PATH` and `UMask=0077`; the benchmark timer remains on-demand through the stack watcher.

## Agents, commands and skills

- Repository inventory: 191 bundled skills, 27 commands, 23 agent definitions (22 enabled; `explore` is a disabled alias of `explorer`).
- Live inventory: 257 indexed skills (191 bundled plus 66 personal additions). The retired `lemo-opuscar` folder was moved outside the indexed vault tree and preserved; the vault `INDEX.md` was regenerated to match the folders.
- Primary `build` and `quick` agents no longer pin a model, so the user's picker choice is respected instead of being forced to the ladder head.
- `/review-pr` was rewritten to use bundled agents (`code-reviewer`, `verifier`, `security-reviewer`) instead of nonexistent specialists; `/goal` no longer expands `$ARGUMENTS` twice.
- Browser discovery no longer scans at plugin startup; it loads lazily on first use. The browser cache is written atomically and only when content changes.

## Logs reviewed

Keyword-indexed counts from the private logs (no content reproduced here):

- `failover.log`: 3,863 indexed lines; recovery entries dominate.
- `context-engine.log`: 478 indexed lines; the 2026-12-21 window contained one reviewer HTTP 502.
- `model_lab.log`: 396; `daily_benchmark.log`: 37; `cloudbench.log`: 1; `adaptive.log`: 5.
- `sentinel.log` on 2026-12-21: 2 normal startups and 2 memory-index passes, no loop errors.

## Runtime health after fixes

- Isolated smoke install: 128 plugins active, 27 commands, 22 agents and 8 core skills available; uninstall removed the config and managed helpers while retaining the vault.
- Live backend reported all add-on plugins active and all four MCP servers connected (browse, context7, exa, memory). The optional `opencode-pets` package remains incompatible with the current backend API.
- The stack watcher checks every 5 seconds and stops the supporting stack 45 seconds after the last client closes. Sentinel polls every 60 seconds and indexes memory every 600 seconds. Polling intervals were left unchanged.
- Memory extraction backlog remains (17 sessions at last status) because gateway extraction is blocked by the current policy; local recall and indexing continue. Update later on 2026-12-21: the user authorized `omniroute/omni-quick` for background extraction, resuming it; the extraction token budget was also raised after the current thinking-model route exhausted the old 700-token cap.
- Astra cache trend from `zenith-cache-test`: 84.76% input reuse in the prior 7 days versus 95.53% since the 2026-12-19 marker; the specific 2,944-token drop rate fell from 2.98% to 0.42%. This is a trend in recorded telemetry, not proof of cause or of subscription charges saved.

## Checks

- Bun: 220 passed, 0 failed.
- Python unittest discovery: 79 passed.
- Node skill-router tests: 19 passed.
- Pyright: 0 errors. Targeted Ruff (`E4,E7,E9,F`, import sorting): clean after fixes. The full default Ruff set still reports 104 non-blocking findings (mostly intentional broad exception handling in long-running helpers); they were not mass-rewritten.
- ShellCheck (`-S error`) on the shell installers and helpers: clean. `systemd-analyze --user verify` on the shipped units: clean.
- `scripts/audit.py --installed`: 0 errors (917 JSON/YAML/template files parsed; 191 bundled and 257 live skills; 27 commands; 23 agents; internal documentation links resolve).
- `gitleaks protect --staged --redact`: no leaks found.
- `scripts/smoke-linux.sh`: exit 0 on a disposable HOME (see Runtime health above).

## Remaining limitations

1. Windows installation was not executed in this audit. The installer flow is shared, but Windows symlink/permission behavior can only be proven on Windows.
2. Provider-side cache availability, exact token charges and cache-drop causality cannot be established from local aggregate telemetry alone.
3. The 66 personal live-only skills are intentionally not published to the public repository; they were not audited for redistribution.
4. The retired `lemo-opuscar` skill is preserved on disk outside the vault index, not deleted.


## 2026-12-22 Hardening & Verification Addendum

- **Auto-failover & failback hardening (`0ebd8ca`, `961c9cd`):** Fixed cross-provider `ev.model` mutation in `experimental.model.resolve` (preventing `SessionRunnerModel.ModelUnavailableError`), scoped OmniRoute upstream `401` cooldowns via `missingKeyModels()`, extended `experimental.idle` to recover from `provider.no-route`, refreshed `state/subscription.json` under `maximum-quality`, excluded non-chat models (`NON_CHAT_RE`) from default config sync, blocked `nonFreeModels` on `background` actions under `custom`, added `LEARN_MODELS` OmniRoute fallbacks, fixed `route-cli.mjs` episode cosine formatting, and isolated `nextSafetyModel` unit tests from live cooldown state.
- **Deterministic model-switch handoff (`4946c11`):** Added `plugins/context-engine/handoff.mjs` to inject a deterministic handoff brief on mid-session model switches.
- **Updated checks:**
  - `pyright`: 0 errors, 0 warnings.
  - Python unit suites: all passing.
  - Node skill-router tests: 19/19 passing.
  - Bun harness suites: 229/229 passing (0 failures).
  - `scripts/audit.py`: 0 errors across 213 skills, 27 commands, 24 agents, and all internal documentation links.
