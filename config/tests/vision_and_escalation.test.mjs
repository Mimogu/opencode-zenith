// bun test --timeout 15000 config/tests/vision_and_escalation.test.mjs
// Regression tests for forensic findings from session ses_4c3b97e0db7e394824efe5061:
//   - Bug 3: verify-claims / strong-model downward escalation from paid frontier to free/omniroute
//            & stale hours-old __zenithDowngradedSessions forcing reviews on clean paid turns
//   - Bug 4: Vision pipeline pinning stale/401 model via --model, missing negative failure cache TTL,
//            and bin/see resilience against 401/5xx/hung OmniRoute
//   - Bug 7: Prompt-cache divergence from retroactive linkcheck mutations & cross-turn progress leaks
import { describe, test, expect, afterEach } from "bun:test";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  strongModel,
  isPaidFrontierStrong,
  _clearStrongCache,
} from "../plugins/context-engine/strong-model.mjs";
import verifyClaimsPlugin, {
  shouldSkipReview,
  isRecoveredPaidTurn,
  canEscalateTo,
  check,
  needsReview,
} from "../plugins/verify-claims/index.js";
import { Vision, DEFAULT_FAILURE_TTL_MS } from "../plugins/context-engine/vision.mjs";
import { hasVisionTranscript } from "../plugins/context-engine/media.mjs";
import contextEngine, { _sharedForTest } from "../plugins/context-engine/index.js";
import { observeRequest, _observedForTest } from "../plugins/context-engine/cache-diagnostics.mjs";

const CFG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SEE_BIN = path.join(CFG_DIR, "bin", "see");
const tmpDirs = [];

function mkTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  _clearStrongCache();
  while (tmpDirs.length) {
    const d = tmpDirs.pop();
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

// ============================================================================
// Bug 3: Tier-aware strongModel() + verify-claims anti-downgrade & recovery
// ============================================================================

describe("Bug 3: strong-model.mjs tier-aware ranking & anti-downgrade guard", () => {
  test("paid frontier strong models ALWAYS outrank free omniroute reviewer-ranking routes", () => {
    const dir = mkTmp("bug3-tier-");
    const prevDb = process.env.OPENCODE_DB_PATH;
    process.env.OPENCODE_DB_PATH = path.join(dir, "empty.db");
    try {
      fs.mkdirSync(path.join(dir, "state"), { recursive: true });
      fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({
        providers: {
          omniroute: {
            models: {
              "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { name: "Nemotron VL" },
              "omni-review": { name: "Omni Review" },
            },
          },
        },
      }));
      fs.writeFileSync(path.join(dir, "state", "reviewer-ranking.json"), JSON.stringify({
        at: new Date().toISOString(),
        ranking: [
          { model: "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", score: 0.99 },
          { model: "omniroute/omni-review", score: 0.95 },
        ],
      }));
      fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
        paid: {
          categories: {
            build: ["anthropic/claude-opus-5.5", "openai/gpt-6.3-astra"],
          },
        },
      }));
      fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
        version: 1,
        routingProfile: "maximum-quality",
        providers: ["omniroute", "anthropic", "openai"],
        localModels: [],
        paidModels: ["anthropic/claude-opus-5.5", "openai/gpt-6.3-astra"],
        paidActions: ["subagent", "fallback"],
        strongModels: [],
        weakModels: [],
      }));

      _clearStrongCache();
      // Even though omniroute/nvidia/... was inserted FIRST in primary from reviewer-ranking,
      // healthy paid frontier model (tier 0) MUST beat free omniroute route (tier 2).
      const fromFree = strongModel("opencode/muse-ember-1.1-free", { cool: new Set(), configDir: dir });
      expect(["anthropic/claude-opus-5.5", "openai/gpt-6.3-astra"]).toContain(fromFree);

      // Escalating from openai/gpt-6.3-astra picks peer paid frontier anthropic/claude-opus-5.5,
      // NEVER omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b.
      const fromAstra = strongModel("openai/gpt-6.3-astra", { cool: new Set(), configDir: dir });
      expect(fromAstra).toBe("anthropic/claude-opus-5.5");

      // Variant suffix (#high) must not return the exact same base model.
      const fromAstraHigh = strongModel("openai/gpt-6.3-astra#high", { cool: new Set(), configDir: dir });
      expect(fromAstraHigh).toBe("anthropic/claude-opus-5.5");
    } finally {
      if (prevDb === undefined) delete process.env.OPENCODE_DB_PATH;
      else process.env.OPENCODE_DB_PATH = prevDb;
    }
  });

  test("strongModel never downgrades a paid frontier model to free/omniroute unless freeOnly:true is requested", () => {
    const dir = mkTmp("bug3-nodowngrade-");
    const prevDb = process.env.OPENCODE_DB_PATH;
    process.env.OPENCODE_DB_PATH = path.join(dir, "empty.db");
    try {
      fs.mkdirSync(path.join(dir, "state"), { recursive: true });
      fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({
        providers: {
          omniroute: {
            models: {
              "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { name: "Broken Free Route" },
              "omni-review": { name: "Omni Review" },
            },
          },
          nvidia: {
            settings: { baseURL: "https://integrate.api.nvidia.com/v1" },
            env: ["NVIDIA_API_KEY"],
            models: {
              "nvidia/nemotron-3.5-super-vl-120b-a12b": { name: "Direct NIM" },
            },
          },
        },
      }));
      fs.writeFileSync(path.join(dir, "state", "reviewer-ranking.json"), JSON.stringify({
        at: new Date().toISOString(),
        ranking: [
          { model: "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", score: 0.95 },
          { model: "nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b", score: 0.9 },
        ],
      }));
      fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
        version: 1,
        routingProfile: "subscription-saver",
        providers: ["omniroute", "nvidia", "openai"],
        localModels: [],
        paidModels: [],
        paidActions: [],
        strongModels: [],
        weakModels: [],
      }));

      _clearStrongCache();
      expect(isPaidFrontierStrong("openai/gpt-6.3-astra")).toBe(true);
      expect(isPaidFrontierStrong("google-ai-plan/gemini-3-flash")).toBe(false);
      expect(isPaidFrontierStrong("omniroute/omni-review")).toBe(false);

      // Exact ses_4c3b97e0db7e394824efe5061 scenario: no paid fallback allowed -> MUST return null, NOT omniroute!
      expect(strongModel("openai/gpt-6.3-astra", { avoidCooling: true, cool: new Set(), configDir: dir })).toBeNull();
      expect(strongModel("openai/gpt-6.3-astra", { avoidCooling: false, cool: new Set(), configDir: dir })).toBeNull();

      // Intentional auto-failover with explicit `freeOnly: true` STILL works and returns best free fallback!
      const failoverPick = strongModel("openai/gpt-6.3-astra", {
        avoidCooling: true,
        freeOnly: true,
        cool: new Set(),
        configDir: dir,
      });
      expect(failoverPick).toBe("omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b");

      // Escalating from weak paid tier (flash) still finds a candidate when allowed
      const fromFlash = strongModel("google-ai-plan/gemini-3-flash", {
        avoidCooling: true,
        cool: new Set(),
        configDir: dir,
      });
      expect(fromFlash).toBe("omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b");
    } finally {
      if (prevDb === undefined) delete process.env.OPENCODE_DB_PATH;
      else process.env.OPENCODE_DB_PATH = prevDb;
    }
  });
});

