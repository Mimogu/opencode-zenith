// Dedicated test suite for Zenith 3-Tier Context Handoff (Phase 1A + Phase 3A).
// Discovered automatically by `bun test` (`bun test config/tests/context_handoff_v2.test.mjs`).
import { test } from "bun:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.OLLAMA_HOST = "127.0.0.1:9";

import { contextBudget } from "../plugins/context-engine/context-budget.mjs";
import {
  sanitizeForeignReasoning,
  buildModelSwitchHandoff,
  captureGitGroundTruth,
  detectModelDowngrade,
  buildHandoffV2,
  writeHandoffFile,
  ModelHandoffTracker,
  recordDowngradedSession,
  scrubTextSecrets,
} from "../plugins/context-engine/handoff.mjs";
import { preprocessToolOutputs } from "../plugins/context-engine/tool-output.mjs";
import contextEngine, { extractMeasuredTokens } from "../plugins/context-engine/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_DIR = path.resolve(__dirname, "..");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initTempGitRepo(dir) {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "pipe" });
  execFileSync("git", ["config", "user.email", "test@zenith.local"], { cwd: dir, stdio: "pipe" });
  execFileSync("git", ["config", "user.name", "Zenith Test"], { cwd: dir, stdio: "pipe" });
  fs.writeFileSync(path.join(dir, "app.js"), "console.log('v1');\n", "utf8");
  execFileSync("git", ["add", "app.js"], { cwd: dir, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: dir, stdio: "pipe" });
  fs.writeFileSync(path.join(dir, "app.js"), "console.log('v2');\n// changed\n", "utf8");
  fs.writeFileSync(path.join(dir, "untracked.txt"), "hello\n", "utf8");
}

test("contextBudget: measured tokens override heuristic and heuristic uses / 3.2", () => {
  const payload = [{ role: "user", content: "a".repeat(3200) }];
  const model = { providerID: "anthropic", id: "claude-sonnet-4", limit: { context: 200_000 } };

  const heuristic = contextBudget(payload, model, [], [], CONFIG_DIR);
  const expectedHeuristic = Math.ceil(JSON.stringify([[], [], payload]).length / 3.2);
  assert.equal(heuristic.measured, false);
  assert.equal(heuristic.estimatedTokens, expectedHeuristic);
  assert.equal(heuristic.estimate, expectedHeuristic);
  assert.equal(heuristic.tier, "normal");
  assert.equal(heuristic.shouldMask, false);
  assert.equal(heuristic.shouldCompact, false);
  assert.equal(heuristic.shouldRollover, false);
  assert.equal(heuristic.emergency, false);

  const measured = contextBudget(payload, model, [], [], CONFIG_DIR, { measuredTokens: 140_000 });
  assert.equal(measured.measured, true);
  assert.equal(measured.estimatedTokens, 140_000);
  assert.equal(measured.estimate, 140_000);
  assert.equal(measured.tier, "compact");
  assert.equal(measured.shouldMask, true);
  assert.equal(measured.shouldCompact, true);
  assert.equal(measured.shouldRollover, false);
  assert.equal(measured.emergency, false);
});

