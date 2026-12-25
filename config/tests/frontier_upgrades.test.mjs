// Deterministic unit & integration tests for Step 2 fixes and all 7 Frontier Agentic AI Upgrades.
import { test, expect, beforeEach, afterEach, afterAll } from "bun:test";
import { Database } from "bun:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ORIG_ENV = {
  OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR,
  OLLAMA_HOST: process.env.OLLAMA_HOST,
  OMNIROUTE_URL: process.env.OMNIROUTE_URL,
  OPENCODE_DB_PATH: process.env.OPENCODE_DB_PATH,
  OPENCODE_MEMORY_DB: process.env.OPENCODE_MEMORY_DB,
  OPENCODE_PRUNE_KEEP: process.env.OPENCODE_PRUNE_KEEP,
  OPENCODE_PRUNE_CHUNK: process.env.OPENCODE_PRUNE_CHUNK,
  OPENCODE_NO_PLAYBOOKS: process.env.OPENCODE_NO_PLAYBOOKS,
  OPENCODE_NO_SKILL_ROUTER: process.env.OPENCODE_NO_SKILL_ROUTER,
  OPENCODE_SILENT_EVERY: process.env.OPENCODE_SILENT_EVERY,
};

for (const k of [
  "OPENCODE_PRUNE_KEEP",
  "OPENCODE_PRUNE_CHUNK",
  "OPENCODE_NO_PLAYBOOKS",
  "OPENCODE_NO_SKILL_ROUTER",
  "OPENCODE_SILENT_EVERY",
]) {
  delete process.env[k];
}

const SUITE_TMP = fs.mkdtempSync(path.join(os.tmpdir(), "frontier-upgrades-"));
process.env.OPENCODE_CONFIG_DIR = SUITE_TMP;
process.env.OLLAMA_HOST = "127.0.0.1:9";

const { providerCapabilities, stallMsForModel, extractUnsupportedParam, recordUnsupportedParam, _clearCapabilitiesCache } = await import("../lib/provider-capabilities.mjs");
const { contextBudget } = await import("../plugins/context-engine/context-budget.mjs");
const { isStrong, highScoredLabModels, _clearStrongCache } = await import("../plugins/context-engine/strong-model.mjs");
const { ollamaBaseUrl, embedQuery, _testing: embedTesting } = await import("../plugins/context-engine/embed.mjs");
const { AnswerCheck } = await import("../plugins/context-engine/answercheck.mjs");
const { observeRequest, _observedForTest } = await import("../plugins/context-engine/cache-diagnostics.mjs");
const { prune, trim, maskFailedShell } = await import("../plugins/context-engine/prune.mjs");
const { ThrashCircuitBreaker, BREAKER_TAG, stripVolatileNoise } = await import("../plugins/context-engine/guards.mjs");
const { buildCompactionAnchor } = await import("../plugins/context-engine/handoff.mjs");
const { classifyEffort, applyEffortOption, sanitizeModelOptions, supportsReasoning, isClaudeOrAnthropicModel, isFreeTierModel } = await import("../plugins/context-engine/effort-router.mjs");
const { runPostEditSensor, checkFileSyntaxAndSymbols, checkPythonAstFallback, extractEditedPaths, SENSOR_TAG } = await import("../plugins/context-engine/post-edit-sensor.mjs");
const { ReadViewport, UNBOUNDED_READ_MAX_CHARS, BOUNDED_READ_MAX_CHARS } = await import("../plugins/context-engine/read-viewport.mjs");
const contextEngineMod = await import("../plugins/context-engine/index.js");
const contextEngine = contextEngineMod.default;
const { LEARN_MODEL_IDS, _sharedForTest } = contextEngineMod;

const realFetch = globalThis.fetch;

beforeEach(() => {
  _clearCapabilitiesCache();
  _clearStrongCache();
  _observedForTest.clear();
  embedTesting.reset();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  embedTesting.reset();
});

