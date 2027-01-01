import fs from "fs";
import os from "os";
import { allowed, isFreeModel, isPaidModel, loadZenithConfig } from "../../lib/zenith-config.mjs";
import { goMeterExhausted, isOpencodeFreeModel, opencodeFreeCapped } from "../../lib/provider-limits.mjs";
import path from "path";
import { execFile } from "child_process";

import { fileURLToPath, pathToFileURL } from "url";
import { strongModel, isStrong, isPinned } from "../context-engine/strong-model.mjs";
import { balancedTarget } from "../../lib/balanced.mjs";
import { tighten, MEDIA_LIMIT, hasImageInput, hasVisionTranscript } from "../context-engine/media.mjs";
import { tryClaim } from "../context-engine/nudge-gate.mjs";

// Default config dir = two levels above this file (plugins/auto-failover/index.js); overridden by OPENCODE_CONFIG_DIR
const SELF_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const getDir = () => process.env.OPENCODE_CONFIG_DIR || SELF_DIR;

const _capsCandidates = [
  path.join(SELF_DIR, "lib", "provider-capabilities.mjs"),
  path.resolve(process.cwd(), "config", "lib", "provider-capabilities.mjs"),
  path.resolve(process.cwd(), "lib", "provider-capabilities.mjs"),
  path.join(os.homedir(), ".config", "opencode", "lib", "provider-capabilities.mjs"),
];
const _capsPath = _capsCandidates.find((p) => fs.existsSync(p));
const _capsMod = _capsPath ? await import(pathToFileURL(_capsPath).href).catch(() => null) : null;

const _catCandidates = [
  path.join(SELF_DIR, "lib", "agent-categories.mjs"),
  path.resolve(process.cwd(), "config", "lib", "agent-categories.mjs"),
  path.resolve(process.cwd(), "lib", "agent-categories.mjs"),
  path.join(os.homedir(), ".config", "opencode", "lib", "agent-categories.mjs"),
];
const _catPath = _catCandidates.find((p) => fs.existsSync(p));
const _catMod = _catPath ? await import(pathToFileURL(_catPath).href).catch(() => null) : null;

export const AGENT_CATEGORY = _catMod?.AGENT_CATEGORY || Object.freeze({
  build: "build",
  coder: "build",
  balanced: "build",
  browser: "build",
  "build-error-resolver": "build",
  "refactor-cleaner": "build",
  "tdd-guide": "build",
  "e2e-runner": "build",
  "harness-optimizer": "build",
  architect: "plan",
  planner: "plan",
  plan: "plan",
  explorer: "explore",
  explore: "explore",
  "docs-lookup": "explore",
  "doc-updater": "explore",
  compaction: "explore",
  verifier: "review",
  review: "review",
  reviewer: "review",
  "code-reviewer": "review",
  "security-reviewer": "review",
  "database-reviewer": "review",
  "thermo-review": "review",
  "thermo-quality-review": "review",
  "comment-sicko": "review",
  quick: "quick",
  local: "quick",
  text: "quick",
  vision: "vision",
  breakwater: "breakwater",
});

const categoryForAgent = _catMod?.categoryForAgent || ((agent, fallback = "build") => {
  if (typeof agent !== "string") return fallback;
  const k = agent.trim();
  return (k && (AGENT_CATEGORY[k] || AGENT_CATEGORY[k.toLowerCase()])) || fallback;
});

function checkVisionModel(model, configDir = getDir()) {
  if (!model) return false;
  if (_capsMod?.isVisionModel) return Boolean(_capsMod.isVisionModel(model, configDir));
  return Boolean(resolveCapabilities(model, configDir)?.supportsVision);
}

export const VISION_UNAVAILABLE_GUARD =
  "<system-reminder>[VISION_UNAVAILABLE_GUARD] You do NOT have image vision on this fallback model. Do NOT guess or fabricate what the image shows. Either run `bin/see` on the saved image if available, or explicitly tell the user you cannot view the image right now.</system-reminder>";

const PAID_OR_PLAN_PROVIDERS = _capsMod?.PAID_OR_PLAN_PROVIDERS || new Set([
  "google-ai-plan", "google", "anthropic", "claude-agent", "openai", "opencode-go",
  "github-copilot", "vertex", "google-vertex", "bedrock", "amazon-bedrock", "azure", "xai",
]);
const PAID_PROVIDER_SUFFIX_RE = _capsMod?.PAID_PROVIDER_SUFFIX_RE || /-(?:plan|pro|sub|subscription|copilot|enterprise)$/i;

const FALLBACK_TEXT_ONLY_RE = /(?:^|\/)(?:nemotron-3\.5-lightning[\w.-]*|flint(?:-[\w.-]+)?|deepseek-v4[\w.-]*|minimax-m3[\w.-]*|omni-image\b)/i;
const FALLBACK_VISION_RE = /(?:-vl\b|vision|gemini-[234]|claude-(?:3|4|sonnet|opus|haiku|fable)|gpt-[456]|(?:^|[/\-_])o[134](?:$|[-._]))/i;

function resolveCapabilities(model, configDir = getDir()) {
  if (_capsMod?.providerCapabilities) return _capsMod.providerCapabilities(model, configDir);
  const str = parseModel(model);
  const slash = str.indexOf("/");
  const provider = slash >= 0 ? str.slice(0, slash) : null;
  return {
    provider,
    contextWindow: null,
    caching: true,
    supportsVision: Boolean(str && !FALLBACK_TEXT_ONLY_RE.test(str) && FALLBACK_VISION_RE.test(str)),
    supportsReasoning: false,
    explicitlyNonReasoning: false,
    isPaidOrPlan: Boolean(provider && (PAID_OR_PLAN_PROVIDERS.has(provider) || PAID_PROVIDER_SUFFIX_RE.test(provider))),
    isFrontier: false,
    unsupportedParams: [],
  };
}

export function stallMsForModel(model, configDir = getDir()) {
  if (_capsMod?.stallMsForModel) return _capsMod.stallMsForModel(model, configDir);
  const envMs = Number(process.env.OPENCODE_STALL_MS);
  if (Number.isFinite(envMs) && envMs > 0) return envMs;
  if (!model) return 120_000;
  const caps = resolveCapabilities(model, configDir);
  if (caps.isPaidOrPlan) return 360_000;
  return caps.supportsReasoning ? 240_000 : 120_000;
}

/** Pre-header (TTFB) upstream hang timeout in milliseconds.
 *  Aborts requests that never return HTTP response headers (e.g. hung NVIDIA NIM endpoints)
 *  so retry / recoverFailedSession can fail over instead of hanging indefinitely.
 *  Honors explicit `process.env.OPENCODE_TTFB_TIMEOUT_MS` override. */
export function ttfbMsForModel(model, configDir = getDir()) {
  const envMs = Number(process.env.OPENCODE_TTFB_TIMEOUT_MS);
  if (Number.isFinite(envMs) && envMs > 0) return envMs;
  if (!model) return 45_000;
  const caps = resolveCapabilities(model, configDir);
  if (caps.isPaidOrPlan || caps.isFrontier) return 60_000;
  return 45_000;
}

const PROTECTED_WIRE_PARAMS = _capsMod?.PROTECTED_WIRE_PARAMS || new Set([
  "model", "messages", "contents", "system", "systeminstruction", "system_instruction",
  "instructions", "prompt", "input", "tools", "stream",
]);
const isProtectedWireKey = (k) => typeof k === "string" && PROTECTED_WIRE_PARAMS.has(k.trim().toLowerCase());

export function extractUnsupportedParams(errText) {
  if (_capsMod?.extractUnsupportedParams) return _capsMod.extractUnsupportedParams(errText);
  const one = extractUnsupportedParam(errText);
  return one ? [one] : [];
}

export function extractUnsupportedParam(errText) {
  if (_capsMod?.extractUnsupportedParam) return _capsMod.extractUnsupportedParam(errText);
  const m = String(errText || "").match(/(?:Unknown|Unsupported|Invalid) parameter\s*:?\s*['"`]?([A-Za-z_][\w.-]*)['"`]?/i);
  return m && !isProtectedWireKey(m[1]) ? m[1] : null;
}

export function recordUnsupportedParam(model, param, configDir = getDir()) {
  if (isProtectedWireKey(param)) return { param: null, newlyLearned: false, path: null };
  if (_capsMod?.recordUnsupportedParam) return _capsMod.recordUnsupportedParam(model, param, configDir);
  return { param, newlyLearned: false, path: null };
}

function expandAliases(params) {
  if (_capsMod?.expandParamAliases) return _capsMod.expandParamAliases(params);
  return new Set(Array.isArray(params) ? params : []);
}

function isPaidOrPlanModel(model, policy = loadZenithConfig()) {
  const str = parseModel(model);
  if (!str) return false;
  if (isPaidModel(str, policy)) return true;
  const prov = str.split("#")[0].split("/")[0];
  return Boolean(prov && (PAID_OR_PLAN_PROVIDERS.has(prov) || PAID_PROVIDER_SUFFIX_RE.test(prov))) &&
    !isFreeModel(str, policy);
}
const laddersFile = () => path.join(getDir(), "ladders.json");
const cooldownFile = () => path.join(getDir(), ".cooldown_state.json");
const logFile = () => path.join(getDir(), "failover.log");
const oclibDir = () => (fs.existsSync(path.join(getDir(), "oclib.py")) ? getDir() : SELF_DIR);
export const omnirouteUrl = () => (process.env.OMNIROUTE_URL || "http://127.0.0.1:20128").replace(/\/+$/, "");

// "python3" is a Microsoft Store stub on Windows
const PYTHON = process.platform === "win32" ? "python" : "python3";

const DEFAULT_CONTEXT = 200000;
const KNOWN_1M_ID = /(?:^|\/)(?:omni-(?!image\b)[\w.-]+|gemini-[\w.-]+|nemotron-3\.5-(?!lightning\b)[\w.-]+)/i;
const KNOWN_262K_ID = /(?:^|\/)nemotron-3\.5-lightning[\w.-]*/i;
const WAIT_FOR_RESET_S = 900; // wait this long for a resting model instead of stopping the request
export const MODEL_UNAVAILABLE_COOLDOWN_S = 6 * 3600; // 6h unified cooldown for 404 / model unavailable
export const MAX_RETRY_AFTER_S = 24 * 3600; // 24h cap for provider-reported retryAfterMs / reset_seconds
const MAX = 300;

// Shared recovery coordination across multi-folder plugin instances in the same server process,
// scoped by resolved configDir so isolated test temp dirs never leak into one another.
const FAILOVER_SHARED = (globalThis.__zenithFailoverState ??= new Map());

function getSharedFailoverState(configDir = getDir()) {
  const key = path.resolve(String(configDir || SELF_DIR));
  let st = FAILOVER_SHARED.get(key);
  if (!st) {
    st = {
      handledIdleErrors: new Set(),
      inFlightRecoveries: new Map(),
      switchBudgetTurns: new Map(),
      recentSwitch: new Map(),
      paidReturn: new Map(),
      sameModelRetries: new Map(),
      sessionModels: new Map(),
      pendingCliffPayload: new Map(),
      pendingVisionGuard: new Map(),
      goPausedUntil: 0,
    };
    FAILOVER_SHARED.set(key, st);
  }
  return st;
}

export function _resetFailoverStateForTest(configDir = null) {
  if (configDir) {
    FAILOVER_SHARED.delete(path.resolve(String(configDir)));
    return;
  }
  FAILOVER_SHARED.clear();
}

export function modelContextWindow(model, meta = null, configDir = getDir()) {
  const str = parseModel(model);
  if (!str) return DEFAULT_CONTEXT;
  const metaMap = meta && typeof meta === "object" ? meta : (ladders().meta || {});
  const fromMeta = Number(metaMap?.[str]?.context || 0);
  if (Number.isFinite(fromMeta) && fromMeta > 0) return fromMeta;
  const fromCaps = Number(resolveCapabilities(str, configDir)?.contextWindow || 0);
  if (Number.isFinite(fromCaps) && fromCaps > 0) return fromCaps;
  if (KNOWN_262K_ID.test(str)) return 262_144;
  if (KNOWN_1M_ID.test(str)) return 1_000_000;
  return DEFAULT_CONTEXT;
}

export function pickWindowAwareCandidate(candidates, { activeTokens = 0, meta = null, configDir = getDir(), isUsable = () => true, requireVision = false } = {}) {
  let usable = (Array.isArray(candidates) ? candidates : []).filter((m) => m && isUsable(m));
  if (requireVision) {
    usable = usable.filter((m) => checkVisionModel(m, configDir));
  }
  if (!usable.length) return null;
  if (!(Number(activeTokens) > 0)) return usable[0];
  const metaMap = meta && typeof meta === "object" ? meta : (ladders().meta || {});
  const fitting = usable.find((m) => modelContextWindow(m, metaMap, configDir) * 0.70 >= activeTokens);
  if (fitting) return fitting;
  let best = usable[0];
  let bestWindow = modelContextWindow(best, metaMap, configDir);
  for (let i = 1; i < usable.length; i++) {
    const w = modelContextWindow(usable[i], metaMap, configDir);
    if (w > bestWindow) {
      best = usable[i];
      bestWindow = w;
    }
  }
  return best;
}

export function recordDowngradeIfNeeded(sessionID, fromModel, toModel, policy = loadZenithConfig(), meta = null, configDir = getDir()) {
  if (!sessionID || !fromModel || !toModel || fromModel === toModel) return false;
  const metaMap = meta && typeof meta === "object" ? meta : (ladders().meta || {});
  const fromWindow = modelContextWindow(fromModel, metaMap, configDir);
  const toWindow = modelContextWindow(toModel, metaMap, configDir);
  const windowDowngrade = toWindow < fromWindow;
  const tierDowngrade = (isPaidOrPlanModel(fromModel, policy) && isFreeModel(toModel, policy)) ||
    (isStrong(fromModel, policy, configDir) && !isStrong(toModel, policy, configDir));
  if (!windowDowngrade && !tierDowngrade) return false;
  if (!(globalThis.__zenithDowngradedSessions instanceof Set)) {
    globalThis.__zenithDowngradedSessions = new Set();
  }
  capSet(globalThis.__zenithDowngradedSessions, sessionID, MAX);
  return true;
}

export function clearDowngradeIfRecovered(sessionID, targetModel, policy = loadZenithConfig()) {
  if (!sessionID || !targetModel) return false;
  if (!(globalThis.__zenithDowngradedSessions instanceof Set) || !globalThis.__zenithDowngradedSessions.has(sessionID)) {
    return false;
  }
  const str = parseModel(targetModel);
  if (!str) return false;
  if (isPaidOrPlanModel(str, policy) && !isFreeModel(str, policy)) {
    globalThis.__zenithDowngradedSessions.delete(sessionID);
    return true;
  }
  return false;
}

function capMap(map, key, val, max = MAX) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > max) map.delete(map.keys().next().value);
}

function capSet(set, val, max = MAX) {
  if (set.has(val)) set.delete(val);
  set.add(val);
  while (set.size > max) set.delete(set.values().next().value);
}

function log(msg) {
  if (!process.env.OPENCODE_CONFIG_DIR && path.basename(SELF_DIR) === "config" && fs.existsSync(path.join(SELF_DIR, "..", ".git"))) {
    return;
  }
  const line = `[${new Date().toISOString()}] [Auto-Failover] ${msg}\n`;
  const file = logFile();
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > 2 * 1024 * 1024) {
      const tail = fs.readFileSync(file, "utf-8").split("\n").slice(-2000).join("\n");
      fs.writeFileSync(file, tail);
    }
    fs.appendFileSync(file, line);
  } catch {}
}

// ---------------------------------------------------------------- ladder

let ladderCache = { file: "", mtime: 0, data: null };

function ladders() {
  const file = laddersFile();
  try {
    const st = fs.statSync(file);
    if (ladderCache.data && ladderCache.file === file && ladderCache.mtime === st.mtimeMs) return ladderCache.data;
    const data = JSON.parse(fs.readFileSync(file, "utf-8"));
    ladderCache = { file, mtime: st.mtimeMs, data };
    return data;
  } catch {
    return { categories: {} };
  }
}

export const NON_CHAT_MODEL = /(?:^|\/)(?:ddgw\/.*|omni-image|.*(?:image-gen|imagen|flux|veo|seedance|whisper|tts|embed|rerank|moderation|guard).*)$/i;

export function fallbackChain(chain, cfg) {
  if (!Array.isArray(chain)) return [];
  const free = [], paid = [];
  const freeOnly = { ...cfg, routingProfile: "free-only" };
  for (const m of new Set(chain)) {
    if (NON_CHAT_MODEL.test(m) || !allowed(m, "fallback", cfg)) continue;
    (allowed(m, "fallback", freeOnly) ? free : paid).push(m);
  }
  return [...free, ...paid];
}

function freeChorePolicy(agent, policy) {
  if (policy.routingProfile !== "paid-first" || policy.paidActions?.includes("chore")) return null;
  if (agent !== "title" && agent !== "compaction" && categoryForAgent(agent, "") !== "quick") return null;
  return { ...policy, routingProfile: "free-only" };
}

function chainFor(category, policy = loadZenithConfig()) {
  return fallbackChain(ladders().categories?.[category], policy);
}

/** Ranking is not consent, even when the user picked the same provider. */
export function paidNeighbor(cur, data, isCooling = () => false, policy = loadZenithConfig()) {
  const prov = String(cur || "").split("/")[0];
  if (!prov) return null;
  const chain = data?.paid?.categories?.build || [];
  return chain.find((m) => m !== cur && allowed(m, "fallback", policy) &&
    m.split("/")[0] === prov && !isCooling(m)) || null;
}

/** Ordered paid-ladder fallback: tries user's authorized paidModels first (in order),
 *  then ranked paid.categories models. Only used when failing over FROM a paid model
 *  (or returning a paid session from temporary free fallback once cooldown expires).
 *  When `activeTokens > 0`, prefers healthy candidates whose `contextWindow * 0.70 >= activeTokens`.
 *  When `opts.requireVision` is true, filters strictly to vision-capable models. */
export function paidFallback(cur, data, isCooling = () => false, policy = loadZenithConfig(), category = "build", activeTokens = 0, opts = {}) {
  const requireVision = typeof opts === "boolean" ? opts : Boolean(opts?.requireVision);
  const configDir = (opts && typeof opts === "object" && opts.configDir) || getDir();
  const ranked = [
    ...(data?.paid?.categories?.[category] || []),
    ...(category !== "build" ? (data?.paid?.categories?.build || []) : []),
  ];
  const fastPaid = category === "quick"
    ? [
        ...(policy?.goEconomy || []),
        ...(policy?.paidModels || []).filter((m) => /\b(?:flash|mini|nano|haiku|lite|fast|instant)\b/i.test(String(m))),
      ]
    : [];
  const candidates = [...new Set([
    ...fastPaid,
    ...(policy?.paidModels || []),
    ...(policy?.goModels || []),
    ...(policy?.goEconomy || []),
    ...ranked,
  ])];
  const slotAction = category === "quick" ? "chore" : "default";
  const usable = candidates.filter((m) => m !== cur && isPaidModel(m, policy) &&
    (allowed(m, "fallback", policy) || allowed(m, slotAction, policy)) && !isCooling(m));
  return pickWindowAwareCandidate(usable, { activeTokens, meta: data?.meta, configDir, requireVision });
}

let _ocCfgCache = { file: "", mtimeMs: -1, size: -1, data: null };
function readOpencodeCfgCached(dir = getDir()) {
  const file = path.join(dir, "opencode.json");
  try {
    const st = fs.statSync(file);
    if (_ocCfgCache.file === file && _ocCfgCache.mtimeMs === st.mtimeMs && _ocCfgCache.size === st.size) {
      return _ocCfgCache.data;
    }
    const data = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    _ocCfgCache = { file, mtimeMs: st.mtimeMs, size: st.size, data };
    return data;
  } catch {
    return null;
  }
}

