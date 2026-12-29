import { test, expect, describe, afterEach } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { allowed, isFreeModel, isPaidModel, loadZenithConfig } from "../lib/zenith-config.mjs";
import autoFailover, { BIG_INPUT_AVOID, bigInputModel, BIG_INPUT_CHARS, omnirouteUrl } from "../plugins/auto-failover/index.js";
import graphify, { REMINDER_NOTE } from "../plugins/graphify.js";
import rtkPlugin from "../plugins/rtk.ts";
import { shellPaths, isProtected, backup, MAX_SINGLE_FILE } from "../plugins/undo-guard/index.js";
import { fold as foldGate, decide as decideGate, settle as settleGate, heldMessage as gateHeldMsg } from "../plugins/approval-gate/index.js";
import { TAG as TAB_GUARD_TAG } from "../plugins/tab-guard/index.js";
import subagentDedupe, { routeChild, decide as decideSubagent } from "../plugins/subagent-dedupe/index.js";
import { headless } from "../plugins/godot-headless.js";
import verifyClaims, { reviewerEndpoint } from "../plugins/verify-claims/index.js";
import { loadPreviousRanking, saveRanking, omnirouteModelsUrl } from "../tools/reviewer_eval.mjs";
import { claimedSince } from "../plugins/context-engine/nudge-gate.mjs";

const tempDirs = [];
const prevEnv = {
  OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR,
  OMNIROUTE_URL: process.env.OMNIROUTE_URL,
};

