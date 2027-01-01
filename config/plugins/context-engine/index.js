// context-engine: per-turn memory recall + automatic skill loading + catalog trim
// + prompt-cache prefix locking + observation masking + thrash circuit breaker
// + adaptive reasoning effort routing + post-edit syntax sensor + giant-read viewport.
//
//   OPENCODE_CONTEXT_ENGINE=0   disable entirely (the harness lab/sentinel set this)
//   OPENCODE_NO_SKILL_ROUTER=1  disable skill selection only
//   OPENCODE_NO_RECALL=1        disable memory recall only
//   OPENCODE_NO_PRUNE=1         disable request-time pruning of earlier turns
//   OPENCODE_NO_PLAYBOOKS=1     disable task checklists (playbooks.json)
//   OPENCODE_NO_LINKCHECK=1     disable the link check (linkcheck.mjs)
//   OPENCODE_NO_HINTS=1         disable hints on failed tool calls (toolhints.mjs)
//   OPENCODE_NO_SECRET_GUARD=1  send API keys/tokens to the model unredacted (secrets.mjs)
//   OPENCODE_NO_GUARDS=1        disable loop-guard, circuit-breaker and untrusted-content notes (guards.mjs)
//   OPENCODE_NO_LESSONS=1       disable the learning loop (lessons.mjs): no learning, no injected lessons
//   OPENCODE_NO_PROGRESS=1      disable progress-update notes for top-level agents (progress.mjs)
//   OPENCODE_NO_ANSWER_CHECK=1  disable the end-of-turn answer check (answercheck.mjs)
//   OPENCODE_NO_VISION=1        disable image transcripts for attached images (vision.mjs)
//   OPENCODE_NO_MEDIA_CAP=1     disable the cap on inlined images (media.mjs)
//   OPENCODE_NO_STRONG_START=1  keep the ladder model for changes on the user's own machine
//   OPENCODE_NO_SLASH_EXPANDER=1 disable inline/stacked slash command expansion (slash-commands.mjs)
//   "#noskills" / "#nomem" / "#noimgread" / "#nocmds"   opt out for one prompt
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
import { lastUserText, maskPaths, skillDirectories } from "./router.mjs";
import { Recall, formatRecall, saveHint } from "./memory.mjs";
import { Skills, hintBlock, injectedNote, loadedSkills, compactCatalog, skillContent } from "./skills.mjs";
import { SkillFinder, omnirouteChatUrl } from "./skill-finder.mjs";
import { warm, embedQuery, embedDocs } from "./embed.mjs";
import { prune, supersedeSystemCatalog } from "./prune.mjs";
import { capMedia, routeMediaSkills } from "./media.mjs";
import { Playbooks, appendToUser } from "./playbooks.mjs";
import { LinkCheck, resultText } from "./linkcheck.mjs";
import { addHints } from "./toolhints.mjs";
import { preprocessToolOutputs } from "./tool-output.mjs";
import { contextBudget } from "./context-budget.mjs";
import { addGuardNotes, ThrashCircuitBreaker } from "./guards.mjs";
import { SecretGuard, redactSecrets, guardVaultRead, scrubToolResultEvent } from "./secrets.mjs";
import { Lessons, CORRECTION, turnTranscript } from "./lessons.mjs";
import {
  addProgressNotes,
  addTailRecitation,
  writeCheckpoint as writeCoupledCheckpoint,
  listCheckpoints,
  restoreCheckpoint,
  REPLY_NOTE,
  CANCEL_REQUEST,
  CANCEL_REPLY_NOTE,
} from "./progress.mjs";
import { AnswerCheck } from "./answercheck.mjs";
import { begin as gateBegin, tryClaim, markStart, markDone } from "./nudge-gate.mjs";
import { strongModel, isStrong, isPinned, toModel, modelString } from "./strong-model.mjs";
import {
  ModelHandoffTracker,
  sanitizeForeignReasoning,
  buildCompactionAnchor,
  captureGitGroundTruth,
  buildHandoffV2,
  writeHandoffFile,
} from "./handoff.mjs";
import { SessionHandoffCoordinator } from "./session-handoff.mjs";
import { appsIn } from "./apps.mjs";
import { Vision, DEFAULT_FAILURE_TTL_MS } from "./vision.mjs";
import { Browsers, browserSheet, browserServers } from "./browsers.mjs";
import { notifyReview } from "./notify.mjs";
import { snapshot as cacheSnapshot, diffSnapshots as cacheDiff, record as cacheRecord, takePrevious as cacheTakePrev, observeRequest } from "./cache-diagnostics.mjs";
import { applyEffortOption } from "./effort-router.mjs";
import { SlashCommands } from "./slash-commands.mjs";
import { runPostEditSensor } from "./post-edit-sensor.mjs";
import { ReadViewport } from "./read-viewport.mjs";
import { allowed, loadZenithConfig } from "../../lib/zenith-config.mjs";
import { providerCapabilities } from "../../lib/provider-capabilities.mjs";
import { openReadonlySqlite, queryHydratedMessages } from "../../lib/session-parts.mjs";

const LOW_CONTEXT_SUPPRESS_THRESHOLD = 64_000;

const DEFAULT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const IS_REPO_CHECKOUT = fs.existsSync(path.join(DEFAULT_DIR, "..", ".git"));
export function resolveConfigDir() {
  return path.resolve(process.env.OPENCODE_CONFIG_DIR || DEFAULT_DIR);
}

function resolveMemoryDb(configDir) {
  if (process.env.OPENCODE_MEMORY_DB) return process.env.OPENCODE_MEMORY_DB;
  const liveCfg = path.resolve(path.join(os.homedir(), ".config", "opencode"));
  if (process.env.OPENCODE_CONFIG_DIR && path.resolve(configDir) !== liveCfg) {
    return path.join(configDir, "state", "l2_memory.db");
  }
  return path.join(os.homedir(), ".local/share/opencode/upgraded_memory/l2_memory.db");
}

export function resolveOpencodeDb(configDir) {
  if (process.env.OPENCODE_DB_PATH) return process.env.OPENCODE_DB_PATH;
  const xdgData = process.env.XDG_DATA_HOME;
  if (xdgData) return path.join(xdgData, "opencode", "opencode.db");
  const liveCfg = path.resolve(path.join(os.homedir(), ".config", "opencode"));
  if (process.env.OPENCODE_CONFIG_DIR && path.resolve(configDir) !== liveCfg) {
    return path.join(configDir, "state", "opencode.db");
  }
  return path.join(os.homedir(), ".local", "share", "opencode", "opencode.db");
}

function resolveConfigFile(configDir, rel) {
  const candidate = path.join(configDir, rel);
  if (fs.existsSync(candidate)) return candidate;
  const fallback = path.join(DEFAULT_DIR, rel);
  return fs.existsSync(fallback) ? fallback : candidate;
}

// vision only answers questions about images it is pointed at: skills, memory and checklists are noise
const SKIP_AGENTS = new Set(["title", "summary", "compaction", "vision"]);
const SUMMARY_AGENTS = new Set(["title", "summary", "compaction"]);
const SUBAGENT = /^\s*You are a subagent spawned by another session/;

