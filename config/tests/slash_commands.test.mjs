// Comprehensive test suite for slash-commands.mjs, /boost effort+strongStart,
// vision.mjs v2 detection & fallback, secrets.mjs filtering, browsers.mjs TTL/intent gating,
// skill-finder.mjs dynamic ladder models, and context-engine integration.
process.env.OLLAMA_HOST = "127.0.0.1:9";
import { test, expect, afterAll } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SUITE_TMP = fs.mkdtempSync(path.join(os.tmpdir(), "slash-cmds-suite-"));
const REPO_CFG = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

const {
  SlashCommands,
  parseCommandFile,
  detectNativeExpansion,
  extractInlineCommands,
  stripIgnoredSpans,
  MAX_INLINE_COMMANDS,
  MAX_SLASH_CHARS,
} = await import("../plugins/context-engine/slash-commands.mjs");
const { classifyEffort, applyEffortOption, isClaudeOrAnthropicModel } = await import("../plugins/context-engine/effort-router.mjs");
const { Vision, isVisionModel, extractImagePart, resolveSeeSpawn } = await import("../plugins/context-engine/vision.mjs");
const { hasVisionTranscript } = await import("../plugins/context-engine/media.mjs");
const { collectSecrets } = await import("../plugins/context-engine/secrets.mjs");
const { Browsers, TTL_MS, hasBrowserIntent } = await import("../plugins/context-engine/browsers.mjs");
const { SkillFinder } = await import("../plugins/context-engine/skill-finder.mjs");
const contextEngineMod = await import("../plugins/context-engine/index.js");
const contextEngine = contextEngineMod.default;
const { buildLearnModels, _sharedForTest } = contextEngineMod;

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

// ============================================================================
// 1. Dynamic Discovery, BOM/CRLF, OPENCODE_CONFIG_DIR & Mtime Cache
// ============================================================================

test("parseCommandFile handles UTF-8 BOM, CRLF, frontmatter fields, and body extraction", () => {
  const raw = "\uFEFF---\r\ndescription: \"Deep audit: full check\"\r\nagent: verifier\r\nsubagent: true\r\n---\r\n\r\n# Audit\r\nTarget: $ARGUMENTS\r\n";
  const cmd = parseCommandFile(raw, "Audit-Check", "/tmp/Audit-Check.md");
  expect(cmd.name).toBe("audit-check");
  expect(cmd.description).toBe("Deep audit: full check");
  expect(cmd.agent).toBe("verifier");
  expect(cmd.subagent).toBe(true);
  expect(cmd.body).toBe("# Audit\nTarget: $ARGUMENTS");
  expect(cmd.body).not.toContain("\r");
  expect(cmd.body).not.toContain("\uFEFF");
});

test("SlashCommands discovers commands dynamically with OPENCODE_CONFIG_DIR override and mtime cache reload", () => {
  const customDir = mkDir("cfg-override", {
    "commands/custom-only.md": "---\ndescription: Custom command\nagent: build\n---\n\nRun custom check on: $ARGUMENTS\n",
    "commands/debug.md": "---\ndescription: Overridden debug\nagent: build\n---\n\nCUSTOM DEBUG BODY: $ARGUMENTS\n",
  });
  const sc = new SlashCommands({ configDir: customDir, defaultDir: REPO_CFG });
  const map1 = sc.load();
  expect(map1.has("custom-only")).toBe(true);
  expect(map1.get("debug").body).toBe("CUSTOM DEBUG BODY: $ARGUMENTS");
  // Fallback commands from REPO_CFG still discovered dynamically (e.g. stop, handoff, aside)
  expect(map1.has("stop")).toBe(true);
  expect(map1.has("handoff")).toBe(true);

  // Warm cache returns exact same Map reference
  expect(sc.load()).toBe(map1);

  // Adding a new file or editing an existing file invalidates cache without restart
  const addedFile = path.join(customDir, "commands", "hot-added.md");
  fs.writeFileSync(addedFile, "---\ndescription: Hot added\n---\n\nHot body $ARGUMENTS\n");
  // Bump mtime explicitly in case filesystem has coarse mtime granularity
  const future = new Date(Date.now() + 2000);
  fs.utimesSync(path.join(customDir, "commands"), future, future);
  const map2 = sc.load();
  expect(map2).not.toBe(map1);
  expect(map2.has("hot-added")).toBe(true);
  expect(map2.get("hot-added").body).toBe("Hot body $ARGUMENTS");
});

// ============================================================================
// 2. Stacked Leading, Mid-Message, Clean Args & Caps
// ============================================================================

