// The strongest measured model that can run a session: reviewer ranking (tools/reviewer_eval.mjs, real
// sessions with known verdicts) filtered to models declared in opencode.json. Used to escalate a
// failing turn (verify-claims) and to start risky own-machine changes on a strong model (context engine).
import fs from "fs";
import os from "os";
import { createRequire } from "module";
import path from "path";
import { fileURLToPath } from "url";
import { loadZenithConfig } from "../../lib/zenith-config.mjs";

const require = createRequire(import.meta.url);
const DEFAULT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const resolveDir = (dir) => dir || process.env.OPENCODE_CONFIG_DIR || DEFAULT_DIR;

// Frontier / strong model families (excluding free, flash, lite, mini, nano, quick, explore tiers).
// Proxy/combo routes (omniroute/*) are never blindly treated as frontier strong models.
const STRONG_NAME = /\bclaude-(sonnet|opus|fable)/;
const PROXY_COMBO_ROUTE = /^omniroute\//i;
const FRONTIER_NAME = /(?:^|\/)(?:claude-(?:opus|sonnet|fable)|gpt-[56](?:\.\d+)?(?:-(?:astra|sol|terra|codex|pro))?$|o[134](?:-pro)?$|gemini-[34](?:\.\d+)?-(?:pro|carbon|neon|helium|ultra)|deepseek-r\d|kimi-k\d|qwen3(?:\.\d+)?-max)/i;
const WEAK_TIER_NAME = /(?:(?:-|:)free$|\b(?:free|flash|lite|mini|nano|haiku|small|tiny|micro|quick|explore)\b)/i;

const normScore = (x) => (typeof x === "number" && Number.isFinite(x) ? (x > 1 ? x / 100 : x) : 0);

let jsonCache = new Map();
function readJsonCached(relPath, configDir) {
  const dir = resolveDir(configDir);
  let full = path.join(dir, relPath);
  if (!fs.existsSync(full) && dir !== DEFAULT_DIR) full = path.join(DEFAULT_DIR, relPath);
  try {
    const mtime = fs.statSync(full).mtimeMs;
    const hit = jsonCache.get(full);
    if (hit && hit.mtime === mtime) return hit.data;
    const data = JSON.parse(fs.readFileSync(full, "utf-8"));
    if (jsonCache.size > 64) jsonCache.clear();
    jsonCache.set(full, { mtime, data });
    return data;
  } catch { return null; }
}