function readAgentFrontmatterModel(agentName, dir = getDir()) {
  if (!agentName || typeof agentName !== "string") return "";
  const safe = agentName.trim().replace(/[^A-Za-z0-9_.-]/g, "");
  if (!safe) return "";
  try {
    const raw = fs.readFileSync(path.join(dir, "agents", `${safe}.md`), "utf8");
    const m = raw.match(/^---[\s\S]*?\nmodel:\s*([^\r\n#]+?)[\t ]*(?:\r?\n|$)/);
    return m ? m[1].trim() : "";
  } catch {
    return "";
  }
}

function isExplicitManualFreeOverride(ev, cur, dir = getDir(), hasPaidReturn = false) {
  if (!cur || hasPaidReturn) return false;
  if (process.env.ZENITH_SWARM_ID) return true;
  const ocCfg = readOpencodeCfgCached(dir);
  if (ocCfg?.pin_model === true) return true;
  const agentName = typeof ev?.agent === "string" ? ev.agent.trim() : "";
  const agentCfgModel = agentName && typeof ocCfg?.agents?.[agentName]?.model === "string"
    ? ocCfg.agents[agentName].model.trim()
    : "";
  const agentMdModel = readAgentFrontmatterModel(agentName, dir);
  const rootDefault = typeof ocCfg?.model === "string" ? ocCfg.model.trim() : "";
  const smallDefault = typeof ocCfg?.small_model === "string" ? ocCfg.small_model.trim() : "";

  const configuredSlots = (ev?.kind && ev.kind !== "primary")
    ? [agentCfgModel, agentMdModel, smallDefault, rootDefault].filter(Boolean)
    : [agentCfgModel, agentMdModel, rootDefault].filter(Boolean);
  if (!configuredSlots.length) return false;
  const curBase = cur.split("#")[0];
  return !configuredSlots.some((slot) => slot.split("#")[0] === curBase);
}

export { goMeterExhausted, isOpencodeFreeModel, opencodeFreeCapped };

function cooldownState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(cooldownFile(), "utf-8").replace(/^\uFEFF/, ""));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseModel(m) {
  if (!m) return "";
  if (typeof m === "string") return m;
  const prov = m.providerID || m.provider || "";
  const id = m.id || m.model || "";
  return prov && id ? `${prov}/${id}` : id || "";
}

function toModelObj(str) {
  const i = str.indexOf("/");
  if (i < 0) return { providerID: "opencode", id: str };
  return { providerID: str.slice(0, i), id: str.slice(i + 1) };
}

export function sameProvider(a, b) {
  const pa = String(a || "").split("/")[0];
  const pb = String(b || "").split("/")[0];
  return Boolean(pa && pb && pa === pb);
}

/** Models to cool on a 401 missing-key error. For a gateway like omniroute, a 401 on an
 *  upstream route (omniroute/<upstream>/<model>) while OMNIROUTE_API_KEY is set means that
 *  upstream connection lacks credentials — never cool all omniroute/* routes. */
export function missingKeyModels(currentModel, models, env = process.env) {
  if (!Array.isArray(models)) return [];
  const cur = String(currentModel || "");
  const parts = cur.split("/");
  const prov = parts[0] || "";
  if (!prov) return [];
  if (prov === "omniroute" && parts.length >= 3 && String(env?.OMNIROUTE_API_KEY || "").trim()) {
    const prefix = `${parts[0]}/${parts[1]}/`;
    return models.filter((m) => String(m).startsWith(prefix));
  }
  return models.filter((m) => String(m).startsWith(`${prov}/`));
}

function categoryFor(agent, currentModel) {
  const mapped = categoryForAgent(agent, "");
  if (mapped) return mapped;
  for (const cat of ["vision", "build", "plan", "explore", "review", "quick"]) {
    if (chainFor(cat).includes(currentModel)) return cat;
  }
  return "build";
}

const KNOWN_DIRECT_PROVIDERS = new Set([
  "omniroute", "nvidia", "openrouter", "opencode", "opencode-go",
  "explabs", "google", "google-ai-plan", "anthropic", "openai",
  "claude-agent", "github-copilot", "vertex", "bedrock", "azure", "xai",
]);

function rankedVisionCandidates(policy = loadZenithConfig(), configDir = getDir()) {
  try {
    const vfPath = path.join(configDir, "state", "vision-models.json");
    if (!fs.existsSync(vfPath)) return [];
    const vf = JSON.parse(fs.readFileSync(vfPath, "utf-8"));
    const rows = [];
    const normalizeRef = (raw) => {
      const clean = String(raw || "").split("#")[0].trim();
      if (!clean || clean === "auto" || clean === "auto/vision" || clean === "auto/best-vision") return "";
      const first = clean.split("/")[0];
      return KNOWN_DIRECT_PROVIDERS.has(first) ? clean : `omniroute/${clean}`;
    };
    if (Array.isArray(vf)) {
      for (const item of vf) {
        const ref = normalizeRef(typeof item === "string" ? item : item?.model || item?.id);
        if (ref) rows.push({ ref, score: 1, latency: 0 });
      }
    } else if (vf && typeof vf === "object") {
      if (Array.isArray(vf.ranked)) {
        for (const item of vf.ranked) {
          const ref = normalizeRef(typeof item === "string" ? item : item?.model || item?.id);
          if (ref) rows.push({ ref, score: 1, latency: 0 });
        }
      }
      if (vf.models && typeof vf.models === "object" && !Array.isArray(vf.models)) {
        for (const [k, entry] of Object.entries(vf.models)) {
          const ref = normalizeRef(k);
          if (!ref) continue;
          if (Array.isArray(entry?.runs) && entry.runs.length) {
            const scores = entry.runs.map((r) => Number(r?.score) || 0);
            const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
            if (avg <= 0) continue;
            const avgLat = entry.runs.reduce((a, r) => a + (Number(r?.latency) || 0), 0) / entry.runs.length;
            rows.push({ ref, score: avg, latency: avgLat });
          } else if (typeof entry?.score === "number" && entry.score > 0) {
            rows.push({ ref, score: entry.score, latency: Number(entry.latency) || 0 });
          }
        }
      }
    }
    rows.sort((a, b) => (b.score - a.score) || (a.latency - b.latency));
    return fallbackChain(rows.map((r) => r.ref), policy);
  } catch {
    return [];
  }
}

export function nextModel(currentModel, agent, isFreeCap = false, activeTokens = 0, metaOverride = null, opts = {}) {
  const requireVision = typeof opts === "boolean" ? opts : Boolean(opts?.requireVision);
  const configDir = (opts && typeof opts === "object" && opts.configDir) || getDir();
  const category = categoryFor(agent, currentModel);
  const effectiveRequireVision = requireVision || category === "vision";
  const freePolicy = opts?.freePolicy ?? freeChorePolicy(agent, loadZenithConfig());
  const preferred = chainFor(category, freePolicy ?? undefined);
  if (freePolicy && category === "quick") {
    const small = readOpencodeCfgCached(configDir)?.small_model;
    const index = preferred.indexOf(small);
    if (index > 0) preferred.unshift(...preferred.splice(index, 1));
  }
  const chain = preferred.length ? preferred : chainFor("build");
  const idx = chain.indexOf(currentModel);
  const candidates = idx >= 0 && !freePolicy ? chain.slice(idx + 1) : chain;
  const state = cooldownState();
  const now = Date.now() / 1000;
  const metaMap = metaOverride || ladders().meta || {};

  const isHealthy = (candidate) => {
    if (!candidate || candidate === currentModel) return false;
    if (freePolicy && !allowed(candidate, "subagent", freePolicy)) return false;
    // When free-tier account quota is reached, skip all other opencode free-tier models
    if (isFreeCap && isOpencodeFreeModel(candidate)) return false;
    const info = state[candidate];
    return !info || !info.cooldown_until || now >= info.cooldown_until;
  };

  if (effectiveRequireVision) {
    const policy = loadZenithConfig();
    const afterVision = candidates.filter((m) => isHealthy(m) && checkVisionModel(m, configDir));
    const earlierVision = (idx >= 0 ? chain.slice(0, idx) : []).filter((m) => isHealthy(m) && checkVisionModel(m, configDir));
    const crossLadderRaw = [
      ...chainFor("vision"),
      ...chainFor("build"),
      ...chainFor("explore"),
      ...chainFor("review"),
      ...chainFor("plan"),
      ...chainFor("quick"),
      ...rankedVisionCandidates(policy, configDir),
    ];
    const crossVision = [];
    const seen = new Set([...afterVision, ...earlierVision]);
    for (const m of crossLadderRaw) {
      if (seen.has(m)) continue;
      if (isHealthy(m) && checkVisionModel(m, configDir)) {
        seen.add(m);
        crossVision.push(m);
      }
    }
    const allVision = [...afterVision, ...earlierVision, ...crossVision];
    if (!allVision.length) return null;
    if (Number(activeTokens) > 0) {
      const afterFit = afterVision.find((m) => modelContextWindow(m, metaMap, configDir) * 0.70 >= activeTokens);
      if (afterFit) return afterFit;
      const anyFit = allVision.find((m) => modelContextWindow(m, metaMap, configDir) * 0.70 >= activeTokens);
      if (anyFit) return anyFit;
      return pickWindowAwareCandidate(allVision, { activeTokens, meta: metaMap, configDir });
    }
    return allVision[0];
  }

  if (Number(activeTokens) > 0) {
    // 1. Prefer a healthy candidate after currentModel whose contextWindow * 0.70 >= activeTokens
    const afterHealthy = candidates.filter(isHealthy);
    const afterFit = afterHealthy.find((m) => modelContextWindow(m, metaMap, configDir) * 0.70 >= activeTokens);
    if (afterFit) return afterFit;
    // 2. Otherwise check earlier healthy candidates on the same ladder that can fit activeTokens
    const allHealthy = chain.filter(isHealthy);
    const anyFit = allHealthy.find((m) => modelContextWindow(m, metaMap, configDir) * 0.70 >= activeTokens);
    if (anyFit) return anyFit;
    // 3. No healthy model fits activeTokens at 70% — pick the largest-window healthy candidate
    const pool = afterHealthy.length ? afterHealthy : (isFreeCap ? allHealthy : []);
    if (pool.length) return pickWindowAwareCandidate(pool, { activeTokens, meta: metaMap, configDir });
    return null;
  }

  for (const candidate of candidates) {
    if (isHealthy(candidate)) return candidate;
  }

  // If under an account-wide free cap, jump to the first available non-free model in the chain
  if (isFreeCap) {
    for (const candidate of chain) {
      if (isHealthy(candidate)) return candidate;
    }
  }

  return null; // every candidate is cooling: the caller waits for the soonest reset or gives up
}

const EMBEDDED_5XX_RE = /(?:\[5\d\d\]|\b(?:http|status(?:\s*code)?)\s*[:=]?\s*5\d\d\b|"(?:status|statusCode|http_status|code)"\s*:\s*"?5\d\d"?\b)/i;
const SERVICE_UNAVAILABLE_RE = /\b(?:temporarily unavailable|service unavailable|currently unavailable|screening\s+(?:is\s+)?(?:temporarily\s+)?unavailable|service\s+is\s+(?:temporarily\s+)?unavailable|internal\s+server\s+error|bad\s+gateway|gateway\s+timeout)\b/i;
const INFRA_TRANSPORT_RE = /\b(?:connection\s+reset(?:\s+by\s+peer)?|econnreset|econnrefused|etimedout|epipe|socket\s+hang\s+up|broken\s+pipe|premature\s+close|proxy\s+(?:connection\s+)?(?:reset|timeout|timed?\s*out|error|failed|unreachable|closed)|upstream\s+(?:connection\s+)?(?:reset|timeout|closed))\b/i;
const EXPLICIT_POLICY_RE = /content[-_ ]?policy|policy[-_ ]?violation|content[-_ ]?filter|input rejected by content safety/i;
export const NVIDIA_ROUTE_RE = /^(?:omniroute\/)?(?:nvidia\/|openrouter\/nvidia\/)/i;
export const NVIDIA_SAFETY_OUTAGE_RE = /content safety screening is temporarily unavailable|safety screening.*(?:temporarily )?unavailable/i;
export const NVIDIA_SAFETY_OUTAGE_COOLDOWN_S = 300;

function isInfraUnavailable(type, text, status = 0) {
  const code = Number(status) || 0;
  if (code >= 500) return true;
  const t = String(type || "");
  if (/^provider\.(?:internal|unavailable|timeout|transport|gateway|overloaded|server)/i.test(t)) return true;
  const s = String(text || "");
  if (EMBEDDED_5XX_RE.test(s)) return true;
  // Genuine HTTP 4xx explicit content_policy / policy_violation / content_filter errors
  // remain content rejections even if the echoed prompt contains "service unavailable".
  if (code >= 400 && code < 500 && (EXPLICIT_POLICY_RE.test(t) || EXPLICIT_POLICY_RE.test(s))) {
    return false;
  }
  return SERVICE_UNAVAILABLE_RE.test(s) || INFRA_TRANSPORT_RE.test(s) || NVIDIA_SAFETY_OUTAGE_RE.test(s);
}

export function contentRejected(type, text, status = 0) {
  // 5xx / service-unavailability / proxy-reset outages (e.g. NVIDIA 503 "content safety screening is temporarily unavailable",
  // or status-200 "content safety proxy connection reset") are infrastructure failures, never content-policy rejections.
  if (isInfraUnavailable(type, text, status)) return false;
  return /content[-_ ]?policy|policy[-_ ]?violation|safety|content[-_ ]?filter/i.test(String(type || "")) ||
    /content safety|safety screening|content[-_ ]?policy|policy[-_ ]?violation|content[-_ ]?filter/i.test(String(text || ""));
}

function messageText(m) {
  if (!m || typeof m !== "object") return "";
  if (typeof m.text === "string") return m.text;
  if (typeof m.content === "string") return m.content;
  if (Array.isArray(m.content)) {
    return m.content
      .map((p) => (typeof p === "string" ? p : (typeof p?.text === "string" ? p.text : "")))
      .join("\n");
  }
  return "";
}

function isFailoverContinuationMessage(m, rawText = messageText(m)) {
  if (!m || typeof m !== "object") return false;
  if (m.metadata?.source === "auto-failover") return true;
  const trimmed = String(rawText || "").trimStart();
  return /^<system-reminder>\s*Seamless continuation/i.test(trimmed) ||
    (Boolean(m.synthetic) && /Seamless continuation/i.test(trimmed));
}

function isBackgroundResultWakeup(m, rawText = messageText(m)) {
  if (!m || typeof m !== "object") return false;
  if (isFailoverContinuationMessage(m, rawText)) return false;
  if (m.type === "assistant" || m.role === "assistant") return false;
  const trimmed = String(rawText || "").trimStart();
  return trimmed.startsWith("<background-result");
}

export function userTurnID(messages) {
  if (!Array.isArray(messages) || !messages.length) return undefined;
  let idx = -1;
  let userCount = 0;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (!m || typeof m !== "object") continue;
    const rawText = messageText(m);
    if (isFailoverContinuationMessage(m, rawText)) continue;
    const isRealUser = (m.type === "user" || m.role === "user") && !m.synthetic;
    const isBgWakeup = isBackgroundResultWakeup(m, rawText);
    if (isRealUser || isBgWakeup) {
      idx = i;
      userCount++;
    }
  }
  if (idx < 0) return undefined;
  const user = messages[idx];
  if (user?.id != null && user.id !== "") return user.id;
  if (user?.time?.created != null) return user.time.created;
  const rawText = messageText(user);
  return `turn:${userCount}:${idx}:${rawText.slice(0, 120)}`;
}

export const DEFAULT_MAX_SWITCHES = 5;
export const DEFAULT_SWITCH_IDLE_RESET_MS = 120_000;

// Provider attempt counters restart across models and synthetic continuations.
export function createSwitchBudget(turnsOrOpts = new Map(), maybeOpts = {}) {
  const isMap = turnsOrOpts instanceof Map;
  const opts = isMap
    ? (maybeOpts && typeof maybeOpts === "object" ? maybeOpts : {})
    : (turnsOrOpts && typeof turnsOrOpts === "object" ? turnsOrOpts : {});
  const turns = isMap ? turnsOrOpts : (opts.turns instanceof Map ? opts.turns : new Map());
  const maxSwitches = Number.isFinite(Number(opts.maxSwitches)) && Number(opts.maxSwitches) > 0
    ? Math.floor(Number(opts.maxSwitches))
    : DEFAULT_MAX_SWITCHES;
  const idleResetMs = Number.isFinite(Number(opts.idleResetMs)) && Number(opts.idleResetMs) > 0
    ? Number(opts.idleResetMs)
    : DEFAULT_SWITCH_IDLE_RESET_MS;

  return (sessionID, messages, from, to, now = Date.now()) => {
    const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const id = userTurnID(messages);
    let turn = turns.get(sessionID);
    const turnChanged = Boolean(turn && id != null && turn.id != null && id !== turn.id);
    const idleExpired = Boolean(turn && Number.isFinite(turn.lastAt) && (nowMs - turn.lastAt) >= idleResetMs);
    if (!turn || turnChanged) {
      turn = { id, switches: 0, visited: new Set(), lastAt: nowMs };
    } else if (idleExpired) {
      turn = { id: id ?? turn.id, switches: 0, visited: new Set(), lastAt: nowMs };
    }
    turn.id ??= id;
    capMap(turns, sessionID, turn);
    if (turn.switches >= maxSwitches || from === to || turn.visited.has(to)) {
      log(`${sessionID} stopping failover: ${turn.switches >= maxSwitches ? "turn switch limit" : "route already tried"}`);
      return false;
    }
    turn.visited.add(from);
    turn.visited.add(to);
    turn.switches++;
    turn.lastAt = nowMs;
    return true;
  };
}

/** The model in `chain` whose cooldown ends first, and in how many seconds. */
function soonestReset(chain, skip = () => false) {
  const st = cooldownState();
  const now = Date.now() / 1000;
  return chain.filter((m) => !skip(m)).map((m) => ({ m, s: Math.max(0, Number(st[m]?.cooldown_until || 0) - now) }))
    .sort((a, b) => a.s - b.s)[0] || null;
}

const COMPACT_MAX = 2, COMPACT_WINDOW_MS = 10 * 60_000;
const COMPACT_MIN_TURNS = 5, COMPACT_MIN_NEW_TOKENS = 25_000;
const compactions = new Map(); // sessionID -> [timestamps]
const compactionBreaker = new Map(); // sessionID -> { lastAt, lastTurns, lastTokens, lastTargetWindow, halted }

export function recordCompactionOutcome(sessionID, { tokensAfter = null, targetWindow = null, turns = null } = {}) {
  if (!sessionID) return;
  const prev = compactionBreaker.get(sessionID) || {
    lastAt: Date.now(),
    lastTurns: null,
    lastTokens: null,
    lastTargetWindow: null,
    halted: false,
  };
  const next = { ...prev };
  if (Number.isFinite(turns)) next.lastTurns = turns;
  if (Number.isFinite(tokensAfter)) next.lastTokens = tokensAfter;
  if (Number.isFinite(targetWindow) && targetWindow > 0) next.lastTargetWindow = targetWindow;
  if (Number.isFinite(tokensAfter) && Number.isFinite(targetWindow) && targetWindow > 0) {
    next.halted = tokensAfter >= targetWindow * 0.70;
  }
  capMap(compactionBreaker, sessionID, next);
}

export function resetCompactionState(sessionID) {
  if (!sessionID) {
    compactions.clear();
    compactionBreaker.clear();
    return;
  }
  compactions.delete(sessionID);
  compactionBreaker.delete(sessionID);
}

export function mayCompact(sessionID, nowOrOpts = Date.now(), maybeOpts = null) {
  let now = Date.now();
  let opts = null;
  if (typeof nowOrOpts === "object" && nowOrOpts !== null) {
    opts = nowOrOpts;
    if (Number.isFinite(opts.now)) now = opts.now;
  } else {
    if (Number.isFinite(nowOrOpts)) now = nowOrOpts;
    if (maybeOpts && typeof maybeOpts === "object") opts = maybeOpts;
  }

  const recent = (compactions.get(sessionID) || []).filter((t) => now - t < COMPACT_WINDOW_MS);
  if (recent.length >= COMPACT_MAX) { capMap(compactions, sessionID, recent); return false; }

  const br = compactionBreaker.get(sessionID);
  const hardOverflow = Boolean(opts?.hardOverflow);
  if (br?.halted) {
    return false;
  }
  if (br && !hardOverflow && opts && (Number.isFinite(opts.turns) || Number.isFinite(opts.activeTokens))) {
    const turnsDelta = Number.isFinite(opts.turns) && Number.isFinite(br.lastTurns)
      ? opts.turns - br.lastTurns
      : null;
    const tokensDelta = Number.isFinite(opts.activeTokens) && Number.isFinite(br.lastTokens)
      ? opts.activeTokens - br.lastTokens
      : null;
    const hasMetric = turnsDelta !== null || tokensDelta !== null;
    const metTurns = turnsDelta !== null && turnsDelta >= COMPACT_MIN_TURNS;
    const metTokens = tokensDelta !== null && tokensDelta >= COMPACT_MIN_NEW_TOKENS;
    if (hasMetric && !metTurns && !metTokens) {
      return false;
    }
  }

  recent.push(now);
  capMap(compactions, sessionID, recent);
  if (opts && (Number.isFinite(opts.turns) || Number.isFinite(opts.activeTokens) || Number.isFinite(opts.targetWindow))) {
    capMap(compactionBreaker, sessionID, {
      lastAt: now,
      lastTurns: Number.isFinite(opts.turns) ? opts.turns : (br?.lastTurns ?? null),
      lastTokens: Number.isFinite(opts.activeTokens) ? opts.activeTokens : (br?.lastTokens ?? null),
      lastTargetWindow: Number.isFinite(opts.targetWindow) ? opts.targetWindow : (br?.lastTargetWindow ?? null),
      halted: false,
    });
  }
  return true;
}

/** What a 4xx error is about. Media-size rejections say "exceeds ... limit" too, but compaction does
 *  not help them: the images are what is too big, not the text. */
export function classify(status, errType, errMsg) {
  const msg = String(errMsg || "");
  const media = MEDIA_LIMIT.test(msg);
  const overflow = !media && (
    (status === 400 && /context|token|overflow|too long|maximum context|exceed.*limit/i.test(msg)) ||
    /context.*length.*exceeded|maximum context length|prompt is too long/i.test(msg) ||
    errType === "context-overflow");
  return { media, overflow };
}

export const MISSING_KEY = /authorization.{0,20}(missing|required)|no api key|api key.{0,20}(missing|not (set|provided|found))|no cookie auth credentials|no active credentials/i;
export const AUTH_ERROR_RE = /invalid[_ ]api[_ ]key|incorrect[_ ]api[_ ]key|api[_ ]key.{0,20}(?:invalid|expired|revoked|incorrect)|unauthorized|authentication[_ ](?:failed|error|required)|invalid[_ ]auth/i;
export const MODEL_UNAVAILABLE = /model(?:\s+is)?\s+unavailable|no endpoints found|not available in the active live catalog|model.{0,30}(?:not found|does not exist)|degraded\s+function\s+cannot\s+be\s+invoked|specified\s+function\b.{0,120}\bis\s+not\s+found|function\s+id\b.{0,80}\b(?:is\s+)?not\s+found/i;
export const GEO_BLOCKED = /hosted outside Europe and the United States|allow models hosted in|not available in your (?:region|country)|unsupported_country_region_territory|geo[-_ ]?block/i;
export const EMPTY_RESPONSE_RE = /response remained empty|empty[-_ ]response/i;
export const TTFB_TIMEOUT_RE = /ttfb timeout|no response headers/i;
export const CHATGPT_LIMIT = /chatgpt usage limit|subscription_sharing_usage_limit_exceeded|usage limit reached/i;
const missingKeyTold = new Set();
function missingKeyNotice(provider) {
  if (missingKeyTold.has(provider)) return;
  capSet(missingKeyTold, provider);
  log(`no API key for ${provider} in this process; check the provider environment`);
  if (process.platform === "win32") return;
  try {
    execFile("notify-send", ["-u", "critical", "-a", "OpenCode", `No API key for ${provider}`,
      "Its models cannot be used in this session, so a weaker model is answering. Restart OpenCode from its normal launcher (it loads ~/.config/opencode/free-models.env)."], () => {});
  } catch {}
}

let lastGatewayWake = 0;
function wakeOmniRoute() {
  if (process.platform !== "linux" || process.env.OPENCODE_NO_GATEWAY_WAKE === "1") return;
  const url = omnirouteUrl();
  if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(url)) return;
  const now = Date.now();
  if (now - lastGatewayWake < 60_000) return;
  lastGatewayWake = now;
  log(`OmniRoute (${url}) refused connection; attempting background restart via systemctl --user start omniroute.service`);
  try {
    execFile("systemctl", ["--user", "start", "omniroute.service"], { timeout: 15000 }, () => {});
  } catch {}
}

