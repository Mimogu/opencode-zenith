// Regression tests for forensic audit fixes (Bugs 1, 2, and 5):
// - Bug 1: 5xx safety-screening outages fail over instead of stopping as content rejections.
// - Bug 2: Multi-folder recovery race storm coordination, stale event guards, and same-source tryClaim dedup.
// - Bug 5: Provider retryAfterMs/reset_seconds cooldown math, unified 6h 404 cooldown,
//          writeCooldownFallback protection, and clearing __zenithDowngradedSessions on paid recovery.
import { test, expect, afterEach } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import autoFailover, {
  contentRejected,
  createSwitchBudget,
  userTurnID,
  providerOutageCooldown,
  extractRetryAfterSeconds,
  writeCooldownFallback,
  coolAll,
  nextModel,
  ttfbMsForModel,
  clearDowngradeIfRecovered,
  recordDowngradeIfNeeded,
  MODEL_UNAVAILABLE,
  GEO_BLOCKED,
  MODEL_UNAVAILABLE_COOLDOWN_S,
  MAX_RETRY_AFTER_S,
  NVIDIA_SAFETY_OUTAGE_COOLDOWN_S,
  DEFAULT_MAX_SWITCHES,
  DEFAULT_SWITCH_IDLE_RESET_MS,
  _resetFailoverStateForTest,
} from "../plugins/auto-failover/index.js";
import {
  providerCapabilities,
  recordUnsupportedParam,
  _clearCapabilitiesCache,
} from "../lib/provider-capabilities.mjs";
import {
  begin,
  tryClaim,
  _resetNudgeGateForTest,
} from "../plugins/context-engine/nudge-gate.mjs";

const origConfigDir = process.env.OPENCODE_CONFIG_DIR;
const origNoPySync = process.env.OPENCODE_NO_PY_COOLDOWN_SYNC;
const origNoGwWake = process.env.OPENCODE_NO_GATEWAY_WAKE;
const origTtfbMs = process.env.OPENCODE_TTFB_TIMEOUT_MS;
const origNoStallGuard = process.env.OPENCODE_NO_STALL_GUARD;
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
  _clearCapabilitiesCache();
  delete globalThis.__zenithDowngradedSessions;
  if (origConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
  else process.env.OPENCODE_CONFIG_DIR = origConfigDir;
  if (origNoPySync === undefined) delete process.env.OPENCODE_NO_PY_COOLDOWN_SYNC;
  else process.env.OPENCODE_NO_PY_COOLDOWN_SYNC = origNoPySync;
  if (origNoGwWake === undefined) delete process.env.OPENCODE_NO_GATEWAY_WAKE;
  else process.env.OPENCODE_NO_GATEWAY_WAKE = origNoGwWake;
  if (origTtfbMs === undefined) delete process.env.OPENCODE_TTFB_TIMEOUT_MS;
  else process.env.OPENCODE_TTFB_TIMEOUT_MS = origTtfbMs;
  if (origNoStallGuard === undefined) delete process.env.OPENCODE_NO_STALL_GUARD;
  else process.env.OPENCODE_NO_STALL_GUARD = origNoStallGuard;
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

test("Bug 2: shared turn switch budget caps total switches at 5 across multiple folder instances", async () => {
  mkFixture({
    ladders: {
      categories: {
        build: [
          "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
          "omniroute/gemini/gemini-3-flash-preview",
          "openrouter/recursive/flint-v1.1:free",
          "opencode/muse-ember-1.1-free",
          "opencode/hy4-flash-free",
          "omniroute/omni-code",
          "omniroute/omni-explore",
        ],
      },
      paid: { categories: { build: ["google-ai-plan/gemini-3-pro"] } },
      meta: {},
    },
  });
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
    { providerID: "opencode", id: "hy4-flash-free" },
    { providerID: "omniroute", id: "omni-code" },
  ];

  // Alternate retry calls across Instance A and Instance B on the SAME user turn -> max 5 switches total!
  for (let i = 0; i < 6; i++) {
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
    if (i < 5) expect(dec.retry).toBe(true);
    else expect(dec.retry).toBe(false);
  }
  expect(switched.length).toBe(5);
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

// =========================================================================
// Wave 2 Stress-Test Fixes (Items 1-10)
// =========================================================================

test("Wave 2 Fix 1: pre-header (TTFB) hang guard aborts hung requests, clears on http.response, chains req.signal, and triggers failover", async () => {
  const dir = mkFixture();
  const bus = createEventBus();
  const hooks = new Map();
  const switched = [];
  const synthetics = [];
  let ctxMessages = [];

  delete process.env.OPENCODE_TTFB_TIMEOUT_MS;
  expect(ttfbMsForModel("nvidia/z-ai/glm-5.3-flash", dir)).toBe(45_000);
  expect(ttfbMsForModel("google-ai-plan/gemini-3-pro", dir)).toBe(60_000);
  process.env.OPENCODE_TTFB_TIMEOUT_MS = "70";
  expect(ttfbMsForModel("nvidia/z-ai/glm-5.3-flash", dir)).toBe(70);

  disposers.push(await autoFailover.setup({
    event: { subscribe: (opts) => bus.subscribe(opts) },
    session: {
      hook: (name, fn) => hooks.set(name, fn),
      switchModel: async (arg) => switched.push(arg),
      synthetic: async (arg) => synthetics.push(arg),
      context: async () => ctxMessages,
    },
  }));

  // 1. Pre-header hang aborts with recognizable TimeoutError / ttfb timeout message
  const origAc1 = new AbortController();
  const reqEv1 = {
    sessionID: "ses_ttfb_hang",
    model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
    request: new Request("https://integrate.api.nvidia.com/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "z-ai/glm-5.3-flash", messages: [{ role: "user", content: "hi" }] }),
      signal: origAc1.signal,
    }),
  };
  await hooks.get("http.request")(reqEv1);
  expect(reqEv1.request.signal.aborted).toBe(false);
  await new Promise((r) => setTimeout(r, 110));
  expect(reqEv1.request.signal.aborted).toBe(true);
  const ttfbReason = reqEv1.request.signal.reason;
  expect(ttfbReason?.name).toBe("TimeoutError");
  expect(String(ttfbReason?.message || "")).toMatch(/ttfb timeout|no response headers/i);

  // 2. Surfacing that TTFB abort error in retry (even attempt 1!) fails over immediately
  const dec = { retry: false, delay: 999 };
  await hooks.get("retry")({
    sessionID: "ses_ttfb_hang",
    agent: "build",
    attempt: 1,
    model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
    error: { status: 0, type: "provider.timeout", message: ttfbReason.message },
    decision: dec,
  });
  expect(dec.retry).toBe(true);
  expect(switched.length).toBe(1);
  expect(switched[0].model.providerID).not.toBe("nvidia");

  // 3. Surfacing TTFB abort in session.execution.failed also recovers cleanly
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");
  ctxMessages = [
    { type: "user", id: "u1", text: "build" },
    {
      type: "assistant",
      id: "a_ttfb",
      agent: "build",
      finish: "error",
      model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      error: { status: 0, type: "aborted", message: ttfbReason.message },
    },
  ];
  bus.emit({
    type: "session.execution.failed",
    data: { sessionID: "ses_ttfb_rec", messageID: "a_ttfb", error: { status: 0, type: "aborted", message: ttfbReason.message } },
  });
  await new Promise((r) => setTimeout(r, 40));
  expect(switched.length).toBe(2);
  expect(synthetics.length).toBe(1);

  // 4. http.response clears the TTFB timer while preserving mid-stream user abort chaining
  const origAc2 = new AbortController();
  const reqEv2 = {
    sessionID: "ses_ttfb_ok",
    model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
    request: new Request("https://integrate.api.nvidia.com/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "ok", messages: [] }),
      signal: origAc2.signal,
    }),
  };
  await hooks.get("http.request")(reqEv2);
  await hooks.get("http.response")({
    sessionID: "ses_ttfb_ok",
    request: reqEv2.request,
    response: new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
  });
  await new Promise((r) => setTimeout(r, 110));
  expect(reqEv2.request.signal.aborted).toBe(false);
  // Mid-stream user cancellation via original signal still propagates!
  origAc2.abort(new Error("user ctrl-c"));
  expect(reqEv2.request.signal.aborted).toBe(true);
  expect(reqEv2.request.signal.reason?.message).toBe("user ctrl-c");

  // 5. OPENCODE_NO_STALL_GUARD=1 skips attaching the TTFB timeout
  process.env.OPENCODE_NO_STALL_GUARD = "1";
  const reqEv3 = {
    sessionID: "ses_ttfb_skip",
    model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
    request: new Request("https://integrate.api.nvidia.com/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "skip", messages: [] }),
    }),
  };
  await hooks.get("http.request")(reqEv3);
  await new Promise((r) => setTimeout(r, 110));
  expect(reqEv3.request.signal.aborted).toBe(false);
});