describe("Bug 3: verify-claims stale downgrade recovery & ESCALATE_AT anti-downgrade guard", () => {
  const T0 = 1_800_000_000_000;
  const userMsg = (id, text, created) => ({ type: "user", id, text, time: { created } });
  const asstMsg = (text, model, tools = []) => ({
    type: "assistant",
    agent: "build",
    model,
    content: [...tools, { type: "text", text }],
  });
  const readShell = {
    type: "tool",
    name: "shell",
    state: { status: "completed", input: { command: "cat app.js" }, metadata: { exit: 0 } },
  };
  const policy = {
    version: 1,
    routingProfile: "subscription-saver",
    providers: ["opencode", "omniroute", "openai", "anthropic"],
    localModels: [],
    nonFreeModels: [],
    paidModels: ["openai/gpt-6.3-astra", "anthropic/claude-opus-5.5"],
    paidActions: [],
    strongModels: [],
    weakModels: [],
  };

  test("stale __zenithDowngradedSessions from an earlier turn does not force review on a clean paid frontier turn", () => {
    const prev = globalThis.__zenithDowngradedSessions;
    try {
      globalThis.__zenithDowngradedSessions = new Set(["ses_recovered"]);
      const multiTurnClean = [
        userMsg("u1", "first task", T0),
        asstMsg("Done on free fallback.", { providerID: "opencode", id: "muse-ember-1.1-free" }),
        userMsg("u2", "fix the auth bug", T0 + 10_800_000),
        asstMsg("Fixed it.", { providerID: "openai", id: "gpt-6.3-astra" }, [readShell]),
      ];
      const turn2 = multiTurnClean.slice(2);
      expect(isRecoveredPaidTurn(multiTurnClean, turn2, policy)).toBe(true);
      expect(shouldSkipReview("openai/gpt-6.3-astra", "ses_recovered", policy, { messages: multiTurnClean, turn: turn2 })).toBe(true);
      expect(check(multiTurnClean, { sessionID: "ses_recovered" })).toBeNull();
      expect(needsReview(turn2, { sessionID: "ses_recovered", messages: multiTurnClean })).toBe(false);

      // If Turn 2 ITSELF used a downgraded model before switching back, it MUST still be reviewed!
      const multiTurnMixed = [
        userMsg("u1", "first task", T0),
        asstMsg("Ok.", { providerID: "openai", id: "gpt-6.3-astra" }),
        userMsg("u2", "fix the auth bug", T0 + 10_800_000),
        asstMsg("Trying free.", { providerID: "opencode", id: "muse-ember-1.1-free" }, [readShell]),
        asstMsg("Fixed it.", { providerID: "openai", id: "gpt-6.3-astra" }),
      ];
      const mixedTurn2 = multiTurnMixed.slice(2);
      expect(isRecoveredPaidTurn(multiTurnMixed, mixedTurn2, policy)).toBe(false);
      expect(shouldSkipReview("openai/gpt-6.3-astra", "ses_recovered", policy, { messages: multiTurnMixed, turn: mixedTurn2 })).toBe(false);
    } finally {
      if (prev === undefined) delete globalThis.__zenithDowngradedSessions;
      else globalThis.__zenithDowngradedSessions = prev;
    }
  });

  test("canEscalateTo blocks downward escalation from paid frontier to free/omniroute/flash", () => {
    expect(canEscalateTo("openai/gpt-6.3-astra", "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", policy)).toBe(false);
    expect(canEscalateTo("openai/gpt-6.3-astra", "opencode/muse-ember-1.1-free", policy)).toBe(false);
    expect(canEscalateTo("openai/gpt-6.3-astra", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", policy)).toBe(false);
    expect(canEscalateTo("openai/gpt-6.3-astra", "google-ai-plan/gemini-3-flash", policy)).toBe(false);
    expect(canEscalateTo("openai/gpt-6.3-astra", "anthropic/claude-opus-5.5", policy)).toBe(true);
    expect(canEscalateTo("opencode/muse-ember-1.1-free", "omniroute/omni-review", policy)).toBe(true);
  });

  test("verify-claims experimental.idle hook never escalates openai/gpt-6.3-astra down to omniroute or free ladder on round 2", async () => {
    const dir = mkTmp("bug3-hook-");
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({
      providers: {
        omniroute: {
          models: {
            "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { name: "Broken Free Route" },
          },
        },
      },
    }));
    fs.writeFileSync(path.join(dir, "state", "reviewer-ranking.json"), JSON.stringify({
      at: new Date().toISOString(),
      ranking: [{ model: "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", score: 0.99 }],
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: { build: ["opencode/muse-ember-1.1-free", "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"] },
    }));
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "subscription-saver",
      providers: ["opencode", "omniroute", "openai"],
      localModels: [],
      paidModels: [],
      paidActions: [],
      strongModels: [],
      weakModels: [],
    }));

    const saved = {
      cfgDir: process.env.OPENCODE_CONFIG_DIR,
      dbPath: process.env.OPENCODE_DB_PATH,
      noOut: process.env.OPENCODE_NO_OUTCOME_REVIEW,
      noDoc: process.env.OPENCODE_NO_DOC_AUDIT,
      downgraded: globalThis.__zenithDowngradedSessions,
    };
    process.env.OPENCODE_CONFIG_DIR = dir;
    process.env.OPENCODE_DB_PATH = path.join(dir, "empty.db");
    process.env.OPENCODE_NO_OUTCOME_REVIEW = "1";
    process.env.OPENCODE_NO_DOC_AUDIT = "1";
    globalThis.__zenithDowngradedSessions = new Set(["ses_paid_esc", "ses_paid_rec"]);

    try {
      const hooks = {};
      const switches = [];
      const nudges = [];
      const singleTurnDowngraded = [
        userMsg("u1", "fix the config", T0),
        asstMsg("Fixed: edited `/tmp/nonexistent-test-path.conf`.", { providerID: "openai", id: "gpt-6.3-astra" }, [readShell]),
      ];
      const recoveredMultiTurn = [
        userMsg("u1", "earlier downgraded task", T0),
        asstMsg("Done.", { providerID: "opencode", id: "muse-ember-1.1-free" }),
        userMsg("u2", "fix the config", T0 + 10_800_000),
        asstMsg("Fixed: edited `/tmp/nonexistent-test-path.conf`.", { providerID: "openai", id: "gpt-6.3-astra" }, [readShell]),
      ];

      await verifyClaimsPlugin.setup({
        session: {
          hook: async (name, fn) => { hooks[name] = fn; },
          context: async ({ sessionID }) => (sessionID === "ses_paid_rec" ? recoveredMultiTurn : singleTurnDowngraded),
          switchModel: async (arg) => { switches.push(arg); },
          synthetic: async (arg) => { nudges.push(arg); },
        },
      });

      // Round 1 + Round 2 (ESCALATE_AT = 2) on downgraded single-turn paid frontier session:
      // Must NOT switchModel downward to omniroute/* or opencode/*-free!
      await hooks["experimental.idle"]({ sessionID: "ses_paid_esc", background: [] });
      await new Promise((r) => setTimeout(r, 15));
      await hooks["experimental.idle"]({ sessionID: "ses_paid_esc", background: [] });
      expect(nudges.length).toBe(2);
      expect(switches).toEqual([]);

      // Clean Turn 2 on paid frontier session skips review AND clears stale __zenithDowngradedSessions entry!
      await hooks["experimental.idle"]({ sessionID: "ses_paid_rec", background: [] });
      expect(nudges.length).toBe(2); // no new nudge
      expect(globalThis.__zenithDowngradedSessions.has("ses_paid_rec")).toBe(false);
    } finally {
      if (saved.cfgDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
      else process.env.OPENCODE_CONFIG_DIR = saved.cfgDir;
      if (saved.dbPath === undefined) delete process.env.OPENCODE_DB_PATH;
      else process.env.OPENCODE_DB_PATH = saved.dbPath;
      if (saved.noOut === undefined) delete process.env.OPENCODE_NO_OUTCOME_REVIEW;
      else process.env.OPENCODE_NO_OUTCOME_REVIEW = saved.noOut;
      if (saved.noDoc === undefined) delete process.env.OPENCODE_NO_DOC_AUDIT;
      else process.env.OPENCODE_NO_DOC_AUDIT = saved.noDoc;
      if (saved.downgraded === undefined) delete globalThis.__zenithDowngradedSessions;
      else globalThis.__zenithDowngradedSessions = saved.downgraded;
    }
  });
});

