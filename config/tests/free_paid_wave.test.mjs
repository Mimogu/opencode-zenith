// Regression test suite for the Free-First + Paid-First wave:
// 1. OpenCode v2.6.7 `session_message.content = []` + `session_part` hydration & <= v2.3.2 inline fallback
//    across `session-parts.mjs`, `AnswerCheck`, `tab-guard`, `approval-gate`, and `context-engine`.
// 2. `verify-claims`: `shouldSkipReview` runs independent review on ALL free models (even 120B NIM standby)
//    and weak/flash paid economy models, skipping only non-downgraded paid frontier models; verdict-first JSON.
// 3. `secrets.mjs`: pre-execution `guardVaultRead` hard-block (including symlinks, wildcards, SQLite credential
//    table queries) + project `.env` value redaction (`redactDotenvContent` / `scrubToolResultEvent`).
// 4. `context-engine` `<64k` low-context auto-suppression (preserving `@skill` & `/slash`) + `OPENCODE_LEXICAL_ONLY=1`.
// 5. `Paid-First Everything` (`routingProfile: "paid-first"`), monotonic `Math.max` cooldowns, and `HTTP 402` 6h cooldown.
process.env.OLLAMA_HOST = "127.0.0.1:9";

import { test, expect, describe, afterAll } from "bun:test";
import { Database } from "bun:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SUITE_TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zenith-free-paid-wave-"));

const { readHydratedSessionMessages, queryHydratedMessages } = await import("../lib/session-parts.mjs");
const { allowed, loadZenithConfig, DEFAULT_EXCLUDED_MODELS } = await import("../lib/zenith-config.mjs");
const { AnswerCheck } = await import("../plugins/context-engine/answercheck.mjs");
const { embedQuery } = await import("../plugins/context-engine/embed.mjs");
const {
  guardVaultRead,
  matchCredentialVaultPath,
  detectVaultAccessInText,
  redactDotenvContent,
  scrubToolResultEvent,
  VAULT_GUARD_TAG,
} = await import("../plugins/context-engine/secrets.mjs");
const contextEngineMod = await import("../plugins/context-engine/index.js");
const contextEngine = contextEngineMod.default;
const { _sharedForTest } = contextEngineMod;
const tabGuardMod = await import("../plugins/tab-guard/index.js");
const tabGuard = tabGuardMod.default;
const approvalGateMod = await import("../plugins/approval-gate/index.js");
const approvalGate = approvalGateMod.default;
const { shouldSkipReview, parseVerdict } = await import("../plugins/verify-claims/index.js");
const { routeChild } = await import("../plugins/subagent-dedupe/index.js");
const { writeCooldownFallback, paidFallback } = await import("../plugins/auto-failover/index.js");

afterAll(() => {
  try { fs.rmSync(SUITE_TMP, { recursive: true, force: true }); } catch {}
});

function mkDir(tag, files = {}) {
  const dir = fs.mkdtempSync(path.join(SUITE_TMP, `${tag}-`));
  for (const [rel, val] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof val === "string" ? val : JSON.stringify(val, null, 2));
  }
  return dir;
}

function createV267Db(file) {
  const db = new Database(file);
  db.exec(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY,
      parent_id TEXT,
      title TEXT,
      directory TEXT,
      time_created INTEGER,
      time_updated INTEGER
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      seq INTEGER NOT NULL,
      data TEXT NOT NULL,
      time_created INTEGER,
      time_updated INTEGER
    );
    CREATE TABLE session_part (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      type TEXT NOT NULL,
      data TEXT NOT NULL
    );
  `);
  return db;
}

function createLegacyV232Db(file) {
  const db = new Database(file);
  db.exec(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY,
      parent_id TEXT,
      title TEXT,
      directory TEXT,
      time_created INTEGER,
      time_updated INTEGER
    );
    CREATE TABLE session_message (
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      seq INTEGER NOT NULL,
      data TEXT NOT NULL
    );
  `);
  return db;
}

// ============================================================================
// 1. OpenCode v2.6.7 `session_part` Hydration & <= v2.3.2 Fallback
// ============================================================================