test("Wave 2 Fix 1b: pre-header failures clear orphaned TTFB timers in retry/idle/recoverFailedSession and clearTtfbForResponse matches newest-first", async () => {
  mkFixture();
  process.env.OPENCODE_TTFB_TIMEOUT_MS = "70";
  const hooks = new Map();

  disposers.push(await autoFailover.setup({
    session: {
      hook: (name, fn) => hooks.set(name, fn),
      switchModel: async () => {},
      context: async () => [],
    },
  }));

  // 1. Request #1 fails fast pre-header (ECONNREFUSED) -> retry clears Request #1's timer;
  //    Request #2 starts immediately and receives http.response with a cloned (non-identical) Request ref -> never aborts!
  const req1 = {
    sessionID: "ses_ttfb_cleanup",
    model: { providerID: "omniroute", id: "gemini/gemini-3-flash-preview" },
    request: new Request("http://127.0.0.1:20128/v1/chat/completions", { method: "POST", body: "{}" }),
  };
  await hooks.get("http.request")(req1);
  await hooks.get("retry")({
    sessionID: "ses_ttfb_cleanup",
    agent: "build",
    attempt: 1,
    model: { providerID: "omniroute", id: "gemini/gemini-3-flash-preview" },
    error: { status: 0, type: "provider.transport", message: "ECONNREFUSED 127.0.0.1:20128" },
    decision: { retry: false },
  });

  const req2 = {
    sessionID: "ses_ttfb_cleanup",
    model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
    request: new Request("https://integrate.api.nvidia.com/v1/chat/completions", { method: "POST", body: "{}" }),
  };
  await hooks.get("http.request")(req2);
  // Pass a non-identical Request ref in http.response to force session fallback path
  await hooks.get("http.response")({
    sessionID: "ses_ttfb_cleanup",
    request: new Request("https://integrate.api.nvidia.com/v1/chat/completions", { method: "POST" }),
    response: new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
  });

  await new Promise((r) => setTimeout(r, 110));
  expect(req1.request.signal.aborted).toBe(false);
  expect(req2.request.signal.aborted).toBe(false);

  // 2. Two overlapping requests on the same session without retry: session fallback clears newest-first (reqB)
  const reqA = {
    sessionID: "ses_ttfb_lifo",
    model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
    request: new Request("https://example.test/v1/chat", { method: "POST", body: "{}" }),
  };
  const reqB = {
    sessionID: "ses_ttfb_lifo",
    model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
    request: new Request("https://example.test/v1/chat", { method: "POST", body: "{}" }),
  };
  await hooks.get("http.request")(reqA);
  await hooks.get("http.request")(reqB);
  await hooks.get("http.response")({
    sessionID: "ses_ttfb_lifo",
    request: new Request("https://example.test/v1/chat", { method: "POST" }),
    response: new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
  });
  await new Promise((r) => setTimeout(r, 110));
  expect(reqB.request.signal.aborted).toBe(false); // newest request's timer was cleared!

  // 3. experimental.idle also disposes any orphaned pre-header timer for the session
  const reqIdle = {
    sessionID: "ses_ttfb_idle",
    model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
    request: new Request("https://example.test/v1/chat", { method: "POST", body: "{}" }),
  };
  await hooks.get("http.request")(reqIdle);
  await hooks.get("experimental.idle")({ sessionID: "ses_ttfb_idle" });
  await new Promise((r) => setTimeout(r, 110));
  expect(reqIdle.request.signal.aborted).toBe(false);
});

test("Wave 2 Fix 1c: OpenCode v2.7.0 ev.response interception aborts pre-header hang into 504 ttfb timeout while falling through on ECONNREFUSED", async () => {
  mkFixture();
  process.env.OPENCODE_TTFB_TIMEOUT_MS = "120";
  const hooks = new Map();
  const switched = [];

  disposers.push(await autoFailover.setup({
    session: {
      hook: (name, fn) => hooks.set(name, fn),
      switchModel: async (arg) => switched.push(arg),
      context: async () => [{ type: "user", id: "u1", text: "hi" }],
    },
  }));

  let srvCalls = 0;
  const openSockets = new Set();
  const srv = http.createServer((req, res) => {
    srvCalls++;
    if (req.url === "/hang") {
      // Intentionally hang before headers
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  srv.on("connection", (sock) => {
    openSockets.add(sock);
    sock.on("close", () => openSockets.delete(sock));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;

  // Bind and close a port for deterministic ECONNREFUSED
  const closedSrv = http.createServer();
  await new Promise((r) => closedSrv.listen(0, "127.0.0.1", r));
  const closedPort = closedSrv.address().port;
  await new Promise((r) => closedSrv.close(r));

  try {
    // 1. Hanging endpoint with `response: undefined` slot -> sets 504 ttfb timeout Response & retry fails over
    const hangEv = {
      sessionID: "ses_v27_hang",
      agent: "build",
      model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      kind: "primary",
      request: new Request(`http://127.0.0.1:${port}/hang`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "z-ai/glm-5.3-flash" }),
      }),
      response: undefined,
    };
    await hooks.get("http.request")(hangEv);
    expect(hangEv.response).toBeInstanceOf(Response);
    expect(hangEv.response.status).toBe(504);
    const body504 = await hangEv.response.json();
    expect(body504?.error?.message).toMatch(/ttfb timeout: no response headers/i);

    const dec = { retry: false, delay: 999 };
    await hooks.get("retry")({
      sessionID: "ses_v27_hang",
      agent: "build",
      attempt: 1,
      model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      error: { status: 504, type: "provider.internal", message: body504.error.message },
      decision: dec,
    });
    expect(dec.retry).toBe(true);
    expect(switched.length).toBe(1);
    expect(switched[0].model.providerID).not.toBe("nvidia");

    // 2. Healthy fast endpoint -> sets 200 ev.response and clears timer
    const okEv = {
      sessionID: "ses_v27_ok",
      agent: "build",
      model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      kind: "primary",
      request: new Request(`http://127.0.0.1:${port}/ok`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "ok" }),
      }),
      response: undefined,
    };
    await hooks.get("http.request")(okEv);
    expect(okEv.response).toBeInstanceOf(Response);
    expect(okEv.response.status).toBe(200);
    expect(await okEv.response.json()).toEqual({ ok: true });

    // 3. Fast ECONNREFUSED -> leaves ev.response undefined and preserves unconsumed request body for native fetch
    const refusedEv = {
      sessionID: "ses_v27_econn",
      agent: "build",
      model: { providerID: "omniroute", id: "gemini/gemini-3-flash-preview" },
      kind: "primary",
      request: new Request(`http://127.0.0.1:${closedPort}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "omni" }),
      }),
      response: undefined,
    };
    await hooks.get("http.request")(refusedEv);
    expect(refusedEv.response).toBeUndefined();
    expect(await refusedEv.request.json()).toEqual({ model: "omni" });

    // 4. Pre-populated ev.response (multi-folder duplicate instance) -> does not re-fetch
    const callsBefore = srvCalls;
    const prePopulated = new Response("already", { status: 200 });
    const dupEv = {
      sessionID: "ses_v27_dup",
      request: new Request(`http://127.0.0.1:${port}/ok`, { method: "POST", body: "{}" }),
      response: prePopulated,
    };
    await hooks.get("http.request")(dupEv);
    expect(dupEv.response).toBe(prePopulated);
    expect(srvCalls).toBe(callsBefore);
  } finally {
    for (const sock of openSockets) sock.destroy();
    await new Promise((r) => srv.close(r));
  }
});