// ============================================================================
// Bug 4: Vision auto fallback, negative failure cache TTL, and bin/see resilience
// ============================================================================

describe("Bug 4: Vision pipeline auto fallback, negative failure cache TTL, and bin/see resilience", () => {
  test("context-engine does not pin --model when cfg.visionModel is unset (even with vision-models.json) and returns auto for stale rankings", async () => {
    const staleDir = mkTmp("bug4-stale-");
    const freshDir = mkTmp("bug4-fresh-");
    const explicitDir = mkTmp("bug4-explicit-");
    const argsLog = path.join(freshDir, "see-args.log");
    const fakeSee = path.join(freshDir, "bin", "see");
    fs.mkdirSync(path.join(freshDir, "bin"), { recursive: true });
    fs.writeFileSync(fakeSee, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${argsLog}"\necho "AUTO_FALLBACK_OK"\n`, { mode: 0o755 });

    const baseCfg = {
      version: 1,
      routingProfile: "free-only",
      providers: ["omniroute"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    };

    // 1. Stale ranking (>7 days old, like Dec 23) -> selectModel() returns "auto"
    fs.mkdirSync(path.join(staleDir, "state"), { recursive: true });
    fs.writeFileSync(path.join(staleDir, "zenith-config.json"), JSON.stringify(baseCfg));
    fs.writeFileSync(path.join(staleDir, "state", "vision-models.json"), JSON.stringify({
      models: { "agy/claude-sonnet-4-6": { runs: [{ score: 1.0, latency: 2.0, at: 1 }] } },
      at: Math.floor(Date.now() / 1000) - 30 * 86400,
    }));

    // 2. Fresh ranking with unset cfg.visionModel -> spawns bin/see WITHOUT --model so fallback chain works!
    fs.mkdirSync(path.join(freshDir, "state"), { recursive: true });
    fs.writeFileSync(path.join(freshDir, "zenith-config.json"), JSON.stringify(baseCfg));
    fs.writeFileSync(path.join(freshDir, "state", "vision-models.json"), JSON.stringify({
      models: { "agy/claude-sonnet-4-6": { runs: [{ score: 1.0, latency: 2.0, at: Math.floor(Date.now() / 1000) }] } },
      at: Math.floor(Date.now() / 1000),
    }));

    // 3. Explicit cfg.visionModel -> DOES pass --model
    const expArgsLog = path.join(explicitDir, "see-args.log");
    const expFakeSee = path.join(explicitDir, "bin", "see");
    fs.mkdirSync(path.join(explicitDir, "bin"), { recursive: true });
    fs.writeFileSync(expFakeSee, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${expArgsLog}"\necho "EXPLICIT_OK"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(explicitDir, "zenith-config.json"), JSON.stringify({
      ...baseCfg,
      providers: ["nvidia"],
      visionModel: "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
    }));

    const prevCfg = process.env.OPENCODE_CONFIG_DIR;
    try {
      process.env.OPENCODE_CONFIG_DIR = staleDir;
      await contextEngine.setup({ session: { hook: async () => {}, switchModel: async () => {} } });
      const sharedStale = _sharedForTest.get(path.resolve(staleDir));
      expect(sharedStale.vision.selectModel()).toBe("auto");
      expect(sharedStale.vision.failureTtlMs).toBe(DEFAULT_FAILURE_TTL_MS);

      process.env.OPENCODE_CONFIG_DIR = freshDir;
      await contextEngine.setup({ session: { hook: async () => {}, switchModel: async () => {} } });
      const sharedFresh = _sharedForTest.get(path.resolve(freshDir));
      const out = await sharedFresh.vision.annotate([
        { role: "user", content: [{ type: "image", data: Buffer.from("fresh-auto-img").toString("base64") }] },
      ]);
      expect(out[0].content[1].text).toContain("AUTO_FALLBACK_OK");
      expect(fs.readFileSync(argsLog, "utf-8")).not.toContain("--model");

      process.env.OPENCODE_CONFIG_DIR = explicitDir;
      await contextEngine.setup({ session: { hook: async () => {}, switchModel: async () => {} } });
      const sharedExp = _sharedForTest.get(path.resolve(explicitDir));
      const outExp = await sharedExp.vision.annotate([
        { role: "user", content: [{ type: "image", data: Buffer.from("explicit-img").toString("base64") }] },
      ]);
      expect(outExp[0].content[1].text).toContain("EXPLICIT_OK");
      expect(fs.readFileSync(expArgsLog, "utf-8")).toContain("--model\nnvidia:nvidia/nemotron-3.5-super-vl-120b-a12b");
    } finally {
      if (prevCfg === undefined) delete process.env.OPENCODE_CONFIG_DIR;
      else process.env.OPENCODE_CONFIG_DIR = prevCfg;
    }
  });

  test("vision.mjs negative failure cache suppresses repeated spawns within TTL, retries after expiry, and keeps tag prefixes distinct", async () => {
    const dir = mkTmp("bug4-negcache-");
    const counter = path.join(dir, "calls");
    const failFlag = path.join(dir, "fail");
    const fakeSee = path.join(dir, "see");
    fs.writeFileSync(failFlag, "1");
    fs.writeFileSync(
      fakeSee,
      `#!/bin/sh\necho x >> "${counter}"\n[ -f "${failFlag}" ] && { echo "HTTP Error 401: Unauthorized" >&2; exit 1; }\necho "RECOVERED_OCR"\n`,
      { mode: 0o755 }
    );
    const callCount = () => (fs.existsSync(counter) ? fs.readFileSync(counter, "utf-8").trim().split("\n").length : 0);

    const v = new Vision({
      seeBin: fakeSee,
      cachePath: path.join(dir, "cache.json"),
      scratch: path.join(dir, "scratch"),
      failureTtlMs: 80,
    });
    const msgs = [
      { role: "user", content: [{ type: "text", text: "what is this?" }, { type: "image", data: Buffer.from("failing-img").toString("base64"), filename: "shot.png" }] },
    ];

    // Step 1: fails -> spawns once, emits <image_visibility_warning> for non-vision model
    const r1 = await v.annotate(msgs, { model: "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b" });
    expect(callCount()).toBe(1);
    const warnText = r1[0].content.map((p) => p.text || "").join("\n");
    expect(warnText).toContain('<image_visibility_warning file="shot.png">');
    expect(warnText).not.toContain("<image_transcript");
    expect(hasVisionTranscript(r1)).toBe(false);

    // Step 2 & 3 immediately within TTL: ZERO additional spawns!
    await v.annotate(msgs, { model: "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b" });
    await v.annotate(msgs, { model: "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b" });
    expect(callCount()).toBe(1);

    // Once TTL expires and failure clears, Vision retries and caches the successful transcript!
    fs.rmSync(failFlag);
    await new Promise((r) => setTimeout(r, 110));
    const r4 = await v.annotate(msgs, { model: "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b" });
    expect(callCount()).toBe(2);
    const okText = r4[0].content.map((p) => p.text || "").join("\n");
    expect(okText).toContain('<image_transcript file="shot.png">');
    expect(okText).toContain("RECOVERED_OCR");
    expect(hasVisionTranscript(r4)).toBe(true);
  });

  test("bin/see falls back past HTTP 401/503 gateway errors AND short-circuits hung/unreachable OmniRoute to direct vision providers", async () => {
    const dir = mkTmp("bug4-see-resilience-");
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });
    const gwHits = [];
    const directHits = [];

    // Mock OmniRoute that returns 401 on #1 model and 503 on #2 model
    const gwServer = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = await req.json();
        gwHits.push(body.model);
        if (body.model === "agy/claude-sonnet-4-6") {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
        }
        return new Response(JSON.stringify({ error: "Upstream unavailable" }), { status: 503 });
      },
    });

    // Mock direct vision provider that succeeds
    const directServer = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = await req.json();
        directHits.push(body.model);
        return Response.json({ choices: [{ message: { content: "DIRECT_FALLBACK_SUCCESS" } }] });
      },
    });

    // Mock hung TCP server (accepts connection, never sends bytes)
    const hungSockets = [];
    const hungServer = net.createServer((sock) => { hungSockets.push(sock); });
    await new Promise((resolve) => hungServer.listen(0, "127.0.0.1", resolve));
    const hungPort = hungServer.address().port;

    try {
      fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({
        providers: {
          customvis: {
            env: ["CUSTOMVIS_API_KEY"],
            settings: { baseURL: `http://127.0.0.1:${directServer.port}/v1` },
            models: {
              "vl-direct": { name: "Direct VL", modalities: { input: ["text", "image"] } },
            },
          },
        },
      }));
      fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
        categories: { vision: ["customvis/vl-direct"] },
      }));
      fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
        version: 1,
        routingProfile: "free-only",
        providers: ["omniroute", "customvis"],
        localModels: ["customvis/vl-direct"],
        nonFreeModels: [],
        paidModels: [],
        paidActions: [],
        excludedModels: [],
      }));
      fs.writeFileSync(path.join(dir, "free-models.env"), "CUSTOMVIS_API_KEY=test-direct-key\n");
      fs.writeFileSync(path.join(dir, "state", "vision-models.json"), JSON.stringify({
        models: {
          "agy/claude-sonnet-4-6": { runs: [{ score: 1.0, latency: 1.0, at: Math.floor(Date.now() / 1000) }] },
          "agy/claude-opus-4-6-thinking": { runs: [{ score: 0.95, latency: 2.0, at: Math.floor(Date.now() / 1000) }] },
        },
        at: Math.floor(Date.now() / 1000),
      }));

      const png = path.join(dir, "shot.png");
      const mkImg = spawnSync("python3", [
        "-c",
        `from PIL import Image; Image.new("RGB", (32, 32), "white").save(${JSON.stringify(png)})`,
      ], { encoding: "utf-8" });
      expect(mkImg.status).toBe(0);

      const runSee = async (args, env) => {
        const proc = Bun.spawn(["python3", SEE_BIN, ...args], { env, stdout: "pipe", stderr: "pipe" });
        const [stdout, stderr, status] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        return { status, stdout, stderr };
      };

      // Case 1: OmniRoute returns 401 on #1, 503 on #2 -> tries both gateway models, then succeeds via direct!
      const resHttp = await runSee([png, "describe", "--model", "auto", "--timeout", "5"], {
        ...process.env,
        OPENCODE_CONFIG_DIR: dir,
        OMNIROUTE_API_KEY: "gw-key",
        OMNIROUTE_URL: `http://127.0.0.1:${gwServer.port}/v1`,
      });
      expect(resHttp.status).toBe(0);
      expect(resHttp.stdout).toContain("DIRECT_FALLBACK_SUCCESS");
      expect(gwHits).toEqual(["agy/claude-sonnet-4-6", "agy/claude-opus-4-6-thinking"]);
      expect(directHits).toEqual(["vl-direct"]);

      // Case 2: OmniRoute hangs (accepts TCP, never responds) -> times out ONCE on #1 (~1s),
      // skips #2 (gateway_unreachable short-circuit!), and succeeds via direct well under 3s!
      const t0 = performance.now();
      const resHung = await runSee([png, "describe", "--model", "auto", "--timeout", "1"], {
        ...process.env,
        OPENCODE_CONFIG_DIR: dir,
        OMNIROUTE_API_KEY: "gw-key",
        OMNIROUTE_URL: `http://127.0.0.1:${hungPort}/v1`,
      });
      const elapsedMs = performance.now() - t0;
      expect(resHung.status).toBe(0);
      expect(resHung.stdout).toContain("DIRECT_FALLBACK_SUCCESS");
      // Short-circuiting #2 guarantees we only paid 1 timeout (~1s), not 2 (~2s+)
      expect(elapsedMs).toBeLessThan(2800);
      expect(directHits).toEqual(["vl-direct", "vl-direct"]);
    } finally {
      gwServer.stop(true);
      directServer.stop(true);
      for (const s of hungSockets) { try { s.destroy(); } catch {} }
      hungServer.close();
    }
  });
});

