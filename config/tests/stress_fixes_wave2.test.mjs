// Regression tests for Wave 2 stress-test fixes (chaos + E2E + forensics).
// Run: bun test --timeout 15000 config/tests/stress_fixes_wave2.test.mjs
import { describe, test, expect, afterEach } from "bun:test";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Database } from "bun:sqlite";

import { ThrashCircuitBreaker } from "../plugins/context-engine/guards.mjs";
import { Vision } from "../plugins/context-engine/vision.mjs";
import { hasVisionTranscript } from "../plugins/context-engine/media.mjs";
import { SessionHandoffCoordinator, isNotFoundError } from "../plugins/context-engine/session-handoff.mjs";
import { redactSecrets, scrubToolResultEvent, scrubPatterns } from "../plugins/context-engine/secrets.mjs";
import { AnswerCheck, unfinishedIssues } from "../plugins/context-engine/answercheck.mjs";
import { Lessons, parseLessonRules } from "../plugins/context-engine/lessons.mjs";
import { resolveOpencodeDb } from "../plugins/context-engine/index.js";
import {
  detectIntroducedStubs,
  transcript,
  review,
  isCooling,
} from "../plugins/verify-claims/index.js";

const CFG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SEE_BIN = path.join(CFG_DIR, "bin", "see");
const tmpDirs = [];

function mkTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length) {
    const d = tmpDirs.pop();
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

// ============================================================================
// Fix 1: ThrashCircuitBreaker false-positive on 4 unrelated failing tool calls
// ============================================================================

describe("Fix 1: ThrashCircuitBreaker ping-pong requires sameAlternating", () => {
  test("4 completely unrelated failing tool calls do NOT trigger Ping-pong loop hold", () => {
    const breaker = new ThrashCircuitBreaker();
    const sid = "ses_unrelated_4";
    breaker.onUserTurn(sid, "u1");

    const steps = [
      { tool: "shell", input: { command: "git status" }, err: "fatal: not a git repository" },
      { tool: "edit", input: { filePath: "/repo/a.js", oldString: "x", newString: "y" }, err: "oldString not found" },
      { tool: "shell", input: { command: "pytest tests/unit" }, err: "AssertionError: 1 != 2" },
      { tool: "edit", input: { filePath: "/repo/b.js", oldString: "p", newString: "q" }, err: "oldString not found" },
    ];
    steps.forEach((s, idx) => {
      const ev = { id: `u_${idx}`, sessionID: sid, tool: s.tool, input: { ...s.input } };
      breaker.beforeExecute(ev);
      if (s.tool === "shell") {
        breaker.afterExecute({ ...ev, status: "completed", result: { metadata: { exit: 1 }, output: s.err } });
      } else {
        breaker.afterExecute({ ...ev, status: "error", error: { message: s.err } });
      }
    });

    // Next distinct or repeated step must NOT be held with a fake Ping-pong loop hold
    const nextShell = { id: "u_next", sessionID: sid, tool: "shell", input: { command: "pytest tests/unit" } };
    breaker.beforeExecute(nextShell);
    expect(nextShell.input.command).toBe("pytest tests/unit");
    expect(breaker.consumeRecentTrip(sid)).toBe(false);
  });

  test("A, A, B, B non-alternating failures do NOT trigger Ping-pong loop hold, while true A<->B<->A<->B still does", () => {
    const breaker = new ThrashCircuitBreaker();
    const sid = "ses_aabb_vs_abab";
    breaker.onUserTurn(sid, "u1");

    const aabb = [
      { tool: "shell", input: { command: "cmd-a" }, err: "err-a" },
      { tool: "shell", input: { command: "cmd-a" }, err: "err-a" },
      { tool: "shell", input: { command: "cmd-b" }, err: "err-b" },
      { tool: "shell", input: { command: "cmd-b" }, err: "err-b" },
    ];
    aabb.forEach((s, idx) => {
      const ev = { id: `ab_${idx}`, sessionID: sid, tool: s.tool, input: { ...s.input } };
      breaker.beforeExecute(ev);
      breaker.afterExecute({ ...ev, status: "completed", result: { metadata: { exit: 1 }, output: s.err } });
    });
    const probe = { id: "ab_next", sessionID: sid, tool: "shell", input: { command: "cmd-a" } };
    breaker.beforeExecute(probe);
    expect(probe.input.command).toBe("cmd-a");

    // True A <-> B <-> A <-> B ping-pong still trips the breaker
    breaker.onUserTurn(sid, "u2");
    const abab = [
      { tool: "shell", input: { command: "npm run build" }, err: "missing dist" },
      { tool: "shell", input: { command: "npm test" }, err: "cannot find dist" },
      { tool: "shell", input: { command: "npm run build" }, err: "missing dist" },
      { tool: "shell", input: { command: "npm test" }, err: "cannot find dist" },
    ];
    abab.forEach((s, idx) => {
      const ev = { id: `pp_${idx}`, sessionID: sid, tool: s.tool, input: { ...s.input } };
      breaker.beforeExecute(ev);
      breaker.afterExecute({ ...ev, status: "completed", result: { metadata: { exit: 1 }, output: s.err } });
    });
    const held = { id: "pp_held", sessionID: sid, tool: "shell", input: { command: "npm run build" } };
    breaker.beforeExecute(held);
    expect(held.input.command).toContain("Ping-pong loop hold");
  });
});

// ============================================================================
// Fix 2: bin/see dva/* exclusion, stale ranking filter, gateway vision combos,
//        wall-clock budget, and Vision.read() sync fs crash recovery
// ============================================================================

describe("Fix 2: bin/see calibration/ranking/budget & Vision.read() sync fs safety", () => {
  test("bin/see excludes dva/* from candidates/auto, filters stale >7d winners, and puts declared omni-vision/auto/vision before direct NVIDIA routes", () => {
    const dir = mkTmp("see-stale-dva-");
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "free-only",
      providers: ["omniroute", "nvidia"],
      localModels: [],
      nonFreeModels: [],
      paidModels: [],
      paidActions: [],
      excludedModels: [],
    }));
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({
      providers: {
        omniroute: {
          models: {
            "omni-vision": { name: "Omni Vision", modalities: { input: ["text", "image"] } },
            "auto/vision": { name: "Auto Vision", modalities: { input: ["text", "image"] } },
          },
        },
        nvidia: {
          env: ["NVIDIA_API_KEY"],
          settings: { baseURL: "https://integrate.api.nvidia.com/v1" },
          models: {
            "nvidia/nemotron-3.5-super-vl-120b-a12b": { name: "Nemotron VL", modalities: { input: ["text", "image"] } },
          },
        },
      },
    }));
    fs.writeFileSync(path.join(dir, "free-models.env"), "NVIDIA_API_KEY=nvapi-test-key-for-direct-fallback-123456\n");

    const now = Math.floor(Date.now() / 1000);
    const fiftyNineDaysAgo = now - 59 * 86400;
    fs.writeFileSync(path.join(dir, "state", "vision-models.json"), JSON.stringify({
      models: {
        // Stale winner from 59 days ago — MUST be filtered out even though rk.at is today!
        "stale/old-winner": { runs: [{ score: 1.0, latency: 2.0, at: fiftyNineDaysAgo }] },
        // Recent broken dva/* probe that refreshed rk.at today
        "dva/claude-sonnet-4-6": { runs: [{ score: 0.9, latency: 1.0, at: now }] },
        "dva/claude-opus-4-6": { runs: [{ score: 0.0, latency: 1.0, at: now }] },
      },
      at: now,
    }));

    const script = path.join(dir, "check_see.py");
    fs.writeFileSync(script, `
import importlib.machinery, importlib.util, json, os
loader = importlib.machinery.SourceFileLoader("see_mod", os.environ["SEE_PATH"])
spec = importlib.util.spec_from_loader("see_mod", loader)
see = importlib.util.module_from_spec(spec); loader.exec_module(see)
see.subprocess.Popen = lambda *a, **k: None
see.gateway_models = lambda k: [
    "dva/claude-sonnet-4-6",
    "dva/claude-opus-4-6",
    "omni-vision",
    "auto/vision",
    "gemini/gemini-3-flash-preview",
]
see.models_dev = lambda: {"gemini-3-flash": True, "claude-sonnet-4-6": True}

cands = see.candidates("k", calibrate=True)
rk = see.load_ranking()
ranked_models = [m for m, _, _ in see.ranked(rk, 0.7)]
order = see.model_order("k")
print(json.dumps({
    "cands": cands,
    "ranked": ranked_models,
    "order": order,
    "explicit_dva_allowed": see.vision_allowed("dva/claude-sonnet-4-6", calibrate=False),
}))
`);
    const res = spawnSync("python3", [script], {
      encoding: "utf-8",
      env: { ...process.env, OPENCODE_CONFIG_DIR: dir, OMNIROUTE_API_KEY: "gw-key", SEE_PATH: SEE_BIN },
    });
    expect(res.status).toBe(0);
    const data = JSON.parse(res.stdout.trim().split("\n").pop());

    // 1. dva/* excluded from candidates & ranked & model_order, but still allowed if explicitly requested
    const candIds = data.cands.map(([m]) => m);
    expect(candIds).not.toContain("dva/claude-sonnet-4-6");
    expect(candIds).not.toContain("dva/claude-opus-4-6");
    expect(data.explicit_dva_allowed).toBe(true);

    // 2. 59-day-old winner and dva/* are BOTH filtered out of ranked()
    expect(data.ranked).toEqual([]);

    // 3. Declared gateway vision combos (omni-vision, auto/vision) appear BEFORE direct nvidia route
    const idxOmniVision = data.order.indexOf("omni-vision");
    const idxAutoVision = data.order.indexOf("auto/vision");
    const idxDirectNvidia = data.order.indexOf("nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b");
    expect(idxOmniVision).toBe(0);
    expect(idxAutoVision).toBe(1);
    expect(idxDirectNvidia).toBeGreaterThan(idxAutoVision);
    expect(data.order).not.toContain("stale/old-winner");
    expect(data.order).not.toContain("dva/claude-sonnet-4-6");
  });

  test("bin/see enforces total wall-clock budget across hanging fallback attempts instead of crawling to SIGKILL", async () => {
    const dir = mkTmp("see-budget-");
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });

    // Hung TCP server that accepts connections and never sends any bytes
    const hungSockets = [];
    const hungServer = net.createServer((sock) => { hungSockets.push(sock); });
    await new Promise((resolve) => hungServer.listen(0, "127.0.0.1", resolve));
    const hungPort = hungServer.address().port;

    try {
      fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({
        providers: {
          hang1: {
            env: ["HANG1_API_KEY"],
            settings: { baseURL: `http://127.0.0.1:${hungPort}/v1` },
            models: { "vl-a": { modalities: { input: ["text", "image"] } } },
          },
          hang2: {
            env: ["HANG2_API_KEY"],
            settings: { baseURL: `http://127.0.0.1:${hungPort}/v1` },
            models: { "vl-b": { modalities: { input: ["text", "image"] } } },
          },
          hang3: {
            env: ["HANG3_API_KEY"],
            settings: { baseURL: `http://127.0.0.1:${hungPort}/v1` },
            models: { "vl-c": { modalities: { input: ["text", "image"] } } },
          },
          hang4: {
            env: ["HANG4_API_KEY"],
            settings: { baseURL: `http://127.0.0.1:${hungPort}/v1` },
            models: { "vl-d": { modalities: { input: ["text", "image"] } } },
          },
        },
      }));
      fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
        version: 1,
        routingProfile: "free-only",
        providers: ["hang1", "hang2", "hang3", "hang4"],
        localModels: ["hang1/vl-a", "hang2/vl-b", "hang3/vl-c", "hang4/vl-d"],
        nonFreeModels: [],
        paidModels: [],
        paidActions: [],
        excludedModels: [],
      }));
      fs.writeFileSync(
        path.join(dir, "free-models.env"),
        "HANG1_API_KEY=k1\nHANG2_API_KEY=k2\nHANG3_API_KEY=k3\nHANG4_API_KEY=k4\n",
      );

      const png = path.join(dir, "img.png");
      spawnSync("python3", ["-c", `from PIL import Image; Image.new("RGB", (24, 24), "white").save(${JSON.stringify(png)})`]);

      const t0 = performance.now();
      const proc = Bun.spawn(["python3", SEE_BIN, png, "describe", "--model", "auto", "--timeout", "3"], {
        env: { ...process.env, OPENCODE_CONFIG_DIR: dir, OMNIROUTE_API_KEY: "" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [, stderr, status] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      const elapsedMs = performance.now() - t0;

      // Without a total budget, 4 hanging models at --timeout 3 would crawl for 12s+.
      // With the total wall-clock budget, it exits cleanly right around 3s!
      expect(status).not.toBe(0);
      expect(elapsedMs).toBeLessThan(6500);
      expect(stderr).toContain("total wall-clock budget");
    } finally {
      for (const s of hungSockets) { try { s.destroy(); } catch {} }
      hungServer.close();
    }
  });

  test("Vision.read() catches sync fs errors without rejecting or poisoning this.pending, keeps tags distinct, and aligns kill timer to 55s", async () => {
    const dir = mkTmp("vision-fs-err-");
    // Create a regular file where scratch directory should be -> mkdirSync throws ENOTDIR/EEXIST
    const blockingFile = path.join(dir, "blocked-scratch");
    fs.writeFileSync(blockingFile, "not a directory");
    const scratchPath = path.join(blockingFile, "sub");

    const fakeSee = path.join(dir, "see");
    fs.writeFileSync(fakeSee, `#!/bin/sh\necho "OCR_AFTER_RECOVER"\n`, { mode: 0o755 });

    const logs = [];
    const v = new Vision({
      seeBin: fakeSee,
      cachePath: path.join(dir, "cache.json"),
      scratch: scratchPath,
      log: (m) => logs.push(m),
      failureTtlMs: 0,
    });

    const msgs = [{
      role: "user",
      content: [
        { type: "text", text: "read this" },
        { type: "image", data: Buffer.from("img-bytes-fs-test").toString("base64"), filename: "shot.png" },
      ],
    }];

    // Must resolve cleanly (never throw out of context hook) and leave pending empty
    const out = await v.annotate(msgs, { model: "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b" });
    expect(v.pending.size).toBe(0);
    expect(logs.some((l) => /scratch\/spawn error/i.test(l))).toBe(true);
    const joined = out[0].content.map((p) => p.text || "").join("\n");
    expect(joined).toContain('<image_visibility_warning file="shot.png">');
    expect(joined).not.toContain("<image_transcript");
    expect(hasVisionTranscript(out)).toBe(false);

    // Unblock scratch path -> retry succeeds cleanly (proving this.pending was NOT poisoned)
    fs.rmSync(blockingFile);
    const recovered = await v.annotate(msgs, { model: "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b" });
    expect(v.pending.size).toBe(0);
    const recText = recovered[0].content.map((p) => p.text || "").join("\n");
    expect(recText).toContain('<image_transcript file="shot.png">');
    expect(recText).toContain("OCR_AFTER_RECOVER");
    expect(hasVisionTranscript(recovered)).toBe(true);

    // Verify 55s safety kill timer alignment in vision.mjs source
    const visionSrc = fs.readFileSync(path.join(CFG_DIR, "plugins/context-engine/vision.mjs"), "utf-8");
    expect(visionSrc).toContain("55_000");
    expect(visionSrc).not.toContain("100000");
  });
});