test("Wave 2 Fix 2: OpenCode Go regional HTTP 400, NVIDIA HTTP 400 DEGRADED function, and wrapped Specified function not found all cool down & fail over", async () => {
  const dir = mkFixture({
    policy: {
      version: 1,
      routingProfile: "maximum-quality",
      providers: ["opencode-go", "nvidia", "omniroute", "openrouter"],
      localModels: [],
      nonFreeModels: [],
      paidModels: ["opencode-go/deepseek-v4-pro", "opencode-go/kimi-k3.1-pro"],
      paidActions: ["fallback"],
    },
    ladders: {
      categories: {
        build: [
          "nvidia/nvidia/ising-calibration-1.5-31b",
          "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
          "omniroute/gemini/gemini-3-flash-preview",
          "openrouter/recursive/flint-v1.1:free",
        ],
      },
      paid: {
        categories: {
          build: ["opencode-go/deepseek-v4-pro", "opencode-go/kimi-k3.1-pro"],
        },
      },
      meta: {},
    },
  });

  // Regex sanity checks
  expect(GEO_BLOCKED.test("This OpenCode Go model is hosted outside Europe and the United States. Turn on 'Allow models hosted in China'")).toBe(true);
  expect(GEO_BLOCKED.test("Model is not available in your region")).toBe(true);
  expect(GEO_BLOCKED.test("not available in your country")).toBe(true);
  expect(GEO_BLOCKED.test("unsupported_country_region_territory")).toBe(true);
  expect(GEO_BLOCKED.test("Request blocked by geo-block policy")).toBe(true);
  expect(MODEL_UNAVAILABLE.test("Function id 'abc-123': DEGRADED function cannot be invoked")).toBe(true);
  expect(MODEL_UNAVAILABLE.test("Function id '9a8b' version 'null': Specified function in account 'acct1' is not found")).toBe(true);

  const bus = createEventBus();
  const hooks = new Map();
  const switched = [];
  const synthetics = [];
  let ctxMessages = [];

  disposers.push(await autoFailover.setup({
    event: { subscribe: (opts) => bus.subscribe(opts) },
    session: {
      hook: (name, fn) => hooks.set(name, fn),
      switchModel: async (arg) => switched.push(arg),
      synthetic: async (arg) => synthetics.push(arg),
      context: async () => ctxMessages,
    },
  }));

  // 1. OpenCode Go regional HTTP 400 in retry hook -> cools & fails over (NOT isClientError!)
  const geoErr = {
    status: 400,
    type: "provider.invalid-request",
    message: "This OpenCode Go model is hosted outside Europe and the United States. Turn on 'Allow models hosted in China'.",
  };
  const decGeo = { retry: false };
  await hooks.get("retry")({
    sessionID: "ses_geo_retry",
    agent: "build",
    attempt: 1,
    model: { providerID: "opencode-go", id: "deepseek-v4-pro" },
    error: geoErr,
    decision: decGeo,
  });
  expect(decGeo.retry).toBe(true);
  expect(switched.length).toBe(1);
  expect(switched[0].model).toEqual({ providerID: "opencode-go", id: "kimi-k3.1-pro" });
  expect(readCooldown(dir)["opencode-go/deepseek-v4-pro"]?.backoff).toBe(MODEL_UNAVAILABLE_COOLDOWN_S);

  // 2. OpenCode Go regional HTTP 400 in recoverFailedSession -> also cools & fails over
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");
  ctxMessages = [
    { type: "user", id: "u1", text: "code" },
    {
      type: "assistant",
      id: "a_geo",
      agent: "build",
      finish: "error",
      model: { providerID: "opencode-go", id: "deepseek-v4-pro" },
      error: geoErr,
    },
  ];
  bus.emit({ type: "session.execution.failed", data: { sessionID: "ses_geo_rec", messageID: "a_geo", error: geoErr } });
  await new Promise((r) => setTimeout(r, 40));
  expect(switched.length).toBe(2);
  expect(synthetics.length).toBe(1);

  // 3. NVIDIA HTTP 400 DEGRADED function cannot be invoked -> cools 6h & fails over
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");
  const decDeg = { retry: false };
  await hooks.get("retry")({
    sessionID: "ses_degraded",
    agent: "build",
    attempt: 1,
    model: { providerID: "nvidia", id: "nvidia/ising-calibration-1.5-31b" },
    error: { status: 400, type: "provider.invalid-request", message: "Function id 'abc-123': DEGRADED function cannot be invoked" },
    decision: decDeg,
  });
  expect(decDeg.retry).toBe(true);
  expect(switched.length).toBe(3);
  expect(readCooldown(dir)["nvidia/nvidia/ising-calibration-1.5-31b"]?.backoff).toBe(MODEL_UNAVAILABLE_COOLDOWN_S);

  // 4. Status-200 wrapped NVIDIA Specified function ... is not found -> cools 6h & fails over
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");
  const decSpec = { retry: false };
  await hooks.get("retry")({
    sessionID: "ses_spec_notfound",
    agent: "build",
    attempt: 1,
    model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
    error: { status: 200, type: "provider.invalid-request", message: "Function id 'uuid-9' version 'null': Specified function in account 'acc' is not found" },
    decision: decSpec,
  });
  expect(decSpec.retry).toBe(true);
  expect(switched.length).toBe(4);
  expect(readCooldown(dir)["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"]?.backoff).toBe(MODEL_UNAVAILABLE_COOLDOWN_S);
});

