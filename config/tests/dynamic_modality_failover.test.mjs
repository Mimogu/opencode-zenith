// Tests for modality-aware auto-failover, dynamic provider capabilities, canonical agent categories,
// vision detection, [VISION_UNAVAILABLE_GUARD], dynamic model.resolve, and non-blocking cooldown writes.
import { describe, test, expect, afterEach } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  providerCapabilities,
  isVisionModel,
  _clearCapabilitiesCache,
} from "../lib/provider-capabilities.mjs";
import { AGENT_CATEGORY, categoryForAgent } from "../lib/agent-categories.mjs";
import { hasImageInput, hasVisionTranscript } from "../plugins/context-engine/media.mjs";
import autoFailover, {
  VISION_UNAVAILABLE_GUARD,
  modelContextWindow,
  pickWindowAwareCandidate,
  paidFallback,
  nextModel,
  nextSafetyModel,
  bigInputModel,
  recordFailure,
  coolAll,
} from "../plugins/auto-failover/index.js";
import { routeChild } from "../plugins/subagent-dedupe/index.js";

const CONFIG_DIR = path.resolve(import.meta.dir, "..");
const origConfigDir = process.env.OPENCODE_CONFIG_DIR;
const origNoPySync = process.env.OPENCODE_NO_PY_COOLDOWN_SYNC;
const tempDirs = [];

