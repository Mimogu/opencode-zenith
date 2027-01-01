// The strongest measured model that can run a session: reviewer ranking (tools/reviewer_eval.mjs, real
// sessions with known verdicts), ladders.json (paid + top-scored build/review >= 80), and zenith-config
// overrides, filtered to models declared in opencode.json. Used to escalate a failing turn (verify-claims)
// and to start risky own-machine changes on a strong model (context engine).
import fs from "fs";
import os from "os";
import { createRequire } from "module";
import path from "path";
import { fileURLToPath } from "url";
import { allowed, isFreeModel, isModelListed, isPaidModel, loadZenithConfig } from "../../lib/zenith-config.mjs";

const require = createRequire(import.meta.url);
const DEFAULT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const resolveDir = (dir) => dir || process.env.OPENCODE_CONFIG_DIR || DEFAULT_DIR;

// Frontier / strong model families (excluding free, flash, lite, mini, nano, quick, explore tiers).
// Proxy/combo routes (omniroute/*) are never blindly treated as frontier strong models.
const STRONG_NAME = /\bclaude-(sonnet|opus|fable)/;
const PROXY_COMBO_ROUTE = /^omniroute\//i;
const FRONTIER_NAME = /(?:^|\/)(?:claude-(?:opus|sonnet|fable)|gpt-[56](?:\.\d+)?(?:-(?:astra|sol|terra|codex|pro))?$|o[134](?:-pro)?$|gemini-[34](?:\.\d+)?-(?:pro|carbon|neon|helium|ultra)|deepseek-r\d|kimi-k\d|qwen3(?:\.\d+)?-max)/i;
const WEAK_TIER_NAME = /(?:(?:-|:)free$|\b(?:free|flash|lite|mini|nano|haiku|small|tiny|micro|quick|explore)\b)/i;
const STANDBY_WEAK_NAME = /(?:lightning|laguna-xs|step-5|bolt|\b(?:nano|mini|tiny|micro|small|lite|flash|quick|explore)\b|-xs\b)/i;
const DIRECT_PROVIDER_PREFIXES = new Set([
  "nvidia", "groq", "openrouter", "explabs", "opencode", "opencode-go",
  "anthropic", "openai", "google", "google-ai-plan", "claude-agent",
  "github-copilot", "vertex", "google-vertex", "bedrock", "amazon-bedrock",
  "azure", "xai", "deepseek", "mistral", "cohere", "perplexity", "together",
  "fireworks", "ollama", "lmstudio",
]);
const PAID_PROVIDER_SUFFIX_RE = /-(?:plan|pro|sub|subscription|copilot|enterprise)$/i;

const normScore = (x) => (typeof x === "number" && Number.isFinite(x) ? (x > 1 ? x / 100 : x) : 0);

let jsonCache = new Map();
function readJsonCached(relPath, configDir) {
  const dir = resolveDir(configDir);
  let full = path.join(dir, relPath);
  if (!fs.existsSync(full) && dir !== DEFAULT_DIR) full = path.join(DEFAULT_DIR, relPath);
  try {
    const st = fs.statSync(full);
    const hit = jsonCache.get(full);
    if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.data;
    const data = JSON.parse(fs.readFileSync(full, "utf-8").replace(/^\uFEFF/, ""));
    if (jsonCache.size > 64) jsonCache.clear();
    jsonCache.set(full, { mtime: st.mtimeMs, size: st.size, data });
    return data;
  } catch { return null; }
}

function readOpencodeCfg(configDir) {
  const dir = resolveDir(configDir);
  for (const base of dir === DEFAULT_DIR ? [dir] : [dir, DEFAULT_DIR]) {
    for (const name of ["opencode.json", "opencode.json.template"]) {
      const full = path.join(base, name);
      if (!fs.existsSync(full)) continue;
      try {
        const st = fs.statSync(full);
        const hit = jsonCache.get(full);
        if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.data;
        const data = JSON.parse(fs.readFileSync(full, "utf-8").replace(/^\uFEFF/, ""));
        if (jsonCache.size > 64) jsonCache.clear();
        jsonCache.set(full, { mtime: st.mtimeMs, size: st.size, data });
        return data;
      } catch {}
    }
  }
  return null;
}

function readZenithCfg(configDir) {
  const dir = resolveDir(configDir);
  const p = path.join(dir, "zenith-config.json");
  return fs.existsSync(p) ? loadZenithConfig(p) : loadZenithConfig();
}