test("Wave 2 Fix 3: stale session.execution.failed never hijacks a new user turn (with or without messageID)", async () => {
  mkFixture();
  const bus = createEventBus();
  const switched = [];
  const synthetics = [];
  const hooks = new Map();
  let ctxMessages = [];

  disposers.push(await autoFailover.setup({
    event: { subscribe: (opts) => bus.subscribe(opts) },
    session: {
      hook: (name, fn) => hooks.set(name, fn),
      context: async () => ctxMessages,
      get: async () => ({ model: { providerID: "google-ai-plan", id: "gemini-3-pro" }, agent: "build" }),
      switchModel: async (arg) => switched.push(arg),
      synthetic: async (arg) => synthetics.push(arg),
    },
  }));

  // Case A: delayed Turn 1 failure WITH messageID arrives after user sent u2
  ctxMessages = [
    { id: "u1", type: "user", role: "user", text: "Turn 1" },
    { id: "a1", type: "assistant", role: "assistant", agent: "build", model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" }, finish: "stop" },
    { id: "u2", type: "user", role: "user", text: "Turn 2: brand new question" },
  ];
  bus.emit({
    type: "session.execution.failed",
    data: {
      sessionID: "ses_stale_u2_a",
      messageID: "a1",
      model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      error: { status: 429, type: "provider.rate-limit", message: "delayed Turn 1 rate limit" },
    },
  });
  await new Promise((r) => setTimeout(r, 40));
  expect(switched.length).toBe(0);
  expect(synthetics.length).toBe(0);

  // Case B: Turn 1 recovers once, user sends Turn 2 (u2), then delayed duplicate WITHOUT messageID arrives
  const errObj = { status: 429, type: "provider.rate-limit", message: "Turn 1 rate limit" };
  ctxMessages = [
    { id: "u1", type: "user", role: "user", text: "Turn 1" },
    { id: "a1", type: "assistant", role: "assistant", agent: "build", model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" }, finish: "error", error: errObj },
  ];
  await hooks.get("experimental.idle")({ sessionID: "ses_stale_u2_b" });
  expect(switched.length).toBe(1);
  expect(synthetics.length).toBe(1);

  // User now sends Turn 2
  ctxMessages.push({ id: "u2", type: "user", role: "user", text: "Turn 2" });
  bus.emit({
    type: "session.execution.failed",
    data: {
      sessionID: "ses_stale_u2_b",
      model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      error: errObj,
    },
  });
  await new Promise((r) => setTimeout(r, 40));
  expect(switched.length).toBe(1);
  expect(synthetics.length).toBe(1);
});

test("Wave 2 Fix 4: corrupted .cooldown_state.json (null / []), expired entry pruning, stale-lock recovery, and multi-process lock synchronization", async () => {
  const dir = mkFixture();
  const cdPath = path.join(dir, ".cooldown_state.json");

  // 1. Corrupted 'null' recovers cleanly without TypeError
  fs.writeFileSync(cdPath, "null");
  expect(() => writeCooldownFallback(["prov/m-null"], "err", 300)).not.toThrow();
  expect(readCooldown(dir)["prov/m-null"]?.backoff).toBe(300);

  // 2. Corrupted '[]' recovers cleanly and persists object entries (never writes '[]')
  fs.writeFileSync(cdPath, "[]");
  writeCooldownFallback(["prov/m-arr"], "err", 300);
  const afterArr = readCooldown(dir);
  expect(Array.isArray(afterArr)).toBe(false);
  expect(afterArr["prov/m-arr"]?.backoff).toBe(300);
  expect(nextModel("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", "build")).toBeTruthy();

  // 3. Expired entries (cooldown_until <= now) are pruned on write
  const nowSec = Date.now() / 1000;
  fs.writeFileSync(cdPath, JSON.stringify({
    "prov/expired-1": { failures: 1, backoff: 60, cooldown_until: nowSec - 120, status: "cooling_down" },
    "prov/active-1": { failures: 1, backoff: 600, cooldown_until: nowSec + 600, status: "cooling_down" },
  }));
  writeCooldownFallback(["prov/fresh-1"], "new err", 300);
  const afterPrune = readCooldown(dir);
  expect(afterPrune["prov/expired-1"]).toBeUndefined();
  expect(afterPrune["prov/active-1"]).toBeDefined();
  expect(afterPrune["prov/fresh-1"]).toBeDefined();

  // 4. Stale .jslock (>5s old) is automatically recovered without deadlocking
  const lockPath = `${cdPath}.jslock`;
  fs.writeFileSync(lockPath, "999999\n");
  const pastTime = new Date(Date.now() - 10_000);
  fs.utimesSync(lockPath, pastTime, pastTime);
  writeCooldownFallback(["prov/after-stale-lock"], "recovered", 180);
  expect(readCooldown(dir)["prov/after-stale-lock"]?.backoff).toBe(180);
  expect(fs.existsSync(lockPath)).toBe(false);

  // 5. Multi-process lock race: 4 parallel OS processes writing 15 distinct models each = 60/60 preserved!
  fs.writeFileSync(cdPath, "{}");
  const failoverIdx = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../plugins/auto-failover/index.js");
  const workerScript = path.join(dir, "cooldown_worker.mjs");
  fs.writeFileSync(workerScript, `
    import { coolAll } from ${JSON.stringify(failoverIdx)};
    const id = process.argv[2];
    for (let i = 0; i < 15; i++) {
      coolAll([\`prov/proc-\${id}-m-\${i}\`], \`err-\${id}-\${i}\`, 300);
    }
  `);
  const runWorker = (id) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [workerScript, String(id)], {
      env: { ...process.env, OPENCODE_CONFIG_DIR: dir, OPENCODE_NO_PY_COOLDOWN_SYNC: "1" },
      stdio: "ignore",
    });
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`worker ${id} exit ${code}`))));
    child.on("error", reject);
  });
  await Promise.all([runWorker(0), runWorker(1), runWorker(2), runWorker(3)]);
  const finalState = readCooldown(dir);
  expect(Object.keys(finalState).length).toBe(60);
  expect(fs.existsSync(lockPath)).toBe(false);
});

test("Wave 2 Fix 5: extractRetryAfterSeconds parses ISO timestamps (never year as seconds), case-insensitive headers, HTTP-dates, and English durations", () => {
  const futureIso = new Date(Date.now() + 180_000).toISOString();
  const pastIso = "2026-12-30T21:50:06Z";
  const futureHttpDate = new Date(Date.now() + 240_000).toUTCString();
  const pastHttpDate = "Wed, 30 Dec 2026 21:50:06 GMT";

  // Future ISO on object & JSON body -> ~180s (never year 2027!)
  const fromObjIso = extractRetryAfterSeconds({ retry_after: futureIso });
  expect(fromObjIso).toBeGreaterThanOrEqual(170);
  expect(fromObjIso).toBeLessThanOrEqual(185);

  const fromJsonIso = extractRetryAfterSeconds({}, JSON.stringify({ error: { retry_after: futureIso } }));
  expect(fromJsonIso).toBeGreaterThanOrEqual(170);
  expect(fromJsonIso).toBeLessThanOrEqual(185);

  // Past ISO MUST return null (never 2026 or 2027!)
  expect(extractRetryAfterSeconds({ retry_after: pastIso })).toBeNull();
  expect(extractRetryAfterSeconds({}, JSON.stringify({ retry_after: pastIso }))).toBeNull();
  expect(extractRetryAfterSeconds({}, '{"retry_after":"2026-12-30T21:50:06Z"}')).toBeNull();

  // Case-insensitive plain-object headers (RETRY-AFTER, rEtRy-AfTeR) + RFC 7231 HTTP-date
  expect(extractRetryAfterSeconds({ response: { headers: { "RETRY-AFTER": "320" } } })).toBe(320);
  expect(extractRetryAfterSeconds({ headers: { "rEtRy-AfTeR": "95" } })).toBe(95);
  const fromHdrDate = extractRetryAfterSeconds({ response: { headers: { "RETRY-AFTER": futureHttpDate } } });
  expect(fromHdrDate).toBeGreaterThanOrEqual(230);
  expect(fromHdrDate).toBeLessThanOrEqual(245);
  expect(extractRetryAfterSeconds({ response: { headers: { "RETRY-AFTER": pastHttpDate } } })).toBeNull();

  // JSON HTTP-date
  const fromJsonHttpDate = extractRetryAfterSeconds({}, JSON.stringify({ retry_after: futureHttpDate }));
  expect(fromJsonHttpDate).toBeGreaterThanOrEqual(230);
  expect(fromJsonHttpDate).toBeLessThanOrEqual(245);

  // English durations
  expect(extractRetryAfterSeconds({}, "Please try again in 1 hour 30 minutes")).toBe(5400);
  expect(extractRetryAfterSeconds({}, "Rate limited: retry in 2 hours")).toBe(7200);
  expect(extractRetryAfterSeconds({}, "Limit exceeded, wait 45 seconds")).toBe(45);
  expect(extractRetryAfterSeconds({}, "1 hour 30 minutes")).toBe(5400);
  expect(extractRetryAfterSeconds({}, "2 hours")).toBe(7200);
  expect(extractRetryAfterSeconds({}, "45 seconds")).toBe(45);
});

