// Offline tests for plugins/context-engine/router.mjs: node --test tests/test_skill_router.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { loadIndex, route, lastUserText, frontmatter, hintText, skillDirectories } from "../plugins/context-engine/router.mjs";
import { Skills, compactCatalog, extractBodySignals } from "../plugins/context-engine/skills.mjs";
import { KeywordIndex, tokenize } from "../plugins/context-engine/keywords.mjs";

const CFG = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const bundle = path.join(CFG, "skills");
const routes = path.join(CFG, "skill-routes.json");
const idx = loadIndex(bundle, routes);
// Don't let a developer's vault mask missing skills in a standalone checkout.
if (fs.existsSync(path.join(CFG, "opencode.json"))) {
  const seen = new Set(idx.skills.map((s) => s.id));
  for (const dir of skillDirectories(CFG).slice(1)) {
    for (const s of loadIndex(dir, routes).skills) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      idx.skills.push(s);
    }
  }
}
const ids = (p, agent = "build") => route(p, idx, agent).map((m) => m.id);

const POSITIVE = [
  ["add a login page with jwt auth to the express api", "owasp-security"],
  ["write a migration that adds a column to the users table", "database-migrations"],
  ["make a slide deck about our q3 results", "pptx"],
  ["the tests are failing after the refactor, fix them", "test-quality"],
  ["the tests are failing after the refactor, fix them", "systematic-debugging"],
  ["review my diff before i merge", "code-review"],
  ["I have a merge conflict in package.json", "git-conflict-resolver"],
  ["my react app is so slow when rendering the table, profile it", "performance-profiling"],
  ["E 0:00:03 Invalid call. Nonexistent function in BattleController.gd", "godot4-dev"],
  ["fix the flexbox layout on the landing page", "modern-web-guidance"],
  ["optimize this Dockerfile, the image is 2GB", "docker-infra"],
  ["use the xlsx skill", "xlsx"],
];
const NEGATIVE = [
  "hi how are you?",
  "now rank for me all the gpus in terms of performance",
  "i want from you to completely migrate to godot",
  "can you use the browser to look for a top tier gaming laptop",
  "what does benchmark mean?",
  "give me a summary on what is done",
];

// a bundle may ship without some skills (the Windows build leaves out Linux-only ones)
const installed = new Set(idx.skills.map((s) => s.id));
for (const [p, want] of POSITIVE) {
  test(`routes "${p}" -> ${want}`, { skip: !installed.has(want) && `${want} not installed` },
    () => assert.ok(ids(p).includes(want), ids(p).join(",")));
}

test("negatives route to nothing unrelated", () => {
  const bad = { "now rank for me all the gpus in terms of performance": "performance-profiling",
                "i want from you to completely migrate to godot": "database-migrations",
                "can you use the browser to look for a top tier gaming laptop": "mcfunction-builder" };
  for (const p of NEGATIVE) for (const id of ids(p)) assert.notEqual(id, bad[p], `${p} -> ${id}`);
  assert.deepEqual(ids("hi how are you?"), []);
});

test("never-listed skills are not suggested", () => {
  assert.ok(!ids("orchestrate the SDLC phase router agentskills").includes("agentskills"));
});

test("opt-out token and skipped agents", () => {
  assert.deepEqual(ids("fix the bug #noskills"), []);
  assert.deepEqual(ids("fix the bug", "title"), []);
});

test("at most max_suggestions", () => {
  assert.ok(ids("fix the failing jest tests in the docker container login page css migration").length <= 3);
});

test("lastUserText skips synthetic reminders and reads text parts", () => {
  const msgs = [
    { id: "u1", role: "user", content: [{ type: "text", text: "fix the bug" }] },
    { id: "a1", role: "assistant", content: [] },
    { id: "s1", role: "user", content: [{ type: "text", text: "<system-reminder>plan mode</system-reminder>" }] },
  ];
  assert.deepEqual(lastUserText(msgs), { id: "u1", text: "fix the bug" });
});