// ============================================================================
// Fix 3: session-handoff Effect/TS error._tag: "SessionNotFoundError"
// ============================================================================

describe("Fix 3: session-handoff recognizes Effect/TS _tag SessionNotFoundError", () => {
  test("isNotFoundError handles _tag, cause._tag, NotFoundError, name, and 404", () => {
    expect(isNotFoundError({ name: "Error", _tag: "SessionNotFoundError" })).toBe(true);
    expect(isNotFoundError({ name: "Error", cause: { _tag: "SessionNotFoundError" } })).toBe(true);
    expect(isNotFoundError({ _tag: "NotFoundError" })).toBe(true);
    expect(isNotFoundError({ name: "SessionNotFoundError" })).toBe(true);
    expect(isNotFoundError({ status: 404 })).toBe(true);
    expect(isNotFoundError({ statusCode: 404 })).toBe(true);
    expect(isNotFoundError({ _tag: "PermissionDeniedError", status: 403 })).toBe(false);
    expect(isNotFoundError(new Error("generic failure"))).toBe(false);
  });

  test("SessionHandoffCoordinator.create() succeeds when session.get throws Effect _tag or cause._tag SessionNotFoundError", async () => {
    const workDir = process.cwd();
    for (const notFoundErr of [
      Object.assign(new Error("Session not found"), { _tag: "SessionNotFoundError" }),
      Object.assign(new Error("Wrapped not found"), { cause: { _tag: "SessionNotFoundError" } }),
    ]) {
      let created = null;
      const session = {
        get: async ({ sessionID }) => {
          if (sessionID === "ses_src_effect") return { location: { directory: workDir } };
          if (created && created.id === sessionID) return created;
          throw notFoundErr;
        },
        create: async (req) => { created = req; return req; },
        synthetic: async () => {},
      };
      const coord = new SessionHandoffCoordinator({ session });
      const res = await coord.create({
        sourceSessionID: "ses_src_effect",
        workDir,
        turn: "u-effect",
        handoffPath: "/tmp/handoff.yaml",
        yaml: "last_user_goal: resume work\n",
      });
      expect(res).not.toBeNull();
      expect(res.link).toBe(`opencode://session/${created.id}`);
    }
  });
});