function mkTempDir(prefix = "guardrails-v2-") {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

afterEach(() => {
  if (prevEnv.OPENCODE_CONFIG_DIR === undefined) delete process.env.OPENCODE_CONFIG_DIR;
  else process.env.OPENCODE_CONFIG_DIR = prevEnv.OPENCODE_CONFIG_DIR;
  if (prevEnv.OMNIROUTE_URL === undefined) delete process.env.OMNIROUTE_URL;
  else process.env.OMNIROUTE_URL = prevEnv.OMNIROUTE_URL;
  while (tempDirs.length) {
    const d = tempDirs.pop();
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

describe("zenith-config.mjs routing & positive billing guards", () => {
  const baseCfg = {
    version: 1,
    routingProfile: "maximum-quality",
    providers: ["opencode", "omniroute", "openrouter", "nvidia", "explabs", "openai", "anthropic", "opencode-go"],
    localModels: ["ollama/qwen3-coder", "lmstudio/deepseek#fast"],
    paidModels: ["openai/gpt-6.3-astra", "openai/gpt-5.4#high"],
    paidActions: ["subagent", "fallback", "background", "default"],
    nonFreeModels: ["omniroute/paid-proxy"],
    excludedModels: ["opencode/broken-free", "openai/excluded-model"],
  };

  test("respects OPENCODE_CONFIG_DIR dynamically", () => {
    const dir = mkTempDir("zenith-cfg-");
    process.env.OPENCODE_CONFIG_DIR = dir;
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "balanced",
      providers: ["nvidia", "explabs"],
      localModels: ["ollama/local-1"],
      paidModels: [],
      paidActions: [],
    }));
    const loaded = loadZenithConfig();
    expect(loaded.routingProfile).toBe("balanced");
    expect(loaded.providers).toEqual(["nvidia", "explabs"]);
    expect(loaded.localModels).toEqual(["ollama/local-1"]);
  });

  test("known prices block automatic free use without granting paid consent", () => {
    const dir = mkTempDir();
    const file = path.join(dir, "zenith-config.json");
    const model = "nvidia/team/metered";
    fs.writeFileSync(file, JSON.stringify(baseCfg));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      meta: { [model]: { cost_output: 2 }, "nvidia/team/free": { cost_input: 0, cost_output: 0 } },
    }));
    const policy = loadZenithConfig(file);
    for (const action of ["background", "default", "subagent", "fallback"]) {
      expect(allowed(model + "#high", action, policy)).toBe(false);
    }
    expect(allowed("nvidia/team/free", "default", policy)).toBe(true);
    expect(allowed(model, "fallback", { ...policy, paidModels: [model] })).toBe(true);
    expect(allowed(model, "background", { ...policy, paidModels: [model] })).toBe(false);
  });

  test("child routing checks cooldowns and shared caps before honoring model pins", () => {
    const dir = mkTempDir();
    process.env.OPENCODE_CONFIG_DIR = dir;
    const first = "nvidia/team/busy", second = "opencode/demo-free", last = "openrouter/team/ok:free";
    const policy = { ...baseCfg, routingProfile: "free-only", localModels: [], providers: ["nvidia", "opencode", "openrouter"] };
    fs.mkdirSync(path.join(dir, "agents"));
    fs.writeFileSync(path.join(dir, "agents/explorer.md"), `---\nmodel: ${first}\n---\n`);
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({ categories: { explore: [first, second, last] } }));
    const future = Date.now() / 1000 + 300;
    const ledger = path.join(dir, ".cooldown_state.json");
    fs.writeFileSync(ledger, JSON.stringify({
      [first]: { cooldown_until: future },
      "opencode/other-free": { cooldown_until: future, last_error: "account limit" },
    }));
    for (const model of [undefined, first + "#high", second]) {
      const event = { tool: "subagent", input: { agent: "explorer", model } };
      expect(routeChild(event, policy)).toBeNull();
      expect(event.input.model).toBe(last);
    }
    const fresh = { tool: "subagent", input: { agent: "explorer" } };
    expect(routeChild(fresh, { ...policy, providers: ["nvidia"] })).toContain("blocked");
    fs.writeFileSync(ledger, JSON.stringify({ [first]: { cooldown_until: 1 } }));
    expect(routeChild(fresh, policy)).toBeNull();
    expect(fresh.input.model).toBeUndefined();
  });

  test("isFreeModel recognizes free direct tiers (nvidia/*, explabs/*, opencode/big-pickle, localModels) and blocks excludedModels", () => {
    expect(isFreeModel("nvidia/nvidia/nemotron-3-ultra-550b-a55b", baseCfg)).toBe(true);
    expect(isFreeModel("explabs/gpt-6-luna", baseCfg)).toBe(true);
    expect(isFreeModel("opencode/big-pickle", baseCfg)).toBe(true);
    expect(isFreeModel("opencode/flint-v1.1-free", baseCfg)).toBe(true);
    expect(isFreeModel("openrouter/deepseek/r1:free", baseCfg)).toBe(true);
    expect(isFreeModel("omniroute/omni-code", baseCfg)).toBe(true);
    expect(isFreeModel("ollama/qwen3-coder#thinking", baseCfg)).toBe(true);
    expect(isFreeModel("lmstudio/deepseek#fast", baseCfg)).toBe(true);
    expect(isFreeModel("lmstudio/deepseek#slow", baseCfg)).toBe(false);

    // Excluded, nonFree, paid, and opencode-go are never free
    expect(isFreeModel("opencode/broken-free", baseCfg)).toBe(false);
    expect(isFreeModel("omniroute/paid-proxy", baseCfg)).toBe(false);
    expect(isFreeModel("opencode-go/kimi-k3.1-pro", baseCfg)).toBe(false);
    expect(allowed("opencode/broken-free", "fallback", baseCfg)).toBe(false);
  });

  test("isPaidModel is defined POSITIVELY and never classifies free direct tiers or excludedModels as paid", () => {
    // Free direct tiers & excluded models MUST NEVER return true
    expect(isPaidModel("nvidia/nvidia/nemotron-3-ultra-550b-a55b", baseCfg)).toBe(false);
    expect(isPaidModel("explabs/gpt-6-luna", baseCfg)).toBe(false);
    expect(isPaidModel("opencode/big-pickle", baseCfg)).toBe(false);
    expect(isPaidModel("opencode/broken-free", baseCfg)).toBe(false);
    expect(isPaidModel("openai/excluded-model", baseCfg)).toBe(false);
    expect(isPaidModel("ollama/qwen3-coder", baseCfg)).toBe(false);
    expect(isPaidModel("unknown-provider/mystery-model", baseCfg)).toBe(false);
    expect(isPaidModel("openrouter/deepseek/r1:free", baseCfg)).toBe(false);

    // Positive paid models return true
    expect(isPaidModel("openai/gpt-6.3-astra", baseCfg)).toBe(true);
    expect(isPaidModel("anthropic/claude-opus-4-6", baseCfg)).toBe(true);
    expect(isPaidModel("opencode-go/kimi-k3.1-pro", baseCfg)).toBe(true);
    expect(isPaidModel("openrouter/anthropic/claude-3.7-sonnet", baseCfg)).toBe(true);
    expect(isPaidModel("omniroute/paid-proxy", baseCfg)).toBe(true);
    expect(isPaidModel("nvidia/enterprise-paid", { ...baseCfg, paidModels: ["nvidia/enterprise-paid"] })).toBe(true);
  });

  test("custom profile never allows paid or nonFree models in background or default; #variant matching works", () => {
    const customCfg = { ...baseCfg, routingProfile: "custom" };
    expect(allowed("openai/gpt-6.3-astra", "background", customCfg)).toBe(false);
    expect(allowed("openai/gpt-6.3-astra", "default", customCfg)).toBe(false);
    expect(allowed("omniroute/paid-proxy", "background", customCfg)).toBe(false);
    expect(allowed("omniroute/paid-proxy", "default", customCfg)).toBe(false);
    expect(allowed("opencode-go/kimi-k3.1-pro", "background", { ...customCfg, paidModels: ["opencode-go/kimi-k3.1-pro"] })).toBe(false);

    // Allowed in fallback/subagent with exact or base #variant match
    expect(allowed("openai/gpt-6.3-astra#medium", "fallback", customCfg)).toBe(true);
    expect(allowed("openai/gpt-5.4#high", "subagent", customCfg)).toBe(true);
    expect(allowed("openai/gpt-5.4#low", "subagent", customCfg)).toBe(false);

    // Free models still allowed in background/default when provider is enabled
    expect(allowed("nvidia/nvidia/nemotron-3-ultra-550b-a55b", "background", customCfg)).toBe(true);
    expect(allowed("explabs/gpt-6-luna", "default", customCfg)).toBe(true);
    expect(allowed("opencode/big-pickle", "default", customCfg)).toBe(true);
  });
});

