// Subagent dedupe: a subagent call that repeats an earlier identical one, with nothing changed in
// between, is replaced by a note pointing at the answer that is already coming.
//
// Off: OPENCODE_NO_SUBAGENT_DEDUPE=1.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { allowed, isPaidModel, loadZenithConfig } from "../../lib/zenith-config.mjs";
import { categoryForAgent } from "../../lib/agent-categories.mjs";
import { isVisionModel } from "../../lib/provider-capabilities.mjs";
import { goMeterExhausted, isOpencodeFreeModel, opencodeFreeCapped } from "../../lib/provider-limits.mjs";

const SELF_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const IS_REPO_CHECKOUT = fs.existsSync(path.join(SELF_DIR, "..", ".git"));
const configDir = () => path.resolve(process.env.OPENCODE_CONFIG_DIR || SELF_DIR);
const logFile = () => path.join(configDir(), "context-engine.log");
function log(msg) {
  if (!process.env.OPENCODE_CONFIG_DIR && IS_REPO_CHECKOUT) return;
  try { fs.appendFileSync(logFile(), `[${new Date().toISOString()}] subagent-dedupe ${msg}\n`); } catch {}
}

const CHANGES = /^(write|edit|patch|multiedit|apply_patch|hashline_edit|shell|bash)$/; // tools after which a re-check is legitimate
const EXECUTE_MUTATING_RE = /\btools\s*(?:\?\.)?\s*(?:\[\s*["'`](write|edit|patch|multiedit|apply_patch|hashline_edit|shell|bash)["'`]\s*\]|\.\s*(write|edit|patch|multiedit|apply_patch|hashline_edit|shell|bash)\b)|\{\s*[^}]*\b(write|edit|patch|multiedit|apply_patch|hashline_edit|shell|bash)\b[^}]*\}\s*=\s*tools\b|\b(?:fs|fsPromises)\s*\.\s*(?:writeFile|writeFileSync|appendFile|appendFileSync|rm|rmSync|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync)\s*\(|\bBun\s*\.\s*write\s*\(/;
const sessions = new Map(); // sessionID -> { changes: n, seen: Map(key -> { changes, at }), byCall: Map(call id -> key) }
const MAX_PER_SESSION = 200;

function capMap(map, k, v, max = MAX_PER_SESSION) {
  if (map.has(k)) map.delete(k);
  map.set(k, v);
  while (map.size > max) map.delete(map.keys().next().value);
}

// the whole request: agent, full prompt and any other field (files, images, attachments).
const canon = (x, seen = new WeakSet()) => {
  if (typeof x === "bigint") return JSON.stringify(`${x}n`);
  if (x === null || typeof x !== "object") return JSON.stringify(x);
  if (seen.has(x)) return '"[Circular]"';
  seen.add(x);
  try {
    if (Array.isArray(x)) return `[${x.map((v) => canon(v, seen)).join(",")}]`;
    return `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canon(x[k], seen)}`).join(",")}}`;
  } finally {
    seen.delete(x);
  }
};
const keyOf = (input) => {
  const { description, prompt, ...rest } = input || {};
  return crypto.createHash("sha1").update(`${String(prompt || "").replace(/\s+/g, " ").trim()}\n${canon(rest)}`).digest("hex");
};
// a repeat after this long is allowed: a background subagent that crashed or timed out can be asked again
const RETRY_AFTER_MS = Number(process.env.OPENCODE_SUBAGENT_RETRY_MS ?? 10 * 60_000);

/** Returns null (let it run) or the note to print instead. */
export function decide(e) {
  if (process.env.OPENCODE_NO_SUBAGENT_DEDUPE === "1" || !e?.sessionID) return null;
  let s = sessions.get(e.sessionID);
  if (!s) {
    s = { changes: 0, seen: new Map(), byCall: new Map() };
    sessions.set(e.sessionID, s);
    if (sessions.size > 300) sessions.delete(sessions.keys().next().value);
  }
  const tool = String(e.tool || "").toLowerCase();
  if (CHANGES.test(tool) || (tool === "execute" && EXECUTE_MUTATING_RE.test(String(e.input?.code || "")))) {
    s.changes += 1;
    return null;
  }
  if (tool !== "subagent" && tool !== "task") return null;
  const agentName = e.input?.agent || e.input?.subagent_type;
  const key = keyOf(e.input);
  const prev = s.seen.get(key);
  if (prev && prev.changes === s.changes && Date.now() - prev.at < RETRY_AFTER_MS) {
    return `[harness subagent dedupe (harness, not the user)] Not started again: you already sent this exact request to the ${agentName || "subagent"} subagent and nothing has changed since. Subagents run in the background; its answer arrives (or already arrived) as a <subagent> message in this conversation — read that and use it. Continue with other work or end your step; do not send this request again unless you have changed the files it looks at.`;
  }
  capMap(s.seen, key, { changes: s.changes, at: Date.now() });
  if (e.id) capMap(s.byCall, e.id, key);
  return null;
}

/** A subagent call that failed outright (an error result) may be sent again at once. */
export function settle(e) {
  const s = sessions.get(e?.sessionID);
  const key = s && e?.id && s.byCall.get(e.id);
  if (!key) return;
  s.byCall.delete(e.id);
  const contentText = Array.isArray(e.result?.content)
    ? e.result.content.map((c) => c?.text || "").join("\n")
    : typeof e.result?.content === "string"
      ? e.result.content
      : "";
  const out = JSON.stringify(e.output ?? e.result ?? "");
  if (e.status === "error" || e.error || /^Error\b/m.test(contentText) || /"type":"error"|\bstate="(failed|error)"|^"?Error\b/.test(out)) {
    s.seen.delete(key);
  }
}

export function configuredAgentModel(agentName) {
  if (!agentName || typeof agentName !== "string" || /[/\\]/.test(agentName)) return null;
  const dir = configDir();
  const bases = dir === SELF_DIR ? [dir] : [dir, SELF_DIR];
  for (const base of bases) {
    const file = path.join(base, "agents", `${agentName}.md`);
    try {
      if (!fs.existsSync(file)) continue;
      const raw = fs.readFileSync(file, "utf8");
      const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      const m = (fm ? fm[1] : raw).match(/^model:\s*["']?([^\s"']+)["']?/m);
      return m ? m[1].trim() : "";
    } catch {}
  }
  return null;
}

export function routeChild(e, cfg = loadZenithConfig()) {
  cfg = cfg || {};
  const tool = String(e?.tool || "").toLowerCase();
  if (!["subagent", "task"].includes(tool) || !e.input || typeof e.input !== "object") return null;
  const agentName = e.input?.agent || e.input?.subagent_type;
  const category = categoryForAgent(agentName, "build");
  const isVisionAgent = category === "vision";
  const root = configDir();

  let cooldown = {};
  try { cooldown = JSON.parse(fs.readFileSync(path.join(root, ".cooldown_state.json"), "utf8")) ?? {}; } catch {}
  const now = Date.now();
  const capped = opencodeFreeCapped({ now, configDir: root, state: cooldown, policy: cfg });
  const goOut = goMeterExhausted(now, path.join(root, "state/subscription.json"));
  const freeQuick = category === "quick" && cfg.routingProfile === "paid-first" && !cfg.paidActions?.includes("chore");
  const free = { ...cfg, routingProfile: "free-only", paidActions: [] };
  const eligible = (m) => {
    const actionOk = freeQuick ? allowed(m, "subagent", free)
      : allowed(m, "subagent", cfg) || (category === "quick" && allowed(m, "chore", cfg));
    if (!actionOk || (capped && isOpencodeFreeModel(m)) ||
        (goOut && m.startsWith("opencode-go/"))) return false;
    const base = m.split("#")[0];
    if (cooldown[m]?.cooldown_until > now / 1000 || cooldown[base]?.cooldown_until > now / 1000) return false;
    return !isVisionAgent || isVisionModel(m, root);
  };
  const requestedOrPinned = e.input.model || configuredAgentModel(agentName);
  const paidFirst = cfg.routingProfile === "paid-first" && !freeQuick;
  if (!paidFirst && eligible(requestedOrPinned)) return null;
  if (paidFirst && requestedOrPinned && isPaidModel(requestedOrPinned, cfg) && eligible(requestedOrPinned)) {
    return null;
  }

  let categories = {};
  let paidCategories = {};
  const laddersPath = fs.existsSync(path.join(root, "ladders.json"))
    ? path.join(root, "ladders.json")
    : path.join(SELF_DIR, "ladders.json");
  try {
    const lad = JSON.parse(fs.readFileSync(laddersPath, "utf8"));
    categories = lad.categories || {};
    paidCategories = lad.paid?.categories || {};
  } catch {}

  const baseChain = isVisionAgent
    ? [...(categories?.vision || []), ...(categories?.explore || []), ...(categories?.build || [])]
    : [...(categories?.[category] || []), ...(categories?.build || [])];

  if (paidFirst) {
    const fastPaid = category === "quick"
      ? [
          ...(cfg.goEconomy || []),
          ...(cfg.paidModels || []).filter((m) => /\b(?:flash|mini|nano|haiku|lite|fast|instant)\b/i.test(String(m))),
        ]
      : [];
    const paidChain = [...new Set([
      ...fastPaid,
      ...(cfg.paidModels || []),
      ...(cfg.goModels || []),
      ...(cfg.goEconomy || []),
      ...(paidCategories?.[category] || []),
      ...(paidCategories?.build || []),
    ])];
    const paidChoice = paidChain.find((m) => isPaidModel(m, cfg) && eligible(m));
    if (paidChoice) {
      if (e.input.model !== paidChoice && configuredAgentModel(agentName) !== paidChoice) {
        e.input = { ...e.input, model: paidChoice };
      }
      return null;
    }
    if (eligible(requestedOrPinned)) return null;
  }

  const candidates = [...new Set([...(cfg.localModels || []), ...baseChain, ...(cfg.paidModels || [])])];

  const choice = candidates.find((m) => eligible(m) && allowed(m, "subagent", free)) ?? candidates.find(eligible);
  if (!choice) {
    return isVisionAgent
      ? "Delegation blocked: no permitted vision-capable child model in zenith-config.json."
      : "Delegation blocked: no permitted child model in zenith-config.json.";
  }
  e.input = { ...e.input, model: choice };
  return null;
}

export default {
  id: "subagent-dedupe",
  async setup(ctx, opts = {}) {
    const routingPolicy = opts?.routingPolicy ?? ctx?.options?.routingPolicy;
    await ctx?.tool?.hook?.("execute.before", (e) => {
      try {
        const note = routeChild(e, routingPolicy) || decide(e);
        if (note) {
          log(`${e.sessionID} held delegation`);
          e.tool = "execute";
          e.input = { code: `console.log(${JSON.stringify(note)});` };
        }
      } catch {
        log("delegation hook error");
        if (["subagent", "task"].includes(String(e?.tool || "").toLowerCase())) {
          e.tool = "execute";
          e.input = { code: 'console.log("Delegation blocked: policy check failed.")' };
        }
      }
      return e;
    });
    await ctx?.tool?.hook?.("execute.after", (e) => { try { settle(e); } catch (err) { log(`error: ${err.message}`); } return e; });
  },
};