describe("OpenCode v2.6.7 session_part hydration and <= v2.3.2 inline fallback", () => {
  test("readHydratedSessionMessages & queryHydratedMessages hydrate empty content[] from session_part ordered by ordinal", async () => {
    const dir = mkDir("hydration-v267");
    const dbFile = path.join(dir, "opencode.db");
    const db = createV267Db(dbFile);
    db.query("INSERT INTO session_v2 VALUES (?, NULL, ?, ?, 1000, 2000)").run("ses_v267", "Video research", dir);
    db.query("INSERT INTO session_message VALUES (?, ?, 'user', 1, ?, 1001, 1001)").run(
      "msg_u1",
      "ses_v267",
      JSON.stringify({ id: "msg_u1", type: "user", content: [] }),
    );
    db.query("INSERT INTO session_part VALUES (?, ?, ?, 0, 'text', ?)").run(
      "prt_u1",
      "ses_v267",
      "msg_u1",
      JSON.stringify({ type: "text", text: "Verify all tests pass" }),
    );
    db.query("INSERT INTO session_message VALUES (?, ?, 'assistant', 2, ?, 1002, 1005)").run(
      "msg_a1",
      "ses_v267",
      JSON.stringify({ id: "msg_a1", type: "assistant", agent: "build", content: [], time: { created: 1002, completed: 1005 } }),
    );
    // Insert out of order by row insertion to verify ORDER BY ordinal ASC
    db.query("INSERT INTO session_part VALUES (?, ?, ?, 2, 'text', ?)").run(
      "prt_a_txt",
      "ses_v267",
      "msg_a1",
      JSON.stringify({ type: "text", text: "All unit tests now pass!" }),
    );
    db.query("INSERT INTO session_part VALUES (?, ?, ?, 0, 'reasoning', ?)").run(
      "prt_a_rsn",
      "ses_v267",
      "msg_a1",
      JSON.stringify({ type: "reasoning", text: "Let me check git status first." }),
    );
    db.query("INSERT INTO session_part VALUES (?, ?, ?, 1, 'tool', ?)").run(
      "prt_a_tl",
      "ses_v267",
      "msg_a1",
      JSON.stringify({
        type: "tool",
        id: "call_1",
        name: "shell",
        state: { status: "completed", input: { command: "git status" }, content: [{ type: "text", text: "clean" }] },
      }),
    );
    db.close();

    const rows = queryHydratedMessages(dbFile, "ses_v267", -1);
    expect(rows).toHaveLength(2);
    expect(rows[0].type).toBe("user");
    expect(rows[0].text).toBe("Verify all tests pass");
    expect(rows[1].type).toBe("assistant");
    expect(rows[1].content.map((p) => p.type)).toEqual(["reasoning", "tool", "text"]);
    expect(rows[1].content[2].text).toBe("All unit tests now pass!");

    // AnswerCheck catches false "All unit tests now pass!" claim from v2.6.7 session_part history!
    const nudges = [];
    const ac = new AnswerCheck({
      dbPath: dbFile,
      synthetic: async (payload) => nudges.push(payload),
    });
    const turn = ac.turn("ses_v267");
    expect(turn).not.toBeNull();
    expect(turn.request).toBe("Verify all tests pass");
    expect(turn.rows).toHaveLength(1);
    expect(turn.rows[0].data.content[2].text).toBe("All unit tests now pass!");
    await ac.onIdle({ sessionID: "ses_v267" }, 0);
    expect(nudges).toHaveLength(1);
    expect(nudges[0].text).toMatch(/tests?.*pass|no test/i);
  });

  test("falls back cleanly to <= v2.3.2 inline session_message.data.content without session_part table", () => {
    const dir = mkDir("hydration-v232");
    const dbFile = path.join(dir, "legacy.db");
    const db = createLegacyV232Db(dbFile);
    db.query("INSERT INTO session_v2 VALUES (?, NULL, ?, ?, 1000, 2000)").run("ses_old", "Legacy", dir);
    db.query("INSERT INTO session_message VALUES (?, 'user', 1, ?)").run(
      "ses_old",
      JSON.stringify({ type: "user", text: "Check legacy schema" }),
    );
    db.query("INSERT INTO session_message VALUES (?, 'assistant', 2, ?)").run(
      "ses_old",
      JSON.stringify({
        type: "assistant",
        agent: "build",
        content: [{ type: "text", text: "Inline reply works." }],
        time: { completed: 1500 },
      }),
    );
    const hydrated = readHydratedSessionMessages(db, "ses_old");
    db.close();

    expect(hydrated).toHaveLength(2);
    expect(hydrated[0].data.text).toBe("Check legacy schema");
    expect(hydrated[1].data.content[0].text).toBe("Inline reply works.");
  });

  test("tab-guard hydrates v2.6.7 session_part and allows explicit owned tab ID after tab switches while holding unowned tabs", async () => {
    const dir = mkDir("tab-guard-v267");
    const dbFile = path.join(dir, "opencode.db");
    const db = createV267Db(dbFile);
    db.query("INSERT INTO session_v2 VALUES ('ses_tg', NULL, 'Tabs', ?, 1, 2)").run(dir);
    db.query("INSERT INTO session_message VALUES ('m1', 'ses_tg', 'assistant', 1, ?, 1, 2)").run(
      JSON.stringify({ id: "m1", type: "assistant", content: [], time: { completed: 2 } }),
    );
    // Agent opened tab 1545741959 and tab 1545741960, then switched active tab away
    db.query("INSERT INTO session_part VALUES ('p1', 'ses_tg', 'm1', 0, 'tool', ?)").run(
      JSON.stringify({
        type: "tool",
        name: "execute",
        state: {
          status: "completed",
          input: { code: 'return await tools.browse.navigate({ url: "https://example.org" });' },
          content: [{ type: "text", text: '{"tab":1545741959,"url":"https://example.org/"}' }],
        },
      }),
    );
    db.query("INSERT INTO session_part VALUES ('p2', 'ses_tg', 'm1', 1, 'tool', ?)").run(
      JSON.stringify({
        type: "tool",
        name: "execute",
        state: {
          status: "completed",
          input: { code: 'return await tools.browse.tabs({ action: "select", tab: 100 });' },
          content: [{ type: "text", text: '{"tab":100}' }],
        },
      }),
    );
    db.close();

    const prevDb = process.env.OPENCODE_DB_PATH;
    process.env.OPENCODE_DB_PATH = dbFile;
    try {
      let beforeHook = null;
      await tabGuard.setup({
        tool: { hook: async (evName, fn) => { if (evName === "execute.before") beforeHook = fn; } },
      });
      expect(typeof beforeHook).toBe("function");

      // Navigating owned tab 1545741959 explicitly must NOT be held even after selecting user's tab 100 (seq=1247 fix)
      const ownedEv = {
        tool: "execute",
        sessionID: "ses_tg",
        input: { code: 'return await tools.browse.navigate({ tab: 1545741959, url: "https://arxiv.org" });' },
      };
      await beforeHook(ownedEv);
      expect(ownedEv.input.code).toContain("https://arxiv.org");
      expect(ownedEv.input.code).not.toContain("[harness tab guard");

      // Navigating unowned explicit tab 999999 MUST be held
      const unownedEv = {
        tool: "execute",
        sessionID: "ses_tg",
        input: { code: 'return await tools.browse.navigate({ tab: 999999, url: "https://arxiv.org" });' },
      };
      await beforeHook(unownedEv);
      expect(unownedEv.input.code).toContain("[harness tab guard");
    } finally {
      if (prevDb === undefined) delete process.env.OPENCODE_DB_PATH;
      else process.env.OPENCODE_DB_PATH = prevDb;
    }
  });

  test("approval-gate hydrates v2.6.7 session_part, parses [ref=e161 expanded=false] & browse JSON url, and holds Send click (seq=1507/1517/1529)", async () => {
    const dir = mkDir("approval-v267");
    const dbFile = path.join(dir, "opencode.db");
    const db = createV267Db(dbFile);
    db.query("INSERT INTO session_v2 VALUES ('ses_ag', NULL, 'Gemini Send', ?, 1, 2)").run(dir);
    db.query("INSERT INTO session_message VALUES ('mu', 'ses_ag', 'user', 1, ?, 1, 1)").run(
      JSON.stringify({ id: "mu", type: "user", content: [] }),
    );
    db.query("INSERT INTO session_part VALUES ('pu', 'ses_ag', 'mu', 0, 'text', ?)").run(
      JSON.stringify({ type: "text", text: "Test video generation in Gemini" }),
    );
    db.query("INSERT INTO session_message VALUES ('ma', 'ses_ag', 'assistant', 2, ?, 2, 3)").run(
      JSON.stringify({ id: "ma", type: "assistant", content: [], time: { completed: 3 } }),
    );
    // Exact seq=1507 & seq=1517 shapes from opencode.db
    db.query("INSERT INTO session_part VALUES ('pa1', 'ses_ag', 'ma', 0, 'tool', ?)").run(
      JSON.stringify({
        type: "tool",
        name: "execute",
        state: {
          status: "completed",
          input: { code: 'return await tools.browse.click({ tab: 1545741960, ref: "e160" });' },
          content: [{ type: "text", text: '{"clicked":"menuitemradio \\"Portrait (9:16)\\" (e160)","url":"https://gemini.google.com/app"}' }],
        },
      }),
    );
    db.query("INSERT INTO session_part VALUES ('pa2', 'ses_ag', 'ma', 1, 'tool', ?)").run(
      JSON.stringify({
        type: "tool",
        name: "execute",
        state: {
          status: "completed",
          input: { code: 'return await tools.browse.snapshot({ tab: 1545741960, interactive: true });' },
          content: [{
            type: "text",
            text: '- button "Open sidebar" [ref=e101 expanded=false]\n  - button "Send message" [ref=e161 expanded=false]',
          }],
        },
      }),
    );
    db.close();

    const prevDb = process.env.OPENCODE_DB_PATH;
    process.env.OPENCODE_DB_PATH = dbFile;
    try {
      let beforeHook = null;
      await approvalGate.setup({
        tool: { hook: async (evName, fn) => { if (evName === "execute.before") beforeHook = fn; } },
      });
      // Exact seq=1529 unapproved Send message click MUST be held!
      const sendEv = {
        tool: "execute",
        sessionID: "ses_ag",
        id: "call_send",
        input: { code: 'return await tools.browse.click({ tab: 1545741960, ref: "e161" });' },
      };
      await beforeHook(sendEv);
      expect(sendEv.input.code).toContain("[harness approval gate");
      expect(sendEv.input.code).toContain("Send message");
    } finally {
      if (prevDb === undefined) delete process.env.OPENCODE_DB_PATH;
      else process.env.OPENCODE_DB_PATH = prevDb;
    }
  });
});