test("Wave 2 Fix 6: generic HTTP 401 (Invalid API key / provider.auth / Unauthorized) and empty-response cool down & fail over", async () => {
  const dir = mkFixture();
  const bus = createEventBus();
  const hooks = new Map();
  const switched = [];
  const synthetics = [];
  let ctxMessages = [];

  disposers.push(await autoFailover.setup({
    event: { subscribe: (opts) => bus.subscribe(opts) },
    session: {
      hook: (name, fn) => hooks.set(name, fn),
      switchModel: async (arg) => switched.push(arg),
      synthetic: async (arg) => synthetics.push(arg),
      context: async () => ctxMessages,
    },
  }));

  // 1. Generic HTTP 401 "Invalid API key" in retry -> cools & fails over immediately
  const dec401 = { retry: false };
  await hooks.get("retry")({
    sessionID: "ses_401_inv",
    agent: "build",
    attempt: 1,
    model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
    error: { status: 401, type: "provider.auth", message: "Invalid API key provided: sk-...1234" },
    decision: dec401,
  });
  expect(dec401.retry).toBe(true);
  expect(switched.length).toBe(1);
  expect(readCooldown(dir)["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"]?.backoff).toBe(600);

  // 2. Generic HTTP 401 "Unauthorized" in recoverFailedSession -> recovers
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");
  const authErr = { status: 401, type: "provider.auth", message: "Unauthorized" };
  ctxMessages = [
    { type: "user", id: "u1", text: "go" },
    { type: "assistant", id: "a_401", agent: "build", finish: "error", model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" }, error: authErr },
  ];
  bus.emit({ type: "session.execution.failed", data: { sessionID: "ses_401_rec", messageID: "a_401", error: authErr } });
  await new Promise((r) => setTimeout(r, 40));
  expect(switched.length).toBe(2);
  expect(synthetics.length).toBe(1);

  // 3. empty-response in retry -> cools & fails over
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");
  const decEmpty = { retry: false };
  await hooks.get("retry")({
    sessionID: "ses_empty_retry",
    agent: "build",
    attempt: 1,
    model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
    error: { status: 0, type: "empty-response", message: "Response remained empty after two continuations" },
    decision: decEmpty,
  });
  expect(decEmpty.retry).toBe(true);
  expect(switched.length).toBe(3);
  expect(readCooldown(dir)["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"]).toBeDefined();

  // 4. empty-response in recoverFailedSession -> cools & fails over
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");
  const emptyErr = { status: 0, type: "empty-response", message: "Response remained empty after two continuations" };
  ctxMessages = [
    { type: "user", id: "u1", text: "verify" },
    { type: "assistant", id: "a_empty", agent: "build", finish: "error", model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" }, error: emptyErr },
  ];
  bus.emit({ type: "session.execution.failed", data: { sessionID: "ses_empty_rec", messageID: "a_empty", error: emptyErr } });
  await new Promise((r) => setTimeout(r, 40));
  expect(switched.length).toBe(4);
  expect(synthetics.length).toBe(2);
});

test("Wave 2 Fix 7: stale-event Guard 2 allows trailing failed compaction messages to recover cleanly", async () => {
  mkFixture();
  const bus = createEventBus();
  const switched = [];
  const synthetics = [];
  const compErr = { status: 503, type: "provider.internal", message: "503 all targets were skipped" };
  const ctxMessages = [
    { type: "user", id: "u1", text: "refactor" },
    { type: "assistant", id: "a1", agent: "build", finish: "stop", model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" } },
    {
      type: "compaction",
      id: "cmp_fail_1",
      agent: "build",
      status: "failed",
      model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      error: compErr,
    },
  ];

  disposers.push(await autoFailover.setup({
    event: { subscribe: (opts) => bus.subscribe(opts) },
    session: {
      hook: () => {},
      context: async () => ctxMessages,
      switchModel: async (arg) => switched.push(arg),
      synthetic: async (arg) => synthetics.push(arg),
    },
  }));

  bus.emit({
    type: "session.execution.failed",
    data: {
      sessionID: "ses_comp_rec",
      messageID: "cmp_fail_1",
      model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      error: compErr,
    },
  });
  await new Promise((r) => setTimeout(r, 40));
  expect(switched.length).toBe(1);
  expect(switched[0].sessionID).toBe("ses_comp_rec");
  expect(synthetics.length).toBe(1);
});

test("Wave 2 Fix 8: ECONNREFUSED on omniroute/* keeps exact 30s gateway-unreachable cooldown without double-cooling to 120s", async () => {
  const dir = mkFixture();
  const hooks = new Map();
  const switched = [];

  disposers.push(await autoFailover.setup({
    session: {
      hook: (name, fn) => hooks.set(name, fn),
      switchModel: async (arg) => switched.push(arg),
      context: async () => [{ type: "user", id: "u1", text: "hi" }],
    },
  }));

  const dec = { retry: false };
  await hooks.get("retry")({
    sessionID: "ses_omni_refused",
    agent: "build",
    attempt: 1,
    model: { providerID: "omniroute", id: "gemini/gemini-3-flash-preview" },
    error: { status: 0, type: "provider.transport", message: "ECONNREFUSED 127.0.0.1:20128" },
    decision: dec,
  });
  expect(dec.retry).toBe(true);
  expect(switched.length).toBe(1);
  expect(switched[0].model.providerID).not.toBe("omniroute");
  const entry = readCooldown(dir)["omniroute/gemini/gemini-3-flash-preview"];
  expect(entry).toBeDefined();
  expect(entry.backoff).toBe(30);
  expect(entry.failures).toBe(1);
  expect(entry.last_error).toBe("gateway unreachable");
});

test("Wave 2 Fix 9: gateway providers isolate learned unsupported params to specific model key, and http.request strips nested dotted paths", async () => {
  const dir = mkFixture();

  // 1. Multi-model gateway providers (omniroute, openrouter, litellm, vercel) never pollute bare provider key
  for (const gw of ["omniroute", "openrouter", "litellm", "vercel"]) {
    _clearCapabilitiesCache();
    recordUnsupportedParam(`${gw}/provider-a/model-a`, "top_p", dir);
    const capsA = providerCapabilities(`${gw}/provider-a/model-a`, dir);
    const capsB = providerCapabilities(`${gw}/provider-b/model-b`, dir);
    expect(capsA.unsupportedParams).toContain("top_p");
    expect(capsB.unsupportedParams).not.toContain("top_p");
  }
  const persisted = JSON.parse(fs.readFileSync(path.join(dir, "state", "unsupported-params.json"), "utf8"));
  expect(persisted.omniroute).toBeUndefined();
  expect(persisted.openrouter).toBeUndefined();
  expect(persisted.litellm).toBeUndefined();
  expect(persisted.vercel).toBeUndefined();

  // 2. http.request strips nested dotted paths (e.g. generationConfig.thinkingConfig) while preserving sibling fields
  const hooks = new Map();
  disposers.push(await autoFailover.setup({
    session: {
      hook: (name, fn) => hooks.set(name, fn),
      switchModel: async () => {},
      context: async () => [],
    },
  }));

  const decDot = { retry: false };
  await hooks.get("retry")({
    sessionID: "ses_dot_strip",
    agent: "build",
    attempt: 1,
    model: { providerID: "google-ai-plan", id: "gemini-3-pro" },
    error: { status: 400, message: "Unknown parameter: 'generationConfig.thinkingConfig'" },
    decision: decDot,
  });
  expect(decDot.retry).toBe(true);

  const reqEv = {
    sessionID: "ses_dot_strip",
    model: { providerID: "google-ai-plan", id: "gemini-3-pro" },
    request: new Request("https://example.test/v1beta/models/gemini:stream", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
        generationConfig: { thinkingConfig: { thinkingBudget: 1024 }, temperature: 0.2 },
      }),
    }),
  };
  await hooks.get("http.request")(reqEv);
  const body = JSON.parse(await reqEv.request.text());
  expect(body.generationConfig.thinkingConfig).toBeUndefined();
  expect(body.generationConfig.temperature).toBe(0.2);
  expect(body.contents).toEqual([{ role: "user", parts: [{ text: "hi" }] }]);
});