test("frontmatter reads folded block scalars", () => {
  const fm = frontmatter("---\nname: x\ndescription: >\n  line one\n  line two\n---\nbody");
  assert.equal(fm.description, "line one line two");
});

test("hint names each skill once", () => {
  const h = hintText(route("review my diff before i merge", idx));
  assert.match(h, /`code-review`/);
  assert.equal(h.match(/`code-review`/g).length, 1);
});


test("2-tier domain gate keeps 280+ skill catalog compact and expands matched domains on demand", () => {
  const domains = [
    "academic", "blender-3d", "core", "data-science", "design-creative", "engineering",
    "gamedev-core", "gamedev-genres", "gamedev-workflows", "godot", "media-audio", "minecraft",
    "omniroute", "other-engines", "productivity", "prompt-engineering", "roblox", "threejs",
    "token-efficiency", "unity", "unreal", "verification-debugging", "web-dev", "web-engines",
  ];
  const xml = [];
  for (const dom of domains) {
    for (let i = 1; i <= 12; i++) {
      xml.push(
        `  <skill>\n    <id>${dom}-tool-${i}</id>\n    <name>${dom}-tool-${i}</name>\n    <domain>${dom}</domain>\n    <description>Specialized ${dom} workflow helper number ${i} for complex tasks.</description>\n  </skill>`
      );
    }
  }
  const raw = `<available_skills>\n${xml.join("\n")}\n</available_skills>`;
  assert.ok(raw.length > 30_000, "raw 288-skill catalog should be large");

  // Tier 1 only: compact domain gate (~1.2k-1.9k chars, not 8k+ flat list)
  const tier1 = compactCatalog(raw);
  assert.ok(tier1.includes("288 installed across 24 domains"), tier1.slice(0, 200));
  assert.ok(tier1.includes("- godot (12):"), tier1);
  assert.ok(!tier1.includes("- godot-tool-1:"), "Tier 1 must not dump individual skills flat");
  assert.ok(tier1.length < 2200, `Tier 1 should stay lean (<2200 chars), got ${tier1.length}`);

  // Tier 2 on demand: expands only matched top domains
  const tier2 = compactCatalog(raw, { query: "godot shader workflow" });
  assert.ok(tier2.includes("Expanded domain skills:"), tier2);
  assert.ok(tier2.includes("[godot]"), tier2);
  assert.ok(tier2.includes("- godot-tool-1:"), tier2);
  assert.ok(!tier2.includes("- academic-tool-1:"), "unrelated domain must remain collapsed");
});

