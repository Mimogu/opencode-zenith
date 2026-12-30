// bun test config/tests/strong_verify_dynamic.test.mjs
// Tests for dynamic strong-model resolution (double-prefix fix, no hardcoded standby/omni-code,
// shared short-TTL readonly SQLite memo), dynamic verify-claims reviewer pool & direct endpoint
// discovery (no auto/best-reasoning, no static DIRECT_FALLBACK, 15s maxGraceMs), and bin/see
// --help / --model auto / direct OpenAI-compatible vision fallback.
import { describe, test, expect, afterEach } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Database } from "bun:sqlite";

import {
  strongModel,
  standbyModels,
  isStrong,
  isPinned,
  stepSpeeds,
  normalizeRankedModel,
  _clearStrongCache,
} from "../plugins/context-engine/strong-model.mjs";
import {
  reviewerModels,
  reviewerPool,
  reviewerEndpoint,
  directProviders,
  permittedReviewer,
  reviewEnsemble,
  DEFAULT_GRACE_MAX_MS,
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
  _clearStrongCache();
  while (tmpDirs.length) {
    const d = tmpDirs.pop();
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

describe("strong-model.mjs: double-prefix fix, dynamic strong pool, and cached readonly SQLite", () => {
  test("normalizeRankedModel never double-prefixes omniroute/, normalizes colon syntax, and preserves undeclared direct-provider IDs", () => {
    expect(normalizeRankedModel("omniroute/omni-review")).toBe("omniroute/omni-review");
    expect(normalizeRankedModel("omniroute/gemini/gemini-3-flash-preview")).toBe("omniroute/gemini/gemini-3-flash-preview");
    expect(normalizeRankedModel("omniroute/omniroute/omni-review")).toBe("omniroute/omni-review");
    expect(normalizeRankedModel("omni-review")).toBe("omniroute/omni-review");
    expect(normalizeRankedModel("gemini/gemini-3-flash-preview")).toBe("omniroute/gemini/gemini-3-flash-preview");
    expect(normalizeRankedModel("nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b")).toBe("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b");
    expect(normalizeRankedModel("explabs/gpt-6-luna", new Set(["explabs/gpt-6-luna"]))).toBe("explabs/gpt-6-luna");
    // Undeclared direct-provider IDs must NEVER be mis-prefixed with omniroute/
    expect(normalizeRankedModel("nvidia/new-model")).toBe("nvidia/new-model");
    expect(normalizeRankedModel("openrouter/deepseek/deepseek-r1:free")).toBe("openrouter/deepseek/deepseek-r1:free");
    expect(normalizeRankedModel("anthropic/claude-opus-5.5")).toBe("anthropic/claude-opus-5.5");
    expect(normalizeRankedModel("openai/gpt-6.3-astra")).toBe("openai/gpt-6.3-astra");
    expect(normalizeRankedModel("google/gemini-4-carbon")).toBe("google/gemini-4-carbon");
  });

  test("cold-start unmeasured NVIDIA & weak/small models (lightning, laguna-xs, step-5) are never promoted to isStrong()", () => {
    const dir = mkTmp("sm-cold-nvidia-");
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({
      providers: {
        nvidia: {
          settings: { baseURL: "https://integrate.api.nvidia.com/v1" },
          env: ["NVIDIA_API_KEY"],
          models: {
            "nvidia/nemotron-3.5-super-vl-120b-a12b": { name: "Nemotron Super VL" },
            "nvidia/nemotron-3.5-lightning-30b-a3b": { name: "Nemotron Lightning" },
            "poolside/laguna-xs-2.1": { name: "Laguna XS" },
            "stepfun-ai/step-5-preview": { name: "Step 5" },
          },
        },
      },
    }));
    // Empty ladders.json (no scores, no paid) and no reviewer-ranking.json -> pure cold start
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({ categories: {}, scores: {} }));
    const policy = {
      version: 1,
      routingProfile: "free-only",
      providers: ["nvidia"],
      localModels: [],
      paidModels: [],
      paidActions: [],
      strongModels: [],
      weakModels: [],
      excludedModels: [],
    };
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify(policy));

    _clearStrongCache();
    // Cold-start weak/small models are excluded from standby promotion
    const st = standbyModels(dir);
    expect(st).toEqual(["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"]);
    expect(st).not.toContain("nvidia/nvidia/nemotron-3.5-lightning-30b-a3b");
    expect(st).not.toContain("nvidia/poolside/laguna-xs-2.1");
    expect(st).not.toContain("nvidia/stepfun-ai/step-5-preview");

    // Unmeasured cold-start NVIDIA models MUST return isStrong() === false so verify-claims & /boost still run
    expect(isStrong("nvidia/nvidia/nemotron-3.5-lightning-30b-a3b", policy, dir)).toBe(false);
    expect(isStrong("nvidia/poolside/laguna-xs-2.1", policy, dir)).toBe(false);
    expect(isStrong("nvidia/stepfun-ai/step-5-preview", policy, dir)).toBe(false);
    expect(isStrong("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", policy, dir)).toBe(false);
  });

  test("strongModel picks omniroute-prefixed reviewer-ranking entries without dropping them or requiring omni-code", () => {
    const dir = mkTmp("sm-double-prefix-");
    // Compare ranking order without importing the user's measured session latencies.
    const previous = process.env.OPENCODE_DB_PATH;
    process.env.OPENCODE_DB_PATH = path.join(dir, "empty.db");
    try {
      checkReviewerOrder(dir);
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_DB_PATH;
      else process.env.OPENCODE_DB_PATH = previous;
    }
  });

  function checkReviewerOrder(dir) {
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({
      providers: {
        omniroute: {
          models: {
            "omni-review": { name: "Review Combo" },
            "gemini/gemini-3-flash-preview": { name: "Gemini 3 Flash" },
          },
        },
      },
    }));
    fs.writeFileSync(path.join(dir, "state", "reviewer-ranking.json"), JSON.stringify({
      at: new Date().toISOString(),
      ranking: [
        { model: "omniroute/omni-review", score: 0.87 },
        { model: "omniroute/gemini/gemini-3-flash-preview", score: 0.85 },
        { model: "auto/best-reasoning", score: 0.33 },
      ],
    }));
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "free-only",
      providers: ["omniroute"],
      localModels: [],
      paidModels: [],
      paidActions: [],
      weakModels: ["omniroute/auto/best-reasoning"],
    }));

    _clearStrongCache();
    const pick = strongModel("opencode/muse-ember-1.1-free", { cool: new Set(), configDir: dir });
    expect(pick).toBe("omniroute/omni-review");
    expect(pick).not.toContain("omniroute/omniroute/");

    // When top-ranked is cooling, falls to next ranked model (still no omni-code needed)
    const pick2 = strongModel("opencode/muse-ember-1.1-free", {
      cool: new Set(["omniroute/omni-review"]),
      configDir: dir,
    });
    expect(pick2).toBe("omniroute/gemini/gemini-3-flash-preview");

    // PROXY_COMBO_ROUTE guard remains intact
    expect(isStrong("omniroute/omni-code")).toBe(false);
    expect(isStrong("omniroute/omni-review")).toBe(false);
  }

  test("strongModel & standbyModels resolve dynamically from ladders.json (paid + build/review >= 80) and zenith-config.json without hardcoded standby", () => {
    const dir = mkTmp("sm-dynamic-");
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({
      providers: {
        omniroute: {
          models: {
            "custom-high-build": { name: "High Build" },
          },
        },
        explabs: {
          settings: { baseURL: "https://api.experientiallabs.ai/v1" },
          env: ["EXPLABS_API_KEY"],
          models: {
            "gpt-6-luna": { name: "GPT-6 Luna" },
            "deepseek-v4.1-flash": { name: "Flash" },
          },
        },
      },
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: {
        build: ["omniroute/custom-high-build", "explabs/gpt-6-luna"],
        review: ["explabs/gpt-6-luna"],
      },
      paid: {
        categories: {
          build: ["anthropic/claude-opus-5.5"],
        },
      },
      scores: {
        "omniroute/custom-high-build": { per_category: { build: 88, review: 82 } },
        "explabs/gpt-6-luna": { per_category: { build: 90, review: 90 } },
        "explabs/deepseek-v4.1-flash": { per_category: { build: 55, review: 55 } },
      },
    }));
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "maximum-quality",
      providers: ["omniroute", "explabs", "anthropic"],
      localModels: [],
      paidModels: ["anthropic/claude-opus-5.5"],
      paidActions: ["fallback"],
      strongModels: [],
      weakModels: [],
    }));

    _clearStrongCache();
    // Standby discovers explabs/gpt-6-luna dynamically (no nvidia provider declared, no DEFAULT_STANDBY!)
    expect(standbyModels(dir)).toEqual(["explabs/gpt-6-luna"]);
    // Primary includes paid + high-scored build/review >= 80
    const p1 = strongModel("opencode/weak-free", { cool: new Set(), configDir: dir });
    expect(["anthropic/claude-opus-5.5", "omniroute/custom-high-build"]).toContain(p1);
    // When primary routes cool, falls through to dynamic standby
    const p2 = strongModel("opencode/weak-free", {
      avoidCooling: true,
      cool: new Set(["anthropic/claude-opus-5.5", "omniroute/custom-high-build"]),
      configDir: dir,
    });
    expect(p2).toBe("explabs/gpt-6-luna");

    // Verify source contains no hardcoded DEFAULT_STANDBY or literal "omniroute/omni-code"
    const src = fs.readFileSync(path.join(CFG_DIR, "plugins", "context-engine", "strong-model.mjs"), "utf-8");
    expect(src).not.toContain("DEFAULT_STANDBY");
    expect(src).not.toContain('"omniroute/omni-code"');
  });

  test("short-TTL readonly SQLite cache handles isPinned & stepSpeeds and closes cleanly without blocking writers", () => {
    const dir = mkTmp("sm-db-");
    const dbPath = path.join(dir, "opencode.db");
    const projDir = path.join(dir, "proj");
    fs.mkdirSync(projDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, ".pinned-model"), "anthropic/claude-opus-5.5\n");

    const db = new Database(dbPath);
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT);");
    db.exec("CREATE TABLE session_message (type TEXT, time_created INTEGER, data TEXT);");
    db.query("INSERT INTO session_v2 (id, directory) VALUES (?, ?)").run("ses-pinned", projDir);
    db.query("INSERT INTO session_v2 (id, directory) VALUES (?, ?)").run("ses-free", dir);
    const now = Date.now();
    for (let i = 0; i < 6; i++) {
      db.query("INSERT INTO session_message (type, time_created, data) VALUES (?, ?, ?)").run(
        "assistant",
        now - 1000,
        JSON.stringify({ model: { providerID: "omniroute", id: "omni-review" }, time: { created: 1000, completed: 9000 } }),
      );
    }
    db.close();

    const prevDb = process.env.OPENCODE_DB_PATH;
    process.env.OPENCODE_DB_PATH = dbPath;
    try {
      _clearStrongCache();
      expect(isPinned("ses-pinned")).toBe(true);
      expect(isPinned("ses-free")).toBe(false);
      // Concurrent writer succeeds while readonly handle is cached
      const writer = new Database(dbPath);
      writer.query("INSERT INTO session_v2 (id, directory) VALUES (?, ?)").run("ses-new", projDir);
      writer.close();
      expect(isPinned("ses-new")).toBe(true);
      expect(stepSpeeds().get("omniroute/omni-review")).toBe(8);
    } finally {
      _clearStrongCache();
      if (prevDb === undefined) delete process.env.OPENCODE_DB_PATH;
      else process.env.OPENCODE_DB_PATH = prevDb;
    }
  });
});