describe("auto-failover OpenCode v2.6.7 SDK & billing fixes", () => {
  test("BIG_INPUT_AVOID includes opencode/flint-v1.1-free and OMNIROUTE_URL is respected", () => {
    expect(BIG_INPUT_AVOID.has("opencode/flint-v1.1-free")).toBe(true);
    const chain = ["opencode/flint-v1.1-free", "opencode/beam-free"];
    const meta = { "opencode/beam-free": { context: 1_048_576 } };
    expect(bigInputModel("opencode/flint-v1.1-free", BIG_INPUT_CHARS + 10, chain, new Set(), meta)).toBe("opencode/beam-free");

    process.env.OMNIROUTE_URL = "http://10.0.0.5:20128/";
    expect(omnirouteUrl()).toBe("http://10.0.0.5:20128");
  });

  test("session.execution.failed recovers dead session, claims nudge-gate, deduplicates idle, and never escalates free nvidia/* to paid", async () => {
    const dir = mkTempDir("failover-v2-");
    process.env.OPENCODE_CONFIG_DIR = dir;
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "maximum-quality",
      providers: ["opencode", "nvidia", "openai"],
      localModels: [],
      nonFreeModels: [],
      paidModels: ["openai/gpt-6.3-astra"],
      paidActions: ["fallback"],
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: { build: ["nvidia/nvidia/nemotron-3-nano", "opencode/beam-free"] },
      paid: { categories: { build: ["openai/gpt-6.3-astra"] } },
      meta: { "opencode/beam-free": { context: 100_000 } },
    }));
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");

    const hooks = new Map();
    const switched = [];
    const synthetics = [];
    const compacted = [];
    const getArgs = [];
    let emitFailed;
    let streamClosed = false;

    let ctxMessages = [
      { type: "user", id: "u1", text: "build feature" },
      {
        type: "assistant",
        id: "a_fail_1",
        agent: "build",
        finish: "error",
        model: { providerID: "nvidia", id: "nvidia/nemotron-3-nano" },
        error: { type: "provider.rate-limit", status: 429, message: "Too many requests" },
      },
    ];

    const api = {
      session: {
        hook: async (name, fn) => { hooks.set(name, fn); },
        switchModel: async (arg) => { switched.push(arg); },
        synthetic: async (arg) => { synthetics.push(arg); },
        compact: async (arg) => { compacted.push(arg); },
        get: async (arg) => {
          getArgs.push(arg);
          return { id: arg?.sessionID, tokens: { input: 80_000, output: 500 } };
        },
        context: async () => ctxMessages,
      },
      event: {
        subscribe: ({ signal }) => ({
          [Symbol.asyncIterator]() {
            return {
              next: () => new Promise((resolve) => {
                emitFailed = resolve;
                signal?.addEventListener("abort", () => {
                  streamClosed = true;
                  resolve({ done: true, value: undefined });
                }, { once: true });
              }),
            };
          },
        }),
      },
    };

    const cleanup = await autoFailover.setup(api);
    expect(typeof cleanup).toBe("function");

    // 1. Free nvidia/* failure in retry hook MUST stay on free ladder (never jump to openai/gpt-6.3-astra)
    // and api.session.get({ sessionID }) triggers compaction when tokens.input > 60% of 100k
    const dec = { retry: false, delay: 999 };
    await hooks.get("retry")({
      sessionID: "ses_nvidia_retry",
      agent: "build",
      attempt: 1,
      model: { providerID: "nvidia", id: "nvidia/nemotron-3-nano" },
      error: { type: "provider.rate-limit", status: 429, message: "rate limit" },
      decision: dec,
    });
    expect(getArgs[0]).toEqual({ sessionID: "ses_nvidia_retry" });
    expect(compacted.length).toBe(1);
    expect(switched.length).toBe(1);
    expect(switched[0].model).toEqual({ providerID: "opencode", id: "beam-free" });
    expect(dec.retry).toBe(true);

    // 2. OpenCode v2.6.7 session.execution.failed event triggers recovery + nudge-gate claim
    const startedBefore = Date.now();
    emitFailed({
      done: false,
      value: {
        type: "session.execution.failed",
        data: {
          sessionID: "ses_exec_failed",
          error: { type: "provider.rate-limit", status: 429, message: "Too many requests" },
        },
      },
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(switched.length).toBe(2);
    expect(switched[1]).toEqual({ sessionID: "ses_exec_failed", model: { providerID: "opencode", id: "beam-free" } });
    expect(synthetics.length).toBe(1);
    expect(claimedSince("ses_exec_failed", startedBefore)).toBe("auto-failover");

    // Deduplicated if experimental.idle also fires for the same failed message
    await hooks.get("experimental.idle")({ sessionID: "ses_exec_failed" });
    expect(switched.length).toBe(2);
    expect(synthetics.length).toBe(1);

    // 3. experimental.step tracks freshStep so experimental.model.resolve never switches mid-tool-loop
    const future = Date.now() / 1000 + 3600;
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), JSON.stringify({
      "openai/gpt-6.3-astra": { cooldown_until: future },
    }));
    await hooks.get("retry")({
      sessionID: "ses_step_guard",
      agent: "build",
      attempt: 1,
      model: { providerID: "openai", id: "gpt-6.3-astra" },
      error: { type: "provider.rate-limit", status: 429, message: "rate limit" },
      decision: {},
    });
    expect(switched.length).toBe(3); // fell back to free ladder and recorded paidReturn

    // Cooldown clears mid-turn while session is on step 2 (first: false)
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");
    await hooks.get("experimental.step")({ sessionID: "ses_step_guard", first: false, messages: [] });
    await hooks.get("experimental.model.resolve")({
      sessionID: "ses_step_guard",
      agent: "build",
      kind: "primary",
      model: { providerID: "opencode", id: "beam-free" }, // note: no ev.step property in v2.6.7!
    });
    expect(switched.length).toBe(3); // blocked mid-tool-loop switch!

    // New turn starts (first: true) -> failback now fires cleanly!
    await hooks.get("experimental.step")({ sessionID: "ses_step_guard", first: true, messages: [] });
    await hooks.get("experimental.model.resolve")({
      sessionID: "ses_step_guard",
      agent: "build",
      kind: "primary",
      model: { providerID: "opencode", id: "beam-free" },
    });
    expect(switched.length).toBe(4);
    expect(switched[3].model).toEqual({ providerID: "openai", id: "gpt-6.3-astra" });

    cleanup();
    await new Promise((r) => setTimeout(r, 20));
    expect(streamClosed).toBe(true);
  });
});