test("stacked leading commands (/grill-me /goal /swarm fix this) expand all 3 with clean $ARGUMENTS", () => {
  const dir = mkDir("stacked", {
    "commands/grill-me.md": "---\ndescription: Grill\nagent: build\n---\n\nGRILL TARGET: $ARGUMENTS\n",
    "commands/goal.md": "---\ndescription: Goal\nagent: build\n---\n\nGOAL TARGET: $ARGUMENTS\n",
    "commands/swarm.md": "---\ndescription: Swarm\nagent: build\n---\n\nSWARM TARGET: $ARGUMENTS\n",
  });
  const sc = new SlashCommands({ dirs: [path.join(dir, "commands")] });
  const res = sc.resolve("/grill-me /goal /swarm fix this");

  expect(res.nativeCommand).toBeNull();
  expect(res.matched.map((c) => c.name)).toEqual(["grill-me", "goal", "swarm"]);
  expect([...res.active]).toEqual(["grill-me", "goal", "swarm"]);
  expect(res.cleanArgs).toBe("fix this");
  expect(res.block).toContain('<slash_command name="grill-me" agent="build">\nGRILL TARGET: fix this\n</slash_command>');
  expect(res.block).toContain('<slash_command name="goal" agent="build">\nGOAL TARGET: fix this\n</slash_command>');
  expect(res.block).toContain('<slash_command name="swarm" agent="build">\nSWARM TARGET: fix this\n</slash_command>');
});

test("mid-message inline commands (this is a test /code-review /debug) expand both and keep cleanArgs", () => {
  const dir = mkDir("mid", {
    "commands/code-review.md": "---\ndescription: Review\nagent: code-reviewer\nsubagent: true\n---\n\nREVIEW: $ARGUMENTS\n",
    "commands/debug.md": "---\ndescription: Debug\nagent: build\n---\n\nDEBUG: $ARGUMENTS\n",
  });
  const sc = new SlashCommands({ dirs: [path.join(dir, "commands")] });
  const res = sc.resolve("this is a test /code-review /debug");

  expect(res.matched.map((c) => c.name)).toEqual(["code-review", "debug"]);
  expect(res.cleanArgs).toBe("this is a test");
  expect(res.block).toContain('<slash_command name="code-review" agent="code-reviewer" subagent="true">\nREVIEW: this is a test\n</slash_command>');
  expect(res.block).toContain('<slash_command name="debug" agent="build">\nDEBUG: this is a test\n</slash_command>');
});

test("caps MAX_INLINE_COMMANDS=4 and MAX_SLASH_CHARS=16000, deduplicates repeats, ignores unknown /tokens", () => {
  const files = {};
  for (let i = 1; i <= 6; i++) {
    files[`commands/c${i}.md`] = `---\ndescription: Cmd ${i}\n---\n\nBody ${i}: $ARGUMENTS\n`;
  }
  files["commands/giant.md"] = `---\ndescription: Giant\n---\n\n${"X".repeat(25_000)}\n`;
  const dir = mkDir("caps", files);
  const sc = new SlashCommands({ dirs: [path.join(dir, "commands")] });

  const many = sc.resolve("/c1 /c2 /c1 /unknown-token /c3 /c4 /c5 /c6 payload");
  expect(MAX_INLINE_COMMANDS).toBe(4);
  expect(many.matched.map((c) => c.name)).toEqual(["c1", "c2", "c3", "c4"]);
  expect(many.cleanArgs).toContain("/unknown-token");
  expect(many.cleanArgs).toContain("payload");

  const huge = sc.resolve("/giant check");
  expect(MAX_SLASH_CHARS).toBe(16_000);
  expect(huge.block.length).toBeLessThanOrEqual(MAX_SLASH_CHARS);
  expect(huge.block).toContain("...[truncated]");

  // Opt-outs: #nocmds and OPENCODE_NO_SLASH_EXPANDER=1
  expect(sc.resolve("/c1 /c2 #nocmds").matched).toEqual([]);
  const prev = process.env.OPENCODE_NO_SLASH_EXPANDER;
  try {
    process.env.OPENCODE_NO_SLASH_EXPANDER = "1";
    expect(sc.resolve("/c1 /c2 test").matched).toEqual([]);
  } finally {
    if (prev === undefined) delete process.env.OPENCODE_NO_SLASH_EXPANDER;
    else process.env.OPENCODE_NO_SLASH_EXPANDER = prev;
  }
});

// ============================================================================
// 3. Algebraic Native Expansion Dedupe & stop.md Boilerplate Protection
// ============================================================================