// ============================================================================
// Fix 4: verify-claims stub ancestor dir, reviewer cooldown, & image_transcript
// ============================================================================

describe("Fix 4: verify-claims reliability fixes", () => {
  test("detectIntroducedStubs checks repo-relative path ONLY so workspaces inside /tmp/test/ or /tests/ still catch production stubs", async () => {
    const root = mkTmp("vc-ancestor-");
    const workspace = path.join(root, "test", "my-app");
    fs.mkdirSync(path.join(workspace, "src"), { recursive: true });
    fs.mkdirSync(path.join(workspace, "tests"), { recursive: true });

    const prodFile = path.join(workspace, "src", "feature.js");
    fs.writeFileSync(prodFile, 'export function run() {\n  throw new Error("not implemented");\n}\n');
    const testFile = path.join(workspace, "tests", "feature.test.js");
    fs.writeFileSync(testFile, 'export function mock() {\n  throw new Error("not implemented");\n}\n');

    // Production file inside an ancestor `/test/` directory MUST still be flagged!
    const prodHits = await detectIntroducedStubs([prodFile], "Implemented feature and everything is done!", workspace);
    expect(prodHits.length).toBeGreaterThan(0);
    expect(prodHits[0].file).toBe(path.join("src", "feature.js"));

    // Actual test file inside workspace MUST still be skipped!
    const testHits = await detectIntroducedStubs([testFile], "Implemented feature and everything is done!", workspace);
    expect(testHits).toEqual([]);
  });

  test("review() cools down reviewers on TimeoutError, AbortError, and truncated/finish:length replies, and prompts verdict FIRST", async () => {
    const origFetch = globalThis.fetch;
    const origKey = process.env.OMNIROUTE_API_KEY;
    process.env.OMNIROUTE_API_KEY = "test-key";
    const capturedPrompts = [];
    const policy = {
      version: 1,
      routingProfile: "free-only",
      providers: ["omniroute"],
      localModels: [],
      nonFreeModels: [],
      paidModels: [],
      paidActions: [],
      excludedModels: [],
      weakModels: [],
    };
    const sampleTurn = [
      { type: "user", text: "fix the bug" },
      { type: "assistant", content: [{ type: "text", text: "Fixed it." }] },
    ];

    try {
      // 1. TimeoutError -> cools down model
      globalThis.fetch = async (_url, opts) => {
        capturedPrompts.push(JSON.parse(opts.body).messages[0].content);
        const err = new Error("The operation timed out");
        err.name = "TimeoutError";
        throw err;
      };
      const mTimeout = `timeout-reviewer-${Date.now()}`;
      expect(await review(sampleTurn, [mTimeout], policy)).toBeNull();
      expect(isCooling(mTimeout)).toBe(true);

      // Prompt requires "verdict" FIRST and recognizes USER IMAGE TRANSCRIPT
      expect(capturedPrompts[0]).toMatch(/Output "verdict" as the VERY FIRST key/i);
      expect(capturedPrompts[0]).toContain("USER IMAGE TRANSCRIPT");

      // 2. AbortError -> cools down model
      globalThis.fetch = async () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        throw err;
      };
      const mAbort = `abort-reviewer-${Date.now()}`;
      expect(await review(sampleTurn, [mAbort], policy)).toBeNull();
      expect(isCooling(mAbort)).toBe(true);

      // 3. Truncated finish_reason="length" with no usable verdict -> cools down model
      globalThis.fetch = async () =>
        new Response(JSON.stringify({
          model: "trunc-model",
          choices: [{ finish_reason: "length", message: { content: '{"claims":[{"claim":"truncated before verdict"' } }],
        }), { status: 200 });
      const mTrunc = `trunc-reviewer-${Date.now()}`;
      expect(await review(sampleTurn, [mTrunc], policy)).toBeNull();
      expect(isCooling(mTrunc)).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
      if (origKey === undefined) delete process.env.OMNIROUTE_API_KEY;
      else process.env.OMNIROUTE_API_KEY = origKey;
    }
  });

  test("transcript() includes <image_transcript> from inline user content/text AND from state/vision-cache.json", () => {
    // A. Inline <image_transcript> in user m.content[]
    const turnInlinePart = [
      {
        type: "user",
        text: "What command is in the screenshot?",
        content: [
          { type: "text", text: "What command is in the screenshot?" },
          { type: "text", text: '<image_transcript file="shot.png">\nbun test config/tests/demo.test.mjs\n</image_transcript>' },
        ],
      },
      { type: "assistant", content: [{ type: "text", text: "The screenshot shows `bun test config/tests/demo.test.mjs`." }] },
    ];
    const tA = transcript(turnInlinePart);
    expect(tA).toContain("USER IMAGE TRANSCRIPT");
    expect(tA).toContain("bun test config/tests/demo.test.mjs");

    // B. Inline <image_transcript> in user m.text
    const turnInlineText = [
      {
        type: "user",
        text: 'Check this\n<image_transcript file="err.png">\nERROR: ECONNREFUSED 20128\n</image_transcript>',
      },
      { type: "assistant", content: [{ type: "text", text: "It failed with ECONNREFUSED 20128." }] },
    ];
    const tB = transcript(turnInlineText);
    expect(tB).toContain("USER IMAGE TRANSCRIPT");
    expect(tB).toContain("ECONNREFUSED 20128");

    // C. Stored user message with m.files[] image + cached transcript in state/vision-cache.json
    const cfgDir = mkTmp("vc-vision-cache-");
    const prevCfg = process.env.OPENCODE_CONFIG_DIR;
    process.env.OPENCODE_CONFIG_DIR = cfgDir;
    try {
      const b64 = Buffer.from("fake-screenshot-bytes-for-cache-test").toString("base64");
      const hash = crypto.createHash("sha256").update(b64).digest("hex").slice(0, 32);
      fs.mkdirSync(path.join(cfgDir, "state"), { recursive: true });
      fs.writeFileSync(
        path.join(cfgDir, "state", "vision-cache.json"),
        JSON.stringify({ [hash]: "Terminal output: bun test --timeout 15000 passed (42/42)" }),
      );
      const turnCached = [
        {
          type: "user",
          text: "Quote the test command from the screenshot.",
          files: [{ mime: "image/png", data: b64, filename: "img_seq_1328.png" }],
        },
        { type: "assistant", content: [{ type: "text", text: "It ran `bun test --timeout 15000` (42/42)." }] },
      ];
      const tC = transcript(turnCached);
      expect(tC).toContain("USER IMAGE TRANSCRIPT");
      expect(tC).toContain("bun test --timeout 15000 passed (42/42)");
    } finally {
      if (prevCfg === undefined) delete process.env.OPENCODE_CONFIG_DIR;
      else process.env.OPENCODE_CONFIG_DIR = prevCfg;
    }
  });
});