test("full SKILL.md body index rescues frontmatter-blind skills and caches by mtime", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skill-body-test-"));
  const skDir = path.join(tmpDir, "skills", "alembic-guard");
  fs.mkdirSync(skDir, { recursive: true });
  const skillMd = [
    "---",
    "name: alembic-guard",
    "description: Internal helper.",
    "---",
    "# Alembic Migration Guard",
    "",
    "## Batch Alter Table Safety",
    "Always run `alembic_autogenerate_check` and wrap SQLite column drops in `op.batch_alter_table`.",
    "Verify `env.py` target_metadata before running `alembic upgrade head`.",
  ].join("\n");
  fs.writeFileSync(path.join(skDir, "SKILL.md"), skillMd);

  const signals = extractBodySignals(skillMd);
  assert.ok(signals.headings.some((h) => h.includes("Batch Alter Table Safety")));
  assert.ok(signals.identifiers.includes("alembic_autogenerate_check"));

  const bodyIndexPath = path.join(tmpDir, "state", "skill-body-index.json");
  const sk = new Skills({
    skillsDirs: [path.join(tmpDir, "skills")],
    routesPath: path.join(tmpDir, "no-routes.json"),
    vectorCache: path.join(tmpDir, "state", "vec.json"),
    bodyIndexPath,
  });

  const res = await sk.select("run alembic_autogenerate_check with batch_alter_table before upgrade", { sessionID: "body1" });
  const hitIds = [...res.inject, ...res.hint].map((x) => x.id);
  assert.ok(hitIds.includes("alembic-guard"), `expected body index match, got ${JSON.stringify(res.scored)}`);
  assert.ok(fs.existsSync(bodyIndexPath), "skill-body-index.json should be persisted");
  const persisted = JSON.parse(fs.readFileSync(bodyIndexPath, "utf-8"));
  assert.ok(persisted.skills["alembic-guard"].identifiers.includes("alembic_autogenerate_check"));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("Skills tolerates JSON null state files without crashing", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skill-null-json-"));
  const skDir = path.join(tmpDir, "skills", "null-safe-skill");
  const stateDir = path.join(tmpDir, "state");
  fs.mkdirSync(skDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(
    path.join(skDir, "SKILL.md"),
    "---\nname: null-safe-skill\ndescription: Handles null JSON state cleanly.\n---\n# Null Safe Skill\nUse `null_safe_probe` to verify.\n"
  );
  const vecPath = path.join(stateDir, "vec.json");
  const exPath = path.join(stateDir, "examples.json");
  const learnedPath = path.join(stateDir, "learned.json");
  fs.writeFileSync(vecPath, "null");
  fs.writeFileSync(exPath, "null");
  fs.writeFileSync(learnedPath, "null");

  try {
    const sk = new Skills({
      skillsDirs: [path.join(tmpDir, "skills")],
      routesPath: path.join(tmpDir, "no-routes.json"),
      vectorCache: vecPath,
      examplesPath: exPath,
      learnedPath,
      bodyIndexPath: path.join(stateDir, "body.json"),
    });
    const res = await sk.select("run null_safe_probe now", { sessionID: "null1" });
    assert.ok(Array.isArray(res.inject) && Array.isArray(res.hint));
    assert.equal(sk.learn("null-safe-skill", "run null_safe_probe on my project"), true);
    // Coerces null/undefined/number text without throwing
    const resNull = await sk.select(null, { sessionID: "null2" });
    assert.deepEqual(resNull, { inject: [], hint: [], scored: [] });
    const resNum = await sk.select(12345, { sessionID: "null3" });
    assert.ok(Array.isArray(resNum.inject));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("repeated query words do not change ranking or document term frequency", () => {
  const words = "spreadsheet data-export";
  const repeated = `${words} ${words}`;
  const index = new KeywordIndex([{id:"sheet", text:repeated}]);
  assert.equal(tokenize(repeated).length, 2 * tokenize(words).length);
  assert.equal(index.post.get("spreadsheet").get(0), 2);
  assert.deepEqual(index.search(repeated), index.search(words));
  assert.deepEqual(index.search(`${words} spreadsheets export`), index.search(words));
});

test("explicit skill prefilter preserves case-insensitive names and boundaries", () => {
  for (const prompt of ["/XLSX", "Xlsx skill", "Skill: XLSX"]) {
    assert.ok(route(prompt, idx).some(h => h.id === "xlsx" && h.why.includes("named")));
  }
  assert.ok(!route("/xlsxyz", idx).some(h => h.why.includes("named")));
});

test("router caches explicit regexes and caps regex scan on 50KB prompts (<25ms)", () => {
  const bigPrompt = "use the xlsx skill to build a budget spreadsheet. " + "lorem ipsum dolor sit amet ".repeat(2000);
  // Warm up index.kw & WeakMap cache
  route("warmup prompt", idx, "build");
  const t0 = performance.now();
  const hits = route(bigPrompt, idx, "build");
  const ms = performance.now() - t0;
  assert.ok(hits.some((h) => h.id === "xlsx"));
  assert.ok(ms < 25, `50KB prompt routing took ${ms.toFixed(1)}ms (expected <25ms)`);
});
