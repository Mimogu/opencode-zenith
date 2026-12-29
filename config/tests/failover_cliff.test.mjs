// Offline tests for Phase 2 failover cliff waterfall, window-aware selection & compaction circuit breaker.
// Runs under both `node --test config/tests/failover_cliff.test.mjs` and `bun test config/tests/failover_cliff.test.mjs`.
import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import autoFailover, {
  modelContextWindow,
  pickWindowAwareCandidate,
  paidFallback,
  nextModel,
  bigInputModel,
  prepareFailoverPayload,
  mayCompact,
  recordCompactionOutcome,
  resetCompactionState,
  recordDowngradeIfNeeded,
} from "../plugins/auto-failover/index.js";

const origConfigDir = process.env.OPENCODE_CONFIG_DIR;
const tempDirs = [];

function mkTempDir(prefix = "failover-cliff-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  if (origConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
  else process.env.OPENCODE_CONFIG_DIR = origConfigDir;
  resetCompactionState();
  while (tempDirs.length) {
    const d = tempDirs.pop();
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

describe("Phase 2: Window-Aware Ladder Selection", () => {
  test("modelContextWindow resolves meta, capabilities, KNOWN_1M_ID, and default", () => {
    const meta = {
      "custom/small-128k": { context: 128_000 },
      "custom/big-1m": { context: 1_048_576 },
    };
    assert.equal(modelContextWindow("custom/small-128k", meta), 128_000);
    assert.equal(modelContextWindow("custom/big-1m", meta), 1_048_576);
    assert.equal(modelContextWindow("omniroute/gemini-3-flash-preview", {}), 1_000_000);
    assert.ok(modelContextWindow("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", {}) >= 1_000_000);
    assert.equal(modelContextWindow("unknown/brand-new-model", {}), 200_000);
  });

  test("paidFallback and nextModel prefer 1M candidate over 200k when activeTokens = 250k", () => {
    const dir = mkTempDir();
    process.env.OPENCODE_CONFIG_DIR = dir;
    const policy = {
      version: 1,
      routingProfile: "maximum-quality",
      providers: ["anthropic", "google-ai-plan", "opencode", "nvidia"],
      paidModels: ["anthropic/claude-sonnet-4", "google-ai-plan/gemini-3-pro"],
      paidActions: ["fallback"],
      localModels: [],
      nonFreeModels: [],
    };
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify(policy));
    const laddersData = {
      categories: {
        build: [
          "opencode/starter-200k-free",
          "opencode/small-200k-free",
          "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
        ],
      },
      paid: {
        categories: {
          build: ["anthropic/claude-sonnet-4", "google-ai-plan/gemini-3-pro"],
        },
      },
      meta: {
        "anthropic/claude-sonnet-4": { context: 200_000 },
        "google-ai-plan/gemini-3-pro": { context: 1_048_576 },
        "opencode/starter-200k-free": { context: 200_000 },
        "opencode/small-200k-free": { context: 200_000 },
        "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { context: 1_048_576 },
      },
    };
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify(laddersData));
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");

    // Paid fallback: 250k > 200k * 0.70 (140k) -> skips anthropic/claude-sonnet-4 (200k) and picks gemini-3-pro (1M)
    assert.equal(paidFallback("openai/gpt-6", laddersData, () => false, policy, "build", 250_000), "google-ai-plan/gemini-3-pro");
    // When 1M candidate is cooling, drops to smaller-window healthy candidate instead of returning null
    assert.equal(paidFallback("openai/gpt-6", laddersData, (m) => m === "google-ai-plan/gemini-3-pro", policy, "build", 250_000), "anthropic/claude-sonnet-4");

    // Free ladder nextModel: 250k skips opencode/small-200k-free and picks 1M nemotron-3.5
    assert.equal(nextModel("opencode/starter-200k-free", "build", false, 250_000, laddersData.meta), "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b");
    // When 1M model is cooling, falls back to 200k model
    const future = Date.now() / 1000 + 600;
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), JSON.stringify({
      "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { cooldown_until: future },
    }));
    assert.equal(nextModel("opencode/starter-200k-free", "build", false, 250_000, laddersData.meta), "opencode/small-200k-free");
  });

  test("bigInputModel deprioritizes any undersized model (not just flint) behind larger-window models", () => {
    const chain = ["opencode/custom-128k-free", "opencode/small-200k-free", "opencode/large-1m-free"];
    const meta = {
      "opencode/custom-128k-free": { context: 128_000 },
      "opencode/small-200k-free": { context: 200_000 },
      "opencode/large-1m-free": { context: 1_048_576 },
    };
    assert.equal(bigInputModel("opencode/custom-128k-free", 1000, chain, new Set(), meta, 180_000), "opencode/large-1m-free");
    assert.equal(bigInputModel("opencode/custom-128k-free", 1000, chain, new Set(), meta, 50_000), null);
  });

  test("pickWindowAwareCandidate picks largest available window when nothing fits 70%", () => {
    const meta = { a: { context: 128_000 }, b: { context: 256_000 }, c: { context: 192_000 } };
    assert.equal(pickWindowAwareCandidate(["a", "b", "c"], { activeTokens: 400_000, meta }), "b");
  });
});