// ============================================================================
// 2. `verify-claims`: All Free Models Reviewed + Verdict-First Truncated JSON
// ============================================================================

describe("verify-claims free-model review policy and verdict-first JSON parsing", () => {
  const policy = {
    version: 1,
    routingProfile: "paid-first",
    providers: ["opencode", "nvidia", "explabs", "omniroute", "openrouter", "openai", "anthropic", "opencode-go", "google-ai-plan"],
    localModels: ["ollama/qwen3:14b"],
    nonFreeModels: [],
    paidModels: ["openai/gpt-6.3-astra", "anthropic/claude-opus-5.5", "google-ai-plan/gemini-3-flash"],
    goModels: ["opencode-go/kimi-k3.1-pro"],
    goEconomy: ["opencode-go/glm-5.3-flash"],
    paidActions: ["default", "subagent", "chore", "fallback"],
    strongModels: ["custom-direct/verified-strong"],
    weakModels: ["openai/custom-weak"],
    excludedModels: [...DEFAULT_EXCLUDED_MODELS],
  };

  test("shouldSkipReview returns false for ALL free models (including 120B NIM) and flash/economy paid models", () => {
    for (const freeOrWeak of [
      "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
      "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b",
      "explabs/gpt-6-luna",
      "opencode/big-pickle",
      "opencode/muse-ember-1.1-free",
      "openrouter/qwen/qwen3.8-max:free",
      "omniroute/omni-code",
      "ollama/qwen3:14b",
      "google-ai-plan/gemini-3-flash",
      "opencode-go/glm-5.3-flash",
      "openai/gpt-5-mini",
      "anthropic/claude-haiku-4.5",
      "openai/custom-weak",
    ]) {
      expect(shouldSkipReview(freeOrWeak, policy)).toBe(false);
    }
  });

  test("shouldSkipReview returns true ONLY for non-downgraded paid frontier models or explicit strongModels", () => {
    expect(shouldSkipReview("openai/gpt-6.3-astra", policy)).toBe(true);
    expect(shouldSkipReview("openai/gpt-6.3-astra#high", policy)).toBe(true);
    expect(shouldSkipReview("anthropic/claude-opus-5.5", policy)).toBe(true);
    expect(shouldSkipReview("opencode-go/kimi-k3.1-pro", policy)).toBe(true);
    expect(shouldSkipReview("custom-direct/verified-strong", policy)).toBe(true);

    // Downgraded session forces review even on frontier model ID
    globalThis.__zenithDowngradedSessions = new Set(["ses_downgraded"]);
    try {
      expect(shouldSkipReview("openai/gpt-6.3-astra", "ses_downgraded", policy)).toBe(false);
      expect(shouldSkipReview("openai/gpt-6.3-astra", "ses_clean", policy)).toBe(true);
    } finally {
      globalThis.__zenithDowngradedSessions.delete("ses_downgraded");
    }
  });

  test("parseVerdict recovers verdict, reason, next_step, and unsupported when trailing claims[] is truncated", () => {
    const truncated =
      '{"verdict":"revise","reason":"fabricated FPS number","next_step":"remove unverified FPS","unsupported":["60 FPS native 4K"],"claims":[{"claim":"Wan 2.2 runs at 60 FPS","supported":false,"quote":"cut off mid-token';
    const parsed = parseVerdict(truncated);
    expect(parsed).not.toBeNull();
    expect(parsed.verdict).toBe("revise");
    expect(parsed.reason).toContain("fabricated FPS");
    expect(parsed.unsupported).toEqual(["60 FPS native 4K"]);
  });
});

