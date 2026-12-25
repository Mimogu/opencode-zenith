// Skill selection: 2-tier domain gate (AgentSkillOS) + full SKILL.md body index (SkillRouter)
// + curated regex routes + BM25 keywords (router.mjs, keywords.mjs) fused with semantic similarity
// and cross-signal reranking. Confident matches are injected directly as the native <skill_content>
// block, saving the model a `skill` tool round-trip.
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { loadIndex, route, maskPaths } from "./router.mjs";
import { KeywordIndex, tokenize, STOP } from "./keywords.mjs";
import { embedDocs, embedQuery, dot, EMBED_MODEL } from "./embed.mjs";
import { calibration } from "./calibration.mjs";

// Thresholds come from memory-calibration.json (tools/recall_eval.py --write), per model.
// Curated regex routes stay authoritative; full-body BM25 + semantics add recall coverage.
const CAL = calibration();
export const SEM_INJECT = CAL.skill_inject;
export const SEM_HINT = CAL.skill_hint;
const SEM_MARGIN = CAL.skill_margin;       // top semantic match must lead the runner-up by this much to auto-inject
const SEM_ONLY_HINT = CAL.skill_only_hint; // no route or keyword support: needs a clearer match to be worth a hint
const MAX_INJECT = 2;
const INJECT_BUDGET = 48_000;      // chars of skill bodies per turn (~12k tokens)
const STICKY_TURNS = 2;            // short follow-ups ("ok do it") keep the previous turn's skills
const STICKY_MAX_CHARS = 160;
const BODY_INDEX_VERSION = 1;
const TIER_CATALOG_THRESHOLD = 25; // flat catalog for small sets; 2-tier domain gate above this
const MAX_TIER1_DOMAINS = 28;
const MAX_TIER2_DOMAINS = 3;

export const BODY_INDEX_DEFAULT_PATH = path.join(os.homedir(), ".config", "opencode", "state", "skill-body-index.json");

const sha = (s) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);

function stripFrontmatter(src) {
  return src.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
}

function sampleFiles(dir, limit = 10) {
  const out = [];
  const walk = (d, depth) => {
    if (out.length >= limit || depth > 2) return;
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= limit) return;
      if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "__pycache__") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name !== "SKILL.md") out.push(p);
    }
  };
  walk(dir, 0);
  return out;
}

// ------------------------------------------------------------ domain registry