describe("graphify.js permission-safe execute.after hook", () => {
  test("never registers execute.before and appends reminder in execute.after once per session with 500 LRU cap", async () => {
    const proj = mkTempDir("graphify-proj-");
    fs.mkdirSync(path.join(proj, "graphify-out"), { recursive: true });
    fs.writeFileSync(path.join(proj, "graphify-out", "graph.json"), "{}");

    const hooks = new Map();
    await graphify.setup({
      location: { directory: proj },
      tool: { hook: async (name, fn) => { hooks.set(name, fn); } },
    });

    expect(hooks.has("execute.before")).toBe(false);
    expect(hooks.has("execute.after")).toBe(true);

    const after = hooks.get("execute.after");
    const ev1 = { tool: "shell", sessionID: "ses_graph_1", status: "completed", result: "file1.js" };
    after(ev1);
    expect(ev1.result).toContain("file1.js");
    expect(ev1.result).toContain(REMINDER_NOTE.trim());

    // Second call in same session does not append again
    const ev2 = { tool: "grep", sessionID: "ses_graph_1", status: "completed", result: "match" };
    after(ev2);
    expect(ev2.result).toBe("match");

    // Works with OpenCode v2 Tool.Result { content: [{ type: "text", text }] } and event.output
    const ev3 = {
      tool: "read",
      sessionID: "ses_graph_2",
      status: "completed",
      result: { content: [{ type: "text", text: "contents" }] },
    };
    after(ev3);
    expect(ev3.result.content[0].text).toContain(REMINDER_NOTE.trim());

    const ev4 = { tool: "glob", sessionID: "ses_graph_3", output: "a.ts\nb.ts" };
    after(ev4);
    expect(ev4.output).toContain(REMINDER_NOTE.trim());

    // Also fires when first tool call of session is hashline_read or rlm_analyze, and skips errored calls
    const evErr = { tool: "hashline_read", sessionID: "ses_graph_hl", error: new Error("ENOENT"), result: "Error" };
    after(evErr);
    expect(evErr.result).toBe("Error");
    const evHl = { tool: "hashline_read", sessionID: "ses_graph_hl", status: "completed", result: { content: "1#AA|x" } };
    after(evHl);
    expect(evHl.result.content).toContain(REMINDER_NOTE.trim());

    // LRU Set cap at 500 entries
    for (let i = 0; i < 520; i++) {
      after({ tool: "shell", sessionID: `ses_graph_cap_${i}`, result: "ok" });
    }
    expect(globalThis.__graphifyReminded.size).toBeLessThanOrEqual(500);
  });
});