// ============================================================================
// 3. `secrets.mjs`: Pre-Execution Vault Block & Project `.env` Redaction
// ============================================================================

describe("secrets.mjs pre-execution vault read block and .env redaction", () => {
  test("guardVaultRead hard-blocks direct tools, symlinks, wildcards, shell, and execute on Zenith/system vaults", () => {
    const dir = mkDir("vault-guard", {
      "free-models.env": "NVIDIA_API_KEY=nvapi-secret-value-123456789\n",
      ".env.example": "NVIDIA_API_KEY=\n",
      "src/app.js": "console.log('ok');\n",
    });
    const symlinkPath = path.join(dir, "innocent.txt");
    fs.symlinkSync(path.join(dir, "free-models.env"), symlinkPath);

    // Direct read / hashline_read / grep on vaults and symlinks throw before reading
    for (const badPath of [
      "~/.config/opencode/free-models.env",
      "~/.config/opencode/free-models*",
      symlinkPath,
      "~/.omniroute/storage.sqlite",
      "~/.local/share/opencode/auth.json",
      "~/.ssh/id_ed25519",
      "~/.gnupg/secring.gpg",
      "~/.aws/credentials",
      "~/.netrc",
      "~/.git-credentials",
    ]) {
      expect(() => guardVaultRead({ tool: "read", input: { filePath: badPath } })).toThrow(VAULT_GUARD_TAG);
      expect(() => guardVaultRead({ tool: "hashline_read", input: { path: badPath } })).toThrow(VAULT_GUARD_TAG);
    }

    // Safe templates and project files are allowed
    expect(guardVaultRead({ tool: "read", input: { filePath: path.join(dir, ".env.example") } })).toBeNull();
    expect(guardVaultRead({ tool: "read", input: { filePath: path.join(dir, "src/app.js") } })).toBeNull();
    expect(matchCredentialVaultPath("~/.config/opencode/free-models.env.example")).toBeNull();

    // Shell commands reading vaults or SQLite credential table are neutralized pre-execution
    for (const badCmd of [
      "cat ~/.config/opencode/free-models.env",
      "grep -v '^#' ~/.config/opencode/free-models*",
      "strings ~/.omniroute/storage.sqlite",
      "cat ~/.local/share/opencode/auth.json",
      "cat ~/.ssh/id_rsa",
      'sqlite3 ~/.local/share/opencode/opencode.db "SELECT * FROM credential"',
      'sqlite3 ~/.local/share/opencode/opencode.db ".dump credential"',
    ]) {
      const shEv = { tool: "shell", input: { command: badCmd } };
      const res = guardVaultRead(shEv);
      expect(res?.blocked).toBe(true);
      expect(shEv.input.command).toContain(VAULT_GUARD_TAG);
      expect(shEv.input.command).not.toContain("SELECT * FROM credential");
    }

    // Forensics query on session_v2 in opencode.db is allowed!
    const okSql = 'sqlite3 "file:/home/u/.local/share/opencode/opencode.db?mode=ro" "SELECT id, title FROM session_v2 LIMIT 5"';
    const okEv = { tool: "shell", input: { command: okSql } };
    expect(guardVaultRead(okEv)).toBeNull();
    expect(okEv.input.command).toBe(okSql);
    expect(detectVaultAccessInText('test -n "$NVIDIA_API_KEY" && echo set')).toBeNull();

    // Code Mode `execute` reading vault is neutralized
    const exEv = { tool: "execute", input: { code: 'return fs.readFileSync("/home/u/.config/opencode/free-models.env", "utf8");' } };
    expect(guardVaultRead(exEv)?.blocked).toBe(true);
    expect(exEv.input.code).toContain(VAULT_GUARD_TAG);
  });

  test("redactDotenvContent and scrubToolResultEvent redact project .env values while preserving keys, comments, and non-secrets", () => {
    const rawEnv = [
      "# Project config",
      "NODE_ENV=development",
      "PORT=3000",
      "ENABLE_CACHE=true",
      'DATABASE_URL="postgresql://admin:supersecretpw@db.example.com:5432/prod" # primary db',
      "STRIPE_SECRET_KEY=sk_live_9876543210abcdefghij",
      "CUSTOM_LONG_SETTING=my-custom-api-identifier-998877",
    ].join("\n");

    const red = redactDotenvContent(rawEnv);
    expect(red.redacted).toBe(3);
    expect(red.text).toContain("NODE_ENV=development");
    expect(red.text).toContain("PORT=3000");
    expect(red.text).toContain("ENABLE_CACHE=true");
    expect(red.text).toContain("DATABASE_URL=<redacted:DATABASE_URL> # primary db");
    expect(red.text).toContain("STRIPE_SECRET_KEY=<redacted:STRIPE_SECRET_KEY>");
    expect(red.text).toContain("CUSTOM_LONG_SETTING=<redacted:CUSTOM_LONG_SETTING>");
    expect(red.text).not.toContain("supersecretpw");
    expect(red.text).not.toContain("sk_live_9876543210");

    const afterEv = {
      tool: "read",
      input: { filePath: "/workspace/my-app/.env.local" },
      result: { content: [{ type: "text", text: rawEnv }] },
    };
    const count = scrubToolResultEvent(afterEv, []);
    expect(count).toBe(3);
    expect(afterEv.result.content[0].text).not.toContain("sk_live_9876543210");
  });
});