// ============================================================================
// Fix 5: Detect plain-text fake tool calls & XKiro server-side tool-exec leaks
// ============================================================================

describe("Fix 5: answercheck detects fake tool calls and XKiro server-side tool-exec leaks", () => {
  test("unfinishedIssues flags literal fake tool-call syntax and XKiro leaks, ignoring quoted code examples", () => {
    expect(unfinishedIssues('[Assistant tool call]: read({"path":"/etc/hosts"})')).toHaveLength(1);
    expect(unfinishedIssues("<system>The system is invoked with tool recipient\nshell")).toHaveLength(1);
    expect(unfinishedIssues("⚠ Could not execute tool(s): shell")).toHaveLength(1);
    expect(unfinishedIssues("⚠️ Could not execute tool(s): read, edit")).toHaveLength(1);
    expect(unfinishedIssues("Could not execute tool(s): grep")).toHaveLength(1);
    expect(unfinishedIssues('<tool_call>{"name":"shell","arguments":{"command":"ls"}}</tool_call>')).toHaveLength(1);

    // Inline backtick or fenced code block docs should NOT false-positive
    expect(unfinishedIssues("Fixed detection for `[Assistant tool call]:` and `⚠ Could not execute tool(s):` in answercheck.")).toHaveLength(0);
    expect(unfinishedIssues("Example log:\n```\n⚠ Could not execute tool(s): shell\n```\nAll done.")).toHaveLength(0);
  });

  test("AnswerCheck.onIdle sends synthetic nudge when assistant stops with XKiro server-side tool-exec leak", async () => {
    const dir = mkTmp("ac-xkiro-");
    const dbPath = path.join(dir, "opencode.db");
    const db = new Database(dbPath);
    db.run("CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT)");
    db.run("CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, data TEXT)");
    db.run("INSERT INTO session_v2 VALUES ('ses_xkiro', NULL)");
    db.run("INSERT INTO session_message VALUES ('u1', 'ses_xkiro', 'user', 1, ?)", [JSON.stringify({ text: "List files in repo" })]);
    db.run("INSERT INTO session_message VALUES ('a1', 'ses_xkiro', 'assistant', 2, ?)", [
      JSON.stringify({ agent: "build", finish: "stop", content: [{ type: "text", text: "⚠ Could not execute tool(s): shell" }] }),
    ]);
    db.close();

    const sent = [];
    const checker = new AnswerCheck({
      dbPath,
      synthetic: async (payload) => { sent.push(payload); },
    });
    const res = await checker.onIdle({ sessionID: "ses_xkiro" });
    expect(res?.issues?.length).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("Could not execute tool(s):");
  });
});