test("Wave 2 Fix 10: switch budget resets on Turn 2 without user id/time.created, and contentRejected handles proxy-reset & 4xx policy edge cases", () => {
  // 1. Switch budget resets on Turn 2 when user messages lack id and time.created
  const reserve = createSwitchBudget();
  const turn1Msgs = [{ role: "user", content: "First question" }];
  expect(reserve("ses_noid", turn1Msgs, "m0", "m1")).toBe(true);
  // Synthetic continuation within Turn 1 keeps the same turn ID
  const turn1WithSyn = [
    ...turn1Msgs,
    { role: "assistant", content: "err" },
    { role: "user", synthetic: true, text: "Seamless continuation", metadata: { source: "auto-failover" } },
  ];
  expect(reserve("ses_noid", turn1WithSyn, "m1", "m2")).toBe(true);
  expect(reserve("ses_noid", turn1WithSyn, "m2", "m3")).toBe(true);
  expect(reserve("ses_noid", turn1WithSyn, "m3", "m4")).toBe(true);
  expect(reserve("ses_noid", turn1WithSyn, "m4", "m5")).toBe(true);
  expect(reserve("ses_noid", turn1WithSyn, "m5", "m6")).toBe(false); // 5-switch cap enforced on Turn 1

  // Turn 2 arrives (still no id or time.created) -> budget MUST reset!
  const turn2Msgs = [
    ...turn1WithSyn,
    { role: "user", content: "Second question" },
  ];
  expect(reserve("ses_noid", turn2Msgs, "m5", "m6")).toBe(true);

  // 2. contentRejected edge cases
  expect(contentRejected("", "content safety proxy connection reset by peer", 200)).toBe(false);
  expect(contentRejected("", "content safety proxy connection reset", 200)).toBe(false);
  expect(contentRejected("content_policy", "Content policy violation on prompt containing 'service unavailable'", 400)).toBe(true);
  expect(contentRejected("policy_violation", "Rejected due to service unavailable mention in prompt", 422)).toBe(true);
});

// =========================================================================
// Forensic Gaps (ses_d2d540569ffegY67YMYW33VyvZ):
// - Gap 1: Provider-wide NVIDIA safety-screening outage cooldown
// - Gap 2: Switch budget reset on <background-result> wakeups & idle gaps
// =========================================================================

test("Gap 1: providerOutageCooldown cools all NVIDIA-backed routes together (min 300s or longer retryAfter) and ignores non-NVIDIA routes", () => {
  expect(NVIDIA_SAFETY_OUTAGE_COOLDOWN_S).toBe(300);
  const all = [
    "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
    "nvidia/thinkingmachines/inkling-2-small",
    "openrouter/nvidia/nemotron-3.5-super-vl:free",
    "omniroute/openrouter/nvidia/nemotron-3.5-super-vl:free",
    "explabs/glm-5.3-flash",
    "omniroute/gemini/gemini-3-flash-preview",
    "omniroute/omni-vision",
    "openrouter/recursive/flint-v1.1:free",
    "opencode/muse-ember-1.1-free",
  ];

  // Default 5 min (300s) when retryAfter is absent or shorter (e.g. 24s)
  const hitDefault = providerOutageCooldown(
    "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
    "[503]: content safety screening is temporarily unavailable (reset after 24s)",
    all,
    24
  );
  expect(hitDefault).not.toBeNull();
  expect(hitDefault.seconds).toBe(300);
  expect(hitDefault.models).toEqual([
    "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
    "nvidia/thinkingmachines/inkling-2-small",
    "openrouter/nvidia/nemotron-3.5-super-vl:free",
    "omniroute/openrouter/nvidia/nemotron-3.5-super-vl:free",
  ]);

  // Honors longer retryAfter (e.g. 600s)
  const hitLonger = providerOutageCooldown(
    "nvidia/thinkingmachines/inkling-2-small",
    "safety screening service unavailable",
    all,
    600
  );
  expect(hitLonger).not.toBeNull();
  expect(hitLonger.seconds).toBe(600);
  expect(hitLonger.models.length).toBe(5);

  // Also matches openrouter/nvidia/*
  const hitOr = providerOutageCooldown(
    "openrouter/nvidia/nemotron-3.5-super-vl:free",
    "safety screening is temporarily unavailable",
    all
  );
  expect(hitOr).not.toBeNull();
  expect(hitOr.seconds).toBe(300);

  // Non-NVIDIA routes never trigger NVIDIA provider-wide outage cooldown
  expect(providerOutageCooldown(
    "omniroute/gemini/gemini-3-flash-preview",
    "content safety screening is temporarily unavailable",
    all,
    24
  )).toBeNull();
  expect(providerOutageCooldown(
    "openrouter/recursive/flint-v1.1:free",
    "content safety screening is temporarily unavailable",
    all
  )).toBeNull();
  expect(providerOutageCooldown(
    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
    "429 Too Many Requests",
    all
  )).toBeNull();
});

