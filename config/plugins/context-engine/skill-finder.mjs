// skill-finder: when no installed skill fits a request, look for one on skills.sh, install it and
// use it in the same turn.
//
// Per user message, only when the local router found nothing (no inject, no hint) and the message
// reads like a specialist task (generic coding/CLI tasks without explicit file-format/tool intent
// are blocked before any network call):
//   1. one fast gateway call: does it need a specialist skill, and a 2-4 keyword query (most stop here)
//   1b. skills.sh search with that query (the same API as `skills find`), ~0.4 s
//   2. drop installed names, sources that are not GitHub owner/repo, and skills with few installs
//   3. description of the top candidates (skills.sh page meta), multi-token domain/capability alignment,
//      and embedding similarity (raised threshold)
//   4. a second gateway call judges whether one candidate is about the exact same technology and task
//   5. `bin/oc-skills add` installs it (skillspector scan; flagged = removed again), the router
//      re-indexes, and the body is injected for this turn with a one-line note for the user
// Every step is time-boxed; a negative result is cached per request text for a day, so retries
// and follow-ups cost nothing. Settings: "auto_install" in skill-routes.json.
//   OPENCODE_NO_SKILL_INSTALL=1  off        "#noinstall" in a prompt: off for that message
import { execFile } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { embedDocs, embedQuery, dot } from "./embed.mjs";
import { allowed, loadZenithConfig } from "../../lib/zenith-config.mjs";

export const DEFAULTS = {
  enabled: true,
  min_installs: 300,         // popularity floor (every install is also security-scanned)
  min_similarity: 0.45,      // raised confidence floor: request vs skill description (cosine)
  min_alignment_tokens: 2,   // require multi-token domain/capability alignment
  max_candidates: 4,
  max_per_day: 8,
  plan_model: "omni-quick",  // gateway models (with fallback to "omni-explore")
  judge_model: "omni-quick",
  fallback_model: "omni-explore",
  search_timeout_ms: 4000,
  install_timeout_ms: 90000,
  min_words: 5,
};
const GITHUB_SOURCE = /^[\w.-]+\/[\w.-]+$/;
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);

// Explicit file-format, conversion, SaaS, cloud, framework, or specialist tool intent.
const EXPLICIT_SPECIALIST_INTENT = new RegExp(
  [
    // File formats & media/document conversion
    "\\.(?:pdf|docx|pptx|xlsx|xlsm|epub|parquet|proto|avro|tex|svg|mp4|mov|mkv|wav|mp3)\\b",
    "\\b(?:markitdown|pandoc|ffmpeg|imagemagick|latex|pdf|docx|pptx|xlsx|epub|ocr|markdown conversion|convert .{0,24} to markdown)\\b",
    // Cloud, infra, DB, SaaS, payments, observability
    "\\b(?:stripe|webhook|billing portal|terraform|kubernetes|k8s|helm|ansible|nix|nixos|docker|podman|aws|gcp|azure|cloudflare|vercel|netlify|supabase|firebase|prisma|drizzle|alembic|graphql|grpc|kafka|redis|postgres(?:ql)?|mongodb|elasticsearch|clickhouse|snowflake|bigquery|dbt|airflow|mlflow|sentry|datadog|opentelemetry|prometheus|grafana|github actions|gitlab ci)\\b",
    // Specialist frameworks, engines, desktop/mobile, AI ecosystems
    "\\b(?:next\\.?js|nextjs|nuxt|remix|astro|sveltekit|swiftui|jetpack compose|flutter|react native|expo|tauri|electron|godot|unity|unreal|blender|roblox|three\\.?js|threejs|webgl|phaser|babylon|playwright|puppeteer|remotion|manim|langchain|langgraph|llamaindex|mcp server|oauth|saml|oidc|webauthn|passkey|shopify|twilio|slack bot|discord bot|notion api|figma|obsidian)\\b",
  ].join("|"),
  "i"
);

// Generic coding / CLI / script prompts that a capable coding model handles directly without installing a skill.
const GENERIC_CODING_TASK = /\b(?:write|create|build|make|implement|refactor|fix|debug|add|update|optimize|clean ?up)\b.{0,45}\b(?:python|bash|shell|sh|js|javascript|typescript|ts|node|go|golang|rust|ruby|php|java|c\+\+|cli|script|command[- ]line|function|class|module|helper|utility|parser|argparse|click|typer|algorithm|data structure|regex|unit test|test suite|crud|rest api)\b/i;

