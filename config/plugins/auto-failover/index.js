import fs from "fs";
import { allowed, isFreeModel, isPaidModel, loadZenithConfig } from "../../lib/zenith-config.mjs";
import path from "path";
import os from "os";
import { execFile, execFileSync } from "child_process";

import { fileURLToPath } from "url";
import { strongModel, isStrong, isPinned } from "../context-engine/strong-model.mjs";
import { balancedTarget } from "../../lib/balanced.mjs";
import { tighten, MEDIA_LIMIT } from "../context-engine/media.mjs";

// config dir = two levels above this file (plugins/auto-failover/index.js)
const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const LADDERS_FILE = path.join(DIR, "ladders.json");
const COOLDOWN_FILE = path.join(DIR, ".cooldown_state.json");
const COOLDOWN_SCRIPT = path.join(DIR, "cooldown.py");
// "python3" is a Microsoft Store stub on Windows
const PYTHON = process.platform === "win32" ? "python" : "python3";

const DEFAULT_CONTEXT = 200000;
const WAIT_FOR_RESET_S = 900; // wait this long for a resting model instead of stopping the request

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
  try {
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 2 * 1024 * 1024) {
      const tail = fs.readFileSync(LOG, "utf-8").split("\n").slice(-2000).join("\n");
      fs.writeFileSync(LOG, tail);
    }
    fs.appendFileSync(LOG, line);
  } catch {}
}
const LOG = path.join(DIR, "failover.log");

// ---------------------------------------------------------------- ladder

let ladderCache = { mtime: 0, data: null };

