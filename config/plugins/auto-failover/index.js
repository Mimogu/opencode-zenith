import fs from "fs";
import { allowed, isFreeModel, isPaidModel, loadZenithConfig } from "../../lib/zenith-config.mjs";
import path from "path";
import { execFile, execFileSync } from "child_process";

import { fileURLToPath } from "url";
import { strongModel, isStrong, isPinned } from "../context-engine/strong-model.mjs";
import { balancedTarget } from "../../lib/balanced.mjs";
import { tighten, MEDIA_LIMIT } from "../context-engine/media.mjs";
import { tryClaim } from "../context-engine/nudge-gate.mjs";

// Default config dir = two levels above this file (plugins/auto-failover/index.js); overridden by OPENCODE_CONFIG_DIR
const SELF_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const getDir = () => process.env.OPENCODE_CONFIG_DIR || SELF_DIR;
const laddersFile = () => path.join(getDir(), "ladders.json");
const cooldownFile = () => path.join(getDir(), ".cooldown_state.json");
const logFile = () => path.join(getDir(), "failover.log");
const oclibDir = () => (fs.existsSync(path.join(getDir(), "oclib.py")) ? getDir() : SELF_DIR);
export const omnirouteUrl = () => (process.env.OMNIROUTE_URL || "http://127.0.0.1:20128").replace(/\/+$/, "");

// "python3" is a Microsoft Store stub on Windows
const PYTHON = process.platform === "win32" ? "python" : "python3";

const DEFAULT_CONTEXT = 200000;
const WAIT_FOR_RESET_S = 900; // wait this long for a resting model instead of stopping the request
const MAX = 300;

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

const AGENT_CATEGORY = {
  build: "build",
  coder: "build",
  architect: "plan",
  planner: "plan",
  "refactor-cleaner": "build",
  "build-error-resolver": "build",
  "tdd-guide": "build",
  "e2e-runner": "build",
  "harness-optimizer": "build",
  browser: "build",
  explorer: "explore",
  explore: "explore",
  "docs-lookup": "explore",
  "doc-updater": "explore",
  verifier: "review",
  review: "review",
  "code-reviewer": "review",
  "security-reviewer": "review",
  "database-reviewer": "review",
  "thermo-review": "review",
  "thermo-quality-review": "review",
  "comment-sicko": "review",
  quick: "quick",
  text: "quick",
  breakwater: "breakwater",
};