test("stop.md native expansion NEVER false-triggers /loop from '# /stop: Stop a /loop Automation'", () => {
  const sc = new SlashCommands({ configDir: REPO_CFG, defaultDir: REPO_CFG });
  const map = sc.load();
  const stopCmd = map.get("stop");
  expect(stopCmd).toBeDefined();
  expect(map.has("loop")).toBe(true);

  // Case A: Native `/stop` with empty arguments (with trailing space trimmed, as OpenCode does)
  const nativeEmpty = stopCmd.body.replace("$ARGUMENTS", "").split("\n").map((l) => l.trimEnd()).join("\n");
  const resEmpty = sc.resolve(nativeEmpty);
  expect(resEmpty.nativeCommand).toBe("stop");
  expect(resEmpty.matched).toEqual([]);
  expect(resEmpty.active.has("stop")).toBe(true);
  expect(resEmpty.active.has("loop")).toBe(false);
  expect(resEmpty.block).toBe("");

  // Case B: Native `/stop my-job`
  const nativeWithArg = stopCmd.body.replace("$ARGUMENTS", "my-job");
  const resArg = sc.resolve(nativeWithArg);
  expect(resArg.nativeCommand).toBe("stop");
  expect(resArg.matched).toEqual([]);
  expect(resArg.cleanArgs).toBe("my-job");
  expect(resArg.active.has("loop")).toBe(false);

  // Case C: Native `/stop` stacked with inline `/debug my-job`
  const nativeStacked = stopCmd.body.replace("$ARGUMENTS", "/debug my-job");
  const resStacked = sc.resolve(nativeStacked);
  expect(resStacked.nativeCommand).toBe("stop");
  expect(resStacked.matched.map((c) => c.name)).toEqual(["debug"]);
  expect(resStacked.cleanArgs).toBe("my-job");
  expect(resStacked.active.has("stop")).toBe(true);
  expect(resStacked.active.has("debug")).toBe(true);
  expect(resStacked.active.has("loop")).toBe(false);
});

test("detectNativeExpansion handles 0, 1, and multiple ($ARGUMENTS x2) occurrences plus metadata.command", () => {
  const sc = new SlashCommands({ configDir: REPO_CFG, defaultDir: REPO_CFG });
  const map = sc.load();

  // Multiple $ARGUMENTS (handoff.md has 2 occurrences)
  const handoff = map.get("handoff");
  expect(handoff.body.split("$ARGUMENTS").length - 1).toBeGreaterThanOrEqual(2);
  const expandedHandoff = handoff.body.replaceAll("$ARGUMENTS", "ses_abc123 /debug");
  const hRes = sc.resolve(expandedHandoff);
  expect(hRes.nativeCommand).toBe("handoff");
  expect(hRes.matched.map((c) => c.name)).toEqual(["debug"]);
  expect(hRes.cleanArgs).toBe("ses_abc123");

  // Zero $ARGUMENTS (aside.md has 0 occurrences)
  const aside = map.get("aside");
  expect(aside.body.includes("$ARGUMENTS")).toBe(false);
  const aExact = sc.resolve(aside.body);
  expect(aExact.nativeCommand).toBe("aside");
  expect(aExact.matched).toEqual([]);
  const aWithTrailing = sc.resolve(`${aside.body}\n\n/verify why does x fail`);
  expect(aWithTrailing.nativeCommand).toBe("aside");
  expect(aWithTrailing.matched.map((c) => c.name)).toEqual(["verify"]);
  expect(aWithTrailing.cleanArgs).toBe("why does x fail");

  // lastUserMsg.metadata.command deduplicates even if body wasn't template-matched
  const metaRes = sc.resolve("run /debug and /verify", {
    lastUserMsg: { metadata: { command: "/debug" } },
  });
  expect(metaRes.matched.map((c) => c.name)).toEqual(["verify"]);
  expect(metaRes.active.has("debug")).toBe(true);
  expect(metaRes.active.has("verify")).toBe(true);
});

// ============================================================================
// 4. False-Positive Resistance (Paths, URLs, Code Fences, Backticks, Boundaries)
// ============================================================================