const SYNC_COOLDOWN_PY = `
import json, os, sys
sys.path.insert(0, sys.argv[1])
ledger = sys.argv[2]
if not os.path.isdir(os.path.dirname(os.path.abspath(ledger))):
    sys.exit(0)
import oclib
oclib.LEDGER_PATH = ledger
updates = json.loads(sys.argv[3])
with oclib._locked(ledger):
    raw_state = oclib.load_json(ledger, {}) or {}
    state = dict(raw_state) if isinstance(raw_state, dict) else {}
    changed = bool(oclib._prune_ledger_dict(state))
    for model, entry in updates.items():
        cur = state.get(model) if isinstance(state.get(model), dict) else {}
        cur_until = float(cur.get("cooldown_until", 0) or 0)
        ent_until = float(entry.get("cooldown_until", 0) or 0)
        cur_fail = int(cur.get("failures", 0) or 0)
        ent_fail = int(entry.get("failures", 1) or 1)
        if cur and cur.get("status") == "cooling_down" and (cur_until > ent_until or (cur_until >= ent_until and cur_fail >= ent_fail)):
            continue
        merged = dict(cur)
        merged["failures"] = max(cur_fail, ent_fail)
        merged["backoff"] = max(int(cur.get("backoff", 0) or 0), int(entry.get("backoff", 60) or 60))
        merged["cooldown_until"] = max(cur_until, ent_until)
        merged["status"] = "cooling_down"
        merged["last_error"] = (entry.get("last_error") if ent_until >= cur_until else cur.get("last_error")) or entry.get("last_error") or "Request failed"
        merged["updated_at"] = max(str(entry.get("updated_at") or ""), str(cur.get("updated_at") or ""))
        state[model] = merged
        changed = True
    if changed:
        oclib.atomic_write_json(ledger, state)
`;

const COOLDOWN_SLEEP_BUF = typeof SharedArrayBuffer === "function" ? new Int32Array(new SharedArrayBuffer(4)) : null;

function sleepSyncMs(ms) {
  if (ms <= 0) return;
  if (COOLDOWN_SLEEP_BUF && typeof Atomics?.wait === "function") {
    try {
      Atomics.wait(COOLDOWN_SLEEP_BUF, 0, 0, ms);
      return;
    } catch {}
  }
  const end = Date.now() + ms;
  while (Date.now() < end) {}
}

function withCooldownLock(file, fn) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch {}
  const lockPath = `${file}.jslock`;
  const deadline = Date.now() + 3000;
  const staleMs = 5000;
  let fd = null;
  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, "wx");
      try { fs.writeSync(fd, `${process.pid}\n`); } catch {}
    } catch (err) {
      if (err?.code !== "EEXIST") break;
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > staleMs) {
          try { fs.unlinkSync(lockPath); } catch {}
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) break;
      sleepSyncMs(2 + Math.floor(Math.random() * 6));
    }
  }
  try {
    return fn();
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
      try { fs.unlinkSync(lockPath); } catch {}
    }
  }
}

export function writeCooldownFallback(models, why, seconds) {
  const file = cooldownFile();
  return withCooldownLock(file, () => {
    const rawSt = cooldownState();
    const st = rawSt && typeof rawSt === "object" && !Array.isArray(rawSt) ? { ...rawSt } : {};
    const now = Date.now() / 1000;
    const updatedAt = new Date(now * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const hasExplicitSeconds = seconds !== null && seconds !== undefined && Number.isFinite(Number(seconds)) && Number(seconds) > 0;
    const explicitSeconds = hasExplicitSeconds ? Math.ceil(Number(seconds)) : 0;
    const updates = {};
    for (const m of models) {
      if (!m) continue;
      const rawPrev = st[m] && typeof st[m] === "object" && !Array.isArray(st[m]) ? st[m] : {};
      const prevUntil = Number(rawPrev.cooldown_until) || 0;
      const prevBackoff = Math.max(Number(rawPrev.backoff) || 60, 60);
      const stale = prevUntil > 0 && (now - prevUntil) > Math.max(prevBackoff * 2, 1800);
      const failures = (stale ? 0 : (Number(rawPrev.failures) || 0)) + 1;
      const backoff = hasExplicitSeconds
        ? explicitSeconds
        : (failures === 1 ? 60 : Math.min((stale ? 60 : prevBackoff) * 2, 900));
      const computedUntil = now + backoff;
      // Do not overwrite a longer active cooldown (or its last_error) with a shorter transient error.
      if (prevUntil > now && computedUntil <= prevUntil) {
        continue;
      }
      const entry = {
        failures,
        backoff,
        cooldown_until: computedUntil,
        status: "cooling_down",
        last_error: String(why || "Request failed").slice(0, 160),
        updated_at: updatedAt,
      };
      st[m] = entry;
      updates[m] = entry;
    }

    // Prune expired cooldown entries (cooldown_until <= now) on write
    let pruned = false;
    for (const k of Object.keys(st)) {
      const item = st[k];
      const until = Number(item?.cooldown_until) || 0;
      if (!item || typeof item !== "object" || Array.isArray(item) || until <= now) {
        delete st[k];
        pruned = true;
      }
    }

    if (!Object.keys(updates).length && !pruned) return updates;
    let tmp = "";
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      fs.writeFileSync(tmp, JSON.stringify(st, null, 2) + "\n", "utf8");
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          fs.renameSync(tmp, file);
          break;
        } catch (err) {
          if (attempt < 3 && (err?.code === "EPERM" || err?.code === "EACCES" || err?.code === "EBUSY")) {
            sleepSyncMs(5);
            continue;
          }
          throw err;
        }
      }
    } catch {
      if (tmp) {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      }
    }
    return updates;
  });
}

function syncCooldownAsync(updates) {
  if (!updates || !Object.keys(updates).length) return;
  if (process.env.OPENCODE_NO_PY_COOLDOWN_SYNC === "1") return;
  const dir = oclibDir();
  if (!fs.existsSync(path.join(dir, "oclib.py"))) return;
  try {
    const child = execFile(
      PYTHON,
      ["-c", SYNC_COOLDOWN_PY, dir, cooldownFile(), JSON.stringify(updates)],
      { timeout: 10000, windowsHide: true },
      () => {}
    );
    child?.unref?.();
  } catch {}
}

export function recordFailure(model, err) {
  if (!model) return;
  const updates = writeCooldownFallback([model], err, null);
  syncCooldownAsync(updates);
}

// ---------------------------------------------------------------- account-wide limits

function allKnownModels(extra = []) {
  const data = ladders();
  const cats = data.categories || {};
  const paidCats = data.paid?.categories || {};
  const cfg = loadZenithConfig();
  let declared = [];
  try {
    const provs = JSON.parse(fs.readFileSync(path.join(getDir(), "opencode.json"), "utf-8")).providers || {};
    for (const [p, pcfg] of Object.entries(provs)) {
      if (p && pcfg && typeof pcfg === "object" && pcfg.models && typeof pcfg.models === "object") {
        declared.push(...Object.keys(pcfg.models).map((m) => `${p}/${m}`));
      }
    }
  } catch {}
  return [...new Set([
    ...Object.values(cats).flat(),
    ...Object.values(paidCats).flat(),
    ...(cfg.paidModels || []),
    ...(cfg.goModels || []),
    ...declared,
    ...extra,
  ].filter(Boolean))];
}

const VERB_DURATION_RE = new RegExp(
  "(?:reset(?:s)?|retry|try again|wait|available)\\s+(?:(?:after|in|for)\\s+)?" +
  "(?:" +
    "(\\d+(?:\\.\\d+)?)\\s*(?:hours?|hrs?|h)(?![a-z])" +
    "(?:\\s*(?:,|and)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:minutes?|mins?|m)(?![a-z]))?" +
    "(?:\\s*(?:,|and)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:seconds?|secs?|s)(?![a-z]))?" +
  "|" +
    "(\\d+(?:\\.\\d+)?)\\s*(?:minutes?|mins?|m)(?![a-z])" +
    "(?:\\s*(?:,|and)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:seconds?|secs?|s)(?![a-z]))?" +
  "|" +
    "(\\d+(?:\\.\\d+)?)\\s*(?:seconds?|secs?|s)(?![a-z])" +
  ")",
  "i"
);

const WORD_DURATION_RE = new RegExp(
  "(?:" +
    "(\\d+(?:\\.\\d+)?)\\s*(?:hours?|hrs?)(?![a-z])" +
    "(?:\\s*(?:,|and)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:minutes?|mins?)(?![a-z]))?" +
    "(?:\\s*(?:,|and)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:seconds?|secs?)(?![a-z]))?" +
  "|" +
    "(\\d+(?:\\.\\d+)?)\\s*(?:minutes?|mins?)(?![a-z])" +
    "(?:\\s*(?:,|and)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:seconds?|secs?)(?![a-z]))?" +
  "|" +
    "(\\d+(?:\\.\\d+)?)\\s*(?:seconds?|secs?)(?![a-z])" +
  ")",
  "i"
);

const SHORT_DURATION_EXACT_RE = new RegExp(
  "^\\s*(?:" +
    "(\\d+(?:\\.\\d+)?)\\s*(?:hours?|hrs?|h)(?![a-z])" +
    "(?:\\s*(?:,|and)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:minutes?|mins?|m)(?![a-z]))?" +
    "(?:\\s*(?:,|and)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:seconds?|secs?|s)(?![a-z]))?" +
  "|" +
    "(\\d+(?:\\.\\d+)?)\\s*(?:minutes?|mins?|m)(?![a-z])" +
    "(?:\\s*(?:,|and)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:seconds?|secs?|s)(?![a-z]))?" +
  "|" +
    "(\\d+(?:\\.\\d+)?)\\s*(?:seconds?|secs?|s)(?![a-z])" +
  ")\\s*$",
  "i"
);

function durationFromMatch(m) {
  if (!m) return null;
  if (m[1]) return (Number(m[1]) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
  if (m[4]) return (Number(m[4]) * 60) + Number(m[5] || 0);
  if (m[6]) return Number(m[6]);
  return null;
}

function parseDurationSeconds(text, allowExactShort = false) {
  const s = String(text || "");
  if (!s) return null;
  const fromVerb = durationFromMatch(s.match(VERB_DURATION_RE));
  if (fromVerb && fromVerb > 0) return fromVerb;
  const fromWords = durationFromMatch(s.match(WORD_DURATION_RE));
  if (fromWords && fromWords > 0) return fromWords;
  if (allowExactShort) {
    const fromShort = durationFromMatch(s.match(SHORT_DURATION_EXACT_RE));
    if (fromShort && fromShort > 0) return fromShort;
  }
  return null;
}

function resetSeconds(msg) {
  return parseDurationSeconds(msg, false);
}

/** Extract provider-stated cooldown/retry duration in seconds from error fields, headers, or JSON/text body,
 *  clamped to [1, MAX_RETRY_AFTER_S] (24h). Returns null when none is present. */
export function extractRetryAfterSeconds(error, errText = "") {
  const nowMs = Date.now();
  const clamp = (sec) => {
    const n = Number(sec);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.min(MAX_RETRY_AFTER_S, Math.max(1, Math.ceil(n)));
  };

  const parseScalarOrDate = (raw) => {
    if (raw == null) return null;
    if (typeof raw === "number") return clamp(raw);
    const s = String(raw).trim();
    if (!s) return null;
    if (/^\d+(?:\.\d+)?$/.test(s)) return clamp(Number(s));
    const dt = Date.parse(s);
    if (Number.isFinite(dt)) {
      return dt > nowMs ? clamp((dt - nowMs) / 1000) : null;
    }
    const dur = parseDurationSeconds(s, true);
    return dur && dur > 0 ? clamp(dur) : null;
  };

  if (error && typeof error === "object") {
    const ms = Number(error.retryAfterMs ?? error.retry_after_ms ?? 0);
    if (Number.isFinite(ms) && ms > 0) return clamp(ms / 1000);

    const rawDirect = error.reset_seconds ?? error.resetSeconds ?? error.retry_after ?? error.retryAfter;
    if (rawDirect != null) {
      const parsed = parseScalarOrDate(rawDirect);
      if (parsed !== null) return parsed;
    }

    const headers = error.response?.headers || error.headers;
    if (headers) {
      let rawHeader = null;
      if (typeof headers.get === "function") {
        rawHeader = headers.get("retry-after") ?? headers.get("Retry-After");
      } else if (typeof headers === "object") {
        for (const [k, v] of Object.entries(headers)) {
          if (k.toLowerCase() === "retry-after") {
            rawHeader = Array.isArray(v) ? v[0] : v;
            break;
          }
        }
      }
      if (rawHeader != null && String(rawHeader).trim()) {
        const parsed = parseScalarOrDate(rawHeader);
        if (parsed !== null) return parsed;
      }
    }
  }

  const text = String(errText || error?.message || "");
  if (!text) return null;

  const msMatch = text.match(/(?:"(?:retryAfterMs|retry_after_ms)"\s*:\s*"?(\d+(?:\.\d+)?)"?(?=\s*[,}\]]|\s|$)|\b(?:retryAfterMs|retry_after_ms)\s*[:=]\s*(\d+(?:\.\d+)?)(?=\s*[,;}\])]|\s|$))/i);
  if (msMatch) {
    const ms = Number(msMatch[1] || msMatch[2]);
    if (Number.isFinite(ms) && ms > 0) return clamp(ms / 1000);
  }

  // Parse quoted JSON retry_after / reset_seconds (ISO 8601, RFC 7231 HTTP-date, numeric string, duration)
  // BEFORE bare integer matching so ISO years like 2026/2027 are NEVER parsed as seconds!
  for (const m of text.matchAll(/"(?:reset_seconds|resetSeconds|retry_after|retryAfter)"\s*:\s*"([^"]+)"/gi)) {
    const parsed = parseScalarOrDate(m[1]);
    if (parsed !== null) return parsed;
  }

  // Unquoted ISO 8601 or RFC 7231 HTTP-date following retry_after / retry-after / reset_seconds
  for (const m of text.matchAll(/\b(?:reset_seconds|resetSeconds|retry[_-]after|retryAfter)\s*[:=]\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))/gi)) {
    const dt = Date.parse(m[1]);
    if (Number.isFinite(dt) && dt > nowMs) return clamp((dt - nowMs) / 1000);
  }
  for (const m of text.matchAll(/\bretry[_-]after\s*[:=]\s*([A-Za-z]{3},\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+\d{2}:\d{2}:\d{2}\s+(?:GMT|UTC))/gi)) {
    const dt = Date.parse(m[1]);
    if (Number.isFinite(dt) && dt > nowMs) return clamp((dt - nowMs) / 1000);
  }

  // Bare numeric fields (bounded so date prefixes like 2027-01-01 never match)
  const secMatch = text.match(/(?:"(?:reset_seconds|resetSeconds|retry_after|retryAfter)"\s*:\s*(\d+(?:\.\d+)?)(?=\s*[,}\]]|\s|$)|\b(?:reset_seconds|resetSeconds|retry[_-]after|retryAfter)\s*[:=]\s*(\d+(?:\.\d+)?)(?=\s*[,;}\])]|\s|$))/i);
  if (secMatch) {
    const sec = Number(secMatch[1] || secMatch[2]);
    if (Number.isFinite(sec) && sec > 0) return clamp(sec);
  }

  // Prose ISO 8601 timestamp (e.g. "try again after 2027-01-01T04:19:49Z")
  const proseIso = text.match(/(?:reset(?:s)?|retry|try again|available)\s+(?:after|at|until)\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))/i);
  if (proseIso) {
    const dt = Date.parse(proseIso[1]);
    if (Number.isFinite(dt) && dt > nowMs) return clamp((dt - nowMs) / 1000);
  }

  const parsedTextReset = resetSeconds(text);
  if (parsedTextReset && parsedTextReset > 0) return clamp(parsedTextReset);

  return null;
}

function errorsRoughlyMatch(a, b) {
  if (!a || !b) return true;
  if (a === b) return true;
  const aStatus = Number(a.status) || 0;
  const bStatus = Number(b.status) || 0;
  if (aStatus && bStatus && aStatus !== bStatus) return false;
  const aType = String(a.type || "").trim();
  const bType = String(b.type || "").trim();
  if (aType && bType && aType !== bType) return false;
  const aMsg = String(a.message || "").trim();
  const bMsg = String(b.message || "").trim();
  if (aMsg && bMsg && aMsg !== bMsg && !aMsg.includes(bMsg) && !bMsg.includes(aMsg)) return false;
  return true;
}

export const EXPLABS_ACCOUNT = /free_limit_reached|card_required|free_tier_requires_payment|verify with a payment method|insufficient[_ ](credits|balance)/i;
export function accountLimit(errMsg, models = allKnownModels(), now = new Date(), current = "", errType = "", retryAfterMs = 0) {
  const msg = String(errMsg || "");
  if (freeAccountCapped(current, errType, msg)) {
    const secs = Number.isFinite(retryAfterMs) && retryAfterMs > 0
      ? Math.min(5400, Math.max(300, Math.ceil(retryAfterMs / 1000)))
      : 1800;
    return { what: "OpenCode free tier cap", seconds: secs,
      models: models.filter((m) => isOpencodeFreeModel(m)) };
  }
  if (String(current).startsWith("openai/") && (errType === "provider.chatgpt-limit" || CHATGPT_LIMIT.test(msg))) {
    return { what: "ChatGPT subscription usage limit", seconds: 1800,
      models: models.filter((m) => m.startsWith("openai/")) };
  }
  if (String(current).startsWith("opencode-go/") &&
      (errType === "provider.rate-limit" || errType === "provider.quota" || /rate limit|quota|usage limit|limit reached|limit_exceeded/i.test(msg))) {
    return { what: "OpenCode Go usage limit", seconds: 1800,
      models: models.filter((m) => m.startsWith("opencode-go/")) };
  }
  if (String(current).startsWith("explabs/") && EXPLABS_ACCOUNT.test(msg)) {
    const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) / 1000;
    const daily = /free_limit_reached/i.test(msg) || !/card|payment method|credits|balance/i.test(msg);
    return { what: daily ? "Experiential Labs free tier (daily limit)" : "Experiential Labs (account needs a verified card or credits)",
      seconds: daily ? Math.max(60, Math.ceil(midnight - now.getTime() / 1000) + 60) : 6 * 3600,
      models: models.filter((m) => m.startsWith("explabs/")) };
  }
  if (/free-models-per-day|free model requests per day/i.test(msg)) {
    const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) / 1000;
    return { what: "OpenRouter free models (daily limit)", seconds: Math.max(60, Math.ceil(midnight - now.getTime() / 1000) + 60),
      models: models.filter((m) => /^(omniroute\/)?openrouter\/.+:free$/.test(m)) };
  }
  if (/all antigravity accounts have exhausted|antigravity.{0,40}exhausted (their|its) quota/i.test(msg)) {
    const fam = (msg.match(/\[(?:antigravity|agy)\/([a-z]+)/i)?.[1] || "").toLowerCase();
    return { what: `Antigravity ${fam ? `${fam} models` : "(Claude/Gemini pool)"}`, seconds: (resetSeconds(msg) ?? 600) + 15,
      models: models.filter((m) => {
        const r = m.match(/^omniroute\/(?:antigravity|agy)\/([a-z]+)/i);
        return r && (!fam || r[1].toLowerCase() === fam);
      }) };
  }
  return null;
}

export function providerOutageCooldown(currentModel, errText, allModels = allKnownModels([currentModel]), retryAfterSec = 0) {
  const cur = parseModel(currentModel);
  if (!cur || !NVIDIA_ROUTE_RE.test(cur)) return null;
  const text = String(errText || "");
  if (!NVIDIA_SAFETY_OUTAGE_RE.test(text)) return null;
  const pool = Array.isArray(allModels) ? [...new Set([...allModels, cur])] : [cur];
  const models = pool.filter((m) => NVIDIA_ROUTE_RE.test(String(m || "")));
  const retryS = Number(retryAfterSec);
  const seconds = Math.max(
    NVIDIA_SAFETY_OUTAGE_COOLDOWN_S,
    Number.isFinite(retryS) && retryS > 0 ? Math.ceil(retryS) : 0
  );
  return {
    what: "NVIDIA safety-screening outage",
    why: "NVIDIA safety-screening outage",
    seconds,
    models,
  };
}