const DOMAIN_RULES = [
  ["godot", /\b(godot|gdscript|\.tscn|\.gd\b)\b/i],
  ["unity", /\b(unity|csharp|c#|urp|hdrp|monobehaviour)\b/i],
  ["unreal", /\b(unreal|ue5|ue4|blueprint|niagara)\b/i],
  ["roblox", /\b(roblox|luau|rojo|rbx)\b/i],
  ["minecraft", /\b(minecraft|mcfunction|datapack|command block)\b/i],
  ["blender-3d", /\b(blender|bpy|sculpt|rigging|armature|uv unwrap)\b/i],
  ["threejs", /\b(three\.?js|webgl|r3f|fiber|shader|glsl|voxel)\b/i],
  ["web-engines", /\b(phaser|pixi|babylon|playcanvas|kaplay|excalibur)\b/i],
  ["other-engines", /\b(bevy|love2d|gamemaker|defold|raylib|sdl2)\b/i],
  ["gamedev-genres", /\b(roguelike|platformer|rpg|fps|rts|puzzle|card game|tower defense|metroidvania)\b/i],
  ["gamedev-workflows", /\b(game jam|playtest|level design|game balance|narrative|dialogue)\b/i],
  ["gamedev-core", /\b(game ?dev|ecs|physics|pathfinding|sprite|tilemap|procedural generation)\b/i],
  ["academic", /\b(academic|paper|manuscript|thesis|literature review|prisma|citation|systematic review|peer review)\b/i],
  ["data-science", /\b(data science|pandas|numpy|polars|matplotlib|sklearn|pytorch|ml|statistics|notebook|csv|xlsx|spreadsheet)\b/i],
  ["verification-debugging", /\b(debug|test|pytest|jest|vitest|profil|memory leak|coverage|regression|verify|audit|a11y|cookie|lcp)\b/i],
  ["web-dev", /\b(html|css|tailwind|react|next\.?js|vue|svelte|frontend|dom|browser|chrome|extension|pwa|web ?app)\b/i],
  ["design-creative", /\b(design|ui|ux|typography|poster|flyer|canvas|generative art|p5\.?js|svg|slide|pptx|deck|branding)\b/i],
  ["media-audio", /\b(video|audio|ffmpeg|image|tts|voice|music|sfx|podcast|subtitle|transcrib|pdf|docx)\b/i],
  ["omniroute", /\b(omniroute|routing|model router|quota|fallback|provider)\b/i],
  ["prompt-engineering", /\b(prompt|system prompt|few[- ]shot|chain[- ]of[- ]thought|eval|benchmark)\b/i],
  ["token-efficiency", /\b(token|context window|compaction|budget|prune|cache)\b/i],
  ["productivity", /\b(calendar|email|notes|notion|slack|triage|todo|schedule|meeting|docs|documentation)\b/i],
  ["engineering", /\b(git|docker|kubernetes|k8s|sql|database|migration|api|security|owasp|auth|ci\/cd|deploy|refactor|architecture|graphify|codebase|cli|linux)\b/i],
];

let vaultDomainCache = { at: 0, map: new Map() };
function loadVaultDomainMap(vaultRoot = path.join(os.homedir(), ".agent-vault", "skills")) {
  const now = Date.now();
  if (now - vaultDomainCache.at < 60_000 && vaultDomainCache.map.size > 0) return vaultDomainCache.map;
  const map = new Map();
  try {
    for (const dom of fs.readdirSync(vaultRoot, { withFileTypes: true })) {
      if (!dom.isDirectory()) continue;
      const domDir = path.join(vaultRoot, dom.name);
      try {
        for (const sk of fs.readdirSync(domDir, { withFileTypes: true })) {
          if (sk.isDirectory()) map.set(sk.name, dom.name);
        }
      } catch {}
    }
  } catch {}
  vaultDomainCache = { at: now, map };
  return map;
}

export function classifySkillDomain(id, desc = "", dir = "") {
  if (dir) {
    const m = dir.replace(/\\/g, "/").match(/\.agent-vault\/skills\/([^/]+)\//);
    if (m) return m[1];
  }
  const fromVault = loadVaultDomainMap().get(id);
  if (fromVault) return fromVault;
  const text = `${String(id || "").replace(/-/g, " ")} ${desc || ""}`;
  for (const [domain, re] of DOMAIN_RULES) {
    if (re.test(text)) return domain;
  }
  return "general";
}

// ------------------------------------------------------------ full SKILL.md body index

const IDENT_STOP = new Set([
  "true", "false", "null", "undefined", "none", "return", "const", "let", "var", "function",
  "class", "import", "export", "from", "default", "async", "await", "string", "number",
  "boolean", "object", "array", "error", "warning", "note", "example", "examples", "usage",
  "overview", "summary", "readme", "skill", "file", "files", "path", "dir", "name", "type",
  "value", "data", "item", "items", "list", "output", "input", "result", "results",
]);

/** Extract headings, technical identifiers, and top body keywords from a SKILL.md body. */
export function extractBodySignals(body) {
  const src = String(body || "");
  const headings = [];
  for (const m of src.matchAll(/^#{1,4}\s+(.+)$/gm)) {
    const h = m[1].replace(/[`*_~[\]()]/g, " ").replace(/\s+/g, " ").trim();
    if (h.length >= 3 && h.length <= 120) headings.push(h);
    if (headings.length >= 25) break;
  }

  const identSet = new Set();
  const addIdent = (tok) => {
    const clean = tok.trim().replace(/^['"`([<{]+|['"`)\]}>.,;:!?]+$/g, "");
    if (clean.length < 2 || clean.length > 48) return;
    const low = clean.toLowerCase();
    if (IDENT_STOP.has(low) || STOP.has(low) || /^\d+$/.test(low)) return;
    identSet.add(low);
  };

  // Inline code spans often hold exact CLI commands, APIs, flags, file extensions, and symbols
  for (const m of src.matchAll(/`([^`\n]{2,64})`/g)) {
    const span = m[1].trim();
    if (!/\s/.test(span)) addIdent(span);
    for (const part of span.split(/[\s/|&=,;:()[\]{}]+/)) {
      if (part.length >= 2 && /[a-z]/i.test(part)) addIdent(part);
    }
    if (identSet.size >= 120) break;
  }

  // Technical patterns in prose: file extensions, PascalCase/camelCase, snake_case, kebab-tools
  for (const m of src.matchAll(/\b(?:[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*|[a-z]+_[a-z0-9_]{2,}|--[a-z][a-z0-9-]{2,})\b|\.[a-z0-9]{2,6}\b/g)) {
    addIdent(m[0]);
    if (identSet.size >= 140) break;
  }

  // Term frequency across full body (strip fenced code blocks > 400 chars of noise? keep tokens compact)
  const tf = new Map();
  for (const tok of tokenize(src.slice(0, 24_000))) {
    if (tok.length < 3 || IDENT_STOP.has(tok)) continue;
    tf.set(tok, (tf.get(tok) || 0) + 1);
  }
  const keywords = [...tf.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 90)
    .map(([t]) => t);

  return {
    headings,
    identifiers: [...identSet].slice(0, 80),
    keywords,
  };
}

/** Extract technical identifiers and file extensions from a user prompt for Stage-2 reranking. */
function extractPromptIdentifiers(text) {
  const out = new Set();
  const s = String(text || "");
  for (const m of s.matchAll(/`([^`\n]{2,48})`/g)) {
    for (const part of m[1].split(/[\s/|&=,;:()[\]{}]+/)) {
      const low = part.trim().toLowerCase();
      if (low.length >= 2 && !IDENT_STOP.has(low) && !STOP.has(low)) out.add(low);
    }
  }
  for (const m of s.matchAll(/\b(?:[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*|[a-z]+_[a-z0-9_]{2,}|[a-z0-9]+-[a-z0-9-]{2,}|--[a-z][a-z0-9-]{2,})\b|\.[a-z0-9]{2,6}\b/g)) {
    const low = m[0].toLowerCase();
    if (low.length >= 2 && !IDENT_STOP.has(low) && !STOP.has(low)) out.add(low);
  }
  return out;
}

/** Same shape the built-in skill tool returns (opencode 2.2.x Skill.prepare). */
export function skillContent(skill) {
  return [
    `<skill_content name="${skill.id}">`,
    `# Skill: ${skill.id}`,
    "",
    skill.body,
    "",
    `Base directory for this skill: ${skill.dir}`,
    "Relative paths in this skill (e.g., scripts/, reference/) are relative to this base directory.",
    "Note: file list is sampled.",
    "",
    "<skill_files>",
    ...sampleFiles(skill.dir).map((f) => `<file>${f}</file>`),
    "</skill_files>",
    "</skill_content>",
  ].join("\n");
}

export class Skills {
  constructor({ skillsDirs, routesPath, vectorCache, examplesPath = "", learnedPath = "", neutralPath = "", bodyIndexPath = "" }) {
    this.neutralPath = neutralPath;   // generic prompts for the per-skill baseline (hubness correction)
    this.bias = new Map();            // id -> mean similarity to neutral prompts; subtracted from scores
    this.dirs = skillsDirs;
    this.routesPath = routesPath;
    this.vectorCache = vectorCache;
    this.bodyIndexPath = bodyIndexPath || (vectorCache ? path.join(path.dirname(vectorCache), "skill-body-index.json") : BODY_INDEX_DEFAULT_PATH);
    this.examplesPath = examplesPath; // generated example requests per skill (tools/skill_examples.py)
    this.learnedPath = learnedPath;   // real prompts after which the agent loaded a skill itself
    this.key = "";
    this.index = null;
    this.meta = new Map();     // id -> { dir, file, body, hash, domain, signals }
    this.vectors = new Map();  // id -> Float32Array[] (description + examples + learned prompts)
    this.bodyKw = null;        // BM25 over full SKILL.md body (headings + identifiers + keywords)
    this.domainKw = null;      // Stage-1 domain gate BM25 index
    this.embedding = null;
    this.sticky = new Map();   // sessionID -> { picks, left }
  }

  stamp() {
    let k = "";
    for (const p of [this.routesPath, this.examplesPath, this.learnedPath, ...this.dirs]) {
      try { k += fs.statSync(p).mtimeMs + ":"; } catch { k += "x:"; }
    }
    return k;
  }

  loadBodyCache() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.bodyIndexPath, "utf-8"));
      if (parsed && parsed.v === BODY_INDEX_VERSION && parsed.skills && typeof parsed.skills === "object") {
        return parsed.skills;
      }
    } catch {}
    return {};
  }

  saveBodyCache(entries) {
    if (!this.bodyIndexPath) return;
    try {
      fs.mkdirSync(path.dirname(this.bodyIndexPath), { recursive: true });
      const tmp = `${this.bodyIndexPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ v: BODY_INDEX_VERSION, updatedAt: Date.now(), skills: entries }));
      fs.renameSync(tmp, this.bodyIndexPath);
    } catch {}
  }

  /** Rebuild when a skills dir or skill-routes.json changes (cheap stat). */
  refresh() {
    const k = this.stamp();
    if (this.index && k === this.key) return this.index;
    this.key = k;
    const merged = { skills: [], settings: null };
    const seen = new Set();
    this.meta.clear();

    const cachedBody = this.loadBodyCache();
    const nextBodyCache = {};
    let bodyCacheDirty = false;
    const domainDocs = new Map(); // domain -> string[]

    for (const d of this.dirs) {
      const idx = loadIndex(d, this.routesPath);
      merged.settings ??= idx.settings;
      for (const s of idx.skills) {
        if (seen.has(s.id)) continue; // first dir wins, like OpenCode's own precedence
        seen.add(s.id);
        merged.skills.push(s);
        const dir = this.findDir(d, s.id);
        if (dir) {
          const file = path.join(dir, "SKILL.md");
          const src = fs.readFileSync(file, "utf-8");
          const body = stripFrontmatter(src);
          let st = { mtimeMs: 0, size: src.length };
          try { st = fs.statSync(file); } catch {}
          const domain = classifySkillDomain(s.id, s.desc, dir);
          const prev = cachedBody[s.id];
          let signals;
          if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size && prev.domain === domain && Array.isArray(prev.keywords)) {
            signals = { headings: prev.headings || [], identifiers: prev.identifiers || [], keywords: prev.keywords || [] };
          } else {
            signals = extractBodySignals(body);
            bodyCacheDirty = true;
          }
          nextBodyCache[s.id] = { mtimeMs: st.mtimeMs, size: st.size, domain, ...signals };
          this.meta.set(s.id, { dir, file, body, domain, signals, hash: sha(`${EMBED_MODEL}\n${s.id}\n${s.desc}`) });

          let domBag = domainDocs.get(domain);
          if (!domBag) { domBag = [domain.replace(/-/g, " ")]; domainDocs.set(domain, domBag); }
          domBag.push(s.id.replace(/-/g, " "), ...signals.headings.slice(0, 6), ...signals.identifiers.slice(0, 10), ...signals.keywords.slice(0, 12));
        }
      }
    }

    if (bodyCacheDirty || Object.keys(cachedBody).length !== Object.keys(nextBodyCache).length) {
      this.saveBodyCache(nextBodyCache);
    }

    merged.settings ??= { max_suggestions: 3, min_keyword_cover: 0.5, skip_agents: [], opt_out_token: "#noskills" };
    this.index = merged;
    this.loadVectors();
    // keyword side sees the same example and learned requests as the semantic side
    merged.kw = new KeywordIndex(merged.skills.map((s) => ({ id: s.id, text: [s.kwText, ...this.texts(s.id, s.desc).slice(1)].join("\n") })));

    // Full-body BM25 index (headings 2x, identifiers 2x, top body keywords 1x)
    const bodyDocs = [];
    for (const s of merged.skills) {
      const m = this.meta.get(s.id);
      if (!m?.signals) continue;
      const { headings, identifiers, keywords } = m.signals;
      const hTxt = headings.join("\n");
      const iTxt = identifiers.join(" ");
      bodyDocs.push({ id: s.id, text: [hTxt, hTxt, iTxt, iTxt, keywords.join(" ")].filter(Boolean).join("\n") });
    }
    this.bodyKw = new KeywordIndex(bodyDocs);
    this.domainKw = new KeywordIndex([...domainDocs.entries()].map(([id, parts]) => ({ id, text: parts.join(" ") })));
    return merged;
  }

  findDir(root, id) {
    const direct = path.join(root, id);
    if (fs.existsSync(path.join(direct, "SKILL.md"))) return fs.realpathSync(direct);
    try {
      for (const name of fs.readdirSync(root)) {
        const f = path.join(root, name, "SKILL.md");
        if (fs.existsSync(f) && new RegExp(`^name:\\s*["']?${id}["']?\\s*$`, "m").test(fs.readFileSync(f, "utf-8").slice(0, 800))) {
          return fs.realpathSync(path.join(root, name));
        }
      }
    } catch {}
    return null;
  }

  texts(id, desc) {
    const ex = (this.examples?.[id]?.examples || []).slice(0, 8);
    const learned = (this.learned?.[id] || []).slice(-8);
    return [`${id.replace(/-/g, " ")}: ${desc}`, ...ex, ...learned];
  }

  /** Per-skill baseline: mean best-similarity to generic prompts. Same formula as tools/recall_eval.py. */
  async computeBias(cached) {
    const neutral = (() => { try { return JSON.parse(fs.readFileSync(this.neutralPath, "utf-8")).prompts || []; } catch { return []; } })();
    if (!neutral.length) return false;
    const h = sha(`${EMBED_MODEL}\n${neutral.join("\n")}\n${[...this.meta.values()].map((m) => m.vhash).sort().join(",")}`);
    if (cached?._bias?.hash === h) { this.bias = new Map(Object.entries(cached._bias.bias)); return false; }
    const sums = new Map();
    for (const q of neutral) {
      const qv = await embedQuery(q);
      if (!qv) return false;
      for (const [id, vs] of this.vectors) sums.set(id, (sums.get(id) || 0) + Math.max(...vs.map((v) => dot(qv, v))));
    }
    this.bias = new Map([...sums].map(([id, v]) => [id, v / neutral.length]));
    this.biasRecord = { hash: h, bias: Object.fromEntries([...this.bias].map(([k, v]) => [k, Math.round(v * 1e5) / 1e5])) };
    return true;
  }

  writeCache() {
    const out = {};
    for (const [id, vs] of this.vectors) {
      const m = this.meta.get(id);
      if (m) out[id] = { hash: m.vhash, vecs: vs.map((v) => Array.from(v, (x) => Math.round(x * 1e5) / 1e5)) };
    }
    if (this.biasRecord) out._bias = this.biasRecord;
    try {
      fs.mkdirSync(path.dirname(this.vectorCache), { recursive: true });
      const tmp = `${this.vectorCache}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(out));
      fs.renameSync(tmp, this.vectorCache);
    } catch {}
  }

  loadVectors() {
    const read = (p) => {
      if (!p) return {};
      try {
        const parsed = JSON.parse(fs.readFileSync(p, "utf-8"));
        return !parsed || typeof parsed !== "object" || Array.isArray(parsed) ? {} : parsed;
      } catch {
        return {};
      }
    };
    const cached = read(this.vectorCache);
    this.examples = read(this.examplesPath);
    this.learned = read(this.learnedPath);
    this.vectors.clear();
    const missing = [];
    for (const s of this.index.skills) {
      const m = this.meta.get(s.id);
      if (!m) continue;
      const texts = this.texts(s.id, s.desc);
      m.vhash = sha(`${EMBED_MODEL}\n${texts.join("\n")}`);
      const c = cached[s.id];
      if (c && c.hash === m.vhash && Array.isArray(c.vecs)) this.vectors.set(s.id, c.vecs.map((v) => Float32Array.from(v)));
      else missing.push({ id: s.id, texts });
    }
    if (!this.embedding) {
      this.embedding = (async () => {
        try {
          let changed = false;
          if (missing.length) {
            const flat = missing.flatMap((x) => x.texts);
            const vecs = await embedDocs(flat);
            if (vecs) {
              let k = 0;
              for (const x of missing) { this.vectors.set(x.id, vecs.slice(k, k + x.texts.length)); k += x.texts.length; }
              changed = true;
            }
          }
          if (this.vectors.size && (await this.computeBias(cached))) changed = true;
          if (changed) this.writeCache();
        } catch {
          // Background embedding errors must never escape as unhandled rejections.
        } finally {
          this.embedding = null;
        }
      })();
    }
  }

  /** Record that the agent loaded `id` itself for this prompt, so similar prompts match next time. */
  learn(id, prompt) {
    const p = String(prompt || "").replace(/\s+/g, " ").trim();
    if (!this.learnedPath || !this.meta.has(id) || p.length < 12 || p.length > 400) return false;
    const db = (() => {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.learnedPath, "utf-8"));
        return !parsed || typeof parsed !== "object" || Array.isArray(parsed) ? {} : parsed;
      } catch {
        return {};
      }
    })();
    const list = db[id] || [];
    if (list.includes(p)) return false;
    db[id] = [...list, p].slice(-8);
    try {
      fs.mkdirSync(path.dirname(this.learnedPath), { recursive: true });
      const tmp = `${this.learnedPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(db, null, 1));
      fs.renameSync(tmp, this.learnedPath);
    } catch { return false; }
    this.key = ""; // re-index (and re-embed just this skill) on the next refresh
    return true;
  }

  /**
   * 2-Stage Retrieval + Cross-Signal Reranking for one user message.
   * Stage 1: Domain gate + curated routes + BM25 over frontmatter & full SKILL.md body.
   * Stage 2: Cross-signal rerank with exact identifier hits, domain coherence, and optional embeddings.
   * Returns { inject: [{id, why, content}], hint: [{id, summary, why}], scored }.
   */
  async select(text, { agent = "", sessionID = "", loaded = new Set() } = {}) {
    text = String(text ?? "");
    const idx = this.refresh();
    if (!text.trim() || (idx.settings.opt_out_token && text.includes(idx.settings.opt_out_token))
        || (agent && (idx.settings.skip_agents || []).includes(agent))) {
      return { inject: [], hint: [], scored: [] };
    }

    const masked = maskPaths(text);
    const byId = new Map(idx.skills.map((s) => [s.id, s]));

    // Stage 1a: Curated routes + named mentions + frontmatter/example BM25
    const base = route(text, { ...idx, settings: { ...idx.settings, max_suggestions: 8 } }, agent);

    // Stage 1b: Domain gate (top 3 domains for the query)
    const domainHits = this.domainKw ? this.domainKw.search(masked, MAX_TIER2_DOMAINS).filter((d) => d.terms.length >= 1) : [];
    const domainRank = new Map(domainHits.map((d, i) => [d.id, i]));

    // Stage 1c: Full SKILL.md body BM25 retrieval
    const promptIds = extractPromptIdentifiers(text);
    const bodyById = new Map();
    if (this.bodyKw) {
      for (const b of this.bodyKw.search(masked, 20)) {
        const m = this.meta.get(b.id);
        if (!m) continue;
        const idSet = new Set(m.signals?.identifiers || []);
        let idHits = 0;
        for (const pid of promptIds) if (idSet.has(pid)) idHits++;
        // Require either solid multi-term body coverage or exact technical identifier hit
        const strongEnough = (b.terms.length >= 2 && b.cover >= 0.40) || (idHits >= 1 && b.terms.length >= 2) || (idHits >= 2);
        if (!strongEnough) continue;
        bodyById.set(b.id, { ...b, idHits, domain: m.domain });
      }
    }

    // Optional local embedding similarity (non-blocking / graceful when Ollama is down)
    const qvec = this.vectors.size ? await embedQuery(text).catch(() => null) : null;
    const sem = new Map();
    if (qvec) for (const [id, vs] of this.vectors) sem.set(id, Math.max(...vs.map((v) => dot(qvec, v))) - (this.bias.get(id) || 0));

    // Merge Stage 1 candidates
    const cand = new Map();
    for (const b of base) cand.set(b.id, { id: b.id, rule: b.score, why: b.why, summary: b.summary });

    // Add top body candidates (prefer domain-coherent or identifier-matched ones)
    const bodySorted = [...bodyById.values()]
      .sort((a, b) => {
        const aDom = domainRank.has(a.domain) ? 1 : 0;
        const bDom = domainRank.has(b.domain) ? 1 : 0;
        return (b.idHits - a.idHits) || (bDom - aDom) || (b.score - a.score);
      })
      .slice(0, 6);
    for (const b of bodySorted) {
      if (cand.has(b.id) || !byId.has(b.id)) continue;
      cand.set(b.id, { id: b.id, rule: 0, why: "", summary: byId.get(b.id).summary });
    }

    const semSorted = [...sem.entries()].sort((a, b) => b[1] - a[1]);
    for (const [id, c] of semSorted.slice(0, 5)) {
      if (c < SEM_HINT || cand.has(id) || !byId.has(id)) continue;
      cand.set(id, { id, rule: 0, why: "", summary: byId.get(id).summary });
    }

    // Stage 2: Cross-signal reranking
    const topSem = semSorted[0]?.[1] ?? 0;
    const secondSem = semSorted[1]?.[1] ?? 0;
    const scored = [...cand.values()].map((c) => {
      const m = this.meta.get(c.id);
      const s = sem.get(c.id) ?? 0;
      const b = bodyById.get(c.id);
      const idHits = b?.idHits ?? (() => {
        if (!m?.signals?.identifiers?.length || !promptIds.size) return 0;
        const set = new Set(m.signals.identifiers);
        let n = 0;
        for (const pid of promptIds) if (set.has(pid)) n++;
        return n;
      })();
      const dRank = m ? (domainRank.get(m.domain) ?? -1) : -1;
      const domainCoherence = dRank === 0 ? 1.5 : dRank > 0 ? 0.75 : 0;
      const bodyBonus = b ? Math.min(8, b.cover * 4 + Math.min(3, b.score / 8)) : 0;
      const idBonus = Math.min(6, idHits * 2.5);

      const named = /\bnamed\b/.test(c.why);
      const routed = /\broute\b/.test(c.why);
      const semLead = s >= SEM_INJECT && (s === topSem ? s - secondSem >= SEM_MARGIN : false);
      const bodyMatch = Boolean(b && (idHits >= 1 || (b.cover >= 0.55 && b.terms.length >= 2 && dRank >= 0)));
      const bodyConfident = Boolean(b && idHits >= 1 && b.cover >= 0.60 && (dRank >= 0 || idHits >= 2));
      const confident = named || routed || semLead || bodyConfident;

      const totalScore = (named ? 100 : 0)
        + c.rule
        + bodyBonus
        + idBonus
        + (c.rule > 0 || bodyMatch || s >= SEM_HINT ? domainCoherence : 0)
        + (s >= SEM_HINT ? 20 * (s - SEM_HINT + 0.05) : 0);

      const whyParts = [
        c.why,
        bodyMatch ? `body:${b.terms.slice(0, 3).join(",")}` : "",
        idHits > 0 && (bodyMatch || c.rule > 0) ? `id:${idHits}` : "",
        s >= SEM_HINT ? `sem:${s.toFixed(2)}` : "",
      ].filter(Boolean);

      return {
        ...c,
        domain: m?.domain || "general",
        body: b ? Math.round(b.cover * 100) / 100 : 0,
        idHits,
        sem: Math.round(s * 1000) / 1000,
        confident,
        bodyMatch,
        score: Math.round(totalScore * 100) / 100,
        why: whyParts.join(" "),
      };
    })
      .filter((c) => c.rule > 0 || c.sem >= SEM_ONLY_HINT || c.bodyMatch)
      .sort((a, b) => b.score - a.score);

    // a semantic-only or weak body-only near-miss next to a confident pick is noise
    const anyConfident = scored.some((c) => c.confident);
    let picks = scored.filter((c) => c.confident || c.rule > 0 || (c.bodyMatch && c.idHits >= 1) || !anyConfident).slice(0, idx.settings.max_suggestions);

    // sticky follow-ups
    const st = this.sticky.get(sessionID);
    if (!picks.length && st && st.left > 0 && text.length <= STICKY_MAX_CHARS) {
      st.left--;
      picks = st.picks.map((p) => ({ ...p, why: `${p.why} sticky` }));
    } else if (picks.length) {
      this.sticky.set(sessionID, { picks: picks.filter((p) => p.confident), left: STICKY_TURNS });
      if (this.sticky.size > 300) this.sticky.delete(this.sticky.keys().next().value);
    }

    const inject = [];
    const hint = [];
    let budget = INJECT_BUDGET;
    for (const p of picks) {
      const m = this.meta.get(p.id);
      if (loaded.has(p.id)) continue; // already in the conversation
      if (p.confident && m && inject.length < MAX_INJECT && m.body.length <= budget) {
        budget -= m.body.length;
        inject.push({ id: p.id, why: p.why, content: skillContent({ id: p.id, dir: m.dir, body: m.body }) });
      } else {
        hint.push(p);
      }
    }
    return { inject, hint, scored };
  }
}

export function hintBlock(hint) {
  if (!hint.length) return "";
  return [
    "# Skill router",
    "These installed skills may fit the user's latest request. Load each one that genuinely fits with the `skill` tool before starting; skip the rest and never mention this note.",
    ...hint.map((h) => `- \`${h.id}\`: ${h.summary}`),
  ].join("\n");
}

export function injectedNote(ids) {
  return `# Skills preloaded\nThe skill router matched the user's request and preloaded ${ids.map((i) => `\`${i}\``).join(", ")} below as <skill_content>. Follow those instructions; do not call the skill tool for them again.`;
}

/** Skills already present in the conversation (loaded by tool or injected earlier). */
export function loadedSkills(messages) {
  const out = new Set();
  if (!Array.isArray(messages)) return out;
  const re = /<skill_content name="([^"]+)">/g;
  for (const m of messages) {
    const parts = Array.isArray(m?.content) ? m.content : [{ text: m?.content }];
    for (const p of parts) {
      const t = typeof p?.text === "string" ? p.text : typeof p?.output === "string" ? p.output : "";
      for (const x of t.matchAll(re)) out.add(x[1]);
    }
  }
  return out;
}

// ------------------------------------------------------------ catalog trim (2-Tier Domain Gate)

const catalogCache = new Map();

function shortDesc(d, maxLen = 110) {
  const clean = String(d || "").replace(/^(MANDATORY|IMPORTANT):\s*/i, "").replace(/\s+/g, " ").trim();
  let first = clean.split(/(?<=[.!?])\s/)[0] || clean;
  if (first.length > maxLen) first = first.slice(0, maxLen - 1).replace(/\s+\S*$/, "") + "…";
  return first;
}

/** Build a 2-Tier Domain Gate catalog (~1.2k-1.8k chars for Tier 1 across 24 domains). */
export function buildDomainCatalog(entries, { query = "", domains = [], maxLen = 90, maxDomains = MAX_TIER2_DOMAINS } = {}) {
  const byDomain = new Map();
  for (const e of entries) {
    const dom = e.domain || classifySkillDomain(e.id, e.desc);
    let list = byDomain.get(dom);
    if (!list) { list = []; byDomain.set(dom, list); }
    list.push(e);
  }

  // Tier 1: Domain summary lines (count + top 4 representative keywords/ids)
  const domEntries = [...byDomain.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const tier1Lines = [];
  for (const [dom, list] of domEntries.slice(0, MAX_TIER1_DOMAINS)) {
    const kwCounts = new Map();
    for (const item of list) {
      for (const tok of item.id.split(/[-_]+/)) {
        const low = tok.toLowerCase();
        if (low.length >= 3 && !STOP.has(low) && low !== dom) kwCounts.set(low, (kwCounts.get(low) || 0) + 2);
      }
      for (const tok of tokenize(item.desc).slice(0, 6)) {
        if (tok.length >= 3 && !STOP.has(tok) && tok !== dom) kwCounts.set(tok, (kwCounts.get(tok) || 0) + 1);
      }
    }
    const topKw = [...kwCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 4)
      .map(([k]) => k);
    tier1Lines.push(`- ${dom} (${list.length}): ${topKw.join(", ") || list.slice(0, 3).map((x) => x.id).join(", ")}`);
  }

  // Tier 2: Expand only matched top 2-3 domains on demand (BM25 so common words do not match unrelated domains)
  let matched = [];
  if (Array.isArray(domains) && domains.length) {
    matched = domains.filter((d) => byDomain.has(d)).slice(0, maxDomains);
  } else if (query && String(query).trim()) {
    const domIdx = new KeywordIndex(
      domEntries.map(([dom, list]) => ({
        id: dom,
        text: [dom.replace(/-/g, " "), dom.replace(/-/g, " "), ...list.map((it) => `${it.id.replace(/-/g, " ")} ${shortDesc(it.desc, 80)}`)].join(" "),
      }))
    );
    const hits = domIdx.search(query, maxDomains).filter((h) => h.score > 0 && h.cover >= 0.25);
    matched = hits.map((h) => h.id);
  }

  const sections = [
    `Skill domains (${entries.length} installed across ${byDomain.size} domains; matching skills are auto-preloaded as <skill_content>):`,
    "<available_skills>",
    ...tier1Lines,
  ];
  if (matched.length) {
    sections.push("", "Expanded domain skills:");
    for (const dom of matched) {
      const list = byDomain.get(dom) || [];
      sections.push(`[${dom}]`);
      for (const item of list.slice(0, 12)) {
        sections.push(`- ${item.id}${item.name && item.name !== item.id ? ` (${item.name})` : ""}: ${shortDesc(item.desc, maxLen)}`);
      }
      if (list.length > 12) sections.push(`- ... (+${list.length - 12} more in ${dom})`);
    }
  }
  sections.push("</available_skills>");
  return sections.join("\n");
}

/**
 * Compact <available_skills>.
 * - Small catalogs (<= 25 skills): 1-line-per-skill abridged descriptions.
 * - Large catalogs (> 25 skills, e.g. 280+ live skills): 2-Tier Domain Gate (~1.2k-1.8k chars)
 *   listing domains + counts + top keywords, expanding only matched top 2-3 domains on demand.
 */
export function compactCatalog(text, maxLenOrOpts = 110, maybeOpts = {}) {
  if (!text.includes("<available_skills>")) return text;
  const opts = typeof maxLenOrOpts === "object" && maxLenOrOpts !== null ? maxLenOrOpts : (maybeOpts || {});
  const maxLen = typeof maxLenOrOpts === "number" ? maxLenOrOpts : (opts.maxLen ?? 110);
  const query = opts.query || "";
  const domains = Array.isArray(opts.domains) ? opts.domains : [];
  const tiered = Boolean(opts.tiered);
  const cacheKey = `${maxLen}|${tiered ? 1 : 0}|${query}|${domains.join(",")}|${text.length}:${sha(text.slice(0, 512) + text.slice(-512))}`;
  const hit = catalogCache.get(cacheKey);
  if (hit) return hit;

  const out = text.replace(/<available_skills>([\s\S]*?)<\/available_skills>/g, (block, body) => {
    const entries = [];
    for (const m of body.matchAll(/<skill>([\s\S]*?)<\/skill>/g)) {
      const field = (k) => (new RegExp(`<${k}>([\\s\\S]*?)</${k}>`).exec(m[1]) || [])[1]?.trim() || "";
      const id = field("id") || field("name");
      if (!id) return block; // unknown shape: leave the catalog as OpenCode wrote it
      entries.push({ id, name: field("name"), desc: field("description"), domain: field("domain") || "" });
    }
    if (!entries.length) return block;
    if (entries.length > TIER_CATALOG_THRESHOLD || tiered) {
      return buildDomainCatalog(entries, { query, domains, maxLen: Math.min(maxLen, 90), maxDomains: opts.maxDomains ?? MAX_TIER2_DOMAINS });
    }
    const lines = entries.map((e) => `- ${e.id}${e.name && e.name !== e.id ? ` (${e.name})` : ""}: ${shortDesc(e.desc, maxLen)}`);
    return `Skill catalog (id: abridged description; matching skills are usually preloaded for you as <skill_content>):\n<available_skills>\n${lines.join("\n")}\n</available_skills>`;
  });

  catalogCache.set(cacheKey, out);
  if (catalogCache.size > 16) catalogCache.delete(catalogCache.keys().next().value);
  return out;
}