function mkTempDir(prefix = "dyn-mod-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  _clearCapabilitiesCache();
  if (origConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
  else process.env.OPENCODE_CONFIG_DIR = origConfigDir;
  if (origNoPySync === undefined) delete process.env.OPENCODE_NO_PY_COOLDOWN_SYNC;
  else process.env.OPENCODE_NO_PY_COOLDOWN_SYNC = origNoPySync;
  while (tempDirs.length) {
    const d = tempDirs.pop();
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

describe("media.mjs: hasImageInput & hasVisionTranscript", () => {
  test("detects images in m.files[] and m.content[] (image, media, file, image_url, nested tool results)", () => {
    // OpenCode v2 inline pasted image in m.files[] (exact shape from ses_d4910ab9effekITf5xoReDY8WS)
    expect(hasImageInput([
      {
        type: "user",
        text: "What is this error?",
        files: [{ filename: "pasted-image-1.png", mime: "image/png", source: { type: "inline" }, data: "iVBORw0KGgo=" }],
      },
    ])).toBe(true);

    // m.content[] type: "media"
    expect(hasImageInput([
      {
        role: "user",
        content: [{ type: "media", media: { source: { type: "base64", mediaType: "image/jpeg", data: "AAAA" } } }],
      },
    ])).toBe(true);

    // m.content[] type: "image" and type: "file" with image mime/data URI
    expect(hasImageInput([
      { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/webp", data: "UklGR" } }] },
    ])).toBe(true);
    expect(hasImageInput([
      { role: "user", content: [{ type: "file", uri: "data:image/png;base64,iVBORw0KGgo=", mime: "image/png" }] },
    ])).toBe(true);

    // Nested tool result image
    expect(hasImageInput([
      {
        role: "tool",
        content: [{
          type: "tool-result",
          id: "t1",
          result: { type: "content", value: [{ type: "image", data: "data:image/png;base64,AAAA" }] },
        }],
      },
    ])).toBe(true);

    // Non-image files & plain text return false
    expect(hasImageInput([
      { type: "user", text: "read pdf", files: [{ filename: "doc.pdf", mime: "application/pdf", data: "JVBERi0=" }] },
    ])).toBe(false);
    expect(hasImageInput([{ role: "user", content: [{ type: "text", text: "plain text only" }] }])).toBe(false);
    expect(hasImageInput([])).toBe(false);
  });

  test("hasVisionTranscript detects <image_transcript and stays false when a later turn adds an untranscribed image", () => {
    const imgTurn = {
      role: "user",
      content: [
        { type: "media", media: { source: { type: "base64", mediaType: "image/png", data: "AAAA" } } },
        { type: "text", text: '<image_transcript file="shot.png">ENOENT: uv_cwd</image_transcript>' },
      ],
    };
    expect(hasVisionTranscript([imgTurn])).toBe(true);

    const newUntranscribed = {
      role: "user",
      files: [{ filename: "pasted-image-2.png", mime: "image/png", data: "BBBB" }],
      text: "now look at this second screenshot",
    };
    expect(hasVisionTranscript([imgTurn, newUntranscribed])).toBe(false);

    // Failed/unavailable transcription warnings must NOT satisfy hasVisionTranscript()
    const unavailableTag = {
      role: "user",
      content: [
        { type: "media", media: { source: { type: "base64", mediaType: "image/png", data: "AAAA" } } },
        { type: "text", text: '<image_transcript file="shot.png" status="unavailable">Cannot see image</image_transcript>' },
      ],
    };
    expect(hasVisionTranscript([unavailableTag])).toBe(false);
    expect(hasVisionTranscript([{
      role: "user",
      content: [{ type: "text", text: '<image_visibility_warning file="shot.png">Cannot see image</image_visibility_warning>' }],
    }])).toBe(false);
  });
});

describe("provider-capabilities.mjs: supportsVision, isVisionModel & nemotron-3.5-lightning 262K window", () => {
  test("super-vl is vision + 1M, lightning is text-only + 262K (never 1M)", () => {
    const emptyDir = mkTempDir("caps-empty-");
    expect(isVisionModel("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", emptyDir)).toBe(true);
    expect(isVisionModel("nvidia/nvidia/nemotron-3.5-lightning-30b-a3b", emptyDir)).toBe(false);
    expect(isVisionModel("openrouter/nvidia/nemotron-3.5-lightning:free", emptyDir)).toBe(false);

    expect(providerCapabilities("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", emptyDir).contextWindow).toBe(1_000_000);
    expect(providerCapabilities("nvidia/nvidia/nemotron-3.5-lightning-30b-a3b", emptyDir).contextWindow).toBe(262_144);
    expect(modelContextWindow("nvidia/nvidia/nemotron-3.5-lightning-30b-a3b", {}, emptyDir)).toBe(262_144);
    expect(modelContextWindow("openrouter/nvidia/nemotron-3.5-lightning:free", {}, emptyDir)).toBe(262_144);

    // Against shipped config/opencode.json.template
    expect(providerCapabilities("nvidia/nvidia/nemotron-3.5-lightning-30b-a3b", CONFIG_DIR).contextWindow).toBe(262_144);
    expect(providerCapabilities("nvidia/nvidia/nemotron-3.5-lightning-30b-a3b", CONFIG_DIR).supportsVision).toBe(false);
    expect(providerCapabilities("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", CONFIG_DIR).contextWindow).toBe(1_048_576);
    expect(providerCapabilities("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", CONFIG_DIR).supportsVision).toBe(true);
  });

  test("resolves supportsVision across opencode.json -> ladders.json (exact & base ID) -> state/vision-models.json -> regex", () => {
    const dir = mkTempDir("caps-priority-");
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({
      providers: {
        custom: {
          models: {
            "declared-mod": { modalities: { input: ["text", "image"], output: ["text"] } },
            "declared-text": { attachment: false, modalities: { input: ["text"], output: ["text"] } },
            "declared-cap": { capabilities: { vision: true } },
          },
        },
      },
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      meta: {
        "opencode/acme-alpha-free": { context: 512_000, attachment: true },
        "openrouter/vendor/text-beta:free": { context: 262_144, attachment: false },
      },
    }));
    fs.writeFileSync(path.join(dir, "state", "vision-models.json"), JSON.stringify({
      models: {
        "custom-gw/calibrated-sight": { kind: "vision", runs: [{ score: 0.95, latency: 2.1, at: 1790000000 }] },
        "custom-gw/zero-score": { kind: "vision", runs: [{ score: 0.0, latency: 0.02, at: 1790000000 }] },
      },
    }));

    // (1) opencode.json
    expect(isVisionModel("custom/declared-mod", dir)).toBe(true);
    expect(isVisionModel("custom/declared-text", dir)).toBe(false);
    expect(isVisionModel("custom/declared-cap", dir)).toBe(true);

    // (2) ladders.json exact + normalized base ID inheritance across providers
    expect(isVisionModel("opencode/acme-alpha-free", dir)).toBe(true);
    expect(isVisionModel("omniroute/vendor/acme-alpha:free", dir)).toBe(true);
    expect(providerCapabilities("omniroute/vendor/acme-alpha:free", dir).contextWindow).toBe(512_000);
    expect(isVisionModel("explabs/text-beta", dir)).toBe(false);

    // (3) state/vision-models.json
    expect(isVisionModel("omniroute/custom-gw/calibrated-sight", dir)).toBe(true);
    expect(isVisionModel("omniroute/custom-gw/zero-score", dir)).toBe(false);

    // (4) clean regex fallback & known text-only exclusions
    expect(isVisionModel("google/gemini-3-flash-preview", dir)).toBe(true);
    expect(isVisionModel("anthropic/claude-sonnet-4-6", dir)).toBe(true);
    expect(isVisionModel("openai/gpt-6-luna", dir)).toBe(true);
    expect(isVisionModel("openai/o3-mini", dir)).toBe(true);
    expect(isVisionModel("openrouter/recursive/flint-v1.1:free", dir)).toBe(false);
    expect(isVisionModel("explabs/deepseek-v4.1-flash", dir)).toBe(false);
    expect(isVisionModel("sambanova/minimax-m3.1-flash", dir)).toBe(false);
  });

  test("opencode.json.template & omniroute-combos.json metadata and JSON validity", () => {
    const tpl = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, "opencode.json.template"), "utf8"));
    const combos = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, "omniroute-combos.json"), "utf8"));

    expect(tpl.providers.nvidia.models["nvidia/nemotron-3.5-lightning-30b-a3b"].limit.context).toBe(262144);
    expect(tpl.providers.nvidia.models["nvidia/nemotron-3.5-lightning-30b-a3b"].attachment).toBe(false);
    expect(tpl.providers.nvidia.models["nvidia/nemotron-3.5-lightning-30b-a3b"].modalities.input).toEqual(["text"]);
    expect(tpl.providers.nvidia.models["nvidia/nemotron-3.5-super-vl-120b-a12b"].attachment).toBe(true);
    expect(tpl.providers.nvidia.models["nvidia/nemotron-3.5-super-vl-120b-a12b"].modalities.input).toContain("image");

    for (const [provName, prov] of Object.entries(tpl.providers)) {
      if (!prov?.models) continue;
      for (const [modelId, mcfg] of Object.entries(prov.models)) {
        expect(typeof mcfg.attachment).toBe("boolean");
        expect(Array.isArray(mcfg.modalities?.input)).toBe(true);
        expect(Array.isArray(mcfg.modalities?.output)).toBe(true);
        if (provName === "omniroute" && modelId === "openrouter/nvidia/nemotron-3.5-lightning:free") {
          expect(mcfg.limit.context).toBe(262144);
        }
      }
    }

    expect(Array.isArray(combos)).toBe(true);
    const omniVision = combos.find((c) => c.name === "omni-vision");
    expect(omniVision).toBeDefined();
    expect(omniVision.models.length).toBeGreaterThan(0);
    for (const m of omniVision.models) {
      expect(isVisionModel(`omniroute/${m}`, CONFIG_DIR)).toBe(true);
    }
    for (const c of combos) {
      expect(c.models).not.toContain("openrouter/recursive/flint-v1.1:free");
      expect(c.models).not.toContain("openrouter/nvidia/nemotron-3.5-lightning:free");
      expect(c.models).not.toContain("groq/qwen/qwen3.8-27b");
    }
  });
});