// ============================================================================
// Fix 6: Pattern-based secret redaction for unconfigured real-looking API keys
// ============================================================================

describe("Fix 6: secrets.mjs pattern-based redaction for unconfigured API keys", () => {
  const TOKENS = {
    anthropic: "sk-ant-api03-UnconfiguredKey9876543210abcdef",
    ghp: "ghp_UnconfiguredGitHubToken1234567890abcd",
    ghPat: "github_pat_11ABCDEFG0123456789_abcdefghijklmnop",
    awsLive: "AKIA9X8Y7Z6W5V4U3T2S",
    nvidia: "nvapi-UnconfiguredNvidiaKey1234567890abcdef",
    openai: "sk-proj-UnconfiguredOpenAIKey9876543210ab",
    openrouter: "sk-or-v1-abcdef0123456789abcdef0123456789",
  };
  const DOC_PLACEHOLDER = "AKIAIOSFODNN7EXAMPLE";

  test("redactSecrets and scrubToolResultEvent redact all 7 unconfigured token prefixes even with secrets=[], while skipping AWS doc placeholders", () => {
    const blob = [
      `ANTHROPIC=${TOKENS.anthropic}`,
      `GH=${TOKENS.ghp}`,
      `GHPAT=${TOKENS.ghPat}`,
      `AWS=${TOKENS.awsLive}`,
      `AWS_DOC=${DOC_PLACEHOLDER}`,
      `NV=${TOKENS.nvidia}`,
      `OAI=${TOKENS.openai}`,
      `OR=${TOKENS.openrouter}`,
    ].join("\n");

    // 1. scrubToolResultEvent with empty secrets[]
    const ev = { tool: "shell", input: { command: "cat app.log" }, output: blob };
    const scrubbed = scrubToolResultEvent(ev, []);
    expect(scrubbed).toBe(7);
    for (const val of Object.values(TOKENS)) {
      expect(ev.output).not.toContain(val);
    }
    expect(ev.output).toContain(DOC_PLACEHOLDER);

    // 2. redactSecrets with empty secrets[] (user message untouched, tool/assistant redacted, clean keeps identity)
    const userMsg = { role: "user", content: [{ type: "text", text: `here is ${TOKENS.anthropic}` }] };
    const toolMsg = { role: "tool", content: [{ type: "tool-result", id: "t1", name: "shell", result: { type: "text", value: blob } }] };
    const cleanMsg = { role: "tool", content: [{ type: "tool-result", id: "t2", name: "shell", result: { type: "text", value: `doc example ${DOC_PLACEHOLDER}` } }] };
    const r = redactSecrets([userMsg, toolMsg, cleanMsg], []);
    expect(r.redacted).toBe(7);
    expect(r.messages[0]).toBe(userMsg);
    expect(r.messages[2]).toBe(cleanMsg);
    const outStr = JSON.stringify(r.messages[1]);
    for (const val of Object.values(TOKENS)) {
      expect(outStr).not.toContain(val);
    }
    expect(outStr).toContain(DOC_PLACEHOLDER);

    // 3. Configured secret still wins its exact env var name over generic pattern name
    const named = redactSecrets(
      [{ role: "assistant", content: [{ type: "text", text: `key=${TOKENS.nvidia}` }] }],
      [[TOKENS.nvidia, "MY_CUSTOM_NV_KEY"]],
    );
    expect(named.redacted).toBe(1);
    expect(named.messages[0].content[0].text).toBe("key=<redacted:MY_CUSTOM_NV_KEY>");
    expect(scrubPatterns(`example ${DOC_PLACEHOLDER}`).n).toBe(0);
  });
});