test("contextBudget: dual-ceiling tiers across 128k, 200k, 1M windows, failoverSafeMode, and compactionCount >= 2", () => {
  const m128 = { providerID: "openai", id: "small-128k", limit: { context: 128_000 } };
  const b128 = contextBudget([], m128, [], [], CONFIG_DIR, { measuredTokens: 1000 });
  assert.deepEqual(b128.thresholds, {
    mask: Math.round(0.45 * 128_000),
    compact: Math.round(0.68 * 128_000),
    rollover: Math.round(0.80 * 128_000),
    emergency: Math.round(0.90 * 128_000),
  });

  const m200 = { providerID: "anthropic", id: "claude-200k", limit: { context: 200_000 } };
  const b200 = contextBudget([], m200, [], [], CONFIG_DIR, { measuredTokens: 1000 });
  assert.deepEqual(b200.thresholds, {
    mask: 90_000,
    compact: 136_000,
    rollover: 160_000,
    emergency: 180_000,
  });

  const m1M = { providerID: "google", id: "gemini-3-pro", limit: { context: 1_000_000 } };
  const b1M = contextBudget([], m1M, [], [], CONFIG_DIR, { measuredTokens: 1000 });
  assert.deepEqual(b1M.thresholds, {
    mask: 100_000,
    compact: 175_000,
    rollover: 190_000,
    emergency: 240_000,
  });

  // failoverSafeMode caps T2 compact at 110_000
  const bSafe = contextBudget([], m1M, [], [], CONFIG_DIR, { measuredTokens: 115_000, failoverSafeMode: true });
  assert.equal(bSafe.thresholds.compact, 110_000);
  assert.equal(bSafe.tier, "compact");
  assert.equal(bSafe.shouldCompact, true);

  // T3 rollover via token threshold
  const bRolloverTok = contextBudget([], m1M, [], [], CONFIG_DIR, { measuredTokens: 195_000 });
  assert.equal(bRolloverTok.tier, "rollover");
  assert.equal(bRolloverTok.shouldRollover, true);
  assert.equal(bRolloverTok.emergency, false);

  // T3 rollover via compactionCount >= 2 even at low token usage
  const bRolloverComp = contextBudget([], m1M, [], [], CONFIG_DIR, { measuredTokens: 12_000, compactionCount: 2 });
  assert.equal(bRolloverComp.tier, "rollover");
  assert.equal(bRolloverComp.shouldRollover, true);
  assert.equal(bRolloverComp.shouldCompact, true);
  assert.equal(bRolloverComp.shouldMask, true);
  assert.equal(bRolloverComp.emergency, false);

  // T4 emergency
  const bEmerg = contextBudget([], m1M, [], [], CONFIG_DIR, { measuredTokens: 245_000 });
  assert.equal(bEmerg.tier, "emergency");
  assert.equal(bEmerg.emergency, true);
  assert.equal(bEmerg.shouldRollover, true);
});

test("sanitizeForeignReasoning: strips same-provider different-model reasoning and provider-bound tool signatures without mutating args", () => {
  const originalToolPart = {
    type: "tool-call",
    id: "tc_1",
    name: "edit",
    input: { filePath: "/tmp/a.js", content: "keep me" },
    thoughtSignature: "sig_abc",
    thought_signature: "sig_snake",
    providerMetadata: { google: { thoughtSignature: "sig_nested" } },
    metadata: { thoughtSignature: "meta_sig", preserveMe: 42 },
  };
  const msgs = [
    { role: "user", content: [{ type: "text", text: "fix bug" }] },
    {
      role: "assistant",
      model: { providerID: "openai", id: "gpt-6.3-astra" },
      content: [
        { type: "reasoning", text: "secret chain of thought", signature: "r_sig" },
        { type: "text", text: "Editing now." },
        originalToolPart,
      ],
    },
  ];

  // Exact same model: untouched reference
  const sameModel = sanitizeForeignReasoning(msgs, "openai/gpt-6.3-astra", false);
  assert.equal(sameModel, msgs);

  // Same provider, DIFFERENT model: strips reasoning AND tool signatures/providerMetadata
  const diffModelSameProv = sanitizeForeignReasoning(msgs, "openai/gpt-5.4", false);
  assert.notEqual(diffModelSameProv, msgs);
  const content = diffModelSameProv[1].content;
  assert.equal(content.some((p) => p.type === "reasoning"), false);
  assert.equal(content.some((p) => p.type === "text" && p.text === "Editing now."), true);
  const cleanedTool = content.find((p) => p.type === "tool-call");
  assert.ok(cleanedTool);
  assert.equal(cleanedTool.name, "edit");
  assert.deepEqual(cleanedTool.input, { filePath: "/tmp/a.js", content: "keep me" });
  assert.equal("thoughtSignature" in cleanedTool, false);
  assert.equal("thought_signature" in cleanedTool, false);
  assert.equal("providerMetadata" in cleanedTool, false);
  assert.equal("thoughtSignature" in cleanedTool.metadata, false);
  assert.equal(cleanedTool.metadata.preserveMe, 42);

  // Original message was NOT mutated
  assert.equal(originalToolPart.thoughtSignature, "sig_abc");
  assert.equal(originalToolPart.providerMetadata.google.thoughtSignature, "sig_nested");
});