// ============================================================================
// 4. `context-engine`: `<64k` Low-Context Auto-Suppression & Lexical-Only Mode
// ============================================================================

describe("context-engine <64k context auto-suppression and OPENCODE_LEXICAL_ONLY=1", () => {
  test("OPENCODE_LEXICAL_ONLY=1 short-circuits embedQuery to null without network traffic", async () => {
    const prev = process.env.OPENCODE_LEXICAL_ONLY;
    process.env.OPENCODE_LEXICAL_ONLY = "1";
    try {
      const vec = await embedQuery("test zero-ram lexical mode on low-spec laptop");
      expect(vec).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.OPENCODE_LEXICAL_ONLY;
      else process.env.OPENCODE_LEXICAL_ONLY = prev;
    }
  });

  test("<64k model suppresses auto Skill Router & Playbook injection while keeping @skill and /slash; >=64k model injects normally", async () => {
    const cfgDir = mkDir("ce-low-ctx", {
      "zenith-config.json": {
        version: 1,
        routingProfile: "free-only",
        providers: ["opencode", "local"],
        localModels: ["local/tiny-32k", "local/big-256k"],
        paidModels: [],
        paidActions: [],
      },
      "opencode.json": {
        providers: {
          local: {
            models: {
              "tiny-32k": { limit: { context: 32768, output: 4096 } },
              "big-256k": { limit: { context: 262144, output: 32768 } },
            },
          },
        },
      },
      "commands/quickcheck.md": "---\ndescription: Quick check\nagent: build\n---\n\nSLASH_QUICKCHECK_ACTIVE: $ARGUMENTS\n",
      "skills/demo-skill/SKILL.md": "---\nname: demo-skill\ndescription: Demo skill for merge conflict\n---\n\nDEMO_SKILL_BODY_CONTENT\n",
      "skill-routes.json": {
        settings: { max_suggestions: 3, min_keyword_cover: 0.8 },
        routes: { "demo-skill": ["merge conflict"] },
      },
      "playbooks.json": {
        threshold: 0.34,
        max: 2,
        agents: ["build", "quick", "local", "plan"],
        always: "",
        playbooks: {
          "fix-bug": {
            title: "Fix bug",
            routes: ["merge conflict"],
            examples: ["I have a merge conflict in app.js"],
            checklist: ["PLAYBOOK_FIX_BUG_BODY"],
          },
        },
      },
    });

    const prevCfg = process.env.OPENCODE_CONFIG_DIR;
    const prevLex = process.env.OPENCODE_LEXICAL_ONLY;
    const prevNoSk = process.env.OPENCODE_NO_SKILL_ROUTER;
    const prevNoPb = process.env.OPENCODE_NO_PLAYBOOKS;
    process.env.OPENCODE_CONFIG_DIR = cfgDir;
    process.env.OPENCODE_LEXICAL_ONLY = "1";
    delete process.env.OPENCODE_NO_SKILL_ROUTER;
    delete process.env.OPENCODE_NO_PLAYBOOKS;
    _sharedForTest.delete(cfgDir);

    try {
      let contextHook = null;
      await contextEngine.setup({
        session: {
          hook: (name, fn) => { if (name === "context") contextHook = fn; },
          switchModel: async () => {},
        },
        tool: { hook: () => {} },
      });
      expect(typeof contextHook).toBe("function");

      // 1) <64k model (32,768): auto Skill Router & Playbook suppressed
      const lowEv = {
        sessionID: "ses_low_1",
        agent: "build",
        model: "local/tiny-32k",
        system: [{ type: "text", text: "You are an assistant." }],
        messages: [{ id: "u1", role: "user", content: [{ type: "text", text: "I have a merge conflict in app.js" }] }],
      };
      await contextHook(lowEv);
      const lowText = JSON.stringify(lowEv.messages);
      expect(lowText).not.toContain("DEMO_SKILL_BODY_CONTENT");
      expect(lowText).not.toContain("PLAYBOOK_FIX_BUG_BODY");

      // 2) <64k model WITH explicit @demo-skill and /quickcheck: explicit invocations still work!
      const lowExplicitEv = {
        sessionID: "ses_low_2",
        agent: "build",
        model: "local/tiny-32k",
        system: [{ type: "text", text: "You are an assistant." }],
        messages: [{ id: "u2", role: "user", content: [{ type: "text", text: "/quickcheck please use @demo-skill now" }] }],
      };
      await contextHook(lowExplicitEv);
      const lowExplicitText = JSON.stringify(lowExplicitEv.messages);
      expect(lowExplicitText).toContain("SLASH_QUICKCHECK_ACTIVE");
      expect(lowExplicitText).toContain("DEMO_SKILL_BODY_CONTENT");

      // 3) >=64k model (262,144): auto Skill Router & Playbook fire normally!
      const highEv = {
        sessionID: "ses_high_1",
        agent: "build",
        model: "local/big-256k",
        system: [{ type: "text", text: "You are an assistant." }],
        messages: [{ id: "u3", role: "user", content: [{ type: "text", text: "I have a merge conflict in app.js" }] }],
      };
      await contextHook(highEv);
      const highText = JSON.stringify(highEv.messages);
      expect(highText).toContain("DEMO_SKILL_BODY_CONTENT");
      expect(highText).toContain("PLAYBOOK_FIX_BUG_BODY");
    } finally {
      _sharedForTest.delete(cfgDir);
      if (prevCfg === undefined) delete process.env.OPENCODE_CONFIG_DIR;
      else process.env.OPENCODE_CONFIG_DIR = prevCfg;
      if (prevLex === undefined) delete process.env.OPENCODE_LEXICAL_ONLY;
      else process.env.OPENCODE_LEXICAL_ONLY = prevLex;
      if (prevNoSk === undefined) delete process.env.OPENCODE_NO_SKILL_ROUTER;
      else process.env.OPENCODE_NO_SKILL_ROUTER = prevNoSk;
      if (prevNoPb === undefined) delete process.env.OPENCODE_NO_PLAYBOOKS;
      else process.env.OPENCODE_NO_PLAYBOOKS = prevNoPb;
    }
  });
});