describe("Modality-aware failover, [VISION_UNAVAILABLE_GUARD] & dynamic model.resolve", () => {
  test("503 on super-vl with inline image skips text-only lightning and picks a vision model", async () => {
    const dir = mkTempDir("mod-failover-");
    process.env.OPENCODE_CONFIG_DIR = dir;
    process.env.OPENCODE_NO_PY_COOLDOWN_SYNC = "1";

    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "free-only",
      providers: ["nvidia", "omniroute", "openrouter"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: {
        build: [
          "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
          "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b",
          "openrouter/recursive/flint-v1.1:free",
          "omniroute/gemini/gemini-3-flash-preview",
        ],
      },
      meta: {
        "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { context: 1_048_576, attachment: true },
        "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b": { context: 262_144, attachment: false },
        "openrouter/recursive/flint-v1.1:free": { context: 262_144, attachment: false },
        "omniroute/gemini/gemini-3-flash-preview": { context: 1_048_576, attachment: true },
      },
    }));
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");

    const imageMsgs = [
      {
        type: "user",
        role: "user",
        id: "u_img",
        text: "Fix this crash in my screenshot",
        files: [{ filename: "pasted-image-1.png", mime: "image/png", source: { type: "inline" }, data: "iVBORw0KGgo=" }],
      },
    ];

    const hooks = new Map();
    const switched = [];
    await autoFailover.setup({
      session: {
        hook: (name, fn) => hooks.set(name, fn),
        switchModel: async (arg) => switched.push(arg),
        context: async () => imageMsgs,
      },
    });

    // Direct helper check
    expect(nextModel("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", "build", false, 0, null, { requireVision: true }))
      .toBe("omniroute/gemini/gemini-3-flash-preview");
    expect(pickWindowAwareCandidate(
      ["nvidia/nvidia/nemotron-3.5-lightning-30b-a3b", "omniroute/gemini/gemini-3-flash-preview"],
      { requireVision: true, configDir: dir }
    )).toBe("omniroute/gemini/gemini-3-flash-preview");

    // End-to-end retry hook: persistent HTTP 503 on super-vl (attempt 2) skips lightning & flint -> picks gemini-3-flash-preview
    const dec = { retry: false, delay: 999 };
    await hooks.get("retry")({
      sessionID: "ses_img_503",
      agent: "build",
      attempt: 2,
      model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      error: { status: 503, message: "Service Unavailable" },
      decision: dec,
    });
    expect(dec.retry).toBe(true);
    expect(switched.length).toBe(1);
    expect(switched[0].model).toEqual({ providerID: "omniroute", id: "gemini/gemini-3-flash-preview" });

    // No [VISION_UNAVAILABLE_GUARD] injected because a vision model was chosen
    const ctxEv = { sessionID: "ses_img_503", messages: [...imageMsgs] };
    await hooks.get("context")(ctxEv);
    expect(JSON.stringify(ctxEv.messages)).not.toContain("VISION_UNAVAILABLE_GUARD");

    // Also verify recoverFailedSession via experimental.idle skips text-only lightning on an image turn
    const idleMsgs = [
      ...imageMsgs,
      {
        type: "assistant",
        id: "a_img_503",
        agent: "build",
        finish: "error",
        model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
        error: { status: 503, message: "Service Unavailable" },
      },
    ];
    const idleHooks = new Map();
    const idleSwitched = [];
    await autoFailover.setup({
      session: {
        hook: (name, fn) => idleHooks.set(name, fn),
        switchModel: async (arg) => idleSwitched.push(arg),
        context: async () => idleMsgs,
      },
    });
    await idleHooks.get("experimental.idle")({ sessionID: "ses_img_idle_503" });
    expect(idleSwitched.length).toBe(1);
    expect(idleSwitched[0].model).toEqual({ providerID: "omniroute", id: "gemini/gemini-3-flash-preview" });
  });

  test("cross-ladder vision search checks ladders.vision/explore when build has only text-only candidates left", () => {
    const dir = mkTempDir("mod-cross-");
    process.env.OPENCODE_CONFIG_DIR = dir;
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "free-only",
      providers: ["nvidia", "omniroute"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: {
        build: [
          "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
          "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b",
        ],
        vision: [
          "omniroute/gemini/gemini-2.5-flash",
        ],
      },
      meta: {
        "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { context: 1_048_576, attachment: true },
        "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b": { context: 262_144, attachment: false },
        "omniroute/gemini/gemini-2.5-flash": { context: 1_048_576, attachment: true },
      },
    }));
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");

    expect(nextModel("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", "build", false, 0, null, { requireVision: true }))
      .toBe("omniroute/gemini/gemini-2.5-flash");
  });

  test("when ZERO vision models are healthy, falls back to text-only and injects [VISION_UNAVAILABLE_GUARD] once", async () => {
    const dir = mkTempDir("mod-guard-");
    process.env.OPENCODE_CONFIG_DIR = dir;
    process.env.OPENCODE_NO_PY_COOLDOWN_SYNC = "1";

    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "free-only",
      providers: ["nvidia", "omniroute"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: {
        build: [
          "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
          "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b",
          "omniroute/gemini/gemini-3-flash-preview",
        ],
      },
      meta: {
        "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { context: 1_048_576, attachment: true },
        "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b": { context: 262_144, attachment: false },
        "omniroute/gemini/gemini-3-flash-preview": { context: 1_048_576, attachment: true },
      },
    }));
    // Cool all other vision/strong models so ZERO vision models remain healthy
    const future = Date.now() / 1000 + 3600;
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), JSON.stringify({
      "omniroute/gemini/gemini-3-flash-preview": { cooldown_until: future },
      "omniroute/omni-code": { cooldown_until: future },
    }));

    const imageMsgs = [
      {
        type: "user",
        role: "user",
        id: "u_img_only",
        text: "Read this screenshot",
        files: [{ filename: "err.png", mime: "image/png", source: { type: "inline" }, data: "iVBORw0KGgo=" }],
      },
    ];

    const hooks = new Map();
    const switched = [];
    await autoFailover.setup({
      session: {
        hook: (name, fn) => hooks.set(name, fn),
        switchModel: async (arg) => switched.push(arg),
        context: async () => imageMsgs,
      },
    });

    const dec = { retry: false, delay: 999 };
    await hooks.get("retry")({
      sessionID: "ses_no_vision",
      agent: "build",
      attempt: 2,
      model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      error: { status: 503, message: "Service Unavailable" },
      decision: dec,
    });
    expect(dec.retry).toBe(true);
    expect(switched.length).toBe(1);
    expect(switched[0].model).toEqual({ providerID: "nvidia", id: "nvidia/nemotron-3.5-lightning-30b-a3b" });

    // Next outbound context hook injects [VISION_UNAVAILABLE_GUARD]
    const ctxEv = { sessionID: "ses_no_vision", messages: [...imageMsgs] };
    await hooks.get("context")(ctxEv);
    expect(ctxEv.messages.length).toBe(2);
    expect(ctxEv.messages[1].text).toContain("[VISION_UNAVAILABLE_GUARD]");
    expect(ctxEv.messages[1].text).toContain("bin/see");
    expect(ctxEv.messages[1].text).toBe(VISION_UNAVAILABLE_GUARD);

    // Cleared after single injection
    const ctxEv2 = { sessionID: "ses_no_vision", messages: [...imageMsgs] };
    await hooks.get("context")(ctxEv2);
    expect(ctxEv2.messages.length).toBe(1);

    // If <image_transcript> already exists, text-only fallback does NOT inject [VISION_UNAVAILABLE_GUARD]
    const transcribedMsgs = [
      {
        role: "user",
        content: [
          { type: "media", media: { source: { type: "base64", mediaType: "image/png", data: "AAAA" } } },
          { type: "text", text: '<image_transcript file="err.png">Error text</image_transcript>' },
        ],
      },
    ];
    const hooks2 = new Map();
    const switched2 = [];
    await autoFailover.setup({
      session: {
        hook: (name, fn) => hooks2.set(name, fn),
        switchModel: async (arg) => switched2.push(arg),
        context: async () => transcribedMsgs,
      },
    });
    await hooks2.get("retry")({
      sessionID: "ses_transcribed",
      agent: "build",
      attempt: 2,
      model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
      error: { status: 503, message: "Service Unavailable" },
      decision: { retry: false, delay: 999 },
    });
    expect(switched2[0].model).toEqual({ providerID: "nvidia", id: "nvidia/nemotron-3.5-lightning-30b-a3b" });
    const ctxTrans = { sessionID: "ses_transcribed", messages: [...transcribedMsgs] };
    await hooks2.get("context")(ctxTrans);
    expect(ctxTrans.messages.length).toBe(1);
  });

  test("paidFallback, nextSafetyModel, and bigInputModel enforce requireVision", () => {
    const dir = mkTempDir("mod-helpers-");
    process.env.OPENCODE_CONFIG_DIR = dir;
    const policy = {
      version: 1,
      routingProfile: "maximum-quality",
      providers: ["openai", "anthropic", "openrouter", "nvidia"],
      paidModels: ["openrouter/recursive/flint-v1.1", "anthropic/claude-sonnet-4-6"],
      paidActions: ["fallback"],
      localModels: [],
      nonFreeModels: [],
    };
    const meta = {
      "openrouter/recursive/flint-v1.1": { context: 262_144, attachment: false },
      "anthropic/claude-sonnet-4-6": { context: 200_000, attachment: true },
      "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b": { context: 262_144, attachment: false },
      "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { context: 1_048_576, attachment: true },
    };
    expect(paidFallback("openai/gpt-6", { meta }, () => false, policy, "build", 0, { requireVision: true, configDir: dir }))
      .toBe("anthropic/claude-sonnet-4-6");

    const safetyChain = [
      "anthropic/claude-sonnet-4-6",
      "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b",
      "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
    ];
    expect(nextSafetyModel("anthropic/claude-sonnet-4-6", "build", safetyChain, { ...policy, routingProfile: "free-only" }, {}, false, { requireVision: true, configDir: dir }))
      .toBe("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b");

    expect(bigInputModel(
      "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b",
      70_000,
      ["nvidia/nvidia/nemotron-3.5-lightning-30b-a3b", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"],
      new Set(),
      meta,
      200_000,
      { requireVision: true, configDir: dir }
    )).toBe("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b");
  });

  test("experimental.model.resolve dynamically resolves cooling, capped, unconfigured, and non-vision agent pins", async () => {
    const dir = mkTempDir("mod-resolve-");
    process.env.OPENCODE_CONFIG_DIR = dir;
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "free-only",
      providers: ["opencode", "nvidia", "omniroute"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: {
        build: ["opencode/muse-ember-1.1-free", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"],
        explore: ["opencode/hy4-flash-free", "omniroute/gemini/gemini-2.5-flash"],
        review: ["opencode/hy4-flash-free", "omniroute/gemini/gemini-3-flash-preview"],
        quick: ["opencode/muse-ember-1.1-free", "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b"],
        vision: ["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"],
      },
      meta: {
        "opencode/hy4-flash-free": { context: 1_048_576, attachment: true },
        "opencode/muse-ember-1.1-free": { context: 1_048_576, attachment: true },
        "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b": { context: 262_144, attachment: false },
        "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { context: 1_048_576, attachment: true },
        "omniroute/gemini/gemini-2.5-flash": { context: 1_048_576, attachment: true },
        "omniroute/gemini/gemini-3-flash-preview": { context: 1_048_576, attachment: true },
      },
    }));
    // Mark opencode free tier capped
    fs.writeFileSync(path.join(dir, "state", "subscription.json"), JSON.stringify({
      checked: Date.now(),
      freeCapped: true,
    }));
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");

    const hooks = new Map();
    await autoFailover.setup({
      session: {
        hook: (name, fn) => hooks.set(name, fn),
        context: async () => [],
      },
    });
    const resolve = hooks.get("experimental.model.resolve");

    // Capped code-reviewer pinned to opencode/hy4-flash-free -> resolves to review ladder healthy model
    const revEv = { agent: "code-reviewer", kind: "subagent", model: { providerID: "opencode", id: "hy4-flash-free" } };
    await resolve(revEv);
    expect(revEv.model).toEqual({ providerID: "omniroute", id: "gemini/gemini-3-flash-preview" });

    // Unconfigured verifier -> resolves to review ladder
    const verEv = { agent: "verifier", kind: "subagent", model: null };
    await resolve(verEv);
    expect(verEv.model).toEqual({ providerID: "omniroute", id: "gemini/gemini-3-flash-preview" });

    // Vision agent pinned to text-only lightning -> dynamically resolved to vision model!
    const visEv = { agent: "vision", kind: "subagent", model: { providerID: "nvidia", id: "nvidia/nemotron-3.5-lightning-30b-a3b" } };
    await resolve(visEv);
    expect(visEv.model).toEqual({ providerID: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b" });

    // Local agent pinned to capped opencode model -> resolves to quick ladder
    const locEv = { agent: "local", kind: "subagent", model: { providerID: "opencode", id: "muse-ember-1.1-free" } };
    await resolve(locEv);
    expect(locEv.model).toEqual({ providerID: "nvidia", id: "nvidia/nemotron-3.5-lightning-30b-a3b" });
  });
});