test("scrubTextSecrets & buildModelSwitchHandoff: scrubs exact + inline pattern secrets and includes git ground truth & downgrade guard", () => {
  const secret = "sk-live-super-secret-999999";
  const adhocSk = "sk-proj-adhocToken1234567890abcd";
  const adhocGhp = "ghp_1234567890abcdef1234567890";
  const adhocAws = "AKIAIOSFODNN7EXAMPLE";
  const adhocBearer = "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9";
  const adhocAssign = "MY_API_KEY=supersecretvalue9876";
  const adhocPem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----";

  const scrubbed = scrubTextSecrets(
    `${adhocSk} ${adhocGhp} ${adhocAws} ${adhocBearer} ${adhocAssign}\n${adhocPem}`,
    []
  );
  assert.equal(scrubbed.includes(adhocSk), false);
  assert.equal(scrubbed.includes(adhocGhp), false);
  assert.equal(scrubbed.includes(adhocAws), false);
  assert.equal(scrubbed.includes("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"), false);
  assert.equal(scrubbed.includes("supersecretvalue9876"), false);
  assert.equal(scrubbed.includes("MIIEowIBAAKCAQEA"), false);
  assert.ok(scrubbed.includes("<redacted:PRIVATE_KEY>"));
  assert.ok(scrubbed.includes("<redacted:AWS_KEY>"));
  assert.ok(scrubbed.includes("Bearer <redacted:AUTH>"));
  assert.ok(scrubbed.includes("MY_API_KEY=<redacted:MY_API_KEY>"));

  const msgs = [
    { role: "user", content: [{ type: "text", text: `Deploy using key ${secret} and ${adhocGhp}` }] },
    {
      role: "assistant",
      model: { providerID: "anthropic", id: "claude-opus-4" },
      content: [
        { type: "text", text: `Checked config with ${secret}` },
        { type: "tool-call", id: "c1", name: "shell", input: { command: `curl -H "Auth: ${secret}" https://x.local` } },
      ],
    },
  ];

  const brief = buildModelSwitchHandoff(msgs, "anthropic/claude-opus-4", "opencode/flint-v1.1-free", {
    secrets: [[secret, "API_KEY"]],
    git: { branch: "feat/handoff", head: "abc1234", statusShort: " M app.js", diffStat: " app.js | 2 +-" },
    downgrade: { downgraded: true, reason: "frontier->non-frontier, paid->free" },
  });
  assert.equal(brief.includes(secret), false);
  assert.equal(brief.includes(adhocGhp), false);
  assert.ok(brief.includes("<redacted:API_KEY>"));
  assert.ok(brief.includes("branch=feat/handoff head=abc1234"));
  assert.ok(brief.includes("[downgrade_guard]"));
  assert.equal(scrubTextSecrets(`val=${secret}`, [[secret, "TOK"]]), "val=<redacted:TOK>");
});

test("captureGitGroundTruth: captures real repo state and gracefully handles non-git / missing dirs", async () => {
  const repoDir = makeTempDir("zenith-git-repo-");
  const nonGitDir = makeTempDir("zenith-nongit-");
  try {
    initTempGitRepo(repoDir);
    const gt = await captureGitGroundTruth(repoDir, 2000);
    assert.equal(gt.branch, "main");
    assert.match(gt.head, /^[0-9a-f]{4,}$/);
    assert.ok(gt.statusShort.includes("app.js"));
    assert.ok(gt.diffStat.includes("app.js"));

    const emptyNonGit = await captureGitGroundTruth(nonGitDir, 500);
    assert.deepEqual(emptyNonGit, { branch: "", head: "", statusShort: "", diffStat: "" });

    const emptyMissing = await captureGitGroundTruth(path.join(nonGitDir, "does-not-exist"), 500);
    assert.deepEqual(emptyMissing, { branch: "", head: "", statusShort: "", diffStat: "" });
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(nonGitDir, { recursive: true, force: true });
  }
});