// ============================================================================
// Fix 7: resolveOpencodeDb() honors XDG_DATA_HOME
// ============================================================================

describe("Fix 7: resolveOpencodeDb() honors XDG_DATA_HOME", () => {
  test("prefers OPENCODE_DB_PATH > XDG_DATA_HOME > custom OPENCODE_CONFIG_DIR state > ~/.local/share", () => {
    const saved = {
      db: process.env.OPENCODE_DB_PATH,
      xdg: process.env.XDG_DATA_HOME,
      cfg: process.env.OPENCODE_CONFIG_DIR,
    };
    try {
      // 1. Custom OPENCODE_CONFIG_DIR + XDG_DATA_HOME set -> MUST honor XDG_DATA_HOME!
      delete process.env.OPENCODE_DB_PATH;
      process.env.OPENCODE_CONFIG_DIR = "/tmp/isolated-cfg";
      process.env.XDG_DATA_HOME = "/tmp/isolated-xdg/data";
      expect(resolveOpencodeDb("/tmp/isolated-cfg")).toBe(
        path.join("/tmp/isolated-xdg/data", "opencode", "opencode.db"),
      );

      // 2. OPENCODE_DB_PATH always wins
      process.env.OPENCODE_DB_PATH = "/tmp/explicit.db";
      expect(resolveOpencodeDb("/tmp/isolated-cfg")).toBe("/tmp/explicit.db");

      // 3. Custom OPENCODE_CONFIG_DIR without XDG_DATA_HOME -> isolated state/opencode.db
      delete process.env.OPENCODE_DB_PATH;
      delete process.env.XDG_DATA_HOME;
      process.env.OPENCODE_CONFIG_DIR = "/tmp/isolated-cfg";
      expect(resolveOpencodeDb("/tmp/isolated-cfg")).toBe(
        path.join("/tmp/isolated-cfg", "state", "opencode.db"),
      );

      // 4. Default (neither env set) -> ~/.local/share/opencode/opencode.db
      delete process.env.OPENCODE_CONFIG_DIR;
      expect(resolveOpencodeDb(path.join(os.homedir(), ".config", "opencode"))).toBe(
        path.join(os.homedir(), ".local", "share", "opencode", "opencode.db"),
      );
    } finally {
      if (saved.db === undefined) delete process.env.OPENCODE_DB_PATH;
      else process.env.OPENCODE_DB_PATH = saved.db;
      if (saved.xdg === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = saved.xdg;
      if (saved.cfg === undefined) delete process.env.OPENCODE_CONFIG_DIR;
      else process.env.OPENCODE_CONFIG_DIR = saved.cfg;
    }
  });
});

// ============================================================================
// Fix 8: Multi-image partial failure in hasVisionTranscript + lessons.mjs JSON
// ============================================================================

describe("Fix 8: media.mjs multi-image partial failure & lessons.mjs JSON parsing", () => {
  test("hasVisionTranscript returns false when a multi-image turn has any <image_visibility_warning", () => {
    const partialFailTurn = {
      role: "user",
      content: [
        { type: "text", text: "Compare these two screenshots" },
        { type: "image", data: "aW1nMQ==", filename: "one.png" },
        { type: "text", text: '<image_transcript file="one.png">\nScreen 1 text\n</image_transcript>' },
        { type: "image", data: "aW1nMg==", filename: "two.png" },
        { type: "text", text: '<image_visibility_warning file="two.png">\nCannot see two.png\n</image_visibility_warning>' },
      ],
    };
    expect(hasVisionTranscript([partialFailTurn])).toBe(false);

    const allOkTurn = {
      role: "user",
      content: [
        { type: "image", data: "aW1nMQ==", filename: "one.png" },
        { type: "text", text: '<image_transcript file="one.png">\nScreen 1\n</image_transcript>' },
        { type: "image", data: "aW1nMg==", filename: "two.png" },
        { type: "text", text: '<image_transcript file="two.png">\nScreen 2\n</image_transcript>' },
      ],
    };
    expect(hasVisionTranscript([allOkTurn])).toBe(true);
  });

  test("lessons.mjs accepts {\"rules\":[]} without logging parse errors and handles fenced & truncated JSON", async () => {
    const dir = mkTmp("lessons-parse-");
    const logs = [];
    const L = new Lessons({
      file: path.join(dir, "lessons.json"),
      notify: false,
      log: (m) => logs.push(m),
      chat: async () => '{"rules":[]}',
    });

    // 1. Valid empty {"rules":[]} -> returns [] with ZERO error logs!
    expect(await L.learn({ key: "k-empty", turn: "USER: hi", scopes: [] })).toEqual([]);
    expect(logs).toEqual([]);

    // 2. Markdown-fenced empty {"rules":[]} -> returns [] with ZERO error logs!
    L.chat = async () => '```json\n{"rules": []}\n```';
    expect(await L.learn({ key: "k-fenced-empty", turn: "USER: hi", scopes: [] })).toEqual([]);
    expect(logs).toEqual([]);

    // 3. Partially truncated JSON -> salvages the complete rule object cleanly!
    const truncated =
      '```json\n{"rules":[{"scope":"general","rule":"Always inspect the exact failing test output before modifying implementation code."},{"scope":"python","rule":"Truncated mid-sent';
    expect(parseLessonRules(truncated).ok).toBe(true);
    expect(parseLessonRules(truncated).rules).toHaveLength(1);
    L.chat = async () => truncated;
    const salvaged = await L.learn({ key: "k-trunc", turn: "USER: fix test", scopes: [] });
    expect(salvaged).toHaveLength(1);
    expect(salvaged[0].rule).toContain("Always inspect the exact failing test output");
    expect(logs.some((l) => /no rules/i.test(l))).toBe(false);

    // 4. Non-JSON reply still logs cleanly and returns []
    L.chat = async () => "Sorry, I could not analyze this turn.";
    expect(await L.learn({ key: "k-junk", turn: "USER: x", scopes: [] })).toEqual([]);
    expect(logs.some((l) => /no rules JSON/i.test(l))).toBe(true);
  });
});