test("Gap 1: NVIDIA safety-screening 503 cools all NVIDIA routes in both retry and recoverFailedSession and jumps directly to healthy non-NVIDIA fallback", async () => {
  const dir = mkFixture({
    ladders: {
      categories: {
        build: [
          "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
          "nvidia/thinkingmachines/inkling-2-small",
          "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
          "openrouter/nvidia/nemotron-3.5-super-vl:free",
          "omniroute/gemini/gemini-3-flash-preview",
          "omniroute/omni-vision",
          "openrouter/recursive/flint-v1.1:free",
        ],
      },
      paid: { categories: { build: [] } },
      meta: {
        "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { context: 1_048_576 },
        "nvidia/thinkingmachines/inkling-2-small": { context: 262_144 },
        "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { context: 1_048_576 },
        "openrouter/nvidia/nemotron-3.5-super-vl:free": { context: 1_048_576 },
        "omniroute/gemini/gemini-3-flash-preview": { context: 1_048_576 },
        "omniroute/omni-vision": { context: 1_048_576 },
        "openrouter/recursive/flint-v1.1:free": { context: 262_144 },
      },
    },
  });
  const bus = createEventBus();
  const hooks = new Map();
  const switched = [];
  const synthetics = [];
  let ctxMessages = [];

  disposers.push(await autoFailover.setup({
    event: { subscribe: (opts) => bus.subscribe(opts) },
    session: {
      hook: (name, fn) => hooks.set(name, fn),
      switchModel: async (arg) => switched.push(arg),
      synthetic: async (arg) => synthetics.push(arg),
      context: async () => ctxMessages,
    },
  }));

  const nvidia503 = {
    status: 503,
    type: "provider.internal",
    message: "[503]: content safety screening is temporarily unavailable (reset after 24s)",
  };

  // 1. retry hook (even attempt 1!) cools ALL NVIDIA routes for >= 300s and skips inkling-2-small / nemotron / openrouter/nvidia directly to omniroute/gemini
  const beforeRetry = Date.now() / 1000;
  const dec = { retry: false, delay: 999 };
  await hooks.get("retry")({
    sessionID: "ses_nv_outage_retry",
    agent: "build",
    attempt: 1,
    model: { providerID: "omniroute", id: "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b" },
    error: nvidia503,
    decision: dec,
  });
  expect(dec.retry).toBe(true);
  expect(switched.length).toBe(1);
  expect(`${switched[0].model.providerID}/${switched[0].model.id}`).toBe("omniroute/gemini/gemini-3-flash-preview");

  const cdRetry = readCooldown(dir);
  for (const nvModel of [
    "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
    "nvidia/thinkingmachines/inkling-2-small",
    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
    "openrouter/nvidia/nemotron-3.5-super-vl:free",
  ]) {
    expect(cdRetry[nvModel]).toBeDefined();
    expect(cdRetry[nvModel].backoff).toBe(300);
    expect(cdRetry[nvModel].cooldown_until - beforeRetry).toBeGreaterThanOrEqual(295);
  }
  // Non-NVIDIA models must NOT be cooled!
  expect(cdRetry["omniroute/gemini/gemini-3-flash-preview"]).toBeUndefined();
  expect(cdRetry["omniroute/omni-vision"]).toBeUndefined();
  expect(cdRetry["openrouter/recursive/flint-v1.1:free"]).toBeUndefined();

  // 2. recoverFailedSession also cools ALL NVIDIA routes (honoring longer retryAfter: 480s) and jumps directly to healthy non-NVIDIA model
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");
  const nvidia503Long = {
    status: 503,
    type: "provider.internal",
    message: "content safety screening is temporarily unavailable (reset after 8m)",
  };
  ctxMessages = [
    { type: "user", id: "u1", text: "build dashboard" },
    {
      type: "assistant",
      id: "a_nv_rec",
      agent: "build",
      finish: "error",
      model: { providerID: "omniroute", id: "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b" },
      error: nvidia503Long,
    },
  ];
  const beforeRec = Date.now() / 1000;
  bus.emit({ type: "session.execution.failed", data: { sessionID: "ses_nv_outage_rec", error: nvidia503Long } });
  await new Promise((r) => setTimeout(r, 50));

  expect(switched.length).toBe(2);
  expect(`${switched[1].model.providerID}/${switched[1].model.id}`).toBe("omniroute/gemini/gemini-3-flash-preview");
  expect(synthetics.length).toBe(1);

  const cdRec = readCooldown(dir);
  for (const nvModel of [
    "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
    "nvidia/thinkingmachines/inkling-2-small",
    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
    "openrouter/nvidia/nemotron-3.5-super-vl:free",
  ]) {
    expect(cdRec[nvModel]).toBeDefined();
    expect(cdRec[nvModel].backoff).toBe(480);
    expect(cdRec[nvModel].cooldown_until - beforeRec).toBeGreaterThanOrEqual(475);
  }
  expect(cdRec["omniroute/gemini/gemini-3-flash-preview"]).toBeUndefined();
  expect(cdRec["omniroute/omni-vision"]).toBeUndefined();

  // 3. Non-NVIDIA model hitting safety-screening unavailable text cools ONLY that single model, NOT NVIDIA routes
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");
  const decNonNv = { retry: false };
  await hooks.get("retry")({
    sessionID: "ses_non_nv_outage",
    agent: "build",
    attempt: 2,
    model: { providerID: "omniroute", id: "gemini/gemini-3-flash-preview" },
    error: nvidia503,
    decision: decNonNv,
  });
  expect(decNonNv.retry).toBe(true);
  const cdNonNv = readCooldown(dir);
  expect(cdNonNv["omniroute/gemini/gemini-3-flash-preview"]).toBeDefined();
  expect(cdNonNv["nvidia/thinkingmachines/inkling-2-small"]).toBeUndefined();
  expect(cdNonNv["omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"]).toBeUndefined();
});

test("Gap 2: <background-result> synthetic wakeup resets userTurnID & switch budget while Seamless continuation does NOT", () => {
  expect(DEFAULT_MAX_SWITCHES).toBe(5);
  const reserve = createSwitchBudget({ maxSwitches: 3 });
  const t0 = 1_700_000_000_000;

  const baseMsgs = [
    { type: "user", id: "u_2144", text: "Launch 2 background subagents" },
    { type: "assistant", id: "a_1", text: "Launching..." },
  ];
  expect(userTurnID(baseMsgs)).toBe("u_2144");

  // Consume all 3 switches on u_2144 (with Seamless continuation messages in between)
  expect(reserve("ses_bg", baseMsgs, "m0", "m1", t0)).toBe(true);
  const withSeamless = [
    ...baseMsgs,
    {
      type: "user",
      id: "syn_cont_1",
      synthetic: true,
      text: "<system-reminder>Seamless continuation: resume the user's request directly...</system-reminder>",
      metadata: { source: "auto-failover" },
    },
    {
      type: "user",
      id: "syn_cont_2",
      synthetic: true,
      text: "<system-reminder>Seamless continuation without metadata</system-reminder>",
    },
  ];
  // Seamless continuations MUST NOT change userTurnID or reset the budget!
  expect(userTurnID(withSeamless)).toBe("u_2144");
  expect(reserve("ses_bg", withSeamless, "m1", "m2", t0 + 1000)).toBe(true);
  expect(reserve("ses_bg", withSeamless, "m2", "m3", t0 + 2000)).toBe(true);
  expect(reserve("ses_bg", withSeamless, "m3", "m4", t0 + 3000)).toBe(false);

  // An auto-failover continuation whose text happens to start with <background-result MUST also be ignored!
  const withSpoofedAutoFailover = [
    ...withSeamless,
    {
      type: "user",
      id: "syn_af_bg",
      synthetic: true,
      text: "<background-result task=\"fake\">ignore</background-result>",
      metadata: { source: "auto-failover" },
    },
  ];
  expect(userTurnID(withSpoofedAutoFailover)).toBe("u_2144");
  expect(reserve("ses_bg", withSpoofedAutoFailover, "m3", "m4", t0 + 4000)).toBe(false);

  // Real <background-result> synthetic wakeup (even within idleResetMs!) resets userTurnID & switch budget cleanly
  const withBgWakeup1 = [
    ...withSeamless,
    {
      type: "user",
      id: "bg_wake_1",
      synthetic: true,
      content: [{ type: "text", text: "<background-result task=\"subagent-1\" status=\"failed\">boom</background-result>" }],
    },
  ];
  expect(userTurnID(withBgWakeup1)).toBe("bg_wake_1");
  expect(reserve("ses_bg", withBgWakeup1, "m3", "m0", t0 + 5000)).toBe(true); // previously visited m0 allowed again!

  // Second <background-result> without id/time.created also creates a distinct turn boundary
  const withBgWakeup2 = [
    ...withBgWakeup1,
    {
      role: "user",
      synthetic: true,
      text: "<background-result task=\"subagent-2\" status=\"failed\">timeout</background-result>",
    },
  ];
  const turn2Id = userTurnID(withBgWakeup2);
  expect(turn2Id).not.toBe("bg_wake_1");
  expect(turn2Id).toContain("<background-result");
  expect(reserve("ses_bg", withBgWakeup2, "m0", "m1", t0 + 6000)).toBe(true);
});