afterAll(() => {
  globalThis.fetch = realFetch;
  for (const [k, v] of Object.entries(ORIG_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try { fs.rmSync(SUITE_TMP, { recursive: true, force: true }); } catch {}
});

function mkCfgDir(tag, files = {}) {
  const dir = fs.mkdtempSync(path.join(SUITE_TMP, `${tag}-`));
  fs.mkdirSync(path.join(dir, "state"), { recursive: true });
  for (const [rel, val] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof val === "string" ? val : JSON.stringify(val, null, 2));
  }
  return dir;
}

// ============================================================================
// STEP 2 BUGFIXES
// ============================================================================

test("Step 2.1: strong-model normalizes 0-100 lab_results scores and never classifies omni-explore as strong", () => {
  const dir = mkCfgDir("strong", {
    "state/lab_results.json": {
      scores: {
        "opencode/custom-pro-v1": { build: 88.4, review: 82.0 },
        "opencode/mid-coder": { build: 74.0, review: 68.0 },
        "omniroute/omni-explore": { build: 92.0, review: 91.0 },
        "omniroute/omni-quick": { build: 90.0, review: 90.0 },
        "opencode/unit-scale-strong": { build: 0.87, review: 0.5 },
      },
    },
    "state/reviewer-ranking.json": {
      ranking: [{ model: "omni-explore", score: 0.95 }],
    },
  });
  const policy = {
    version: 1,
    routingProfile: "free-only",
    providers: ["opencode", "omniroute"],
    localModels: [],
    paidModels: [],
    paidActions: [],
    nonFreeModels: [],
    strongModels: [],
    weakModels: [],
  };

  const high = highScoredLabModels(dir);
  expect(high.has("opencode/custom-pro-v1")).toBe(true);
  expect(high.has("opencode/unit-scale-strong")).toBe(true);
  expect(high.has("opencode/mid-coder")).toBe(false);

  expect(isStrong("opencode/custom-pro-v1", policy, dir)).toBe(true);
  expect(isStrong("opencode/unit-scale-strong", policy, dir)).toBe(true);
  expect(isStrong("opencode/mid-coder", policy, dir)).toBe(false);
  // Weak-tier names including `explore` and `quick` are NEVER misclassified as strong
  expect(isStrong("omniroute/omni-explore", policy, dir)).toBe(false);
  expect(isStrong("omniroute/omni-quick", policy, dir)).toBe(false);
});

test("Step 2.2: providerCapabilities looks up opencode.json & ladders.json with mtime caching, 1M defaults, and prefix caching", () => {
  const dir = mkCfgDir("caps", {
    "opencode.json": {
      providers: {
        omniroute: {
          models: {
            "agnes/agnes-3.0-flash": { limit: { context: 524288 } },
          },
        },
      },
    },
    "ladders.json": {
      meta: {
        "opencode/mimo-v2.6-flash-free": { context: 200000, reasoning: true },
      },
    },
  });

  // OpenCode v2.6.7 passes `{ providerID, id }` without `limit.context`
  const agnes = providerCapabilities({ providerID: "omniroute", id: "agnes/agnes-3.0-flash" }, dir);
  expect(agnes.contextWindow).toBe(524288);
  expect(agnes.caching).toBe(true);

  const mimo = providerCapabilities({ providerID: "opencode", id: "mimo-v2.6-flash-free" }, dir);
  expect(mimo.contextWindow).toBe(200000);
  expect(mimo.caching).toBe(true);
  expect(mimo.supportsReasoning).toBe(true);

  // Known 1M families fallback when unlisted
  expect(providerCapabilities({ providerID: "omniroute", id: "omni-custom-combo" }, dir).contextWindow).toBe(1_000_000);
  expect(providerCapabilities({ providerID: "google", id: "gemini-3.8-pro-exp" }, dir).contextWindow).toBe(1_000_000);
  expect(providerCapabilities({ providerID: "openrouter", id: "nvidia/nemotron-3.5-custom" }, dir).contextWindow).toBe(1_000_000);

  // Prefix-caching providers default caching: true unless explicitly false
  for (const providerID of ["omniroute", "openai", "opencode", "opencode-go", "openrouter", "anthropic", "google"]) {
    expect(providerCapabilities({ providerID, id: "omni-explore" }, dir).caching).toBe(true);
    expect(providerCapabilities({ providerID, id: "omni-explore", capabilities: { promptCaching: false } }, dir).caching).toBe(false);
  }

  // contextBudget resolves utilization accurately without inline limit.context
  const b = contextBudget([{ role: "user", content: "hello" }], { providerID: "omniroute", id: "omni-explore" }, [], [], dir);
  expect(b.contextWindow).toBe(1_000_000);
  expect(b.hasCache).toBe(true);
  expect(b.zone).toBe("normal");
});

test("Step 2.3 & 2.4: singleton shared indexes across workspace setup(api) calls, LEARN_MODEL_IDS, dynamic OLLAMA_HOST, and checkpoint tmp safety", async () => {
  expect(LEARN_MODEL_IDS).toEqual(["omni-review", "omni-explore", "omni-quick"]);
  expect(LEARN_MODEL_IDS).not.toContain("auto/best-fast");

  // Dynamic OLLAMA_HOST in embed.mjs
  const prevHost = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = "127.0.0.1:45551";
  expect(ollamaBaseUrl()).toBe("http://127.0.0.1:45551");
  let seenEmbedUrl = "";
  globalThis.fetch = async (url) => {
    seenEmbedUrl = String(url);
    return new Response(JSON.stringify({ embeddings: [[0.6, 0.8]] }), { status: 200 });
  };
  const vec = await embedQuery("dynamic ollama host check");
  expect(seenEmbedUrl).toBe("http://127.0.0.1:45551/api/embed");
  expect(vec).not.toBeNull();
  process.env.OLLAMA_HOST = prevHost;

  // Singleton shared indexes across repeated setup(api) workspace invocations
  const cfgDir = mkCfgDir("singleton", {
    "zenith-config.json": {
      version: 1,
      routingProfile: "free-only",
      providers: ["opencode", "omniroute"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    },
  });
  const memDbFile = path.join(cfgDir, "state", "l2_memory.db");
  const mdb = new Database(memDbFile);
  mdb.exec("CREATE TABLE facts (id INTEGER PRIMARY KEY, domain TEXT, title TEXT, content TEXT, origin TEXT, superseded_by INTEGER, deleted INTEGER DEFAULT 0, access_count INTEGER DEFAULT 0, last_accessed_at TEXT, created_at TEXT);");
  mdb.close();

  process.env.OPENCODE_CONFIG_DIR = cfgDir;
  let hookAwaitCount = 0;
  const makeWorkspaceApi = (hooksOut = {}, toolHooksOut = {}) => ({
    session: {
      hook: async (name, fn) => {
        await new Promise((r) => setTimeout(r, 1));
        hookAwaitCount++;
        hooksOut[name] = fn;
      },
      switchModel: async () => {},
    },
    tool: {
      hook: async (name, fn) => {
        await new Promise((r) => setTimeout(r, 1));
        hookAwaitCount++;
        toolHooksOut[name] = fn;
      },
    },
  });

  const wsHooks = {};
  for (let w = 0; w < 12; w++) {
    await contextEngine.setup(makeWorkspaceApi(wsHooks));
  }
  expect(hookAwaitCount).toBeGreaterThanOrEqual(12 * 4);
  const shared = _sharedForTest.get(path.resolve(cfgDir));
  expect(shared).toBeDefined();
  expect(shared.vision.scratch).toBe(path.join(os.tmpdir(), "opencode-vision"));
  expect(shared.recall.db).not.toBeNull();

  // writeCheckpoint succeeds even when a stale `.tmp-<pid>` file is left on disk
  const ckptDir = path.join(cfgDir, "state", "checkpoints");
  fs.mkdirSync(ckptDir, { recursive: true });
  const staleTmp = path.join(ckptDir, `ses_testckpt1.json.tmp-${process.pid}`);
  fs.writeFileSync(staleTmp, "STALE");
  await wsHooks.compaction({
    sessionID: "ses_testckpt1",
    agent: "compaction",
    model: { providerID: "omniroute", id: "omni-code" },
    system: [],
    messages: [{ id: "u1", role: "user", content: [{ type: "text", text: "hello" }] }],
  });
  const savedCkpt = JSON.parse(fs.readFileSync(path.join(ckptDir, "ses_testckpt1.json"), "utf8"));
  expect(savedCkpt.model).toBe("omniroute/omni-code");
  process.env.OPENCODE_CONFIG_DIR = SUITE_TMP;
});

test("Step 2.4: AnswerCheck ignores descendant-only background jobs and aborts on assistant finish=error", async () => {
  const dir = mkCfgDir("anscheck");
  const dbPath = path.join(dir, "opencode.db");
  const db = new Database(dbPath);
  db.run("CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT)");
  db.run("CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, data TEXT)");
  db.run("INSERT INTO session_v2 VALUES ('ses_top', NULL)");
  db.run("INSERT INTO session_message VALUES ('m1', 'ses_top', 'user', 1, ?)", [JSON.stringify({ text: "run tests" })]);
  db.run("INSERT INTO session_message VALUES ('m2', 'ses_top', 'assistant', 2, ?)", [
    JSON.stringify({ agent: "build", finish: "error", error: { message: "stream aborted" }, content: [{ type: "text", text: "All tests pass." }] }),
  ]);
  db.close();

  const nudges = [];
  const ac = new AnswerCheck({ dbPath, synthetic: async (n) => nudges.push(n) });

  // Aborts immediately when latest assistant message has finish === "error" || error
  expect(await ac.onIdle({ sessionID: "ses_top", background: [] })).toBeNull();
  expect(ac.lastSkip).toBe("assistant turn ended in error");
  expect(nudges.length).toBe(0);

  // Now add a normal completed assistant message claiming tests pass without running tests
  const db2 = new Database(dbPath);
  db2.run("INSERT INTO session_message VALUES ('m3', 'ses_top', 'assistant', 3, ?)", [
    JSON.stringify({ agent: "build", finish: "stop", content: [{ type: "text", text: "All tests pass." }] }),
  ]);
  db2.close();

  // Same-session background job still blocks idle check
  expect(await ac.onIdle({ sessionID: "ses_top", background: [{ id: "bg1", sessionID: "ses_top" }] })).toBeNull();
  expect(ac.lastSkip).toBe("background work still running");

  // Descendant-only background job (`b.sessionID !== ev.sessionID`) does NOT block top-level idle check!
  const res = await ac.onIdle({ sessionID: "ses_top", background: [{ id: "bg_child", sessionID: "ses_child_99" }] });
  expect(res?.issues.length).toBe(1);
  expect(nudges.length).toBe(1);
});

test("Step 2.4: observeRequest skips SKIP_AGENTS and keys by sessionID:agent", () => {
  const sysBuild = [{ type: "text", text: "build system prompt" }];
  const sysPlan = [{ type: "text", text: "plan system prompt" }];
  const msgs = [{ role: "user", content: [{ type: "text", text: "hi" }] }];

  expect(observeRequest({ sessionID: "ses_obs", agent: "build", system: sysBuild, messages: msgs })).toBeNull();
  // Interleaved SKIP_AGENTS must return null and never overwrite build's baseline
  for (const skipAgent of ["title", "summary", "compaction", "vision"]) {
    expect(
      observeRequest({
        sessionID: "ses_obs",
        agent: skipAgent,
        system: [{ type: "text", text: `${skipAgent} prompt` }],
        messages: [],
      })
    ).toBeNull();
  }
  //Interleaved different primary agent (`plan`) has its own `${sessionID}:${agent}` key
  expect(observeRequest({ sessionID: "ses_obs", agent: "plan", system: sysPlan, messages: msgs })).toBeNull();
  // Next `build` append reports zero false divergence!
  const msgs2 = [...msgs, { role: "assistant", content: [{ type: "text", text: "hello" }] }];
  expect(observeRequest({ sessionID: "ses_obs", agent: "build", system: sysBuild, messages: msgs2 })).toBeNull();
});

// ============================================================================
// STEP 3: ALL 7 FRONTIER AGENTIC AI UPGRADES
// ============================================================================

test("Upgrade 1: Cross-turn prompt-cache prefix locking (turnEnvelopes), mid-turn experimental.step queue, and ev.system immutability", async () => {
  const cfgDir = mkCfgDir("upgrade1", {
    "zenith-config.json": {
      version: 1,
      routingProfile: "free-only",
      providers: ["omniroute"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    },
    "playbooks.json": {
      agents: ["build"],
      always: "Verify every part is answered.",
      playbooks: {
        "own-machine": {
          title: "Own machine",
          routes: ["waybar"],
          checklist: ["Inspect config first"],
        },
      },
    },
  });
  process.env.OPENCODE_CONFIG_DIR = cfgDir;
  process.env.OPENCODE_NO_SKILL_ROUTER = "1";
  process.env.OPENCODE_NO_RECALL = "1";
  process.env.OPENCODE_NO_VISION = "1";
  process.env.OPENCODE_NO_LINKCHECK = "1";
  process.env.OPENCODE_NO_ANSWER_CHECK = "1";
  process.env.OPENCODE_NO_BROWSER_INTENT = "1";

  try {
    const hooks = {};
    await contextEngine.setup({
      session: { hook: async (name, fn) => { hooks[name] = fn; }, switchModel: async () => {} },
    });

    const baseSysText = "# Code Mode\nintro\n\n## Code Mode tools (call only inside `execute`)\n\n" + "- tools.x()\n".repeat(80) + "\n\nSkills provide specialized instructions.";
    const mkSys = () => [{ type: "text", text: baseSysText }];
    const rawU1 = () => ({ id: "u1", role: "user", content: [{ type: "text", text: "fix my waybar bar config" }] });

    // Turn 1, Step 1: freezes u1's <system-reminder> envelope and writes checkpoint
    const evTurn1 = {
      sessionID: "ses_lock1",
      agent: "build",
      model: { providerID: "omniroute", id: "omni-code" },
      system: mkSys(),
      messages: [rawU1()],
    };
    await hooks.context(evTurn1);
    const frozenU1OnTurn1 = JSON.stringify(evTurn1.messages[0]);
    expect(frozenU1OnTurn1).toContain("How to write your messages to the user");
    expect(frozenU1OnTurn1).toContain("Inspect config first");

    // Checkpoint persisted turnEnvelopes to disk
    const ckpt = JSON.parse(fs.readFileSync(path.join(cfgDir, "state/checkpoints/ses_lock1.json"), "utf8"));
    expect(typeof ckpt.turnEnvelopes?.u1).toBe("string");
    expect(ckpt.turnEnvelopes.u1.length).toBeGreaterThan(20);

    // Mid-turn Step 41 (41 tool calls on own-machine fix) + Code Mode catalog update:
    // 1) `u1` MUST NOT be mutated by `budgetNote(41)`!
    // 2) `ev.system` MUST remain 100% immutable when `budget.hasCache` is true (skips supersedeSystemCatalog)!
    const manyToolCalls = Array.from({ length: 41 }, (_, k) => ({ type: "tool-call", id: `tc_${k}`, name: "read", input: { filePath: "/a" } }));
    const manyToolResults = Array.from({ length: 41 }, (_, k) => ({ type: "tool-result", id: `tc_${k}`, name: "read", result: { type: "text", value: "ok" } }));
    const catalogMsg = {
      role: "system",
      content: [{ type: "text", text: "The Code Mode tool catalog has changed. This catalog supersedes the previous Code Mode tool catalog." }],
    };
    const evStep41 = {
      sessionID: "ses_lock1",
      agent: "build",
      model: { providerID: "omniroute", id: "omni-code" },
      system: mkSys(),
      messages: [rawU1(), { id: "a1", role: "assistant", content: manyToolCalls }, { role: "tool", content: manyToolResults }, catalogMsg],
    };
    // Suppose experimental.step runs after step 41 queues budgetNote (or latest tool result receives it);
    // either way `evStep41.messages[0]` (`u1`) and `evStep41.system[0]` MUST stay byte-identical!
    await hooks.context(evStep41);
    expect(JSON.stringify(evStep41.messages[0])).toBe(frozenU1OnTurn1);
    expect(evStep41.system[0].text).toBe(baseSysText); // immutable system prefix!

    // Also verify experimental.step drains queued notices when `!ev.first`
    const shared = _sharedForTest.get(path.resolve(cfgDir));
    shared.stepNotices.set("ses_lock1", ["<system-reminder>Queued mid-turn skill</system-reminder>"]);
    const stepFirst = { sessionID: "ses_lock1", first: true, messages: [] };
    await hooks["experimental.step"](stepFirst);
    expect(stepFirst.messages.length).toBe(0);
    const stepNext = { sessionID: "ses_lock1", first: false, messages: [] };
    await hooks["experimental.step"](stepNext);
    expect(stepNext.messages).toEqual([{ text: "<system-reminder>Queued mid-turn skill</system-reminder>" }]);

    // Turn 2: OpenCode reloads raw `u1` from SQLite without reminders + appends `u2`.
    // Context engine MUST re-apply `u1`'s frozen envelope so `u1` stays 100% byte-identical!
    _observedForTest.clear();
    const evT1Clean = {
      sessionID: "ses_lock2",
      agent: "build",
      model: { providerID: "omniroute", id: "omni-code" },
      system: mkSys(),
      messages: [rawU1()],
    };
    await hooks.context(evT1Clean);
    const u1Snap = JSON.stringify(evT1Clean.messages[0]);

    const evT2 = {
      sessionID: "ses_lock2",
      agent: "build",
      model: { providerID: "omniroute", id: "omni-code" },
      system: mkSys(),
      messages: [
        rawU1(), // raw from DB without envelope!
        { id: "a1", role: "assistant", content: [{ type: "text", text: "Checked waybar config." }] },
        { id: "u2", role: "user", content: [{ type: "text", text: "great, now reload it" }] },
      ],
    };
    await hooks.context(evT2);
    expect(JSON.stringify(evT2.messages[0])).toBe(u1Snap);

    // Compaction clears turnEnvelopes for the session
    await hooks.compaction({
      sessionID: "ses_lock2",
      agent: "compaction",
      model: { providerID: "omniroute", id: "omni-code" },
      system: [],
      messages: evT2.messages,
    });
    expect(shared.turnEnvelopes.has("ses_lock2")).toBe(false);
  } finally {
    for (const k of ["OPENCODE_NO_SKILL_ROUTER", "OPENCODE_NO_RECALL", "OPENCODE_NO_VISION", "OPENCODE_NO_LINKCHECK", "OPENCODE_NO_ANSWER_CHECK", "OPENCODE_NO_BROWSER_INTENT"]) {
      delete process.env[k];
    }
    process.env.OPENCODE_CONFIG_DIR = SUITE_TMP;
  }
});

test("Upgrade 2: Cache-aligned chunked pruning (>=48k tokens or >=0.35 util, CHUNK=10, KEEP=10), cross-epoch stale-read tombstoning strictly within 0..end, execute trim, and failed shell masking", () => {
  const u = (id, text) => ({ id, role: "user", content: [{ type: "text", text }] });
  const call = (id, name, input) => ({ id: `a_${id}`, role: "assistant", content: [{ type: "tool-call", id, name, input }] });
  const okRes = (id, name, value) => ({ role: "tool", content: [{ type: "tool-result", id, name, result: { type: "text", value } }] });
  const failShellRes = (id, value, exit = 1) => ({
    role: "tool",
    content: [{ type: "tool-result", id, name: "shell", state: { status: "completed", metadata: { exit } }, result: { type: "text", value } }],
  });

  // 1. Dual trigger: on a 1M window at 0.06 utilization, >= 48_000 estimated tokens triggers chunked pruning!
  const msgs = [u("u1", "refactor module")];
  // Step 1: read /src/app.ts (contains "error" and "warning" words that used to abort trim!)
  msgs.push(call("s1", "read", { filePath: "/src/app.ts" }));
  msgs.push(okRes("s1", "read", "function handleError() { console.warn('warning: fatal traceback'); }\n".repeat(150)));
  // Step 2: edit /src/app.ts (supersedes Step 1's read across epochs!)
  msgs.push(call("s2", "edit", { filePath: "/src/app.ts", oldString: "a", newString: "b" }));
  msgs.push(okRes("s2", "edit", "Edited /src/app.ts"));
  // Step 3: bounded read /src/other.ts [10..30]
  msgs.push(call("s3", "read", { filePath: "/src/other.ts", offset: 10, limit: 20 }));
  msgs.push(okRes("s3", "read", "// line\n".repeat(80)));
  // Step 4: covering read /src/other.ts [1..100] (supersedes Step 3!)
  msgs.push(call("s4", "read", { filePath: "/src/other.ts", offset: 1, limit: 100 }));
  msgs.push(okRes("s4", "read", "// full section with signature and exception words\n".repeat(160)));
  // Step 5: large execute output (>3,000 chars) containing "error" and "exception" in the middle
  msgs.push(call("s5", "execute", { code: "return await inspect()" }));
  msgs.push(okRes("s5", "execute", "START_EXEC\n" + "row with error warning exception signature\n".repeat(120) + "END_EXEC"));
  // Step 6: large failed shell output (>2,500 chars) followed by succeeded steps < end
  const failedLines = [
    ...Array.from({ length: 15 }, (_, i) => `setup line ${i + 1}`),
    ...Array.from({ length: 80 }, (_, i) => `verbose compile log ${i}`),
    "ERROR: undefined symbol `compute_flux` in core.rs:42",
    "FAIL: build target failed with exit code 101",
    ...Array.from({ length: 80 }, (_, i) => `more noise ${i}`),
    ...Array.from({ length: 10 }, (_, i) => `tail summary ${i + 1}`),
  ].join("\n");
  msgs.push(call("s6", "shell", { command: "cargo test" }));
  msgs.push(failShellRes("s6", failedLines, 101));
  // Step 7: read /src/late-edit.ts (will ONLY be edited at step 18 >= end, so MUST NOT be tombstoned yet!)
  msgs.push(call("s7", "read", { filePath: "/src/late-edit.ts" }));
  msgs.push(okRes("s7", "read", "export const x = 'error warning traceback';\n".repeat(200)));

  // Steps 8..20 (so total steps = 20; with KEEP=10, CHUNK=10 -> agedCount = 10 -> steps 1..10 are < end, steps 11..20 are >= end)
  for (let s = 8; s <= 20; s++) {
    if (s === 18) {
      msgs.push(call(`s${s}`, "edit", { filePath: "/src/late-edit.ts", oldString: "x", newString: "y" }));
      msgs.push(okRes(`s${s}`, "edit", "Edited"));
    } else {
      msgs.push(call(`s${s}`, "shell", { command: `echo ${s}` }));
      msgs.push(okRes(`s${s}`, "shell", "p".repeat(10_000)));
    }
  }

  // Below both 48k tokens and 0.35 util -> untouched
  expect(prune(msgs, { hasCache: true, estimatedTokens: 12_000, contextUtilization: 0.05 }).messages).toBe(msgs);

  // At >= 48_000 tokens (even with 0.06 utilization on a 1M window!) -> prunes first CHUNK=10 steps!
  const p20 = prune(msgs, { hasCache: true, estimatedTokens: 52_000, contextUtilization: 0.06 });
  expect(p20.stats.tombstoned).toBe(2);
  // Step 1 read tombstoned by Step 2 edit
  expect(p20.messages[2].content[0].result.value).toMatch(
    /^\[Stale read of \/src\/app\.ts \(\d+ chars\) superseded at step #2; call read\(\) for current contents\]$/
  );
  // Step 3 bounded read tombstoned by Step 4 covering read
  expect(p20.messages[6].content[0].result.value).toMatch(
    /^\[Stale read of \/src\/other\.ts \(\d+ chars\) superseded at step #4; call read\(\) for current contents\]$/
  );
  // Step 4 read trimmed despite "signature" and "exception" words in middle
  expect(p20.messages[8].content[0].result.value).toContain("trimmed to save context");
  // Step 5 execute (>3,000 chars) trimmed despite "error"/"exception" words
  expect(p20.messages[10].content[0].result.value).toContain("chars of earlier execute output trimmed");
  // Step 6 failed shell masked into head (12 lines) + diagnostic error lines + tail (8 lines)
  const maskedShell = p20.messages[12].content[0].result.value;
  expect(maskedShell).toContain("setup line 1");
  expect(maskedShell).toContain("setup line 12");
  expect(maskedShell).not.toContain("setup line 14");
  expect(maskedShell).toContain("ERROR: undefined symbol `compute_flux`");
  expect(maskedShell).toContain("tail summary 10");
  // Step 7 read was edited at Step 18 (>= end): lookahead is strictly j < end, so Step 7 is trimmed, NOT tombstoned yet!
  expect(p20.messages[14].content[0].result.value).toContain("trimmed to save context");
  expect(p20.messages[14].content[0].result.value).not.toContain("Stale read");

  // Prefix invariance across steps 21..29 (before next CHUNK=10 boundary at step 30):
  const endIdx = 1 + 2 * 10; // messages[0..20] are the 10 aged steps
  const prefixAt20 = JSON.stringify(p20.messages.slice(0, endIdx));
  const extended = [...msgs];
  for (let s = 21; s <= 29; s++) {
    extended.push(call(`s${s}`, "edit", { filePath: "/src/other.ts", oldString: "1", newString: "2" }));
    extended.push(okRes(`s${s}`, "edit", "ok"));
    const pNext = prune(extended, { hasCache: true, estimatedTokens: 60_000, contextUtilization: 0.08 });
    expect(JSON.stringify(pNext.messages.slice(0, endIdx))).toBe(prefixAt20);
  }

  expect(trim("e".repeat(4000), "webfetch")).toContain("trimmed to save context");
  expect(maskFailedShell(failedLines, "bash")).toContain("diagnostic error lines");
});

test("Upgrade 3: ThrashCircuitBreaker catches normalized error streaks, exempts decreasing test failures, holds 3rd blind edit until read(), and stops A<->B ping-pong loops", () => {
  const breaker = new ThrashCircuitBreaker();
  const sid = "ses_breaker";
  breaker.onUserTurn(sid, "u1");

  // 1. Monotonic test-failure decrease (`10 failed -> 7 failed -> 4 failed`) is EXEMPTED!
  for (const [i, cnt] of [[1, 10], [2, 7], [3, 4]]) {
    const ev = { id: `t${i}`, sessionID: sid, tool: "shell", input: { command: "bun test" } };
    breaker.beforeExecute(ev);
    expect(ev.input.command).toBe("bun test");
    breaker.afterExecute({
      ...ev,
      status: "completed",
      result: { metadata: { exit: 1 }, output: `\x1b[31m2026-12-23T18:00:0${i}Z [pid=${1000 + i}] ${cnt} tests failed at 0x7fff00${i} in ${i * 12}ms\x1b[0m` },
    });
  }
  const fourthProgress = { id: "t4", sessionID: sid, tool: "shell", input: { command: "bun test" } };
  breaker.beforeExecute(fourthProgress);
  expect(fourthProgress.input.command).toBe("bun test"); // NOT held because failures decreased monotonically!

  // 2. 3 identical normalized failures (despite different ANSI, timestamps, PIDs, hex addresses, durations) -> holds 4th via safe heredoc!
  breaker.onUserTurn(sid, "u2");
  for (let i = 1; i <= 3; i++) {
    const ev = { id: `s${i}`, sessionID: sid, tool: "shell", input: { command: "pytest tests/auth.py" } };
    breaker.beforeExecute(ev);
    breaker.afterExecute({
      ...ev,
      status: "completed",
      result: {
        metadata: { exit: 2 },
        output: `\x1b[31m2026-12-23T19:10:0${i}Z pid=${9000 + i} addr=0xdeadbeef${i} ECONNREFUSED in ${15 + i}ms: 5 failed\x1b[0m`,
      },
    });
  }
  const heldShell = { id: "s4", sessionID: sid, tool: "shell", input: { command: "pytest tests/auth.py $(rm -rf /)" } };
  breaker.beforeExecute(heldShell);
  expect(heldShell.input.command).toStartWith("cat <<'ZENITH_BREAKER_EOF'\n[HARNESS CIRCUIT BREAKER]");
  expect(heldShell.input.command).not.toContain("rm -rf");
  expect(breaker.consumeRecentTrip(sid)).toBe(true);

  // Auto-unlocks after 1 distinct diagnostic action (`read`)
  const readDiag = { id: "r1", sessionID: sid, tool: "read", input: { filePath: "tests/auth.py" } };
  expect(() => breaker.beforeExecute(readDiag)).not.toThrow();
  breaker.afterExecute({ ...readDiag, status: "completed", result: { output: "def test_auth(): pass" } });
  const retryAfterRead = { id: "s5", sessionID: sid, tool: "shell", input: { command: "pytest tests/auth.py" } };
  breaker.beforeExecute(retryAfterRead);
  expect(retryAfterRead.input.command).toBe("pytest tests/auth.py");

  // 3. Consecutive failed edits on the same filePath (>= 2) -> holds 3rd blind edit until read(filePath)
  breaker.onUserTurn(sid, "u3");
  for (let i = 1; i <= 2; i++) {
    const ed = { id: `e${i}`, sessionID: sid, tool: "edit", input: { filePath: "/repo/src/parser.ts", oldString: "foo", newString: "bar" } };
    breaker.beforeExecute(ed);
    breaker.afterExecute({ ...ed, status: "error", error: { message: "Error: oldString not found in file" } });
  }
  expect(() =>
    breaker.beforeExecute({ id: "e3", sessionID: sid, tool: "edit", input: { filePath: "/repo/src/parser.ts", oldString: "baz", newString: "bar" } })
  ).toThrow(BREAKER_TAG);

  // Editing a DIFFERENT file is allowed, while `/repo/src/parser.ts` remains locked until `read("/repo/src/parser.ts")`
  expect(() =>
    breaker.beforeExecute({ id: "e_other", sessionID: sid, tool: "edit", input: { filePath: "/repo/src/other.ts", oldString: "a", newString: "b" } })
  ).not.toThrow();
  expect(() =>
    breaker.beforeExecute({ id: "e3_still", sessionID: sid, tool: "edit", input: { filePath: "/repo/src/parser.ts", oldString: "baz", newString: "bar" } })
  ).toThrow(BREAKER_TAG);

  // Calling `read` on `/repo/src/parser.ts` unlocks it!
  breaker.beforeExecute({ id: "r_parser", sessionID: sid, tool: "read", input: { filePath: "/repo/src/parser.ts" } });
  expect(() =>
    breaker.beforeExecute({ id: "e4_ok", sessionID: sid, tool: "edit", input: { filePath: "/repo/src/parser.ts", oldString: "real", newString: "bar" } })
  ).not.toThrow();

  // 4. Period-2 A <-> B <-> A <-> B failure ping-pong loop
  breaker.onUserTurn(sid, "u4");
  const cycle = [
    { tool: "shell", input: { command: "npm run build" }, err: "Error: missing dist" },
    { tool: "shell", input: { command: "npm run test" }, err: "Error: cannot find module dist" },
    { tool: "shell", input: { command: "npm run build" }, err: "Error: missing dist" },
    { tool: "shell", input: { command: "npm run test" }, err: "Error: cannot find module dist" },
  ];
  cycle.forEach((step, idx) => {
    const ev = { id: `pp_${idx}`, sessionID: sid, tool: step.tool, input: { ...step.input } };
    breaker.beforeExecute(ev);
    breaker.afterExecute({ ...ev, status: "completed", result: { metadata: { exit: 1 }, output: step.err } });
  });
  const nextPing = { id: "pp_hold", sessionID: sid, tool: "shell", input: { command: "npm run build" } };
  breaker.beforeExecute(nextPing);
  expect(nextPing.input.command).toContain("Ping-pong loop hold");

  // New user turn automatically unlocks
  breaker.onUserTurn(sid, "u5");
  const afterNewTurn = { id: "pp_free", sessionID: sid, tool: "shell", input: { command: "npm run build" } };
  breaker.beforeExecute(afterNewTurn);
  expect(afterNewTurn.input.command).toBe("npm run build");
  expect(stripVolatileNoise("\x1b[32m2026-12-23T12:00:00Z pid=42 0x1234abcd 18.4ms\x1b[0m")).toBe("<ts> <pid> <hex> <dur>");
});

test("Upgrade 4: Pre-compaction prune & secret-redacted Ground-Truth Compaction Anchor with Verified Workspace Ledger", async () => {
  const secretVal = "sk-live-super-secret-token-987654321";
  const cfgDir = mkCfgDir("upgrade4", {
    "free-models.env": `TEST_API_SECRET=${secretVal}\n`,
  });
  process.env.OPENCODE_CONFIG_DIR = cfgDir;

  const msgs = [
    { id: "u1", role: "user", content: [{ type: "text", text: "deploy the worker\n<skill_content name=\"docker-infra\">\n# Skill\n</skill_content>" }] },
  ];
  // Add 14 steps so emergency pre-compaction prune (keepRecent: 8) trims old giant outputs
  for (let i = 1; i <= 14; i++) {
    const id = `c${i}`;
    if (i === 1) {
      msgs.push({ role: "assistant", content: [{ type: "tool-call", id, name: "read", input: { filePath: "/app/Dockerfile" } }] });
      msgs.push({ role: "tool", content: [{ type: "tool-result", id, name: "read", result: { type: "text", value: "FROM node:22\n".repeat(1000) } }] });
    } else if (i === 2) {
      msgs.push({
        role: "assistant",
        content: [
          { type: "tool-call", id, name: "edit", input: { filePath: "/app/src/worker.ts" } },
          { type: "tool-call", id: "todo1", name: "todowrite", input: { todos: [{ content: "Run smoke test", status: "in_progress" }] } },
        ],
      });
      msgs.push({ role: "tool", content: [{ type: "tool-result", id, name: "edit", result: { type: "text", value: "ok" } }] });
    } else {
      msgs.push({ role: "assistant", content: [{ type: "tool-call", id, name: "shell", input: { command: `curl -H "Authorization: ${secretVal}" https://api.internal/deploy` } }] });
      msgs.push({
        role: "tool",
        content: [{ type: "tool-result", id, name: "shell", state: { status: "completed", metadata: { exit: i <= 4 ? 7 : 0 } }, result: { type: "text", value: "log\n".repeat(800) } }],
      });
    }
  }

  const directAnchor = buildCompactionAnchor(msgs, {
    deadEnds: ["shell(docker compose up) [exit 1] (failed 3x)"],
    loadedSkills: ["docker-infra"],
    recalledFacts: ["production port 8080"],
    secrets: [[secretVal, "TEST_API_SECRET"]],
  });
  expect(directAnchor).toContain("## Verified Workspace Ledger");
  expect(directAnchor).toContain("/app/src/worker.ts");
  expect(directAnchor).toContain("/app/Dockerfile");
  expect(directAnchor).toContain("[in_progress] Run smoke test");
  expect(directAnchor).toContain("docker compose up");
  expect(directAnchor).toContain("docker-infra");
  expect(directAnchor).toContain("production port 8080");
  expect(directAnchor).not.toContain(secretVal);
  expect(directAnchor).toContain("<redacted:TEST_API_SECRET>");

  // End-to-end through `compaction` hook
  const hooks = {};
  await contextEngine.setup({ session: { hook: async (name, fn) => { hooks[name] = fn; }, switchModel: async () => {} } });
  const compEv = {
    sessionID: "ses_compact_4",
    agent: "compaction",
    model: { providerID: "omniroute", id: "omni-code" },
    system: [],
    messages: msgs,
  };
  const rawSizeBefore = JSON.stringify(msgs).length;
  await hooks.compaction(compEv);
  expect(JSON.stringify(compEv.messages).length).toBeLessThan(rawSizeBefore); // pre-compaction prune ran!
  const sysCombined = compEv.system.map((s) => s.text).join("\n\n");
  expect(sysCombined).toContain("## Verified Workspace Ledger");
  expect(sysCombined).toContain("/app/src/worker.ts");
  expect(sysCombined).not.toContain(secretVal);
  expect(JSON.stringify(compEv.messages)).not.toContain(secretVal);
  process.env.OPENCODE_CONFIG_DIR = SUITE_TMP;
});

test("Upgrade 5: Adaptive Reasoning Effort Router classifies in <0.2ms, modulates low/medium/high, and never disables thinking on Claude/Anthropic", () => {
  // Agent-based low & high routing
  for (const agent of ["explorer", "docs-lookup", "quick", "doc-updater", "title", "summary"]) {
    expect(classifyEffort({ agent }).effort).toBe("low");
  }
  for (const agent of ["architect", "planner", "verifier", "security-reviewer", "database-reviewer", "build-error-resolver"]) {
    expect(classifyEffort({ agent }).effort).toBe("high");
  }

  // Step-1 bugfix/architecture vs normal prompt on `build`
  expect(classifyEffort({ agent: "build", messages: [{ role: "user", content: "Fix the race condition crash in worker.ts" }] }).effort).toBe("high");
  expect(classifyEffort({ agent: "build", messages: [{ role: "user", content: "Add a copyright header comment" }] }).effort).toBe("medium");

  // Error-free pure gather step -> low
  const gatherMsgs = [
    { role: "user", content: "Add a button" },
    { role: "assistant", content: [{ type: "tool-call", id: "g1", name: "read", input: { filePath: "ui.tsx" } }, { type: "tool-call", id: "g2", name: "grep", input: { pattern: "Button" } }] },
    { role: "tool", content: [{ type: "tool-result", id: "g1", name: "read", result: { type: "text", value: "export function App() {}" } }, { type: "tool-result", id: "g2", name: "grep", result: { type: "text", value: "ui.tsx:1" } }] },
  ];
  expect(classifyEffort({ agent: "build", messages: gatherMsgs }).effort).toBe("low");

  // Immediately after a non-zero exit / tool error / breaker trip -> high
  const errMsgs = [
    { role: "user", content: "Add a button" },
    { role: "assistant", content: [{ type: "tool-call", id: "s1", name: "shell", input: { command: "npm test" } }] },
    { role: "tool", content: [{ type: "tool-result", id: "s1", name: "shell", state: { metadata: { exit: 1 } }, result: { type: "text", value: "FAIL ui.test.tsx" } }] },
  ];
  expect(classifyEffort({ agent: "build", messages: errMsgs }).effort).toBe("high");
  expect(classifyEffort({ agent: "build", messages: gatherMsgs, breakerTripped: true }).effort).toBe("high");

  // Speed benchmark: <0.2ms per classification (run 500 iterations)
  const t0 = performance.now();
  for (let i = 0; i < 500; i++) classifyEffort({ agent: "build", messages: gatherMsgs });
  const avgMs = (performance.now() - t0) / 500;
  expect(avgMs).toBeLessThan(0.2);

  // Supports reasoning check & Claude/Anthropic thinking preservation
  expect(supportsReasoning({ providerID: "omniroute", id: "omni-image" })).toBe(false);
  const nonReasoningEv = { agent: "build", model: { providerID: "omniroute", id: "omni-image" }, messages: errMsgs, options: { maxTokens: 4096 } };
  expect(applyEffortOption(nonReasoningEv)).toBeNull();
  expect(nonReasoningEv.options).toEqual({ maxTokens: 4096 });

  // Native Anthropic model uses `effort`, keeps thinking active (strips any disabled thinking), never sets "none"
  expect(isClaudeOrAnthropicModel({ providerID: "anthropic", id: "claude-sonnet-4-6" })).toBe(true);
  expect(isClaudeOrAnthropicModel({ providerID: "omniroute", id: "omni-code" })).toBe(true);
  const claudeEv = {
    agent: "explorer",
    model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
    messages: gatherMsgs,
    options: { maxTokens: 8192, thinking: { type: "disabled" } },
  };
  const applied = applyEffortOption(claudeEv);
  expect(applied?.effort).toBe("low");
  expect(claudeEv.options.effort).toBe("low");
  expect(claudeEv.options.thinking).toBeUndefined(); // never disabled!
  expect(claudeEv.options.effort).not.toBe("none");

  // OmniRoute reasoning model sets `reasoningEffort`
  const omniEv = { agent: "architect", model: { providerID: "omniroute", id: "omni-code" }, messages: [], options: { maxTokens: 8192 } };
  expect(applyEffortOption(omniEv)?.effort).toBe("high");
  expect(omniEv.options.reasoningEffort).toBe("high");

  // Free-tier / slow `:free` models cap at "medium" even on complex/bugfix/architect/breaker-tripped prompts,
  // while still allowing "low" on simple/gather turns.
  expect(isFreeTierModel({ providerID: "openrouter", id: "deepseek/deepseek-r1:free" })).toBe(true);
  expect(isFreeTierModel("openrouter/qwen/qwen3-235b-a22b-thinking:free")).toBe(true);
  expect(isFreeTierModel({ providerID: "omniroute", id: "omni-code" })).toBe(false);

  const freeCfgDir = mkCfgDir("free-effort", {
    "ladders.json": {
      meta: {
        "openrouter/deepseek/deepseek-r1:free": { context: 128000, reasoning: true },
      },
    },
  });
  const freeBugfixEv = {
    agent: "build",
    model: { providerID: "openrouter", id: "deepseek/deepseek-r1:free" },
    messages: [{ role: "user", content: "Fix the race condition crash and security audit across multiple files" }],
    options: { maxTokens: 8192 },
  };
  const freeBugfixApplied = applyEffortOption(freeBugfixEv, { configDir: freeCfgDir, breakerTrips: 3 });
  expect(freeBugfixApplied?.effort).toBe("medium");
  expect(freeBugfixEv.options.reasoningEffort).toBe("medium");
  expect(freeBugfixEv.effortHint.escalated).toBe(false);
  expect(freeBugfixEv.effortHint.reason).toContain(":free-cap");

  const freeGatherEv = {
    agent: "build",
    model: { providerID: "openrouter", id: "deepseek/deepseek-r1:free" },
    messages: gatherMsgs,
    options: { maxTokens: 8192 },
  };
  const freeGatherApplied = applyEffortOption(freeGatherEv, { configDir: freeCfgDir });
  expect(freeGatherApplied?.effort).toBe("low");
  expect(freeGatherEv.options.reasoningEffort).toBe("low");
});

test("Upgrade 6: Post-Edit Syntax & Symbol Micro-Sensor appends 0 bytes on valid files and reports 1-4 line diagnostics on broken JSON/TOML/TS/Python/Bash", () => {
  const dir = mkCfgDir("sensor");
  const runWrite = (relPath, content) => {
    const full = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    const ev = {
      status: "completed",
      tool: "write",
      input: { filePath: full },
      result: { content: [{ type: "text", text: "Wrote file." }], output: "Wrote file." },
    };
    runPostEditSensor(ev);
    return ev.result.output;
  };

  // Valid files -> 0 bytes appended!
  expect(runWrite("ok.json", '{"a": 1, "b": [true, false]}\n')).toBe("Wrote file.");
  expect(runWrite("ok.toml", '[server]\nport = 8080\n')).toBe("Wrote file.");
  expect(runWrite("ok.ts", '#!/usr/bin/env bun\nexport interface User { id: string }\nexport const f = (u: User): string => u.id;\n')).toBe("Wrote file.");
  expect(runWrite("ok.py", 'import os\n\ndef greet(name: str) -> str:\n    return f"hi {name} {os.name}"\n')).toBe("Wrote file.");
  expect(runWrite("ok.sh", '#!/usr/bin/env bash\nif [[ -n "$1" ]]; then echo "$1"; fi\n')).toBe("Wrote file.");

  // Fixtures / templates / snapshots -> skipped (0 bytes appended even if syntactically broken)
  expect(runWrite("fixtures/broken.json", "{ bad json")).toBe("Wrote file.");
  expect(runWrite("templates/cfg.toml", "port = {{PORT}}")).toBe("Wrote file.");
  expect(runWrite("ui.test.ts.snap", "exports[`x`] = `unclosed")).toBe("Wrote file.");

  // Broken files -> appends concise `[harness post-edit sensor]` notice!
  expect(runWrite("bad.json", '{"a": 1,}')).toContain(`${SENSOR_TAG} Syntax/symbol issue in`);
  expect(runWrite("bad.toml", '[server\nport = 8080')).toContain(`${SENSOR_TAG} Syntax/symbol issue in`);
  const badTs = runWrite("bad.tsx", "export function Comp() {\n  if (true {\n    return <div />;\n  }\n}\n");
  expect(badTs).toContain(SENSOR_TAG);
  expect(badTs).toContain("Fix before continuing.");

  // Python: catches BOTH syntax error (E9) AND undefined symbol (F821) WITH ruff AND WITHOUT ruff (pure-stdlib Python AST fallback)!
  const badPySym = runWrite("bad_sym.py", "def compute(x):\n    return undefined_helper_fn(x)\n");
  expect(badPySym).toContain(SENSOR_TAG);
  expect(badPySym).toContain("undefined_helper_fn");

  // Explicitly exercise BOTH Python check paths (1: default/ruff path; 2: pure-stdlib Python AST fallback & ENOENT PATH without ruff)
  const complexValidPy = [
    "from __future__ import annotations",
    "import os.path",
    "from typing import TYPE_CHECKING, Any as AnyAlias",
    "if TYPE_CHECKING:",
    "    import json",
    "",
    "GLOBAL_CONST = 10",
    "_CACHE = None",
    "",
    "def init_cache():",
    "    global _CACHE",
    "    if _CACHE is None:",
    "        _CACHE = {'path': __file__, 'mod': __name__, 'pkg': __package__}",
    "    return build_node()",
    "",
    "def build_node() -> Node:",
    "    items = [1, 2, 3]",
    "    squares = [last := x * x for x in items if x > 0]",
    "    with open(__file__, 'rb') as fh:",
    "        _ = fh.name",
    "    try:",
    "        val = last + GLOBAL_CONST",
    "    except Exception as err:",
    "        val = len(str(err))",
    "    counter = 0",
    "    def bump():",
    "        nonlocal counter",
    "        counter += 1",
    "        return counter",
    "    return Node(val + bump() + len(squares))",
    "",
    "class Node:",
    "    DEFAULT_V: int = 7",
    "    DERIVED_V = DEFAULT_V + 1",
    "    def __init__(self, v: int = DEFAULT_V) -> None:",
    "        self.v = v",
    "    def clone(self) -> Node:",
    "        cls = __class__",
    "        return cls(self.v)",
    "",
    "__all__ = ['Node', 'init_cache', 'build_node']",
    "",
  ].join("\n");
  const validPyPath = path.join(dir, "complex_valid.py");
  fs.writeFileSync(validPyPath, complexValidPy);
  expect(checkFileSyntaxAndSymbols(validPyPath, { preferPythonAstFallback: false })).toBeNull();
  const tAst0 = performance.now();
  expect(checkPythonAstFallback(validPyPath)).toBeNull();
  expect(performance.now() - tAst0).toBeLessThan(350);

  // Class body names are NOT visible inside method bodies without `self.`; bad future annotations, leaked except vars, and bad __all__ are caught!
  const classScopeBugPy = [
    "from __future__ import annotations",
    "class Worker:",
    "    CLASS_ONLY = 99",
    "    def run(self) -> MissingForwardType:",
    "        try:",
    "            return CLASS_ONLY + missing_fn()",
    "        except RuntimeError as caught_err:",
    "            pass",
    "        return caught_err",
    "",
    "__all__ = ['Worker', 'NonExistentSymbol']",
  ].join("\n");
  const classBugPath = path.join(dir, "class_scope_bug.py");
  fs.writeFileSync(classBugPath, classScopeBugPy);
  // Check WITH ruff (or default path)
  const defaultPyIssues = checkFileSyntaxAndSymbols(classBugPath);
  expect(defaultPyIssues).not.toBeNull();
  expect(defaultPyIssues.join("\n")).toContain("CLASS_ONLY");
  expect(defaultPyIssues.join("\n")).toContain("missing_fn");

  // Check WITHOUT ruff via pure-stdlib Python AST fallback AND via simulated ENOENT PATH containing only a symlink to python3!
  const fallbackIssues = checkPythonAstFallback(classBugPath);
  expect(fallbackIssues).not.toBeNull();
  expect(fallbackIssues.join("\n")).toContain("CLASS_ONLY");
  expect(fallbackIssues.join("\n")).toContain("missing_fn");
  expect(fallbackIssues.join("\n")).toContain("caught_err");
  expect(fallbackIssues.join("\n")).toContain("MissingForwardType");

  const pySyntaxPath = path.join(dir, "syntax_bug.py");
  fs.writeFileSync(pySyntaxPath, "def broken(x:\n    return x\n");
  expect(checkPythonAstFallback(pySyntaxPath)?.join("\n")).toContain("SyntaxError");

  const dunderAllBugPath = path.join(dir, "all_bug.py");
  fs.writeFileSync(dunderAllBugPath, "x = 1\n__all__ = ['x', 'missing_export']\n");
  expect(checkPythonAstFallback(dunderAllBugPath)?.join("\n")).toContain("missing_export");

  // Simulate machine WITHOUT `ruff` on PATH (ruff spawnSync -> ENOENT)
  const noRuffBin = path.join(dir, "no-ruff-bin");
  fs.mkdirSync(noRuffBin, { recursive: true });
  const py3Target = ["/usr/bin/python3", "/bin/python3"].find((p) => fs.existsSync(p));
  if (py3Target) {
    fs.symlinkSync(py3Target, path.join(noRuffBin, "python3"));
    const origPath = process.env.PATH;
    process.env.PATH = noRuffBin;
    try {
      const noRuffOut = runWrite("no_ruff_undef.py", "def f(a):\n    return totally_undefined_var + a\n");
      expect(noRuffOut).toContain(SENSOR_TAG);
      expect(noRuffOut).toContain("totally_undefined_var");
      expect(runWrite("no_ruff_ok.py", complexValidPy)).toBe("Wrote file.");
    } finally {
      process.env.PATH = origPath;
    }
  }

  // `hashline_edit` integration: supports string `result.content`, relative `file_path` resolved via session/workdir `directory`,
  // and skips sensor runs when `hashline_edit` reports hash mismatch / abort!
  const subWorkdir = path.join(dir, "subproj");
  fs.mkdirSync(subWorkdir, { recursive: true });
  fs.writeFileSync(path.join(subWorkdir, "rel_mod.py"), "def broken_rel():\n    return unknown_rel_symbol()\n");
  expect(extractEditedPaths("hashline_edit", { file_path: "rel_mod.py" }, subWorkdir)).toEqual([
    { display: "rel_mod.py", resolved: path.join(subWorkdir, "rel_mod.py") },
  ]);

  // 1) Aborted hashline_edit (hash mismatch) MUST skip sensor even though file on disk has an issue
  const abortedHashlineEv = {
    status: "completed",
    tool: "hashline_edit",
    input: { file_path: "rel_mod.py", edits: [{ op: "replace_line", anchor: "1#ZZ", content: "def ok():" }] },
    result: { content: `hashline_edit aborted with ZERO changes to ${path.join(subWorkdir, "rel_mod.py")}:\n- Stale anchor "1#ZZ"` },
  };
  expect(runPostEditSensor(abortedHashlineEv, { directory: subWorkdir })).toBeNull();
  expect(abortedHashlineEv.result.content).not.toContain(SENSOR_TAG);

  // 2) Succeeded hashline_edit with relative `file_path` + session `directory` appends diagnostic to string `result.content`!
  const okHashlineEv = {
    status: "completed",
    tool: "hashline_edit",
    input: { file_path: "rel_mod.py", edits: [{ op: "replace_line", anchor: "1#AA", content: "def broken_rel():" }] },
    result: { content: `Applied 1 edit(s) to ${path.join(subWorkdir, "rel_mod.py")} (now 2 lines).` },
  };
  expect(runPostEditSensor(okHashlineEv, { directory: subWorkdir })).toContain(SENSOR_TAG);
  expect(okHashlineEv.result.content).toContain("unknown_rel_symbol");

  const badSh = runWrite("bad.sh", "#!/bin/bash\nif [ -f foo ]; then\n  echo hi\n");
  expect(badSh).toContain(SENSOR_TAG);
  expect(checkFileSyntaxAndSymbols(path.join(dir, "ok.ts"))).toBeNull();
});

test("Upgrade 7: SWE-Agent ACI Viewport passes small & bounded reads untouched and replaces giant unbounded reads with Head + Symbol Outline + Tail", () => {
  const vp = new ReadViewport();

  // 1. Small unbounded read (<= 28,000 chars) -> untouched
  const smallText = "export function small() { return 1; }\n".repeat(100);
  const smallEv = { id: "r_small", sessionID: "s1", tool: "read", input: { filePath: "src/small.ts" }, status: "completed", result: { output: smallText, content: [{ type: "text", text: smallText }] } };
  vp.onBefore(smallEv);
  expect(vp.onAfter(smallEv)).toBe(false);
  expect(smallEv.result.output).toBe(smallText);

  // 2. Explicit offset/limit bounded read between 28k and 60k chars -> untouched!
  const midBoundedText = "// bounded section\n".repeat(2200); // ~41.8k chars (> 28k, <= 60k)
  expect(midBoundedText.length).toBeGreaterThan(UNBOUNDED_READ_MAX_CHARS);
  expect(midBoundedText.length).toBeLessThanOrEqual(BOUNDED_READ_MAX_CHARS);
  const boundedEv = {
    id: "r_bounded",
    sessionID: "s1",
    tool: "read",
    input: { filePath: "src/big.ts", offset: 200, limit: 2200 },
    status: "completed",
    result: { output: midBoundedText, content: [{ type: "text", text: midBoundedText }] },
  };
  vp.onBefore(boundedEv);
  expect(vp.onAfter(boundedEv)).toBe(false);
  expect(boundedEv.result.output).toBe(midBoundedText);

  // 3. Unbounded giant read (> 28,000 chars) -> replaced with Head (120) + Symbol Outline + Tail (40) + footer!
  const bigLines = [];
  for (let i = 1; i <= 900; i++) {
    if (i % 45 === 0) bigLines.push(`export async function handler_${i}(req, res) {`);
    else if (i % 45 === 1) bigLines.push(`  return res.json({ step: ${i}, pad: "${"x".repeat(40)}" });`);
    else if (i % 45 === 2) bigLines.push("}");
    else bigLines.push(`// implementation detail line ${i} ${"y".repeat(36)}`);
  }
  const giantText = bigLines.join("\n");
  expect(giantText.length).toBeGreaterThan(UNBOUNDED_READ_MAX_CHARS);

  const giantEv = {
    id: "r_giant",
    sessionID: "s1",
    tool: "read",
    input: { filePath: "src/monolith.ts" },
    status: "completed",
    result: { output: giantText, content: [{ type: "text", text: giantText }] },
  };
  vp.onBefore(giantEv);
  expect(vp.onAfter(giantEv)).toBe(true);

  const out = giantEv.result.output;
  expect(out.length).toBeLessThan(giantText.length);
  expect(out).toContain("implementation detail line 3 ");
  expect(out).toContain("implementation detail line 120 ");
  expect(out).not.toContain("implementation detail line 350 ");
  expect(out).toContain("Structural Symbol / Heading Outline");
  expect(out).toContain("L450: export async function handler_450(req, res) {");
  expect(out).toContain("implementation detail line 899 ");
  expect(out).toMatch(
    /\[harness read viewport: src\/monolith\.ts is 900 lines \(\d+ KB\)\. Call read\(\{ filePath: "src\/monolith\.ts", offset: <line>, limit: 200 \}\) to inspect specific sections\.\]/
  );
});

test("Upgrade 8: Adaptive Planner-Executor & Escalating Effort Router (routine low/medium, xhigh on repeated breaker trips / 2x test failures / multi-file complexity, effortHint telemetry)", async () => {
  // 1. Routine mechanical turns (single-file edit or formatter) stay on low / executor mode
  const singleEditMsgs = [
    { role: "user", content: "Rename helper variable" },
    { role: "assistant", content: [{ type: "tool-call", id: "e1", name: "edit", input: { filePath: "src/utils.ts", oldString: "a", newString: "b" } }] },
    { role: "tool", content: [{ type: "tool-result", id: "e1", name: "edit", result: { type: "text", value: "Edited src/utils.ts" } }] },
  ];
  const editCls = classifyEffort({ agent: "build", messages: singleEditMsgs });
  expect(editCls.effort).toBe("low");
  expect(editCls.mode).toBe("executor");
  expect(editCls.escalated).toBe(false);

  const fmtMsgs = [
    { role: "user", content: "Format the file" },
    { role: "assistant", content: [{ type: "tool-call", id: "f1", name: "shell", input: { command: "prettier --write src/utils.ts" } }] },
    { role: "tool", content: [{ type: "tool-result", id: "f1", name: "shell", state: { metadata: { exit: 0 } }, result: { type: "text", value: "src/utils.ts 18ms" } }] },
  ];
  expect(classifyEffort({ agent: "build", messages: fmtMsgs }).effort).toBe("low");

  // 2. Repeated ThrashCircuitBreaker trips -> xhigh
  const repeatedBreaker = classifyEffort({ agent: "build", messages: singleEditMsgs, breakerTripped: true, breakerTrips: 2 });
  expect(repeatedBreaker.effort).toBe("xhigh");
  expect(repeatedBreaker.reason).toBe("breaker-repeated-trip");
  expect(repeatedBreaker.escalated).toBe(true);
  expect(repeatedBreaker.mode).toBe("planner");

  // 3. Two consecutive test failures -> xhigh; passing test resets streak
  const twoTestFails = [
    { role: "user", content: "Make auth tests pass" },
    { role: "assistant", content: [{ type: "tool-call", id: "t1", name: "shell", input: { command: "bun test tests/auth.test.ts" } }] },
    { role: "tool", content: [{ type: "tool-result", id: "t1", name: "shell", state: { metadata: { exit: 1 } }, result: { type: "text", value: "FAIL auth.test.ts" } }] },
    { role: "assistant", content: [{ type: "tool-call", id: "t2", name: "shell", input: { command: "bun test tests/auth.test.ts" } }] },
    { role: "tool", content: [{ type: "tool-result", id: "t2", name: "shell", state: { metadata: { exit: 1 } }, result: { type: "text", value: "FAIL auth.test.ts" } }] },
  ];
  const tfCls = classifyEffort({ agent: "build", messages: twoTestFails });
  expect(tfCls.effort).toBe("xhigh");
  expect(tfCls.reason).toBe("consecutive-test-failures");
  expect(tfCls.consecutiveTestFailures).toBe(2);

  // Passing test after failures resets consecutiveTestFailures to 0
  const recoveredTests = [
    ...twoTestFails,
    { role: "assistant", content: [{ type: "tool-call", id: "t3", name: "shell", input: { command: "bun test tests/auth.test.ts" } }] },
    { role: "tool", content: [{ type: "tool-result", id: "t3", name: "shell", state: { metadata: { exit: 0 } }, result: { type: "text", value: "3 pass" } }] },
  ];
  expect(classifyEffort({ agent: "build", messages: recoveredTests }).consecutiveTestFailures).toBe(0);
  expect(classifyEffort({ agent: "build", messages: recoveredTests }).effort).toBe("medium");

  // 4. Multi-file architecture / debugging / security complexity -> high / xhigh
  const multiFileMsgs = [
    { role: "user", content: "Refactor authentication across multiple services" },
    { role: "assistant", content: [{ type: "tool-call", id: "m1", name: "edit", input: { filePath: "src/auth.ts" } }] },
    { role: "tool", content: [{ type: "tool-result", id: "m1", name: "edit", result: { type: "text", value: "ok" } }] },
    { role: "assistant", content: [{ type: "tool-call", id: "m2", name: "edit", input: { filePath: "src/session.ts" } }] },
    { role: "tool", content: [{ type: "tool-result", id: "m2", name: "edit", result: { type: "text", value: "ok" } }] },
    { role: "assistant", content: [{ type: "tool-call", id: "m3", name: "edit", input: { filePath: "src/middleware.ts" } }] },
    { role: "tool", content: [{ type: "tool-result", id: "m3", name: "edit", result: { type: "text", value: "ok" } }] },
  ];
  const mfCls = classifyEffort({ agent: "build", messages: multiFileMsgs });
  expect(mfCls.effort).toBe("high");
  expect(mfCls.modifiedFiles).toBe(3);

  const step1DeepSec = classifyEffort({
    agent: "build",
    messages: [{ role: "user", content: "Perform a security audit and architecture redesign across multiple services" }],
  });
  expect(step1DeepSec.effort).toBe("xhigh");

  // 5. applyEffortOption emits compact effortHint telemetry and sets reasoningEffort="xhigh"
  const hints = [];
  const xhighEv = {
    agent: "build",
    model: { providerID: "omniroute", id: "omni-code" },
    messages: twoTestFails,
    options: {},
  };
  const res = applyEffortOption(xhighEv, { onEffortHint: (h) => hints.push(h) });
  expect(res?.effort).toBe("xhigh");
  expect(xhighEv.options.reasoningEffort).toBe("xhigh");
  expect(xhighEv.effortHint?.effort).toBe("xhigh");
  expect(xhighEv.effortHint?.escalated).toBe(true);
  expect(xhighEv.effortHint?.mode).toBe("planner");
  expect(hints.length).toBe(1);

  // Native Anthropic maps xhigh -> high on wire while keeping xhigh in effortHint telemetry
  const anthEv = {
    agent: "build",
    model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
    messages: twoTestFails,
    options: {},
  };
  applyEffortOption(anthEv);
  expect(anthEv.options.effort).toBe("high");
  expect(anthEv.effortHint?.effort).toBe("xhigh");

  // 6. End-to-end context hook: preserves breakerTripped escalation, emits effortTelemetry, and injects 12-step tail-recitation without mutating ev.system
  const cfgDir = mkCfgDir("upgrade8", {
    "zenith-config.json": {
      version: 1,
      routingProfile: "free-only",
      providers: ["omniroute"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    },
  });
  process.env.OPENCODE_CONFIG_DIR = cfgDir;
  process.env.OPENCODE_NO_SKILL_ROUTER = "1";
  process.env.OPENCODE_NO_RECALL = "1";
  process.env.OPENCODE_NO_VISION = "1";
  process.env.OPENCODE_NO_LINKCHECK = "1";
  process.env.OPENCODE_NO_ANSWER_CHECK = "1";
  process.env.OPENCODE_NO_PLAYBOOKS = "1";
  process.env.OPENCODE_NO_BROWSER_INTENT = "1";

  try {
    const hooks = {};
    await contextEngine.setup({
      session: { hook: async (name, fn) => { hooks[name] = fn; }, switchModel: async () => {} },
    });
    const shared = _sharedForTest.get(path.resolve(cfgDir));
    const sysText = "Static cached system prompt prefix";
    const longMsgs = [
      { id: "u1", role: "user", content: [{ type: "text", text: "Implement feature X and run tests" }] },
    ];
    for (let i = 1; i <= 12; i++) {
      longMsgs.push({
        role: "assistant",
        content: i === 1
          ? [
              { type: "tool-call", id: `c${i}`, name: "todowrite", input: { todos: [{ content: "Finish module X", status: "in_progress" }] } },
            ]
          : [{ type: "tool-call", id: `c${i}`, name: "read", input: { filePath: `src/f${i}.ts` } }],
      });
      longMsgs.push({
        role: "tool",
        content: [{ type: "tool-result", id: `c${i}`, name: i === 1 ? "todowrite" : "read", result: { type: "text", value: "ok" } }],
      });
    }

    const ev = {
      sessionID: "ses_eff_tail",
      agent: "build",
      model: { providerID: "omniroute", id: "omni-code" },
      system: [{ type: "text", text: sysText }],
      messages: longMsgs,
      options: {},
    };
    await hooks.context(ev);

    // System prefix stayed 100% immutable!
    expect(ev.system[0].text).toBe(sysText);
    // Tail recitation injected at step 12!
    const lastToolOut = ev.messages.at(-1).content[0].result.value;
    expect(lastToolOut).toContain('<active-objectives step="12">');
    expect(lastToolOut).toContain("Finish module X");
    // Effort telemetry recorded!
    expect(ev.effortHint).toBeDefined();
    expect(shared.effortTelemetry.some((t) => t.sessionID === "ses_eff_tail")).toBe(true);
  } finally {
    for (const k of ["OPENCODE_NO_SKILL_ROUTER", "OPENCODE_NO_RECALL", "OPENCODE_NO_VISION", "OPENCODE_NO_LINKCHECK", "OPENCODE_NO_ANSWER_CHECK", "OPENCODE_NO_PLAYBOOKS", "OPENCODE_NO_BROWSER_INTENT"]) {
      delete process.env[k];
    }
    process.env.OPENCODE_CONFIG_DIR = SUITE_TMP;
  }
});

test("Upgrade 9: Dynamic Self-Healing providerCapabilities (stallMsForModel, atomic state/unsupported-params.json learning, and effort-router option sanitization)", () => {
  const dir = mkCfgDir("upgrade9", {
    "ladders.json": {
      meta: {
        "future-ai/hyper-1": { context: 400_000, reasoning: true },
        "future-ai/lite-chat": { context: 128_000, reasoning: false },
      },
    },
  });

  const prevStall = process.env.OPENCODE_STALL_MS;
  delete process.env.OPENCODE_STALL_MS;
  try {
    // 1. Dynamic stall budgets across paid/OAuth-plan frontier, general reasoning, and fast non-reasoning
    expect(stallMsForModel("google-ai-plan/gemini-4-neon", dir)).toBe(360_000);
    expect(stallMsForModel({ providerID: "anthropic", id: "claude-sonnet-4-6" }, dir)).toBe(360_000);
    expect(stallMsForModel("openai/gpt-6.3-astra", dir)).toBe(360_000);
    expect(stallMsForModel("opencode-go/deepseek-v4-pro", dir)).toBe(360_000);
    expect(stallMsForModel("future-ai/hyper-1", dir)).toBe(240_000);
    expect(stallMsForModel("future-ai/lite-chat", dir)).toBe(120_000);

    // 2. Before learning unsupported parameters, future-ai/hyper-1 receives reasoningEffort
    const evBefore = {
      agent: "build",
      model: { providerID: "future-ai", id: "hyper-1" },
      messages: [{ role: "user", content: "Fix the deadlock bug in scheduler.ts" }],
      options: { customParam: "keep-for-now", maxTokens: 4096 },
    };
    expect(applyEffortOption(evBefore, { configDir: dir })?.effort).toBe("high");
    expect(evBefore.options.reasoningEffort).toBe("high");
    expect(evBefore.options.customParam).toBe("keep-for-now");

    // 3. Extract and atomically persist unsupported parameters
    const p1 = extractUnsupportedParam("400 Bad Request: Unknown parameter 'reasoningEffort'");
    const p2 = extractUnsupportedParam("Unrecognized request argument 'customParam'");
    expect(p1).toBe("reasoningEffort");
    expect(p2).toBe("customParam");

    const r1 = recordUnsupportedParam("future-ai/hyper-1", p1, dir);
    expect(r1.newlyLearned).toBe(true);
    // Duplicate recording reports newlyLearned: false
    expect(recordUnsupportedParam("future-ai/hyper-1", p1, dir).newlyLearned).toBe(false);
    const r2 = recordUnsupportedParam({ providerID: "future-ai", id: "hyper-1" }, p2, dir);
    expect(r2.newlyLearned).toBe(true);
    for (const coreKey of ["model", "messages", "contents", "system", "instructions", "prompt", "tools", "stream"]) {
      expect(recordUnsupportedParam("future-ai/hyper-1", coreKey, dir)).toEqual({ param: null, newlyLearned: false, path: null });
    }

    const diskJson = JSON.parse(fs.readFileSync(path.join(dir, "state", "unsupported-params.json"), "utf8"));
    expect(diskJson).toEqual({
      "future-ai": ["reasoningEffort", "customParam"],
      "future-ai/hyper-1": ["reasoningEffort", "customParam"],
    });

    // Immediate cache consistency without manual _clearCapabilitiesCache()
    const caps = providerCapabilities("future-ai/hyper-1", dir);
    expect(caps.unsupportedParams).toEqual(["reasoningEffort", "customParam"]);

    // 4. Subsequent turns automatically strip unsupportedParams (including camel/snake aliases) on both reasoning and non-reasoning models
    const evAfter = {
      agent: "build",
      model: { providerID: "future-ai", id: "hyper-1" },
      messages: [{ role: "user", content: "Fix the deadlock bug in scheduler.ts" }],
      options: { customParam: "must-strip", custom_param: "must-strip-snake", maxTokens: 4096 },
    };
    applyEffortOption(evAfter, { configDir: dir });
    expect(evAfter.options).toEqual({ maxTokens: 4096 });
    expect(evAfter.effortHint?.effort).toBe("high");

    const nonReasoningEv = {
      agent: "build",
      model: "future-ai/lite-chat",
      messages: [{ role: "user", content: "hi" }],
      options: { customParam: "bad", reasoningEffort: "low", temperature: 0.2 },
    };
    expect(applyEffortOption(nonReasoningEv, { configDir: dir })).toBeNull();
    expect(nonReasoningEv.options).toEqual({ temperature: 0.2 });
    expect(sanitizeModelOptions("future-ai/hyper-1", { reasoning_effort: "high", ok: 1 }, dir)).toEqual({ ok: 1 });
  } finally {
    if (prevStall === undefined) delete process.env.OPENCODE_STALL_MS;
    else process.env.OPENCODE_STALL_MS = prevStall;
  }
});

test("Hashline & RLM integration across ThrashCircuitBreaker, prune tombstoning, effort-router, and read-only tool pruning", async () => {
  // 1. ThrashCircuitBreaker holds 3rd consecutive failed `hashline_edit` and unlocks when `hashline_read` inspects the file
  const breaker = new ThrashCircuitBreaker();
  const sid = "ses_hl_breaker";
  breaker.onUserTurn(sid, "u_hl");
  for (let i = 1; i <= 2; i++) {
    const ed = { id: `hle_${i}`, sessionID: sid, tool: "hashline_edit", input: { file_path: "/repo/src/mod.py", edits: [] } };
    breaker.beforeExecute(ed);
    breaker.afterExecute({
      ...ed,
      status: "completed",
      result: { content: 'hashline_edit aborted with ZERO changes to /repo/src/mod.py:\n- Stale anchor "4#AB"' },
    });
  }
  expect(() =>
    breaker.beforeExecute({ id: "hle_3", sessionID: sid, tool: "hashline_edit", input: { file_path: "/repo/src/mod.py", edits: [] } })
  ).toThrow(BREAKER_TAG);

  // `hashline_read` on `/repo/src/mod.py` unlocks the blind-edit hold!
  const hlRead = { id: "hlr_1", sessionID: sid, tool: "hashline_read", input: { file_path: "/repo/src/mod.py" } };
  expect(() => breaker.beforeExecute(hlRead)).not.toThrow();
  breaker.afterExecute({ ...hlRead, status: "completed", result: { content: "1#AA|x = 1" } });
  expect(() =>
    breaker.beforeExecute({ id: "hle_4", sessionID: sid, tool: "hashline_edit", input: { file_path: "/repo/src/mod.py", edits: [] } })
  ).not.toThrow();

  // 2. prune tombstones an aged `hashline_read` superseded by a succeeded `hashline_edit`, but NOT when `hashline_edit` aborted!
  const msgs = [
    { id: "u1", role: "user", content: [{ type: "text", text: "edit files" }] },
    { id: "a1", role: "assistant", content: [{ type: "tool-call", id: "r1", name: "hashline_read", input: { file_path: "/src/a.py" } }] },
    { role: "tool", content: [{ type: "tool-result", id: "r1", name: "hashline_read", result: { type: "text", value: "1#AA|line\n".repeat(900) } }] },
    { id: "a2", role: "assistant", content: [{ type: "tool-call", id: "e1", name: "hashline_edit", input: { file_path: "/src/a.py", edits: [] } }] },
    { role: "tool", content: [{ type: "tool-result", id: "e1", name: "hashline_edit", result: { type: "text", value: "Applied 1 edit(s) to /src/a.py" } }] },
    { id: "a3", role: "assistant", content: [{ type: "tool-call", id: "r2", name: "hashline_read", input: { file_path: "/src/b.py" } }] },
    { role: "tool", content: [{ type: "tool-result", id: "r2", name: "hashline_read", result: { type: "text", value: "1#BB|keep\n".repeat(900) } }] },
    { id: "a4", role: "assistant", content: [{ type: "tool-call", id: "e2", name: "hashline_edit", input: { file_path: "/src/b.py", edits: [] } }] },
    { role: "tool", content: [{ type: "tool-result", id: "e2", name: "hashline_edit", result: { type: "text", value: "hashline_edit aborted with ZERO changes to /src/b.py" } }] },
  ];
  const pruned = prune(msgs, { keepRecent: 0, chunk: 1 });
  expect(pruned.stats.tombstoned).toBe(1);
  expect(pruned.messages[2].content[0].result.value).toContain("Stale read of /src/a.py");
  expect(pruned.messages[6].content[0].result.value).not.toContain("Stale read"); // e2 aborted!

  // 3. Effort router treats pure `hashline_read` + `rlm_analyze` gather steps and single `hashline_edit` steps as low/executor
  const hlGather = [
    { role: "user", content: "Inspect module" },
    {
      role: "assistant",
      content: [
        { type: "tool-call", id: "g1", name: "hashline_read", input: { file_path: "a.py" } },
        { type: "tool-call", id: "g2", name: "rlm_analyze", input: { code: "print(1)" } },
      ],
    },
    {
      role: "tool",
      content: [
        { type: "tool-result", id: "g1", name: "hashline_read", result: { type: "text", value: "1#AA|x=1" } },
        { type: "tool-result", id: "g2", name: "rlm_analyze", result: { type: "text", value: "1" } },
      ],
    },
  ];
  expect(classifyEffort({ agent: "build", messages: hlGather }).effort).toBe("low");

  // 4. `pruneTools` strips `hashline_edit` for read-only `explore` / `plan` agents while keeping `hashline_read`
  const hooks = {};
  await contextEngine.setup({ session: { hook: async (name, fn) => { hooks[name] = fn; }, switchModel: async () => {} } });
  const roEv = {
    sessionID: "ses_prune_hl",
    agent: "explore",
    model: { providerID: "omniroute", id: "omni-explore" },
    system: [],
    messages: [],
    tools: { read: {}, hashline_read: {}, edit: {}, hashline_edit: {} },
  };
  await hooks.context(roEv);
  expect(Object.keys(roEv.tools).sort()).toEqual(["hashline_read", "read"]);
});