function makeLogger(configDir) {
  const isUnsetRepoRun = !process.env.OPENCODE_CONFIG_DIR && path.resolve(configDir) === DEFAULT_DIR && IS_REPO_CHECKOUT;
  const logFile = path.join(configDir, "context-engine.log");
  return function log(msg) {
    if (isUnsetRepoRun) return;
    try {
      fs.mkdirSync(configDir, { recursive: true });
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1024 * 1024) {
        fs.writeFileSync(logFile, fs.readFileSync(logFile, "utf-8").split("\n").slice(-1000).join("\n"));
      }
      fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${msg}\n`, { mode: 0o600 });
      fs.chmodSync(logFile, 0o600);
    } catch {}
  };
}

function dumpSizes(ev, file) {
  try {
    const len = (x) => (typeof x === "string" ? x.length : JSON.stringify(x ?? "").length);
    const tools = Array.isArray(ev.tools) ? ev.tools : ev.tools && typeof ev.tools === "object" ? Object.entries(ev.tools).map(([k, v]) => ({ name: k, ...v })) : [];
    fs.appendFileSync(file, JSON.stringify({
      at: new Date().toISOString(), agent: ev.agent,
      system: (ev.system || []).map((b) => ({ chars: len(b?.text ?? b) })),
      tools: tools.map((t) => ({ chars: len(t) })),
      messages: (ev.messages || []).map((m) => ({ role: m.role, chars: len(m.content) })),
    }) + "\n", { mode: 0o600 });
  } catch {}
}

// ---- learning loop (lessons.mjs) helpers
const LEARN_QUIET_DIR = /\/pip-scratch\/opencode\/(taskbench|rt|hermesbench)(\/|$)/;
function envKey(name, configDir = resolveConfigDir()) {
  if (process.env[name]) return process.env[name];
  const files = [
    path.join(configDir, "free-models.env"),
    ...(process.env.OPENCODE_CONFIG_DIR ? [] : [path.join(os.homedir(), ".config/opencode/free-models.env")]),
  ];
  for (const f of files) {
    try {
      const val = ((fs.readFileSync(f, "utf-8").match(new RegExp(`^${name}=(.*)$`, "m")) || [])[1] || "")
        .trim()
        .replace(/^["']|["']$/g, "");
      if (val) return val;
    } catch {}
  }
  return "";
}

export const LEARN_MODEL_IDS = ["omni-review", "omni-explore", "omni-quick"];

const PROVIDER_CHAT_DEFAULTS = {
  nvidia: { url: "https://integrate.api.nvidia.com/v1/chat/completions", key: "NVIDIA_API_KEY" },
  openrouter: { url: "https://openrouter.ai/api/v1/chat/completions", key: "OPENROUTER_API_KEY" },
  groq: { url: "https://api.groq.com/openai/v1/chat/completions", key: "GROQ_API_KEY" },
};

function chatCompletionsUrl(baseUrl, fallback) {
  const raw = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!raw) return fallback;
  if (raw.endsWith("/chat/completions")) return raw;
  return `${raw}/chat/completions`;
}

export function buildLearnModels(configDir = resolveConfigDir()) {
  const omniUrl = omnirouteChatUrl();
  const out = [];
  const seen = new Set();

  const pushModel = (entry) => {
    const idKey = `${entry.url}|${entry.model}`;
    if (seen.has(idKey)) return;
    seen.add(idKey);
    out.push(entry);
  };

  let opencodeCfg = null;
  try {
    const ocFile = resolveConfigFile(configDir, "opencode.json");
    if (fs.existsSync(ocFile)) opencodeCfg = JSON.parse(fs.readFileSync(ocFile, "utf-8").replace(/^\uFEFF/, ""));
  } catch {}

  try {
    const laddersFile = resolveConfigFile(configDir, "ladders.json");
    if (fs.existsSync(laddersFile)) {
      const ladders = JSON.parse(fs.readFileSync(laddersFile, "utf-8").replace(/^\uFEFF/, ""));
      const pool = [
        ...(Array.isArray(ladders?.categories?.review) ? ladders.categories.review : []),
        ...(Array.isArray(ladders?.categories?.quick) ? ladders.categories.quick : []),
      ];
      for (const raw of pool) {
        if (typeof raw !== "string" || !raw.includes("/")) continue;
        const clean = raw.split("#")[0].trim();
        const slash = clean.indexOf("/");
        const provider = clean.slice(0, slash);
        const model = clean.slice(slash + 1);
        if (!model) continue;
        if (provider === "omniroute") {
          pushModel({ url: omniUrl, key: "OMNIROUTE_API_KEY", model, fullId: clean });
        } else if (Object.hasOwn(PROVIDER_CHAT_DEFAULTS, provider)) {
          const def = PROVIDER_CHAT_DEFAULTS[provider];
          const base = opencodeCfg?.providers?.[provider]?.settings?.baseURL || opencodeCfg?.providers?.[provider]?.options?.baseURL;
          pushModel({ url: chatCompletionsUrl(base, def.url), key: def.key, model, fullId: clean });
        }
        if (out.length >= 8) break;
      }
    }
  } catch {}

  for (const model of LEARN_MODEL_IDS) {
    pushModel({ url: omniUrl, key: "OMNIROUTE_API_KEY", model, fullId: `omniroute/${model}` });
  }
  return out;
}

async function learnChat(prompt, configDir = resolveConfigDir()) {
  let last = "";
  const cfgPath = path.join(configDir, "zenith-config.json");
  const policy = fs.existsSync(cfgPath) ? loadZenithConfig(cfgPath) : loadZenithConfig();
  for (const m of buildLearnModels(configDir)) {
    const key = envKey(m.key, configDir);
    const fullId = m.fullId || `${m.key === "NVIDIA_API_KEY" ? "nvidia" : "omniroute"}/${m.model}`;
    if (!key || !(allowed(fullId, "chore", policy) || allowed(fullId, "background", policy))) continue;
    try {
      const r = await fetch(m.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: m.model, max_tokens: 8192, temperature: 0, messages: [{ role: "user", content: prompt }] }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!r.ok) { last = `${m.model} HTTP ${r.status}`; continue; }
      const text = String((await r.json())?.choices?.[0]?.message?.content || "");
      if (/\{[\s\S]*"rules"/.test(text)) return text;
      last = `${m.model}: no rules JSON`;
    } catch (e) { last = `${m.model}: ${e.message}`; }
  }
  throw new Error(last || "no model");
}

const VISION_RANKING_MAX_AGE_SEC = 7 * 86400;
function pickRankedVisionModel(rankingPath, cfg) {
  try {
    if (!fs.existsSync(rankingPath)) return "";
    const rk = JSON.parse(fs.readFileSync(rankingPath, "utf-8").replace(/^\uFEFF/, ""));
    const at = Number(rk?.at || 0);
    if (!Number.isFinite(at) || at <= 0 || Date.now() / 1000 - at > VISION_RANKING_MAX_AGE_SEC) return "";
    const models = rk?.models;
    if (!models || typeof models !== "object") return "";
    const rows = [];
    for (const [m, info] of Object.entries(models)) {
      const runs = Array.isArray(info?.runs) ? info.runs.slice(-3) : [];
      if (!runs.length) continue;
      const score = runs.reduce((acc, r) => acc + Number(r?.score || 0), 0) / runs.length;
      const lat = runs.reduce((acc, r) => acc + Number(r?.latency || 0), 0) / runs.length;
      if (score >= 0.7) rows.push({ model: m, score, lat });
    }
    rows.sort((a, b) => b.score - a.score || a.lat - b.lat);
    for (const row of rows) {
      const gid = String(row.model).split("#")[0].trim().replace(/^omniroute\//, "");
      if (!gid) continue;
      const full = `omniroute/${gid}`;
      if (cfg?.version !== 1 || allowed(full, "subagent", cfg) || allowed(full, "background", cfg)) {
        return gid;
      }
    }
  } catch {}
  return "";
}

/** Rows of one session (oldest first, hydrated from session_part on v2.4.0+) and its folder, read-only. */
function sessionRows(sessionID, dbPath) {
  const db = openReadonlySqlite(dbPath);
  try {
    const s = db.get("SELECT parent_id, directory FROM session_v2 WHERE id = ?", sessionID) || {};
    const rows = queryHydratedMessages(db, sessionID);
    return { rows, parent: s.parent_id, dir: String(s.directory || "") };
  } finally { db.close(); }
}

function turnRows(rows, text) {
  const want = String(text || "").trim();
  const start = rows.findLastIndex((r) => r.type === "user" && String(r.text || "").trim() === want);
  if (start < 0) return [];
  const next = rows.findIndex((r, i) => i > start && r.type === "user");
  return rows.slice(start, next < 0 ? rows.length : next);
}

const COMPACTION_NOTE = [
  "# Summary requirements",
  "This summary also becomes long-term episodic memory. Keep, in short bullets: the objective; the user's stated preferences and decisions (with dates); files and commands changed; what was verified and how; root causes found; open problems and next steps. Drop chit-chat and tool noise.",
].join("\n");

function firstUserText(messages) {
  const m = messages.find((x) => x?.role === "user");
  if (!m) return "";
  if (typeof m.content === "string") return m.content;
  return Array.isArray(m.content) ? m.content.filter((p) => p?.type === "text").map((p) => p.text).join("\n") : "";
}

function posNum(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function usageInputTokens(t) {
  if (!t || typeof t !== "object") return 0;
  const input = posNum(t.input ?? t.prompt_tokens ?? t.input_tokens);
  const cacheRead = posNum(t.cache?.read ?? t.cache_read ?? t.cacheRead ?? t.cache_read_input_tokens);
  return input + cacheRead;
}

export function extractMeasuredTokens(messages, contextInfo) {
  if (contextInfo && !Array.isArray(contextInfo) && typeof contextInfo === "object") {
    const direct = posNum(contextInfo.measuredTokens) || usageInputTokens(contextInfo.tokens || contextInfo.usage);
    if (direct > 0) return direct;
  }
  const sources = [];
  if (Array.isArray(contextInfo) && contextInfo.length) sources.push(contextInfo);
  if (Array.isArray(messages) && messages.length) sources.push(messages);
  for (const list of sources) {
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (m?.role !== "assistant" && m?.type !== "assistant") continue;
      const base = usageInputTokens(m.tokens || m.usage || m.metadata?.tokens || m.metadata?.usage);
      if (base > 0) {
        const trailing = list.slice(i + 1);
        const delta = trailing.length ? Math.ceil(JSON.stringify(trailing).length / 3.2) : 0;
        return base + delta;
      }
    }
  }
  return null;
}

function toolCallsThisTurn(messages, userId) {
  if (!Array.isArray(messages)) return 0;
  let start = messages.findIndex((m, k) => m?.role === "user" && (m.id || String(k)) === userId);
  if (start < 0) start = messages.findLastIndex((m) => m?.role === "user");
  let n = 0;
  for (const m of messages.slice(start + 1)) {
    if (m?.role === "assistant" && Array.isArray(m.content)) {
      n += m.content.filter((p) => p?.type === "tool-call").length;
    }
  }
  return n;
}

function budgetNote(calls) {
  const step = calls >= 80 ? 80 : 40;
  return `<system-reminder>\nStep budget (from the harness, not the user): this turn has used over ${step} tool calls. If you have a fix, apply it, verify it the way the user will use it, and send your final reply now. Keep digging only if you are truly blocked, and then say in the reply what you could not find out.\n</system-reminder>`;
}

const DESKTOP_TERMS = /\b(dot ?files?|ricing|hyprland|quickshell|waybar|labwc|sway|niri|kwin|plasma|gnome|xfce|compositor|window manager|display manager|login manager|sddm|greetd|lightdm|desktop shell|tty|grub|systemd-boot|bootloader|initramfs|mkinitcpio|kernel|systemd|pacman|flatpak|pipewire|wayland|xorg)\b/i;
function ownMachineChange(text) { return CHANGE_REQUEST.test(text) && (appsIn(text).length > 0 || DESKTOP_TERMS.test(text)); }

const FOLLOW_UP = /\b(does ?n[o']?t|did ?n[o']?t|is ?n[o']?t|not|never|still)\b.{0,30}\b(work|look|show|right|appear|open|start|fixed|change|load|launch|boot|run)|\b(wrong|broken|messy|ugly|emergency mode|rescue mode|safe mode|black screen|stuck)\b/i;
function ownMachineSession(messages, text) {
  if (!CHANGE_REQUEST.test(text) && !FOLLOW_UP.test(text)) return false;
  for (const m of messages || []) {
    if (m?.role !== "user") continue;
    const t = lastUserText([m]).text;
    if (t && t !== text && ownMachineChange(t)) return true;
  }
  return false;
}

const strongCacheByDir = new Map();
function strongSkills(configDir) {
  const hit = strongCacheByDir.get(configDir);
  if (hit && Date.now() - hit.at < 60_000) return hit.ids;
  let ids = new Set();
  try {
    const routesFile = resolveConfigFile(configDir, "skill-routes.json");
    ids = new Set(JSON.parse(fs.readFileSync(routesFile, "utf-8")).settings?.strong_model_skills || []);
  } catch {}
  strongCacheByDir.set(configDir, { at: Date.now(), ids });
  return ids;
}

export const CHECKPOINT = /^\s*(<conversation-checkpoint>|<subagent sessionID=)/;
const COMPACTION = /^\s*<conversation-checkpoint>/;
const CONTINUE_NOTE = "<system-reminder>\nThe conversation was compacted while you were working (from the harness, not the user). The user's request and the state of the work are in the summary above: its Objective is the task, its next steps are what is left. Continue that task now; do not ask the user what they want. If the work is already done, send the user the final answer the summary describes, in full.\n</system-reminder>";
const CHANGE_REQUEST = /\b(fix|repair|install|uninstall|configure|set ?up|enable|disable|change|update|upgrade|remove|delete|make (it|them|my)|get .{0,20} working)\b/i;

/** Skills the user named as @<id> (installed, not already loaded), first two in order of mention. */
export function mentionedSkills(text, installed, loaded = new Set()) {
  const byId = new Map((installed || []).map((s) => [s.id, s]));
  const ids = [...new Set([...String(text || "").matchAll(/(?:^|[\s(\[,;:])@([a-z0-9][a-z0-9-]{1,60})(?![\w-])/gi)].map((m) => m[1].toLowerCase()))];
  return ids.filter((id) => byId.has(id) && !loaded.has(id)).slice(0, 2).map((id) => byId.get(id));
}

// ---- Shared Singleton Resources & Cross-Workspace Session State (keyed by resolved configDir) ----
const sharedByConfigDir = new Map();
export { sharedByConfigDir as _sharedForTest };

function getSharedResources(configDir, { doRecall, doSkills, doPlaybooks }) {
  let shared = sharedByConfigDir.get(configDir);
  if (!shared) {
    const log = makeLogger(configDir);
    const isUnsetRepoRun = !process.env.OPENCODE_CONFIG_DIR && path.resolve(configDir) === DEFAULT_DIR && IS_REPO_CHECKOUT;
    const stateDir = isUnsetRepoRun
      ? path.join(os.tmpdir(), "opencode-zenith-repo-state")
      : path.join(configDir, "state");
    const routesPath = resolveConfigFile(configDir, "skill-routes.json");
    const playbooksPath = resolveConfigFile(configDir, "playbooks.json");
    const zenithCfgPath = path.join(configDir, "zenith-config.json");

    const links = new LinkCheck({ log });
    const visionRankingPath = path.join(stateDir, "vision-models.json");
    const DIRECT_VISION_PROVIDERS = new Set(["nvidia", "openrouter", "groq", "google", "google-ai-plan", "openai", "anthropic", "explabs", "opencode", "opencode-go", "xai", "local", "ollama", "deepseek", "mistral", "together", "fireworks", "cerebras", "sambanova"]);
    const vision = new Vision({
      selectModel: () => {
        const cfg = fs.existsSync(zenithCfgPath) ? loadZenithConfig(zenithCfgPath) : loadZenithConfig();
        const model = cfg.visionModel;
        if (typeof model === "string" && model.trim()) {
          const clean = model.trim();
          const colonIdx = clean.indexOf(":");
          const slashIdx = clean.indexOf("/");
          let full;
          if (clean.startsWith("omniroute/")) {
            full = clean;
          } else if (colonIdx > 0 && /^[a-z0-9][a-z0-9_-]*$/i.test(clean.slice(0, colonIdx))) {
            full = `${clean.slice(0, colonIdx).toLowerCase()}/${clean.slice(colonIdx + 1)}`;
          } else if (slashIdx > 0 && DIRECT_VISION_PROVIDERS.has(clean.slice(0, slashIdx).toLowerCase())) {
            full = clean;
          } else {
            full = `omniroute/${clean}`;
          }
          if (allowed(full, "background", cfg) || allowed(full, "subagent", cfg)) {
            return clean.startsWith("omniroute/") ? clean.slice("omniroute/".length) : clean;
          }
          return null;
        }
        const providers = Array.isArray(cfg?.providers) ? cfg.providers : [];
        if (!cfg?.version || providers.includes("omniroute")) {
          const ranked = pickRankedVisionModel(visionRankingPath, cfg);
          if (ranked) return ranked;
        }
        return "auto";
      },
      // Only hard-pin `--model <id>` in bin/see when cfg.visionModel is explicitly configured by
      // the user; otherwise let bin/see run in auto mode so it walks its full ranked -> gateway ->
      // direct fallback chain and triggers background stale-ranking recalibration.
      isExplicitModel: () => {
        const cfg = fs.existsSync(zenithCfgPath) ? loadZenithConfig(zenithCfgPath) : loadZenithConfig();
        return typeof cfg.visionModel === "string" && Boolean(cfg.visionModel.trim());
      },
      failureTtlMs: DEFAULT_FAILURE_TTL_MS,
      configPath: fs.existsSync(zenithCfgPath) ? zenithCfgPath : undefined,
      seeBin: resolveConfigFile(configDir, "bin/see"),
      cachePath: path.join(stateDir, "vision-cache.json"),
      scratch: path.join(os.tmpdir(), "opencode-vision"),
      log,
    });
    const slashCommands = new SlashCommands({ configDir, defaultDir: DEFAULT_DIR });
    const lessons = new Lessons({
      file: path.join(stateDir, "lessons.json"),
      log,
      chat: (prompt) => learnChat(prompt, configDir),
      embed: (texts) => embedDocs(texts, 20_000),
    });
    const finder = new SkillFinder({
      dir: configDir,
      routesPath,
      statePath: path.join(stateDir, "skill-finder.json"),
      log,
    });
    const browsers = new Browsers({ bin: resolveConfigFile(configDir, "bin/browser-ctl"), log });
    const playbooks = new Playbooks(playbooksPath, path.join(stateDir, "playbook-vectors.json"));
    const recall = new Recall(resolveMemoryDb(configDir));
    const skills = new Skills({
      skillsDirs: [
        ...skillDirectories(configDir),
        ...(configDir !== DEFAULT_DIR ? [path.join(DEFAULT_DIR, "skills")] : []),
      ],
      routesPath,
      vectorCache: path.join(stateDir, "skill-vectors.json"),
      examplesPath: resolveConfigFile(configDir, "skill-examples.json"),
      learnedPath: path.join(stateDir, "skill-learned.json"),
      neutralPath: resolveConfigFile(configDir, "skill-neutral-prompts.json"),
    });
    const secretFiles = [
      path.join(configDir, "free-models.env"),
      ...(process.env.OPENCODE_CONFIG_DIR ? [] : [path.join(os.homedir(), ".config", "opencode", "free-models.env")]),
    ];
    const secretGuard = new SecretGuard(secretFiles);
    const handoffTracker = new ModelHandoffTracker();
    const breaker = new ThrashCircuitBreaker({ log });
    const readViewport = new ReadViewport();

    shared = {
      configDir,
      stateDir,
      log,
      links,
      vision,
      slashCommands,
      lessons,
      finder,
      browsers,
      playbooks,
      recall,
      skills,
      secretGuard,
      handoffTracker,
      breaker,
      readViewport,
      warmed: false,
      loaded: false,
      decisions: new Map(),
      sessionDecision: new Map(),
      learnedCalls: new Set(),
      turnScopes: new Map(),
      turnEnvelopes: new Map(),       // Map<sessionID, Map<userMsgId, string>> (max 60/session)
      hydratedEnvelopes: new Set(),   // sessionIDs checked against disk checkpoints
      stepNotices: new Map(),         // Map<sessionID, string[]> queued mid-turn notices
      sentStepNoticeKeys: new Set(),  // `${sessionID}:${noticeKey}` deduplication
      lockedToolNotices: new Map(),   // Map<sessionID, Map<toolResultId, string>> fallback tail locks
      lockedLinkAnnotations: new Map(), // Map<sessionID, Map<toolResultId, string>> prompt-cache-safe linkcheck locks
      sentLinkToolIds: new Map(),     // Map<sessionID, Set<toolResultId>> tool results already sent to provider
      sessionRecalledTitles: new Map(),
      sessionDirs: new Map(),
      mediaSeen: new Map(),
      toolPruneSeen: new Set(),
      breakerTurnTrips: new Map(),    // Map<sessionID, { turnId, count }>
      effortTelemetry: [],            // compact effortHint ring buffer (max 200)
      compactionCounts: new Map(),    // Map<sessionID, number>
      rolloverLatch: new Map(),       // Map<sessionID, { turnIndex, tokens, at }>
      sessionTurnCounts: new Map(),   // Map<sessionID, { lastUserId, turns }>
    };
    sharedByConfigDir.set(configDir, shared);
  }

  if (!shared.warmed && (doRecall || doSkills || doPlaybooks)) {
    shared.warmed = true;
    warm();
  }
  if (!shared.loaded) {
    shared.loaded = true;
    const tLoad = performance.now();
    try { shared.skills.refresh(); } catch (e) { shared.log(`skill index error: ${e.message}`); }
    try { shared.recall.load(); } catch (e) { shared.log(`memory load error: ${e.message}`); }
    try { shared.playbooks.refresh(); } catch (e) { shared.log(`playbooks error: ${e.message}`); }
    shared.log(`setup: indexes loaded in ${Math.round(performance.now() - tLoad)}ms`);
  }

  return shared;
}

function messageAlreadyHasEnvelope(msg, envelope) {
  if (!envelope || !msg) return true;
  if (typeof msg.content === "string") return msg.content.includes(envelope);
  if (!Array.isArray(msg.content)) return false;
  return msg.content.some((p) => p?.type === "text" && typeof p.text === "string" && p.text === envelope);
}

function appendToLatestToolResult(messages, toolNoticeMap, queuedTexts) {
  if (!Array.isArray(messages)) return messages;
  let out = messages;

  // 1. Re-apply any previously locked tool-result notices so earlier tool results stay byte-identical
  if (toolNoticeMap && toolNoticeMap.size > 0) {
    for (let i = 0; i < out.length; i++) {
      const m = out[i];
      if (m?.role !== "tool" || !Array.isArray(m.content)) continue;
      let copy = null;
      for (let j = 0; j < m.content.length; j++) {
        const part = m.content[j];
        if (part?.type !== "tool-result" || !part.id || !toolNoticeMap.has(part.id)) continue;
        const locked = toolNoticeMap.get(part.id);
        const rt = resultText(part);
        if (!rt || rt.text.includes(locked)) continue;
        copy ??= structuredClone(m);
        resultText(copy.content[j]).set(`${rt.text}\n\n${locked}`);
      }
      if (copy) {
        if (out === messages) out = messages.slice();
        out[i] = copy;
      }
    }
  }

  // 2. Drain new queued notices onto ONLY the very latest tool result (if any), never touching u_K!
  if (queuedTexts && queuedTexts.length > 0) {
    for (let i = out.length - 1; i >= 0; i--) {
      const m = out[i];
      if (m?.role !== "tool" || !Array.isArray(m.content)) continue;
      for (let j = m.content.length - 1; j >= 0; j--) {
        const part = m.content[j];
        if (part?.type !== "tool-result") continue;
        const rt = resultText(part);
        if (!rt) continue;
        const combined = queuedTexts.join("\n\n");
        const copy = structuredClone(m);
        resultText(copy.content[j]).set(`${rt.text}\n\n${combined}`);
        if (out === messages) out = messages.slice();
        out[i] = copy;
        if (part.id && toolNoticeMap) {
          const prev = toolNoticeMap.get(part.id);
          toolNoticeMap.set(part.id, prev ? `${prev}\n\n${combined}` : combined);
          if (toolNoticeMap.size > 80) toolNoticeMap.delete(toolNoticeMap.keys().next().value);
        }
        queuedTexts.length = 0;
        return out;
      }
    }
  }

  return out;
}

const LINK_NOTE_MARKER = "\n\n[harness link check";

function applyCacheAwareLinkNotes(messages, links, lockedMap, sentIds) {
  if (!Array.isArray(messages)) return { messages, notes: 0 };
  let out = messages;
  const newlyAnnotated = new Set();

  // 1. Re-apply locked linkcheck annotations on historical tool results so TTL expiration never mutates the cached prefix.
  if (lockedMap && lockedMap.size > 0) {
    for (let i = 0; i < out.length; i++) {
      const m = out[i];
      if (!Array.isArray(m?.content)) continue;
      let copy = null;
      for (let j = 0; j < m.content.length; j++) {
        const part = m.content[j];
        if (part?.type !== "tool-result" || !part.id || !lockedMap.has(part.id)) continue;
        const locked = lockedMap.get(part.id);
        const rt = resultText(part);
        if (!rt || rt.text.includes("[harness link check")) continue;
        copy ??= structuredClone(m);
        resultText(copy.content[j]).set(`${rt.text}${locked}`);
      }
      if (copy) {
        if (out === messages) out = messages.slice();
        out[i] = copy;
      }
    }
  }

  // 2. Annotate ONLY tool results not already sent in an earlier cached request (never retroactively mutate sent prefix).
  const candidate = links.annotate(out);
  let notes = 0;
  if (candidate.notes) {
    let next = out;
    for (let i = 0; i < out.length; i++) {
      if (candidate.messages[i] === out[i]) continue;
      const origMsg = out[i];
      const candMsg = candidate.messages[i];
      if (!Array.isArray(origMsg?.content) || !Array.isArray(candMsg?.content)) continue;
      let copy = null;
      for (let j = 0; j < origMsg.content.length; j++) {
        const origPart = origMsg.content[j];
        const candPart = candMsg.content[j];
        if (origPart?.type !== "tool-result" || candPart?.type !== "tool-result") continue;
        const origRt = resultText(origPart);
        const candRt = resultText(candPart);
        if (!origRt || !candRt || origRt.text === candRt.text) continue;
        // Skip retroactive mutation of an already-sent tool result
        if (origPart.id && sentIds.has(origPart.id)) continue;
        const idx = candRt.text.indexOf(LINK_NOTE_MARKER);
        const suffix = idx >= 0 ? candRt.text.slice(idx) : candRt.text.slice(origRt.text.length);
        copy ??= structuredClone(origMsg);
        resultText(copy.content[j]).set(candRt.text);
        notes += 1;
        if (origPart.id && lockedMap) {
          lockedMap.set(origPart.id, suffix);
          if (lockedMap.size > 80) lockedMap.delete(lockedMap.keys().next().value);
          newlyAnnotated.add(origPart.id);
        }
      }
      if (copy) {
        if (next === out) next = out.slice();
        next[i] = copy;
      }
    }
    out = next;
  }

  // 3. Record all current tool-result IDs as sent so future turns cannot retroactively mutate them.
  for (const m of out) {
    if (!Array.isArray(m?.content)) continue;
    for (const part of m.content) {
      if (part?.type === "tool-result" && part.id && !sentIds.has(part.id)) {
        sentIds.add(part.id);
        if (sentIds.size > 500) sentIds.delete(sentIds.values().next().value);
      }
    }
  }

  return { messages: out, notes, newlyAnnotated: newlyAnnotated.size };
}

function turnSliceEnd(messages, envMap, turnId) {
  const start = messages.findIndex((m, k) => m?.role === "user" && (m.id || String(k)) === turnId);
  if (start < 0) return -1;
  for (let i = start + 1; i < messages.length; i++) {
    const m = messages[i];
    if (m?.role === "user" && envMap.has(m.id || String(i))) return i;
  }
  return messages.length;
}

function sanitizeMigratedLegacyEnv(configDir) {
  if (
    process.env.OPENCODE_NO_SKILL_ROUTER !== "1" ||
    process.env.OPENCODE_NO_PLAYBOOKS !== "1" ||
    process.env.OPENCODE_PRUNE_KEEP !== "6" ||
    process.env.OPENCODE_PRUNE_CHUNK !== "6"
  ) {
    return false;
  }
  const envFile = path.join(configDir, "free-models.env");
  try {
    const raw = fs.readFileSync(envFile, "utf8");
    if (!/^#\s*OPENCODE_NO_SKILL_ROUTER=1\b/m.test(raw)) return false;
    if (/^\s*(?:export\s+)?OPENCODE_NO_SKILL_ROUTER\s*=/m.test(raw)) return false;
  } catch {
    return false;
  }
  for (const k of [
    "OPENCODE_NO_SKILL_ROUTER",
    "OPENCODE_NO_PLAYBOOKS",
    "OPENCODE_PRUNE_KEEP",
    "OPENCODE_PRUNE_CHUNK",
    "OPENCODE_SILENT_EVERY",
  ]) {
    delete process.env[k];
  }
  return true;
}

export default {
  id: "context-engine",
  async setup(api) {
    if (process.env.OPENCODE_CONTEXT_ENGINE === "0") return;
    if (!api?.session?.hook) return;
    const sessionHandoff = new SessionHandoffCoordinator(api);

    const DIR = resolveConfigDir();
    sanitizeMigratedLegacyEnv(DIR);
    const OPENCODE_DB = resolveOpencodeDb(DIR);
    const doSkills = (process.env.OPENCODE_NO_SKILL_ROUTER || envKey("OPENCODE_NO_SKILL_ROUTER", DIR)) !== "1";
    const doRecall = process.env.OPENCODE_NO_RECALL !== "1";
    const doPrune = process.env.OPENCODE_NO_PRUNE !== "1";
    const doPlaybooks = (process.env.OPENCODE_NO_PLAYBOOKS || envKey("OPENCODE_NO_PLAYBOOKS", DIR)) !== "1";
    const doVision = process.env.OPENCODE_NO_VISION !== "1";
    const doLinks = process.env.OPENCODE_NO_LINKCHECK !== "1";
    const doHints = process.env.OPENCODE_NO_HINTS !== "1";
    const doProgress = process.env.OPENCODE_NO_PROGRESS !== "1";
    const doAnswerCheck = process.env.OPENCODE_NO_ANSWER_CHECK !== "1";
    const doMedia = process.env.OPENCODE_NO_MEDIA_CAP !== "1";
    const doLessons = process.env.OPENCODE_NO_LESSONS !== "1";

    const shared = getSharedResources(DIR, { doRecall, doSkills, doPlaybooks });
    const {
      log,
      links,
      vision,
      slashCommands,
      lessons,
      finder,
      browsers,
      playbooks,
      recall,
      skills,
      secretGuard,
      handoffTracker,
      breaker,
      readViewport,
      decisions,
      sessionDecision,
      learnedCalls,
      turnScopes,
      turnEnvelopes,
      hydratedEnvelopes,
      stepNotices,
      sentStepNoticeKeys,
      lockedToolNotices,
      lockedLinkAnnotations,
      sentLinkToolIds,
      sessionRecalledTitles,
      sessionDirs,
      mediaSeen,
      toolPruneSeen,
      breakerTurnTrips,
      effortTelemetry,
      compactionCounts,
      rolloverLatch,
      sessionTurnCounts,
    } = shared;

    const loadActiveZenithCfg = () => {
      const p = path.join(DIR, "zenith-config.json");
      return fs.existsSync(p) ? loadZenithConfig(p) : loadZenithConfig();
    };

    function enqueueStepNotice(sessionID, dedupeKey, text) {
      if (!sessionID || !text) return;
      const fullKey = `${sessionID}:${dedupeKey}`;
      if (sentStepNoticeKeys.has(fullKey)) return;
      sentStepNoticeKeys.add(fullKey);
      if (sentStepNoticeKeys.size > 2000) sentStepNoticeKeys.delete(sentStepNoticeKeys.values().next().value);
      let q = stepNotices.get(sessionID);
      if (!q) {
        q = [];
        stepNotices.set(sessionID, q);
        if (stepNotices.size > 300) stepNotices.delete(stepNotices.keys().next().value);
      }
      q.push(text);
    }

    function getSessionEnvelopes(sessionID) {
      let envMap = turnEnvelopes.get(sessionID);
      if (!envMap) {
        envMap = new Map();
        if (sessionID && !hydratedEnvelopes.has(sessionID) && /^ses_[a-zA-Z0-9_-]+$/.test(sessionID)) {
          hydratedEnvelopes.add(sessionID);
          if (hydratedEnvelopes.size > 500) hydratedEnvelopes.delete(hydratedEnvelopes.values().next().value);
          try {
            const ckptFile = path.join(DIR, "state", "checkpoints", `${sessionID}.json`);
            const saved = JSON.parse(fs.readFileSync(ckptFile, "utf-8"));
            if (saved?.turnEnvelopes && typeof saved.turnEnvelopes === "object") {
              for (const [k, v] of Object.entries(saved.turnEnvelopes)) {
                if (typeof v === "string") envMap.set(k, v);
              }
            }
          } catch {}
        }
        turnEnvelopes.set(sessionID, envMap);
        if (turnEnvelopes.size > 300) turnEnvelopes.delete(turnEnvelopes.keys().next().value);
      }
      return envMap;
    }

    function recordEffortHint(sessionID, hint) {
      if (!hint) return;
      effortTelemetry.push({ sessionID: sessionID || "", at: Date.now(), ...hint });
      if (effortTelemetry.length > 200) effortTelemetry.shift();
      if (hint.escalated) {
        log(`${sessionID || "-"} effort-router: ${hint.effort} (${hint.reason}, mode=${hint.mode}, testFails=${hint.consecutiveTestFailures}, files=${hint.modifiedFiles})`);
      }
    }

    function writeCheckpoint(ev, label = "") {
      if (!ev?.sessionID || !/^ses_[a-zA-Z0-9_-]+$/.test(ev.sessionID)) return null;
      if (!process.env.OPENCODE_CONFIG_DIR && DIR === DEFAULT_DIR && IS_REPO_CHECKOUT) return null;
      const dir = path.join(DIR, "state", "checkpoints");
      try {
        const envMap = turnEnvelopes.get(ev.sessionID);
        return writeCoupledCheckpoint({
          checkpointDir: dir,
          sessionID: ev.sessionID,
          model: modelString(ev.model),
          agent: ev.agent,
          messages: ev.messages || [],
          turnEnvelopes: envMap ? Object.fromEntries(envMap) : {},
          cwd: ev.directory || ev.cwd || "",
          label,
        });
      } catch {
        return null;
      }
    }

    function capImages(ev) {
      if (!doMedia || !Array.isArray(ev.messages)) return;
      try {
        const all = SUMMARY_AGENTS.has(ev.agent);
        const { messages, stats } = capMedia(ev.messages, { sessionID: ev.sessionID, all });
        if (!stats.dropped) return;
        ev.messages = messages;
        const mark = `${ev.agent}:${stats.dropped}/${stats.level}`;
        if (mediaSeen.get(ev.sessionID) === mark) return;
        mediaSeen.set(ev.sessionID, mark);
        if (mediaSeen.size > 300) mediaSeen.delete(mediaSeen.keys().next().value);
        log(`${ev.sessionID} media: ${stats.images} images, ${(stats.bytes / 1048576).toFixed(1)} MB inlined; ${all ? `all left out of the ${ev.agent} request` : `${stats.dropped} oldest replaced by notes (${(stats.saved / 1048576).toFixed(1)} MB${stats.level ? `, budget level ${stats.level}` : ""})`}`);
      } catch (e) { log(`media cap error: ${e.message}`); }
    }

    function pruneTools(ev) {
      if (process.env.OPENCODE_NO_TOOL_PRUNE === "1" || !ev.tools || typeof ev.tools !== "object") return;
      const dropAll = ["title", "summary"].includes(ev.agent);
      const dropEdit = ["explore", "explorer", "plan"].includes(ev.agent);
      if (!dropAll && !dropEdit) return;
      const EDIT_TOOLS = ["edit", "write", "patch", "multiedit", "apply_patch", "hashline_edit"];
      let dropped = [];
      if (Array.isArray(ev.tools)) {
        const before = ev.tools.length;
        ev.tools = dropAll ? [] : ev.tools.filter((t) => !EDIT_TOOLS.includes(t.name ?? t.id));
        dropped = ev.tools.length < before ? [`${before - ev.tools.length} tool(s)`] : [];
      } else {
        dropped = Object.keys(ev.tools).filter((n) => dropAll || EDIT_TOOLS.includes(n));
        if (dropped.length) {
          ev.tools = { ...ev.tools };
          for (const n of dropped) delete ev.tools[n];
        }
      }
      if (!dropped.length) return;
      const key = `${ev.sessionID}:${ev.agent}`;
      if (!toolPruneSeen.has(key)) {
        toolPruneSeen.add(key);
        if (toolPruneSeen.size > 300) toolPruneSeen.delete(toolPruneSeen.values().next().value);
        log(`${ev.sessionID} tool prune (${ev.agent}): dropped ${dropped.join(", ")}`);
      }
    }

    const learnLater = (sessionID, delayMs, fn) => {
      const t = setTimeout(() => fn().catch((e) => log(`lessons: ${e.message}`)), delayMs);
      t.unref?.();
      return t;
    };

    function learnFromSkillCalls(ev) {
      if (!Array.isArray(ev.messages)) return;
      let lastUser = "";
      for (const m of ev.messages) {
        if (m?.role === "user") { const t = lastUserText([m]).text; if (t) lastUser = t; continue; }
        if (m?.role !== "assistant" || !Array.isArray(m.content)) continue;
        for (const p of m.content) {
          if (p?.type !== "tool-call" || p.name !== "skill" || learnedCalls.has(p.id)) continue;
          learnedCalls.add(p.id);
          const id = p.input?.name || p.input?.id || p.input?.skill;
          if (id && lastUser && skills.learn(String(id), lastUser)) log("learned skill association");
        }
      }
      if (learnedCalls.size > 2000) learnedCalls.clear();
    }

    async function strongStart(ev, notes, why) {
      if (process.env.OPENCODE_NO_STRONG_START === "1" || notes.some((n) => n.startsWith("strong-start"))) return;
      if (isPinned(ev.sessionID)) { notes.push(`strong-start(${why}):skipped, model pinned`); return; }
      const cur = modelString(ev.model);
      const zCfg = loadActiveZenithCfg();
      if (isStrong(cur, zCfg, DIR)) return;
      const strong = strongModel(cur, { avoidCooling: true, configDir: DIR });
      if (!allowed(strong, "fallback", zCfg)) return;
      if (!strong) { notes.push(`strong-start(${why}):skipped, every strong route is cooling`); return; }
      try {
        await api.session.switchModel({ sessionID: ev.sessionID, model: toModel(strong) });
        notes.push(`strong-start(${why}):${cur || "?"}->${strong}`);
      } catch (e) { log(`strong-start failed: ${e.message}`); }
    }

    async function decide(ev, text, id, slash = null) {
      const t0 = performance.now();
      const blocks = [];
      const notes = [];
      if (slash?.block) {
        blocks.push(slash.block);
        notes.push(`slash:${slash.matched.map((c) => c.name).join(",")}`);
      } else if (slash?.nativeCommand) {
        notes.push(`slash-native:${slash.nativeCommand}`);
      }
      const modelCaps = ev?.model ? providerCapabilities(ev.model, DIR) : null;
      const modelWindow = Number(modelCaps?.contextWindow || 0);
      const isLowContextModel = modelWindow > 0 && modelWindow < LOW_CONTEXT_SUPPRESS_THRESHOLD;
      if (isLowContextModel) {
        notes.push(`low-context:${modelWindow}`);
      }
      const doSkillsTurn = doSkills && !isLowContextModel;
      const doPlaybooksTurn = doPlaybooks && !isLowContextModel;
      const doLessonsTurn = doLessons && !isLowContextModel;
      const opts = { sessionID: ev.sessionID, agent: ev.agent };
      if ((doSkillsTurn || doRecall) && !text.includes("#nomem")) await embedQuery(text).catch(() => null);
      const tEmbed = performance.now() - t0;
      const [selected, mem, pb, br] = await Promise.all([
        doSkillsTurn ? skills.select(text, { ...opts, loaded: loadedSkills(ev.messages) }).catch((e) => (log(`skills: ${e.message}`), null)) : null,
        doRecall && !text.includes("#nomem")
          ? recall.recall(text, { sessionID: ev.sessionID, directory: ev.directory || ev.cwd || "" }).catch((e) => (log(`recall: ${e.message}`), null))
          : null,
        doPlaybooksTurn ? playbooks.select(text, ev.agent, { force: ownMachineChange(text) || ownMachineSession(ev.messages, text) ? ["own-machine"] : [] }).catch((e) => (log(`playbooks: ${e.message}`), null)) : null,
        isLowContextModel ? null : browsers.decide(maskPaths(text)).catch((e) => (log(`browsers: ${e.message}`), null)),
      ]);
      const sk = selected && routeMediaSkills(selected);
      const nativeMedia = (tools) => {
        if (!tools.length) return;
        blocks.push(`Only for explicit requests to create or edit the corresponding media, use the native ${tools.join(" or ")} tool. Wait for its completion notification without polling. If unavailable or unsuccessful, report the issue without switching backends.`);
        notes.push(`native:${tools.join(",")}`);
      };
      if (sk) nativeMedia(sk.tools);
      if (br) notes.push(`browser:${br.why}`);

      if (ev.agent === "build" && pb?.ids?.includes("own-machine") && (CHANGE_REQUEST.test(text) || FOLLOW_UP.test(text))) {
        const named = appsIn(text);
        if (named.length) notes.push(`apps:${named.join(",")}`);
        await strongStart(ev, notes, "own-machine");
      }
      const strongTrigger = slash?.active?.has("boost")
        ? "cmd:boost"
        : pb?.strong?.length
          ? `pb:${pb.strong[0]}`
          : "";
      if (ev.agent === "build" && strongTrigger) await strongStart(ev, notes, strongTrigger);
      if (pb?.ids.length) notes.push(`pb:${pb.why.join(",")}`);
      if (mem) {
        const r = formatRecall(mem);
        if (r) blocks.push(r);
        if (ev.sessionID && (mem.facts?.length || mem.core?.length)) {
          const prevTitles = sessionRecalledTitles.get(ev.sessionID) || [];
          const nextTitles = [
            ...new Set([
              ...prevTitles,
              ...(mem.core || []).map((f) => f.title).filter(Boolean),
              ...(mem.facts || []).map((f) => f.title).filter(Boolean),
            ]),
          ].slice(-12);
          sessionRecalledTitles.set(ev.sessionID, nextTitles);
          if (sessionRecalledTitles.size > 300) sessionRecalledTitles.delete(sessionRecalledTitles.keys().next().value);
        }
        notes.push(`mem:${mem.facts.map((f) => f.id).join(",") || "-"}/ep:${mem.episodes.length}${mem.semantic ? "" : "(kw)"}`);
      }
      const save = doRecall ? saveHint(text) : "";
      if (save) blocks.push(save);

      // Background skills.sh lookup: NEVER mutate `blocks` / `u_K` mid-turn! Queue into per-session
      // stepNotices drained via `experimental.step` (or latest tool result fallback).
      if (sk && !sk.tools.length && !sk.inject.length && !sk.hint.length && !text.includes("#noskills") && !SUBAGENT.test(text)) {
        finder.find(text, new Set([...skills.meta.keys(), "image-gen", "video-gen"])).then((found) => {
          if (!found) return;
          try { skills.refresh(); } catch {}
          const m = skills.meta.get(found.id);
          if (!m) return;
          const notice = [
            "<system-reminder>",
            `# Skill installed\nNo installed skill covered this request, so \`${found.id}\` (from ${found.source} on skills.sh, ${found.installs} installs, security-scanned) was installed just now and is loaded below. Mention that in one line in your reply; the user can remove it with \`oc-skills remove ${found.id}\`.`,
            injectedNote([found.id]),
            skillContent({ id: found.id, dir: m.dir, body: m.body }),
            "</system-reminder>",
          ].join("\n\n");
          enqueueStepNotice(ev.sessionID, `skill:${found.id}`, notice);
          log(`${ev.sessionID} skill-finder: ${found.id} installed, queued for next step`);
        }).catch((e) => log(`skill-finder: ${e.message}`));
      }

      const strongSkill = sk?.inject.find((s) => strongSkills(DIR).has(s.id));
      if (ev.agent === "build" && strongSkill) await strongStart(ev, notes, `skill:${strongSkill.id}`);
      if (sk) {
        if (sk.inject.length) blocks.push(injectedNote(sk.inject.map((s) => s.id)), ...sk.inject.map((s) => s.content));
        const h = hintBlock(sk.hint);
        if (h) blocks.push(h);
        if (sk.inject.length || sk.hint.length) {
          notes.push(`skills:${sk.inject.map((s) => `+${s.id}(${s.why})`).concat(sk.hint.map((s) => `?${s.id}(${s.why})`)).join(" ")}`);
        }
      }
      if (!doSkillsTurn && !text.includes("#noskills") && !SUBAGENT.test(text)) {
        const matches = mentionedSkills(text, skills.refresh().skills, loadedSkills(ev.messages));
        const { inject: named, tools } = routeMediaSkills({ inject: matches, hint: [] });
        nativeMedia(tools);
        if (named.length) {
          blocks.push(injectedNote(named.map((s) => s.id)), ...named.map((s) => skillContent({ id: s.id, ...(skills.meta.get(s.id) || {}) })));
          notes.push(`skills:${named.map((s) => `+${s.id}(@named)`).join(" ")}`);
        }
      }
      if (doLessonsTurn && !SUBAGENT.test(text)) {
        try {
          const scopes = [...(pb?.ids || []).map((x) => `pb:${x}`), ...(sk?.inject || []).map((x) => `skill:${x.id}`)];
          const prev = turnScopes.get(ev.sessionID);
          if (prev && prev.key !== `${ev.sessionID}:${id}` && CORRECTION.test(text)) {
            notes.push("lessons:correction");
            lessons.outcome(prev.key, "continue");
            learnLater(ev.sessionID, 20_000, async () => {
              const { rows, parent, dir } = sessionRows(ev.sessionID, OPENCODE_DB);
              if (parent || LEARN_QUIET_DIR.test(dir)) return;
              const turn = turnRows(rows, prev.text);
              if (turn.length) await lessons.learn({ key: `${prev.key}:corrected`, turn: turnTranscript(turn, { correction: text }), scopes: prev.scopes, source: ev.sessionID });
            });
          }
          const key = `${ev.sessionID}:${id}`;
          turnScopes.set(ev.sessionID, { key, scopes, text });
          if (turnScopes.size > 300) turnScopes.delete(turnScopes.keys().next().value);
          const sel = lessons.select({ scopes, text, turnKey: key });
          if (sel) { blocks.push(sel.block); notes.push(`lessons:${sel.ids.join(",")}`); }
        } catch (e) { log(`lessons: ${e.message}`); }
      }
      const total = performance.now() - t0;
      log(`${ev.agent || "-"} ${ev.sessionID} ${Math.round(total)}ms (embed ${Math.round(tEmbed)} rest ${Math.round(total - tEmbed)}) ${notes.length} decisions`);
      const named = !br && browserServers().find((s) => new RegExp(`\\btools\\.${s}\\b`, "i").test(text));
      const sheet = named ? browserSheet(named) : pb?.ids?.includes("browser-task") ? browserSheet("browser") : "";
      const brNote = br ? `<system-reminder>\nBrowser choice (from the harness, not the user; do not mention it):\n${br.text}\n</system-reminder>`
        : sheet ? `<system-reminder>\nBrowser tools (from the harness, not the user): ${sheet}\n</system-reminder>` : "";
      return { blocks, reminder: [pb?.text, brNote].filter(Boolean).join("\n"), fix: !!pb?.ids?.includes("own-machine") };
    }

    const hookRegistrations = [];

    hookRegistrations.push(
      api.session.hook("context", async (ev) => {
        const isSkippedAgent = SKIP_AGENTS.has(ev?.agent);
        try {
          if (ev?.sessionID && (ev.directory || ev.cwd || api?.location?.directory)) {
            sessionDirs.set(ev.sessionID, ev.directory || ev.cwd || api?.location?.directory);
            if (sessionDirs.size > 300) sessionDirs.delete(sessionDirs.keys().next().value);
          }
          pruneTools(ev);
          const breakerTripped = breaker.consumeRecentTrip(ev.sessionID);
          if (!Array.isArray(ev.system) || isSkippedAgent) {
            applyEffortOption(ev, {
              breakerTripped,
              configDir: DIR,
              onEffortHint: (h) => recordEffortHint(ev.sessionID, h),
            });
            capImages(ev);
          }
          if (!Array.isArray(ev.system)) return;
          for (const s of ev.system) {
            if (s && typeof s.text === "string" && s.text.includes("<available_skills>")) s.text = compactCatalog(s.text);
          }
          if (isSkippedAgent) {
            if (process.env.OPENCODE_CONTEXT_DUMP) dumpSizes(ev, process.env.OPENCODE_CONTEXT_DUMP);
            return;
          }

          if (doSkills) learnFromSkillCalls(ev);
          if (doVision) ev.messages = await vision.annotate(ev.messages, { model: ev.model, configDir: DIR });
          capImages(ev);

          const { id, text } = lastUserText(ev.messages);
          if (!text) {
            applyEffortOption(ev, {
              breakerTripped,
              configDir: DIR,
              onEffortHint: (h) => recordEffortHint(ev.sessionID, h),
            });
            return;
          }

          // Upgrade 3: Reset circuit-breaker ring buffer when a new user turn begins
          breaker.onUserTurn(ev.sessionID, id);
          let tripState = breakerTurnTrips.get(ev.sessionID);
          if (!tripState || tripState.turnId !== id) {
            tripState = { turnId: id, count: 0 };
            breakerTurnTrips.set(ev.sessionID, tripState);
            if (breakerTurnTrips.size > 300) breakerTurnTrips.delete(breakerTurnTrips.keys().next().value);
          }
          if (breakerTripped) tripState.count += 1;

          // Inline & stacked slash commands (before effort router & decide so /boost escalates effort + strongStart)
          let lastUserMsg = null;
          if (Array.isArray(ev.messages)) {
            for (let i = ev.messages.length - 1; i >= 0; i--) {
              const m = ev.messages[i];
              if (m?.role === "user" && (m.id === id || String(i) === id)) {
                lastUserMsg = m;
                break;
              }
            }
          }
          const skipSlash = SUBAGENT.test(text) || CHECKPOINT.test(text);
          const slash = skipSlash
            ? { nativeCommand: null, matched: [], active: new Set(), cleanArgs: text, block: "" }
            : slashCommands.resolve(text, { lastUserMsg });

          // Upgrade 5: Adaptive Planner-Executor & Escalating Effort Router with compact effortHint telemetry
          applyEffortOption(ev, {
            userText: text,
            breakerTripped,
            breakerTrips: tripState.count,
            deadEndCount: breaker.getDeadEnds(ev.sessionID).length,
            boosted: slash.active.has("boost"),
            configDir: DIR,
            onEffortHint: (h) => recordEffortHint(ev.sessionID, h),
          });

          const key = `${ev.sessionID}:${id}`;
          let d = decisions.get(key);
          const first = !d;
          if (!d && CHECKPOINT.test(text)) {
            if (COMPACTION.test(text) && ev.sessionID) {
              turnEnvelopes.delete(ev.sessionID);
              lockedToolNotices.delete(ev.sessionID);
              lockedLinkAnnotations.delete(ev.sessionID);
              sentLinkToolIds.delete(ev.sessionID);
            }
            d = sessionDecision.get(ev.sessionID) || { blocks: [] };
            decisions.set(key, d);
            log(`${ev.sessionID} ${COMPACTION.test(text) ? "compaction checkpoint" : "subagent result"}: ${sessionDecision.has(ev.sessionID) ? "kept the last request's context" : "no earlier request seen"}`);
          }
          if (!d) {
            d = await decide(ev, text, id, slash);
            decisions.set(key, d);
            if (decisions.size > 500) decisions.delete(decisions.keys().next().value);
          }
          sessionDecision.set(ev.sessionID, d);
          if (sessionDecision.size > 200) sessionDecision.delete(sessionDecision.keys().next().value);

          const curModelStr = modelString(ev.model);
          const workDir = ev.directory || ev.cwd || sessionDirs.get(ev.sessionID) || api?.location?.directory || "";
          const activeSecrets = process.env.OPENCODE_NO_SECRET_GUARD === "1" ? [] : secretGuard.secrets(workDir);

          let turnInfo = ev.sessionID ? sessionTurnCounts.get(ev.sessionID) : null;
          if (ev.sessionID) {
            if (!turnInfo) {
              turnInfo = { lastUserId: id, turns: 1 };
              sessionTurnCounts.set(ev.sessionID, turnInfo);
              if (sessionTurnCounts.size > 300) sessionTurnCounts.delete(sessionTurnCounts.keys().next().value);
            } else if (turnInfo.lastUserId !== id) {
              turnInfo.lastUserId = id;
              turnInfo.turns += 1;
            }
          }

          let gitTruth = null;
          const willSwitch = process.env.OPENCODE_NO_HANDOFF !== "1" && handoffTracker.willSwitch(ev.sessionID, curModelStr, ev.messages);
          if (willSwitch && workDir) {
            gitTruth = await captureGitGroundTruth(workDir, 500);
          }

          const handoff = process.env.OPENCODE_NO_HANDOFF === "1"
            ? ""
            : handoffTracker.forRequest(ev.sessionID, id, curModelStr, ev.messages, {
                secrets: activeSecrets,
                git: gitTruth,
                configDir: DIR,
              });
          if (handoff && first) {
            log(`${ev.sessionID} model-handoff injected for ${curModelStr}`);
            const dg = handoffTracker.lastDowngrade.get(ev.sessionID);
            if (dg?.downgraded) log(`${ev.sessionID} model-downgrade detected: ${dg.reason}`);
          }
          if (Array.isArray(ev.messages) && (handoff || handoffTracker.hasSwitched(ev.sessionID))) {
            ev.messages = sanitizeForeignReasoning(ev.messages, curModelStr, Boolean(handoff));
          }

          let measuredTokens = extractMeasuredTokens(ev.messages);
          if (measuredTokens === null && typeof api.session?.context === "function" && ev.sessionID) {
            try {
              const ctxInfo = await api.session.context({ sessionID: ev.sessionID });
              measuredTokens = extractMeasuredTokens(ev.messages, ctxInfo);
            } catch {}
          }
          const compactionCount = ev.sessionID ? (compactionCounts.get(ev.sessionID) || 0) : 0;
          const cfg = loadActiveZenithCfg();
          const failoverSafeMode = cfg.failoverSafeMode === true || process.env.OPENCODE_FAILOVER_SAFE_MODE === "1";
          const budget = contextBudget(ev.messages, ev.model, ev.system, ev.tools, DIR, {
            measuredTokens,
            compactionCount,
            failoverSafeMode,
          });

          const isSubagentSession = Array.isArray(ev.messages) && SUBAGENT.test(firstUserText(ev.messages));
          const lastMsg = Array.isArray(ev.messages) && ev.messages.length ? ev.messages[ev.messages.length - 1] : null;
          const isCleanBoundary = lastMsg?.role === "user";
          let rolloverNotice = "";
          const manualHandoff = /^# Zenith New Handoff\b/.test(text.trim());
          if ((budget.shouldRollover || manualHandoff) && isCleanBoundary && !isSubagentSession &&
              ev.sessionID && !COMPACTION.test(text) && process.env.OPENCODE_NO_HANDOFF !== "1" &&
              !lastMsg.metadata?.synthetic && lastMsg.type !== "synthetic" && !/^Zenith handoff saved:/.test(text)) {
            const prevLatch = rolloverLatch.get(ev.sessionID);
            const curTurns = turnInfo?.turns || 1;
            const cooldownOk =
              !prevLatch ||
              (curTurns - prevLatch.turnIndex >= 5) ||
              (budget.estimatedTokens - prevLatch.tokens >= 25_000);
            if (cooldownOk || (manualHandoff && prevLatch?.turnIndex !== curTurns)) {
              rolloverLatch.set(ev.sessionID, { turnIndex: curTurns, tokens: budget.estimatedTokens, at: Date.now() });
              if (rolloverLatch.size > 300) rolloverLatch.delete(rolloverLatch.keys().next().value);
              if (!gitTruth && workDir) {
                gitTruth = await captureGitGroundTruth(workDir, 500);
              }
              const dg = handoffTracker.lastDowngrade.get(ev.sessionID);
              const yaml = buildHandoffV2(ev.messages, {
                sessionID: ev.sessionID,
                sourceModel: curModelStr,
                targetModel: curModelStr,
                downgraded: handoffTracker.hasDowngraded(ev.sessionID),
                downgradeReason: dg?.reason || "",
                git: gitTruth,
                deadEnds: breaker.getDeadEnds(ev.sessionID),
                loadedSkills: [...loadedSkills(ev.messages)],
                secrets: activeSecrets,
              });
              const written = workDir ? writeHandoffFile(workDir, ev.sessionID, yaml) : null;
              const handoffLoc = written ? written.path : ".zenith/handoffs/latest.yaml";
              const target = written && await sessionHandoff.create({
                sourceSessionID: ev.sessionID, workDir, turn: id, handoffPath: written.path, yaml,
              });
              const action = target
                ? `Show this exact Markdown link to the user in your reply: ${target.notice}. Type continue there to resume. Manual fallback: /handoff ${ev.sessionID}.`
                : written ? `Resume with /handoff ${ev.sessionID} in a fresh session.`
                  : "Snapshot write failed. Do not claim a handoff was saved.";
              rolloverNotice = `<system-reminder>\nContext rollover recommended (${budget.tier}). ${action}\n</system-reminder>`;
              log(`${ev.sessionID} rollover-latch: tier=${budget.tier} tokens=${budget.estimatedTokens} compactions=${compactionCount} file=${handoffLoc}`);
            }
          }

          // Upgrade 1: Freeze each turn's finalized `<system-reminder>` user tail envelope in `turnEnvelopes`
          // and re-apply frozen envelopes to historical user messages `u_1..u_K` on Turn `K+1`.
          const envMap = getSessionEnvelopes(ev.sessionID || "default");
          let newlyFrozen = false;
          if (!envMap.has(id)) {
            const tailBlocks = [...(d.blocks || []), ...(handoff ? [handoff] : [])];
            const partsToFreeze = [];
            if (tailBlocks.length) partsToFreeze.push(`<system-reminder>\n${tailBlocks.join("\n\n")}\n</system-reminder>`);
            if (doProgress && !isSubagentSession) {
              partsToFreeze.push(CANCEL_REQUEST.test(text) ? CANCEL_REPLY_NOTE : REPLY_NOTE);
            }
            if (d.reminder) partsToFreeze.push(d.reminder);
            if (rolloverNotice) partsToFreeze.push(rolloverNotice);

            const frozenEnvelope = partsToFreeze.filter(Boolean).join("\n");
            envMap.set(id, frozenEnvelope);
            while (envMap.size > 60) envMap.delete(envMap.keys().next().value);
            newlyFrozen = true;
          } else if (rolloverNotice) {
            enqueueStepNotice(ev.sessionID, `${id}:rollover`, rolloverNotice);
          }

          if (Array.isArray(ev.messages)) {
            // Re-apply frozen envelopes to all user messages `u_1 .. u_K` in order
            for (let idx = 0; idx < ev.messages.length; idx++) {
              const m = ev.messages[idx];
              if (m?.role !== "user") continue;
              const mId = m.id || String(idx);
              const frozen = envMap.get(mId);
              if (frozen && !messageAlreadyHasEnvelope(m, frozen)) {
                ev.messages = appendToUser(ev.messages, mId, frozen);
              }
            }
            if (COMPACTION.test(text)) {
              ev.messages = appendToUser(ev.messages, id, CONTINUE_NOTE);
            }
          }
          if (newlyFrozen) writeCheckpoint(ev);

          if (doPrune && Array.isArray(ev.messages)) {
            if (budget.emergency) {
              const pct = budget.utilization !== null ? `${Math.round(budget.utilization * 100)}%` : `${budget.estimatedTokens} tok`;
              log(`${ev.sessionID} context budget EMERGENCY at ${pct}`);
            } else if (budget.zone === "prepare-checkpoint") {
              log(`${ev.sessionID} context budget: prepare checkpoint (${Math.round(budget.utilization * 100)}%)`);
            }
            const pruneCtx = {
              hasCache: cfg.cacheAwarePruning !== false && budget.hasCache,
              contextUtilization: budget.utilization,
              estimatedTokens: budget.estimatedTokens,
              emergency: budget.emergency,
            };
            const pre = cfg.toolOutputCompression === false ? {} : preprocessToolOutputs(ev.messages, { dir: workDir, secrets: activeSecrets });
            if (pre.saved) {
              ev.messages = pre.messages;
              log(`${ev.sessionID} tool-output preprocessing: ${pre.saved} chars saved`);
            }
            const { messages, stats } = prune(ev.messages, pruneCtx);
            if (messages !== ev.messages && stats.saved) {
              ev.messages = messages;
              if (first || process.env.OPENCODE_CONTEXT_DUMP) {
                log(`${ev.sessionID} pruned ~${Math.round(stats.saved / 4)} tok (reasoning ${stats.reasoning}, dedup ${stats.deduped}, tombstoned ${stats.tombstoned || 0}, aged ${stats.aged}, notices ${stats.notices})`);
              }
            }
          }

          if (doLinks && Array.isArray(ev.messages)) {
            try {
              links.learn(ev.messages);
              await links.probe(ev.messages);
              if (cfg.cacheAwarePruning !== false && budget.hasCache && ev.sessionID) {
                let lMap = lockedLinkAnnotations.get(ev.sessionID);
                if (!lMap) {
                  lMap = new Map();
                  lockedLinkAnnotations.set(ev.sessionID, lMap);
                  if (lockedLinkAnnotations.size > 300) lockedLinkAnnotations.delete(lockedLinkAnnotations.keys().next().value);
                }
                let sIds = sentLinkToolIds.get(ev.sessionID);
                if (!sIds) {
                  sIds = new Set();
                  sentLinkToolIds.set(ev.sessionID, sIds);
                  if (sentLinkToolIds.size > 300) sentLinkToolIds.delete(sentLinkToolIds.keys().next().value);
                }
                const r = applyCacheAwareLinkNotes(ev.messages, links, lMap, sIds);
                ev.messages = r.messages;
                if (r.notes) log(`${ev.sessionID} linkcheck: flagged links in ${r.notes} tool result(s)`);
              } else {
                const r = links.annotate(ev.messages);
                if (r.notes) { ev.messages = r.messages; log(`${ev.sessionID} linkcheck: flagged links in ${r.notes} tool result(s)`); }
              }
            } catch (e) { log(`linkcheck: ${e.message}`); }
          }
          if (doHints && Array.isArray(ev.messages)) {
            try {
              const h = addHints(ev.messages);
              if (h.hints) ev.messages = h.messages;
            } catch (e) { log(`toolhints: ${e.message}`); }
          }
          if (process.env.OPENCODE_NO_GUARDS !== "1" && Array.isArray(ev.messages)) {
            try {
              const g = addGuardNotes(ev.messages);
              if (g.loops || g.injections) {
                ev.messages = g.messages;
                if (g.loops) log(`${ev.sessionID} loop-guard: ${g.loops} note(s)`);
                if (g.injections) log(`${ev.sessionID} injection-note: ${g.injections} tool result(s)`);
              }
            } catch (e) { log(`guards: ${e.message}`); }
          }
          if (doProgress && Array.isArray(ev.messages) && !isSubagentSession) {
            try {
              // Apply per-turn strictly within each turn's slice so earlier turns' progress notes stay
              // byte-identical on Turn K+1 without leaking step counts across user turn boundaries.
              for (const turnId of envMap.keys()) {
                const end = turnSliceEnd(ev.messages, envMap, turnId);
                if (end < 0) continue;
                const slice = end < ev.messages.length ? ev.messages.slice(0, end) : ev.messages;
                const p = addProgressNotes(slice, turnId);
                if (p.notes) {
                  ev.messages = end < ev.messages.length ? [...p.messages, ...ev.messages.slice(end)] : p.messages;
                  if (turnId === id) log(`${ev.sessionID} progress: ${p.notes} note(s) in this turn`);
                }
              }
            } catch (e) { log(`progress: ${e.message}`); }
          }

          // Manus-style periodic `<active-objectives>` tail recitation (every 12 tool steps, KV-cache prefix safe)
          if (process.env.OPENCODE_NO_TAIL_RECITE !== "1" && Array.isArray(ev.messages) && !isSubagentSession) {
            try {
              for (const turnId of envMap.keys()) {
                const end = turnSliceEnd(ev.messages, envMap, turnId);
                if (end < 0) continue;
                const slice = end < ev.messages.length ? ev.messages.slice(0, end) : ev.messages;
                const tr = addTailRecitation(slice, turnId);
                if (tr.recitations) {
                  ev.messages = end < ev.messages.length ? [...tr.messages, ...ev.messages.slice(end)] : tr.messages;
                  if (turnId === id) log(`${ev.sessionID} tail-recitation: ${tr.recitations} <active-objectives> block(s)`);
                }
              }
            } catch (e) { log(`tail-recitation: ${e.message}`); }
          }

          // Upgrade 1: Mid-turn step budget notice at 40/80 calls NEVER mutates `ev.messages[u_K]`!
          const calls = d.fix ? toolCallsThisTurn(ev.messages, id) : 0;
          if (calls >= 40) {
            const tier = calls >= 80 ? 80 : 40;
            enqueueStepNotice(ev.sessionID || "default", `${id}:budget:${tier}`, budgetNote(calls));
          }

          // Fallback drain onto ONLY the latest tool result if `experimental.step` hasn't drained queued notices yet
          if (Array.isArray(ev.messages)) {
            let toolMap = lockedToolNotices.get(ev.sessionID || "default");
            if (!toolMap) {
              toolMap = new Map();
              lockedToolNotices.set(ev.sessionID || "default", toolMap);
              if (lockedToolNotices.size > 300) lockedToolNotices.delete(lockedToolNotices.keys().next().value);
            }
            const pendingQueue = stepNotices.get(ev.sessionID || "default");
            ev.messages = appendToLatestToolResult(ev.messages, toolMap, pendingQueue);
          }

          if (Array.isArray(ev.messages) && ev.messages.some((m) => m?.role === "system" && JSON.stringify(m.content).includes("<available_skills>"))) {
            ev.messages = ev.messages.map((m) => (m?.role === "system" && Array.isArray(m.content)
              ? { ...m, content: m.content.map((p) => (p?.type === "text" && p.text.includes("<available_skills>") ? { ...p, text: compactCatalog(p.text) } : p)) }
              : m));
          }

          // Upgrade 1: Skip `supersedeSystemCatalog()` whenever `budget.hasCache` is true so `ev.system` stays 100% immutable!
          if (doPrune && !budget.hasCache) supersedeSystemCatalog(ev.system, ev.messages);
          if (process.env.OPENCODE_CONTEXT_DUMP) dumpSizes(ev, process.env.OPENCODE_CONTEXT_DUMP);
        } catch (e) {
          log(`context hook error: ${e.stack || e.message}`);
        } finally {
          if (process.env.OPENCODE_NO_SECRET_GUARD !== "1" && Array.isArray(ev.messages)) {
            try {
              const scrubDir = ev.directory || ev.cwd || sessionDirs.get(ev.sessionID) || api?.location?.directory || "";
              const r = redactSecrets(ev.messages, secretGuard.secrets(scrubDir));
              if (r.redacted) { ev.messages = r.messages; log(`${ev.sessionID} secret-guard: hid ${r.redacted} secret value(s)`); }
            } catch (e) { log(`secret-guard: ${e.message}`); }
          }
          // Step 2.4: Return BEFORE `observeRequest` on `SKIP_AGENTS` (`title`, `summary`, `compaction`, `vision`)
          if (isSkippedAgent) return;
          try {
            const div = observeRequest(ev);
            if (div) log(`${ev.sessionID} cache-diverge: ${div.component} sys=${div.sysBlocks ?? "-"} prevSys=${div.prevSysBlocks ?? "-"} msgs=${div.messages ?? "-"} prevMsgs=${div.prevMessages ?? "-"}`);
          } catch { log("cache divergence check unavailable"); }
          if (process.env.OPENCODE_CACHE_DIAG === "1" && ev.sessionID) {
            try {
              const diagKey = `${ev.sessionID}:${ev.agent || "default"}`;
              const snap = cacheSnapshot(ev);
              const change = cacheDiff(cacheTakePrev(diagKey), snap);
              cacheRecord(diagKey, snap);
              if (change.changed) log(`cache-change: ${change.firstChanged}`);
            } catch { log("cache snapshot unavailable"); }
          }
        }
      })
    );

    // Upgrade 1: Drain queued mid-turn notices (`budgetNote`, newly found skills) cleanly via `experimental.step`
    hookRegistrations.push(
      api.session.hook("experimental.step", async (ev) => {
        if (!ev?.first && ev?.sessionID && Array.isArray(ev.messages)) {
          const queued = stepNotices.get(ev.sessionID);
          if (queued && queued.length > 0) {
            while (queued.length > 0) {
              const text = queued.shift();
              ev.messages.push({ text });
            }
          }
        }
      })
    );

    // Upgrade 3, 6, 7 + Pre-Execution Credential-Vault Guard: Tool execution hooks (`execute.before` & `execute.after`)
    if (typeof api.tool?.hook === "function") {
      hookRegistrations.push(
        api.tool.hook("execute.before", (ev) => {
          const fallbackDir =
            ev?.directory || ev?.workdir || ev?.cwd || sessionDirs.get(ev?.sessionID) || api?.location?.directory || "";
          const blocked = guardVaultRead(ev, { workDir: fallbackDir });
          if (blocked) {
            log(`${ev?.sessionID || "-"} secret-guard: BLOCKED ${blocked.tool} read of ${blocked.target}`);
            return ev;
          }
          readViewport.onBefore(ev);
          return breaker.beforeExecute(ev);
        })
      );
      hookRegistrations.push(
        api.tool.hook("execute.after", (ev) => {
          const fallbackDir =
            ev?.directory || ev?.workdir || ev?.cwd || sessionDirs.get(ev?.sessionID) || api?.location?.directory || "";
          try {
            const n = scrubToolResultEvent(ev, secretGuard.secrets(fallbackDir));
            if (n > 0) log(`${ev?.sessionID || "-"} secret-guard: scrubbed ${n} secret value(s) from tool result`);
          } catch (e) { log(`secret-guard after error: ${e.message}`); }
          try { breaker.afterExecute(ev); } catch (e) { log(`breaker after error: ${e.message}`); }
          try { runPostEditSensor(ev, { directory: fallbackDir }); } catch (e) { log(`post-edit sensor error: ${e.message}`); }
          try { readViewport.onAfter(ev); } catch (e) { log(`read-viewport error: ${e.message}`); }
          return ev;
        })
      );
    }

    if (doAnswerCheck) log(`answer-check: ${typeof api.session.synthetic === "function" ? "on" : `off (no session.synthetic; session api: ${Object.keys(api.session || {}).join(",")})`}`);
    if (doAnswerCheck && typeof api.session.synthetic === "function") {
      const checker = new AnswerCheck({
        dbPath: OPENCODE_DB,
        links,
        log,
        synthetic: (input) => {
          const c = tryClaim(input.sessionID, "answer-check", input._startedAt ?? 0);
          if (!c.ok) { log(`answer-check ${input.sessionID}: ${c.by} already sent the agent back this turn; not sending a second nudge`); return; }
          const { _startedAt, ...rest } = input;
          notifyReview(input.sessionID, "fixing", { log });
          return api.session.synthetic(rest);
        },
      });
      hookRegistrations.push(
        api.session.hook("experimental.idle", async (ev) => {
          const sid = ev?.sessionID;
          const startedAt = gateBegin(ev);
          if (sid) markStart(sid, "answer-check", startedAt);
          try {
            const r = await checker.onIdle(ev, startedAt);
            if (r === null && process.env.OPENCODE_ANSWER_CHECK_DEBUG) log(`answer-check ${sid}: skipped (${checker.lastSkip})`);
          } catch (e) { log(`answer-check error: ${e.stack || e.message}`); }
          finally { if (sid) markDone(sid, "answer-check"); }
        })
      );
    }

    if (doLessons) {
      const settle = new Map();
      hookRegistrations.push(
        api.session.hook("experimental.idle", async (ev) => {
          try {
            const sid = ev?.sessionID;
            const cur = sid && turnScopes.get(sid);
            if (!cur) return;
            clearTimeout(settle.get(cur.key));
            settle.set(cur.key, learnLater(sid, Number(process.env.OPENCODE_LESSONS_SETTLE_MS ?? 240_000), async () => {
              settle.delete(cur.key);
              const { rows, parent, dir } = sessionRows(sid, OPENCODE_DB);
              if (parent || LEARN_QUIET_DIR.test(dir)) return;
              const turn = turnRows(rows, cur.text);
              if (!turn.length || SUBAGENT.test(String(turn[0].text || ""))) return;
              const sentBack = turn.some((r) => r.type === "synthetic" && /verify-claims|answer-check/.test(String(r.metadata?.source || "")));
              lessons.outcome(cur.key, sentBack ? "continue" : "done");
              if (sentBack) await lessons.learn({ key: `${cur.key}:sent-back`, turn: turnTranscript(turn), scopes: cur.scopes, source: sid });
            }));
          } catch (e) { log(`lessons idle: ${e.message}`); }
        })
      );
    }

    // Upgrade 4: Pre-Compaction Prune & Deterministic Ground-Truth Compaction Anchor
    hookRegistrations.push(
      api.session.hook("compaction", async (ev) => {
        try {
          const originalMessages = Array.isArray(ev.messages) ? ev.messages : [];
          if (ev.sessionID) {
            compactionCounts.set(ev.sessionID, (compactionCounts.get(ev.sessionID) || 0) + 1);
            if (compactionCounts.size > 300) compactionCounts.delete(compactionCounts.keys().next().value);
            turnEnvelopes.delete(ev.sessionID);
            lockedToolNotices.delete(ev.sessionID);
            lockedLinkAnnotations.delete(ev.sessionID);
            sentLinkToolIds.delete(ev.sessionID);
          }
          writeCheckpoint(ev);

          const compDir = ev.directory || ev.cwd || sessionDirs.get(ev.sessionID) || api?.location?.directory || "";
          const gitTruth = compDir ? await captureGitGroundTruth(compDir, 500) : null;
          const secrets = process.env.OPENCODE_NO_SECRET_GUARD === "1" ? [] : secretGuard.secrets(compDir);
          const anchor = buildCompactionAnchor(originalMessages, {
            deadEnds: breaker.getDeadEnds(ev.sessionID),
            loadedSkills: [...loadedSkills(originalMessages)],
            recalledFacts: sessionRecalledTitles.get(ev.sessionID) || [],
            secrets,
            git: gitTruth,
          });

          if (Array.isArray(ev.system)) {
            ev.system.push({ type: "text", text: COMPACTION_NOTE }, { type: "text", text: anchor });
          }
          if (Array.isArray(ev.messages)) {
            const view = { sessionID: ev.sessionID, agent: "compaction", messages: ev.messages };
            capImages(view);
            const pruned = prune(view.messages, { emergency: true, keepRecent: 8 });
            view.messages = pruned.messages;
            if (secrets.length) {
              view.messages = redactSecrets(view.messages, secrets).messages;
            }
            ev.messages = view.messages;
          }
        } catch (e) {
          log(`compaction hook error: ${e.message}`);
        }
      })
    );

    await Promise.all(hookRegistrations);
    if (api.event?.subscribe) {
      const controller = new AbortController();
      void sessionHandoff.listen(api.event, controller.signal).catch(() => {
        if (!controller.signal.aborted) log("handoff: idle notifications unavailable");
      });
      return () => controller.abort();
    }
  },
};
export { ownMachineSession, ownMachineChange, CONTINUE_NOTE, listCheckpoints, restoreCheckpoint };