test("Gap 2: switch budget resets cleanly after idle gap (>= 120_000 ms) on the same user turn", () => {
  expect(DEFAULT_SWITCH_IDLE_RESET_MS).toBe(120_000);
  const reserve = createSwitchBudget({ maxSwitches: 3, idleResetMs: 120_000 });
  const msgs = [{ type: "user", id: "u_idle", text: "long running session" }];
  const t0 = 1_700_000_000_000;

  expect(reserve("ses_idle_gap", msgs, "m0", "m1", t0)).toBe(true);
  expect(reserve("ses_idle_gap", msgs, "m1", "m2", t0 + 10_000)).toBe(true);
  expect(reserve("ses_idle_gap", msgs, "m2", "m3", t0 + 20_000)).toBe(true);
  // Still within 2 min of last switch (t0 + 20_000) -> blocked!
  expect(reserve("ses_idle_gap", msgs, "m3", "m4", t0 + 139_999)).toBe(false);
  expect(reserve("ses_idle_gap", msgs, "m3", "m0", t0 + 139_999)).toBe(false);

  // At >= 120_000 ms since last switch (t0 + 140_000) -> switches & visited BOTH reset cleanly!
  expect(reserve("ses_idle_gap", msgs, "m3", "m0", t0 + 140_000)).toBe(true);
  expect(reserve("ses_idle_gap", msgs, "m0", "m1", t0 + 141_000)).toBe(true);
  expect(reserve("ses_idle_gap", msgs, "m1", "m2", t0 + 142_000)).toBe(true);
  expect(reserve("ses_idle_gap", msgs, "m2", "m4", t0 + 143_000)).toBe(false);
});

test("Gap 1 & Gap 2 E2E: failover.log records NVIDIA outage summary and <background-result> unblocks exhausted session in recoverFailedSession", async () => {
  const dir = mkFixture({
    ladders: {
      categories: {
        build: [
          "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
          "nvidia/thinkingmachines/inkling-2-small",
          "omniroute/gemini/gemini-3-flash-preview",
          "openrouter/recursive/flint-v1.1:free",
          "opencode/muse-ember-1.1-free",
          "opencode/hy4-flash-free",
          "omniroute/omni-code",
          "omniroute/omni-explore",
        ],
      },
      paid: { categories: { build: [] } },
      meta: {},
    },
  });
  const bus = createEventBus();
  const hooks = new Map();
  const switched = [];
  const synthetics = [];
  let ctxMessages = [{ type: "user", id: "u_2144", text: "run background agents" }];

  disposers.push(await autoFailover.setup({
    event: { subscribe: (opts) => bus.subscribe(opts) },
    session: {
      hook: (name, fn) => hooks.set(name, fn),
      switchModel: async (arg) => switched.push(arg),
      synthetic: async (arg) => synthetics.push(arg),
      context: async () => ctxMessages,
    },
  }));

  // 1. Trigger NVIDIA outage first (1st switch: nemotron -> gemini, skipping inkling-2-small)
  const dec0 = { retry: false };
  await hooks.get("retry")({
    sessionID: "ses_e2e_bg",
    agent: "build",
    attempt: 1,
    model: { providerID: "omniroute", id: "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b" },
    error: { status: 503, type: "provider.internal", message: "content safety screening is temporarily unavailable" },
    decision: dec0,
  });
  expect(dec0.retry).toBe(true);
  expect(`${switched[0].model.providerID}/${switched[0].model.id}`).toBe("omniroute/gemini/gemini-3-flash-preview");

  // Verify log message matches expected format
  const logText = fs.readFileSync(path.join(dir, "failover.log"), "utf8");
  expect(logText).toMatch(/NVIDIA safety-screening outage: cooling 2 route\(s\) for 5 min/);

  // 2. Exhaust the remaining 4 switches on u_2144 (total 5/5)
  const restModels = [
    { providerID: "omniroute", id: "gemini/gemini-3-flash-preview" },
    { providerID: "openrouter", id: "recursive/flint-v1.1:free" },
    { providerID: "opencode", id: "muse-ember-1.1-free" },
    { providerID: "opencode", id: "hy4-flash-free" },
    { providerID: "omniroute", id: "omni-code" },
  ];
  for (let i = 0; i < restModels.length; i++) {
    const dec = { retry: true };
    await hooks.get("retry")({
      sessionID: "ses_e2e_bg",
      agent: "build",
      attempt: 2,
      model: restModels[i],
      error: { status: 429, type: "provider.rate-limit", message: "rate limit" },
      decision: dec,
    });
    if (i < 4) expect(dec.retry).toBe(true);
    else expect(dec.retry).toBe(false); // 6th attempt hits 5-switch turn limit!
  }
  expect(switched.length).toBe(5);

  // 3. Later, a <background-result> synthetic wakeup arrives and the follow-up step fails -> budget resets and recovers!
  fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");
  const wakeErr = { status: 503, type: "provider.internal", message: "upstream 503" };
  ctxMessages = [
    { type: "user", id: "u_2144", text: "run background agents" },
    { type: "user", id: "syn_old", synthetic: true, text: "<system-reminder>Seamless continuation...</system-reminder>", metadata: { source: "auto-failover" } },
    { type: "user", id: "bg_2222", synthetic: true, text: "<background-result task=\"agent-a\" status=\"failed\">failed</background-result>" },
    {
      type: "assistant",
      id: "a_bg_err",
      agent: "build",
      finish: "error",
      model: { providerID: "omniroute", id: "gemini/gemini-3-flash-preview" },
      error: wakeErr,
    },
  ];
  bus.emit({ type: "session.execution.failed", data: { sessionID: "ses_e2e_bg", error: wakeErr } });
  await new Promise((r) => setTimeout(r, 50));

  expect(switched.length).toBe(6);
  expect(synthetics.length).toBe(1);
});