// ============================================================================
// 5. Paid-First Everything (Q3), Monotonic Cooldowns & Retired NIM Exclusions
// ============================================================================

describe("Paid-First Everything routing, monotonic cooldowns, and retired model exclusions", () => {
  test("DEFAULT_EXCLUDED_MODELS blocks step-5-preview and laguna-xs-2.1 across direct and omniroute prefixes", () => {
    const cfg = loadZenithConfig(path.join(SUITE_TMP, "nonexistent-zenith-config.json"));
    for (const retired of [
      "nvidia/stepfun-ai/step-5-preview",
      "nvidia/poolside/laguna-xs-2.1",
      "omniroute/nvidia/stepfun-ai/step-5-preview",
      "omniroute/nvidia/poolside/laguna-xs-2.1",
    ]) {
      expect(allowed(retired, "default", { ...cfg, providers: ["nvidia", "omniroute"] })).toBe(false);
    }
  });

  test("paid-first profile allows default, subagent, chore, fallback for paid models while blocking background benches", () => {
    const paidFirstCfg = {
      version: 1,
      routingProfile: "paid-first",
      providers: ["opencode", "nvidia", "openai", "opencode-go"],
      localModels: [],
      nonFreeModels: [],
      paidModels: ["openai/gpt-6.3-astra"],
      goModels: ["opencode-go/kimi-k3.1-pro"],
      paidActions: ["default", "subagent", "chore", "fallback"],
      excludedModels: [...DEFAULT_EXCLUDED_MODELS],
    };

    for (const act of ["default", "subagent", "chore", "fallback"]) {
      expect(allowed("openai/gpt-6.3-astra", act, paidFirstCfg)).toBe(true);
      expect(allowed("opencode-go/kimi-k3.1-pro", act, paidFirstCfg)).toBe(true);
    }
    // Background benchmarks/sentinel probes never spend paid quota!
    expect(allowed("openai/gpt-6.3-astra", "background", paidFirstCfg)).toBe(false);
    expect(allowed("opencode-go/kimi-k3.1-pro", "background", paidFirstCfg)).toBe(false);
  });

  test("routeChild leads subagents with healthy paid models under paid-first and fails over to free when paid routes cool", () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const dir = mkDir("paid-first-child", {
      "zenith-config.json": {
        version: 1,
        routingProfile: "paid-first",
        providers: ["opencode", "nvidia", "openai", "opencode-go"],
        localModels: [],
        nonFreeModels: [],
        paidModels: ["openai/gpt-6.3-astra"],
        goModels: ["opencode-go/kimi-k3.1-pro"],
        paidActions: ["default", "subagent", "chore", "fallback"],
        excludedModels: [...DEFAULT_EXCLUDED_MODELS],
      },
      "ladders.json": {
        categories: {
          build: ["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", "opencode/muse-ember-1.1-free"],
          review: ["nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", "opencode/muse-ember-1.1-free"],
        },
        paid: {
          categories: {
            review: ["openai/gpt-6.3-astra", "opencode-go/kimi-k3.1-pro"],
          },
        },
      },
      "agents/code-reviewer.md": "---\nmodel: explabs/gpt-6-luna\n---\nReviewer",
      ".cooldown_state.json": {},
    });

    const prevCfg = process.env.OPENCODE_CONFIG_DIR;
    process.env.OPENCODE_CONFIG_DIR = dir;
    try {
      const cfg = loadZenithConfig(path.join(dir, "zenith-config.json"));

      // 1) Paid routes healthy -> overrides free agent pin with paid lead!
      const ev1 = { tool: "task", sessionID: "s1", input: { subagent_type: "code-reviewer", prompt: "review diff" } };
      expect(routeChild(ev1, cfg)).toBeNull();
      expect(ev1.input.model).toBe("openai/gpt-6.3-astra");

      // 2) Primary paid model cooling (429) -> fails over to second paid route (opencode-go/kimi-k3.1-pro)
      fs.writeFileSync(
        path.join(dir, ".cooldown_state.json"),
        JSON.stringify({ "openai/gpt-6.3-astra": { cooldown_until: nowSec + 3600, last_error: "429" } }),
      );
      const ev2 = { tool: "task", sessionID: "s2", input: { subagent_type: "code-reviewer", prompt: "review diff" } };
      expect(routeChild(ev2, cfg)).toBeNull();
      expect(ev2.input.model).toBe("opencode-go/kimi-k3.1-pro");

      // 3) Both paid routes cooling/exhausted (402 + Go meter 100%) -> fails over cleanly to healthy free NIM!
      fs.mkdirSync(path.join(dir, "state"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "state/subscription.json"),
        JSON.stringify({
          checked: Date.now(),
          models: ["opencode-go/kimi-k3.1-pro"],
          meters: [{ name: "rolling", percent: 100, limited: true, resetsAt: Date.now() + 3600_000 }],
        }),
      );
      const ev3 = { tool: "task", sessionID: "s3", input: { subagent_type: "code-reviewer", prompt: "review diff" } };
      expect(routeChild(ev3, cfg)).toBeNull();
      expect(ev3.input.model).toBe("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b");
    } finally {
      if (prevCfg === undefined) delete process.env.OPENCODE_CONFIG_DIR;
      else process.env.OPENCODE_CONFIG_DIR = prevCfg;
    }
  });

  test("writeCooldownFallback is monotonic (never shrinks a 6h HTTP 402 cooldown) and paidFallback respects paid-first", () => {
    const dir = mkDir("monotonic-cool");
    const prevCfg = process.env.OPENCODE_CONFIG_DIR;
    process.env.OPENCODE_CONFIG_DIR = dir;
    try {
      // Record a 6-hour (21600s) HTTP 402 cooldown
      writeCooldownFallback(["explabs/gpt-6-luna"], "HTTP 402 card_required", 6 * 3600);
      const st1 = JSON.parse(fs.readFileSync(path.join(dir, ".cooldown_state.json"), "utf8"));
      const until6h = st1["explabs/gpt-6-luna"].cooldown_until;
      expect(until6h).toBeGreaterThan(Math.floor(Date.now() / 1000) + 21_000);

      // Subsequent generic failure without explicit seconds MUST NOT shrink cooldown_until!
      writeCooldownFallback(["explabs/gpt-6-luna"], "provider failure: status 0");
      const st2 = JSON.parse(fs.readFileSync(path.join(dir, ".cooldown_state.json"), "utf8"));
      expect(st2["explabs/gpt-6-luna"].cooldown_until).toBeGreaterThanOrEqual(until6h);

      // paidFallback resolves category-matched paid routes under paid-first
      const policy = {
        version: 1,
        routingProfile: "paid-first",
        providers: ["openai", "opencode-go"],
        localModels: [],
        nonFreeModels: [],
        paidModels: ["openai/gpt-6.3-astra"],
        goModels: ["opencode-go/kimi-k3.1-pro"],
        paidActions: ["default", "subagent", "chore", "fallback"],
      };
      const ladders = {
        paid: { categories: { build: ["openai/gpt-6.3-astra", "opencode-go/kimi-k3.1-pro"] } },
      };
      expect(paidFallback("", ladders, () => false, policy, "build")).toBe("openai/gpt-6.3-astra");
      expect(paidFallback("openai/gpt-6.3-astra", ladders, (m) => m === "openai/gpt-6.3-astra", policy, "build")).toBe(
        "opencode-go/kimi-k3.1-pro",
      );
    } finally {
      if (prevCfg === undefined) delete process.env.OPENCODE_CONFIG_DIR;
      else process.env.OPENCODE_CONFIG_DIR = prevCfg;
    }
  });
});