describe("rtk.ts immutability + undo-guard rtk unwrap, 25MB cap & excluded dirs", () => {
  test("rtk.ts has 0644 permissions and clones event.input rather than mutating shared object", async () => {
    const rtkFile = path.resolve(import.meta.dir, "../plugins/rtk.ts");
    const mode = fs.statSync(rtkFile).mode & 0o777;
    expect(mode).toBe(0o644);

    // Mock fake rtk binary on PATH to test setup hook cloning
    const binDir = mkTempDir("fake-rtk-");
    const fakeRtk = path.join(binDir, "rtk");
    fs.writeFileSync(
      fakeRtk,
      `#!/usr/bin/env bash
if [[ "$1" == "hook" && "$2" == "opencode" && "$3" == "--help" ]]; then exit 0; fi
echo '{"command":"rtk git status"}'
`,
      { mode: 0o755 }
    );
    const oldPath = process.env.PATH;
    const { _resetCachedRtkPath } = await import("../plugins/rtk.ts");
    _resetCachedRtkPath();
    process.env.PATH = `${binDir}${path.delimiter}${oldPath}`;
    try {
      let beforeHook;
      await rtkPlugin.setup({
        tool: { hook: async (name, fn) => { if (name === "execute.before") beforeHook = fn; } },
      });
      expect(typeof beforeHook).toBe("function");
      const sharedInput = { command: "git status", workdir: "/tmp" };
      const event = { tool: "shell", agent: "build", input: sharedInput };
      await beforeHook(event);
      expect(event.input.command).toBe("rtk git status");
      expect(event.input).not.toBe(sharedInput);
      expect(sharedInput.command).toBe("git status"); // original reference untouched!
    } finally {
      process.env.PATH = oldPath;
      _resetCachedRtkPath();
    }
  });

  test("undo-guard unwraps rtk / rtk proxy, enforces 25MB single-file cap, and skips node_modules/.venv/.git/.next", () => {
    const H = os.homedir();
    expect(MAX_SINGLE_FILE).toBe(25 * 1024 * 1024);
    expect(shellPaths("rtk rm -rf ~/.config/my-app").deleted).toContain(`${H}/.config/my-app`);
    expect(shellPaths("rtk proxy rm -rf ~/.config/my-app").deleted).toContain(`${H}/.config/my-app`);
    expect(shellPaths("rtk -C /tmp proxy sudo rm -f /etc/my.conf").deleted).toContain("/etc/my.conf");

    for (const excluded of [".git", "node_modules", "__pycache__", ".venv", "venv", "target", "dist", ".next"]) {
      expect(isProtected(`${H}/.config/app/${excluded}/file.js`)).toBe(false);
    }

    const srcRoot = mkTempDir("undo-src-");
    const undoRoot = mkTempDir("undo-dst-");
    const proj = path.join(srcRoot, "project");
    fs.mkdirSync(path.join(proj, "node_modules", "pkg"), { recursive: true });
    fs.mkdirSync(path.join(proj, ".venv", "lib"), { recursive: true });
    fs.mkdirSync(path.join(proj, ".git", "objects"), { recursive: true });
    fs.mkdirSync(path.join(proj, ".next", "cache"), { recursive: true });
    fs.writeFileSync(path.join(proj, "settings.json"), '{"ok":true}\n');
    fs.writeFileSync(path.join(proj, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
    fs.writeFileSync(path.join(proj, ".venv", "lib", "site.py"), "x = 1\n");
    fs.writeFileSync(path.join(proj, ".git", "objects", "pack"), "pack");
    fs.writeFileSync(path.join(proj, ".next", "cache", " chunk"), "chunk");

    // Create a sparse >25 MB video file inside the project and standalone
    const bigVideo = path.join(proj, "recording.mp4");
    const fd = fs.openSync(bigVideo, "w");
    fs.ftruncateSync(fd, MAX_SINGLE_FILE + 1024);
    fs.closeSync(fd);

    const standaloneVideo = path.join(srcRoot, "huge.mp4");
    const fd2 = fs.openSync(standaloneVideo, "w");
    fs.ftruncateSync(fd2, MAX_SINGLE_FILE + 4096);
    fs.closeSync(fd2);

    const res = backup([proj, standaloneVideo], { sessionID: "ses_captest", why: "rm -rf", root: undoRoot });
    expect(res.saved).toEqual([proj]);
    expect(res.skipped.some((s) => s.includes("recording.mp4"))).toBe(true);
    expect(res.skipped.some((s) => s.includes("huge.mp4"))).toBe(true);

    // Config file is backed up, while giant video and generated dirs are absent from undo backup!
    expect(fs.existsSync(path.join(res.dir, proj, "settings.json"))).toBe(true);
    expect(fs.existsSync(path.join(res.dir, proj, "recording.mp4"))).toBe(false);
    expect(fs.existsSync(path.join(res.dir, proj, "node_modules"))).toBe(false);
    expect(fs.existsSync(path.join(res.dir, proj, ".venv"))).toBe(false);
    expect(fs.existsSync(path.join(res.dir, proj, ".git"))).toBe(false);
    expect(fs.existsSync(path.join(res.dir, proj, ".next"))).toBe(false);
  });
});

describe("approval-gate + tab-guard refund, subagent-dedupe, godot-headless, verify-claims & reviewer_eval", () => {
  test("approval-gate refunds single-use approval on tab-guard / circuit-breaker output without counting against MAX_REFUNDS", () => {
    const code = `await tools["my-browser"].browser_click({ element: "Post button", target: "e512" });`;
    const st = foldGate(null, [
      { type: "user", text: "post update" },
      {
        type: "assistant",
        content: [{
          type: "tool",
          name: "execute",
          state: {
            input: { code: "snapshot" },
            content: [{ type: "text", text: '### Page\n- Page URL: https://www.linkedin.com/feed/\n```yaml\n  - button "Post" [ref=e512]\n```' }],
          },
        }],
      },
      {
        type: "assistant",
        content: [{
          type: "tool",
          name: "execute",
          state: {
            input: { code: "click" },
            content: [{ type: "text", text: gateHeldMsg([{ what: "click", why: "test" }], "www.linkedin.com") }],
          },
        }],
      },
      { type: "assistant", content: [{ type: "text", text: "Shall I post it?" }] },
      { type: "user", id: "u_tab_refund", text: "yes" },
    ]);

    // Hold 5 times in a row via tab-guard and circuit breaker (> MAX_REFUNDS = 3!)
    for (let i = 1; i <= 5; i++) {
      const id = `call_tg_${i}`;
      expect(decideGate({ tool: "execute", sessionID: "ses_refund", id, input: { code } }, { state: st })).toBeNull();
      const msg = i % 2 === 1
        ? `${TAB_GUARD_TAG} (harness, not the user)] Nothing ran: user's own tab`
        : "[HARNESS CIRCUIT BREAKER] Tool loop interrupted";
      expect(settleGate({
        id,
        sessionID: "ses_refund",
        status: "completed",
        result: { content: [{ type: "text", text: msg }] },
      })).toBe(true);
    }

    // Approval is still unspent for the real click, and spent once it actually runs!
    expect(decideGate({ tool: "execute", sessionID: "ses_refund", id: "call_real", input: { code } }, { state: st })).toBeNull();
    expect(settleGate({
      id: "call_real",
      sessionID: "ses_refund",
      status: "completed",
      result: { content: [{ type: "text", text: "Clicked Post" }] },
    })).toBe(false);
    expect(decideGate({ tool: "execute", sessionID: "ses_refund", id: "call_repeat", input: { code } }, { state: st })?.repeat).toBe(true);
  });

  test("subagent-dedupe preserves allowed vision/configured agent models when input.model is omitted and supports ctx.options.routingPolicy", async () => {
    const policy = {
      version: 1,
      routingProfile: "subscription-saver",
      providers: ["omniroute", "opencode"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    };
    const evVision = { tool: "task", sessionID: "ses_vis", input: { subagent_type: "vision", prompt: "Inspect chart.png" } };
    expect(routeChild(evVision, policy)).toBeNull();
    expect(evVision.input.model).toBeUndefined(); // vision's configured multimodal model is preserved!

    // Disallowed explicit model IS overridden
    const evPaid = {
      tool: "subagent",
      sessionID: "ses_paid_sub",
      input: { agent: "explorer", model: "openai/gpt-6.3-astra", prompt: "Find auth routes" },
    };
    expect(routeChild(evPaid, policy)).toBeNull();
    expect(evPaid.input.model).toBeDefined();
    expect(evPaid.input.model.startsWith("openai/")).toBe(false);

    // Single-arg V2 setup(ctx) reads ctx.options.routingPolicy
    let before;
    await subagentDedupe.setup({
      options: { routingPolicy: { version: 1, routingProfile: "free-only", providers: [], localModels: [], paidModels: [], paidActions: [] } },
      tool: { hook: async (name, fn) => { if (name === "execute.before") before = fn; } },
    });
    const blocked = before({ tool: "task", sessionID: "ses_blk", input: { subagent_type: "vision", prompt: "x" } });
    expect(blocked.tool).toBe("execute");
    expect(blocked.input.code).toContain("Delegation blocked");

    // Per-session seen map is capped at 200
    for (let i = 0; i < 220; i++) {
      expect(decideSubagent({ tool: "task", sessionID: "ses_cap_200", id: `id_${i}`, input: { subagent_type: "explorer", prompt: `p_${i}` } })).toBeNull();
    }
    // Earliest entry (p_0) was evicted after 200 entries
    expect(decideSubagent({ tool: "task", sessionID: "ses_cap_200", id: "id_again", input: { subagent_type: "explorer", prompt: "p_0" } })).toBeNull();
  });

  test("godot-headless handles multiline scripts, timeout [flags] <sec> prefixes, and both shell and bash tool hooks", async () => {
    const script = "cd game\ngodot4 -s test.gd\ntimeout -k 5 30s godot --path . --quit-after 2\ntimeout --preserve-status --signal=TERM 60 /usr/bin/godot4 res://main.tscn";
    expect(headless(script)).toBe(
      "cd game\ngodot4 --headless -s test.gd\ntimeout -k 5 30s godot --headless --path . --quit-after 2\ntimeout --preserve-status --signal=TERM 60 /usr/bin/godot4 --headless res://main.tscn"
    );
    const godotPlugin = (await import("../plugins/godot-headless.js")).default;
    let beforeHook;
    await godotPlugin.setup({
      tool: { hook: async (name, fn) => { if (name === "execute.before") beforeHook = fn; } },
    });
    for (const toolName of ["shell", "bash", "Bash"]) {
      const ev = { tool: toolName, input: { command: "godot4 -s test.gd" } };
      beforeHook(ev);
      expect(ev.input.command).toBe("godot4 --headless -s test.gd");
    }
  });

  test("verify-claims aborts idle on assistant error, respects OMNIROUTE_URL, and reviewer_eval never overwrites non-empty ranking with []", async () => {
    process.env.OMNIROUTE_URL = "http://127.0.0.1:29999";
    const ep = reviewerEndpoint("omniroute/gemini/gemini-3-flash-preview");
    expect(ep.url).toBe("http://127.0.0.1:29999/v1/chat/completions");
    expect(ep.model).toBe("gemini/gemini-3-flash-preview"); // stripped leading omniroute/
    expect(ep.maxTokens).toBe(12000); // high enough for reasoning models
    expect(omnirouteModelsUrl(process.env)).toBe("http://127.0.0.1:29999/v1/models");

    const hooks = new Map();
    const synthetics = [];
    await verifyClaims.setup({
      session: {
        hook: async (name, fn) => { hooks.set(name, fn); },
        synthetic: async (arg) => { synthetics.push(arg); },
        context: async () => [
          { type: "user", id: "u1", text: "fix my config", time: { created: Date.now() } },
          {
            type: "assistant",
            id: "a_err",
            agent: "build",
            finish: "error",
            error: { type: "provider.rate-limit", message: "429" },
            content: [{ type: "text", text: "Fixed: edited ~/.config/foo" }],
          },
        ],
      },
    });
    await hooks.get("experimental.idle")({ sessionID: "ses_vc_err", background: [] });
    expect(synthetics.length).toBe(0); // aborted immediately because finish === "error"!

    const dir = mkTempDir("rev-eval-");
    const outFile = path.join(dir, "reviewer-ranking.json");
    const prevRows = [{ model: "omni-review", score: 0.9, median_ms: 1200, wrong: [] }];
    expect(saveRanking(outFile, prevRows, [], 10)).toBe(true);
    expect(loadPreviousRanking(outFile)).toEqual(prevRows);
    // Refuse to overwrite with empty ranking when prevRows is non-empty
    expect(saveRanking(outFile, [], prevRows, 10)).toBe(false);
    expect(loadPreviousRanking(outFile)).toEqual(prevRows);
  });
});