test("false-positive-proof scanner ignores POSIX/Windows paths, URLs, code fences, inline backticks, and invalid boundaries", () => {
  const dir = mkDir("fp", {
    "commands/plan.md": "---\ndescription: Plan\n---\n\nPLAN $ARGUMENTS\n",
    "commands/debug.md": "---\ndescription: Debug\n---\n\nDEBUG $ARGUMENTS\n",
    "commands/verify.md": "---\ndescription: Verify\n---\n\nVERIFY $ARGUMENTS\n",
    "commands/stop.md": "---\ndescription: Stop\n---\n\nSTOP $ARGUMENTS\n",
  });
  const sc = new SlashCommands({ dirs: [path.join(dir, "commands")] });

  const noisyPrompts = [
    // POSIX & relative paths
    "Check src/plan and ./debug and ../verify and ~/plan/foo and /usr/local/debug",
    // Root files with extensions & subpaths
    "Open /plan.md and /debug.ts and /plan/subpath",
    // Windows paths & backslashes
    "Look at C:/plan and C:\\debug\\foo and D:/verify/test and /plan\\bar",
    // Ratios / slashes without left whitespace
    "Choose read/plan or 1/2 or foo/debug",
    // URLs and URIs
    "Visit https://example.com/plan/debug and http://localhost:3000/verify and ssh://host/stop and mailto:a@b.com",
    // Inline backticks
    "Do not run `/debug` or ``/plan`` inside inline code",
    // Fenced code blocks (backticks + tildes + unclosed)
    "```bash\n/plan /debug /verify\n```\n~~~\n/stop\n~~~",
    "```\n/debug unclosed fence still ignored",
    // Prefix of another word
    "Use /planner or /debugging instead",
  ];

  for (const p of noisyPrompts) {
    const r = sc.resolve(p);
    expect([p, r.matched.map((c) => c.name)]).toEqual([p, []]);
  }

  // Valid punctuation boundaries DO match while keeping backticks/paths untouched in cleanArgs
  const valid = sc.resolve("Inspect `src/debug` and `/plan`, then run (/verify) and /debug.");
  expect(valid.matched.map((c) => c.name)).toEqual(["verify", "debug"]);
  expect(valid.cleanArgs).toContain("`src/debug`");
  expect(valid.cleanArgs).toContain("`/plan`");
  expect(stripIgnoredSpans("a `/debug` b").length).toBe("a `/debug` b".length);
});

// ============================================================================
// 5. Effort Router: /boost, HIGH_AGENTS, Anthropic/Google Wire Safety & Metadata
// ============================================================================

test("effort-router: boosted escalates to xhigh (Anthropic xhigh->high, Google strips reasoningEffort), adds review HIGH_AGENTS & metadata detection", () => {
  // Missing review agents added to HIGH_AGENTS
  for (const ag of ["thermo-review", "thermo-quality-review", "comment-sicko"]) {
    expect(classifyEffort({ agent: ag }).effort).toBe("high");
  }

  // provider-capabilities / model metadata detection in isClaudeOrAnthropicModel
  expect(isClaudeOrAnthropicModel({ providerID: "custom", id: "custom-model", compatibility: { cacheFormat: "anthropic" } })).toBe(true);
  expect(isClaudeOrAnthropicModel({ providerID: "claude-agent", id: "default" })).toBe(true);

  // Boosted on OmniRoute / OpenAI sets xhigh
  const omniEv = { agent: "build", model: { providerID: "omniroute", id: "omni-code" }, messages: [{ role: "user", content: "rename x" }], options: {} };
  const rOmni = applyEffortOption(omniEv, { boosted: true });
  expect(rOmni.effort).toBe("xhigh");
  expect(rOmni.reason).toBe("cmd:boost");
  expect(omniEv.options.reasoningEffort).toBe("xhigh");

  // Boosted on Anthropic AND claude-agent maps xhigh -> high for wire safety
  const anthEv = { agent: "build", model: { providerID: "anthropic", id: "claude-sonnet-4-6" }, messages: [{ role: "user", content: "rename x" }], options: {} };
  const rAnth = applyEffortOption(anthEv, { boosted: true });
  expect(rAnth.effort).toBe("xhigh");
  expect(anthEv.options.effort).toBe("high");

  const claudeAgentEv = { agent: "build", model: { providerID: "claude-agent", id: "claude-sonnet-4-6" }, messages: [{ role: "user", content: "rename x" }], options: {} };
  const rClaudeAgent = applyEffortOption(claudeAgentEv, { boosted: true });
  expect(rClaudeAgent.effort).toBe("xhigh");
  expect(claudeAgentEv.options.effort).toBe("high");
  expect(claudeAgentEv.options.reasoningEffort).toBeUndefined();

  // Boosted on Google deletes reasoningEffort
  const googleEv = { agent: "build", model: { providerID: "google-ai-plan", id: "gemini-3-pro" }, messages: [{ role: "user", content: "rename x" }], options: { reasoningEffort: "low" } };
  const rGoogle = applyEffortOption(googleEv, { boosted: true });
  expect(rGoogle.effort).toBe("xhigh");
  expect(googleEv.options.reasoningEffort).toBeUndefined();

  // Boosted bypasses free-tier medium cap
  const freeEv = { agent: "build", model: { providerID: "openrouter", id: "deepseek/deepseek-r1:free" }, messages: [{ role: "user", content: "hi" }], options: {} };
  const rFree = applyEffortOption(freeEv, { boosted: true });
  expect(rFree.effort).toBe("xhigh");
  expect(freeEv.options.reasoningEffort).toBe("xhigh");
});

// ============================================================================
// 6. Context-Engine Integration: /boost effort + strongStart + KV-Cache Lock
// ============================================================================