describe("Shared AGENT_CATEGORY coverage (all 23 agents) & subagent-dedupe vision filtering", () => {
  test("AGENT_CATEGORY covers every agent file in config/agents/ with canonical categories", () => {
    const agentFiles = fs.readdirSync(path.join(CONFIG_DIR, "agents"))
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.replace(/\.md$/, ""))
      .sort();
    expect(agentFiles.length).toBeGreaterThanOrEqual(23);

    for (const agent of agentFiles) {
      expect(AGENT_CATEGORY[agent]).toBeDefined();
      expect(categoryForAgent(agent, "")).toBe(AGENT_CATEGORY[agent]);
    }

    expect(categoryForAgent("balanced")).toBe("build");
    expect(categoryForAgent("local")).toBe("quick");
    expect(categoryForAgent("vision")).toBe("vision");
    expect(categoryForAgent("browser")).toBe("build");
    expect(categoryForAgent("build-error-resolver")).toBe("build");
    expect(categoryForAgent("refactor-cleaner")).toBe("build");
    expect(categoryForAgent("tdd-guide")).toBe("build");
    expect(categoryForAgent("e2e-runner")).toBe("build");
    expect(categoryForAgent("harness-optimizer")).toBe("build");
  });

  test("subagent-dedupe drops hardcoded muse-ember fallback and strictly filters vision subagent to vision models", () => {
    const src = fs.readFileSync(path.join(CONFIG_DIR, "plugins", "subagent-dedupe", "index.js"), "utf8");
    expect(src).not.toContain("opencode/muse-ember-1.1-free");

    const dir = mkTempDir("subagent-vis-");
    process.env.OPENCODE_CONFIG_DIR = dir;
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: {
        build: ["nvidia/nvidia/nemotron-3.5-lightning-30b-a3b", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"],
        explore: ["nvidia/nvidia/nemotron-3.5-lightning-30b-a3b"],
      },
      meta: {
        "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b": { context: 262_144, attachment: false },
        "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { context: 1_048_576, attachment: true },
      },
    }));

    const policy = {
      version: 1,
      routingProfile: "free-only",
      providers: ["nvidia"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    };
    const ev = { tool: "task", input: { subagent_type: "vision", prompt: "Inspect UI screenshot" } };
    expect(routeChild(ev, policy)).toBeNull();
    expect(ev.input.model).toBe("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b");

    // When only text-only models are permitted, vision subagent is blocked rather than routed to text-only
    const textOnlyPolicy = { ...policy, excludedModels: ["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"] };
    const evBlocked = { tool: "task", input: { subagent_type: "vision", prompt: "Inspect UI screenshot" } };
    expect(routeChild(evBlocked, textOnlyPolicy)).toContain("Delegation blocked");
  });
});

