// Regression tests for forensic audit fixes (Bugs 1, 2, and 5):
// - Bug 1: 5xx safety-screening outages fail over instead of stopping as content rejections.
// - Bug 2: Multi-folder recovery race storm coordination, stale event guards, and same-source tryClaim dedup.
// - Bug 5: Provider retryAfterMs/reset_seconds cooldown math, unified 6h 404 cooldown,
//          writeCooldownFallback protection, and clearing __zenithDowngradedSessions on paid recovery.
import { test, expect, afterEach } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import autoFailover, {
  contentRejected,
  extractRetryAfterSeconds,
  writeCooldownFallback,
  clearDowngradeIfRecovered,
  recordDowngradeIfNeeded,
  MODEL_UNAVAILABLE_COOLDOWN_S,
  MAX_RETRY_AFTER_S,
  _resetFailoverStateForTest,
} from "../plugins/auto-failover/index.js";
import {
  begin,
  tryClaim,
  _resetNudgeGateForTest,
} from "../plugins/context-engine/nudge-gate.mjs";

const origConfigDir = process.env.OPENCODE_CONFIG_DIR;
const origNoPySync = process.env.OPENCODE_NO_PY_COOLDOWN_SYNC;
const origNoGwWake = process.env.OPENCODE_NO_GATEWAY_WAKE;
const tempDirs = [];
const disposers = [];

function mkFixture(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-rec-fix-"));
  tempDirs.push(dir);
  process.env.OPENCODE_CONFIG_DIR = dir;
  process.env.OPENCODE_NO_PY_COOLDOWN_SYNC = "1";
  process.env.OPENCODE_NO_GATEWAY_WAKE = "1";

  const policy = opts.policy || {
    version: 1,
    routingProfile: "maximum-quality",
    providers: ["nvidia", "omniroute", "opencode", "openrouter", "google-ai-plan"],
    localModels: [],
    nonFreeModels: [],
    paidModels: ["google-ai-plan/gemini-3-pro"],
    paidActions: ["fallback"],
  };
  const ladders = opts.ladders || {
    categories: {
      build: [
        "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
        "omniroute/gemini/gemini-3-flash-preview",
        "openrouter/recursive/flint-v1.1:free",
        "opencode/muse-ember-1.1-free",
        "opencode/hy4-flash-free",
      ],
    },
    paid: {
      categories: {
        build: ["google-ai-plan/gemini-3-pro"],
      },
    },
    meta: {
      "google-ai-plan/gemini-3-pro": { context: 1_048_576 },
      "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { context: 1_048_576 },
      "omniroute/gemini/gemini-3-flash-preview": { context: 1_048_576 },
      "openrouter/recursive/flint-v1.1:free": { context: 262_144 },
      "opencode/muse-ember-1.1-free": { context: 200_000 },
      "opencode/hy4-flash-free": { context: 1_048_576 },
    },
  };
  fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify(policy));
  fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify(ladders));
  fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({ providers: {} }));
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), JSON.stringify(opts.cooldown || {}));
  return dir;
}

function readCooldown(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, ".cooldown_state.json"), "utf8"));
}

function createEventBus() {
  const listeners = new Set();
  return {
    subscribe({ signal } = {}) {
      const queue = [];
      let wake = null;
      const entry = {
        push(ev) {
          queue.push(ev);
          if (wake) {
            const w = wake;
            wake = null;
            w();
          }
        },
        close() {
          if (wake) {
            const w = wake;
            wake = null;
            w();
          }
        },
      };
      listeners.add(entry);
      signal?.addEventListener?.("abort", () => {
        listeners.delete(entry);
        entry.close();
      });
      return {
        async *[Symbol.asyncIterator]() {
          while (!signal?.aborted) {
            if (queue.length) {
              yield queue.shift();
              continue;
            }
            await new Promise((r) => { wake = r; });
          }
        },
      };
    },
    emit(ev) {
      for (const l of listeners) l.push(ev);
    },
  };
}