function isBlockedByPolicy(model, cfg) {
  if (!model || typeof model !== "string") return true;
  const id = model.split("#")[0];
  if (Array.isArray(cfg?.weakModels) && isModelListed(id, cfg.weakModels)) return true;
  if (Array.isArray(cfg?.excludedModels) && isModelListed(id, cfg.excludedModels)) return true;
  return false;
}

/** True for non-proxy paid frontier/strong models (e.g. openai/gpt-6.3-astra, anthropic/claude-opus-5.5),
 *  excluding free models, omniroute/* proxy routes, weak/flash/mini/haiku tiers, and policy-blocked IDs. */
export function isPaidFrontierStrong(model, cfg = loadZenithConfig()) {
  if (!model || typeof model !== "string") return false;
  const id = model.split("#")[0].trim();
  if (!id || PROXY_COMBO_ROUTE.test(id)) return false;
  if (isBlockedByPolicy(id, cfg)) return false;
  if (isFreeModel(id, cfg)) return false;
  if (!isPaidModel(id, cfg)) return false;
  if (WEAK_TIER_NAME.test(id)) return false;
  return true;
}

function paidRankedModels(configDir) {
  const data = readJsonCached("ladders.json", configDir);
  const cats = data?.paid?.categories || {};
  const set = new Set();
  for (const key of ["build", "review", ...Object.keys(cats)]) {
    const list = cats[key];
    if (Array.isArray(list)) for (const m of list) if (typeof m === "string") set.add(m.split("#")[0]);
  }
  return set;
}

function ladderBuildReviewScore(entry) {
  if (typeof entry === "number") return normScore(entry);
  if (!entry || typeof entry !== "object") return 0;
  const pc = entry.per_category || entry;
  return Math.max(normScore(pc?.build), normScore(pc?.review));
}

function highScoredLadderModels(configDir, minScore = 0.8) {
  const data = readJsonCached("ladders.json", configDir);
  const scores = data?.scores || {};
  const ranked = [];
  for (const [m, v] of Object.entries(scores)) {
    const score = ladderBuildReviewScore(v);
    if (score >= minScore) ranked.push({ model: m.split("#")[0], score });
  }
  ranked.sort((a, b) => b.score - a.score);
  return ranked;
}

export function highScoredLabModels(configDir) {
  const data = readJsonCached("state/lab_results.json", configDir);
  const scores = data?.scores || {};
  const set = new Set();
  for (const [m, v] of Object.entries(scores)) {
    const build = normScore(typeof v === "object" ? v?.build : v);
    const review = normScore(typeof v === "object" ? v?.review : v);
    if (build >= 0.85 || review >= 0.85) {
      set.add(m.split("#")[0]);
    }
  }
  return set;
}

function allDeclaredByProvider(configDir) {
  const cfg = readOpencodeCfg(configDir);
  const byProv = new Map();
  const all = new Set();
  for (const [prov, pcfg] of Object.entries(cfg?.providers || {})) {
    const models = new Set();
    for (const [id, mcfg] of Object.entries(pcfg?.models || {})) {
      if (mcfg?.type === "image") continue;
      const full = `${prov}/${id}`;
      models.add(full);
      all.add(full);
    }
    byProv.set(prov, models);
  }
  return { byProv, all, cfg };
}

function declaredModels(provider = "omniroute", configDir) {
  return allDeclaredByProvider(configDir).byProv.get(provider) || new Set();
}

/** Normalize a model ID from state/reviewer-ranking.json without double-prefixing `omniroute/`.
 *  - `omniroute/omni-review` -> `omniroute/omni-review`
 *  - `omniroute/omniroute/x` -> `omniroute/x`
 *  - `nvidia:nvidia/model` -> `nvidia/nvidia/model`
 *  - exact declared or direct-provider `provider/model` (`nvidia/new-model`, `openrouter/...`,
 *    `anthropic/...`, `openai/...`, `google/...`, etc.) -> kept as-is
 *  - bare gateway id (`omni-review`, `gemini/gemini-3-flash-preview`) -> `omniroute/<id>` */