test("detectModelDowngrade: flags frontier->non-frontier, paid->free, window drop, and ladders.json score drop", () => {
  const tmpCfg = makeTempDir("zenith-downgrade-cfg-");
  try {
    fs.writeFileSync(
      path.join(tmpCfg, "ladders.json"),
      JSON.stringify({
        scores: {
          "opencode/strong-free": { per_category: { build: 82.0 } },
          "opencode/weak-free": { per_category: { build: 55.0 } },
        },
        meta: {
          "opencode/strong-free": { context: 262144 },
          "opencode/weak-free": { context: 128000 },
        },
      }),
      "utf8"
    );

    const frontierToFree = detectModelDowngrade("anthropic/claude-opus-4", "opencode/flint-v1.1-free", tmpCfg);
    assert.equal(frontierToFree.downgraded, true);
    assert.ok(frontierToFree.reason.includes("frontier->non-frontier"));
    assert.ok(frontierToFree.reason.includes("paid->free"));

    const scoreAndWindow = detectModelDowngrade("opencode/strong-free", "opencode/weak-free", tmpCfg);
    assert.equal(scoreAndWindow.downgraded, true);
    assert.ok(scoreAndWindow.reason.includes("window:262144->128000"));
    assert.ok(scoreAndWindow.reason.includes("score:82.0->55.0"));
    assert.equal(scoreAndWindow.prevWindow, 262144);
    assert.equal(scoreAndWindow.curWindow, 128000);

    const upgrade = detectModelDowngrade("opencode/weak-free", "opencode/strong-free", tmpCfg);
    assert.equal(upgrade.downgraded, false);

    const same = detectModelDowngrade("opencode/strong-free", "opencode/strong-free", tmpCfg);
    assert.equal(same.downgraded, false);
  } finally {
    fs.rmSync(tmpCfg, { recursive: true, force: true });
  }
});