function paidRankedModels(configDir) {
  const data = readJsonCached("ladders.json", configDir);
  const cats = data?.paid?.categories || {};
  const set = new Set();
  for (const list of Object.values(cats)) {
    if (Array.isArray(list)) for (const m of list) if (typeof m === "string") set.add(m.split("#")[0]);
  }
  return set;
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

function declaredModels(provider = "omniroute", configDir) {
  const dir = resolveDir(configDir);
  try {
    let p = path.join(dir, "opencode.json");
    if (!fs.existsSync(p)) p = path.join(dir, "opencode.json.template");
    if (!fs.existsSync(p) && dir !== DEFAULT_DIR) {
      p = path.join(DEFAULT_DIR, "opencode.json");
      if (!fs.existsSync(p)) p = path.join(DEFAULT_DIR, "opencode.json.template");
    }
    const cfg = JSON.parse(fs.readFileSync(p, "utf-8"));
    return new Set(Object.keys(cfg.providers?.[provider]?.models || {}).map((m) => `${provider}/${m}`));
  } catch { return new Set(); }
}

// Standby strong tier: models reached directly at a provider with its own quota ("nvidia:<model>" in
// the reviewer ranking), used only while every primary strong route (Antigravity Claude, omni-code) is
// cooling.
const STANDBY_MIN = 0.7;
const DEFAULT_STANDBY = [
  "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
];
export function standbyModels(configDir) {
  const declared = declaredModels("nvidia", configDir);
  try {
    const ranking = readJsonCached("state/reviewer-ranking.json", configDir)?.ranking || [];
    const ranked = ranking
      .filter((r) => normScore(r.score) >= STANDBY_MIN && /^nvidia:/.test(r.model))
      .sort((a, b) => normScore(b.score) - normScore(a.score))
      .map((r) => `nvidia/${r.model.slice("nvidia:".length)}`)
      .filter((m) => declared.has(m));
    if (ranked.length) return ranked;
    return DEFAULT_STANDBY.filter((m) => declared.has(m));
  } catch { return DEFAULT_STANDBY.filter((m) => declared.has(m)); }
}

const getDbPath = () => process.env.OPENCODE_DB_PATH || path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local/share"), "opencode/opencode.db");
let speedCache = { at: 0, map: new Map() };
export function stepSpeeds() {
  if (Date.now() - speedCache.at < 600_000) return speedCache.map;
  const map = new Map();
  try {
    const { Database } = require("bun:sqlite");
    const db = new Database(getDbPath(), { readonly: true });
    const rows = db.query(`SELECT json_extract(data,'$.model.providerID')||'/'||json_extract(data,'$.model.id') AS m,
      json_extract(data,'$.time.completed') - json_extract(data,'$.time.created') AS ms
      FROM session_message WHERE type = 'assistant' AND time_created >= ? AND json_extract(data,'$.time.completed') IS NOT NULL`).all(Date.now() - 3 * 86_400_000);
    db.close();
    const per = new Map();
    for (const r of rows) if (r.m && r.ms >= 0) (per.get(r.m) || per.set(r.m, []).get(r.m)).push(r.ms / 1000);
    for (const [m, v] of per) if (v.length >= 6) { v.sort((a, b) => a - b); map.set(m, v[Math.floor(v.length / 2)]); }
  } catch {}
  speedCache = { at: Date.now(), map };
  return map;
}

/** "provider/model" of the best usable model that is not `current`, or null. */
export function strongModel(current = "", { avoidCooling = false, cool = cooling(), configDir } = {}) {
  const declared = declaredModels("omniroute", configDir);
  let ranked = [];
  try {
    ranked = (readJsonCached("state/reviewer-ranking.json", configDir)?.ranking || [])
      .filter((r) => normScore(r.score) >= 0.8).map((r) => `omniroute/${r.model}`);
  } catch {}
  const pool = [...new Set([...ranked, ...[...declared].filter((m) => STRONG_NAME.test(m)), "omniroute/omni-code"])]
    .filter((m) => declared.has(m) && m !== current);
  const speed = stepSpeeds();
  const sec = (m) => speed.get(m) ?? (/thinking/.test(m) ? 40 : 25);
  const best = pool.map((m, i) => ({ m, i, s: sec(m), c: cool.has(m) ? 1 : 0 }))
    .sort((a, b) => a.c - b.c || a.s - b.s || a.i - b.i)[0];
  if (!best || best.c) {
    const standby = standbyModels(configDir).filter((m) => m !== current && !cool.has(m))
      .map((m, i) => ({ m, i, s: speed.get(m) ?? 25 })).sort((a, b) => a.s - b.s || a.i - b.i)[0];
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
 *  2. Strong/frontier model families (excluding free/flash/lite/mini/nano/quick/explore tiers)
 *  3. Top-ranked paid leaderboard models in `ladders.json` (`paid.categories`)
 *  4. High-scoring models in `state/reviewer-ranking.json` (>= 0.8) or `state/lab_results.json` (>= 0.85 normalized)
 *  5. Declared NVIDIA strong standby models */
export function isStrong(model, cfg = loadZenithConfig(), configDir) {
  if (!model || typeof model !== "string") return false;
  const id = model.split("#")[0];
  if (Array.isArray(cfg?.weakModels) && cfg.weakModels.includes(id)) return false;
  if (Array.isArray(cfg?.strongModels) && cfg.strongModels.includes(id)) return true;
  if (PROXY_COMBO_ROUTE.test(id)) return false;
  if (STRONG_NAME.test(id)) return true;
  if (!WEAK_TIER_NAME.test(id) && FRONTIER_NAME.test(id)) return true;
  if (paidRankedModels(configDir).has(id)) return true;
  if (standbyModels(configDir).includes(id)) return true;
  const rev = readJsonCached("state/reviewer-ranking.json", configDir);
  if (!WEAK_TIER_NAME.test(id) && (rev?.ranking || []).some((r) => normScore(r.score) >= 0.8 && (`omniroute/${r.model}` === id || r.model === id))) return true;
  if (!WEAK_TIER_NAME.test(id) && highScoredLabModels(configDir).has(id)) return true;
  return false;
}

const pinCache = new Map();
export function isPinned(sessionID) {
  if (!sessionID) return false;
  if (pinCache.has(sessionID)) return pinCache.get(sessionID);
  let pinned = false;
  try {
    const { Database } = require("bun:sqlite");
    const db = new Database(getDbPath(), { readonly: true });
    const s = db.query("SELECT directory FROM session_v2 WHERE id = ?").get(sessionID);
    db.close();
    pinned = !!s?.directory && fs.existsSync(path.join(s.directory, ".pinned-model"));
  } catch {}
  if (pinCache.size > 500) pinCache.clear();
  pinCache.set(sessionID, pinned);
  return pinned;
}

export const toModel = (s) => ({ providerID: s.slice(0, s.indexOf("/")), id: s.slice(s.indexOf("/") + 1) });
export const modelString = (m) => (!m ? "" : typeof m === "string" ? m : `${m.providerID}/${m.id ?? m.modelID ?? m.model}`);
export const _clearStrongCache = () => { jsonCache.clear(); };