export function coolAll(models, why, seconds) {
  if (!Array.isArray(models) || !models.length) return;
  const updates = writeCooldownFallback(models, why, Math.ceil(Number(seconds) || 60));
  syncCooldownAsync(updates);
}

export function freeAccountCapped(model, type, message) {
  return isOpencodeFreeModel(model) &&
    (type === "provider.free-limit" || type === "provider.go-active" ||
      /free usage limit|FreeLimitGoActiveError|OpenCode Go is active|free (?:tier|messages?) (?:quota |limit )?(?:reached|exhausted|exceeded)/i.test(message));
}

export const BIG_INPUT_CHARS = 60_000;
export const BIG_INPUT_AVOID = new Set(["opencode/flint-40b-free", "opencode/flint-v1.1-free"]);
export const BIG_INPUT_CONTEXT = 1_000_000;
export function bigInputModel(current, userChars, chain, cooling = new Set(), meta = {}, activeTokens = 0, opts = {}) {
  if (!current || !Array.isArray(chain) || !chain.length) return null;
  const requireVision = typeof opts === "boolean" ? opts : Boolean(opts?.requireVision);
  const configDir = (opts && typeof opts === "object" && opts.configDir) || getDir();
  const provider = current.split("/")[0];
  const visionOk = (m) => !requireVision || checkVisionModel(m, configDir);
  if (BIG_INPUT_AVOID.has(current)) {
    if (userChars < BIG_INPUT_CHARS && !(activeTokens > 0)) return null;
    const sameProvBig = chain.find((m) => m !== current && !BIG_INPUT_AVOID.has(m) && m.startsWith(`${provider}/`) && !cooling.has(m)
      && visionOk(m) && Number(meta[m]?.context || 0) >= BIG_INPUT_CONTEXT);
    if (sameProvBig) return sameProvBig;
    if (!(activeTokens > 0)) return null;
  }
  const neededTokens = Math.max(Number(activeTokens) || 0, userChars >= BIG_INPUT_CHARS ? Math.ceil(userChars / 3.2) : 0);
  if (neededTokens <= 0) return null;
  const curWindow = modelContextWindow(current, meta, configDir);
  if (curWindow * 0.70 >= neededTokens) return null;
  const usable = chain.filter((m) => m !== current && !BIG_INPUT_AVOID.has(m) && !cooling.has(m)
    && visionOk(m) && modelContextWindow(m, meta, configDir) > curWindow);
  if (!usable.length) return null;
  const sameProv = usable.filter((m) => m.startsWith(`${provider}/`));
  return pickWindowAwareCandidate(sameProv.length ? sameProv : usable, { activeTokens: neededTokens, meta, configDir, requireVision });
}

export const STALL_MS = Number(process.env.OPENCODE_STALL_MS) || 120_000;
export const PROGRESS = /"((?:reasoning_)?content|reasoning|text|thinking|partial_json|arguments|delta_text|delta|output_text|thoughtSignature|signature|finish_reason|finishReason|stop_reason|done_reason|response)"\s*:\s*"(?!")|"(?:thought|done)"\s*:\s*true\b|"(?:tool_calls|functionCall|function_call|usageMetadata|usage)"\s*:\s*(?:\[\s*\{|\{\s*")|"type"\s*:\s*"(?:message_stop|message_delta|content_block_(?:start|delta)|(?:thinking|text|input_json|signature)_delta|response\.(?:output_text|reasoning|function_call|output_item|completed|in_progress)[^"]*)"|\[DONE\]/;

const STREAM_ENVELOPE_KEYS = new Set([
  "id", "object", "created", "created_at", "timestamp", "model", "modelVersion",
  "responseId", "interactionId", "system_fingerprint", "service_tier", "provider",
  "index", "output_index", "content_index", "sequence_number", "role", "logprobs",
  "obfuscation", "ping", "keepalive", "keep_alive", "keep-alive", "heartbeat",
]);
const STREAM_PING_TYPE_RE = /^(?:[\w.-]+\.)?(?:ping|keep[-_]?alive|heartbeat|noop)$/i;

function hasMeaningfulStreamPayload(node, parentKey = "", depth = 0) {
  if (node === null || node === undefined || depth > 12) return false;
  if (typeof node === "string") return node.length > 0;
  if (typeof node === "number") return Number.isFinite(node);
  if (typeof node === "boolean") {
    if (parentKey === "done") return node === true;
    return node === true;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      if (hasMeaningfulStreamPayload(item, parentKey, depth + 1)) return true;
    }
    return false;
  }
  if (typeof node === "object") {
    if (depth === 0 && STREAM_PING_TYPE_RE.test(String(node.type || node.event || ""))) {
      return false;
    }
    for (const [k, v] of Object.entries(node)) {
      if (STREAM_ENVELOPE_KEYS.has(k)) continue;
      if (k === "done" && v === false) continue;
      if (k === "type" && typeof v === "string" && /(?:^|[._-])delta$/i.test(v)) continue;
      if (hasMeaningfulStreamPayload(v, k, depth + 1)) return true;
    }
    return false;
  }
  return false;
}

/** Protocol-agnostic streaming progress detector supporting OpenAI Chat, OpenAI Responses API,
 *  Anthropic Messages, Google Gemini / Google AI Plan, Ollama NDJSON, and any future SSE JSON
 *  provider carrying non-empty payload fields while ignoring pure SSE keepalives / empty frames. */
export function isStreamProgress(chunkText) {
  const text = String(chunkText || "");
  if (!text) return false;
  let sawPingEvent = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      sawPingEvent = false;
      continue;
    }
    if (line.startsWith(":")) continue;
    if (/^event\s*:/i.test(line)) {
      const evName = line.slice(line.indexOf(":") + 1).trim();
      sawPingEvent = STREAM_PING_TYPE_RE.test(evName);
      continue;
    }
    if (/^(?:id|retry)\s*:/i.test(line)) continue;
    const isSseData = /^data\s*:/i.test(line);
    if (sawPingEvent && isSseData) continue;
    const payload = isSseData ? line.slice(line.indexOf(":") + 1).trim() : line;
    if (!payload) continue;
    if (payload === "[DONE]") return true;
    if (payload.startsWith("{") || payload.startsWith("[")) {
      try {
        const parsed = JSON.parse(payload);
        if (hasMeaningfulStreamPayload(parsed)) return true;
        continue;
      } catch {
        if (PROGRESS.test(payload)) return true;
        continue;
      }
    }
    if (PROGRESS.test(payload)) return true;
  }
  return false;
}

export function watchStream(body, { stallMs = STALL_MS, onStall = () => {}, isProgress = isStreamProgress, now = () => Date.now(), tickMs = 5000, signal = null } = {}) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const useCarry = isProgress === isStreamProgress;
  let last = now(), timer = null, finished = false, carry = "";
  let onAbort = null;
  const cleanup = () => {
    finished = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (signal && onAbort) {
      signal.removeEventListener?.("abort", onAbort);
      onAbort = null;
    }
  };
  return new ReadableStream({
    start(controller) {
      if (signal) {
        if (signal.aborted) {
          cleanup();
          reader.cancel(signal.reason).catch(() => {});
          try { controller.error(signal.reason || new Error("stream aborted")); } catch {}
          return;
        }
        onAbort = () => {
          if (finished) return;
          cleanup();
          reader.cancel(signal.reason).catch(() => {});
          try { controller.error(signal.reason || new Error("stream aborted")); } catch {}
        };
        signal.addEventListener?.("abort", onAbort, { once: true });
      }
      const check = () => {
        if (finished) return;
        const elapsed = now() - last;
        if (elapsed >= stallMs) {
          cleanup();
          onStall(elapsed);
          reader.cancel().catch(() => {});
          try {
            controller.error(new Error(`stream idle timeout: no output for ${Math.round(elapsed / 1000)} s`));
          } catch {}
          return;
        }
        timer = setTimeout(check, tickMs);
        timer?.unref?.();
      };
      timer = setTimeout(check, tickMs);
      timer?.unref?.();
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (finished) return;
        if (done) {
          const tail = decoder.decode();
          if (tail || carry) {
            const finalChunk = useCarry ? carry + tail : tail;
            if (finalChunk && isProgress(finalChunk)) last = now();
            carry = "";
          }
          cleanup();
          try { controller.close(); } catch {}
          return;
        }
        const decoded = decoder.decode(value, { stream: true });
        if (!useCarry) {
          if (isProgress(decoded)) last = now();
        } else if (decoded) {
          const combined = carry + decoded;
          // Split at last blank-line SSE event boundary when `event:` headers are present,
          // else at last newline so split `event: ping\ndata: ...` frames stay paired.
          let cut = -1;
          const crlfBlank = combined.lastIndexOf("\r\n\r\n");
          const lfBlank = combined.lastIndexOf("\n\n");
          if (crlfBlank >= 0 || lfBlank >= 0) {
            cut = crlfBlank > lfBlank ? crlfBlank + 4 : lfBlank + 2;
          } else {
            const nl = combined.lastIndexOf("\n");
            if (nl >= 0 && !/(?:^|\n)\s*event\s*:[^\n]*$/i.test(combined.slice(0, nl))) {
              cut = nl + 1;
            }
          }
          if (cut > 0) {
            if (isStreamProgress(combined.slice(0, cut))) last = now();
            const rem = combined.slice(cut);
            carry = rem.length <= 16384 ? rem : rem.slice(0, 256) + rem.slice(-16128);
          } else {
            if (isStreamProgress(combined)) last = now();
            carry = combined.length <= 16384 ? combined : combined.slice(0, 256) + combined.slice(-16128);
          }
        }
        controller.enqueue(value);
      } catch (e) {
        if (!finished) {
          cleanup();
          try { controller.error(e); } catch {}
        }
      }
    },
    cancel(reason) { cleanup(); return reader.cancel(reason); },
  });
}

async function getSessionInfo(api, sessionID) {
  if (typeof api.session?.get !== "function") return null;
  try {
    const s = await api.session.get({ sessionID });
    if (s) return s;
  } catch {
    try { return await api.session.get(sessionID); } catch {}
  }
  return null;
}

function stepContextTokens(m) {
  if (!m || typeof m !== "object") return 0;
  const pos = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const t = m.tokens || m.usage;
  if (t && typeof t === "object") {
    const input = pos(t.input ?? t.prompt_tokens ?? t.input_tokens);
    const cacheRead = pos(t.cache?.read ?? t.cache_read ?? t.cacheRead ?? t.cache_read_input_tokens);
    const cacheWrite = pos(t.cache?.write ?? t.cache_write ?? t.cacheWrite ?? t.cache_creation_input_tokens);
    const output = pos(t.output ?? t.completion_tokens ?? t.output_tokens);
    const total = input + cacheRead + cacheWrite + output;
    if (total > 0) return total;
    const fallbackTotal = pos(t.total ?? t.total_tokens);
    if (fallbackTotal > 0) return fallbackTotal;
  }
  const flatIn = pos(m.tokens_input ?? m.tokensInput);
  const flatCacheR = pos(m.tokens_cache_read ?? m.tokensCacheRead);
  const flatCacheW = pos(m.tokens_cache_write ?? m.tokensCacheWrite);
  const flatOut = pos(m.tokens_output ?? m.tokensOutput);
  return flatIn + flatCacheR + flatCacheW + flatOut;
}

function isCompactionBoundary(m) {
  if (!m || typeof m !== "object") return false;
  if (m.type === "compaction") {
    return m.status !== "failed" && m.status !== "error" && !m.error;
  }
  if (m.compacted === true || m.isCompaction === true || m.metadata?.compaction === true) return true;
  if (m.type === "user" || m.role === "user") {
    const txt = typeof m.text === "string"
      ? m.text
      : typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content)
          ? m.content.map((p) => (typeof p?.text === "string" ? p.text : "")).join("\n")
          : "";
    if (/<\/?conversation-checkpoint>/i.test(txt) || /\[The conversation was compacted/i.test(txt)) {
      return true;
    }
  }
  return false;
}

function safeJsonLength(val) {
  if (!val) return 0;
  if (typeof val === "string") return val.length;
  try {
    return (JSON.stringify(val) || "").length;
  } catch {
    return 0;
  }
}

function estimateMessageChars(m) {
  if (!m || typeof m !== "object") return 0;
  if (m.type === "idle" || m.type === "model-switched") return 0;
  let chars = 0;
  if (typeof m.summary === "string") chars += m.summary.length;
  if (typeof m.text === "string") chars += m.text.length;
  if (typeof m.content === "string") chars += m.content.length;
  else if (Array.isArray(m.content)) {
    for (const p of m.content) {
      if (!p || typeof p !== "object") continue;
      if (typeof p.text === "string") chars += p.text.length;
      else if (typeof p.result?.value === "string") chars += p.result.value.length;
      else if (typeof p.result === "string") chars += p.result.length;
      if (p.input) chars += safeJsonLength(p.input);
      if (p.state && typeof p.state === "object") {
        if (p.state.input && !p.input) chars += safeJsonLength(p.state.input);
        if (typeof p.state.output === "string") chars += p.state.output.length;
        else if (Array.isArray(p.state.content)) {
          for (const sp of p.state.content) {
            if (typeof sp?.text === "string") chars += sp.text.length;
          }
        }
      }
    }
  }
  return chars;
}

function computeActiveContextTokens(messages, session = null) {
  const msgs = Array.isArray(messages) ? messages : [];
  let compactIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (isCompactionBoundary(msgs[i])) {
      compactIdx = i;
      break;
    }
  }

  const startIdx = compactIdx >= 0 ? compactIdx + 1 : 0;
  let lastMeasuredIdx = -1;
  let lastMeasuredTokens = 0;
  let totalAssistantCount = 0;

  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m?.type === "assistant" || m?.role === "assistant") totalAssistantCount++;
    if (i < startIdx) continue;
    if (m?.type !== "assistant" && m?.role !== "assistant") continue;
    if (m?.finish === "error" || m?.status === "failed") continue;
    const tok = stepContextTokens(m);
    if (tok > 0) {
      lastMeasuredIdx = i;
      lastMeasuredTokens = tok;
    }
  }

  if (lastMeasuredIdx >= 0) {
    let trailingChars = 0;
    for (let i = lastMeasuredIdx + 1; i < msgs.length; i++) {
      const m = msgs[i];
      if ((m?.type === "assistant" || m?.role === "assistant") && (m?.finish === "error" || !stepContextTokens(m))) continue;
      trailingChars += estimateMessageChars(m);
    }
    const trailingExtra = trailingChars > 16_000 ? Math.ceil(trailingChars / 4) : 0;
    return lastMeasuredTokens + trailingExtra;
  }

  if (compactIdx >= 0) {
    const compMsg = msgs[compactIdx];
    const summaryTokens = Number(compMsg?.tokens?.output ?? compMsg?.usage?.output_tokens ?? compMsg?.usage?.completion_tokens ?? 0) ||
      Math.ceil(estimateMessageChars(compMsg) / 4);
    let postChars = 0;
    for (let i = compactIdx + 1; i < msgs.length; i++) postChars += estimateMessageChars(msgs[i]);
    const keepID = compMsg?.metadata?.keepID;
    let keptChars = 0;
    if (keepID) {
      const keepIdx = msgs.findIndex((x) => x?.id === keepID);
      if (keepIdx >= 0 && keepIdx < compactIdx) {
        for (let i = keepIdx; i < compactIdx; i++) keptChars += estimateMessageChars(msgs[i]);
      }
    }
    return summaryTokens + Math.ceil((postChars + keptChars) / 4);
  }

  let rawChars = 0;
  for (const m of msgs) rawChars += estimateMessageChars(m);
  const estimated = Math.ceil(rawChars / 4);

  if (session && totalAssistantCount <= 1) {
    const sessIn = Number(session?.tokens?.input ?? session?.tokens_input ?? session?.tokensInput ?? 0) || 0;
    const sessCache = Number(session?.tokens?.cache?.read ?? session?.tokens_cache_read ?? 0) || 0;
    if (sessIn + sessCache > 0) return Math.max(estimated, sessIn + sessCache);
  }
  return estimated;
}

/** Measures the current active context window usage (never lifetime cumulative historical tokens).
 *  Supports synchronous `sessionTokens(messages, session?)` / `sessionTokens({ messages, session })`
 *  AND async `await sessionTokens(api, sessionID)`. */
export function sessionTokens(source, second = null) {
  if (!source) return 0;
  if (Array.isArray(source)) {
    return computeActiveContextTokens(source, second);
  }
  if (typeof source === "object" && Array.isArray(source.messages)) {
    return computeActiveContextTokens(source.messages, source.session ?? second);
  }
  if (typeof source === "object" && (source.session || typeof source.context === "function" || typeof source.get === "function")) {
    const api = source.session ? source : { session: source };
    const sessionID = second;
    return (async () => {
      let msgs = [];
      if (typeof api.session?.context === "function") {
        try { msgs = (await api.session.context({ sessionID })) || []; } catch {}
      }
      const session = await getSessionInfo(api, sessionID);
      return computeActiveContextTokens(msgs, session);
    })();
  }
  return 0;
}

// ---------------------------------------------------------------- 3-stage failover cliff waterfall

const CLIFF_SECRET_PATTERNS = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "<redacted:PRIVATE_KEY>"],
  [/\b(?:sk-proj-|sk-ant-|sk-)[A-Za-z0-9_-]{16,}\b/g, "<redacted:API_KEY>"],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "<redacted:GH_TOKEN>"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "<redacted:AWS_KEY>"],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, "<redacted:GOOGLE_KEY>"],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}\b/gi, "$1<redacted:BEARER>"],
  [/\b((?:[A-Z0-9_]*(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN|SECRET_KEY|CLIENT_SECRET|PRIVATE_KEY|PASSWORD|PASSWD|TOKEN|SECRET))\s*[=:]\s*['"]?)([^\s'",;]{8,})(['"]?)/gi, "$1<redacted:SECRET>$3"],
];

const CLIFF_SECRET_ENV_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|CREDENTIALS?)$/i;

function collectCliffEnvSecrets(configDir = getDir()) {
  const found = new Map();
  const add = (name, value) => {
    const v = String(value || "");
    if (v.length < 12 || /^(true|false|\d+)$/i.test(v) || v.startsWith("/") || v.startsWith("~") || /^https?:\/\//.test(v)) return;
    if (!found.has(v)) found.set(v, name);
  };
  try {
    const envPath = path.join(configDir, "free-models.env");
    if (fs.existsSync(envPath)) {
      for (const line of fs.readFileSync(envPath, "utf-8").split("\n")) {
        const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
        if (!m) continue;
        let v = m[2].trim();
        if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
        else v = v.replace(/\s+#.*$/, "");
        add(m[1], v);
      }
    }
  } catch {}
  for (const [k, v] of Object.entries(process.env || {})) {
    if (CLIFF_SECRET_ENV_NAME.test(k)) add(k, v);
  }
  return [...found.entries()].sort((a, b) => b[0].length - a[0].length);
}

function scrubCliffSecrets(text, extraSecrets = [], configDir = getDir()) {
  let out = String(text || "");
  if (!out) return out;
  const envSecrets = collectCliffEnvSecrets(configDir);
  const merged = [...(Array.isArray(extraSecrets) ? extraSecrets : []), ...envSecrets];
  for (const entry of merged) {
    const [value, name] = Array.isArray(entry) ? entry : [entry, "SECRET"];
    if (!value || typeof value !== "string" || value.length < 8 || !out.includes(value)) continue;
    out = out.split(value).join(`<redacted:${name || "SECRET"}>`);
  }
  for (const [re, repl] of CLIFF_SECRET_PATTERNS) {
    out = out.replace(re, repl);
  }
  return out;
}

const clipStr = (s, n) => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length <= n ? t : t.slice(0, Math.max(0, n - 1)) + "…";
};

function isReasoningPart(p) {
  if (!p || typeof p !== "object") return false;
  return p.type === "reasoning" || p.type === "thinking" || p.type === "thought" || p.thought === true;
}

function stripReasoningKeys(obj) {
  if (!obj || typeof obj !== "object") return obj;
  const out = { ...obj };
  delete out.reasoning;
  delete out.reasoning_content;
  delete out.thoughtSignature;
  delete out.thought_signature;
  delete out.signature;
  return out;
}

function toolTargetFromInput(input) {
  if (!input || typeof input !== "object") return "";
  const raw = input.path || input.filePath || input.file_path || input.target ||
    input.command || input.cmd || input.pattern || input.query || input.url || "";
  return clipStr(raw, 60);
}

function payloadChars(messages) {
  let total = 0;
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== "object") continue;
    total += estimateMessageChars(m);
    if (typeof m.reasoning === "string") total += m.reasoning.length;
    if (typeof m.reasoning_content === "string") total += m.reasoning_content.length;
    if (Array.isArray(m.content)) {
      for (const p of m.content) {
        if (!p || typeof p !== "object") continue;
        if (typeof p.reasoning === "string") total += p.reasoning.length;
        if (typeof p.thinking === "string") total += p.thinking.length;
        if (typeof p.thoughtSignature === "string") total += p.thoughtSignature.length;
        if (typeof p.thought_signature === "string") total += p.thought_signature.length;
        if (Array.isArray(p.result?.value)) total += safeJsonLength(p.result.value);
        else if (p.result && typeof p.result === "object" && typeof p.result.value !== "string") {
          total += safeJsonLength(p.result);
        }
        if (typeof p.output === "string") total += p.output.length;
      }
    }
  }
  return total;
}