test("buildHandoffV2 & writeHandoffFile: compact <=3 KB YAML with all sections, [downgrade_guard], secret scrubbing, and safe file writes", () => {
  const secret = "ghp_secretTokenValue1234567890";
  const msgs = [
    { role: "user", content: [{ type: "text", text: `Implement phase 1A with token ${secret} ` + "x".repeat(400) }] },
    {
      role: "assistant",
      model: { providerID: "anthropic", id: "claude-opus-4" },
      content: [
        { type: "text", text: "Refactored context-budget and handoff modules. " + "details ".repeat(120) },
        { type: "tool-call", id: "e1", name: "edit", input: { filePath: "config/plugins/context-engine/handoff.mjs" } },
        { type: "tool-call", id: "r1", name: "read", input: { filePath: "config/plugins/context-engine/context-budget.mjs" } },
        { type: "tool-call", id: "t1", name: "todowrite", input: { todos: [{ content: "Finish tests", status: "in_progress" }] } },
        { type: "tool-call", id: "s1", name: "shell", input: { command: `bun test --token=${secret}` } },
      ],
    },
    {
      role: "tool",
      content: [
        { type: "tool-result", id: "s1", name: "shell", state: { metadata: { exit: 0 } }, result: { type: "text", value: "ok" } },
      ],
    },
  ];

  const yaml = buildHandoffV2(msgs, {
    sessionID: "ses_v2_test",
    sourceModel: "anthropic/claude-opus-4",
    targetModel: "opencode/flint-v1.1-free",
    downgraded: true,
    downgradeReason: "frontier->non-frontier, paid->free",
    git: { branch: "main", head: "deadbee", statusShort: " M handoff.mjs", diffStat: " handoff.mjs | 80 +++" },
    deadEnds: ["shell(npm test) (failed 3x)"],
    loadedSkills: ["systematic-debugging"],
    secrets: [[secret, "GH_TOKEN"]],
  });

  assert.ok(Buffer.byteLength(yaml, "utf8") <= 3072, `expected <=3072 bytes, got ${Buffer.byteLength(yaml, "utf8")}`);
  assert.ok(yaml.includes("schema: zenith.handoff.v2"));
  assert.ok(yaml.includes('session_id: "ses_v2_test"'));
  assert.ok(yaml.includes("downgraded: true"));
  assert.ok(yaml.includes("git:"));
  assert.ok(yaml.includes('branch: "main"'));
  assert.ok(yaml.includes("workspace_ledger:"));
  assert.ok(yaml.includes("modified_files:"));
  assert.ok(yaml.includes("inspected_files:"));
  assert.ok(yaml.includes("active_todos:"));
  assert.ok(yaml.includes("recent_commands:"));
  assert.ok(yaml.includes("dead_ends:"));
  assert.ok(yaml.includes("loaded_skills:"));
  assert.ok(yaml.includes("invariants:"));
  assert.ok(yaml.includes("[downgrade_guard]"));
  assert.ok(yaml.includes("last_user_goal:"));
  assert.ok(yaml.includes("last_assistant_summary:"));
  assert.equal(yaml.includes(secret), false);
  assert.ok(yaml.includes("<redacted:GH_TOKEN>"));

  const outDir = makeTempDir("zenith-handoff-dir-");
  try {
    const dir = path.join(outDir, ".zenith", "handoffs");
    fs.mkdirSync(dir, {recursive:true});
    fs.chmodSync(dir, 0o755);
    const res = writeHandoffFile(outDir, "ses_v2_test", yaml);
    assert.ok(res);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
      for (const f of [res.path, res.latestPath]) assert.equal(fs.statSync(f).mode & 0o777, 0o600);
    }
    assert.equal(fs.readFileSync(res.path, "utf8"), yaml);
    assert.equal(fs.readFileSync(res.latestPath, "utf8"), yaml);
    assert.ok(res.path.endsWith(path.join(".zenith", "handoffs", "ses_v2_test.yaml")));
    assert.ok(res.latestPath.endsWith(path.join(".zenith", "handoffs", "latest.yaml")));
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("ModelHandoffTracker.hasDowngraded and globalThis.__zenithDowngradedSessions cap at 300", () => {
  const prevGlobal = globalThis.__zenithDowngradedSessions;
  globalThis.__zenithDowngradedSessions = new Set();
  try {
    const tracker = new ModelHandoffTracker();
    const msgs = [{ role: "user", content: [{ type: "text", text: "build feature" }] }];
    assert.equal(tracker.forRequest("ses_dg_1", "u1", "anthropic/claude-opus-4", msgs, { configDir: CONFIG_DIR }), "");
    assert.equal(tracker.hasDowngraded("ses_dg_1"), false);

    const brief = tracker.forRequest("ses_dg_1", "u2", "opencode/flint-v1.1-free", msgs, { configDir: CONFIG_DIR });
    assert.ok(brief.includes("[downgrade_guard]"));
    assert.equal(tracker.hasDowngraded("ses_dg_1"), true);
    assert.equal(globalThis.__zenithDowngradedSessions.has("ses_dg_1"), true);

    // Cap at 300
    for (let i = 0; i < 310; i++) recordDowngradedSession(`ses_cap_${i}`);
    assert.equal(globalThis.__zenithDowngradedSessions.size, 300);
  } finally {
    globalThis.__zenithDowngradedSessions = prevGlobal;
  }
});

test("preprocessToolOutputs: scrubs secrets before disk offload, enforces 0o700/0o600 permissions, head(40)+tail(40)+pointer, and idempotency", () => {
  const offloadDir = makeTempDir("zenith-offload-");
  try {
    const secret = "sk-proj-secretOffloadToken987654321";
    const envSecret = "custom_env_secret_value_12345";
    const lines = Array.from({ length: 1200 }, (_, i) =>
      i === 500 ? `line-501: token=${secret} env=${envSecret}` : `line-${i + 1}: ${"x".repeat(40)}`
    );
    const bigText = lines.join("\n");
    assert.ok(Buffer.byteLength(bigText, "utf8") > 32 * 1024);

    const msgs = [
      { role: "assistant", content: [{ type: "tool-call", id: "r1", name: "read", input: { filePath: "/big.log" } }] },
      { role: "tool", content: [{ type: "tool-result", id: "r1", name: "read", result: { type: "text", value: bigText } }] },
    ];

    const first = preprocessToolOutputs(msgs, { offloadDir, secrets: [[envSecret, "ENV_SEC"]] });
    assert.ok(first.saved > 0);
    const replaced = first.messages[1].content[0].result.value;
    assert.ok(replaced.includes("line-1:"));
    assert.ok(replaced.includes("line-40:"));
    assert.ok(!replaced.includes("line-500:"));
    assert.ok(replaced.includes("line-1161:"));
    assert.ok(replaced.includes("line-1200:"));
    const match = replaced.match(/\[zenith\] full output \((\d+) bytes\) offloaded to ([^\s]+) — use read\/grep to inspect/);
    assert.ok(match, "offload marker missing");
    const offloadedContent = fs.readFileSync(match[2], "utf8");
    assert.equal(offloadedContent.includes(secret), false, "inline secret must be scrubbed before writing to disk");
    assert.equal(offloadedContent.includes(envSecret), false, "env secret must be scrubbed before writing to disk");
    assert.ok(offloadedContent.includes("<redacted:ENV_SEC>"));
    assert.equal(Number(match[1]), Buffer.byteLength(offloadedContent, "utf8"));

    if (process.platform !== "win32") {
      const dirMode = fs.statSync(offloadDir).mode & 0o777;
      const fileMode = fs.statSync(match[2]).mode & 0o777;
      assert.equal(dirMode, 0o700);
      assert.equal(fileMode, 0o600);
    }

    // Original untouched
    assert.equal(msgs[1].content[0].result.value, bigText);

    // Idempotent second call
    const second = preprocessToolOutputs(first.messages, { offloadDir });
    assert.equal(second.saved, 0);
    assert.equal(second.messages, first.messages);
  } finally {
    fs.rmSync(offloadDir, { recursive: true, force: true });
  }
});

test("context-engine integration: measured tokens (fast-path without RPC), compactionCount rollover latch with cooldown, git anchor, and downgrade tracking", async () => {
  const workDir = makeTempDir("zenith-integ-work-");
  const cfgDir = makeTempDir("zenith-integ-cfg-");
  const envKeys = [
    "OPENCODE_CONFIG_DIR",
    "OPENCODE_NO_RECALL",
    "OPENCODE_NO_SKILL_ROUTER",
    "OPENCODE_NO_PLAYBOOKS",
    "OPENCODE_NO_LESSONS",
    "OPENCODE_NO_VISION",
    "OPENCODE_NO_LINKCHECK",
    "OPENCODE_NO_ANSWER_CHECK",
    "OPENCODE_NO_BROWSER_INTENT",
  ];
  const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
  const prevGlobal = globalThis.__zenithDowngradedSessions;

  try {
    initTempGitRepo(workDir);
    process.env.OPENCODE_CONFIG_DIR = cfgDir;
    process.env.OPENCODE_NO_RECALL = "1";
    process.env.OPENCODE_NO_SKILL_ROUTER = "1";
    process.env.OPENCODE_NO_PLAYBOOKS = "1";
    process.env.OPENCODE_NO_LESSONS = "1";
    process.env.OPENCODE_NO_VISION = "1";
    process.env.OPENCODE_NO_LINKCHECK = "1";
    process.env.OPENCODE_NO_ANSWER_CHECK = "1";
    process.env.OPENCODE_NO_BROWSER_INTENT = "1";
    globalThis.__zenithDowngradedSessions = new Set();

    const hooks = {};
    let measuredInput = 195_000;
    let sendIdle;
    let contextRpcCalls = 0;
    const created = [], notices = [];
    const api = {
      location: { directory: workDir },
      event: { async *subscribe() { yield await new Promise(resolve => {sendIdle = resolve}); } },
      session: {
        hook: async (name, fn) => { hooks[name] = fn; },
        get: async ({sessionID}) => sessionID === sid
          ? { location: {directory: workDir} }
          : created.find(target => target.id === sessionID) ?? null,
        create: async input => { created.push(input); return input; },
        synthetic: async input => notices.push(input),
        context: async () => {
          contextRpcCalls += 1;
          return { tokens: { input: measuredInput, cache: { read: 5_000 } } };
        },
        switchModel: async () => {},
      },
    };

    await contextEngine.setup(api);

    // 1. Verify extractMeasuredTokens directly
    const emt = extractMeasuredTokens([
      { role: "assistant", tokens: { input: 50_000, cache: { read: 10_000 } }, content: [{ type: "text", text: "hi" }] },
      { role: "user", content: [{ type: "text", text: "next" }] },
    ]);
    assert.ok(emt > 60_000);

    // 2. Clean-boundary rollover latch triggers at T3 (falls back to api.session.context when ev.messages lacks usage)
    const sid = "ses_rollover_integ";
    const ev1 = {
      sessionID: sid,
      agent: "build",
      directory: workDir,
      model: { providerID: "google", id: "gemini-3-pro", limit: { context: 1_000_000 } },
      system: [{ type: "text", text: "sys" }],
      tools: [],
      messages: [{ role: "user", id: "u1", content: [{ type: "text", text: "continue refactor" }] }],
    };
    await hooks.context(ev1);
    assert.equal(contextRpcCalls, 1);

    const handoffFile = path.join(workDir, ".zenith", "handoffs", `${sid}.yaml`);
    const latestFile = path.join(workDir, ".zenith", "handoffs", "latest.yaml");
    assert.equal(fs.existsSync(handoffFile), true);
    assert.equal(fs.existsSync(latestFile), true);
    const savedYaml = fs.readFileSync(handoffFile, "utf8");
    assert.ok(savedYaml.includes("schema: zenith.handoff.v2"));
    assert.ok(savedYaml.includes('branch: "main"'));

    const u1Text = JSON.stringify(ev1.messages[0].content);
    assert.equal(created.length, 1);
    assert.equal(created[0].location.directory, workDir);
    assert.ok(!created[0].parentID);
    assert.equal(notices.length, 1);
    sendIdle({data:{sessionID:sid}});
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(notices.map(n => [n.sessionID,n.resume]), [[created[0].id,false],[sid,false]]);
    assert.ok(notices[0].text.includes(savedYaml));
    assert.ok(notices[1].text.includes(`opencode://session/${created[0].id}`));
    assert.ok(u1Text.includes(`opencode://session/${created[0].id}`));
    assert.ok(u1Text.includes("/handoff"), "rollover reminder should be injected on clean boundary");

    // 3. When ev.messages carries assistant token usage, api.session.context() RPC is skipped AND cooldown suppresses spam
    const ev2 = {
      sessionID: sid,
      agent: "build",
      directory: workDir,
      model: { providerID: "google", id: "gemini-3-pro", limit: { context: 1_000_000 } },
      system: [{ type: "text", text: "sys" }],
      tools: [],
      messages: [
        { role: "user", id: "u1", content: [{ type: "text", text: "continue refactor" }] },
        { role: "assistant", tokens: { input: 193_000, cache: { read: 5_000 } }, content: [{ type: "text", text: "ok" }] },
        { role: "user", id: "u2", content: [{ type: "text", text: "next step" }] },
      ],
    };
    await hooks.context(ev2);
    assert.equal(created.length, 1);
    assert.equal(contextRpcCalls, 1, "api.session.context() should be skipped when ev.messages already has usage");
    const u2Text = JSON.stringify(ev2.messages[2].content);
    assert.equal(u2Text.includes("Context rollover recommended"), false, "cooldown must suppress spam on turn 2");

    // 4. Compaction hook increments compactionCount and injects live git ground truth into anchor
    const compEv = {
      sessionID: sid,
      agent: "compaction",
      directory: workDir,
      model: { providerID: "google", id: "gemini-3-pro" },
      system: [],
      messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    };
    await hooks.compaction(compEv);
    const anchorSys = compEv.system.map((s) => s.text).join("\n");
    assert.ok(anchorSys.includes("Git ground truth: branch=main"));

    // 5. Model downgrade tracked in globalThis.__zenithDowngradedSessions
    const dgSid = "ses_dg_integ";
    await hooks.context({
      sessionID: dgSid,
      agent: "build",
      directory: workDir,
      model: { providerID: "anthropic", id: "claude-opus-4" },
      system: [{ type: "text", text: "sys" }],
      tools: [],
      messages: [{ role: "user", id: "du1", content: [{ type: "text", text: "start" }] }],
    });
    await hooks.context({
      sessionID: dgSid,
      agent: "build",
      directory: workDir,
      model: { providerID: "opencode", id: "flint-v1.1-free" },
      system: [{ type: "text", text: "sys" }],
      tools: [],
      messages: [
        { role: "user", id: "du1", content: [{ type: "text", text: "start" }] },
        { role: "assistant", model: { providerID: "anthropic", id: "claude-opus-4" }, content: [{ type: "text", text: "done" }] },
        { role: "user", id: "du2", content: [{ type: "text", text: "continue" }] },
      ],
    });
    assert.equal(globalThis.__zenithDowngradedSessions.has(dgSid), true);
  } finally {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    globalThis.__zenithDowngradedSessions = prevGlobal;
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("config/commands/handoff.md exists and documents /handoff workflow", () => {
  const cmdPath = path.join(CONFIG_DIR, "commands", "handoff.md");
  assert.equal(fs.existsSync(cmdPath), true);
  const body = fs.readFileSync(cmdPath, "utf8");
  assert.ok(body.includes(".zenith/handoffs/latest.yaml"));
  assert.ok(body.includes("git status"));
  assert.ok(body.includes("invariants"));
  assert.ok(body.includes("dead_ends"));
  assert.ok(body.includes("last_user_goal"));
  assert.ok(body.includes("next_feature"));
  assert.ok(body.includes("workspace_ledger"));
});