const ALIGN_STOP = new Set(
  ("a an the and or for with to in on of by from as at is are was were be been being have has had do does did " +
   "will would can could should may might must this that these those it its my your our their we you i me " +
   "write create build make implement refactor fix debug add update set up configure use using run help " +
   "please need want like just simple basic plain code coding script scripts cli tool tools app project " +
   "file files folder directory line lines data text output input print parse process handle handling " +
   "python javascript typescript bash shell node go rust java ruby php").split(" ")
);

function normToken(t) {
  let s = String(t || "").toLowerCase().replace(/[^a-z0-9+#]/g, "");
  if (s.length > 4 && s.endsWith("ies")) s = s.slice(0, -3) + "y";
  else if (s.length > 3 && s.endsWith("s") && !/(ss|us|is|js)$/.test(s)) s = s.slice(0, -1);
  return s;
}

function alignTokens(text) {
  const out = new Set();
  const raw = String(text || "").toLowerCase().replace(/next\.js/g, "nextjs").replace(/three\.js/g, "threejs").replace(/node\.js/g, "nodejs");
  for (const m of raw.match(/[a-z0-9][a-z0-9+#.-]{1,}/g) || []) {
    const parts = m.includes("-") || m.includes(".") ? [m, ...m.split(/[-.]+/)] : [m];
    for (const p of parts) {
      const n = normToken(p);
      if (n.length >= 2 && !ALIGN_STOP.has(n) && !/^\d+$/.test(n)) out.add(n);
    }
  }
  return out;
}

/** True when a prompt is a generic coding/CLI task with no explicit specialist file-format/tool intent. */
export function isGenericCodingTask(text) {
  const s = String(text || "");
  if (EXPLICIT_SPECIALIST_INTENT.test(s)) return false;
  return GENERIC_CODING_TASK.test(s);
}

/** Compute multi-token domain/capability alignment between prompt, query, and candidate skill. */
export function candidateAlignment(text, query, cand) {
  const promptToks = alignTokens(text);
  const idToks = alignTokens(String(cand?.skillId || cand?.name || "").replace(/-/g, " "));
  const descToks = alignTokens(`${cand?.skillId || ""} ${cand?.desc || ""}`);
  const matched = [];
  for (const t of promptToks) {
    if (descToks.has(t)) matched.push(t);
  }
  let idHits = 0;
  for (const t of idToks) {
    if (promptToks.has(t)) idHits++;
  }
  const queryToks = alignTokens(query);
  let queryHits = 0;
  for (const t of queryToks) {
    if (descToks.has(t)) queryHits++;
  }
  return { matched, idHits, queryHits, ok: matched.length >= 2 && (idHits >= 1 || matched.length >= 3) };
}

export function omnirouteChatUrl() {
  const base = (process.env.OMNIROUTE_URL || "http://127.0.0.1:20128").replace(/\/+$/, "");
  if (base.endsWith("/v1/chat/completions")) return base;
  if (base.endsWith("/v1")) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

function gatewayKey(configDir) {
  if (process.env.OMNIROUTE_API_KEY) return process.env.OMNIROUTE_API_KEY;
  const dirs = [
    process.env.OPENCODE_CONFIG_DIR,
    configDir,
    ...(process.env.OPENCODE_CONFIG_DIR ? [] : [path.join(os.homedir(), ".config/opencode")]),
  ].filter(Boolean);
  for (const d of dirs) {
    try {
      const env = fs.readFileSync(path.join(d, "free-models.env"), "utf-8");
      const val = (env.match(/^OMNIROUTE_API_KEY=(.*)$/m)?.[1] || "").trim().replace(/^["']|["']$/g, "");
      if (val) return val;
    } catch {}
  }
  return "";
}

export class SkillFinder {
  constructor({ dir, routesPath, statePath, log, policy } = {}) {
    const resolvedDir = dir || process.env.OPENCODE_CONFIG_DIR || path.join(os.homedir(), ".config/opencode");
    this.policy = policy;
    this.dir = resolvedDir;
    this.routesPath = routesPath || path.join(resolvedDir, "skill-routes.json");
    this.statePath = statePath || path.join(resolvedDir, "state/skill-finder.json");
    this.log = log || (() => {});
    try { this.state = JSON.parse(fs.readFileSync(this.statePath, "utf-8")); } catch { this.state = { negative: {}, installs: [] }; }
  }

  resolvePolicy() {
    if (this.policy) return this.policy;
    const cfgDir = process.env.OPENCODE_CONFIG_DIR || this.dir;
    const cfgFile = cfgDir ? path.join(cfgDir, "zenith-config.json") : undefined;
    return cfgFile && fs.existsSync(cfgFile) ? loadZenithConfig(cfgFile) : loadZenithConfig();
  }

  resolveDynamicModels(policy) {
    const pickFrom = (list) => {
      const out = [];
      if (!Array.isArray(list)) return out;
      for (const raw of list) {
        if (typeof raw !== "string" || !raw.startsWith("omniroute/")) continue;
        const clean = raw.split("#")[0].trim();
        if (!(allowed(clean, "chore", policy) || allowed(clean, "background", policy))) continue;
        const gid = clean.slice("omniroute/".length);
        if (gid && !out.includes(gid)) out.push(gid);
      }
      return out;
    };
    try {
      const laddersPath = path.join(this.dir, "ladders.json");
      if (!fs.existsSync(laddersPath)) return { quick: [], explore: [] };
      const ladders = JSON.parse(fs.readFileSync(laddersPath, "utf-8").replace(/^\uFEFF/, ""));
      return {
        quick: pickFrom(ladders?.categories?.quick),
        explore: pickFrom(ladders?.categories?.explore),
      };
    } catch {
      return { quick: [], explore: [] };
    }
  }

  settings() {
    let raw = {};
    try {
      raw = JSON.parse(fs.readFileSync(this.routesPath, "utf-8")).auto_install || {};
    } catch {}
    const policy = this.resolvePolicy();
    const dyn = this.resolveDynamicModels(policy);
    const dynamicPlan = dyn.quick[0] || dyn.explore[0] || DEFAULTS.plan_model;
    const dynamicFallback =
      dyn.explore.find((m) => m !== dynamicPlan) ||
      dyn.quick.find((m) => m !== dynamicPlan) ||
      DEFAULTS.fallback_model;

    const merged = {
      ...DEFAULTS,
      plan_model: dynamicPlan,
      judge_model: dynamicPlan,
      fallback_model: dynamicFallback,
      ...raw,
    };
    if (merged.plan_model === "auto/best-fast") merged.plan_model = dynamicPlan;
    if (merged.judge_model === "auto/best-fast") merged.judge_model = dynamicPlan;
    if (merged.fallback_model === "auto/best-fast") merged.fallback_model = dynamicFallback;
    return merged;
  }

  save() {
    try {
      const day = Date.now() - 86_400_000;
      for (const [k, t] of Object.entries(this.state.negative)) if (t < day) delete this.state.negative[k];
      this.state.installs = this.state.installs.filter((i) => i.at > Date.now() - 30 * 86_400_000);
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      fs.writeFileSync(this.statePath, JSON.stringify(this.state, null, 1));
    } catch {}
  }

  taskLike(text, cfg) {
    const words = text.replace(/https?:\/\/\S+/g, " ").match(/[a-z][a-z0-9+#.-]*/gi) || [];
    if (words.length < cfg.min_words) return false;
    if (/^\s*(hi|hello|hey|thanks|thank you|ok|okay|yes|no|lol)\b/i.test(text) && words.length < 10) return false;
    if (isGenericCodingTask(text)) return false;
    return true;
  }

  async chat(model, prompt, maxTokens, timeoutMs, fallbackModel = DEFAULTS.fallback_model) {
    const policy = this.resolvePolicy();
    const candidates = [...new Set([model, fallbackModel].filter(Boolean))];
    const permitted = candidates.filter(
      (m) => allowed(`omniroute/${m}`, "chore", policy) || allowed(`omniroute/${m}`, "background", policy),
    );
    if (!permitted.length) throw new Error("background model disabled by routing policy");
    const key = gatewayKey(this.dir);
    if (!key) throw new Error("no gateway key");
    const url = omnirouteChatUrl();
    let lastErr = null;
    for (const m of permitted) {
      try {
        const r = await fetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify({ model: m, max_tokens: maxTokens, temperature: 0, messages: [{ role: "user", content: prompt }] }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!r.ok) { lastErr = new Error(`${m} ${r.status}`); continue; }
        const d = await r.json();
        return String(d?.choices?.[0]?.message?.content || "");
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error("gateway chat failed");
  }

  // One fast call: does this request need specialised instructions, and what would a skill for it
  // be called? skills.sh search matches topics, not sentences, so this also writes the query.
  async plan(text, cfg) {
    const out = await this.chat(cfg.plan_model, `Request to a coding/computer assistant:\n"""${text.slice(0, 1200)}"""\n\n` +
      `Would an expert instruction package ("skill") for a SPECIFIC named third-party technology, SDK, cloud platform, or specialist file format materially help with this request? ` +
      `Answer false for general programming, plain Python/JS/Bash CLI scripts, refactoring, debugging, general knowledge, chit-chat, or anything a capable coding assistant does well without a specialist package.\n` +
      `Reply with JSON only: {"needs_skill": true|false, "query": "2-4 keywords: the specific technology/tool + task, e.g. 'stripe webhooks' or 'terraform aws s3'"}`, 80, 12000, cfg.fallback_model);
    try { return JSON.parse(out.match(/\{[\s\S]*\}/)[0]); } catch { return { needs_skill: false }; }
  }

  async search(query, cfg) {
    const r = await fetch(`https://skills.sh/api/search?q=${encodeURIComponent(query)}&limit=10`, { signal: AbortSignal.timeout(cfg.search_timeout_ms) });
    if (r.status === 429) { this.backoffUntil = Date.now() + 120_000; throw new Error("skills.sh rate limit; pausing 2 min"); }
    if (!r.ok) throw new Error(`search ${r.status}`);
    return (await r.json()).skills || [];
  }

  async describe(c, cfg) {
    const r = await fetch(`https://skills.sh/${c.id}`, { signal: AbortSignal.timeout(cfg.search_timeout_ms), redirect: "follow" });
    const html = await r.text();
    const m = html.match(/<meta name="description" content="([^"]+)"/);
    return m ? m[1].replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&") : "";
  }

  async judge(text, cands, cfg) {
    const list = cands.map((c, i) => `${i + 1}. ${c.skillId} (${c.source}): ${c.desc}`).join("\n");
    const out = await this.chat(cfg.judge_model, `A coding/computer assistant got this request:\n"""${text.slice(0, 1200)}"""\n\nInstallable skills (instruction packages):\n${list}\n\n` +
      `Which ONE skill is specifically about BOTH the exact technology/tool AND the exact task of this request? ` +
      `Reject loosely related skills, file-conversion tools when no conversion was asked, or skills for a different stack (e.g. React Native does not fit SwiftUI; markitdown does not fit a plain Python CLI). ` +
      `Reply with the number only, or 0 if none clearly fits.`, 5, 20000, cfg.fallback_model);
    const n = parseInt(out.match(/\d+/)?.[0] || "0", 10);
    return n >= 1 && n <= cands.length ? n : 0;
  }

  install(c, cfg) {
    const baseDir = process.env.OPENCODE_CONFIG_DIR || this.dir;
    return new Promise((resolve) => {
      execFile(path.join(baseDir, "bin/oc-skills"), ["add", c.source, c.skillId], {
        timeout: cfg.install_timeout_ms, env: { ...process.env, OC_SKILLS_AUTO: "1" }, windowsHide: true,
      }, (err, out, errOut) => resolve({ ok: !err, out: `${out}${errOut}`.slice(-600) }));
    });
  }

  /** installedIds: Set of skill ids present now. Returns {id, source, installs} or null. */
  async find(text, installedIds, { dryRun = false } = {}) {
    const cfg = this.settings();
    if (!cfg.enabled || process.env.OPENCODE_NO_SKILL_INSTALL === "1" || text.includes("#noinstall")) return null;
    if (!this.taskLike(text, cfg)) return null;
    const key = sha(text.trim().toLowerCase());
    if (this.state.negative[key]) return null;
    const today = this.state.installs.filter((i) => i.at > Date.now() - 86_400_000).length;
    if (today >= cfg.max_per_day) return null;
    const t0 = performance.now();
    const stamp = (what) => { this.log(`skill-finder ${Math.round(performance.now() - t0)}ms ${what} | ${text.slice(0, 80).replace(/\s+/g, " ")}`); };
    if (this.backoffUntil && Date.now() < this.backoffUntil) return null;
    try {
      const plan = await this.plan(text, cfg);
      if (!plan.needs_skill || !plan.query) { this.state.negative[key] = Date.now(); this.save(); stamp("no skill needed"); return null; }
      const ok = (c) => !installedIds.has(c.skillId) && !installedIds.has(c.name) && GITHUB_SOURCE.test(c.source) && (c.installs || 0) >= cfg.min_installs;
      let words = String(plan.query).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5);
      let found = [];
      for (let tries = 0; words.length && tries < 3 && !found.length; tries++, words = words.slice(0, -1)) {
        found = (await this.search(words.join(" "), cfg)).filter(ok);
        if (!found.length) await new Promise((r) => setTimeout(r, 300));
      }
      let cands = found
        .sort((a, b) => (b.installs || 0) - (a.installs || 0))
        .slice(0, cfg.max_candidates);
      if (!cands.length) { this.state.negative[key] = Date.now(); this.save(); stamp(`no candidates (q="${plan.query}")`); return null; }
      const descs = await Promise.all(cands.map((c) => this.describe(c, cfg).catch(() => "")));
      cands = cands.map((c, i) => ({ ...c, desc: descs[i] })).filter((c) => c.desc);

      // Multi-token domain/capability alignment gate (blocks off-topic installs like markitdown on Python CLI)
      const minAlign = cfg.min_alignment_tokens ?? DEFAULTS.min_alignment_tokens;
      cands = cands
        .map((c) => ({ ...c, align: candidateAlignment(text, plan.query, c) }))
        .filter((c) => c.align.matched.length >= minAlign && (c.align.idHits >= 1 || c.align.matched.length >= minAlign + 1));
      if (!cands.length) { this.state.negative[key] = Date.now(); this.save(); stamp(`low alignment (q="${plan.query}")`); return null; }

      const q = await embedQuery(text);
      const vecs = q && cands.length ? await embedDocs(cands.map((c) => `${c.skillId}: ${c.desc}`), 8000) : null;
      if (vecs) cands = cands.map((c, i) => ({ ...c, sim: vecs[i] ? dot(q, vecs[i]) : 0 })).filter((c) => c.sim >= cfg.min_similarity).sort((a, b) => b.sim - a.sim);
      if (!cands.length) { this.state.negative[key] = Date.now(); this.save(); stamp(`below similarity (q="${plan.query}")`); return null; }
      const n = await this.judge(text, cands.slice(0, 3), cfg);
      if (!n) { this.state.negative[key] = Date.now(); this.save(); stamp(`judge: none of ${cands.slice(0, 3).map((c) => `${c.skillId}(${c.sim?.toFixed(2)})`).join(",")}`); return null; }
      const pick = cands[n - 1];
      if (dryRun) { stamp(`dry-run pick ${pick.id} (q="${plan.query}")`); return { id: pick.skillId, source: pick.source, installs: pick.installs, query: plan.query, dryRun: true }; }
      const res = await this.install(pick, cfg);
      if (!res.ok) { this.state.negative[key] = Date.now(); this.save(); stamp(`install failed ${pick.id}: ${res.out.replace(/\s+/g, " ").slice(-200)}`); return null; }
      this.state.installs.push({ id: pick.skillId, source: pick.source, installs: pick.installs, at: Date.now(), for: text.slice(0, 120) });
      this.save();
      stamp(`installed ${pick.id} (${pick.installs} installs, sim ${pick.sim?.toFixed(2)})`);
      return { id: pick.skillId, source: pick.source, installs: pick.installs };
    } catch (e) {
      stamp(`error ${e.message}`);
      return null;
    }
  }
}