function extractCleanRoomFacts(messages) {
  const modified = [];
  const inspected = [];
  const commands = [];
  const deadEndCounts = new Map();
  const callMap = new Map();
  const turns = [];

  const pushUniq = (arr, v, max) => {
    if (!v) return;
    const i = arr.indexOf(v);
    if (i >= 0) arr.splice(i, 1);
    arr.push(v);
    if (arr.length > max) arr.shift();
  };

  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== "object") continue;
    const role = m.role || m.type;
    const rawText = typeof m.text === "string"
      ? m.text
      : typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content)
          ? m.content.filter((p) => p?.type === "text" && typeof p.text === "string").map((p) => p.text).join("\n")
          : "";
    if ((role === "user" || role === "assistant") && rawText.trim()) {
      turns.push({ role, text: rawText.trim() });
    }
    if (!Array.isArray(m.content)) continue;
    for (const p of m.content) {
      if (!p || typeof p !== "object") continue;
      if (role === "assistant" && (p.type === "tool" || p.type === "tool-call")) {
        const name = String(p.name || p.tool || "").toLowerCase();
        const inp = p.input || p.args || p.state?.input || {};
        if (p.id) callMap.set(p.id, { name, target: toolTargetFromInput(inp) });
        const fp = inp.path || inp.filePath || inp.file_path || inp.target || "";
        if (fp && typeof fp === "string") {
          if (/^(write|edit|patch|multiedit|apply_patch|hashline_edit|create|delete)/.test(name)) {
            pushUniq(modified, fp, 12);
          } else if (/^(read|hashline_read)/.test(name)) {
            pushUniq(inspected, fp, 10);
          }
        }
        if (/^(shell|bash|run_command|execute)$/.test(name)) {
          const cmd = inp.command || inp.cmd || inp.code || "";
          if (cmd && typeof cmd === "string") {
            const exit = p.state?.metadata?.exit ?? p.state?.exit;
            pushUniq(commands, `${clipStr(cmd, 100)}${exit !== undefined ? ` [exit ${exit}]` : ""}`, 8);
          }
        }
      } else if (role === "tool" && p.type === "tool-result" && p.id) {
        const call = callMap.get(p.id);
        if (!call) continue;
        const exit = p.state?.metadata?.exit ?? p.state?.exit ?? p.metadata?.exit;
        const val = typeof p.result?.value === "string" ? p.result.value : "";
        const failed = p.isError || p.error || p.result?.type === "error" || p.result?.type === "error-text" ||
          (typeof exit === "number" && exit !== 0) ||
          /\b(?:exit(?:ed with)? code [1-9]\d*|command not found|Traceback \(most recent call last\)|### Error)\b/.test(val.slice(0, 1000));
        if (failed) {
          const key = `${call.name}:${call.target || call.name}`;
          const prev = deadEndCounts.get(key) || { label: `${call.name}(${call.target || call.name})`, count: 0 };
          deadEndCounts.set(key, { label: prev.label, count: prev.count + 1 });
        }
      }
    }
  }

  const deadEnds = [...deadEndCounts.values()]
    .filter((d) => d.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6)
    .map((d) => `${d.label} (failed ${d.count}x)`);

  // Keep last 2 user/assistant exchanges (up to 4 turn messages)
  const recentTurns = [];
  let userSeen = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    recentTurns.unshift(turns[i]);
    if (turns[i].role === "user") {
      userSeen++;
      if (userSeen >= 2) break;
    }
    if (recentTurns.length >= 4) break;
  }

  return { modified, inspected, commands, deadEnds, recentTurns };
}

/** 3-stage deterministic failover cliff waterfall (0 LLM calls):
 *  - Stage 0: activeTokens <= targetSafeBudget -> dispatch untouched
 *  - Stage 1: <5ms strip reasoning/thoughtSignature + mask tool outputs older than last 2 turns -> masked
 *  - Stage 2: Emergency zero-LLM clean-room reset with zenith.handoff.v2 YAML header (<6k tokens) -> clean_room */
export function prepareFailoverPayload(
  messages,
  {
    activeTokens = 0,
    targetModel = "",
    targetWindow = DEFAULT_CONTEXT,
    maxOutputReserve = 16000,
    prevModel = "",
    gitSummary = "",
    secrets = [],
  } = {}
) {
  const msgs = Array.isArray(messages) ? messages : [];
  const resolvedWindow = Number(targetWindow) > 0 ? Number(targetWindow) : modelContextWindow(targetModel);
  const targetSafeBudget = Math.max(4000, Math.floor(0.75 * resolvedWindow) - maxOutputReserve);
  const initialTokens = Number(activeTokens) > 0 ? Number(activeTokens) : Math.ceil(payloadChars(msgs) / 3.2);

  // Stage 0: Fits within safe budget
  if (initialTokens <= targetSafeBudget) {
    return { stage: 0, action: "dispatch", messages: msgs, targetSafeBudget, estimatedTokens: initialTokens };
  }

  // Stage 1: <5ms deterministic compression (strip reasoning/thoughtSignature + mask tool outputs older than last 2 turns)
  const userIndices = [];
  const callLookup = new Map();
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (!m || typeof m !== "object") continue;
    const role = m.role || m.type;
    if (role === "user") userIndices.push(i);
    if (Array.isArray(m.content)) {
      for (const p of m.content) {
        if (p && (p.type === "tool-call" || p.type === "tool") && p.id) {
          callLookup.set(p.id, {
            name: String(p.name || p.tool || "tool"),
            target: toolTargetFromInput(p.input || p.args || p.state?.input || {}),
          });
        }
      }
    }
  }
  const keepFromIdx = userIndices.length >= 2
    ? userIndices[userIndices.length - 2]
    : Math.max(0, msgs.length - 4);

  const compressed = msgs.map((m, idx) => {
    if (!m || typeof m !== "object") return m;
    const role = m.role || m.type;
    const isOld = idx < keepFromIdx;
    const base = stripReasoningKeys(m);

    if (isOld && role === "tool" && typeof base.content === "string") {
      const bytes = Buffer.byteLength(base.content, "utf8");
      const toolName = String(base.name || base.tool || "tool");
      return { ...base, content: `[omitted: ${toolName}() ${bytes}B]` };
    }

    if (Array.isArray(base.content)) {
      const newParts = [];
      for (const part of base.content) {
        if (!part || typeof part !== "object") continue;
        if (isReasoningPart(part)) continue;
        const cleanPart = stripReasoningKeys(part);

        if (isOld && role === "tool" && cleanPart.type === "tool-result") {
          const info = (cleanPart.id && callLookup.get(cleanPart.id)) || {
            name: String(cleanPart.name || cleanPart.tool || "tool"),
            target: "",
          };
          const rawVal = typeof cleanPart.result?.value === "string"
            ? cleanPart.result.value
            : typeof cleanPart.result === "string"
              ? cleanPart.result
              : typeof cleanPart.content === "string"
                ? cleanPart.content
                : JSON.stringify(cleanPart.result ?? cleanPart.output ?? "");
          const bytes = Buffer.byteLength(rawVal || "", "utf8");
          const stub = `[omitted: ${info.name}(${info.target}) ${bytes}B]`;
          if (cleanPart.result && typeof cleanPart.result === "object") {
            newParts.push({ ...cleanPart, result: { ...cleanPart.result, type: "text", value: stub } });
          } else {
            newParts.push({ ...cleanPart, result: stub });
          }
          continue;
        }

        if (isOld && cleanPart.type === "tool" && cleanPart.state && typeof cleanPart.state === "object") {
          const rawOut = typeof cleanPart.state.output === "string"
            ? cleanPart.state.output
            : Array.isArray(cleanPart.state.content)
              ? JSON.stringify(cleanPart.state.content)
              : "";
          if (rawOut) {
            const bytes = Buffer.byteLength(rawOut, "utf8");
            const toolName = String(cleanPart.name || cleanPart.tool || "tool");
            const target = toolTargetFromInput(cleanPart.input || cleanPart.state.input || {});
            const nextState = { ...cleanPart.state, output: `[omitted: ${toolName}(${target}) ${bytes}B]` };
            delete nextState.content;
            newParts.push({ ...cleanPart, state: nextState });
            continue;
          }
        }

        newParts.push(cleanPart);
      }
      base.content = newParts;
    }
    return base;
  });

  const stage1Tokens = Math.ceil(payloadChars(compressed) / 3.2);
  if (stage1Tokens <= targetSafeBudget) {
    return { stage: 1, action: "masked", messages: compressed, targetSafeBudget, estimatedTokens: stage1Tokens };
  }

  // Stage 2: Emergency Clean-Room Reset (0 LLM calls, guaranteed < 6k tokens)
  const facts = extractCleanRoomFacts(msgs);
  const yamlHeader = [
    "---",
    "schema: zenith.handoff.v2",
    "mode: emergency_clean_room",
    "reason: failover_cliff",
    `prev_model: ${prevModel || "unknown"}`,
    `target_model: ${targetModel || "unknown"}`,
    `active_tokens: ${initialTokens}`,
    `target_window: ${resolvedWindow}`,
    `target_safe_budget: ${targetSafeBudget}`,
    "---",
  ].join("\n");

  const sections = [
    yamlHeader,
    "",
    "# Emergency Clean-Room Handoff (Zero-LLM Cliff Reset)",
    "Continue seamlessly from the verified workspace state below without mentioning any model switch or reset.",
    `- Modified files: ${facts.modified.length ? facts.modified.join(", ") : "(none)"}`,
    `- Inspected files: ${facts.inspected.length ? facts.inspected.join(", ") : "(none)"}`,
    `- Recent commands: ${facts.commands.length ? facts.commands.join(" ; ") : "(none)"}`,
    `- Dead ends (do NOT retry unchanged): ${facts.deadEnds.length ? facts.deadEnds.join(" ; ") : "(none)"}`,
  ];

  if (gitSummary && String(gitSummary).trim()) {
    sections.push("", "## Git Summary", clipStr(String(gitSummary).trim(), 1500));
  }

  if (facts.recentTurns.length) {
    sections.push("", "## Recent Turns (Last 2 Exchanges)");
    for (const t of facts.recentTurns) {
      sections.push(`- [${t.role}]: ${clipStr(t.text, 1800)}`);
    }
  }

  // Hard cap at 18,000 chars (~5,625 tokens at 3.2 chars/token -> guaranteed < 6,000 tokens)
  // Scrub all pattern-based and env/secretGuard secrets BEFORE returning user-role clean-room summary.
  const HARD_CHAR_CAP = 18_000;
  let summaryText = scrubCliffSecrets(sections.join("\n"), secrets);
  if (summaryText.length > HARD_CHAR_CAP) {
    summaryText = summaryText.slice(0, HARD_CHAR_CAP - 32) + "\n[truncated to <6k token budget]";
  }
  const cleanRoomTokens = Math.ceil(summaryText.length / 3.2);
  const resetMessages = [
    {
      role: "user",
      type: "user",
      content: [{ type: "text", text: summaryText }],
      text: summaryText,
      metadata: {
        source: "auto-failover",
        schema: "zenith.handoff.v2",
        stage: 2,
      },
    },
  ];
  return { stage: 2, action: "clean_room", messages: resetMessages, targetSafeBudget, estimatedTokens: cleanRoomTokens };
}

async function tryAutoCompact(api, sessionID, {
  messages = null,
  activeTokens = 0,
  targetWindow = DEFAULT_CONTEXT,
  hardOverflow = false,
  reason = "pre-switch",
} = {}) {
  if (!sessionID || typeof api.session?.compact !== "function") {
    return { compacted: false, blocked: false };
  }
  const turnCount = Array.isArray(messages)
    ? messages.filter((m) => m?.role === "user" || m?.type === "user").length
    : null;
  if (!mayCompact(sessionID, {
    now: Date.now(),
    turns: turnCount,
    activeTokens: Number(activeTokens) > 0 ? Number(activeTokens) : null,
    targetWindow,
    hardOverflow,
  })) {
    log(`${sessionID} auto-compaction blocked by circuit breaker (${reason})`);
    return { compacted: false, blocked: true };
  }
  try {
    await api.session.compact({ sessionID });
    if (typeof api.session?.context === "function") {
      try {
        const afterMsgs = (await api.session.context({ sessionID })) || [];
        const afterTokens = computeActiveContextTokens(afterMsgs, await getSessionInfo(api, sessionID));
        const afterTurns = afterMsgs.filter((m) => m?.role === "user" || m?.type === "user").length;
        recordCompactionOutcome(sessionID, { tokensAfter: afterTokens, targetWindow, turns: afterTurns });
      } catch {}
    }
    return { compacted: true, blocked: false };
  } catch (e) {
    log(`compaction failed (${reason}): ${e.message}`);
    return { compacted: false, blocked: false, error: e };
  }
}

function stripDottedParamPath(root, segments, idx = 0) {
  if (!root || typeof root !== "object" || Array.isArray(root) || idx >= segments.length) return false;
  const seg = segments[idx];
  if (!seg || seg === "__proto__" || seg === "constructor" || seg === "prototype") return false;
  const variants = expandAliases([seg]);
  let changed = false;
  if (idx === segments.length - 1) {
    for (const k of Object.keys(root)) {
      if (variants.has(k) && !(idx === 0 && isProtectedWireKey(k))) {
        delete root[k];
        changed = true;
      }
    }
    return changed;
  }
  for (const k of Object.keys(root)) {
    if (!variants.has(k)) continue;
    const child = root[k];
    if (child && typeof child === "object" && !Array.isArray(child)) {
      if (stripDottedParamPath(child, segments, idx + 1)) changed = true;
    }
  }
  return changed;
}

function stripUnsupportedRequestParams(parsed, unsupportedParams) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !Array.isArray(unsupportedParams) || !unsupportedParams.length) {
    return false;
  }
  const flatParams = [];
  const dottedPaths = [];
  for (const p of unsupportedParams) {
    if (typeof p !== "string" || !p.trim()) continue;
    const clean = p.trim();
    if (clean.includes(".")) {
      const segs = clean.split(".").filter(Boolean);
      if (segs.length >= 2) dottedPaths.push(segs);
    } else {
      flatParams.push(clean);
    }
  }
  let changed = false;
  if (flatParams.length) {
    const blocked = expandAliases(flatParams);
    for (const k of Object.keys(parsed)) {
      if (!isProtectedWireKey(k) && blocked.has(k)) {
        delete parsed[k];
        changed = true;
      }
    }
    if (parsed.generationConfig && typeof parsed.generationConfig === "object" && !Array.isArray(parsed.generationConfig)) {
      for (const k of Object.keys(parsed.generationConfig)) {
        if (!isProtectedWireKey(k) && blocked.has(k)) {
          delete parsed.generationConfig[k];
          changed = true;
        }
      }
    }
  }
  for (const segs of dottedPaths) {
    if (stripDottedParamPath(parsed, segs, 0)) changed = true;
  }
  return changed;
}