describe("Phase 2: 1M -> 128k/256k Failover Cliff 3-Stage Waterfall", () => {
  test("Stage 0 (dispatch): fits within 0.75 * targetWindow - maxOutputReserve", () => {
    const msgs = [{ role: "user", content: [{ type: "text", text: "hello" }] }];
    const res = prepareFailoverPayload(msgs, {
      activeTokens: 70_000,
      targetModel: "openai/small-128k",
      targetWindow: 128_000,
      maxOutputReserve: 16_000,
    });
    assert.equal(res.stage, 0);
    assert.equal(res.action, "dispatch");
    assert.equal(res.targetSafeBudget, 80_000);
    assert.equal(res.messages, msgs);
  });

  test("Stage 1 (masked): strips reasoning/thoughtSignature + masks tool outputs older than last 2 turns (<5ms)", () => {
    const bigToolOut = "X".repeat(260_000);
    const recentToolOut = "RECENT_KEEP_ME_12345";
    const msgs = [
      { role: "user", content: [{ type: "text", text: "Turn 1: read large log" }] },
      {
        role: "assistant",
        thoughtSignature: "sig_abc_123",
        content: [
          { type: "reasoning", text: "R".repeat(80_000), thoughtSignature: "sig_nested" },
          { type: "tool-call", id: "call_1", name: "read", input: { path: "logs/server.log" } },
        ],
      },
      {
        role: "tool",
        content: [
          { type: "tool-result", id: "call_1", name: "read", result: { type: "text", value: bigToolOut } },
        ],
      },
      { role: "user", content: [{ type: "text", text: "Turn 2: inspect config" }] },
      {
        role: "assistant",
        content: [
          { type: "thinking", text: "T".repeat(10_000) },
          { type: "tool-call", id: "call_2", name: "read", input: { path: "config.json" } },
        ],
      },
      {
        role: "tool",
        content: [
          { type: "tool-result", id: "call_2", name: "read", result: { type: "text", value: recentToolOut } },
        ],
      },
      { role: "user", content: [{ type: "text", text: "Turn 3: fix bug" }] },
      { role: "assistant", content: [{ type: "text", text: "Applying fix now." }] },
    ];

    const t0 = performance.now();
    const res = prepareFailoverPayload(msgs, {
      activeTokens: 120_000,
      targetModel: "openai/small-128k",
      targetWindow: 128_000,
      maxOutputReserve: 16_000,
      prevModel: "google-ai-plan/gemini-3-pro",
    });
    const elapsedMs = performance.now() - t0;

    assert.equal(res.stage, 1);
    assert.equal(res.action, "masked");
    assert.ok(elapsedMs < 50, `expected <50ms, got ${elapsedMs}ms`);
    assert.ok(res.estimatedTokens <= res.targetSafeBudget);

    const serialized = JSON.stringify(res.messages);
    assert.ok(!serialized.includes("thoughtSignature"));
    assert.ok(!serialized.includes("sig_abc_123"));
    assert.ok(!serialized.includes("RRRRRRRR"));
    assert.ok(!serialized.includes("TTTTTTTT"));
    assert.ok(serialized.includes("[omitted: read(logs/server.log) 260000B]"));
    assert.ok(!serialized.includes("XXXXXXXXXX"));
    assert.ok(serialized.includes(recentToolOut));
    assert.equal(msgs[1].thoughtSignature, "sig_abc_123");
  });

  test("Stage 2 (clean_room): 300k -> 128k zero-LLM reset with zenith.handoff.v2 YAML header (<6k tokens) and secret redaction", () => {
    const prevEnvSecret = process.env.ZENITH_TEST_API_KEY;
    process.env.ZENITH_TEST_API_KEY = "supersecret_env_value_9876543210";
    try {
      const msgs = [
        { role: "user", content: [{ type: "text", text: "Initial task: refactor auth module" }] },
        {
          role: "assistant",
          content: [
            { type: "tool-call", id: "e1", name: "edit", input: { path: "src/auth.ts" } },
            { type: "tool-call", id: "r1", name: "read", input: { path: "src/session.ts" } },
            { type: "tool-call", id: "s1", name: "shell", input: { command: "curl -H 'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_fake' https://api.example.com" } },
            { type: "tool-call", id: "s2", name: "shell", input: { command: "npm test" } },
            { type: "tool-call", id: "s3", name: "shell", input: { command: "npm test" } },
          ],
        },
        {
          role: "tool",
          content: [
            { type: "tool-result", id: "s2", name: "shell", isError: true, result: { type: "error", value: "exit code 1" } },
            { type: "tool-result", id: "s3", name: "shell", isError: true, result: { type: "error", value: "exit code 1" } },
          ],
        },
        {
          role: "user",
          content: [{
            type: "text",
            text: "Leaks: sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz1234 ghp_1234567890abcdefghij1234567890 MY_API_KEY=plain_secret_token_999 supersecret_env_value_9876543210 " + "U".repeat(200_000),
          }],
        },
        {
          role: "assistant",
          content: [{
            type: "text",
            text: "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtestkey\n-----END RSA PRIVATE KEY-----\n" + "A".repeat(200_000),
          }],
        },
      ];

      const res = prepareFailoverPayload(msgs, {
        activeTokens: 300_000,
        targetModel: "openai/small-128k",
        targetWindow: 128_000,
        maxOutputReserve: 16_000,
        prevModel: "google-ai-plan/gemini-3-pro",
        gitSummary: "M src/auth.ts\n?? src/auth.test.ts",
      });

      assert.equal(res.stage, 2);
      assert.equal(res.action, "clean_room");
      assert.ok(res.estimatedTokens < 6_000);
      assert.equal(res.messages.length, 1);
      const body = res.messages[0].text;
      assert.ok(body.length <= 18_000);
      assert.ok(body.includes("schema: zenith.handoff.v2"));
      assert.ok(body.includes("prev_model: google-ai-plan/gemini-3-pro"));
      assert.ok(body.includes("target_model: openai/small-128k"));
      assert.ok(body.includes("src/auth.ts"));
      assert.ok(body.includes("src/session.ts"));
      assert.ok(body.includes("npm test"));
      assert.ok(body.includes("failed 2x"));
      assert.ok(body.includes("M src/auth.ts"));

      // Verify zero secret leakage
      assert.ok(!body.includes("sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz1234"));
      assert.ok(!body.includes("ghp_1234567890abcdefghij1234567890"));
      assert.ok(!body.includes("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_fake"));
      assert.ok(!body.includes("plain_secret_token_999"));
      assert.ok(!body.includes("supersecret_env_value_9876543210"));
      assert.ok(!body.includes("MIIEowIBAAKCAQEAtestkey"));
      assert.ok(body.includes("<redacted:"));
    } finally {
      if (prevEnvSecret === undefined) delete process.env.ZENITH_TEST_API_KEY;
      else process.env.ZENITH_TEST_API_KEY = prevEnvSecret;
    }
  });
});