function ladders() {
  try {
    const st = fs.statSync(LADDERS_FILE);
    if (ladderCache.data && ladderCache.mtime === st.mtimeMs) return ladderCache.data;
    const data = JSON.parse(fs.readFileSync(LADDERS_FILE, "utf-8"));
    ladderCache = { mtime: st.mtimeMs, data };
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
export function goMeterExhausted(now = Date.now(), subPath = path.join(DIR, "state/subscription.json")) {
  try {
    const st = JSON.parse(fs.readFileSync(subPath, "utf-8"));
    if (!Number.isFinite(st?.checked) || now - st.checked > 15 * 60_000 || !Array.isArray(st.meters)) return false;
    return st.meters.some((m) => (m?.limited === true || Number(m?.percent) >= 100) &&
      (!Number.isFinite(m?.resetsAt) || m.resetsAt > now));
  } catch { return false; }
}

function cooldownState() {
  try {
    return JSON.parse(fs.readFileSync(COOLDOWN_FILE, "utf-8"));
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

/** A provider-side content-safety rejection ("input rejected by content safety screening",
 *  2026-12-16 and 2026-12-18 in opencode.log). It is prompt-specific, not a model outage: the
 *  same model serves other prompts, so it gets no ledger cooldown — but this request must move
 *  to a model whose policy accepts it, skipping the routes that already rejected such work
 *  (Antigravity/AGY Claude and the combos built on them), instead of stopping the turn. */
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

// A compaction that fails (or does not shrink the request) brings the same error straight back:
// 2026-11-10 one session was "compacted" every ~7 s for 30 minutes. At most COMPACT_MAX per session
// per COMPACT_WINDOW_MS; after that the error is handled as a plain failure.
const COMPACT_MAX = 2, COMPACT_WINDOW_MS = 10 * 60_000;
const compactions = new Map(); // sessionID -> [timestamps]
export function mayCompact(sessionID, now = Date.now()) {
  const recent = (compactions.get(sessionID) || []).filter((t) => now - t < COMPACT_WINDOW_MS);
  if (recent.length >= COMPACT_MAX) { compactions.set(sessionID, recent); return false; }
  recent.push(now);
  compactions.set(sessionID, recent);
  if (compactions.size > 300) compactions.delete(compactions.keys().next().value);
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
function missingKeyNotice(provider, errMsg) {
  if (missingKeyTold.has(provider)) return;
  missingKeyTold.add(provider);
  log(`no API key for ${provider} in this process; check the provider environment`);
  try {
    execFile("notify-send", ["-u", "critical", "-a", "OpenCode", `No API key for ${provider}`,
      "Its models cannot be used in this session, so a weaker model is answering. Restart OpenCode from its normal launcher (it loads ~/.config/opencode/free-models.env)."], () => {});
  } catch {}
}

let lastGatewayWake = 0;
function wakeOmniRoute() {
  if (process.platform !== "linux" || process.env.OPENCODE_NO_GATEWAY_WAKE === "1") return;
  const now = Date.now();
  if (now - lastGatewayWake < 60_000) return;
  lastGatewayWake = now;
  log("OmniRoute refused connection; attempting background restart via systemctl --user start omniroute.service");
  try {
    execFile("systemctl", ["--user", "start", "omniroute.service"], { timeout: 15000 }, () => {});
  } catch {}
}

function recordFailure(model, err) {
  try {
    execFile(PYTHON, [COOLDOWN_SCRIPT, "fail", model, String(err || "Request failed").slice(0, 120)],
      () => {});
  } catch {}
}

// ---------------------------------------------------------------- account-wide limits
// Some 429s are not about one model: the whole provider account is out. 2026-11-06 the failover tried
// ~10 models of three exhausted providers within 3 s, then the session stopped:
//   OpenRouter  "Rate limit exceeded: free-models-per-day"            -> every :free model until 00:00 UTC
//   Antigravity "All antigravity accounts have exhausted their quota (... reset after 8m 5s)"
//               -> every antigravity/agy route and the combos built on them, until the reset
const BATCH_COOL_PY = `
import sys, json
sys.path.insert(0, sys.argv[1])
import oclib
for m in json.loads(sys.argv[2]):
    oclib.ledger_record(m, False, sys.argv[3], int(sys.argv[4]))
`;
function allKnownModels(extra = []) {
  const data = ladders();
  const cats = data.categories || {};
  const paidCats = data.paid?.categories || {};
  const cfg = loadZenithConfig();
  let declared = [];
  try {
    const provs = JSON.parse(fs.readFileSync(path.join(DIR, "opencode.json"), "utf-8")).providers || {};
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
// Experiential Labs (explabs/*): its free models share one account allowance (10 RPM, 1M tokens per UTC day).
// Out of it -> 429 free_limit_reached; an account without a verified card -> 402 card_required ("Verify with a
// payment method", 2026-12-02); a Free account has no credits to spill onto. Every explabs route is out alike.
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
    // the daily cap resets at 00:00 UTC; a card problem needs the user, so rest 6 h and say so in the log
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
    // the quota is per model family: 2026-11-07 Claude was out while antigravity Gemini (and so the
    // omni-code / omni-review combos, which OmniRoute routes around exhausted members) kept answering;
    // resting all 7 routes plus the combos dropped strong-start sessions to the weak ladder head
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
  try { execFileSync(PYTHON, ["-c", BATCH_COOL_PY, DIR, JSON.stringify(models), String(why).slice(0, 120), String(Math.ceil(seconds))], { timeout: 15000 }); }
  catch (e) { log(`account cooldown write failed: ${e.message}`); }
}

export function freeAccountCapped(model, type, message) {
  return /^opencode\/[^/]+-free$/.test(model) &&
    (type === "provider.free-limit" || type === "provider.go-active" ||
      /free usage limit|FreeLimitGoActiveError|OpenCode Go is active|free (?:tier|messages?) (?:quota |limit )?(?:reached|exhausted|exceeded)/i.test(message));
}


// Big inputs. 2026-11-24: flint-40b-free (ladder head) opened a reasoning stream on a 120 KB message
// and then sent only empty chunks for 15 min: chunkTimeout counts gaps between chunks, so it never
// fired, no error reached the retry hook and nothing failed over. beam-free (same provider, 1M context)
// answered the same prompt correctly in 52 s. Such a request starts on the next usable model of the
// same provider instead (model.resolve can only swap within one provider).
export const BIG_INPUT_CHARS = 60_000;
export const BIG_INPUT_AVOID = new Set(["opencode/flint-40b-free"]);
// The replacement must also be a long-context model: iceman-free (262k) took the same prompt without
// stalling but answered 8/9/9/12 for 19/23/22/25 ERROR lines; beam-free (1M) was exact.
export const BIG_INPUT_CONTEXT = 1_000_000;
export function bigInputModel(current, userChars, chain, cooling = new Set(), meta = {}) {
  if (!BIG_INPUT_AVOID.has(current) || userChars < BIG_INPUT_CHARS) return null;
  const provider = current.split("/")[0];
  return chain.find((m) => m !== current && !BIG_INPUT_AVOID.has(m) && m.startsWith(`${provider}/`) && !cooling.has(m)
    && Number(meta[m]?.context || 0) >= BIG_INPUT_CONTEXT) || null;
}


// No-progress watchdog. 2026-11-24, twice in one day: flint-40b-free (120 KB prompt) and
// mimo-v2.6-flash-free (normal prompt) opened a reasoning stream and then sent only empty deltas
// for 5-15 min. chunkTimeout counts gaps between chunks, so it never fired and nothing failed over.
// Every SSE response is passed through watchStream: a chunk counts as progress only when it carries
// text, reasoning text, a tool call or a finish reason. After STALL_MS without progress the stream
// is ended with "stream idle timeout", which the retry hook below treats as a stall (same model
// once, then the next model). Off: OPENCODE_NO_STALL_GUARD=1.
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

export default {
  id: "auto-failover",
  setup(api) {
    if (!api.session || !api.session.hook) {
      log("api.session.hook unavailable in this build — failover disabled");
      return;
    }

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
    });

    let goPausedUntil = 0;
    const paidReturn = new Map(); // sessionID -> { preferred, at } for auto-failback when a paid model recovers
    api.session.hook("experimental.model.resolve", async (ev) => {
      if (!ev.model) return;
      const cur = `${ev.model.providerID}/${ev.model.id}`;
      if (["local", "vision"].includes(ev.agent) && cur.startsWith("omniroute/")) {
        const cfg = loadZenithConfig();
        if (!allowed(cur,"background",cfg)) {
          const free = chainFor("build").filter(m => allowed(m,"background",cfg));
          const cooldown = cooldownState();
          const backup = free.find(m => !(cooldown[m]?.cooldown_until > Date.now()/1000)) ?? free[0];
          // Never leave an excluded pin in place, even when no free route remains.
          ev.model = toModelObj(backup ?? "zenith-blocked/no-authorized-free-model");
          return;
        }
      }
      if (process.env.OPENCODE_NO_FAILOVER === "1" || ev.kind === "title") return;
      try {
        // Auto-failback: if a paid session temporarily dropped to the free ladder, return to the
        // preferred paid model (or highest-ranked available paid model) once its cooldown expires.
        // Guard: only on fresh primary turns (never mid-tool-loop or during compaction/subagents).
        // Note: OpenCode's experimental.model.resolve cannot swap across providers (doing so throws
        // SessionRunnerModel.ModelUnavailableError before retry). Only mutate ev.model when the
        // provider matches; cross-provider failback uses api.session.switchModel instead.
        const ret = paidReturn.get(ev.sessionID);
        if (ret && ev.kind === "primary" && !(ev.step > 1) && !isPinned(ev.sessionID)) {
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
    });

    const recentSwitch = new Map(); // sessionID -> { from, to, at }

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
          // A retry may identify the original free model rather than its request override.
          goPausedUntil = Date.now() + 180000;
        }

        // Guard against in-flight retry loops (e.g. auto-compaction) that ignore switchModel and
        // keep retrying the exact same failed model until OpenCode's max retry limit aborts.
        const prevSw = recentSwitch.get(event.sessionID);
        if (prevSw && prevSw.from === currentModel && Date.now() - prevSw.at < 15_000 && attempt >= 3) {
          log(`${event.sessionID} in-flight retry stuck on ${currentModel} after switch to ${prevSw.to} (attempt ${attempt}) — stopping retry loop`);
          if (event.decision) event.decision.retry = false;
          return;
        }

        // The free-tier allowance is account-wide: if every model in the chain is
        // free, we cannot fail over. If gateway/non-free fallbacks exist, jump to them.
        // A bare 429 isn't evidence of an account-wide outage.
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

        // 401 "Header of type `authorization` was missing": this process has no key for the provider (2026-11-11:
        // OpenCode started from a shell that had not loaded free-models.env; every NVIDIA model failed, the
        // session fell to a model scoring 70 instead of 88 and nobody was told). The model is fine, so it is
        // not put in cooldown; the user is told once per provider, and this session moves on.
        const isMissingKey = status === 401 && MISSING_KEY.test(errMsg);
        if (isMissingKey) missingKeyNotice(String(event.model?.providerID || event.providerID || "provider"), errMsg);
        const isModelUnavailable = status === 404 || MODEL_UNAVAILABLE.test(errText) || /no compatible targets for chat/i.test(errText);
        const isQuota = status === 429 || errType === "provider.rate-limit" || errType === "provider.quota" ||
          errType === "provider.chatgpt-limit" ||
          /rate limit|quota|too many|usage limit|limit reached|limit_exceeded|insufficient[_ ]credits|out of credits|credentials for model .+ are cooling down/i.test(errText) ||
          (currentModel.startsWith("explabs/") && EXPLABS_ACCOUNT.test(errText)); // its 402s are account-wide, not a bad request
        const isBlocked = status === 403 || (currentModel.startsWith("opencode-go/") && [401,402].includes(status)) ||
          /abusive traffic|not available.*network|forbidden/i.test(errText);
        const isComboIssue = /combo.*timeout|upstream.*stream.*failed|maximum.*retry.*limit|production no readiness|all targets were skipped|no compatible targets for chat/i.test(errText);
        const isInternal = status >= 500 || errType === "provider.invalid-output" || /internal|failed with http/i.test(errText) || isComboIssue;
        // "SSE read timed out": the provider stopped streaming mid-answer and chunkTimeout (opencode.json
        // providers.*.settings) aborted it (2026-11-18: one NVIDIA step stalled 332 s before that was set).
        // A stall is transient: retry the same model once; only a repeat moves the session down the ladder
        // (review: failing over on the first stall cooled the best model and switched the whole session).
        const isStall = /sse read timed out|stream idle timeout/i.test(errMsg);
        const isConnRefused = /connectionrefused|unable to connect|econnrefused/i.test(errMsg) || errType === "provider.transport";
        const isThoughtSignature = /thought_signature|thought-signatures|missing.*thought/i.test(errMsg);
        const isContentRejected = CONTENT_REJECTED.test(errMsg) || /content[-_ ]?policy|safety/i.test(errType);
        // 413 "Request too large ... tokens per minute (TPM): Limit 8000" (Groq free tier, 2026-11-06): this
        // model cannot take a request of this size at all, so another model must (not a compaction)
        const isTooLargeForModel = status === 413 || /request too large for model|tokens per minute \(TPM\): limit/i.test(errMsg);
        const { media: isMediaLimit, overflow: isContextOverflow } = classify(status, errType, errMsg);

        // The images in the request are too big for the provider. Compaction and other models do not
        // help (the compaction request carries the same images): halve the image budget of this
        // session (context-engine/media.mjs replaces the oldest images by notes) and retry.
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

        // A 4xx that is not about quota, auth-blocking or context is a bad
        // request: another model will reject it too, so let the CLI surface it.
        // Exception: a content-safety rejection is about this model's policy, not the request
        // shape — another route may accept the same prompt, so it fails over (below).
        const isClientError = status >= 400 && status < 500 &&
          !isQuota && !isBlocked && !isContextOverflow && !isTooLargeForModel && !isMissingKey && !isModelUnavailable && !isContentRejected && status !== 408;
        // a missing key fails every model of that provider in this process: rest them all for 10 min so the
        // next pick is another provider (2026-11-18 review: the 401 matched no trigger, so nothing moved on).
        // For gateway upstreams (omniroute/<upstream>/<model>), only cool that upstream when OMNIROUTE_API_KEY is set.
        if (isMissingKey && attempt >= 1) {
          const toCool = missingKeyModels(currentModel, allKnownModels([currentModel]));
          if (toCool.length) coolAll(toCool, "missing key", 600);
        }
        // If the local OmniRoute gateway itself refuses connections, skip remaining omniroute/*
        // routes for 30 s so failover jumps to direct providers instead of burning 10+ retries,
        // and attempt to wake omniroute.service in the background.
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

        // the free-tier cap is account-wide, not a property of this model
        const acct = accountLimit(errText, allKnownModels([currentModel]), new Date(), currentModel, errType, event.error?.retryAfterMs || 0);
        if (acct) {
          coolAll(acct.models, "account limit", acct.seconds);
          log(`${acct.what} is out for every model (${acct.models.length} routes) for ${Math.round(acct.seconds / 60)} min; skipping them all`);
        } else if (!isFreeCap && !isMissingKey && !isModelUnavailable && !isContentRejected) {
          // isModelUnavailable already ran coolAll(..., 21600); calling recordFailure here would overwrite 6h with 900s
          // a safety rejection is about this prompt, not the model serving everyone else: no ledger entry
          recordFailure(currentModel, `provider failure: status ${Number(status) || 0}`);
        }
        const policy = loadZenithConfig();
        const cat = categoryFor(event.agent, currentModel);
        const stNow = cooldownState();
        const goOut = goMeterExhausted();
        const isCooling = (m) => Number(stNow[m]?.cooldown_until) > Date.now() / 1000 ||
          (goOut && String(m).startsWith("opencode-go/"));
        const onPaid = isPaidModel(currentModel, policy);

        // 1. When failing over FROM a paid model, stay on the paid ladder first (authorized non-cooling
        //    paid models in priority order). Free models never fail over UP into paid models.
        let next = null;
        if (onPaid && !isContentRejected) {
          next = paidFallback(currentModel, ladders(), isCooling, policy, cat);
          if (next) log(`paid model ${currentModel} failed: next paid ladder route ${next}`);
        }
        // 2. Otherwise (or if the entire paid ladder is exhausted/cooling), try strong free routes
        //    or safety-safe free routes, then the free category ladder.
        if (!next) {
          next = isContentRejected ? nextSafetyModel(currentModel, event.agent)
            : isStrong(currentModel) ? strongModel(currentModel, { avoidCooling: true }) : null;
          // Strong-route shortcuts must not jump the queue into paid models.
          if (!allowed(next, "fallback", { ...policy, routingProfile: "free-only" })) next = null;
          if (next && isCooling(next)) next = null;
          if (next) log(`strong model ${currentModel} failed: next strong route ${next}`);
        }
        if (!next && isStrong(currentModel) && !isContentRejected) {
          // no strong route left: the best usable model of the category (its head is fast), not the
          // weak models that sit below the strong route in the ladder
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
        // Remember to auto-failback when a paid session temporarily drops to the free ladder.
        if (onPaid && next && isFreeModel(next, policy)) {
          if (!paidReturn.has(event.sessionID)) {
            paidReturn.set(event.sessionID, { preferred: currentModel, at: Date.now() });
            if (paidReturn.size > 300) paidReturn.delete(paidReturn.keys().next().value);
          }
          log(`${event.sessionID} paid ladder exhausted; using free ${next} until a paid model recovers`);
        }
        if (!next) {
          // everything is resting: wait for the first reset if it is close, instead of stopping the
          // session (the user had to press continue twice); otherwise stop with a clear reason
          const chain = chainFor(categoryFor(event.agent, currentModel));
          // the OpenCode free cap is daily and not in the ledger: never "wait" for one of those models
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
          const session = await api.session.get?.(event.sessionID);
          const used = session?.tokens_input || session?.tokensInput || 0;
          if (used > safeThreshold) {
            log(`session ${event.sessionID} at ${used} tokens (safe ${safeThreshold} for ${limit} window) — compacting before switch`);
            await api.session.compact({ sessionID: event.sessionID }).catch((e) =>
              log(`pre-switch compaction warning: ${e.message}`));
          }
        } catch {}

        log(`failing over ${currentModel} -> ${next} (attempt ${attempt}, status ${status})`);
        recentSwitch.set(event.sessionID, { from: currentModel, to: next, at: Date.now() });
        if (recentSwitch.size > 300) recentSwitch.delete(recentSwitch.keys().next().value);
        await api.session.switchModel({ sessionID: event.sessionID, model: toModelObj(next) });

        // Only the watchdog and lab own defaults. A retry is session-local.
        if (event.decision) {
          event.decision.retry = true;
          event.decision.delay = 0;
        }
      } catch (err) {
        log(`retry hook error: ${err.message}`);
        if (event.decision && event.attempt >= 2) event.decision.retry = false;
      }
    });

    // Safety net for non-retryable errors (e.g. OpenAI ChatGPT Plus `provider.chatgpt-limit`
    // wrapped in AI.Error.InvalidRequest, or `provider.no-route` / ModelUnavailableError thrown
    // before the retry loop) plus clean turn-boundary cross-provider paid failback.
    const handledIdleErrors = new Set();
    api.session.hook("experimental.idle", async (ev) => {
      if (process.env.OPENCODE_NO_FAILOVER === "1") return;
      try {
        const messages = await api.session.context({ sessionID: ev.sessionID });
        const last = (messages || []).filter((m) => m?.type === "assistant").at(-1);
        if (!last) return;

        // Clean turn boundary: if this paid session dropped to free earlier and a paid model
        // has recovered, switch back cleanly via switchModel for the next user turn.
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

        const errType = last.error.type || "";
        const errMsg = last.error.message || "";
        const errBody = typeof last.error.response?.body === "string" ? last.error.response.body : "";
        const errText = errBody ? `${errMsg}\n${errBody}` : errMsg;
        const isLimit = errType === "provider.chatgpt-limit" || errType === "provider.quota" ||
          errType === "provider.go-active" || CHATGPT_LIMIT.test(errText) ||
          /FreeLimitGoActiveError|OpenCode Go is active/i.test(errText);
        const isNoRoute = errType === "provider.no-route" || MODEL_UNAVAILABLE.test(errText);
        const isConnRefusedIdle = /connectionrefused|unable to connect|econnrefused/i.test(errText) || errType === "provider.transport";
        if (!isLimit && !isNoRoute && !isConnRefusedIdle) return;
        const errKey = `${ev.sessionID}:${last.id || last.time?.created || ""}`;
        if (handledIdleErrors.has(errKey)) return;
        handledIdleErrors.add(errKey);
        if (handledIdleErrors.size > 300) handledIdleErrors.delete(handledIdleErrors.values().next().value);

        const currentModel = parseModel(last.model);
        if (!currentModel) return;
        const unavailableMatch = isNoRoute ? errText.match(/model(?:\s+is)?\s+unavailable:\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.:/@-]+)/i) : null;
        const unavailableModel = unavailableMatch ? unavailableMatch[1] : "";
        if (currentModel.startsWith("opencode-go/") || unavailableModel.startsWith("opencode-go/") || last.agent === "balanced") {
          goPausedUntil = Date.now() + 180000;
        }
        const acct = isLimit ? accountLimit(errText, allKnownModels([currentModel]), new Date(), currentModel, errType) : null;
        if (acct) {
          coolAll(acct.models, "account limit", acct.seconds);
          log(`${acct.what} reached (idle); cooling ${acct.models.length} route(s) for ${Math.round(acct.seconds / 60)} min`);
        } else if (isNoRoute) {
          const targetToCool = unavailableModel || currentModel;
          coolAll([targetToCool], "model unavailable", 1800);
          log(`model unavailable (idle): ${targetToCool}; cooling 30 min`);
        } else if (isConnRefusedIdle && currentModel.startsWith("omniroute/")) {
          const omniModels = allKnownModels([currentModel]).filter((m) => m.startsWith("omniroute/"));
          if (omniModels.length) coolAll(omniModels, "gateway unreachable", 30);
          wakeOmniRoute();
          log(`gateway unreachable (idle): cooling ${omniModels.length} omniroute route(s) for 30 s`);
        } else {
          recordFailure(currentModel, `provider limit (idle): ${errType || "limit"}`);
        }

        const agent = last.agent || "build";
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
          log(`idle failover: no available fallback after ${currentModel}`);
          return;
        }
        if (onPaidIdle && isFreeModel(next, policy) && !paidReturn.has(ev.sessionID)) {
          paidReturn.set(ev.sessionID, { preferred: currentModel, at: Date.now() });
        }

        const reasonLabel = isNoRoute ? (errType || "provider.no-route")
          : isConnRefusedIdle ? (errType || "provider.transport")
          : (errType || "limit");
        log(`idle failing over ${currentModel} -> ${next} (${reasonLabel})`);
        recentSwitch.set(ev.sessionID, { from: currentModel, to: next, at: Date.now() });
        await api.session.switchModel({ sessionID: ev.sessionID, model: toModelObj(next) });
        if (api.session.synthetic) {
          const whyText = isNoRoute
            ? `${unavailableModel || currentModel} was unavailable`
            : isConnRefusedIdle
              ? `${currentModel} could not connect`
              : `${currentModel} hit its usage limit`;
          await api.session.synthetic({
            sessionID: ev.sessionID,
            text: `<system-reminder>Auto-failover: ${whyText} and switched to ${next}. Continue the user's request from where it stopped.</system-reminder>`,
            metadata: { source: "auto-failover" },
          });
        }
      } catch (err) {
        log(`idle failover hook error: ${err.message}`);
      }
    });
  },
};