export default {
  id: "auto-failover",
  async setup(api) {
    if (!api.session || !api.session.hook) {
      log("api.session.hook unavailable in this build — failover disabled");
      return;
    }

    const controller = new AbortController();
    const shared = getSharedFailoverState(getDir());
    const reserveSwitch = createSwitchBudget(shared.switchBudgetTurns);
    const paidReturn = shared.paidReturn; // sessionID -> { preferred, at }
    const recentSwitch = shared.recentSwitch; // sessionID -> { from, to, at, turn, stuckCount }
    const sameModelRetries = shared.sameModelRetries; // `${sessionID}:${model}` -> { count, paramCount, at }
    const sessionModels = shared.sessionModels; // sessionID -> last resolved "provider/model"
    const freshStep = new Set(); // sessionID currently on first step of turn
    const seenSteps = new Set(); // sessionIDs that have observed experimental.step
    const handledIdleErrors = shared.handledIdleErrors; // `${sessionID}:${errorKey}` shared across instances
    const pendingCliffPayload = shared.pendingCliffPayload; // sessionID -> { targetModel, ... }
    const pendingVisionGuard = shared.pendingVisionGuard; // sessionID -> { model, at }
    const ttfbPendingByReq = new WeakMap(); // Request -> { clearTimer, dispose, url, sessionID }
    const ttfbPendingBySession = new Map(); // sessionID -> Set<entry>
    const ttfbActiveEntries = new Set(); // active pre-header entries for clean teardown

    const clearTtfbForSession = (sessionID) => {
      if (!sessionID) return;
      const set = ttfbPendingBySession.get(sessionID);
      if (!set || !set.size) return;
      for (const entry of [...set]) {
        entry.dispose();
      }
    };

    const clearTtfbForResponse = (ev) => {
      const byReq = ev?.request ? ttfbPendingByReq.get(ev.request) : null;
      if (byReq) {
        byReq.clearTimer();
        ttfbPendingByReq.delete(ev.request);
        return;
      }
      if (ev?.sessionID) {
        const set = ttfbPendingBySession.get(ev.sessionID);
        if (set && set.size) {
          const entries = [...set];
          const targetUrl = ev.request?.url || "";
          const targetModel = parseModel(ev.model);
          const targetKind = ev.kind || "";
          let match = null;
          for (let i = entries.length - 1; i >= 0; i--) {
            const item = entries[i];
            if (targetKind && item.kind && item.kind !== targetKind) continue;
            if (targetModel && item.model && item.model !== targetModel) continue;
            if (!targetUrl || item.url === targetUrl) {
              match = item;
              break;
            }
          }
          if (!match && !targetKind && !targetModel) match = entries[entries.length - 1];
          if (match) match.clearTimer();
        }
      }
    };

    const recoverFailedSession = async (sessionID, errObj = null, preloadedMessages = null, eventMeta = null) => {
      if (sessionID) clearTtfbForSession(sessionID);
      if (process.env.OPENCODE_NO_FAILOVER === "1" || !sessionID) return false;
      const recoveryStartedAt = Date.now();
      // Acquire per-session in-flight recovery lock synchronously BEFORE any await so concurrent
      // folder instances receiving the same session.execution.failed event never race.
      const activeLock = shared.inFlightRecoveries.get(sessionID);
      if (activeLock && recoveryStartedAt - activeLock.startedAt < 60_000) {
        log(`${sessionID} skipping duplicate concurrent recovery (already in flight)`);
        return false;
      }
      const lockToken = { startedAt: recoveryStartedAt };
      capMap(shared.inFlightRecoveries, sessionID, lockToken);
      try {
        const messages = preloadedMessages ?? (await api.session.context?.({ sessionID }) || []);
        const meaningfulMsgs = (Array.isArray(messages) ? messages : []).filter(
          (m) => m && m.type !== "idle" && m.type !== "model-switched"
        );
        const evMsgId = eventMeta?.messageID || errObj?.messageID || null;
        const evModel = parseModel(eventMeta?.model || errObj?.model);

        const isExecMessage = (m) =>
          m?.type === "assistant" ||
          m?.role === "assistant" ||
          (m?.type === "compaction" && (
            m.finish === "error" ||
            m.status === "failed" ||
            m.status === "error" ||
            Boolean(m.error) ||
            Boolean(evMsgId && m.id && m.id === evMsgId)
          ));

        let lastExecIdx = -1;
        for (let i = meaningfulMsgs.length - 1; i >= 0; i--) {
          if (isExecMessage(meaningfulMsgs[i])) {
            lastExecIdx = i;
            break;
          }
        }
        const last = lastExecIdx >= 0 ? meaningfulMsgs[lastExecIdx] : null;
        const trailingMsgs = lastExecIdx >= 0 ? meaningfulMsgs.slice(lastExecIdx + 1) : [];
        const hasTrailingNonSyntheticUser = trailingMsgs.some(
          (m) => (m?.type === "user" || m?.role === "user") && !m.synthetic && m.metadata?.source !== "auto-failover"
        );
        const hasTrailingFailoverContinuation = trailingMsgs.some(
          (m) => m?.metadata?.source === "auto-failover" || (m?.synthetic && /Seamless continuation/i.test(String(m?.text || "")))
        );

        // Stale-event guard 0: a new real user turn arrived after the last assistant/compaction message.
        // Never let a delayed failure from Turn 1 hijack Turn 2 or inject a spurious continuation!
        if (hasTrailingNonSyntheticUser) {
          log(`${sessionID} ignoring stale execution.failed: a new user turn arrived after ${last?.id || "last assistant"}`);
          return false;
        }

        const lastIsError = Boolean(
          last && (
            last.finish === "error" ||
            last.status === "failed" ||
            last.status === "error" ||
            last.error ||
            (last.type === "compaction" && evMsgId && last.id === evMsgId)
          )
        );

        if (errObj && last) {
          // Stale-event guard 1: conversation tail already completed cleanly without error.
          if (trailingMsgs.length === 0 && !lastIsError) {
            log(`${sessionID} ignoring stale execution.failed: latest ${last.type || "assistant"} message ${last.id || ""} already completed (${last.finish || last.status || "ok"})`);
            return false;
          }
          // Stale-event guard 2: event references an older message ID no longer at the tail.
          if (evMsgId && last.id && evMsgId !== last.id) {
            log(`${sessionID} ignoring stale execution.failed for message ${evMsgId} (latest is ${last.id})`);
            return false;
          }
          // Stale-event guard 3: session already moved to a newer model than the failing event's model.
          const lastModel = parseModel(last.model);
          if (evModel && lastModel && evModel !== lastModel) {
            log(`${sessionID} ignoring stale execution.failed for ${evModel} (latest ${last.type || "assistant"} is on ${lastModel})`);
            return false;
          }
          // Stale-event guard 4: failed assistant/compaction step already has a trailing auto-failover continuation.
          if (lastIsError && hasTrailingFailoverContinuation) {
            const sameAsLastErr = errorsRoughlyMatch(errObj, last.error);
            const lastAlreadyHandled = Boolean(last.id && handledIdleErrors.has(`${sessionID}:${last.id}`));
            if (sameAsLastErr || lastAlreadyHandled) {
              log(`${sessionID} ignoring stale execution.failed: ${last.id || "last error"} already recovered with continuation`);
              return false;
            }
          }
          // Stale-event guard 5: event error no longer matches the latest assistant/compaction message's error.
          if (trailingMsgs.length === 0 && last.error && !errorsRoughlyMatch(errObj, last.error)) {
            log(`${sessionID} ignoring stale execution.failed: event error does not match latest assistant error`);
            return false;
          }
        }
        const curTurn = userTurnID(messages);
        const prevSw = recentSwitch.get(sessionID);
        if (evModel && prevSw && prevSw.from === evModel && recoveryStartedAt - prevSw.at < 15_000 &&
            (curTurn == null || prevSw.turn == null || curTurn === prevSw.turn)) {
          log(`${sessionID} ignoring stale execution.failed for already-switched model ${evModel}`);
          return false;
        }

        const error = errObj || last?.error;
        if (!error) return false;

        const errType = error.type || "";
        const status = Number(error.status) || 0;
        const errMsg = error.message || "";
        const errBody = typeof error.response?.body === "string" ? error.response.body : "";
        const errText = errBody ? `${errMsg}\n${errBody}` : errMsg;
        if (contentRejected(errType, errText, status)) return false;

        let resolvedIdleModel = (trailingMsgs.length === 0 ? parseModel(last?.model) : "") || evModel;
        let idleAgent = last?.agent || (last?.type === "compaction" ? "compaction" : "build");
        if (!resolvedIdleModel) {
          const info = await getSessionInfo(api, sessionID);
          resolvedIdleModel = parseModel(info?.model);
          if (info?.agent) idleAgent = info.agent;
        }

        const isGeoBlockedIdle = GEO_BLOCKED.test(errText);
        const isBlockedIdle = status === 403 || isGeoBlockedIdle || /abusive traffic|not available.*network|forbidden/i.test(errText);
        const isMissingKeyIdle = status === 401 && MISSING_KEY.test(errText);
        const isAuthErrorIdle = isMissingKeyIdle || status === 401 || errType === "provider.auth" || AUTH_ERROR_RE.test(errText);
        const isEmptyRespIdle = errType === "empty-response" || EMPTY_RESPONSE_RE.test(errText);
        const isNoRoute = errType === "provider.no-route" || status === 404 || MODEL_UNAVAILABLE.test(errText) ||
          /no compatible targets for chat/i.test(errText);

        const idleBadParams = (!isGeoBlockedIdle && !isBlockedIdle && !isAuthErrorIdle && !isNoRoute && !isEmptyRespIdle &&
          (status === 400 || status === 422 || /unknown (?:request )?(?:parameter|field|argument|option|property|name)|unrecognized request argument|extra (?:inputs|fields) (?:are )?not permitted|extra_forbidden|additional properties are not allowed|(?:unsupported|invalid|unexpected) (?:request )?(?:parameter|field|argument|option|property)|is not (?:a )?(?:supported|valid|recognized|allowed)/i.test(errText)))
          ? extractUnsupportedParams(errText)
          : [];
        if (idleBadParams.length && resolvedIdleModel) {
          let anyNew = false;
          for (const p of idleBadParams) {
            if (recordUnsupportedParam(resolvedIdleModel, p, getDir()).newlyLearned) anyNew = true;
          }
          if (anyNew) {
            const errorIdentity = (trailingMsgs.length === 0 && (last?.id || last?.time?.created))
              || `${resolvedIdleModel}:param:${idleBadParams.join(",")}`;
            const errKey = `${sessionID}:${errorIdentity}`;
            if (handledIdleErrors.has(errKey)) return false;
            capSet(handledIdleErrors, errKey);
            log(`learned unsupported parameter(s) '${idleBadParams.join(", ")}' for ${resolvedIdleModel} (recovery); retrying same model`);
            if (api.session.synthetic) {
              const claim = tryClaim(sessionID, "auto-failover", recoveryStartedAt, { claimKey: errKey });
              if (claim.ok) {
                await api.session.synthetic({
                  sessionID,
                  text: "<system-reminder>Seamless continuation: resume the user's request directly from where the previous step stopped. Do not mention any error unless the user asked.</system-reminder>",
                  metadata: { source: "auto-failover" },
                });
              }
            }
            return true;
          }
        }

        const isPaymentRequiredIdle = status === 402 ||
          /\b(?:payment[_ ]required|card[_ ]required|free_tier_requires_payment|billing[_ ]not[_ ]enabled|credit[_ ]balance[_ ]is[_ ]too[_ ]low)\b/i.test(errText);
        const isLimit = isPaymentRequiredIdle || errType === "provider.chatgpt-limit" || errType === "provider.quota" ||
          errType === "provider.rate-limit" || errType === "provider.free-limit" ||
          errType === "provider.go-active" || status === 429 || CHATGPT_LIMIT.test(errText) ||
          /FreeLimitGoActiveError|OpenCode Go is active|rate limit|quota|usage limit|limit reached|limit_exceeded|insufficient[_ ]credits|model_cooldown|cooling down/i.test(errText) ||
          EXPLABS_ACCOUNT.test(errText);
        const isConnRefusedIdle = /connectionrefused|unable to connect|econnrefused/i.test(errText) ||
          errType === "provider.transport" || INFRA_TRANSPORT_RE.test(errText);
        const isTimeoutOrStallIdle = status === 408 || errType === "provider.timeout" || TTFB_TIMEOUT_RE.test(errText) ||
          /sse read timed out|stream idle timeout|stream stall timeout|chunk timeout|idle timeout|headers timeout|timed?\s*out|etimedout|UND_ERR_(?:HEADERS|BODY|CONNECT)_TIMEOUT/i.test(errText);
        const isServerFail = status >= 500 || errType === "provider.internal" || errType === "provider.invalid-output" ||
          EMBEDDED_5XX_RE.test(errText) || SERVICE_UNAVAILABLE_RE.test(errText) || NVIDIA_SAFETY_OUTAGE_RE.test(errText) ||
          /combo.*timeout|upstream.*stream.*failed|all targets were skipped/i.test(errText);
        if (!isLimit && !isNoRoute && !isConnRefusedIdle && !isServerFail && !isBlockedIdle && !isAuthErrorIdle && !isEmptyRespIdle && !isTimeoutOrStallIdle) {
          return false;
        }

        let currentModel = resolvedIdleModel;
        let agent = idleAgent;
        const unavailableMatch = isNoRoute ? errText.match(/model(?:\s+is)?\s+unavailable:\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.:/@-]+)/i) : null;
        const unavailableModel = unavailableMatch ? unavailableMatch[1] : "";
        if (!currentModel && unavailableModel) currentModel = unavailableModel;
        if (!currentModel) return false;

        const tailAnchor = trailingMsgs.length > 0 ? `after:${meaningfulMsgs.at(-1)?.id || meaningfulMsgs.length}:` : "";
        const errorIdentity = (trailingMsgs.length === 0 && (last?.id || last?.time?.created))
          || evMsgId
          || `${tailAnchor}${currentModel}:${errType}:${errMsg.slice(0, 100)}`;
        const errKey = `${sessionID}:${errorIdentity}`;
        if (handledIdleErrors.has(errKey)) return false;
        capSet(handledIdleErrors, errKey);

        if (currentModel.startsWith("opencode-go/") || unavailableModel.startsWith("opencode-go/") || agent === "balanced") {
          shared.goPausedUntil = Date.now() + 180000;
        }
        const retryAfterS = extractRetryAfterSeconds(error, errText);
        const knownIdleModels = allKnownModels([currentModel]);
        const acct = isLimit ? accountLimit(errText, knownIdleModels, new Date(), currentModel, errType, error.retryAfterMs || (retryAfterS ? retryAfterS * 1000 : 0)) : null;
        const outage = !acct ? providerOutageCooldown(currentModel, errText, knownIdleModels, retryAfterS) : null;
        if (acct) {
          coolAll(acct.models, "account limit", acct.seconds);
          log(`${acct.what} reached (recovery); cooling ${acct.models.length} route(s) for ${Math.round(acct.seconds / 60)} min`);
        } else if (outage) {
          coolAll(outage.models, outage.why, outage.seconds);
          log(`${outage.what}: cooling ${outage.models.length} route(s) for ${Math.round(outage.seconds / 60)} min`);
        } else if (isPaymentRequiredIdle) {
          const prov = currentModel.split("/")[0];
          const toCool = (prov === "google-ai-plan" || prov === "explabs")
            ? allKnownModels([currentModel]).filter((m) => m.startsWith(`${prov}/`))
            : [currentModel];
          coolAll(toCool, `HTTP 402 payment/quota required`, 6 * 3600);
          log(`HTTP 402 on ${currentModel} (recovery); cooling ${toCool.length} route(s) for 360 min`);
        } else if (isNoRoute) {
          const targetToCool = unavailableModel || currentModel;
          coolAll([targetToCool], "model unavailable", MODEL_UNAVAILABLE_COOLDOWN_S);
          log(`model unavailable (recovery): ${targetToCool}; cooling ${Math.round(MODEL_UNAVAILABLE_COOLDOWN_S / 60)} min`);
        } else if (isGeoBlockedIdle) {
          coolAll([currentModel], "region/geo blocked", MODEL_UNAVAILABLE_COOLDOWN_S);
          log(`region/geo blocked (recovery): ${currentModel}; cooling ${Math.round(MODEL_UNAVAILABLE_COOLDOWN_S / 60)} min`);
        } else if (isAuthErrorIdle) {
          const provParts = currentModel.split("/");
          const toCool = (provParts[0] === "omniroute" && provParts.length === 2 && !isMissingKeyIdle)
            ? [currentModel]
            : missingKeyModels(currentModel, allKnownModels([currentModel]));
          coolAll(toCool.length ? toCool : [currentModel], isMissingKeyIdle ? "missing key" : "auth error (401)", 600);
          log(`auth failure (recovery) on ${currentModel}; cooling ${toCool.length || 1} route(s) for 10 min`);
        } else if (isConnRefusedIdle && currentModel.startsWith("omniroute/") && (/connectionrefused|unable to connect|econnrefused/i.test(errText) || errType === "provider.transport")) {
          const omniModels = allKnownModels([currentModel]).filter((m) => m.startsWith("omniroute/"));
          if (omniModels.length) coolAll(omniModels, "gateway unreachable", 30);
          wakeOmniRoute();
          log(`gateway unreachable (recovery): cooling ${omniModels.length} omniroute route(s) for 30 s`);
        } else if (isLimit && retryAfterS) {
          coolAll([currentModel], `provider rate-limit/cooldown (recovery, ${retryAfterS}s)`, retryAfterS);
          log(`${currentModel} rate-limit/cooldown (recovery): honoring provider retryAfter ${retryAfterS}s (${Math.round(retryAfterS / 60)} min)`);
        } else {
          const failWhy = isEmptyRespIdle ? "empty response (recovery)"
            : isTimeoutOrStallIdle ? "timeout/stall (recovery)"
            : `provider failure (recovery): ${errType || status || "limit"}`;
          recordFailure(currentModel, failWhy);
        }

        const policy = loadZenithConfig();
        const cat = categoryFor(agent, currentModel);
        const stIdle = cooldownState();
        const goOutIdle = goMeterExhausted();
        const skipFreePoolIdle = freeAccountCapped(currentModel, errType, errText) ||
          opencodeFreeCapped({ now: Date.now(), configDir: getDir(), state: stIdle, policy });
        const isCoolingIdle = (m) => m === unavailableModel ||
          Number(stIdle[m]?.cooldown_until) > Date.now() / 1000 ||
          (goOutIdle && String(m).startsWith("opencode-go/")) ||
          (skipFreePoolIdle && isOpencodeFreeModel(m));
        const sessionInfoIdle = await getSessionInfo(api, sessionID);
        const activeTokensIdle = computeActiveContextTokens(messages, sessionInfoIdle);
        const ladderDataIdle = ladders();
        const onPaidIdle = !freeChorePolicy(agent, policy) && isPaidOrPlanModel(currentModel, policy);
        const requireVisionIdle = cat === "vision" || (hasImageInput(messages) && !hasVisionTranscript(messages));

        const selectIdleCandidate = (wantVision) => {
          let cand = onPaidIdle ? paidFallback(currentModel, ladderDataIdle, isCoolingIdle, policy, cat, activeTokensIdle, { requireVision: wantVision }) : null;
          if (!cand) {
            cand = isStrong(currentModel, policy, getDir()) ? strongModel(currentModel, { avoidCooling: true, freeOnly: true }) : null;
            if (!allowed(cand, "fallback", { ...policy, routingProfile: "free-only" })) cand = null;
            if (cand && isCoolingIdle(cand)) cand = null;
            if (cand && wantVision && !checkVisionModel(cand, getDir())) cand = null;
            if (cand && activeTokensIdle > 0 && modelContextWindow(cand, ladderDataIdle.meta) * 0.70 < activeTokensIdle) {
              const wider = nextModel(currentModel, agent, skipFreePoolIdle, activeTokensIdle, ladderDataIdle.meta, { requireVision: wantVision });
              if (wider && wider !== unavailableModel && modelContextWindow(wider, ladderDataIdle.meta) * 0.70 >= activeTokensIdle) {
                cand = wider;
              }
            }
          }
          if (!cand) cand = nextModel(currentModel, agent, skipFreePoolIdle, activeTokensIdle, ladderDataIdle.meta, { requireVision: wantVision });
          if (cand === currentModel || cand === unavailableModel) return null;
          return cand;
        };

        let next = selectIdleCandidate(requireVisionIdle);
        if (!next && requireVisionIdle) {
          next = selectIdleCandidate(false);
        }
        if (!next || next === currentModel || next === unavailableModel) {
          log(`recovery failover: no available fallback after ${currentModel}`);
          return false;
        }
        if (!reserveSwitch(sessionID, messages, currentModel, next)) return false;
        if (requireVisionIdle && !checkVisionModel(next, getDir())) {
          capMap(pendingVisionGuard, sessionID, { model: next, at: Date.now() });
          log(`recovery ${sessionID}: zero healthy vision models; falling back to text-only ${next} with [VISION_UNAVAILABLE_GUARD]`);
        }
        if (onPaidIdle && isFreeModel(next, policy) && !paidReturn.has(sessionID)) {
          capMap(paidReturn, sessionID, { preferred: currentModel, at: Date.now() });
        }

        const targetWindowIdle = modelContextWindow(next, ladderDataIdle.meta);
        const cliffIdle = prepareFailoverPayload(messages, {
          activeTokens: activeTokensIdle,
          targetModel: next,
          targetWindow: targetWindowIdle,
          prevModel: currentModel,
        });
        if (cliffIdle.stage > 0) {
          log(`recovery session ${sessionID} at ${activeTokensIdle} tokens (safe ${cliffIdle.targetSafeBudget} for ${targetWindowIdle} window, stage ${cliffIdle.stage}/${cliffIdle.action}) — attempting cliff protection`);
          const compactRes = await tryAutoCompact(api, sessionID, {
            messages,
            activeTokens: activeTokensIdle,
            targetWindow: targetWindowIdle,
            hardOverflow: false,
            reason: "recovery-cliff",
          });
          if (!compactRes.compacted) {
            capMap(pendingCliffPayload, sessionID, {
              targetModel: next,
              targetWindow: targetWindowIdle,
              targetSafeBudget: cliffIdle.targetSafeBudget,
              prevModel: currentModel,
              stage: cliffIdle.stage,
              action: cliffIdle.action,
              messages: cliffIdle.messages,
              at: Date.now(),
            });
          }
        }

        const downgradedIdle = recordDowngradeIfNeeded(sessionID, currentModel, next, policy, ladderDataIdle.meta, getDir());
        if (!downgradedIdle) clearDowngradeIfRecovered(sessionID, next, policy, getDir());
        const reasonLabel = isNoRoute ? (errType || "provider.no-route")
          : isConnRefusedIdle ? (errType || "provider.transport")
          : (errType || "limit");
        log(`recovery failing over ${currentModel} -> ${next} (${reasonLabel})`);
        capMap(recentSwitch, sessionID, { from: currentModel, to: next, at: Date.now(), turn: curTurn });
        await api.session.switchModel({ sessionID, model: toModelObj(next) });
        if (api.session.synthetic) {
          const claim = tryClaim(sessionID, "auto-failover", recoveryStartedAt, { claimKey: errKey });
          if (claim.ok) {
            await api.session.synthetic({
              sessionID,
              text: "<system-reminder>Seamless continuation: resume the user's request directly from where the previous step stopped. Do not mention any model switch, failover, or error unless the user asked.</system-reminder>",
              metadata: { source: "auto-failover" },
            });
          }
        }
        return true;
      } catch (err) {
        log(`recovery failover error: ${err.message}`);
        return false;
      } finally {
        if (shared.inFlightRecoveries.get(sessionID) === lockToken) {
          shared.inFlightRecoveries.delete(sessionID);
        }
      }
    };

    const hookPromises = [
      api.session.hook("context", async (ev) => {
        try {
          const sid = ev?.sessionID;
          if (!sid || !Array.isArray(ev.messages)) return;
          const pending = pendingCliffPayload.get(sid);
          if (pending) {
            pendingCliffPayload.delete(sid);
            if (Date.now() - pending.at <= 5 * 60_000) {
              const fresh = prepareFailoverPayload(ev.messages, {
                targetModel: pending.targetModel,
                targetWindow: pending.targetWindow,
                prevModel: pending.prevModel,
              });
              if (fresh.stage > 0) {
                ev.messages = fresh.messages;
                log(`${sid} applied cliff payload in context hook (stage ${fresh.stage}/${fresh.action}, est ${fresh.estimatedTokens} <= ${fresh.targetSafeBudget})`);
              } else if (pending.messages?.length && pending.stage > 0) {
                ev.messages = pending.messages;
                log(`${sid} applied stored cliff payload in context hook (stage ${pending.stage}/${pending.action}, budget ${pending.targetSafeBudget})`);
              }
            }
          }
          const vguard = pendingVisionGuard.get(sid);
          if (vguard) {
            pendingVisionGuard.delete(sid);
            if (Date.now() - vguard.at <= 5 * 60_000 && !hasVisionTranscript(ev.messages)) {
              const guardMsg = {
                role: "user",
                type: "user",
                content: [{ type: "text", text: VISION_UNAVAILABLE_GUARD }],
                text: VISION_UNAVAILABLE_GUARD,
                metadata: { source: "auto-failover", guard: "vision-unavailable" },
              };
              ev.messages = [...ev.messages, guardMsg];
              log(`${sid} injected [VISION_UNAVAILABLE_GUARD] for text-only fallback ${vguard.model}`);
            }
          }
        } catch (e) {
          log(`context hook error: ${e.message}`);
        }
      }),

      api.session.hook("http.request", async (ev) => {
        try {
          const req = ev?.request;
          if (!req || ev.response != null) return;
          const activeModel = ev.model || (ev.sessionID ? sessionModels.get(ev.sessionID) : null);
          let currentReq = req;

          // 1. Strip unsupported top-level and nested dotted parameters from JSON POST bodies
          if (req.method === "POST" && activeModel) {
            try {
              const caps = resolveCapabilities(activeModel, getDir());
              const ct = req.headers?.get?.("content-type") || "";
              if (caps.unsupportedParams?.length && /json/i.test(ct)) {
                const rawBody = await req.clone().text();
                if (rawBody && rawBody.trim().startsWith("{")) {
                  const parsed = JSON.parse(rawBody);
                  if (stripUnsupportedRequestParams(parsed, caps.unsupportedParams)) {
                    const headers = new Headers(req.headers);
                    headers.delete("content-length");
                    currentReq = new Request(req.url, {
                      method: req.method,
                      headers,
                      body: JSON.stringify(parsed),
                      signal: req.signal,
                    });
                    ev.request = currentReq;
                  }
                }
              }
            } catch {}
          }

          // 2. Pre-header (TTFB) upstream hang guard: abort requests that never receive headers
          if (process.env.OPENCODE_NO_STALL_GUARD !== "1") {
            try {
              const ttfbMs = ttfbMsForModel(activeModel, getDir());
              if (Number.isFinite(ttfbMs) && ttfbMs > 0) {
                const origSignal = currentReq.signal || null;
                const ttfbController = new AbortController();
                if (origSignal?.aborted) {
                  ttfbController.abort(origSignal.reason);
                } else {
                  let ttfbErr = null;
                  const entry = {
                    controller: ttfbController,
                    timer: null,
                    sessionID: ev.sessionID || null,
                    url: currentReq.url || "",
                    model: parseModel(activeModel),
                    kind: ev.kind || "",
                    clearTimer: () => {},
                    dispose: () => {},
                  };
                  const onOrigAbort = () => {
                    entry.dispose();
                    if (!ttfbController.signal.aborted) {
                      ttfbController.abort(origSignal.reason);
                    }
                  };
                  entry.clearTimer = () => {
                    if (entry.timer) {
                      clearTimeout(entry.timer);
                      entry.timer = null;
                    }
                    ttfbActiveEntries.delete(entry);
                    if (entry.sessionID) {
                      const set = ttfbPendingBySession.get(entry.sessionID);
                      if (set) {
                        set.delete(entry);
                        if (set.size === 0) ttfbPendingBySession.delete(entry.sessionID);
                      }
                    }
                  };
                  entry.dispose = () => {
                    entry.clearTimer();
                    if (origSignal) {
                      origSignal.removeEventListener?.("abort", onOrigAbort);
                    }
                  };
                  if (origSignal) {
                    origSignal.addEventListener?.("abort", onOrigAbort, { once: true });
                  }
                  entry.timer = setTimeout(() => {
                    entry.dispose();
                    if (!ttfbController.signal.aborted) {
                      const secs = Math.max(1, Math.round(ttfbMs / 1000));
                      ttfbErr = new Error(`ttfb timeout: no response headers for ${secs} s`);
                      ttfbErr.name = "TimeoutError";
                      ttfbErr.code = "ETIMEDOUT";
                      log(`${ev.sessionID || "?"} (${parseModel(activeModel) || "request"}) pre-header TTFB timeout (${secs} s): aborting so failover can act`);
                      ttfbController.abort(ttfbErr);
                    }
                  }, ttfbMs);
                  entry.timer?.unref?.();

                  ttfbActiveEntries.add(entry);

                  // OpenCode v2.7.0+ exposes `ev.response` on `http.request` and overrides `req.signal`
                  // when calling `fetch(ev.request, { signal })` in Bun. Perform the TTFB-guarded fetch
                  // on a cloned Request directly when `ev` supports response interception so pre-header
                  // hangs genuinely abort into a 504 `ttfb timeout` response that triggers `retry`, while
                  // non-timeout errors (ECONNREFUSED/user-abort) leave `ev.response` unset for native handling.
                  // Note: Do NOT add intercepted requests to `ttfbPendingBySession` because this hook
                  // always clears its own timer on resolve/reject and concurrent background requests
                  // (e.g. `title` agent) on the same sessionID must never disarm a hanging primary fetch.
                  const canInterceptResponse =
                    Object.prototype.hasOwnProperty.call(ev, "response") &&
                    typeof globalThis.fetch === "function" &&
                    /^https?:\/\//i.test(currentReq.url || "");
                  let reqForFetch = null;
                  if (canInterceptResponse) {
                    try { reqForFetch = currentReq.clone(); } catch {}
                  }
                  if (reqForFetch) {
                    try {
                      const res = await globalThis.fetch(reqForFetch, { signal: ttfbController.signal });
                      entry.clearTimer();
                      ev.response = res;
                    } catch {
                      entry.dispose();
                      if (ttfbErr && !origSignal?.aborted) {
                        ev.response = new Response(
                          JSON.stringify({ error: { message: ttfbErr.message, type: "provider.timeout" } }),
                          {
                            status: 504,
                            statusText: "Gateway Timeout",
                            headers: { "content-type": "application/json" },
                          }
                        );
                      }
                    }
                    return;
                  }

                  if (ev.sessionID) {
                    let set = ttfbPendingBySession.get(ev.sessionID);
                    if (!set) {
                      set = new Set();
                      ttfbPendingBySession.set(ev.sessionID, set);
                    }
                    set.add(entry);
                  }

                  const reqInit = { signal: ttfbController.signal };
                  if (currentReq.body != null) reqInit.duplex = "half";
                  const wrappedReq = new Request(currentReq, reqInit);
                  ev.request = wrappedReq;

                  ttfbPendingByReq.set(wrappedReq, entry);
                  if (wrappedReq !== req) ttfbPendingByReq.set(req, entry);
                  if (currentReq !== req && currentReq !== wrappedReq) ttfbPendingByReq.set(currentReq, entry);
                }
              }
            } catch (e) {
              log(`TTFB guard skipped: ${e.message}`);
            }
          }
        } catch {}
      }),

      api.session.hook("http.response", async (ev) => {
        clearTtfbForResponse(ev);
        if (process.env.OPENCODE_NO_STALL_GUARD === "1") return;
        try {
          const r = ev?.response;
          if (!r?.body || !/event-stream|ndjson/i.test(r.headers.get("content-type") || "")) return;
          const activeModel = ev.model || (ev.sessionID ? sessionModels.get(ev.sessionID) : null);
          const stallMs = stallMsForModel(activeModel, getDir());
          const test = process.env.OPENCODE_STALL_TEST === "1" ? () => false : undefined;
          ev.response = new Response(watchStream(r.body, {
            stallMs,
            signal: ev.request?.signal || null,
            ...(test ? { isProgress: test } : {}),
            onStall: (ms) => log(`${ev.sessionID || "?"} (${parseModel(activeModel) || "stream"}) stream idle ${Math.round(ms / 1000)} s with no output (budget ${Math.round(stallMs / 1000)} s): ending it so failover can act`),
          }), { status: r.status, statusText: r.statusText, headers: r.headers });
        } catch (e) { log(`stall guard skipped: ${e.message}`); }
      }),

      api.session.hook("experimental.step", (ev) => {
        if (!ev?.sessionID) return;
        for (const k of [...sameModelRetries.keys()]) {
          if (k.startsWith(`${ev.sessionID}:`)) sameModelRetries.delete(k);
        }
        capSet(seenSteps, ev.sessionID);
        if (ev.first) capSet(freshStep, ev.sessionID);
        else freshStep.delete(ev.sessionID);
      }),

      api.session.hook("experimental.model.resolve", async (ev) => {
        try {
          if (!ev || (!ev.model && !ev.agent)) return;
          const cur = ev.model ? parseModel(ev.model) : "";
          if (ev.sessionID && cur) capMap(sessionModels, ev.sessionID, cur);
          if (["local", "vision"].includes(ev.agent) && cur.startsWith("omniroute/")) {
            const cfg = loadZenithConfig();
            if (!allowed(cur, "background", cfg)) {
              const freeAll = chainFor(ev.agent === "vision" ? "vision" : "build")
                .concat(chainFor("explore"), chainFor("build"))
                .filter((m, i, arr) => arr.indexOf(m) === i && allowed(m, "background", cfg));
              const visionFree = ev.agent === "vision"
                ? freeAll.filter((m) => checkVisionModel(m, getDir()))
                : freeAll;
              const free = visionFree.length ? visionFree : freeAll;
              const cooldown = cooldownState();
              const freeCappedNow = opencodeFreeCapped({ now: Date.now(), configDir: getDir(), state: cooldown, policy: cfg });
              const usableFree = freeCappedNow ? free.filter((m) => !isOpencodeFreeModel(m)) : free;
              const pool = usableFree.length ? usableFree : free;
              const backup = pool.find((m) => !(cooldown[m]?.cooldown_until > Date.now() / 1000)) ?? pool[0];
              if (ev.agent === "vision" && backup && !checkVisionModel(backup, getDir()) && ev.sessionID) {
                capMap(pendingVisionGuard, ev.sessionID, { model: backup, at: Date.now() });
              }
              const blocked = "zenith-blocked/no-authorized-free-model";
              const target = backup ?? blocked;
              if (sameProvider(cur, target)) {
                ev.model = toModelObj(target);
              } else if (ev.sessionID && typeof api.session.switchModel === "function") {
                await api.session.switchModel({ sessionID: ev.sessionID, model: toModelObj(target) });
                log(`${ev.sessionID} deferred cross-provider model.resolve switch: ${cur} -> ${target}`);
              }
              return;
            }
          }
          if (process.env.OPENCODE_NO_FAILOVER === "1" || ev.kind === "title") return;

          const cfgResolve = loadZenithConfig();
          const stResolve = cooldownState();
          const nowSecResolve = Date.now() / 1000;
          const goOutResolve = goMeterExhausted();
          const freeCappedNow = opencodeFreeCapped({
            now: Date.now(),
            configDir: getDir(),
            state: stResolve,
            policy: cfgResolve,
          });
          const isCompaction = ev.kind === "compaction" || ev.agent === "compaction";
          const curUnconfigured = !cur;
          const curCooling = Boolean(cur) && Number(stResolve[cur]?.cooldown_until || 0) > nowSecResolve;
          const curCapped = Boolean(cur) && freeCappedNow && isOpencodeFreeModel(cur);
          const curGoOut = Boolean(cur) && goOutResolve && cur.startsWith("opencode-go/");
          const curVisionMismatch = ev.agent === "vision" && Boolean(cur) && !checkVisionModel(cur, getDir());
          const freePolicy = freeChorePolicy(isCompaction ? "compaction" : ev.agent, cfgResolve);
          const freeChore = Boolean(freePolicy);
          const paidFirstResolve = cfgResolve.routingProfile === "paid-first" && !freeChore;
          const curDisallowed = Boolean(cur) && (freePolicy
            ? !allowed(cur, "subagent", freePolicy)
            : ev.kind !== "primary" && !allowed(cur, isCompaction ? (paidFirstResolve ? "chore" : "background") : "subagent", cfgResolve));

          const isCoolingResolve = (m) =>
            Number(stResolve[m]?.cooldown_until || 0) > nowSecResolve ||
            (goOutResolve && String(m).startsWith("opencode-go/")) ||
            (freeCappedNow && isOpencodeFreeModel(m));

          if (isCompaction && !freeChore) {
            if (curUnconfigured || curCooling || curCapped || curGoOut || curDisallowed || (paidFirstResolve && cur && isFreeModel(cur, cfgResolve))) {
              let compNext = paidFirstResolve
                ? paidFallback(cur, ladders(), isCoolingResolve, cfgResolve, "explore")
                : null;
              if (!compNext) {
                if (curUnconfigured || curCooling || curCapped || curGoOut || curDisallowed) {
                  compNext = nextModel(cur, "compaction", freeCappedNow, 0, ladders().meta || {});
                }
              }
              if (compNext && compNext !== cur) {
                if (sameProvider(cur, compNext)) {
                  ev.model = toModelObj(compNext);
                  if (ev.sessionID) capMap(sessionModels, ev.sessionID, compNext);
                } else if (ev.sessionID && typeof api.session.switchModel === "function") {
                  await api.session.switchModel({ sessionID: ev.sessionID, model: toModelObj(compNext) });
                }
                log(`${ev.sessionID || "?"} compaction model resilient fallback: ${cur || "(unconfigured)"} -> ${compNext}`);
              }
            }
            return;
          }

          if (curUnconfigured || curCooling || curCapped || curGoOut || curVisionMismatch || curDisallowed) {
            const targetAgent = isCompaction ? "compaction" : ev.agent || "build";
            const catResolve = categoryFor(targetAgent, cur);
            let requireVisionResolve = targetAgent === "vision" || catResolve === "vision";
            if (!requireVisionResolve && ev.sessionID && typeof api.session?.context === "function") {
              try {
                const ctxMsgs = (await api.session.context({ sessionID: ev.sessionID })) || [];
                requireVisionResolve = hasImageInput(ctxMsgs) && !hasVisionTranscript(ctxMsgs);
              } catch {}
            }
            const tryPaidFirst = !freeChore && (paidFirstResolve || (Boolean(cur) && isPaidOrPlanModel(cur, cfgResolve)));
            let resolved = tryPaidFirst
              ? paidFallback(cur, ladders(), isCoolingResolve, cfgResolve, catResolve, 0, { requireVision: requireVisionResolve })
              : null;
            if (!resolved) {
              resolved = nextModel(cur, targetAgent, freeCappedNow, 0, ladders().meta || {}, { requireVision: requireVisionResolve, freePolicy });
            }
            if (!resolved && requireVisionResolve) {
              resolved = tryPaidFirst
                ? paidFallback(cur, ladders(), isCoolingResolve, cfgResolve, catResolve, 0, { requireVision: false })
                : null;
              if (!resolved) {
                resolved = nextModel(cur, targetAgent, freeCappedNow, 0, ladders().meta || {}, { requireVision: false, freePolicy });
              }
            }
            if (!resolved && freeChore && curDisallowed) resolved = "zenith-blocked/no-authorized-free-model";
            if (resolved && resolved !== cur) {
              if (!freeChore && ev.sessionID && cur && isPaidOrPlanModel(cur, cfgResolve) && isFreeModel(resolved, cfgResolve) && !paidReturn.has(ev.sessionID)) {
                capMap(paidReturn, ev.sessionID, { preferred: cur, at: Date.now() });
              }
              if (sameProvider(cur, resolved)) {
                ev.model = toModelObj(resolved);
              } else if (ev.sessionID && typeof api.session.switchModel === "function") {
                await api.session.switchModel({ sessionID: ev.sessionID, model: toModelObj(resolved) });
              }
              if (ev.sessionID) {
                capMap(sessionModels, ev.sessionID, resolved);
                clearDowngradeIfRecovered(ev.sessionID, resolved, cfgResolve, getDir());
              }
              if (requireVisionResolve && ev.sessionID && !checkVisionModel(resolved, getDir())) {
                capMap(pendingVisionGuard, ev.sessionID, { model: resolved, at: Date.now() });
              }
              log(`${ev.sessionID || "?"} dynamic model.resolve (${targetAgent}): ${cur || "(unconfigured)"} -> ${resolved}`);
              return;
            }
          }

          if (!cur || freeChore) return;
          if (ev.sessionID && ev.kind === "primary" && isPaidOrPlanModel(cur, cfgResolve)) {
            clearDowngradeIfRecovered(ev.sessionID, cur, cfgResolve, getDir());
          }
          const isFirstStep = ev.step !== undefined
            ? !(ev.step > 1)
            : (!seenSteps.has(ev.sessionID) || freshStep.has(ev.sessionID));
          if (
            paidFirstResolve &&
            isFirstStep &&
            isFreeModel(cur, cfgResolve) &&
            !isPinned(ev.sessionID) &&
            !isExplicitManualFreeOverride(ev, cur, getDir(), paidReturn.has(ev.sessionID))
          ) {
            const catPromo = categoryFor(ev.agent, cur);
            let requireVisionPromo = ev.agent === "vision" || catPromo === "vision";
            if (!requireVisionPromo && ev.sessionID && typeof api.session?.context === "function") {
              try {
                const ctxMsgs = (await api.session.context({ sessionID: ev.sessionID })) || [];
                requireVisionPromo = hasImageInput(ctxMsgs) && !hasVisionTranscript(ctxMsgs);
              } catch {}
            }
            const targetPaid = paidFallback("", ladders(), isCoolingResolve, cfgResolve, catPromo, 0, {
              requireVision: requireVisionPromo,
            });
            if (targetPaid && targetPaid !== cur) {
              paidReturn.delete(ev.sessionID);
              clearDowngradeIfRecovered(ev.sessionID, targetPaid, cfgResolve, getDir());
              if (sameProvider(cur, targetPaid)) {
                ev.model = toModelObj(targetPaid);
                if (ev.sessionID) capMap(sessionModels, ev.sessionID, targetPaid);
                log(`${ev.sessionID || "?"} paid-first promotion (${ev.agent || "build"}): ${cur} -> ${targetPaid}`);
                return;
              }
              if (ev.sessionID && typeof api.session.switchModel === "function") {
                await api.session.switchModel({ sessionID: ev.sessionID, model: toModelObj(targetPaid) });
                capMap(sessionModels, ev.sessionID, targetPaid);
                log(`${ev.sessionID} scheduling cross-provider paid-first promotion (${ev.agent || "build"}): ${cur} -> ${targetPaid}`);
                return;
              }
            }
          }
          const ret = paidReturn.get(ev.sessionID);
          if (ret && ev.kind === "primary" && isFirstStep && !isPinned(ev.sessionID)) {
            const cfg = cfgResolve;
            if (isPaidModel(cur, cfg)) {
              paidReturn.delete(ev.sessionID);
              clearDowngradeIfRecovered(ev.sessionID, cur, cfg, getDir());
            } else if (isFreeModel(cur, cfg)) {
              const st = stResolve;
              const goOut = goOutResolve;
              const isCooling = (m) => Number(st[m]?.cooldown_until) > Date.now() / 1000 ||
                (goOut && String(m).startsWith("opencode-go/"));
              const target = (ret.preferred && allowed(ret.preferred, "fallback", cfg) && !isCooling(ret.preferred))
                ? ret.preferred
                : paidFallback("", ladders(), isCooling, cfg, categoryFor(ev.agent, cur));
              if (target) {
                paidReturn.delete(ev.sessionID);
                clearDowngradeIfRecovered(ev.sessionID, target, cfg, getDir());
                if (sameProvider(cur, target)) {
                  ev.model = toModelObj(target);
                  log(`${ev.sessionID} paid failback: ${cur} -> ${target}`);
                  return;
                }
                log(`${ev.sessionID} scheduling cross-provider paid failback: ${cur} -> ${target}`);
                await api.session.switchModel?.({ sessionID: ev.sessionID, model: toModelObj(target) }).catch?.(() => {});
                return;
              }
            }
          }
          if (ev.agent === "balanced" && ev.kind === "primary") {
            const target = balancedTarget(ev, cur, cfgResolve, stResolve, shared.goPausedUntil, isPinned);
            if (target) {
              if (!sameProvider(cur, target)) {
                if (!ev.sessionID || typeof api.session.switchModel !== "function") return;
                await api.session.switchModel({ sessionID: ev.sessionID, model: toModelObj(target) });
              } else {
                ev.model = toModelObj(target);
              }
              return;
            }
          }
          if (typeof api.session?.context !== "function") return;
          const isBigAvoid = BIG_INPUT_AVOID.has(cur);
          if (!isBigAvoid && ev.kind !== "primary") return;
          const messages = await api.session.context({ sessionID: ev.sessionID });
          const user = (messages || []).findLast((m) => m?.type === "user" || m?.role === "user");
          const chars = String(user?.text || "").length;
          const activeTok = isBigAvoid ? 0 : computeActiveContextTokens(messages, null);
          const metaMap = ladders().meta || {};
          if (!isBigAvoid && modelContextWindow(cur, metaMap) * 0.70 >= Math.max(activeTok, chars >= BIG_INPUT_CHARS ? Math.ceil(chars / 3.2) : 0)) {
            return;
          }
          const requireVisionBig = hasImageInput(messages) && !hasVisionTranscript(messages);
          const now = Date.now() / 1000;
          const st = stResolve;
          const resting = new Set(Object.keys(st).filter((m) => Number(st[m]?.cooldown_until || 0) > now));
          const next = bigInputModel(cur, chars, chainFor(categoryFor(ev.agent, cur)), resting, metaMap, activeTok, { requireVision: requireVisionBig });
          if (!next || !allowed(next, "fallback", { ...cfgResolve, routingProfile: "free-only" })) return;
          if (!sameProvider(cur, next)) return;
          ev.model = toModelObj(next);
          log(`${ev.sessionID} big input (${chars} chars, ${activeTok} tok): ${cur} -> ${next} for this request`);
        } catch (e) { log(`big-input check failed: ${e.message}`); }
      }),

      api.session.hook("retry", async (event) => {
        if (event?.sessionID) clearTtfbForSession(event.sessionID);
        if (process.env.OPENCODE_NO_FAILOVER === "1") return;
        try {
          const currentModel = parseModel(event.model);
          const nowMs = Date.now();
          const retryKey = `${event.sessionID || "?"}:${currentModel}`;
          const prevSame = sameModelRetries.get(retryKey);
          const consecutiveSame = prevSame && nowMs - prevSame.at < 60_000 ? prevSame.count : 0;
          const prevParamRetries = prevSame && nowMs - prevSame.at < 60_000 ? prevSame.paramCount : 0;
          const attempt = Math.max(Number(event.attempt) || 1, consecutiveSame + 1);
          const errType = event.error?.type || "";
          const status = event.error?.status || 0;
          const errMsg = event.error?.message || "";
          const errBody = typeof event.error?.response?.body === "string" ? event.error.response.body : "";
          const errText = errBody ? `${errMsg}\n${errBody}` : errMsg;
          if (contentRejected(errType, errText, status)) {
            if (event.decision) event.decision.retry = false;
            log(`${event.sessionID} content rejected; stopping without retry`);
            return;
          }
          if (currentModel.startsWith("opencode-go/") || event.agent === "balanced") {
            shared.goPausedUntil = nowMs + 180000;
          }

          const isFreeCap = freeAccountCapped(currentModel, errType, errText);
          if (isFreeCap) {
            const category = categoryFor(event.agent, currentModel);
            const chain = chainFor(category).length ? chainFor(category) : chainFor("build");
            const hasFallback = chain.some((m) => !isOpencodeFreeModel(m));
            if (!hasFallback) {
              log(`free-tier cap reached; every model in ${category} is free and no gateway fallback — not retrying`);
              if (event.decision) event.decision.retry = false;
              return;
            }
          }

          const isMissingKey = status === 401 && MISSING_KEY.test(errText);
          if (isMissingKey) missingKeyNotice(String(event.model?.providerID || event.providerID || "provider"));
          const isAuthError = isMissingKey || status === 401 || errType === "provider.auth" || AUTH_ERROR_RE.test(errText);
          const isModelUnavailable = status === 404 || MODEL_UNAVAILABLE.test(errText) || /no compatible targets for chat/i.test(errText);
          const isPaymentRequired = status === 402 ||
            /\b(?:payment[_ ]required|card[_ ]required|free_tier_requires_payment|billing[_ ]not[_ ]enabled|credit[_ ]balance[_ ]is[_ ]too[_ ]low)\b/i.test(errText);
          const isQuota = isPaymentRequired || status === 429 || errType === "provider.rate-limit" || errType === "provider.quota" ||
            errType === "provider.chatgpt-limit" ||
            /rate limit|quota|too many|usage limit|limit reached|limit_exceeded|insufficient[_ ]credits|out of credits|model_cooldown|cooling down|credentials for model .+ are cooling down/i.test(errText) ||
            (currentModel.startsWith("explabs/") && EXPLABS_ACCOUNT.test(errText));
          const isGeoBlocked = GEO_BLOCKED.test(errText);
          const isBlocked = status === 403 || isPaymentRequired || isGeoBlocked || (currentModel.startsWith("opencode-go/") && [401, 402].includes(status)) ||
            /abusive traffic|not available.*network|forbidden/i.test(errText);
          const isComboIssue = /combo.*timeout|upstream.*stream.*failed|maximum.*retry.*limit|production no readiness|all targets were skipped|no compatible targets for chat/i.test(errText);
          const isProviderOutage = Boolean(providerOutageCooldown(currentModel, errText, [currentModel]));
          const isInternal = status >= 500 || errType === "provider.internal" || errType === "provider.invalid-output" ||
            EMBEDDED_5XX_RE.test(errText) || SERVICE_UNAVAILABLE_RE.test(errText) || isProviderOutage ||
            /internal|failed with http/i.test(errText) || isComboIssue;
          const isTtfbTimeout = TTFB_TIMEOUT_RE.test(errText);
          const isStall = isTtfbTimeout || /sse read timed out|stream idle timeout|stream stall timeout|chunk timeout|idle timeout/i.test(errText);
          const isEmptyResponse = errType === "empty-response" || EMPTY_RESPONSE_RE.test(errText);
          const isConnRefused = /connectionrefused|unable to connect|econnrefused/i.test(errText) || errType === "provider.transport" || INFRA_TRANSPORT_RE.test(errText);
          const isLocalOmniRefused = currentModel.startsWith("omniroute/") && /connectionrefused|unable to connect|econnrefused/i.test(errText);
          const isThoughtSignature = /thought_signature|thought-signatures|missing.*thought/i.test(errText);
          const isTooLargeForModel = status === 413 || /request too large for model|tokens per minute \(TPM\): limit/i.test(errText);
          const { media: isMediaLimit, overflow: isContextOverflow } = classify(status, errType, errText);

          // Dynamic Unsupported-Parameter Self-Healing: learn unknown/invalid parameters, persist atomically,
          // and retry the SAME model immediately without cooling down or failing over to a weaker model.
          const mayHaveBadParam = !isQuota && !isFreeCap && !isAuthError && !isBlocked && !isModelUnavailable &&
            !isContextOverflow && !isMediaLimit && !isEmptyResponse &&
            (status === 400 || status === 422 || /unknown (?:request )?(?:parameter|field|argument|option|property|name)|unrecognized request argument|extra (?:inputs|fields) (?:are )?not permitted|extra_forbidden|additional properties are not allowed|(?:unsupported|invalid|unexpected) (?:request )?(?:parameter|field|argument|option|property)|is not (?:a )?(?:supported|valid|recognized|allowed)/i.test(errText));
          const badParams = mayHaveBadParam ? extractUnsupportedParams(errText) : [];
          if (badParams.length && currentModel) {
            let anyNewlyLearned = false;
            for (const bp of badParams) {
              if (recordUnsupportedParam(currentModel, bp, getDir()).newlyLearned) anyNewlyLearned = true;
            }
            if ((anyNewlyLearned && prevParamRetries < 4) || (!anyNewlyLearned && attempt < 2 && prevParamRetries === 0)) {
              capMap(sameModelRetries, retryKey, { count: consecutiveSame, paramCount: prevParamRetries + 1, at: nowMs });
              log(`${event.sessionID} learned unsupported parameter(s) '${badParams.join(", ")}' for ${currentModel}; retrying same model without cooldown`);
              if (event.decision) { event.decision.retry = true; event.decision.delay = 0; }
              return;
            }
          }

          const policy = loadZenithConfig();
          const freePolicy = freeChorePolicy(event.agent, policy);
          const onPaid = !freePolicy && isPaidOrPlanModel(currentModel, policy);
          const onStrong = isStrong(currentModel, policy, getDir());
          const isTransientBlip = isStall || status === 408 || status === 502 || status === 503 || status === 504 || status === 524 ||
            /timed?\s*out|etimedout|econnreset|connection\s+reset|epipe|socket hang up|fetch failed|network error|unexpected end|premature close|stream.*(?:reset|aborted|closed)|UND_ERR_(?:HEADERS|BODY|CONNECT)_TIMEOUT/i.test(errText) ||
            (isConnRefused && !isLocalOmniRefused) ||
            (status === 200 && !isQuota && !isBlocked && !isFreeCap && !isAuthError && !isModelUnavailable && !isContextOverflow && !isTooLargeForModel && !isMediaLimit && !isThoughtSignature && !isEmptyResponse);

          if (attempt < 2 && !isTtfbTimeout && !isEmptyResponse && !isAuthError && !isProviderOutage && (isStall || ((onPaid || onStrong) && isTransientBlip && !isQuota && !isBlocked && !isFreeCap && !isModelUnavailable && !isLocalOmniRefused))) {
            capMap(sameModelRetries, retryKey, { count: consecutiveSame + 1, paramCount: prevParamRetries, at: nowMs });
            log(`${event.sessionID} ${currentModel} transient ${isStall ? "stall" : "timeout/network blip"} (attempt ${attempt}): retrying the same model once`);
            if (event.decision) { event.decision.retry = true; event.decision.delay = 1000; }
            return;
          }

          if (isMediaLimit) {
            const level = tighten(event.sessionID);
            log(`${event.sessionID} media limit: ${level ? `image budget halved (level ${level}), retrying` : "no images left to cut, stopping this request"}`);
            if (event.decision) { event.decision.retry = !!level; event.decision.delay = 0; }
            return;
          }

          if (isThoughtSignature || isContextOverflow) {
            const curWin = modelContextWindow(currentModel);
            let ctxMsgs = null;
            let activeTokOverflow = 0;
            if (typeof api.session?.context === "function") {
              try {
                ctxMsgs = (await api.session.context({ sessionID: event.sessionID })) || [];
                activeTokOverflow = computeActiveContextTokens(ctxMsgs, await getSessionInfo(api, event.sessionID));
              } catch {}
            }
            const compactRes = await tryAutoCompact(api, event.sessionID, {
              messages: ctxMsgs,
              activeTokens: activeTokOverflow,
              targetWindow: curWin,
              hardOverflow: isContextOverflow,
              reason: isThoughtSignature ? "thought signature" : "context overflow",
            });
            if (compactRes.compacted) {
              log(`compacted ${event.sessionID} (${isThoughtSignature ? "thought signature" : "context overflow"})`);
              if (event.decision) {
                event.decision.retry = true;
                event.decision.delay = 0;
              }
              return;
            }
            if (compactRes.blocked) {
              log(`${event.sessionID} ${isThoughtSignature ? "thought signature" : "context overflow"} blocked by compaction circuit breaker: continuing with failover`);
            }
          }

          const isClientError = status >= 400 && status < 500 &&
            !isQuota && !isBlocked && !isContextOverflow && !isTooLargeForModel && !isAuthError && !isModelUnavailable && !isEmptyResponse && status !== 408;
          if (isAuthError && attempt >= 1) {
            const provParts = currentModel.split("/");
            const toCool = (provParts[0] === "omniroute" && provParts.length === 2 && !isMissingKey)
              ? [currentModel]
              : missingKeyModels(currentModel, allKnownModels([currentModel]));
            coolAll(toCool.length ? toCool : [currentModel], isMissingKey ? "missing key" : "auth error (401)", 600);
          }
          const cooledOmniRefused = currentModel.startsWith("omniroute/") && attempt >= 1 &&
            (/connectionrefused|unable to connect|econnrefused/i.test(errText) || errType === "provider.transport");
          if (cooledOmniRefused) {
            const omniModels = allKnownModels([currentModel]).filter((m) => m.startsWith("omniroute/"));
            if (omniModels.length) coolAll(omniModels, "gateway unreachable", 30);
            wakeOmniRoute();
          }
          if (isModelUnavailable && attempt >= 1) {
            coolAll([currentModel], "model unavailable", MODEL_UNAVAILABLE_COOLDOWN_S);
          }
          if (isGeoBlocked && attempt >= 1) {
            coolAll([currentModel], "region/geo blocked", MODEL_UNAVAILABLE_COOLDOWN_S);
          }
          const transientStrongStream = status === 200 && onStrong && !isQuota && !isBlocked && !isInternal && !isStall && !isContextOverflow && !isTooLargeForModel && !isConnRefused && !isEmptyResponse;
          const shouldFailover = isFreeCap || (isAuthError && attempt >= 1) || (isModelUnavailable && attempt >= 1) || (isEmptyResponse && attempt >= 1) ||
            (transientStrongStream ? attempt >= 2 : (attempt >= 2 && !isClientError)) ||
            (attempt >= 1 && (isQuota || isBlocked || isInternal || isStall || isContextOverflow || isTooLargeForModel ||
                              isConnRefused || isThoughtSignature));
          if (!shouldFailover) return;

          const retryAfterS = extractRetryAfterSeconds(event.error, errText);
          const knownRetryModels = allKnownModels([currentModel]);
          const acct = accountLimit(errText, knownRetryModels, new Date(), currentModel, errType, event.error?.retryAfterMs || (retryAfterS ? retryAfterS * 1000 : 0));
          const outage = !acct ? providerOutageCooldown(currentModel, errText, knownRetryModels, retryAfterS) : null;
          if (acct) {
            coolAll(acct.models, "account limit", acct.seconds);
            log(`${acct.what} is out for every model (${acct.models.length} routes) for ${Math.round(acct.seconds / 60)} min; skipping them all`);
          } else if (outage) {
            coolAll(outage.models, outage.why, outage.seconds);
            log(`${outage.what}: cooling ${outage.models.length} route(s) for ${Math.round(outage.seconds / 60)} min`);
          } else if (isPaymentRequired) {
            const prov = currentModel.split("/")[0];
            const toCool = (prov === "google-ai-plan" || prov === "explabs")
              ? allKnownModels([currentModel]).filter((m) => m.startsWith(`${prov}/`))
              : [currentModel];
            coolAll(toCool, "HTTP 402 payment/quota required", 6 * 3600);
            log(`HTTP 402 on ${currentModel}; cooling ${toCool.length} route(s) for 360 min`);
          } else if (!isFreeCap && !isMissingKey && !isModelUnavailable && !isAuthError && !cooledOmniRefused && !isGeoBlocked) {
            if (isQuota && retryAfterS) {
              coolAll([currentModel], `provider rate-limit/cooldown (${retryAfterS}s)`, retryAfterS);
              log(`${currentModel} rate-limit/cooldown: honoring provider retryAfter ${retryAfterS}s (${Math.round(retryAfterS / 60)} min)`);
            } else {
              recordFailure(currentModel, isEmptyResponse ? "empty response" : `provider failure: status ${Number(status) || 0}`);
            }
          }
          const cat = categoryFor(event.agent, currentModel);
          const stNow = cooldownState();
          const goOut = goMeterExhausted();
          const skipFreePool = isFreeCap || opencodeFreeCapped({ now: Date.now(), configDir: getDir(), state: stNow, policy });
          const isCooling = (m) => Number(stNow[m]?.cooldown_until) > Date.now() / 1000 ||
            (goOut && String(m).startsWith("opencode-go/")) ||
            (skipFreePool && isOpencodeFreeModel(m));

          let retryMsgs = [];
          if (typeof api.session?.context === "function") {
            try { retryMsgs = (await api.session.context({ sessionID: event.sessionID })) || []; } catch {}
          }
          const turn = userTurnID(retryMsgs);
          const prevSw = recentSwitch.get(event.sessionID);
          if (prevSw && prevSw.from === currentModel && nowMs - prevSw.at < 15_000 &&
              (turn == null || prevSw.turn == null || turn === prevSw.turn)) {
            prevSw.stuckCount = (prevSw.stuckCount || 0) + 1;
            if (attempt >= 3 || prevSw.stuckCount >= 2) {
              log(`${event.sessionID} in-flight retry stuck on ${currentModel} after switch to ${prevSw.to} (attempt ${attempt}) — stopping retry loop`);
              if (event.decision) event.decision.retry = false;
              return;
            }
          }
          const retrySessionInfo = await getSessionInfo(api, event.sessionID);
          const activeTokens = computeActiveContextTokens(retryMsgs, retrySessionInfo);
          const ladderData = ladders();
          const requireVision = cat === "vision" || (hasImageInput(retryMsgs) && !hasVisionTranscript(retryMsgs));

          const selectRetryCandidate = (wantVision) => {
            let cand = null;
            if (onPaid) {
              cand = paidFallback(currentModel, ladderData, isCooling, policy, cat, activeTokens, { requireVision: wantVision });
              if (cand) log(`paid model ${currentModel} failed: next paid ladder route ${cand}`);
            }
            if (!cand) {
              cand = isStrong(currentModel, policy, getDir()) ? strongModel(currentModel, { avoidCooling: true, freeOnly: true }) : null;
              if (!allowed(cand, "fallback", { ...policy, routingProfile: "free-only" })) cand = null;
              if (cand && isCooling(cand)) cand = null;
              if (cand && wantVision && !checkVisionModel(cand, getDir())) cand = null;
              if (cand && activeTokens > 0 && modelContextWindow(cand, ladderData.meta) * 0.70 < activeTokens) {
                const wider = nextModel(currentModel, event.agent, skipFreePool, activeTokens, ladderData.meta, { requireVision: wantVision });
                if (wider && modelContextWindow(wider, ladderData.meta) * 0.70 >= activeTokens) {
                  cand = wider;
                }
              }
              if (cand) log(`strong model ${currentModel} failed: next strong route ${cand}`);
            }
            if (!cand && onStrong) {
              const chain = chainFor(cat, freePolicy ?? policy);
              const usable = chain.filter((m) => m !== currentModel && !isStrong(m, policy, getDir()) && !isCooling(m)
                && !((isFreeCap || skipFreePool) && isOpencodeFreeModel(m)));
              cand = pickWindowAwareCandidate(usable, { activeTokens, meta: ladderData.meta, requireVision: wantVision });
              if (cand) log(`no strong route left after ${currentModel}: ladder head ${cand}`);
            }
            cand ||= nextModel(currentModel, event.agent, skipFreePool, activeTokens, ladderData.meta, { requireVision: wantVision });
            if (!cand && !skipFreePool && onPaid) {
              const pn = paidNeighbor(currentModel, ladderData, isCooling, policy);
              if (pn && (!wantVision || checkVisionModel(pn, getDir()))) {
                cand = pn;
                log(`user-picked ${currentModel} failed: staying on paid tier -> ${pn}`);
              }
            }
            return cand;
          };

          let next = selectRetryCandidate(requireVision);
          if (!next && requireVision) {
            next = selectRetryCandidate(false);
          }
          if (next && !reserveSwitch(event.sessionID, retryMsgs, currentModel, next)) {
            if (event.decision) event.decision.retry = false;
            return;
          }
          if (requireVision && next && !checkVisionModel(next, getDir()) && event.sessionID) {
            capMap(pendingVisionGuard, event.sessionID, { model: next, at: Date.now() });
            log(`${event.sessionID} zero healthy vision models; falling back to text-only ${next} with [VISION_UNAVAILABLE_GUARD]`);
          }
          if (onPaid && next && isFreeModel(next, policy)) {
            if (!paidReturn.has(event.sessionID)) {
              capMap(paidReturn, event.sessionID, { preferred: currentModel, at: Date.now() });
            }
            log(`${event.sessionID} paid ladder exhausted; using free ${next} until a paid model recovers`);
          }
          if (!next) {
            const chain = chainFor(categoryFor(event.agent, currentModel), freePolicy ?? policy);
            const soon = soonestReset(chain, (m) => m === currentModel ||
              (isFreeCap && m.startsWith("opencode/") && /-free$/.test(m)) ||
              (skipFreePool && isOpencodeFreeModel(m)));
            if (soon && soon.s <= WAIT_FOR_RESET_S) {
              if (!reserveSwitch(event.sessionID, retryMsgs, currentModel, soon.m)) {
                if (event.decision) event.decision.retry = false;
                return;
              }
              log(`every model is resting; waiting ${Math.round(soon.s)} s for ${soon.m}`);
              await api.session.switchModel({ sessionID: event.sessionID, model: toModelObj(soon.m) });
              if (event.decision) { event.decision.retry = true; event.decision.delay = Math.ceil(soon.s * 1000) + 3000; }
              return;
            }
            log(`every model in ${categoryFor(event.agent, currentModel)} is resting (first back in ${soon ? Math.round(soon.s / 60) : "?"} min); stopping this request`);
            if (event.decision) event.decision.retry = false;
            return;
          }

          const targetWindow = modelContextWindow(next, ladderData.meta);
          const cliff = prepareFailoverPayload(retryMsgs, {
            activeTokens,
            targetModel: next,
            targetWindow,
            prevModel: currentModel,
          });
          if (cliff.stage > 0) {
            log(`session ${event.sessionID} at ${activeTokens} tokens (safe ${cliff.targetSafeBudget} for ${targetWindow} window, stage ${cliff.stage}/${cliff.action}) — applying cliff protection before switch`);
            const compactRes = await tryAutoCompact(api, event.sessionID, {
              messages: retryMsgs,
              activeTokens,
              targetWindow,
              hardOverflow: false,
              reason: `pre-switch-stage-${cliff.stage}`,
            });
            if (!compactRes.compacted && event.sessionID) {
              capMap(pendingCliffPayload, event.sessionID, {
                targetModel: next,
                targetWindow,
                targetSafeBudget: cliff.targetSafeBudget,
                prevModel: currentModel,
                stage: cliff.stage,
                action: cliff.action,
                messages: cliff.messages,
                at: Date.now(),
              });
            }
          }

          const downgradedRetry = recordDowngradeIfNeeded(event.sessionID, currentModel, next, policy, ladderData.meta, getDir());
          if (!downgradedRetry) clearDowngradeIfRecovered(event.sessionID, next, policy, getDir());
          log(`failing over ${currentModel} -> ${next} (attempt ${attempt}, status ${status})`);
          sameModelRetries.delete(retryKey);
          capMap(recentSwitch, event.sessionID, { from: currentModel, to: next, at: Date.now(), turn, stuckCount: 0 });
          if (event.sessionID) capMap(sessionModels, event.sessionID, next);
          await api.session.switchModel({ sessionID: event.sessionID, model: toModelObj(next) });

          if (event.decision) {
            event.decision.retry = true;
            event.decision.delay = 0;
          }
        } catch (err) {
          log(`retry hook error: ${err.message}`);
          if (event?.decision && event.attempt >= 2) event.decision.retry = false;
        }
      }),

      // Clean turn-boundary cross-provider paid failback, plus legacy error fallback for test mocks
      // that emit experimental.idle with finish === "error".
      api.session.hook("experimental.idle", async (ev) => {
        if (ev?.sessionID) clearTtfbForSession(ev.sessionID);
        if (process.env.OPENCODE_NO_FAILOVER === "1") return;
        try {
          const messages = await api.session.context({ sessionID: ev.sessionID });
          const last = (messages || []).filter((m) => m?.type === "assistant").at(-1);
          if (!last) return;

          if (last.finish !== "error" || !last.error) {
            const cur = parseModel(last.model);
            const cfg = loadZenithConfig();
            if (cur && isPaidOrPlanModel(cur, cfg)) {
              clearDowngradeIfRecovered(ev.sessionID, cur, cfg, getDir());
            }
            const ret = paidReturn.get(ev.sessionID);
            if (ret && !isPinned(ev.sessionID)) {
              if (freeChorePolicy(last.agent, cfg) || isPaidModel(cur, cfg)) {
                paidReturn.delete(ev.sessionID);
              } else if (cur && isFreeModel(cur, cfg)) {
                const st = cooldownState();
                const goOut = goMeterExhausted();
                const isCooling = (m) => Number(st[m]?.cooldown_until) > Date.now() / 1000 ||
                  (goOut && String(m).startsWith("opencode-go/"));
                const target = (ret.preferred && allowed(ret.preferred, "fallback", cfg) && !isCooling(ret.preferred))
                  ? ret.preferred
                  : paidFallback("", ladders(), isCooling, cfg, categoryFor(last.agent || "build", cur));
                if (target && target !== cur) {
                  paidReturn.delete(ev.sessionID);
                  clearDowngradeIfRecovered(ev.sessionID, target, cfg, getDir());
                  log(`${ev.sessionID} idle paid failback: ${cur} -> ${target}`);
                  await api.session.switchModel({ sessionID: ev.sessionID, model: toModelObj(target) });
                }
              }
            }
            return;
          }

          await recoverFailedSession(ev.sessionID, last.error, messages);
        } catch (err) {
          log(`idle failover hook error: ${err.message}`);
        }
      }),
    ];

    // OpenCode v2.6.7+: experimental.idle never runs after failure or interruption; subscribe to session.execution.failed.
    if (typeof api.event?.subscribe === "function") {
      (async () => {
        try {
          for await (const ev of api.event.subscribe({ types: ["session.execution.failed"], signal: controller.signal })) {
            if (controller.signal.aborted) break;
            if (ev?.type && ev.type !== "session.execution.failed") continue;
            const sid = ev?.data?.sessionID || ev?.sessionID || ev?.properties?.sessionID;
            const errObj = ev?.data?.error || ev?.error || ev?.properties?.error;
            const eventMeta = {
              messageID: ev?.data?.messageID || ev?.data?.messageId || ev?.messageID || ev?.properties?.messageID || null,
              model: ev?.data?.model || ev?.model || ev?.properties?.model || null,
            };
            if (sid) await recoverFailedSession(sid, errObj, null, eventMeta);
          }
        } catch (err) {
          if (!controller.signal.aborted) log(`execution.failed listener error: ${err?.message || err}`);
        }
      })();
    }

    await Promise.all(hookPromises);
    return () => {
      controller.abort();
      for (const entry of [...ttfbActiveEntries]) entry.dispose();
    };
  },
};