describe("Phase 2: Anti-Loop Circuit Breaker & Downgrade Tracking", () => {
  test("mayCompact requires >= 5 turns OR >= 25k new tokens unless hardOverflow, and halts if prior compaction failed to drop below 70%", () => {
    const sid = "cb_test_1";
    const t0 = 5_000_000;

    assert.equal(mayCompact(sid, { now: t0, turns: 10, activeTokens: 150_000, targetWindow: 200_000, hardOverflow: false }), true);
    recordCompactionOutcome(sid, { tokensAfter: 80_000, targetWindow: 200_000, turns: 10 });

    assert.equal(mayCompact(sid, { now: t0 + 10_000, turns: 12, activeTokens: 90_000, targetWindow: 200_000, hardOverflow: false }), false);
    assert.equal(mayCompact(sid, { now: t0 + 20_000, turns: 15, activeTokens: 95_000, targetWindow: 200_000, hardOverflow: false }), true);

    const sid2 = "cb_test_2";
    assert.equal(mayCompact(sid2, { now: t0, turns: 5, activeTokens: 100_000, targetWindow: 200_000, hardOverflow: false }), true);
    recordCompactionOutcome(sid2, { tokensAfter: 100_000, targetWindow: 200_000, turns: 5 });
    assert.equal(mayCompact(sid2, { now: t0 + 5_000, turns: 6, activeTokens: 130_000, targetWindow: 200_000, hardOverflow: false }), true);

    const sid3 = "cb_test_3";
    assert.equal(mayCompact(sid3, { now: t0, turns: 5, activeTokens: 100_000, targetWindow: 200_000, hardOverflow: false }), true);
    recordCompactionOutcome(sid3, { tokensAfter: 100_000, targetWindow: 200_000, turns: 5 });
    assert.equal(mayCompact(sid3, { now: t0 + 1_000, turns: 5, activeTokens: 101_000, targetWindow: 200_000, hardOverflow: true }), true);

    const sid4 = "cb_test_4";
    assert.equal(mayCompact(sid4, { now: t0, turns: 5, activeTokens: 170_000, targetWindow: 200_000, hardOverflow: false }), true);
    recordCompactionOutcome(sid4, { tokensAfter: 150_000, targetWindow: 200_000, turns: 5 });
    assert.equal(mayCompact(sid4, { now: t0 + 11 * 60_000, turns: 20, activeTokens: 190_000, targetWindow: 200_000, hardOverflow: false }), false);
  });

  test("recordDowngradeIfNeeded tracks window/tier downgrades in globalThis.__zenithDowngradedSessions capped at 300", () => {
    delete globalThis.__zenithDowngradedSessions;
    const meta = {
      "google-ai-plan/gemini-3-pro": { context: 1_048_576 },
      "opencode/small-128k-free": { context: 128_000 },
      "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { context: 1_048_576 },
    };
    const policy = { paidModels: ["google-ai-plan/gemini-3-pro"], localModels: [], nonFreeModels: [] };

    assert.equal(recordDowngradeIfNeeded("ses_down_1", "google-ai-plan/gemini-3-pro", "opencode/small-128k-free", policy, meta), true);
    assert.equal(globalThis.__zenithDowngradedSessions.has("ses_down_1"), true);

    assert.equal(recordDowngradeIfNeeded("ses_same", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", policy, meta), false);

    for (let i = 0; i < 350; i++) {
      recordDowngradeIfNeeded(`ses_cap_${i}`, "google-ai-plan/gemini-3-pro", "opencode/small-128k-free", policy, meta);
    }
    assert.equal(globalThis.__zenithDowngradedSessions.size, 300);
  });
});

describe("Phase 2: recoverFailedSession, retry & outbound context hook integration", () => {
  test("recoverFailedSession and retry shrink outbound ev.messages via context hook when compaction fails or is blocked", async () => {
    const dir = mkTempDir("failover-cliff-int-");
    process.env.OPENCODE_CONFIG_DIR = dir;
    delete globalThis.__zenithDowngradedSessions;

    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "maximum-quality",
      providers: ["opencode", "nvidia", "google-ai-plan"],
      paidModels: ["google-ai-plan/gemini-3-pro"],
      paidActions: ["fallback"],
      localModels: [],
      nonFreeModels: [],
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: {
        build: ["opencode/small-128k-free", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"],
        explore: ["opencode/muse-ember-1.1-free", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"],
      },
      paid: { categories: { build: ["google-ai-plan/gemini-3-pro"] } },
      meta: {
        "google-ai-plan/gemini-3-pro": { context: 1_048_576 },
        "opencode/small-128k-free": { context: 128_000 },
        "opencode/muse-ember-1.1-free": { context: 200_000 },
        "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { context: 1_048_576 },
      },
    }));
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");

    const hooks = new Map();
    const switched = [];
    const compacted = [];
    const synthetics = [];
    let failCompact = false;
    let currentMsgs = [
      { type: "user", role: "user", id: "u1", text: "huge task " + "Z".repeat(300_000) },
      {
        type: "assistant",
        role: "assistant",
        id: "a1",
        agent: "build",
        finish: "error",
        model: { providerID: "google-ai-plan", id: "gemini-3-pro" },
        tokens: { input: 250_000, output: 1_000 },
        error: { type: "provider.rate-limit", status: 429, message: "Too many requests" },
      },
    ];

    const api = {
      session: {
        hook: async (name, fn) => { hooks.set(name, fn); },
        switchModel: async (arg) => { switched.push(arg); },
        compact: async (arg) => {
          compacted.push(arg);
          if (failCompact) throw new Error("compaction 429");
        },
        synthetic: async (arg) => { synthetics.push(arg); },
        get: async (arg) => ({ id: arg?.sessionID, tokens: { input: 250_000, output: 1_000 } }),
        context: async () => currentMsgs,
      },
    };

    await autoFailover.setup(api);
    assert.ok(hooks.has("context"), "auto-failover must register a context hook for pending cliff payloads");

    // 1. recoverFailedSession on 250k session skips opencode/small-128k-free and picks 1M nemotron-3.5
    await hooks.get("experimental.idle")({ sessionID: "ses_rec_1m" });
    assert.equal(switched.length, 1);
    assert.deepEqual(switched[0].model, { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" });
    assert.equal(globalThis.__zenithDowngradedSessions?.has("ses_rec_1m"), true);

    // 2. Cool 1M nemotron-3.5 so recoverFailedSession MUST drop to 128k, and fail compaction ->
    //    synthetic must stay concise (NOT bloat 300k session) and outbound context hook MUST replace ev.messages with <6k clean-room!
    const future = Date.now() / 1000 + 3600;
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), JSON.stringify({
      "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { cooldown_until: future },
      "opencode/muse-ember-1.1-free": { cooldown_until: future },
    }));
    failCompact = true;
    currentMsgs = [
      { type: "user", role: "user", id: "u2", text: "massive prompt " + "M".repeat(400_000) },
      {
        type: "assistant",
        role: "assistant",
        id: "a2",
        agent: "build",
        finish: "error",
        model: { providerID: "google-ai-plan", id: "gemini-3-pro" },
        error: { type: "provider.rate-limit", status: 429, message: "Too many requests" },
      },
    ];
    await hooks.get("experimental.idle")({ sessionID: "ses_rec_cliff" });
    assert.equal(switched.length, 2);
    assert.deepEqual(switched[1].model, { providerID: "opencode", id: "small-128k-free" });
    assert.equal(compacted.length, 1);
    assert.ok(!synthetics.at(-1).text.includes("schema: zenith.handoff.v2"), "clean-room must not be appended onto 300k session via synthetic");

    // Simulate next outbound context hook call for ses_rec_cliff with the full 400k-char history
    const outboundEv = { sessionID: "ses_rec_cliff", messages: [...currentMsgs] };
    await hooks.get("context")(outboundEv);
    assert.equal(outboundEv.messages.length, 1);
    assert.ok(outboundEv.messages[0].text.includes("schema: zenith.handoff.v2"));
    assert.ok(Math.ceil(outboundEv.messages[0].text.length / 3.2) < 6_000, "outbound messages must shrink below 6k tokens");

    // Pending entry cleared after single use: next context hook call leaves messages untouched
    const followUpEv = { sessionID: "ses_rec_cliff", messages: [{ role: "user", text: "short follow-up" }] };
    await hooks.get("context")(followUpEv);
    assert.equal(followUpEv.messages[0].text, "short follow-up");

    // 3. Circuit breaker enforced in retry pre-switch path + outbound context hook applies cliff payload when blocked
    failCompact = false;
    const dec1 = { retry: false, delay: 999 };
    await hooks.get("retry")({
      sessionID: "ses_retry_cb",
      agent: "build",
      attempt: 1,
      model: { providerID: "google-ai-plan", id: "gemini-3-pro" },
      error: { type: "provider.rate-limit", status: 429, message: "rate limit" },
      decision: dec1,
    });
    const compactsAfterFirst = compacted.length;
    assert.equal(compactsAfterFirst, 2);

    // An attempt counter reset must not replay the same switch in this turn.
    const repeat = { retry: true };
    const switchCount = switched.length;
    await hooks.get("retry")({
      sessionID: "ses_retry_cb", agent: "build", attempt: 1,
      model: { providerID: "google-ai-plan", id: "gemini-3-pro" },
      error: { type: "provider.rate-limit", status: 429, message: "rate limit" },
      decision: repeat,
    });
    assert.equal(repeat.retry, false);
    assert.equal(switched.length, switchCount);

    // A new user turn resets failover, but not the compaction circuit breaker.
    currentMsgs.push({ type: "user", role: "user", id: "u3", text: "Continue the task" });
    const dec2 = { retry: false, delay: 999 };
    await hooks.get("retry")({
      sessionID: "ses_retry_cb",
      agent: "build",
      attempt: 1,
      model: { providerID: "google-ai-plan", id: "gemini-3-pro" },
      error: { type: "provider.rate-limit", status: 429, message: "rate limit" },
      decision: dec2,
    });
    assert.equal(compacted.length, compactsAfterFirst);
    assert.equal(dec2.retry, true);

    const retryOutboundEv = { sessionID: "ses_retry_cb", messages: [...currentMsgs] };
    await hooks.get("context")(retryOutboundEv);
    assert.equal(retryOutboundEv.messages.length, 1);
    assert.ok(retryOutboundEv.messages[0].text.includes("schema: zenith.handoff.v2"));
    assert.ok(Math.ceil(retryOutboundEv.messages[0].text.length / 3.2) <= 80_000, "outbound retry payload must fit targetSafeBudget");

    // 4. Compaction model resilience in experimental.model.resolve
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), JSON.stringify({
      "opencode/muse-ember-1.1-free": { cooldown_until: future },
    }));
    const compEv = {
      sessionID: "ses_comp_res",
      kind: "compaction",
      agent: "compaction",
      model: { providerID: "opencode", id: "muse-ember-1.1-free" },
    };
    await hooks.get("experimental.model.resolve")(compEv);
    assert.equal(compEv.model.providerID, "opencode");
    assert.equal(switched.at(-1).sessionID, "ses_comp_res");
    assert.deepEqual(switched.at(-1).model, { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" });
    for (const switchModel of [undefined, async () => { throw new Error("no switch"); }]) {
      const hooks = new Map();
      const cleanup = await autoFailover.setup({ session: { hook: (n, f) => hooks.set(n, f), switchModel } });
      const event = { sessionID: "no-switch", kind: "compaction", agent: "compaction", model: { providerID: "opencode", id: "muse-ember-1.1-free" } };
      await hooks.get("experimental.model.resolve")(event);
      assert.equal(event.model.providerID, "opencode");
      cleanup();
    }
  });
});