describe("verify-claims/index.js: dynamic reviewer pool, direct endpoint discovery, and 15s grace", () => {
  test("removes auto/best-reasoning & static DIRECT_FALLBACK and tightens maxGraceMs to 15s", () => {
    const src = fs.readFileSync(path.join(CFG_DIR, "plugins", "verify-claims", "index.js"), "utf-8");
    expect(src).not.toContain('return ["omni-review", "auto/best-reasoning"]');
    expect(src).not.toContain("const DIRECT_FALLBACK");
    expect(DEFAULT_GRACE_MAX_MS).toBe(15_000);
  });

  test("excludes auto/best-reasoning & weakModels, respects cooldown health, and discovers direct endpoints from opencode.json", async () => {
    const dir = mkTmp("vc-dyn-");
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({
      providers: {
        customprov: {
          env: ["CUSTOM_PROV_KEY"],
          settings: { baseURL: "https://custom.example.test/v1" },
          models: {
            "reviewer-xl": { name: "Custom Reviewer XL" },
          },
        },
        omniroute: {
          settings: { baseURL: "http://127.0.0.1:20128/v1" },
          models: {
            "omni-review": { name: "Omni Review" },
          },
        },
      },
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: {
        review: ["customprov/reviewer-xl", "omniroute/omni-review"],
        build: ["customprov/reviewer-xl", "openrouter/nvidia/nemotron-3.5-super-vl:free"],
      },
    }));
    fs.writeFileSync(path.join(dir, "state", "reviewer-ranking.json"), JSON.stringify({
      at: new Date().toISOString(),
      ranking: [
        { model: "omniroute/omni-review", score: 0.87, median_ms: 8000 },
        { model: "auto/best-reasoning", score: 0.33, median_ms: 4800 },
        { model: "omniroute/weak-model", score: 0.9, median_ms: 3000 },
      ],
    }));
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "free-only",
      providers: ["omniroute", "customprov", "openrouter"],
      localModels: ["customprov/reviewer-xl"],
      nonFreeModels: [],
      paidModels: [],
      paidActions: [],
      weakModels: ["omniroute/auto/best-reasoning", "omniroute/weak-model"],
      excludedModels: [],
    }));
    // Mark omniroute/omni-review cooling in .cooldown_state.json
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), JSON.stringify({
      "omniroute/omni-review": { cooldown_until: Math.floor(Date.now() / 1000) + 3600 },
    }));
    fs.writeFileSync(path.join(dir, "free-models.env"), "CUSTOM_PROV_KEY=secret-custom-key\nOPENROUTER_API_KEY=secret-or-key\n");

    const saved = {
      dir: process.env.OPENCODE_CONFIG_DIR,
      rev: process.env.VERIFY_REVIEWER,
      om: process.env.OMNIROUTE_API_KEY,
      cp: process.env.CUSTOM_PROV_KEY,
      fetch: globalThis.fetch,
    };
    process.env.OPENCODE_CONFIG_DIR = dir;
    delete process.env.VERIFY_REVIEWER;
    delete process.env.OMNIROUTE_API_KEY;
    delete process.env.CUSTOM_PROV_KEY;
    try {
      const provs = directProviders(dir);
      expect(provs.customprov.url).toBe("https://custom.example.test/v1/chat/completions");
      expect(provs.nvidia.url).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
      expect(provs.groq.url).toBe("https://api.groq.com/openai/v1/chat/completions");
      expect(provs.openrouter.url).toBe("https://openrouter.ai/api/v1/chat/completions");

      const ep = reviewerEndpoint("customprov:reviewer-xl");
      expect(ep.url).toBe("https://custom.example.test/v1/chat/completions");
      expect(ep.key).toBe("secret-custom-key");
      expect(ep.model).toBe("reviewer-xl");

      const pool = reviewerPool();
      expect(pool).not.toContain("auto/best-reasoning");
      expect(pool).not.toContain("omniroute/auto/best-reasoning");
      expect(pool).not.toContain("omniroute/weak-model");
      expect(pool).toContain("customprov:reviewer-xl");
      // Healthy direct reviewer comes BEFORE cooling omniroute/omni-review
      expect(pool.indexOf("customprov:reviewer-xl")).toBeLessThan(pool.indexOf("omniroute/omni-review"));

      const policy = JSON.parse(fs.readFileSync(path.join(dir, "zenith-config.json"), "utf-8"));
      expect(permittedReviewer("auto/best-reasoning", policy)).toBe(false);
      expect(permittedReviewer("omniroute/weak-model", policy)).toBe(false);
      expect(permittedReviewer("customprov:reviewer-xl", policy)).toBe(true);
      expect(reviewerModels(policy)).not.toContain("auto/best-reasoning");

      // reviewEnsemble works seamlessly WITHOUT OMNIROUTE_API_KEY via direct OpenAI-compatible endpoints!
      const hitUrls = [];
      globalThis.fetch = async (url, init) => {
        hitUrls.push({ url, model: JSON.parse(init.body).model });
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"claims":[],"verdict":"done","reason":"ok","next_step":"","unsupported":[]}' } }] }),
          { status: 200 },
        );
      };
      const turn = [
        { type: "user", text: "fix the config" },
        { type: "assistant", content: [{ type: "text", text: "Fixed." }] },
      ];
      const res = await reviewEnsemble(turn, policy);
      expect(res?.verdict).toBe("done");
      expect(hitUrls.some((h) => h.url === "https://custom.example.test/v1/chat/completions" && h.model === "reviewer-xl")).toBe(true);
    } finally {
      globalThis.fetch = saved.fetch;
      for (const [k, v] of [
        ["OPENCODE_CONFIG_DIR", saved.dir],
        ["VERIFY_REVIEWER", saved.rev],
        ["OMNIROUTE_API_KEY", saved.om],
        ["CUSTOM_PROV_KEY", saved.cp],
      ]) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe("bin/see: --help, --model auto, and direct OpenAI-compatible vision fallback", () => {
  test("see --help exits 0 and documents --model auto and direct fallback", () => {
    const r = spawnSync("python3", [SEE_BIN, "--help"], { encoding: "utf-8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("--model");
    expect(r.stdout).toContain("auto");
    expect(r.stdout).toMatch(/direct/i);
  });

  test("see falls back to direct OpenAI-compatible vision endpoint from opencode.json + ladders.json with --model auto when OmniRoute is unreachable or absent", async () => {
    const dir = mkTmp("see-direct-");
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });
    const received = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = await req.json();
        received.push({
          path: new URL(req.url).pathname,
          auth: req.headers.get("authorization"),
          model: body.model,
        });
        return Response.json({
          choices: [{ message: { content: "DIRECT_VISION_OK @(10,10)" } }],
        });
      },
    });

    try {
      const baseURL = `http://127.0.0.1:${server.port}/v1`;
      fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({
        providers: {
          customvis: {
            env: ["CUSTOMVIS_API_KEY"],
            settings: { baseURL },
            models: {
              "my-vl-120b": {
                name: "Custom VL 120B",
                modalities: { input: ["text", "image"] },
              },
              "text-only-30b": {
                name: "Text Only",
                modalities: { input: ["text"] },
              },
            },
          },
        },
      }));
      fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
        categories: {
          build: ["customvis/text-only-30b", "customvis/my-vl-120b"],
        },
      }));
      fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
        version: 1,
        routingProfile: "free-only",
        providers: ["omniroute", "customvis"],
        localModels: ["customvis/my-vl-120b", "customvis/text-only-30b"],
        nonFreeModels: [],
        paidModels: [],
        paidActions: [],
        excludedModels: [],
      }));
      fs.writeFileSync(path.join(dir, "free-models.env"), "CUSTOMVIS_API_KEY=vis-direct-secret\n");
      fs.writeFileSync(path.join(dir, "state", "vision-models.json"), JSON.stringify({
        models: {
          "agy/dead-omni-vision": { runs: [{ score: 1.0, latency: 1.0, at: Math.floor(Date.now() / 1000) }] },
        },
        at: Math.floor(Date.now() / 1000),
      }));

      const png = path.join(dir, "sample.png");
      const mkImg = spawnSync("python3", [
        "-c",
        `from PIL import Image; Image.new("RGB", (40, 40), "white").save(${JSON.stringify(png)})`,
      ], { encoding: "utf-8" });
      expect(mkImg.status).toBe(0);

      const runSeeAsync = async (args, env) => {
        const proc = Bun.spawn(["python3", SEE_BIN, ...args], {
          env,
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr, status] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        return { status, stdout, stderr };
      };

      // Case A: OmniRoute unreachable (dead port 9) with --model auto -> falls back to direct customvis:my-vl-120b!
      const envWithDeadOmni = {
        ...process.env,
        OPENCODE_CONFIG_DIR: dir,
        OMNIROUTE_API_KEY: "dummy-omni",
        OMNIROUTE_URL: "http://127.0.0.1:9/v1",
      };
      const resAuto = await runSeeAsync([png, "describe", "--model", "auto", "--timeout", "5"], envWithDeadOmni);
      expect(resAuto.status).toBe(0);
      expect(resAuto.stdout).toContain("DIRECT_VISION_OK");
      expect(resAuto.stderr).toContain("customvis:my-vl-120b");
      expect(received.at(-1)).toEqual({
        path: "/v1/chat/completions",
        auth: "Bearer vis-direct-secret",
        model: "my-vl-120b",
      });

      // Case B: OMNIROUTE_API_KEY completely unset (OmniRoute not installed) & --model omitted -> still works!
      const envNoOmni = { ...process.env, OPENCODE_CONFIG_DIR: dir };
      delete envNoOmni.OMNIROUTE_API_KEY;
      delete envNoOmni.OMNIROUTE_URL;
      const resOmitted = await runSeeAsync([png, "describe", "--timeout", "5"], envNoOmni);
      expect(resOmitted.status).toBe(0);
      expect(resOmitted.stdout).toContain("DIRECT_VISION_OK");

      // Case C: --models lists direct fallback without requiring OMNIROUTE_API_KEY
      const resModels = await runSeeAsync(["--models"], envNoOmni);
      expect(resModels.status).toBe(0);
      expect(resModels.stdout).toContain("customvis:my-vl-120b");
      expect(resModels.stdout).not.toContain("customvis:text-only-30b");
    } finally {
      server.stop(true);
    }
  });

  test("see _parse_direct_spec & resolve_endpoint accept both provider:model and provider/model (e.g. nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b)", () => {
    const dir = mkTmp("see-direct-slash-");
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
    fs.writeFileSync(path.join(dir, "free-models.env"), "NVIDIA_API_KEY=nv-slash-key\n");

    const script = path.join(dir, "check_direct.py");
    fs.writeFileSync(script, `
import importlib.machinery, importlib.util, json, os
loader = importlib.machinery.SourceFileLoader("see_mod", os.environ["SEE_PATH"])
spec = importlib.util.spec_from_loader("see_mod", loader)
see = importlib.util.module_from_spec(spec)
loader.exec_module(see)

slash_spec = see._parse_direct_spec("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b")
colon_spec = see._parse_direct_spec("nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b")
omni_spec = see._parse_direct_spec("omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b")
ep_slash = see.resolve_endpoint("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b")
ep_colon = see.resolve_endpoint("nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b")
ep_omni = see.resolve_endpoint("omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", gateway_key="om-key")
allowed_slash = see.vision_allowed("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b")
print(json.dumps({
    "slash_spec": slash_spec,
    "colon_spec": colon_spec,
    "omni_spec": omni_spec,
    "ep_slash": list(ep_slash),
    "ep_colon": list(ep_colon),
    "ep_omni": list(ep_omni),
    "allowed_slash": allowed_slash,
}))
`);
    const childEnv = { ...process.env, OPENCODE_CONFIG_DIR: dir, SEE_PATH: SEE_BIN };
    delete childEnv.NVIDIA_API_KEY;
    const r = spawnSync("python3", [script], {
      encoding: "utf-8",
      env: childEnv,
    });
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    expect(out.slash_spec).toEqual(["nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b"]);
    expect(out.colon_spec).toEqual(["nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b"]);
    expect(out.omni_spec).toBeNull();
    expect(out.ep_slash).toEqual([
      "https://integrate.api.nvidia.com/v1/chat/completions",
      "nv-slash-key",
      "nvidia/nemotron-3.5-super-vl-120b-a12b",
    ]);
    expect(out.ep_colon).toEqual(out.ep_slash);
    expect(out.ep_omni[1]).toBe("om-key");
    expect(out.ep_omni[2]).toBe("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b");
    expect(out.allowed_slash).toBe(true);
  });
});