export function normalizeRankedModel(raw, allDeclared = null, declaredProviders = null) {
  const s = String(raw || "").split("#")[0].trim();
  if (!s) return "";
  const colon = /^([a-z0-9_-]+):(.+)$/i.exec(s);
  if (colon) return `${colon[1].toLowerCase()}/${colon[2]}`;
  if (/^omniroute\//i.test(s)) return `omniroute/${s.replace(/^(?:omniroute\/)+/i, "")}`;
  if (allDeclared?.has(s)) return s;
  const slash = s.indexOf("/");
  if (slash > 0) {
    const prov = s.slice(0, slash).toLowerCase();
    if (
      DIRECT_PROVIDER_PREFIXES.has(prov) ||
      PAID_PROVIDER_SUFFIX_RE.test(prov) ||
      (declaredProviders?.has(prov) && prov !== "omniroute")
    ) {
      return s;
    }
    if (allDeclared && prov !== "omniroute") {
      for (const m of allDeclared) {
        if (m.toLowerCase().startsWith(`${prov}/`)) return s;
      }
    }
  }
  return `omniroute/${s.replace(/^omniroute\//i, "")}`;
}

// Standby strong tier: direct-provider models with their own quota (discovered dynamically from
// state/reviewer-ranking.json, ladders.json build/review >= 80, and opencode.json declarations),
// used when every primary strong route is cooling or unavailable.
const STANDBY_MIN = 0.7;
const LADDER_STRONG_MIN = 0.8;

/** Measured/verified standby models only (reviewer-ranking >= 0.7 or ladders build/review >= 80).
 *  Unmeasured cold-start declarations are intentionally excluded so isStrong() never skips
 *  verification on uncalibrated free models. */
function verifiedStandbyModels(configDir, eligible = () => true) {
  const { byProv, all } = allDeclaredByProvider(configDir);
  const zcfg = readZenithCfg(configDir);
  const nvidiaDeclared = byProv.get("nvidia") || new Set();
  const out = [];
  const add = (m) => {
    if (!m || out.includes(m) || PROXY_COMBO_ROUTE.test(m) || !eligible(m)) return;
    if (isBlockedByPolicy(m, zcfg)) return;
    if (WEAK_TIER_NAME.test(m) || STANDBY_WEAK_NAME.test(m)) return;
    out.push(m);
  };

  // 1. Direct-provider entries in state/reviewer-ranking.json (e.g. "nvidia:<model>", "groq:<model>")
  try {
    const ranking = readJsonCached("state/reviewer-ranking.json", configDir)?.ranking || [];
    const directRanked = ranking
      .filter((r) => normScore(r.score) >= STANDBY_MIN)
      .sort((a, b) => normScore(b.score) - normScore(a.score))
      .map((r) => normalizeRankedModel(r.model, all, byProv))
      .filter((m) => m && !PROXY_COMBO_ROUTE.test(m) && all.has(m));
    for (const m of directRanked) add(m);
  } catch {}
  if (out.length) return out;

  // 2. High-scored (>= 80 in build/review) models from ladders.json on declared direct providers.
  // Prefer declared NVIDIA standby routes when present (separate free NIM quota).
  const hiLadder = highScoredLadderModels(configDir, LADDER_STRONG_MIN);
  for (const { model } of hiLadder) {
    if (nvidiaDeclared.has(model)) add(model);
  }
  if (out.length) return out;

  // 3. Other declared non-omniroute direct providers with build/review >= 80 (when no NVIDIA standby exists)
  if (!nvidiaDeclared.size) {
    for (const { model } of hiLadder) {
      if (all.has(model) && !PROXY_COMBO_ROUTE.test(model)) add(model);
    }
  }
  return out;
}

export function standbyModels(configDir, eligible = () => true) {
  const verified = verifiedStandbyModels(configDir, eligible);
  if (verified.length) return verified;

  const { byProv, all } = allDeclaredByProvider(configDir);
  const zcfg = readZenithCfg(configDir);
  const nvidiaDeclared = byProv.get("nvidia") || new Set();
  const out = [];
  const add = (m) => {
    if (!m || out.includes(m) || PROXY_COMBO_ROUTE.test(m) || !eligible(m)) return;
    if (isBlockedByPolicy(m, zcfg)) return;
    if (WEAK_TIER_NAME.test(m) || STANDBY_WEAK_NAME.test(m)) return;
    out.push(m);
  };

  // 4. Cold-start escalation fallback (no ranking/scores yet): exclude weak/small models
  //    (lightning, laguna-xs, step-5, etc.); note these do NOT make isStrong() return true.
  const ladders = readJsonCached("ladders.json", configDir);
  const ladderOrder = [
    ...(ladders?.categories?.build || []),
    ...(ladders?.categories?.review || []),
  ].map((m) => String(m).split("#")[0]);
  if (nvidiaDeclared.size) {
    for (const m of ladderOrder) {
      if (nvidiaDeclared.has(m)) add(m);
    }
    for (const m of nvidiaDeclared) add(m);
    if (out.length) return out;
  }

  for (const m of paidRankedModels(configDir)) {
    if (!PROXY_COMBO_ROUTE.test(m)) add(m);
  }
  for (const m of ladderOrder) {
    if (all.has(m) && !PROXY_COMBO_ROUTE.test(m)) add(m);
  }
  return out;
}

// ------------------------------------------------------------------ shared short-TTL readonly SQLite helper

const getDbPath = () => process.env.OPENCODE_DB_PATH || path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local/share"), "opencode/opencode.db");
const DB_IDLE_TTL_MS = 5_000;
const SPEED_TTL_MS = 600_000;
const PIN_TTL_MS = 30_000;

let sharedDb = null;
let sharedDbPath = "";
let sharedDbTimer = null;

function closeSharedDb() {
  if (sharedDbTimer) { clearTimeout(sharedDbTimer); sharedDbTimer = null; }
  if (sharedDb) {
    try { sharedDb.close(); } catch {}
    sharedDb = null;
    sharedDbPath = "";
  }
}

function withReadonlyDb(fn) {
  const dbPath = getDbPath();
  if (!dbPath || !fs.existsSync(dbPath)) return undefined;
  try {
    if (!sharedDb || sharedDbPath !== dbPath) {
      closeSharedDb();
      const { Database } = require("bun:sqlite");
      sharedDb = new Database(dbPath, { readonly: true });
      try { sharedDb.exec("PRAGMA busy_timeout = 1000"); } catch {}
      sharedDbPath = dbPath;
    }
    if (sharedDbTimer) clearTimeout(sharedDbTimer);
    sharedDbTimer = setTimeout(closeSharedDb, DB_IDLE_TTL_MS);
    sharedDbTimer.unref?.();
    return fn(sharedDb);
  } catch {
    closeSharedDb();
    return undefined;
  }
}

let speedCache = { at: 0, dbPath: "", map: new Map() };
export function stepSpeeds() {
  const dbPath = getDbPath();
  if (speedCache.dbPath === dbPath && Date.now() - speedCache.at < SPEED_TTL_MS) return speedCache.map;
  const map = new Map();
  withReadonlyDb((db) => {
    const rows = db.query(`SELECT json_extract(data,'$.model.providerID')||'/'||json_extract(data,'$.model.id') AS m,
      json_extract(data,'$.time.completed') - json_extract(data,'$.time.created') AS ms
      FROM session_message WHERE type = 'assistant' AND time_created >= ? AND json_extract(data,'$.time.completed') IS NOT NULL`).all(Date.now() - 3 * 86_400_000);
    const per = new Map();
    for (const r of rows) if (r.m && r.ms >= 0) (per.get(r.m) || per.set(r.m, []).get(r.m)).push(r.ms / 1000);
    for (const [m, v] of per) if (v.length >= 6) { v.sort((a, b) => a - b); map.set(m, v[Math.floor(v.length / 2)]); }
  });
  speedCache = { at: Date.now(), dbPath, map };
  return map;
}

/** Dynamically discover a declared OmniRoute strong/coding combo from opencode.json / ladders.json
 *  when reviewer-ranking and high-scored ladders are empty (avoids hardcoding a single combo name). */
function fallbackOmnirouteStrong(omniDeclared, opencodeCfg, configDir, zcfg) {
  const omniModels = opencodeCfg?.providers?.omniroute?.models || {};
  const candidates = [];
  for (const m of omniDeclared) {
    if (isBlockedByPolicy(m, zcfg) || WEAK_TIER_NAME.test(m)) continue;
    const shortId = m.slice("omniroute/".length);
    const meta = omniModels[shortId] || {};
    const anthropicCache = meta?.compatibility?.cacheFormat === "anthropic";
    const isCode = /\bcode\b/i.test(shortId);
    if (anthropicCache && isCode) candidates.push({ m, prio: 0 });
    else if (anthropicCache) candidates.push({ m, prio: 1 });
  }
  if (candidates.length) {
    candidates.sort((a, b) => a.prio - b.prio);
    return [candidates[0].m];
  }
  const ladders = readJsonCached("ladders.json", configDir);
  for (const cat of ["build", "review"]) {
    for (const raw of ladders?.categories?.[cat] || []) {
      const m = String(raw).split("#")[0];
      if (omniDeclared.has(m) && !isBlockedByPolicy(m, zcfg) && !WEAK_TIER_NAME.test(m)) return [m];
    }
  }
  for (const m of omniDeclared) {
    if (!isBlockedByPolicy(m, zcfg) && !WEAK_TIER_NAME.test(m)) return [m];
  }
  return [];
}

/** "provider/model" of the best usable model that is not `current`, or null. */
export function strongModel(current = "", { avoidCooling = false, cool, configDir, freeOnly = false } = {}) {
  const coolSet = cool ?? cooling(configDir);
  const { byProv, all, cfg: opencodeCfg } = allDeclaredByProvider(configDir);
  const omniDeclared = byProv.get("omniroute") || new Set();
  const zcfg = readZenithCfg(configDir);

  // Unconfigured checkouts can rank free candidates, never paid catalog entries.
  const policy = freeOnly ? { ...zcfg, routingProfile: "free-only" } : zcfg;
  const eligible = (m) => zcfg.version === 1 ? allowed(m, "fallback", policy) : isFreeModel(m, zcfg);
  // Never downgrade an already-strong paid frontier model to a free or omniroute/* proxy route
  // unless `freeOnly: true` is explicitly requested (e.g. auto-failover from a rate-limited paid model).
  const curId = String(current || "").split("#")[0].trim();
  const curIsPaidStrong = !freeOnly && isPaidFrontierStrong(curId, zcfg);
  const primary = [];
  const addPrimary = (m) => {
    if (!m || m === current || m === curId || primary.includes(m)) return;
    if (isBlockedByPolicy(m, zcfg) || !eligible(m)) return;
    if (curIsPaidStrong && !isPaidFrontierStrong(m, zcfg)) return;
    if (PROXY_COMBO_ROUTE.test(m) && !omniDeclared.has(m)) return;
    primary.push(m);
  };

  // 1. Explicit strongModels in zenith-config.json
  for (const raw of zcfg?.strongModels || []) {
    const m = String(raw).split("#")[0].trim();
    if (m && (!PROXY_COMBO_ROUTE.test(m) || omniDeclared.has(m))) addPrimary(m);
  }

  // 2. Top-ranked models from state/reviewer-ranking.json (>= 0.8), properly normalized (no double omniroute/)
  try {
    const ranking = (readJsonCached("state/reviewer-ranking.json", configDir)?.ranking || [])
      .filter((r) => normScore(r.score) >= 0.8)
      .sort((a, b) => normScore(b.score) - normScore(a.score));
    for (const r of ranking) {
      const norm = normalizeRankedModel(r.model, all, byProv);
      if (norm && PROXY_COMBO_ROUTE.test(norm) && omniDeclared.has(norm)) addPrimary(norm);
    }
  } catch {}

  // 3. Paid leaderboard models from ladders.json (`paid.categories`) and configured paidModels
  for (const m of paidRankedModels(configDir)) {
    if (!WEAK_TIER_NAME.test(m)) addPrimary(m);
  }
  for (const raw of zcfg?.paidModels || []) {
    const m = String(raw).split("#")[0].trim();
    if (m && !WEAK_TIER_NAME.test(m) && !PROXY_COMBO_ROUTE.test(m)) addPrimary(m);
  }

  // 4. Top-scored healthy omniroute models in ladders.json (build/review >= 80)
  for (const { model } of highScoredLadderModels(configDir, LADDER_STRONG_MIN)) {
    if (omniDeclared.has(model) && !WEAK_TIER_NAME.test(model)) addPrimary(model);
  }

  // 5. Declared strong/frontier omniroute models
  for (const m of omniDeclared) {
    if (STRONG_NAME.test(m) || (!WEAK_TIER_NAME.test(m) && FRONTIER_NAME.test(m))) addPrimary(m);
  }

  // 6. Cold-start dynamic fallback: best declared OmniRoute combo if primary pool is still empty
  if (!primary.length && !curIsPaidStrong) {
    for (const m of fallbackOmnirouteStrong(omniDeclared, opencodeCfg, configDir, zcfg)) {
      addPrimary(m);
    }
  }

  // Tier-aware ranking: paid frontier strong models (0) > other direct non-free models (1) > free/omniroute routes (2).
  const tier = (m) => {
    if (isPaidFrontierStrong(m, zcfg)) return 0;
    if (!PROXY_COMBO_ROUTE.test(m) && !isFreeModel(m, zcfg)) return 1;
    return 2;
  };
  const speed = stepSpeeds();
  const sec = (m) => speed.get(m) ?? (/thinking/.test(m) ? 40 : 25);
  const best = primary.map((m, i) => ({ m, i, t: tier(m), s: sec(m), c: coolSet.has(m) ? 1 : 0 }))
    .sort((a, b) => a.c - b.c || a.t - b.t || a.s - b.s || a.i - b.i)[0];
  if (!best || best.c) {
    const standby = standbyModels(configDir, eligible)
      .filter((m) => m !== current && m !== curId && !coolSet.has(m) && (!curIsPaidStrong || isPaidFrontierStrong(m, zcfg)))
      .map((m, i) => ({ m, i, t: tier(m), s: speed.get(m) ?? 25 }))
      .sort((a, b) => a.t - b.t || a.s - b.s || a.i - b.i)[0];
    if (standby) return standby.m;
  }
  if (avoidCooling && best?.c) return null;
  return best?.m || null;
}

/** Models auto-failover / the sentinel put in backoff (`.cooldown_state.json`), still cooling now. */
export function cooling(configDir) {
  try {
    const st = JSON.parse(fs.readFileSync(path.join(resolveDir(configDir), ".cooldown_state.json"), "utf-8"));
    const now = Date.now() / 1000;
    return new Set(Object.entries(st).filter(([, v]) => v && Number(v.cooldown_until || 0) > now).map(([m]) => m));
  } catch { return new Set(); }
}

/** Multi-signal strong-model detector:
 *  1. Explicit overrides in zenith-config.json (`weakModels` / `strongModels`)
 *  2. Proxy/combo routes (`omniroute/*`) are never treated as frontier strong models
 *  3. Strong/frontier model families (excluding free/flash/lite/mini/nano/quick/explore tiers)
 *  4. Top-ranked paid leaderboard models in `ladders.json` (`paid.categories`)
 *  5. High-scoring models in `state/reviewer-ranking.json` (>= 0.8) or `state/lab_results.json` (>= 0.85 normalized)
 *  6. Declared direct-provider standby models */
export function isStrong(model, cfg = loadZenithConfig(), configDir) {
  if (!model || typeof model !== "string") return false;
  const id = model.split("#")[0];
  if (Array.isArray(cfg?.weakModels) && isModelListed(id, cfg.weakModels)) return false;
  if (Array.isArray(cfg?.strongModels) && isModelListed(id, cfg.strongModels)) return true;
  if (PROXY_COMBO_ROUTE.test(id)) return false;
  if (STRONG_NAME.test(id)) return true;
  if (!WEAK_TIER_NAME.test(id) && FRONTIER_NAME.test(id)) return true;
  if (paidRankedModels(configDir).has(id)) return true;
  if (verifiedStandbyModels(configDir).includes(id)) return true;
  const rev = readJsonCached("state/reviewer-ranking.json", configDir);
  if (!WEAK_TIER_NAME.test(id) && !STANDBY_WEAK_NAME.test(id) && (rev?.ranking || []).some((r) => normScore(r.score) >= 0.8 && (normalizeRankedModel(r.model) === id || r.model === id))) return true;
  if (!WEAK_TIER_NAME.test(id) && !STANDBY_WEAK_NAME.test(id) && highScoredLabModels(configDir).has(id)) return true;
  return false;
}

const pinCache = new Map();
export function isPinned(sessionID) {
  if (!sessionID) return false;
  const key = `${getDbPath()}:${sessionID}`;
  const hit = pinCache.get(key);
  if (hit && Date.now() - hit.at < PIN_TTL_MS) return hit.pinned;
  let pinned = false;
  withReadonlyDb((db) => {
    const s = db.query("SELECT directory FROM session_v2 WHERE id = ?").get(sessionID);
    pinned = !!s?.directory && fs.existsSync(path.join(s.directory, ".pinned-model"));
  });
  if (pinCache.size > 500) pinCache.clear();
  pinCache.set(key, { pinned, at: Date.now() });
  return pinned;
}

export const toModel = (s) => ({ providerID: s.slice(0, s.indexOf("/")), id: s.slice(s.indexOf("/") + 1) });
export const modelString = (m) => (!m ? "" : typeof m === "string" ? m : `${m.providerID}/${m.id ?? m.modelID ?? m.model}`);
export const _clearStrongCache = () => {
  jsonCache.clear();
  pinCache.clear();
  speedCache = { at: 0, dbPath: "", map: new Map() };
  closeSharedDb();
};