afterEach(() => {
  while (disposers.length) {
    try { disposers.pop()(); } catch {}
  }
  _resetFailoverStateForTest();
  _resetNudgeGateForTest();
  delete globalThis.__zenithDowngradedSessions;
  if (origConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
  else process.env.OPENCODE_CONFIG_DIR = origConfigDir;
  if (origNoPySync === undefined) delete process.env.OPENCODE_NO_PY_COOLDOWN_SYNC;
  else process.env.OPENCODE_NO_PY_COOLDOWN_SYNC = origNoPySync;
  if (origNoGwWake === undefined) delete process.env.OPENCODE_NO_GATEWAY_WAKE;
  else process.env.OPENCODE_NO_GATEWAY_WAKE = origNoGwWake;
  while (tempDirs.length) {
    const d = tempDirs.pop();
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

// =========================================================================
// Bug 1: 5xx safety-screening outage vs genuine 4xx content rejection
// =========================================================================

test("Bug 1: contentRejected never treats 5xx / temporarily unavailable safety-screening outages as content rejections", () => {
  // Real NVIDIA 503 direct & wrapped inside OmniRoute HTTP 200
  const omniWrapped503 = '{"error":{"message":"[nvidia/nemotron] [503]: content safety screening is temporarily unavailable (reset after 24s)","status":503}}';
  expect(contentRejected("provider.internal", omniWrapped503, 200)).toBe(false);
  expect(contentRejected("provider.internal", "content safety screening is temporarily unavailable (reset after 24s)", 503)).toBe(false);
  expect(contentRejected("", omniWrapped503, 200)).toBe(false);
  expect(contentRejected("provider.safety", "safety screening service unavailable", 503)).toBe(false);
  expect(contentRejected("provider.content-policy", "HTTP 502 Bad Gateway: safety screening", 200)).toBe(false);
  expect(contentRejected("", "content safety screening is temporarily unavailable", 200)).toBe(false);

  // Genuine 4xx content-policy rejections still stop without retry
  expect(contentRejected("provider.invalid-request", 'upstream stream failed\n{"error":{"message":"[422]: input rejected by content safety screening"}}', 200)).toBe(true);
  expect(contentRejected("provider.invalid-request", '{"error":{"message":"[422]: input rejected by content safety screening"}}', 422)).toBe(true);
  expect(contentRejected("provider.content-policy", "Request blocked due to policy violation", 400)).toBe(true);
  expect(contentRejected("", "Response blocked by content_filter", 400)).toBe(true);
});

test("Bug 1: retry and execution.failed failover on OmniRoute 200-wrapped 503 safety-screening outage while still blocking genuine 422 rejections", async () => {
  const dir = mkFixture();
  const bus = createEventBus();
  const hooks = new Map();
  const switched = [];
  const synthetics = [];
  let ctxMessages = [];

  const dispose = await autoFailover.setup({
    event: { subscribe: (opts) => bus.subscribe(opts) },
    session: {
      hook: (name, fn) => hooks.set(name, fn),
      switchModel: async (arg) => switched.push(arg),
      synthetic: async (arg) => synthetics.push(arg),
      context: async () => ctxMessages,
    },
  });
  disposers.push(dispose);

  const outageErr = {
    status: 200,
    type: "provider.internal",
    message: "upstream error",
    response: {
      body: '{"error":{"message":"[nvidia/nemotron] [503]: content safety screening is temporarily unavailable (reset after 24s)","status":503}}',
    },
  };

  // 1. retry hook (attempt 2 so strong-model single retry already happened) cools & fails over instead of killing session
  const dec = { retry: false, delay: 999 };
  await hooks.get("retry")({
    sessionID: "ses_b1_retry",
    agent: "build",
    attempt: 2,
    model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
    error: outageErr,
    decision: dec,
  });
  expect(dec.retry).toBe(true);
  expect(switched.length).toBe(1);
  expect(switched[0].model.providerID).not.toBe("nvidia");
  expect(readCooldown(dir)["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"]).toBeDefined();

  // 2. execution.failed recovery also cools & fails over on the wrapped 503 outage
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");
  ctxMessages = [
    { type: "user", id: "u1", text: "fix bug" },
    {
      type: "assistant",
      id: "a_503",
      agent: "build",
      finish: "error",
      model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      error: outageErr,
    },
  ];
  bus.emit({ type: "session.execution.failed", data: { sessionID: "ses_b1_rec", error: outageErr } });
  await new Promise((r) => setTimeout(r, 40));
  expect(switched.length).toBe(2);
  expect(switched[1].sessionID).toBe("ses_b1_rec");
  expect(synthetics.length).toBe(1);

  // 3. Genuine 422 content safety rejection still stops cleanly without switching
  const rejectErr = {
    status: 200,
    type: "provider.invalid-request",
    message: "upstream stream failed",
    response: { body: '{"error":{"message":"[422]: input rejected by content safety screening"}}' },
  };
  const rejDec = { retry: true };
  await hooks.get("retry")({
    sessionID: "ses_b1_rej",
    agent: "build",
    attempt: 2,
    model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
    error: rejectErr,
    decision: rejDec,
  });
  expect(rejDec.retry).toBe(false);
  expect(switched.length).toBe(2);
});

// =========================================================================
// Bug 2: Multi-folder recovery race storm + stale event guard + tryClaim
// =========================================================================

test("Bug 2: 5 concurrent folder plugin instances racing on one session.execution.failed recover exactly once (1 switch, 1 synthetic, 1 cooldown)", async () => {
  const dir = mkFixture();
  const bus = createEventBus();
  const switched = [];
  const synthetics = [];

  const errObj = {
    status: 503,
    type: "provider.internal",
    message: "content safety screening is temporarily unavailable",
  };
  const messages = [
    { type: "user", id: "u_race", text: "implement feature" },
    {
      type: "assistant",
      id: "a_race_1",
      agent: "build",
      finish: "error",
      model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      error: errObj,
    },
  ];

  // Spawn 5 independent plugin instances sharing the same configDir (simulating 5 open OpenCode folders)
  for (let i = 0; i < 5; i++) {
    const dispose = await autoFailover.setup({
      event: { subscribe: (opts) => bus.subscribe(opts) },
      session: {
        hook: () => {},
        context: async () => {
          await new Promise((r) => setTimeout(r, 15)); // realistic async DB read window where races used to collide
          return messages;
        },
        switchModel: async (arg) => {
          await new Promise((r) => setTimeout(r, 10));
          switched.push({ instance: i, ...arg });
        },
        synthetic: async (arg) => {
          synthetics.push({ instance: i, ...arg });
        },
      },
    });
    disposers.push(dispose);
  }

  // Emit ONE failure event broadcast to all 5 folder instances simultaneously
  bus.emit({ type: "session.execution.failed", data: { sessionID: "ses_race", error: errObj } });
  await new Promise((r) => setTimeout(r, 90));

  expect(switched.length).toBe(1);
  expect(synthetics.length).toBe(1);
  expect(readCooldown(dir)["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"].failures).toBe(1);

  // A late 6th duplicate delivery after the lock released is ALSO blocked by shared handledIdleErrors
  bus.emit({ type: "session.execution.failed", data: { sessionID: "ses_race", error: errObj } });
  await new Promise((r) => setTimeout(r, 50));
  expect(switched.length).toBe(1);
  expect(synthetics.length).toBe(1);
});

test("Bug 2: shared turn switch budget caps total switches at 3 across multiple folder instances", async () => {
  mkFixture();
  const hooksA = new Map();
  const hooksB = new Map();
  const switched = [];

  const mkApi = (hooks) => ({
    session: {
      hook: (name, fn) => hooks.set(name, fn),
      switchModel: async (arg) => switched.push(arg),
      context: async () => [{ type: "user", id: "u_budget", text: "build" }],
    },
  });
  disposers.push(await autoFailover.setup(mkApi(hooksA)));
  disposers.push(await autoFailover.setup(mkApi(hooksB)));

  const models = [
    { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
    { providerID: "omniroute", id: "gemini/gemini-3-flash-preview" },
    { providerID: "openrouter", id: "recursive/flint-v1.1:free" },
    { providerID: "opencode", id: "muse-ember-1.1-free" },
  ];

  // Alternate retry calls across Instance A and Instance B on the SAME user turn -> max 3 switches total!
  for (let i = 0; i < 4; i++) {
    const targetHooks = i % 2 === 0 ? hooksA : hooksB;
    const dec = { retry: true };
    await targetHooks.get("retry")({
      sessionID: "ses_budget_shared",
      agent: "build",
      attempt: 2,
      model: models[i],
      error: { status: 429, type: "provider.rate-limit", message: "rate limit" },
      decision: dec,
    });
    if (i < 3) expect(dec.retry).toBe(true);
    else expect(dec.retry).toBe(false);
  }
  expect(switched.length).toBe(3);
});

test("Bug 2: stale session.execution.failed events targeting already-recovered or newer turns are ignored", async () => {
  mkFixture();
  const bus = createEventBus();
  const switched = [];
  const synthetics = [];
  let ctxMessages = [];

  disposers.push(await autoFailover.setup({
    event: { subscribe: (opts) => bus.subscribe(opts) },
    session: {
      hook: () => {},
      context: async () => ctxMessages,
      switchModel: async (arg) => switched.push(arg),
      synthetic: async (arg) => synthetics.push(arg),
    },
  }));

  const staleErr = { status: 503, type: "provider.internal", message: "upstream 503" };

  // Case 1: Tail assistant message already completed cleanly (finish: "stop")
  ctxMessages = [
    { type: "user", id: "u1", text: "hello" },
    { type: "assistant", id: "a_ok", agent: "build", finish: "stop", model: { providerID: "openrouter", id: "recursive/flint-v1.1:free" }, content: [{ type: "text", text: "Done!" }] },
  ];
  bus.emit({ type: "session.execution.failed", data: { sessionID: "ses_stale_1", error: staleErr } });
  await new Promise((r) => setTimeout(r, 40));
  expect(switched.length).toBe(0);
  expect(synthetics.length).toBe(0);

  // Case 2: Event carries older messageID / model while session is already on a newer assistant message
  ctxMessages = [
    { type: "user", id: "u1", text: "hello" },
    {
      type: "assistant",
      id: "a_new",
      agent: "build",
      finish: "error",
      model: { providerID: "openrouter", id: "recursive/flint-v1.1:free" },
      error: { status: 429, type: "provider.rate-limit", message: "different newer error" },
    },
  ];
  bus.emit({
    type: "session.execution.failed",
    data: {
      sessionID: "ses_stale_2",
      messageID: "a_old",
      model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      error: staleErr,
    },
  });
  await new Promise((r) => setTimeout(r, 40));
  expect(switched.length).toBe(0);

  // Case 3: Failed assistant step ALREADY has a trailing auto-failover continuation
  ctxMessages = [
    { type: "user", id: "u1", text: "hello" },
    {
      type: "assistant",
      id: "a_err",
      agent: "build",
      finish: "error",
      model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      error: staleErr,
    },
    {
      type: "user",
      id: "syn_1",
      synthetic: true,
      text: "<system-reminder>Seamless continuation...</system-reminder>",
      metadata: { source: "auto-failover" },
    },
  ];
  bus.emit({ type: "session.execution.failed", data: { sessionID: "ses_stale_3", error: staleErr } });
  await new Promise((r) => setTimeout(r, 40));
  expect(switched.length).toBe(0);
  expect(synthetics.length).toBe(0);
});

test("Bug 2: tryClaim blocks rapid duplicate same-source claims while allowing distinct claimKeys and later turns", async () => {
  _resetNudgeGateForTest();

  // 1. Rapid duplicate 3-arg auto-failover claims (even 20ms apart with fresh Date.now()) are blocked
  expect(tryClaim("ses_dup", "auto-failover", Date.now()).ok).toBe(true);
  await new Promise((r) => setTimeout(r, 20));
  expect(tryClaim("ses_dup", "auto-failover", Date.now())).toEqual({ ok: false, by: "auto-failover" });

  // 2. Same claimKey is always deduplicated; distinct claimKey for a genuinely new failure succeeds
  const t1 = Date.now();
  expect(tryClaim("ses_key", "auto-failover", t1, { claimKey: "ses_key:a1" }).ok).toBe(true);
  await new Promise((r) => setTimeout(r, 10));
  expect(tryClaim("ses_key", "auto-failover", Date.now(), { claimKey: "ses_key:a1" })).toEqual({ ok: false, by: "auto-failover" });
  expect(tryClaim("ses_key", "auto-failover", Date.now(), { claimKey: "ses_key:a2" }).ok).toBe(true);

  // 3. Same-idle duplicate from verify-claims is blocked, while later idle still succeeds
  const idleEv = { sessionID: "ses_vc_same" };
  const s1 = begin(idleEv);
  expect(tryClaim("ses_vc_same", "verify-claims", s1).ok).toBe(true);
  expect(tryClaim("ses_vc_same", "verify-claims", begin(idleEv))).toEqual({ ok: false, by: "verify-claims" });
  await new Promise((r) => setTimeout(r, 5));
  expect(tryClaim("ses_vc_same", "verify-claims", begin()).ok).toBe(true);
});

// =========================================================================
// Bug 5: Cooldown math (retryAfterMs/reset_seconds), unified 404, writeCooldownFallback, __zenithDowngradedSessions
// =========================================================================

test("Bug 5: extractRetryAfterSeconds parses retryAfterMs, reset_seconds, retry_after, headers, and clamps to 24h", () => {
  expect(extractRetryAfterSeconds({ retryAfterMs: 38007000 })).toBe(38007);
  expect(extractRetryAfterSeconds(
    { status: 429 },
    '{"error":{"type":"model_cooldown","retryAfterMs":38007000,"reset_seconds":38007}}'
  )).toBe(38007);
  expect(extractRetryAfterSeconds({ status: 429 }, '{"reset_seconds": 7200}')).toBe(7200);
  expect(extractRetryAfterSeconds({ status: 429 }, '{"retry_after": 600}')).toBe(600);
  expect(extractRetryAfterSeconds({ response: { headers: { "retry-after": "1800" } } })).toBe(1800);
  expect(extractRetryAfterSeconds({ response: { headers: new Headers({ "Retry-After": "900" }) } })).toBe(900);
  expect(extractRetryAfterSeconds({}, "Quota exhausted (reset after 2h 30m)")).toBe(9000);
  // Clamped at 24h (86400s)
  expect(extractRetryAfterSeconds({ retryAfterMs: 200_000_000 })).toBe(MAX_RETRY_AFTER_S);
  // Missing / zero returns null
  expect(extractRetryAfterSeconds({ status: 429, message: "Too Many Requests" })).toBeNull();
  expect(extractRetryAfterSeconds({ retryAfterMs: 0 })).toBeNull();
});

test("Bug 5: retry and recoverFailedSession honor 10.5h retryAfterMs/reset_seconds cooldown for model_cooldown", async () => {
  const dir = mkFixture();
  const bus = createEventBus();
  const hooks = new Map();
  const switched = [];
  let ctxMessages = [];

  disposers.push(await autoFailover.setup({
    event: { subscribe: (opts) => bus.subscribe(opts) },
    session: {
      hook: (name, fn) => hooks.set(name, fn),
      switchModel: async (arg) => switched.push(arg),
      synthetic: async () => {},
      context: async () => ctxMessages,
    },
  }));

  const geminiCooldownErr = {
    status: 429,
    type: "provider.rate-limit",
    retryAfterMs: 38007000,
    message: "model_cooldown",
    response: { body: '{"error":{"type":"model_cooldown","retryAfterMs":38007000,"reset_seconds":38007}}' },
  };

  // 1. retry hook honors 38007s (~10.5h) cooldown instead of ~60s/8m
  const before = Date.now() / 1000;
  const dec = { retry: false, delay: 999 };
  await hooks.get("retry")({
    sessionID: "ses_b5_retry",
    agent: "build",
    attempt: 1,
    model: { providerID: "omniroute", id: "gemini/gemini-3-flash-preview" },
    error: geminiCooldownErr,
    decision: dec,
  });
  expect(dec.retry).toBe(true);
  const entryRetry = readCooldown(dir)["omniroute/gemini/gemini-3-flash-preview"];
  expect(entryRetry).toBeDefined();
  expect(entryRetry.backoff).toBe(38007);
  expect(entryRetry.cooldown_until - before).toBeGreaterThanOrEqual(38000);

  // 2. recoverFailedSession ALSO honors 38007s cooldown when parsed from body reset_seconds
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");
  const bodyOnlyErr = {
    status: 429,
    type: "provider.rate-limit",
    message: "model_cooldown",
    response: { body: '{"error":{"type":"model_cooldown","reset_seconds":38007}}' },
  };
  ctxMessages = [
    { type: "user", id: "u1", text: "go" },
    {
      type: "assistant",
      id: "a_b5_rec",
      agent: "build",
      finish: "error",
      model: { providerID: "omniroute", id: "gemini/gemini-3-flash-preview" },
      error: bodyOnlyErr,
    },
  ];
  const beforeRec = Date.now() / 1000;
  bus.emit({ type: "session.execution.failed", data: { sessionID: "ses_b5_rec", error: bodyOnlyErr } });
  await new Promise((r) => setTimeout(r, 40));
  const entryRec = readCooldown(dir)["omniroute/gemini/gemini-3-flash-preview"];
  expect(entryRec).toBeDefined();
  expect(entryRec.backoff).toBe(38007);
  expect(entryRec.cooldown_until - beforeRec).toBeGreaterThanOrEqual(38000);
});

test("Bug 5: 404 model unavailable uses unified 6h cooldown in both retry and recoverFailedSession", async () => {
  const dir = mkFixture();
  const bus = createEventBus();
  const hooks = new Map();
  let ctxMessages = [];

  disposers.push(await autoFailover.setup({
    event: { subscribe: (opts) => bus.subscribe(opts) },
    session: {
      hook: (name, fn) => hooks.set(name, fn),
      switchModel: async () => {},
      synthetic: async () => {},
      context: async () => ctxMessages,
    },
  }));

  expect(MODEL_UNAVAILABLE_COOLDOWN_S).toBe(21600);

  // retry hook 404 -> 6h
  await hooks.get("retry")({
    sessionID: "ses_404_retry",
    agent: "build",
    attempt: 1,
    model: { providerID: "omniroute", id: "gemini/gemini-3-flash-preview" },
    error: { status: 404, type: "provider.no-route", message: "Model is unavailable" },
    decision: { retry: false },
  });
  expect(readCooldown(dir)["omniroute/gemini/gemini-3-flash-preview"].backoff).toBe(21600);

  // recoverFailedSession 404 -> ALSO 6h (previously mismatched at 1800s!)
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");
  const err404 = { status: 404, type: "provider.no-route", message: "Model is unavailable" };
  ctxMessages = [
    { type: "user", id: "u1", text: "go" },
    {
      type: "assistant",
      id: "a_404_rec",
      agent: "build",
      finish: "error",
      model: { providerID: "omniroute", id: "gemini/gemini-3-flash-preview" },
      error: err404,
    },
  ];
  bus.emit({ type: "session.execution.failed", data: { sessionID: "ses_404_rec", error: err404 } });
  await new Promise((r) => setTimeout(r, 40));
  expect(readCooldown(dir)["omniroute/gemini/gemini-3-flash-preview"].backoff).toBe(21600);
});

test("Bug 5: writeCooldownFallback never overwrites a longer active cooldown with a shorter transient error", () => {
  const dir = mkFixture();
  const modelLong = "omniroute/antigravity/claude-sonnet-4-6";
  const modelFresh = "omniroute/omni-explore";

  // Put modelLong on a 6h "model unavailable" cooldown
  writeCooldownFallback([modelLong], "model unavailable", 21600);
  const before = readCooldown(dir)[modelLong];
  expect(before.backoff).toBe(21600);
  expect(before.last_error).toBe("model unavailable");

  // Short 30s "gateway unreachable" hits both models
  writeCooldownFallback([modelLong, modelFresh], "gateway unreachable", 30);
  const after = readCooldown(dir);

  // modelLong MUST preserve its 6h "model unavailable" entry (never misleading 6h "gateway unreachable"!)
  expect(after[modelLong].last_error).toBe("model unavailable");
  expect(after[modelLong].backoff).toBe(21600);
  expect(after[modelLong].cooldown_until).toBe(before.cooldown_until);

  // modelFresh gets the exact 30s "gateway unreachable" cooldown
  expect(after[modelFresh].last_error).toBe("gateway unreachable");
  expect(after[modelFresh].backoff).toBe(30);
});

test("Bug 5: __zenithDowngradedSessions is cleared when session recovers, promotes, or fails back to a paid frontier model", async () => {
  const dir = mkFixture({
    policy: {
      version: 1,
      routingProfile: "paid-first",
      providers: ["google-ai-plan", "openrouter", "opencode"],
      localModels: [],
      nonFreeModels: [],
      paidModels: ["google-ai-plan/gemini-3-pro"],
      paidActions: ["fallback", "default"],
    },
    ladders: {
      categories: { build: ["openrouter/recursive/flint-v1.1:free", "opencode/muse-ember-1.1-free"] },
      paid: { categories: { build: ["google-ai-plan/gemini-3-pro"] } },
      meta: {
        "google-ai-plan/gemini-3-pro": { context: 1_048_576 },
        "openrouter/recursive/flint-v1.1:free": { context: 262_144 },
        "opencode/muse-ember-1.1-free": { context: 200_000 },
      },
    },
  });

  // Unit check: clearDowngradeIfRecovered keeps free & omniroute/* models downgraded, clears on paid recovery
  const policy = JSON.parse(fs.readFileSync(path.join(dir, "zenith-config.json"), "utf8"));
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "ladders.json"), "utf8")).meta;
  expect(recordDowngradeIfNeeded("ses_unit_dg", "google-ai-plan/gemini-3-pro", "opencode/muse-ember-1.1-free", policy, meta, dir)).toBe(true);
  expect(globalThis.__zenithDowngradedSessions.has("ses_unit_dg")).toBe(true);
  expect(clearDowngradeIfRecovered("ses_unit_dg", "openrouter/recursive/flint-v1.1:free", policy, dir)).toBe(false);
  expect(globalThis.__zenithDowngradedSessions.has("ses_unit_dg")).toBe(true);
  // Free OmniRoute frontier-named proxy combo must NOT clear downgraded flag
  expect(clearDowngradeIfRecovered("ses_unit_dg", "omniroute/omni-code", policy, dir)).toBe(false);
  expect(globalThis.__zenithDowngradedSessions.has("ses_unit_dg")).toBe(true);
  expect(clearDowngradeIfRecovered("ses_unit_dg", "omniroute/omni-review", policy, dir)).toBe(false);
  expect(globalThis.__zenithDowngradedSessions.has("ses_unit_dg")).toBe(true);
  expect(clearDowngradeIfRecovered("ses_unit_dg", "google-ai-plan/gemini-3-pro", policy, dir)).toBe(true);
  expect(globalThis.__zenithDowngradedSessions.has("ses_unit_dg")).toBe(false);

  // End-to-end: paid -> free downgrade sets flag, then cooldown expiry + model.resolve paid failback clears flag
  const hooks = new Map();
  const switched = [];
  let ctxMsgs = [];
  disposers.push(await autoFailover.setup({
    session: {
      hook: (name, fn) => hooks.set(name, fn),
      switchModel: async (arg) => switched.push(arg),
      context: async () => ctxMsgs,
    },
  }));

  const future = Date.now() / 1000 + 3600;
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), JSON.stringify({
    "google-ai-plan/gemini-3-pro": { cooldown_until: future },
  }));
  await hooks.get("retry")({
    sessionID: "ses_paid_fb",
    agent: "build",
    attempt: 1,
    model: { providerID: "google-ai-plan", id: "gemini-3-pro" },
    error: { status: 429, type: "provider.rate-limit", message: "rate limit" },
    decision: { retry: false },
  });
  expect(globalThis.__zenithDowngradedSessions?.has("ses_paid_fb")).toBe(true);

  // Cooldown clears -> model.resolve promotes/fails back to paid model -> downgraded flag cleared!
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");
  await hooks.get("experimental.model.resolve")({
    sessionID: "ses_paid_fb",
    agent: "build",
    kind: "primary",
    step: 1,
    model: { providerID: "openrouter", id: "recursive/flint-v1.1:free" },
  });
  expect(globalThis.__zenithDowngradedSessions?.has("ses_paid_fb")).toBe(false);

  // Also cleared on clean experimental.idle completion on a paid model
  globalThis.__zenithDowngradedSessions.add("ses_idle_paid");
  ctxMsgs = [
    { type: "user", id: "u1", text: "hi" },
    { type: "assistant", id: "a1", agent: "build", finish: "stop", model: { providerID: "google-ai-plan", id: "gemini-3-pro" }, content: [{ type: "text", text: "ok" }] },
  ];
  await hooks.get("experimental.idle")({ sessionID: "ses_idle_paid" });
  expect(globalThis.__zenithDowngradedSessions.has("ses_idle_paid")).toBe(false);
});