describe("Non-blocking atomic cooldown writes", () => {
  test("auto-failover/index.js never calls execFileSync and writes atomic cooldown state immediately", () => {
    const src = fs.readFileSync(path.join(CONFIG_DIR, "plugins", "auto-failover", "index.js"), "utf8");
    expect(src).not.toMatch(/\bexecFileSync\b/);

    const dir = mkTempDir("af-cool-");
    process.env.OPENCODE_CONFIG_DIR = dir;
    process.env.OPENCODE_NO_PY_COOLDOWN_SYNC = "1";

    const t0 = performance.now();
    recordFailure("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", "HTTP 503");
    coolAll(["omniroute/omni-code", "omniroute/omni-review"], "gateway unreachable", 120);
    const elapsed = performance.now() - t0;

    expect(elapsed).toBeLessThan(100);
    const st = JSON.parse(fs.readFileSync(path.join(dir, ".cooldown_state.json"), "utf8"));
    expect(st["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"].failures).toBe(1);
    expect(st["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"].status).toBe("cooling_down");
    expect(st["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"].cooldown_until).toBeGreaterThan(Date.now() / 1000);
    expect(st["omniroute/omni-code"].backoff).toBe(120);
    expect(st["omniroute/omni-review"].backoff).toBe(120);
  });
});