test("context-engine wires SlashCommands: /boost escalates effort + strongStart, locks slash_command in turnEnvelopes without mutating ev.system", async () => {
  const cfgDir = mkDir("ce-boost", {
    "commands/boost.md": "---\ndescription: Max rigor boost\nagent: build\n---\n\n# Boost Mode\nAnalyze deeply: $ARGUMENTS\n",
    "commands/debug.md": "---\ndescription: Debug\nagent: build\n---\n\n# Debug Mode\nRoot cause: $ARGUMENTS\n",
    "zenith-config.json": {
      version: 1,
      routingProfile: "free-only",
      providers: ["omniroute", "opencode"],
      localModels: [],
      paidModels: [],
      paidActions: [],
      strongModels: ["omniroute/omni-code"],
      weakModels: [],
    },
    "opencode.json": {
      providers: {
        omniroute: { models: { "omni-code": { name: "omni-code" }, "omni-quick": { name: "omni-quick" } } },
      },
    },
    "state/reviewer-ranking.json": {
      ranking: [{ model: "omni-code", score: 0.95 }],
    },
  });

  const saved = {
    OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR,
    OPENCODE_NO_SKILL_ROUTER: process.env.OPENCODE_NO_SKILL_ROUTER,
    OPENCODE_NO_RECALL: process.env.OPENCODE_NO_RECALL,
    OPENCODE_NO_VISION: process.env.OPENCODE_NO_VISION,
    OPENCODE_NO_LINKCHECK: process.env.OPENCODE_NO_LINKCHECK,
    OPENCODE_NO_ANSWER_CHECK: process.env.OPENCODE_NO_ANSWER_CHECK,
    OPENCODE_NO_PLAYBOOKS: process.env.OPENCODE_NO_PLAYBOOKS,
    OPENCODE_NO_BROWSER_INTENT: process.env.OPENCODE_NO_BROWSER_INTENT,
  };
  process.env.OPENCODE_CONFIG_DIR = cfgDir;
  process.env.OPENCODE_NO_SKILL_ROUTER = "1";
  process.env.OPENCODE_NO_RECALL = "1";
  process.env.OPENCODE_NO_VISION = "1";
  process.env.OPENCODE_NO_LINKCHECK = "1";
  process.env.OPENCODE_NO_ANSWER_CHECK = "1";
  process.env.OPENCODE_NO_PLAYBOOKS = "1";
  process.env.OPENCODE_NO_BROWSER_INTENT = "1";

  try {
    const hooks = {};
    const switched = [];
    await contextEngine.setup({
      session: {
        hook: async (name, fn) => { hooks[name] = fn; },
        switchModel: async (arg) => { switched.push(arg); },
      },
    });

    const sysOriginal = [{ type: "text", text: "System prompt must stay immutable" }];
    const ev = {
      sessionID: "ses_boost_1",
      agent: "build",
      model: { providerID: "omniroute", id: "omni-quick" },
      system: [{ ...sysOriginal[0] }],
      options: {},
      messages: [{ id: "u1", role: "user", content: [{ type: "text", text: "fix auth /boost /debug" }] }],
    };

    await hooks.context(ev);

    // 1) Effort escalated to xhigh via /boost
    expect(ev.options.reasoningEffort).toBe("xhigh");
    expect(ev.effortHint?.reason).toBe("cmd:boost");
    // 2) strongStart triggered on build for /boost (from weak omni-quick -> strong omni-code)
    expect(switched.length).toBe(1);
    expect(switched[0].model).toEqual({ providerID: "omniroute", id: "omni-code" });
    // 3) Slash command blocks injected inside u1's frozen envelope, ev.system untouched
    expect(ev.system).toEqual(sysOriginal);
    const u1Combined = ev.messages[0].content.map((p) => p.text).join("\n");
    expect(u1Combined).toContain('<slash_command name="boost" agent="build">');
    expect(u1Combined).toContain("Analyze deeply: fix auth");
    expect(u1Combined).toContain('<slash_command name="debug" agent="build">');
    expect(u1Combined).toContain("Root cause: fix auth");

    // 4) Turn 2 re-applies exact frozen u1 envelope (KV-cache safe)
    const u1Snap = JSON.stringify(ev.messages[0]);
    const ev2 = {
      sessionID: "ses_boost_1",
      agent: "build",
      model: { providerID: "omniroute", id: "omni-code" },
      system: [{ ...sysOriginal[0] }],
      options: {},
      messages: [
        { id: "u1", role: "user", content: [{ type: "text", text: "fix auth /boost /debug" }] },
        { id: "a1", role: "assistant", content: [{ type: "text", text: "Investigated." }] },
        { id: "u2", role: "user", content: [{ type: "text", text: "looks good" }] },
      ],
    };
    await hooks.context(ev2);
    expect(JSON.stringify(ev2.messages[0])).toBe(u1Snap);
    expect(ev2.system).toEqual(sysOriginal);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

// ============================================================================
// 7. Vision: m.files[], image/file parts, anti-hallucination, dynamic fallback
// ============================================================================

test("vision.mjs detects m.files[], type=image, type=file, auto model omits --model, and injects anti-hallucination reminder on non-vision model failure", async () => {
  const dir = mkDir("vis");
  const argsLog = path.join(dir, "args.log");
  const fakeSee = path.join(dir, "see");
  fs.writeFileSync(
    fakeSee,
    `#!/bin/sh\nprintf '%s\\n' "$@" >> "${argsLog}"\n[ -f "${dir}/fail" ] && exit 1\necho "OCR_TEXT_OK"\n`,
    { mode: 0o755 }
  );

  // "auto" model must run see WITHOUT --model
  const vAuto = new Vision({
    seeBin: fakeSee,
    cachePath: path.join(dir, "cache.json"),
    scratch: path.join(dir, "scratch"),
    selectModel: () => "auto",
  });

  // OpenCode v2 m.files[] inline base64 format
  const b64A = Buffer.from("img-files-v2").toString("base64");
  const b64B = Buffer.from("img-type-image").toString("base64");
  const b64C = Buffer.from("img-type-file").toString("base64");

  expect(extractImagePart({ mime: "image/png", data: b64A, filename: "pasted-image-1.png" })?.mediaType).toBe("image/png");

  const msgs = [
    {
      role: "user",
      content: [
        { type: "text", text: "what error is shown?" },
        { type: "image", source: { type: "base64", mediaType: "image/jpeg", data: b64B }, filename: "b.jpg" },
        { type: "file", mime: "image/webp", data: `data:image/webp;base64,${b64C}`, filename: "c.webp" },
      ],
      files: [{ mime: "image/png", source: { type: "inline" }, data: b64A, filename: "pasted-image-1.png" }],
    },
  ];

  const out = await vAuto.annotate(msgs, { model: "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b" });
  const joined = out[0].content.filter((p) => p.type === "text").map((p) => p.text).join("\n");
  expect(joined).toContain('<image_transcript file="b.jpg">');
  expect(joined).toContain('<image_transcript file="c.webp">');
  expect(joined).toContain('<image_transcript file="pasted-image-1.png">');
  expect(joined).toContain("OCR_TEXT_OK");
  expect(fs.readFileSync(argsLog, "utf8")).not.toContain("--model");

  // Non-vision model + failing transcription -> explicit anti-hallucination reminder!
  expect(isVisionModel("nvidia/nvidia/nemotron-3.5-lightning-30b-a3b")).toBe(false);
  expect(isVisionModel("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b")).toBe(true);

  fs.writeFileSync(path.join(dir, "fail"), "1");
  const b64Fail = Buffer.from("img-fail-blind").toString("base64");
  const blindMsgs = [
    {
      role: "user",
      content: [{ type: "text", text: "read this screenshot" }],
      files: [{ mime: "image/png", data: b64Fail, filename: "crash.png" }],
    },
  ];
  const blindOut = await vAuto.annotate(blindMsgs, { model: "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b" });
  const blindText = blindOut[0].content.map((p) => p.text).join("\n");
  expect(blindText).toContain("<image_visibility_warning");
  expect(blindText).not.toContain("<image_transcript");
  expect(blindText).toContain("CANNOT see the attached image");
  expect(blindText).toContain("Do NOT guess");
  // Critical #2 regression: failure warning MUST NOT fool media.mjs:hasVisionTranscript()!
  expect(hasVisionTranscript(blindOut)).toBe(false);

  // Vision-capable model + failing transcription -> NO blind reminder
  const visOut = await vAuto.annotate(blindMsgs, { model: "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b" });
  expect(visOut).toBe(blindMsgs);

  // Windows spawn helper wraps extensionless Python bin/see with python
  const winSpawn = resolveSeeSpawn("C:\\Users\\u\\.config\\opencode\\bin\\see", ["img.png", "q"], "win32");
  expect(winSpawn.cmd).toMatch(/python/i);
  expect(winSpawn.args[0]).toBe("C:\\Users\\u\\.config\\opencode\\bin\\see");
  const linuxSpawn = resolveSeeSpawn("/home/u/.config/opencode/bin/see", ["img.png", "q"], "linux");
  expect(linuxSpawn.cmd).toBe("/home/u/.config/opencode/bin/see");

  // Direct provider visionModel passes provider:model on --model (never prepends omniroute/)
  fs.rmSync(path.join(dir, "fail"));
  const directArgs = path.join(dir, "direct-args.log");
  const fakeDirectSee = path.join(dir, "direct-see");
  fs.writeFileSync(fakeDirectSee, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${directArgs}"\necho "DIRECT_OK"\n`, { mode: 0o755 });
  const vDirect = new Vision({
    seeBin: fakeDirectSee,
    cachePath: path.join(dir, "direct-cache.json"),
    scratch: path.join(dir, "scratch"),
    selectModel: () => "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
  });
  await vDirect.annotate([{ role: "user", content: [{ type: "image", data: Buffer.from("direct-img").toString("base64") }] }]);
  const seenDirectArgs = fs.readFileSync(directArgs, "utf8");
  expect(seenDirectArgs).toContain("nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b");
  expect(seenDirectArgs).not.toContain("omniroute/");
});

test("context-engine Vision selectModel dynamically falls back to state/vision-models.json or auto when cfg.visionModel is unset", async () => {
  const cfgRanked = mkDir("vis-ranked", {
    "zenith-config.json": {
      version: 1,
      routingProfile: "free-only",
      providers: ["omniroute"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    },
    "state/vision-models.json": {
      models: {
        "gemini/gemini-2.5-flash": { runs: [{ score: 0.95, latency: 2.1, at: 1 }] },
        "nvidia/slow-vl": { runs: [{ score: 0.85, latency: 8.0, at: 1 }] },
      },
      at: Math.floor(Date.now() / 1000),
    },
  });

  const cfgAuto = mkDir("vis-auto", {
    "zenith-config.json": {
      version: 1,
      routingProfile: "free-only",
      providers: ["omniroute"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    },
  });

  const cfgDirectOnly = mkDir("vis-direct-only", {
    "zenith-config.json": {
      version: 1,
      routingProfile: "free-only",
      providers: ["nvidia"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    },
  });

  const cfgDirectExplicit = mkDir("vis-direct-explicit", {
    "zenith-config.json": {
      version: 1,
      routingProfile: "free-only",
      providers: ["nvidia"],
      visionModel: "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
      localModels: [],
      paidModels: [],
      paidActions: [],
    },
  });

  const savedCfg = process.env.OPENCODE_CONFIG_DIR;
  try {
    process.env.OPENCODE_CONFIG_DIR = cfgRanked;
    await contextEngine.setup({ session: { hook: async () => {}, switchModel: async () => {} } });
    const sharedRanked = _sharedForTest.get(path.resolve(cfgRanked));
    expect(sharedRanked.vision.selectModel()).toBe("gemini/gemini-2.5-flash");

    process.env.OPENCODE_CONFIG_DIR = cfgAuto;
    await contextEngine.setup({ session: { hook: async () => {}, switchModel: async () => {} } });
    const sharedAuto = _sharedForTest.get(path.resolve(cfgAuto));
    expect(sharedAuto.vision.selectModel()).toBe("auto");

    // Without omniroute in providers, still returns "auto" so bin/see direct vision providers work!
    process.env.OPENCODE_CONFIG_DIR = cfgDirectOnly;
    await contextEngine.setup({ session: { hook: async () => {}, switchModel: async () => {} } });
    const sharedDirectOnly = _sharedForTest.get(path.resolve(cfgDirectOnly));
    expect(sharedDirectOnly.vision.selectModel()).toBe("auto");

    // Explicit direct cfg.visionModel is preserved without prepending omniroute/
    process.env.OPENCODE_CONFIG_DIR = cfgDirectExplicit;
    await contextEngine.setup({ session: { hook: async () => {}, switchModel: async () => {} } });
    const sharedDirectExplicit = _sharedForTest.get(path.resolve(cfgDirectExplicit));
    expect(sharedDirectExplicit.vision.selectModel()).toBe("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b");
  } finally {
    if (savedCfg === undefined) delete process.env.OPENCODE_CONFIG_DIR;
    else process.env.OPENCODE_CONFIG_DIR = savedCfg;
  }
}, 15_000); // Four independent plugin setups, including cold index loads.

// ============================================================================
// 8. Secrets, Browsers TTL/Intent Gating, SkillFinder & LearnChat Dynamic Pool
// ============================================================================

test("secrets.mjs preserves non-secret config keys/IDs while collecting secret names and token-prefixed values", () => {
  const dir = mkDir("sec-filter", {
    "free-models.env": [
      "GRAPHIFY_HOME=graphify_workspace_directory_123",
      "CLOUDFLARE_ACCOUNT_ID=0123456789abcdef0123456789abcdef",
      "CUSTOM_MODEL_PREF=nvidia-nemotron-super-vl",
      "OPENROUTER_API_KEY=sk-or-v1-0123456789abcdef0123456789",
      "HF_TOKEN=hf_ExampleToken1234567890",
      "SESSION_COOKIE=cookie_value_1234567890",
      "UNUSUAL_VAR_NAME=nvapi-1234567890abcdef1234",
      "JWT_BLOB=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      "CLOUD_VAR=AKIAIOSFODNN7EXAMPLE",
      "GITLAB_VAR=glpat-1234567890abcdefghij",
      "SLACK_VAR=xoxb-1234567890-abcdefgh",
      "REPLICATE_VAR=r8_1234567890abcdefgh",
    ].join("\n"),
  });
  const collected = collectSecrets({ files: [path.join(dir, "free-models.env")], env: {} });
  const names = collected.map(([, n]) => n).sort();
  expect(names).toEqual(["CLOUD_VAR", "GITLAB_VAR", "HF_TOKEN", "JWT_BLOB", "OPENROUTER_API_KEY", "REPLICATE_VAR", "SESSION_COOKIE", "SLACK_VAR", "UNUSUAL_VAR_NAME"]);
  expect(names).not.toContain("GRAPHIFY_HOME");
  expect(names).not.toContain("CLOUDFLARE_ACCOUNT_ID");
  expect(names).not.toContain("CUSTOM_MODEL_PREF");
});

test("browsers.mjs uses 15-min TTL and skips blocking spawns on non-browser prompts", async () => {
  expect(TTL_MS).toBe(900_000);
  expect(hasBrowserIntent("refactor the parser function")).toBe(false);
  expect(hasBrowserIntent("open docs in firefox")).toBe(true);

  const dir = mkDir("br-ttl");
  const counterFile = path.join(dir, "spawns");
  const slowFakeCtl = path.join(dir, "browser-ctl");
  fs.writeFileSync(
    slowFakeCtl,
    `#!/bin/sh\necho 1 >> "${counterFile}"\nsleep 0.25\necho '[{"id":"firefox","name":"Firefox","automatable":true,"aliases":["firefox"]}]'\n`,
    { mode: 0o755 }
  );

  const b = new Browsers({ bin: slowFakeCtl });

  // Non-browser prompt on empty cache: returns null immediately (<50ms) without spawning!
  const t0 = performance.now();
  expect(await b.decide("refactor the rust borrow checker module")).toBeNull();
  expect(performance.now() - t0).toBeLessThan(100);
  expect(fs.existsSync(counterFile)).toBe(false);

  // Browser-intent prompt: loads synchronously and caches for 15 minutes
  const hit = await b.decide("open docs in firefox");
  expect(hit?.why).toBe("named:firefox");
  expect(fs.readFileSync(counterFile, "utf8").trim().split("\n").length).toBe(1);

  // Within 15-min TTL: zero extra spawns
  b.at = Date.now() - 120_000; // 2 minutes ago (would have expired under old 60s TTL!)
  expect((await b.decide("open docs in firefox"))?.why).toBe("named:firefox");
  expect(fs.readFileSync(counterFile, "utf8").trim().split("\n").length).toBe(1);

  // Stale cache (>15 min) + non-browser prompt: returns immediately without blocking, refreshes async in background
  b.at = Date.now() - TTL_MS - 1000;
  const t1 = performance.now();
  expect(await b.decide("explain quicksort complexity")).toBeNull();
  expect(performance.now() - t1).toBeLessThan(100);
  // Wait for background refresh to complete cleanly before tmp cleanup
  if (b.loading) await b.loading;
  expect(fs.readFileSync(counterFile, "utf8").trim().split("\n").length).toBe(2);
});

test("skill-finder.mjs and buildLearnModels resolve models dynamically from ladders.json", () => {
  const dir = mkDir("dyn-ladders", {
    "zenith-config.json": {
      version: 1,
      routingProfile: "free-only",
      providers: ["omniroute", "nvidia"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    },
    "ladders.json": {
      categories: {
        quick: ["omniroute/gemini/gemini-2.5-flash", "omniroute/custom-quick-2"],
        explore: ["omniroute/nvidia/fast-explore", "omniroute/gemini/gemini-2.5-flash"],
        review: ["omniroute/gemini/gemini-3-flash-preview", "nvidia/custom/reviewer-v1"],
      },
    },
  });

  const finder = new SkillFinder({ dir, routesPath: path.join(dir, "skill-routes.json") });
  const s = finder.settings();
  expect(s.plan_model).toBe("gemini/gemini-2.5-flash");
  expect(s.judge_model).toBe("gemini/gemini-2.5-flash");
  expect(s.fallback_model).toBe("nvidia/fast-explore");

  const learnModels = buildLearnModels(dir);
  expect(learnModels[0].model).toBe("gemini/gemini-3-flash-preview");
  expect(learnModels.some((m) => m.model === "custom/reviewer-v1" && m.key === "NVIDIA_API_KEY")).toBe(true);
});