// ============================================================================
// Bug 7: Prompt cache stability (linkcheck & multi-turn progress isolation)
// ============================================================================

describe("Bug 7: Prompt cache stability in context-engine (cacheAware linkcheck & per-turn progress)", () => {
  test("linkcheck never retroactively mutates already-sent tool results and keeps locked annotations byte-identical after TTL", async () => {
    const dir = mkTmp("bug7-cache-");
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "free-only",
      providers: ["anthropic"],
      localModels: [],
      paidModels: [],
      paidActions: [],
      cacheAwarePruning: true,
    }));

    const saved = {
      cfg: process.env.OPENCODE_CONFIG_DIR,
      noSkills: process.env.OPENCODE_NO_SKILL_ROUTER,
      noRecall: process.env.OPENCODE_NO_RECALL,
      noPlaybooks: process.env.OPENCODE_NO_PLAYBOOKS,
      noVision: process.env.OPENCODE_NO_VISION,
      noAnswer: process.env.OPENCODE_NO_ANSWER_CHECK,
      noLessons: process.env.OPENCODE_NO_LESSONS,
      noTail: process.env.OPENCODE_NO_TAIL_RECITE,
    };
    process.env.OPENCODE_CONFIG_DIR = dir;
    process.env.OPENCODE_NO_SKILL_ROUTER = "1";
    process.env.OPENCODE_NO_RECALL = "1";
    process.env.OPENCODE_NO_PLAYBOOKS = "1";
    process.env.OPENCODE_NO_VISION = "1";
    process.env.OPENCODE_NO_ANSWER_CHECK = "1";
    process.env.OPENCODE_NO_LESSONS = "1";
    process.env.OPENCODE_NO_TAIL_RECITE = "1";

    try {
      const hooks = {};
      await contextEngine.setup({
        session: {
          hook: async (name, fn) => { hooks[name] = fn; },
          switchModel: async () => {},
        },
      });
      const shared = _sharedForTest.get(path.resolve(dir));
      const sid = "ses_cache_stable_1";
      _observedForTest.delete(`${sid}:build`);

      const u1 = { id: "u1", role: "user", content: [{ type: "text", text: "check product" }] };
      const a1 = { id: "a1", role: "assistant", content: [{ type: "tool-call", id: "c1", name: "websearch", input: { query: "item" } }] };
      const t1 = { role: "tool", content: [{ type: "tool-result", id: "c1", name: "websearch", result: { type: "text", value: "Result: https://shop.example/item-404" } }] };
      const model = { providerID: "anthropic", id: "claude-sonnet-4-6" };
      const sys = [{ type: "text", text: "system prompt" }];

      // Step 1: c1 mentions https://shop.example/item-404 (not known dead yet -> sent unannotated)
      const ev1 = { sessionID: sid, agent: "build", model, system: structuredClone(sys), messages: structuredClone([u1, a1, t1]) };
      await hooks.context(ev1);
      expect(ev1.messages[2].content[0].result.value).not.toContain("[harness link check");

      // Step 2: c2 fetches https://shop.example/item-404 and gets HTTP Error 404!
      const a2 = { id: "a2", role: "assistant", content: [{ type: "tool-call", id: "c2", name: "webfetch", input: { url: "https://shop.example/item-404" } }] };
      const t2 = { role: "tool", content: [{ type: "tool-result", id: "c2", name: "webfetch", result: { type: "text", value: "HTTP Error 404 fetching https://shop.example/item-404" } }] };
      const ev2 = { sessionID: sid, agent: "build", model, system: structuredClone(sys), messages: structuredClone([u1, a1, t1, a2, t2]) };
      await hooks.context(ev2);

      // c1 MUST remain unannotated (byte-identical to Step 1!), while new c2 gets the linkcheck note!
      expect(ev2.messages[2].content[0].result.value).toBe(ev1.messages[2].content[0].result.value);
      expect(ev2.messages[4].content[0].result.value).toContain("[harness link check");
      // Direct cache-divergence check against Step 1 prefix:
      expect(JSON.stringify(ev2.messages.slice(0, 3))).toBe(JSON.stringify(ev1.messages));

      // Step 3: simulate 30-min LinkCheck TTL expiration -> c2 MUST keep its locked annotation byte-identical!
      shared.links.cache.clear();
      const a3 = { id: "a3", role: "assistant", content: [{ type: "text", text: "checking alternatives" }] };
      const ev3 = { sessionID: sid, agent: "build", model, system: structuredClone(sys), messages: structuredClone([u1, a1, t1, a2, t2, a3]) };
      await hooks.context(ev3);
      expect(ev3.messages[4].content[0].result.value).toBe(ev2.messages[4].content[0].result.value);
      expect(JSON.stringify(ev3.messages.slice(0, 5))).toBe(JSON.stringify(ev2.messages));
    } finally {
      for (const [k, v] of [
        ["OPENCODE_CONFIG_DIR", saved.cfg],
        ["OPENCODE_NO_SKILL_ROUTER", saved.noSkills],
        ["OPENCODE_NO_RECALL", saved.noRecall],
        ["OPENCODE_NO_PLAYBOOKS", saved.noPlaybooks],
        ["OPENCODE_NO_VISION", saved.noVision],
        ["OPENCODE_NO_ANSWER_CHECK", saved.noAnswer],
        ["OPENCODE_NO_LESSONS", saved.noLessons],
        ["OPENCODE_NO_TAIL_RECITE", saved.noTail],
      ]) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test("per-turn progress notes stay isolated across user turns and preserve earlier turn prefixes", async () => {
    const dir = mkTmp("bug7-progress-");
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "free-only",
      providers: ["anthropic"],
      localModels: [],
      paidModels: [],
      paidActions: [],
      cacheAwarePruning: true,
    }));

    const saved = {
      cfg: process.env.OPENCODE_CONFIG_DIR,
      noSkills: process.env.OPENCODE_NO_SKILL_ROUTER,
      noRecall: process.env.OPENCODE_NO_RECALL,
      noPlaybooks: process.env.OPENCODE_NO_PLAYBOOKS,
      noVision: process.env.OPENCODE_NO_VISION,
      noLinks: process.env.OPENCODE_NO_LINKCHECK,
      noAnswer: process.env.OPENCODE_NO_ANSWER_CHECK,
      noLessons: process.env.OPENCODE_NO_LESSONS,
      noTail: process.env.OPENCODE_NO_TAIL_RECITE,
    };
    process.env.OPENCODE_CONFIG_DIR = dir;
    process.env.OPENCODE_NO_SKILL_ROUTER = "1";
    process.env.OPENCODE_NO_RECALL = "1";
    process.env.OPENCODE_NO_PLAYBOOKS = "1";
    process.env.OPENCODE_NO_VISION = "1";
    process.env.OPENCODE_NO_LINKCHECK = "1";
    process.env.OPENCODE_NO_ANSWER_CHECK = "1";
    process.env.OPENCODE_NO_LESSONS = "1";
    process.env.OPENCODE_NO_TAIL_RECITE = "1";

    try {
      const hooks = {};
      await contextEngine.setup({
        session: {
          hook: async (name, fn) => { hooks[name] = fn; },
          switchModel: async () => {},
        },
      });
      const sid = "ses_progress_iso";
      const model = { providerID: "anthropic", id: "claude-sonnet-4-6" };
      const sys = [{ type: "text", text: "system prompt" }];
      const silentStep = (id) => [
        { id: `a_${id}`, role: "assistant", content: [{ type: "tool-call", id, name: "read", input: { filePath: `/${id}.txt` } }] },
        { role: "tool", content: [{ type: "tool-result", id, name: "read", result: { type: "text", value: `content ${id}` } }] },
      ];

      // Turn 1: 3 silent tool steps (below SILENT_EVERY = 5 -> zero progress notes)
      const turn1Msgs = [
        { id: "u1", role: "user", content: [{ type: "text", text: "inspect part 1" }] },
        ...silentStep("s1"),
        ...silentStep("s2"),
        ...silentStep("s3"),
      ];
      const ev1 = { sessionID: sid, agent: "build", model, system: structuredClone(sys), messages: structuredClone(turn1Msgs) };
      await hooks.context(ev1);
      expect(JSON.stringify(ev1.messages)).not.toContain("[harness progress note");

      // Turn 2: 2 silent tool steps (still only 2 in Turn 2, NOT 3+2=5!)
      const turn2Msgs = [
        ...turn1Msgs,
        { id: "u2", role: "user", content: [{ type: "text", text: "inspect part 2" }] },
        ...silentStep("s4"),
        ...silentStep("s5"),
      ];
      const ev2 = { sessionID: sid, agent: "build", model, system: structuredClone(sys), messages: structuredClone(turn2Msgs) };
      await hooks.context(ev2);

      // Turn 1 prefix stays byte-identical AND Turn 2's 2nd silent step MUST NOT receive a leaked 5-step progress note!
      expect(JSON.stringify(ev2.messages.slice(0, ev1.messages.length))).toBe(JSON.stringify(ev1.messages));
      expect(JSON.stringify(ev2.messages)).not.toContain("[harness progress note");
      // observeRequest confirms ZERO prefix divergence on Turn 2!
      _observedForTest.delete(`${sid}:manual`);
      expect(observeRequest({ ...ev1, sessionID: `${sid}:manual` })).toBeNull();
      expect(observeRequest({ ...ev2, sessionID: `${sid}:manual` })).toBeNull();
    } finally {
      for (const [k, v] of [
        ["OPENCODE_CONFIG_DIR", saved.cfg],
        ["OPENCODE_NO_SKILL_ROUTER", saved.noSkills],
        ["OPENCODE_NO_RECALL", saved.noRecall],
        ["OPENCODE_NO_PLAYBOOKS", saved.noPlaybooks],
        ["OPENCODE_NO_VISION", saved.noVision],
        ["OPENCODE_NO_LINKCHECK", saved.noLinks],
        ["OPENCODE_NO_ANSWER_CHECK", saved.noAnswer],
        ["OPENCODE_NO_LESSONS", saved.noLessons],
        ["OPENCODE_NO_TAIL_RECITE", saved.noTail],
      ]) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