function log(msg) {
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

export const NON_CHAT_MODEL = /(?:^|\/)(?:omni-image|.*(?:image-gen|imagen|flux|veo|seedance|whisper|tts|embed|rerank|moderation|guard).*)$/i;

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

function chainFor(category) {
  return fallbackChain(ladders().categories?.[category], loadZenithConfig());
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
 *  (or returning a paid session from temporary free fallback once cooldown expires). */
export function paidFallback(cur, data, isCooling = () => false, policy = loadZenithConfig(), category = "build") {
  const ranked = data?.paid?.categories?.[category] || data?.paid?.categories?.build || [];
  const candidates = [...new Set([...(policy?.paidModels || []), ...ranked])];
  return candidates.find((m) => m !== cur && isPaidModel(m, policy) &&
    allowed(m, "fallback", policy) && !isCooling(m)) || null;
}

/** True when `state/subscription.json` (fresh within 15 min) reports an exhausted OpenCode Go meter. */
export function goMeterExhausted(now = Date.now(), subPath = path.join(getDir(), "state/subscription.json")) {
  try {
    const st = JSON.parse(fs.readFileSync(subPath, "utf-8"));
    if (!Number.isFinite(st?.checked) || now - st.checked > 15 * 60_000 || !Array.isArray(st.meters)) return false;
    return st.meters.some((m) => (m?.limited === true || Number(m?.percent) >= 100) &&
      (!Number.isFinite(m?.resetsAt) || m.resetsAt > now));
  } catch { return false; }
}

function cooldownState() {
  try {
    return JSON.parse(fs.readFileSync(cooldownFile(), "utf-8"));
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
  if (agent && AGENT_CATEGORY[agent]) return AGENT_CATEGORY[agent];
  for (const cat of ["build", "plan", "explore", "review", "quick"]) {
    if (chainFor(cat).includes(currentModel)) return cat;
  }
  return "build";
}

function nextModel(currentModel, agent, isFreeCap = false) {
  const category = categoryFor(agent, currentModel);
  const preferred = chainFor(category);
  const chain = preferred.length ? preferred : chainFor("build");
  const idx = chain.indexOf(currentModel);
  const candidates = idx >= 0 ? chain.slice(idx + 1) : chain;
  const state = cooldownState();
  const now = Date.now() / 1000;

  for (const candidate of candidates) {
    if (candidate === currentModel) continue;
    // When free-tier account quota is reached, skip all other opencode free-tier models
    if (isFreeCap && candidate.startsWith("opencode/") && /-free$/.test(candidate)) continue;
    const info = state[candidate];
    if (!info || !info.cooldown_until || now >= info.cooldown_until) return candidate;
  }

  // If under an account-wide free cap, jump to the first available non-free model in the chain
  if (isFreeCap) {
    for (const candidate of chain) {
      if (candidate.startsWith("opencode/") && /-free$/.test(candidate)) continue;
      const info = state[candidate];
      if (!info || !info.cooldown_until || now >= info.cooldown_until) return candidate;
    }
  }

  return null; // every candidate is cooling: the caller waits for the soonest reset or gives up
}

export const CONTENT_REJECTED = /content safety|input rejected|safety screening|content[-_ ]policy|policy violation/i;
export const SAFETY_PRONE = /claude-|antigravity\/|agy\/|^omniroute\/omni-(code|review)$/i;
export function isSafetyProne(model) { return SAFETY_PRONE.test(String(model || "")); }

/** Next usable model for a safety-rejected request: the category chain in order, safety-prone
 *  routes skipped, cooling routes skipped. Falls back to any non-prone route in the chain. */
export function nextSafetyModel(currentModel, agent, chainArg, policy = loadZenithConfig(), stateArg) {
  const chain = fallbackChain(chainArg ?? ladders().categories?.[categoryFor(agent, currentModel)], policy);
  if (!chain.length) return null;
  const state = stateArg ?? cooldownState();
  const now = Date.now() / 1000;
  const usable = (m) => m !== currentModel && !isSafetyProne(m) && !(state[m]?.cooldown_until > now);
  const idx = chain.indexOf(currentModel);
  const after = idx >= 0 ? chain.slice(idx + 1) : chain;
  return after.find(usable) || chain.find(usable) || null;
}

/** The model in `chain` whose cooldown ends first, and in how many seconds. */
function soonestReset(chain, skip = () => false) {
  const st = cooldownState();
  const now = Date.now() / 1000;
  return chain.filter((m) => !skip(m)).map((m) => ({ m, s: Math.max(0, Number(st[m]?.cooldown_until || 0) - now) }))
    .sort((a, b) => a.s - b.s)[0] || null;
}

const COMPACT_MAX = 2, COMPACT_WINDOW_MS = 10 * 60_000;
const compactions = new Map(); // sessionID -> [timestamps]
export function mayCompact(sessionID, now = Date.now()) {
  const recent = (compactions.get(sessionID) || []).filter((t) => now - t < COMPACT_WINDOW_MS);
  if (recent.length >= COMPACT_MAX) { capMap(compactions, sessionID, recent); return false; }
  recent.push(now);
  capMap(compactions, sessionID, recent);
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
export const MODEL_UNAVAILABLE = /model(?:\s+is)?\s+unavailable|no endpoints found|not available in the active live catalog|model.{0,30}(not found|does not exist)/i;
export const CHATGPT_LIMIT = /chatgpt usage limit|subscription_sharing_usage_limit_exceeded|usage limit reached/i;
const missingKeyTold = new Set();
function missingKeyNotice(provider) {
  if (missingKeyTold.has(provider)) return;
  capSet(missingKeyTold, provider);
  log(`no API key for ${provider} in this process; check the provider environment`);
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

const RECORD_FAIL_PY = `
import sys
sys.path.insert(0, sys.argv[1])
import oclib
oclib.LEDGER_PATH = sys.argv[2]
oclib.ledger_record(sys.argv[3], False, sys.argv[4])
`;

function writeCooldownFallback(models, why, seconds) {
  const file = cooldownFile();
  const st = cooldownState();
  const now = Date.now() / 1000;
  for (const m of models) {
    const prev = st[m] || {};
    const backoff = seconds ?? Math.min(3600, Math.max(60, (Number(prev.backoff) || 30) * 2));
    st[m] = {
      failures: (Number(prev.failures) || 0) + 1,
      backoff,
      cooldown_until: now + backoff,
      last_error: String(why || "Request failed").slice(0, 120),
    };
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(st, null, 2));
  } catch {}
}

function recordFailure(model, err) {
  const dir = oclibDir();
  if (!fs.existsSync(path.join(dir, "oclib.py"))) {
    writeCooldownFallback([model], err, null);
    return;
  }
  try {
    execFileSync(
      PYTHON,
      ["-c", RECORD_FAIL_PY, dir, cooldownFile(), model, String(err || "Request failed").slice(0, 120)],
      { timeout: 10000, stdio: "ignore" }
    );
  } catch {}
}

// ---------------------------------------------------------------- account-wide limits
const BATCH_COOL_PY = `
import sys, json
sys.path.insert(0, sys.argv[1])
import oclib
oclib.LEDGER_PATH = sys.argv[2]
for m in json.loads(sys.argv[3]):
    oclib.ledger_record(m, False, sys.argv[4], int(sys.argv[5]))
`;

function allKnownModels(extra = []) {
  const data = ladders();
  const cats = data.categories || {};
  const paidCats = data.paid?.categories || {};
  const cfg = loadZenithConfig();
  let declared = [];
  try {
    const provs = JSON.parse(fs.readFileSync(path.join(getDir(), "opencode.json"), "utf-8")).providers || {};
    for (const p of ["omniroute", "explabs", "openai", "opencode-go"]) {
      declared.push(...Object.keys(provs[p]?.models || {}).map((m) => `${p}/${m}`));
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

function resetSeconds(msg) {
  const m = String(msg).match(/reset(?:s)? (?:after|in) (?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?/i);
  if (!m || !(m[1] || m[2] || m[3])) return null;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

export const EXPLABS_ACCOUNT = /free_limit_reached|card_required|free_tier_requires_payment|verify with a payment method|insufficient[_ ](credits|balance)/i;
export function accountLimit(errMsg, models = allKnownModels(), now = new Date(), current = "", errType = "", retryAfterMs = 0) {
  const msg = String(errMsg || "");
  if (freeAccountCapped(current, errType, msg)) {
    const secs = Number.isFinite(retryAfterMs) && retryAfterMs > 0
      ? Math.min(5400, Math.max(300, Math.ceil(retryAfterMs / 1000)))
      : 1800;
    return { what: "OpenCode free tier cap", seconds: secs,
      models: models.filter((m) => /^opencode\/[^/]+-free$/.test(m)) };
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

function coolAll(models, why, seconds) {
  if (!models.length) return;
  const dir = oclibDir();
  if (!fs.existsSync(path.join(dir, "oclib.py"))) {
    writeCooldownFallback(models, why, Math.ceil(seconds));
    return;
  }
  try {
    execFileSync(
      PYTHON,
      ["-c", BATCH_COOL_PY, dir, cooldownFile(), JSON.stringify(models), String(why).slice(0, 120), String(Math.ceil(seconds))],
      { timeout: 15000, stdio: "ignore" }
    );
  } catch (e) { log(`account cooldown write failed: ${e.message}`); }
}

export function freeAccountCapped(model, type, message) {
  return /^opencode\/[^/]+-free$/.test(model) &&
    (type === "provider.free-limit" || type === "provider.go-active" ||
      /free usage limit|FreeLimitGoActiveError|OpenCode Go is active|free (?:tier|messages?) (?:quota |limit )?(?:reached|exhausted|exceeded)/i.test(message));
}

export const BIG_INPUT_CHARS = 60_000;
export const BIG_INPUT_AVOID = new Set(["opencode/flint-40b-free", "opencode/flint-v1.1-free"]);
export const BIG_INPUT_CONTEXT = 1_000_000;
export function bigInputModel(current, userChars, chain, cooling = new Set(), meta = {}) {
  if (!BIG_INPUT_AVOID.has(current) || userChars < BIG_INPUT_CHARS) return null;
  const provider = current.split("/")[0];
  return chain.find((m) => m !== current && !BIG_INPUT_AVOID.has(m) && m.startsWith(`${provider}/`) && !cooling.has(m)
    && Number(meta[m]?.context || 0) >= BIG_INPUT_CONTEXT) || null;
}

export const STALL_MS = Number(process.env.OPENCODE_STALL_MS) || 120_000;
export const PROGRESS = /"(content|reasoning_content|reasoning|text|thinking|partial_json|arguments|delta_text)"\s*:\s*"(?!")|"tool_calls"\s*:\s*\[\s*\{|"finish_reason"\s*:\s*"|"type"\s*:\s*"(message_stop|content_block_start)"|\[DONE\]/;
export function watchStream(body, { stallMs = STALL_MS, onStall = () => {}, isProgress = (s) => PROGRESS.test(s), now = () => Date.now(), tickMs = 5000 } = {}) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let last = now(), timer = null, finished = false;
  return new ReadableStream({
    start(controller) {
      const check = () => {
        if (finished) return;
        if (now() - last >= stallMs) {
          finished = true;
          onStall(now() - last);
          reader.cancel().catch(() => {});
          controller.error(new Error(`stream idle timeout: no output for ${Math.round((now() - last) / 1000)} s`));
          return;
        }
        timer = setTimeout(check, tickMs);
      };
      timer = setTimeout(check, tickMs);
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (finished) return;
        if (done) { finished = true; clearTimeout(timer); controller.close(); return; }
        if (isProgress(decoder.decode(value, { stream: true }))) last = now();
        controller.enqueue(value);
      } catch (e) {
        if (!finished) { finished = true; clearTimeout(timer); controller.error(e); }
      }
    },
    cancel(reason) { finished = true; clearTimeout(timer); return reader.cancel(reason); },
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

async function getSessionUsedTokens(api, sessionID) {
  const session = await getSessionInfo(api, sessionID);
  const used = session?.tokens?.input || session?.tokens_input || session?.tokensInput || 0;
  if (used > 0) return used;
  if (typeof api.session?.context === "function") {
    try {
      const msgs = await api.session.context({ sessionID });
      const lastA = (msgs || []).filter((m) => m?.type === "assistant").at(-1);
      return lastA?.tokens?.input || lastA?.tokens_input || lastA?.tokensInput || 0;
    } catch {}
  }
  return 0;
}

export default {
  id: "auto-failover",
  async setup(api) {
    if (!api.session || !api.session.hook) {
      log("api.session.hook unavailable in this build — failover disabled");
      return;
    }

    const controller = new AbortController();
    let goPausedUntil = 0;
    const paidReturn = new Map(); // sessionID -> { preferred, at }
    const recentSwitch = new Map(); // sessionID -> { from, to, at }
    const freshStep = new Set(); // sessionID currently on first step of turn
    const seenSteps = new Set(); // sessionIDs that have observed experimental.step
    const handledIdleErrors = new Set(); // `${sessionID}:${errorKey}` deduplication across execution.failed + idle

    const recoverFailedSession = async (sessionID, errObj = null, preloadedMessages = null) => {
      if (process.env.OPENCODE_NO_FAILOVER === "1" || !sessionID) return false;
      try {
        const messages = preloadedMessages ?? (await api.session.context?.({ sessionID }) || []);
        const last = (messages || []).filter((m) => m?.type === "assistant").at(-1);
        const error = errObj || last?.error;
        if (!error) return false;

        const errType = error.type || "";
        const status = Number(error.status) || 0;
        const errMsg = error.message || "";
        const errBody = typeof error.response?.body === "string" ? error.response.body : "";
        const errText = errBody ? `${errMsg}\n${errBody}` : errMsg;

        const isLimit = errType === "provider.chatgpt-limit" || errType === "provider.quota" ||
          errType === "provider.rate-limit" || errType === "provider.free-limit" ||
          errType === "provider.go-active" || status === 429 || CHATGPT_LIMIT.test(errText) ||
          /FreeLimitGoActiveError|OpenCode Go is active|rate limit|quota|usage limit|limit reached|limit_exceeded|insufficient[_ ]credits/i.test(errText) ||
          EXPLABS_ACCOUNT.test(errText);
        const isNoRoute = errType === "provider.no-route" || status === 404 || MODEL_UNAVAILABLE.test(errText) ||
          /no compatible targets for chat/i.test(errText);
        const isConnRefusedIdle = /connectionrefused|unable to connect|econnrefused/i.test(errText) || errType === "provider.transport";
        const isServerFail = status >= 500 || status === 403 || errType === "provider.invalid-output" ||
          (status === 401 && MISSING_KEY.test(errText)) ||
          /combo.*timeout|upstream.*stream.*failed|all targets were skipped/i.test(errText);
        if (!isLimit && !isNoRoute && !isConnRefusedIdle && !isServerFail) return false;

        let currentModel = parseModel(last?.model);
        let agent = last?.agent || "build";
        if (!currentModel) {
          const info = await getSessionInfo(api, sessionID);
          currentModel = parseModel(info?.model);
          if (info?.agent) agent = info.agent;
        }
        const unavailableMatch = isNoRoute ? errText.match(/model(?:\s+is)?\s+unavailable:\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.:/@-]+)/i) : null;
        const unavailableModel = unavailableMatch ? unavailableMatch[1] : "";
        if (!currentModel && unavailableModel) currentModel = unavailableModel;
        if (!currentModel) return false;

        const errorIdentity = last?.id || last?.time?.created || `${currentModel}:${errType}:${errMsg.slice(0, 100)}`;
        const errKey = `${sessionID}:${errorIdentity}`;
        if (handledIdleErrors.has(errKey)) return false;
        capSet(handledIdleErrors, errKey);

        if (currentModel.startsWith("opencode-go/") || unavailableModel.startsWith("opencode-go/") || agent === "balanced") {
          goPausedUntil = Date.now() + 180000;
        }
        const acct = isLimit ? accountLimit(errText, allKnownModels([currentModel]), new Date(), currentModel, errType, error.retryAfterMs || 0) : null;
        if (acct) {
          coolAll(acct.models, "account limit", acct.seconds);
          log(`${acct.what} reached (recovery); cooling ${acct.models.length} route(s) for ${Math.round(acct.seconds / 60)} min`);
        } else if (isNoRoute) {
          const targetToCool = unavailableModel || currentModel;
          coolAll([targetToCool], "model unavailable", 1800);
          log(`model unavailable (recovery): ${targetToCool}; cooling 30 min`);
        } else if (isConnRefusedIdle && currentModel.startsWith("omniroute/")) {
          const omniModels = allKnownModels([currentModel]).filter((m) => m.startsWith("omniroute/"));
          if (omniModels.length) coolAll(omniModels, "gateway unreachable", 30);
          wakeOmniRoute();
          log(`gateway unreachable (recovery): cooling ${omniModels.length} omniroute route(s) for 30 s`);
        } else {
          recordFailure(currentModel, `provider failure (recovery): ${errType || status || "limit"}`);
        }

        const policy = loadZenithConfig();
        const cat = categoryFor(agent, currentModel);
        const stIdle = cooldownState();
        const goOutIdle = goMeterExhausted();
        const isCoolingIdle = (m) => m === unavailableModel ||
          Number(stIdle[m]?.cooldown_until) > Date.now() / 1000 ||
          (goOutIdle && String(m).startsWith("opencode-go/"));
        const onPaidIdle = isPaidModel(currentModel, policy);
        let next = onPaidIdle ? paidFallback(currentModel, ladders(), isCoolingIdle, policy, cat) : null;
        if (!next) {
          next = isStrong(currentModel) ? strongModel(currentModel, { avoidCooling: true }) : null;
          if (!allowed(next, "fallback", { ...policy, routingProfile: "free-only" })) next = null;
          if (next && isCoolingIdle(next)) next = null;
        }
        if (!next) next = nextModel(currentModel, agent, freeAccountCapped(currentModel, errType, errText));
        if (!next || next === currentModel || next === unavailableModel) {
          log(`recovery failover: no available fallback after ${currentModel}`);
          return false;
        }
        if (onPaidIdle && isFreeModel(next, policy) && !paidReturn.has(sessionID)) {
          capMap(paidReturn, sessionID, { preferred: currentModel, at: Date.now() });
        }

        const reasonLabel = isNoRoute ? (errType || "provider.no-route")
          : isConnRefusedIdle ? (errType || "provider.transport")
          : (errType || "limit");
        log(`recovery failing over ${currentModel} -> ${next} (${reasonLabel})`);
        capMap(recentSwitch, sessionID, { from: currentModel, to: next, at: Date.now() });
        await api.session.switchModel({ sessionID, model: toModelObj(next) });
        if (api.session.synthetic) {
          const claim = tryClaim(sessionID, "auto-failover", Date.now());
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
      }
    };

    const hookPromises = [
      api.session.hook("http.response", async (ev) => {
        if (process.env.OPENCODE_NO_STALL_GUARD === "1") return;
        try {
          const r = ev.response;
          if (!r?.body || !/event-stream/i.test(r.headers.get("content-type") || "")) return;
          const test = process.env.OPENCODE_STALL_TEST === "1" ? () => false : undefined;
          ev.response = new Response(watchStream(r.body, {
            ...(test ? { isProgress: test } : {}),
            onStall: (ms) => log(`${ev.sessionID || "?"} stream idle ${Math.round(ms / 1000)} s with no output: ending it so failover can act`),
          }), { status: r.status, statusText: r.statusText, headers: r.headers });
        } catch (e) { log(`stall guard skipped: ${e.message}`); }
      }),

      api.session.hook("experimental.step", (ev) => {
        if (!ev?.sessionID) return;
        capSet(seenSteps, ev.sessionID);
        if (ev.first) capSet(freshStep, ev.sessionID);
        else freshStep.delete(ev.sessionID);
      }),

      api.session.hook("experimental.model.resolve", async (ev) => {
        try {
          if (!ev?.model) return;
          const cur = `${ev.model.providerID}/${ev.model.id}`;
          if (["local", "vision"].includes(ev.agent) && cur.startsWith("omniroute/")) {
            const cfg = loadZenithConfig();
            if (!allowed(cur, "background", cfg)) {
              const free = chainFor("build").filter((m) => allowed(m, "background", cfg));
              const cooldown = cooldownState();
              const backup = free.find((m) => !(cooldown[m]?.cooldown_until > Date.now() / 1000)) ?? free[0];
              // Never leave an excluded pin in place, even when no free route remains.
              ev.model = toModelObj(backup ?? "zenith-blocked/no-authorized-free-model");
              return;
            }
          }
          if (process.env.OPENCODE_NO_FAILOVER === "1" || ev.kind === "title") return;
          const isFirstStep = ev.step !== undefined
            ? !(ev.step > 1)
            : (!seenSteps.has(ev.sessionID) || freshStep.has(ev.sessionID));
          const ret = paidReturn.get(ev.sessionID);
          if (ret && ev.kind === "primary" && isFirstStep && !isPinned(ev.sessionID)) {
            const cfg = loadZenithConfig();
            if (isPaidModel(cur, cfg)) {
              paidReturn.delete(ev.sessionID);
            } else if (isFreeModel(cur, cfg)) {
              const st = cooldownState();
              const goOut = goMeterExhausted();
              const isCooling = (m) => Number(st[m]?.cooldown_until) > Date.now() / 1000 ||
                (goOut && String(m).startsWith("opencode-go/"));
              const target = (ret.preferred && allowed(ret.preferred, "fallback", cfg) && !isCooling(ret.preferred))
                ? ret.preferred
                : paidFallback("", ladders(), isCooling, cfg, categoryFor(ev.agent, cur));
              if (target) {
                paidReturn.delete(ev.sessionID);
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
            const target = balancedTarget(ev, cur, loadZenithConfig(), cooldownState(), goPausedUntil, isPinned);
            if (target) {
              ev.model = toModelObj(target);
              return;
            }
          }
          if (!BIG_INPUT_AVOID.has(cur)) return;
          const messages = await api.session.context({ sessionID: ev.sessionID });
          const user = (messages || []).findLast((m) => m?.type === "user");
          const chars = String(user?.text || "").length;
          const now = Date.now() / 1000;
          const st = cooldownState();
          const resting = new Set(Object.keys(st).filter((m) => Number(st[m]?.cooldown_until || 0) > now));
          const next = bigInputModel(cur, chars, chainFor(categoryFor(ev.agent, cur)), resting, ladders().meta || {});
          if (!next || !allowed(next, "fallback", { ...loadZenithConfig(), routingProfile: "free-only" })) return;
          ev.model = toModelObj(next);
          log(`${ev.sessionID} big input (${chars} chars): ${cur} -> ${next} for this request`);
        } catch (e) { log(`big-input check failed: ${e.message}`); }
      }),

      api.session.hook("retry", async (event) => {
        if (process.env.OPENCODE_NO_FAILOVER === "1") return;
        try {
          const currentModel = parseModel(event.model);
          const attempt = event.attempt || 1;
          const errType = event.error?.type || "";
          const status = event.error?.status || 0;
          const errMsg = event.error?.message || "";
          const errBody = typeof event.error?.response?.body === "string" ? event.error.response.body : "";
          const errText = errBody ? `${errMsg}\n${errBody}` : errMsg;
          if (currentModel.startsWith("opencode-go/") || event.agent === "balanced") {
            goPausedUntil = Date.now() + 180000;
          }

          const prevSw = recentSwitch.get(event.sessionID);
          if (prevSw && prevSw.from === currentModel && Date.now() - prevSw.at < 15_000 && attempt >= 3) {
            log(`${event.sessionID} in-flight retry stuck on ${currentModel} after switch to ${prevSw.to} (attempt ${attempt}) — stopping retry loop`);
            if (event.decision) event.decision.retry = false;
            return;
          }

          const isFreeCap = freeAccountCapped(currentModel, errType, errText);
          if (isFreeCap) {
            const category = categoryFor(event.agent, currentModel);
            const chain = chainFor(category).length ? chainFor(category) : chainFor("build");
            const hasFallback = chain.some((m) => !m.startsWith("opencode/") || !/-free$/.test(m));
            if (!hasFallback) {
              log(`free-tier cap reached; every model in ${category} is free and no gateway fallback — not retrying`);
              if (event.decision) event.decision.retry = false;
              return;
            }
          }

          const isMissingKey = status === 401 && MISSING_KEY.test(errText);
          if (isMissingKey) missingKeyNotice(String(event.model?.providerID || event.providerID || "provider"));
          const isModelUnavailable = status === 404 || MODEL_UNAVAILABLE.test(errText) || /no compatible targets for chat/i.test(errText);
          const isQuota = status === 429 || errType === "provider.rate-limit" || errType === "provider.quota" ||
            errType === "provider.chatgpt-limit" ||
            /rate limit|quota|too many|usage limit|limit reached|limit_exceeded|insufficient[_ ]credits|out of credits|credentials for model .+ are cooling down/i.test(errText) ||
            (currentModel.startsWith("explabs/") && EXPLABS_ACCOUNT.test(errText));
          const isBlocked = status === 403 || (currentModel.startsWith("opencode-go/") && [401, 402].includes(status)) ||
            /abusive traffic|not available.*network|forbidden/i.test(errText);
          const isComboIssue = /combo.*timeout|upstream.*stream.*failed|maximum.*retry.*limit|production no readiness|all targets were skipped|no compatible targets for chat/i.test(errText);
          const isInternal = status >= 500 || errType === "provider.invalid-output" || /internal|failed with http/i.test(errText) || isComboIssue;
          const isStall = /sse read timed out|stream idle timeout/i.test(errText);
          const isConnRefused = /connectionrefused|unable to connect|econnrefused/i.test(errText) || errType === "provider.transport";
          const isThoughtSignature = /thought_signature|thought-signatures|missing.*thought/i.test(errText);
          const isContentRejected = CONTENT_REJECTED.test(errText) || /content[-_ ]?policy|safety/i.test(errType);
          const isTooLargeForModel = status === 413 || /request too large for model|tokens per minute \(TPM\): limit/i.test(errText);
          const { media: isMediaLimit, overflow: isContextOverflow } = classify(status, errType, errText);

          if (isStall && attempt < 2) {
            log(`${event.sessionID} ${currentModel} stalled mid-stream: retrying the same model once`);
            if (event.decision) { event.decision.retry = true; event.decision.delay = 1000; }
            return;
          }

          if (isMediaLimit) {
            const level = tighten(event.sessionID);
            log(`${event.sessionID} media limit: ${level ? `image budget halved (level ${level}), retrying` : "no images left to cut, stopping this request"}`);
            if (event.decision) { event.decision.retry = !!level; event.decision.delay = 0; }
            return;
          }

          if ((isThoughtSignature || isContextOverflow) && !mayCompact(event.sessionID)) {
            log(`${event.sessionID} ${isThoughtSignature ? "thought signature" : "context overflow"} again after ${COMPACT_MAX} compactions in ${COMPACT_WINDOW_MS / 60000} min: not compacting again`);
          } else if (isThoughtSignature || isContextOverflow) {
            log(`compacting ${event.sessionID} (${isThoughtSignature ? "thought signature" : "context overflow"})`);
            try {
              await api.session.compact({ sessionID: event.sessionID });
              if (event.decision) {
                event.decision.retry = true;
                event.decision.delay = 0;
              }
              return;
            } catch (e) {
              log(`compaction failed: ${e.message} — continuing with failover`);
            }
          }

          const isClientError = status >= 400 && status < 500 &&
            !isQuota && !isBlocked && !isContextOverflow && !isTooLargeForModel && !isMissingKey && !isModelUnavailable && !isContentRejected && status !== 408;
          if (isMissingKey && attempt >= 1) {
            const toCool = missingKeyModels(currentModel, allKnownModels([currentModel]));
            if (toCool.length) coolAll(toCool, "missing key", 600);
          }
          if (isConnRefused && currentModel.startsWith("omniroute/") && attempt >= 1) {
            const omniModels = allKnownModels([currentModel]).filter((m) => m.startsWith("omniroute/"));
            if (omniModels.length) coolAll(omniModels, "gateway unreachable", 30);
            wakeOmniRoute();
          }
          if (isModelUnavailable && attempt >= 1) {
            coolAll([currentModel], "model unavailable", 21600);
          }
          const transientStrongStream = status === 200 && isStrong(currentModel) && !isQuota && !isBlocked && !isInternal && !isStall && !isContextOverflow && !isTooLargeForModel && !isConnRefused && !isContentRejected;
          const shouldFailover = isFreeCap || (isMissingKey && attempt >= 1) || (isModelUnavailable && attempt >= 1) ||
            (transientStrongStream ? attempt >= 3 : (attempt >= 2 && !isClientError)) ||
            (attempt >= 1 && (isQuota || isBlocked || isInternal || isStall || isContextOverflow || isTooLargeForModel ||
                              isConnRefused || isThoughtSignature || isContentRejected));
          if (!shouldFailover) return;

          const acct = accountLimit(errText, allKnownModels([currentModel]), new Date(), currentModel, errType, event.error?.retryAfterMs || 0);
          if (acct) {
            coolAll(acct.models, "account limit", acct.seconds);
            log(`${acct.what} is out for every model (${acct.models.length} routes) for ${Math.round(acct.seconds / 60)} min; skipping them all`);
          } else if (!isFreeCap && !isMissingKey && !isModelUnavailable && !isContentRejected) {
            recordFailure(currentModel, `provider failure: status ${Number(status) || 0}`);
          }
          const policy = loadZenithConfig();
          const cat = categoryFor(event.agent, currentModel);
          const stNow = cooldownState();
          const goOut = goMeterExhausted();
          const isCooling = (m) => Number(stNow[m]?.cooldown_until) > Date.now() / 1000 ||
            (goOut && String(m).startsWith("opencode-go/"));
          const onPaid = isPaidModel(currentModel, policy);

          let next = null;
          if (onPaid && !isContentRejected) {
            next = paidFallback(currentModel, ladders(), isCooling, policy, cat);
            if (next) log(`paid model ${currentModel} failed: next paid ladder route ${next}`);
          }
          if (!next) {
            next = isContentRejected ? nextSafetyModel(currentModel, event.agent)
              : isStrong(currentModel) ? strongModel(currentModel, { avoidCooling: true }) : null;
            if (!allowed(next, "fallback", { ...policy, routingProfile: "free-only" })) next = null;
            if (next && isCooling(next)) next = null;
            if (next) log(`strong model ${currentModel} failed: next strong route ${next}`);
          }
          if (!next && isStrong(currentModel) && !isContentRejected) {
            const chain = chainFor(cat);
            next = chain.find((m) => m !== currentModel && !isStrong(m) && !isCooling(m)
              && !(isFreeCap && m.startsWith("opencode/") && /-free$/.test(m))) || null;
            if (next) log(`no strong route left after ${currentModel}: ladder head ${next}`);
          }
          if (isContentRejected && !next) {
            if (event.decision) event.decision.retry = false;
            return;
          }
          next ||= nextModel(currentModel, event.agent, isFreeCap);
          if (!next && !isFreeCap && onPaid) {
            const pn = paidNeighbor(currentModel, ladders(), isCooling, policy);
            if (pn) { next = pn; log(`user-picked ${currentModel} failed: staying on paid tier -> ${pn}`); }
          }
          if (onPaid && next && isFreeModel(next, policy)) {
            if (!paidReturn.has(event.sessionID)) {
              capMap(paidReturn, event.sessionID, { preferred: currentModel, at: Date.now() });
            }
            log(`${event.sessionID} paid ladder exhausted; using free ${next} until a paid model recovers`);
          }
          if (!next) {
            const chain = chainFor(categoryFor(event.agent, currentModel));
            const soon = soonestReset(chain, (m) => m === currentModel || (isFreeCap && m.startsWith("opencode/") && /-free$/.test(m)));
            if (soon && soon.s <= WAIT_FOR_RESET_S) {
              log(`every model is resting; waiting ${Math.round(soon.s)} s for ${soon.m}`);
              await api.session.switchModel({ sessionID: event.sessionID, model: toModelObj(soon.m) });
              if (event.decision) { event.decision.retry = true; event.decision.delay = Math.ceil(soon.s * 1000) + 3000; }
              return;
            }
            log(`every model in ${categoryFor(event.agent, currentModel)} is resting (first back in ${soon ? Math.round(soon.s / 60) : "?"} min); stopping this request`);
            if (event.decision) event.decision.retry = false;
            return;
          }

          const meta = (ladders().meta || {})[next] || {};
          const limit = meta.context || DEFAULT_CONTEXT;
          const safeThreshold = Math.floor(limit * 0.6);
          try {
            const used = await getSessionUsedTokens(api, event.sessionID);
            if (used > safeThreshold) {
              log(`session ${event.sessionID} at ${used} tokens (safe ${safeThreshold} for ${limit} window) — compacting before switch`);
              await api.session.compact({ sessionID: event.sessionID }).catch((e) =>
                log(`pre-switch compaction warning: ${e.message}`));
            }
          } catch {}

          log(`failing over ${currentModel} -> ${next} (attempt ${attempt}, status ${status})`);
          capMap(recentSwitch, event.sessionID, { from: currentModel, to: next, at: Date.now() });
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
        if (process.env.OPENCODE_NO_FAILOVER === "1") return;
        try {
          const messages = await api.session.context({ sessionID: ev.sessionID });
          const last = (messages || []).filter((m) => m?.type === "assistant").at(-1);
          if (!last) return;

          if (last.finish !== "error" || !last.error) {
            const ret = paidReturn.get(ev.sessionID);
            if (ret && !isPinned(ev.sessionID)) {
              const cur = parseModel(last.model);
              const cfg = loadZenithConfig();
              if (isPaidModel(cur, cfg)) {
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
            if (sid) await recoverFailedSession(sid, errObj);
          }
        } catch (err) {
          if (!controller.signal.aborted) log(`execution.failed listener error: ${err?.message || err}`);
        }
      })();
    }

    await Promise.all(hookPromises);
    return () => controller.abort();
  },
};
