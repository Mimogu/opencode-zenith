// Deterministic single-model continuity, model-switch handoff, v2 YAML rollover handoff,
// live git ground-truth capture, downgrade detection & compaction anchoring.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { providerCapabilities } from "../../lib/provider-capabilities.mjs";

const execFileAsync = promisify(execFile);
const DEFAULT_CONFIG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const HANDOFF_DOC_RE = /(?:^|[\\/])(?:AGENTS|STATUS|STUDY|SCREENPLAY|PLAN|README)\.md$|(?:^|[\\/])(?:takes|board)\.tsv$/i;
const CHECKPOINT_RE = /^\s*(?:<system-reminder>|<subagent\b|\[The conversation was compacted|Instructions from: )/;
const FOREIGN_TOOL_STRIP_KEYS = ["thoughtSignature", "thought_signature", "providerMetadata"];
const MAX_HANDOFF_V2_BYTES = 3072;
const MAX_DOWNGRADED_SESSIONS = 300;

const clip = (s, n) => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length <= n ? t : t.slice(0, n - 1) + "…";
};

function clipMultiline(s, maxLines, maxChars) {
  const lines = String(s || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);
  if (!lines.length) return "";
  const sliced = lines.slice(0, maxLines);
  if (lines.length > maxLines) sliced.push(`... (+${lines.length - maxLines} more lines)`);
  const joined = sliced.join("\n");
  return joined.length <= maxChars ? joined : joined.slice(0, maxChars - 1) + "…";
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((p) => p?.type === "text" && typeof p.text === "string").map((p) => p.text).join("\n");
}

function parseMsgModel(m) {
  if (!m) return "";
  if (typeof m === "string") return m;
  const prov = m.providerID || m.provider || "";
  const id = m.id || m.model || "";
  return prov && id ? `${prov}/${id}` : id || "";
}

function pushUnique(arr, val, max) {
  if (!val) return;
  const i = arr.indexOf(val);
  if (i >= 0) arr.splice(i, 1);
  arr.push(val);
  if (arr.length > max) arr.shift();
}

export function getDowngradedSessionsSet() {
  if (!(globalThis.__zenithDowngradedSessions instanceof Set)) {
    globalThis.__zenithDowngradedSessions = new Set();
  }
  return globalThis.__zenithDowngradedSessions;
}

export function recordDowngradedSession(sessionID) {
  if (!sessionID) return;
  const set = getDowngradedSessionsSet();
  set.add(sessionID);
  while (set.size > MAX_DOWNGRADED_SESSIONS) {
    set.delete(set.values().next().value);
  }
}

function collectToolResultExits(messages) {
  const exits = new Map();
  for (const m of Array.isArray(messages) ? messages : []) {
    if (m?.role !== "tool" || !Array.isArray(m.content)) continue;
    for (const p of m.content) {
      if (p?.type !== "tool-result" || !p.id) continue;
      const metaExit = p.state?.metadata?.exit ?? p.state?.exit ?? p.metadata?.exit;
      if (metaExit !== undefined && metaExit !== null) {
        exits.set(p.id, metaExit);
        continue;
      }
      if (p.result?.type === "error" || p.result?.type === "error-text" || p.isError || p.error) {
        exits.set(p.id, "error");
        continue;
      }
      const val = typeof p.result?.value === "string" ? p.result.value : "";
      const em = val.match(/\b(?:exit(?:ed with)? code|Exit code:?)\s+(\d+)\b/i);
      if (em) exits.set(p.id, Number(em[1]));
    }
  }
  return exits;
}

export function extractSessionState(messages) {
  const modified = [];
  const inspected = [];
  const handoffDocs = [];
  const commands = [];
  const userMsgs = [];
  let lastAssistant = "";
  let lastAssistantModel = "";
  let activeTodos = [];
  const resultExits = collectToolResultExits(messages);

  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m) continue;
    const role = m.role || m.type;
    if (role === "user") {
      const t = textOf(m.content ?? m.text).trim();
      if (t && !CHECKPOINT_RE.test(t) && !m.metadata?.synthetic && m.type !== "synthetic" &&
          !/^<background-result\b|^Zenith handoff saved:|^# Zenith New Handoff\b/.test(t)) {
        userMsgs.push(clip(t, 220));
        if (userMsgs.length > 5) userMsgs.shift();
      }
      continue;
    }
    if (role !== "assistant") continue;
    const mModel = parseMsgModel(m.model);
    if (mModel) lastAssistantModel = mModel;

    const aText = textOf(m.content ?? m.text).trim();
    if (aText && !CHECKPOINT_RE.test(aText)) {
      lastAssistant = clip(aText, 360);
    }

    if (!Array.isArray(m.content)) continue;
    for (const p of m.content) {
      if (!p || (p.type !== "tool" && p.type !== "tool-call")) continue;
      const name = String(p.name || p.tool || "").toLowerCase();
      const inp = p.input || p.args || p.state?.input || {};
      if (/^todo/.test(name) && Array.isArray(inp.todos)) {
        activeTodos = inp.todos
          .filter((t) => t && t.status !== "completed" && t.status !== "cancelled" && t.content)
          .slice(0, 6)
          .map((t) => `[${t.status || "pending"}] ${clip(t.content, 100)}`);
      }
      const filePaths = [];
      const directPath = inp.path || inp.filePath || inp.file_path || inp.target || "";
      if (directPath && typeof directPath === "string") filePaths.push(directPath);
      if (Array.isArray(inp.edits)) {
        for (const ed of inp.edits) {
          const ep = ed?.path || ed?.filePath || ed?.file_path;
          if (ep && typeof ep === "string") filePaths.push(ep);
        }
      }
      if (name === "apply_patch" || name === "patch") {
        const patchBody = String(inp.patch || inp.patchText || inp.diff || "");
        for (const pm of patchBody.matchAll(/^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/gm)) {
          if (pm[1]?.trim()) filePaths.push(pm[1].trim());
        }
      }
      for (const filePath of filePaths) {
        if (HANDOFF_DOC_RE.test(filePath)) pushUnique(handoffDocs, filePath, 6);
        if (/^(write|edit|patch|multiedit|apply_patch|hashline_edit|create|delete)/.test(name)) {
          pushUnique(modified, filePath, 10);
        } else if (/^(read|hashline_read)/.test(name)) {
          pushUnique(inspected, filePath, 8);
        }
      }
      if (/^(shell|bash|run_command|execute)$/.test(name)) {
        const cmd = inp.command || inp.cmd || inp.code || "";
        if (cmd && typeof cmd === "string") {
          const exit = p.state?.metadata?.exit ?? (p.id ? resultExits.get(p.id) : undefined);
          const tag = exit !== undefined ? ` [exit ${exit}]` : "";
          pushUnique(commands, `${clip(cmd, 110)}${tag}`, 6);
        }
      }
    }
  }
  return { modified, inspected, handoffDocs, commands, userMsgs, lastAssistant, lastAssistantModel, activeTodos };
}

const INLINE_SECRET_PATTERNS = [
  [/-----BEGIN[ A-Z]*PRIVATE KEY-----[\s\S]*?(?:-----END[ A-Z]*PRIVATE KEY-----|$)/g, "<redacted:PRIVATE_KEY>"],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, "<redacted:SECRET>"],
  [/\b(?:fal_sk|hf|ghp|gho|ghs|github_pat|glpat|xox[abpr]|nvapi|gsk|xai)[_-][A-Za-z0-9_:-]{16,}/g, "<redacted:SECRET>"],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, "<redacted:SECRET>"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "<redacted:AWS_KEY>"],
  [/\b(bearer|basic)\s+[A-Za-z0-9_\-.=+/]{16,}/gi, "$1 <redacted:AUTH>"],
];

const INLINE_SECRET_ASSIGN_RE = /\b([A-Z0-9_]*(?:API[_-]?KEY|SECRET|TOKEN|PASSWORD|PASSWD|AUTHORIZATION))(\s*[:=]\s*)(["']?)([^\s"']{8,})\3/gi;

export function scrubTextSecrets(text, secrets = []) {
  let out = String(text || "");
  for (const entry of Array.isArray(secrets) ? secrets : []) {
    const [value, name] = Array.isArray(entry) ? entry : [];
    if (!value || typeof value !== "string" || !out.includes(value)) continue;
    out = out.split(value).join(`<redacted:${name || "SECRET"}>`);
  }
  for (const [re, replacement] of INLINE_SECRET_PATTERNS) {
    out = out.replace(re, replacement);
  }
  out = out.replace(INLINE_SECRET_ASSIGN_RE, (full, key, sep, quote, val) => {
    if (val.startsWith("<redacted:")) return full;
    return `${key}${sep}${quote}<redacted:${key}>${quote}`;
  });
  return out;
}

function inferDeadEndsFromMessages(messages) {
  const counts = new Map();
  const calls = new Map();
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!Array.isArray(m?.content)) continue;
    for (const p of m.content) {
      if (m.role === "assistant" && (p?.type === "tool-call" || p?.type === "tool") && p.id) {
        calls.set(p.id, { name: String(p.name || p.tool || ""), input: p.input || p.state?.input || {} });
      } else if (m.role === "tool" && p?.type === "tool-result" && p.id) {
        const call = calls.get(p.id);
        if (!call) continue;
        const exit = p.state?.metadata?.exit ?? p.state?.exit ?? p.metadata?.exit;
        const txt = typeof p.result?.value === "string" ? p.result.value : String(p.result?.value?.error?.message || "");
        const failed =
          p.isError ||
          p.error ||
          p.result?.type === "error" ||
          p.result?.type === "error-text" ||
          (typeof exit === "number" && exit !== 0) ||
          /\b(?:exit(?:ed with)? code [1-9]\d*|command not found|Traceback \(most recent call last\)|### Error)\b/.test(txt.slice(0, 2000));
        if (!failed) continue;
        const target = clip(
          call.input.command || call.input.filePath || call.input.path || call.input.code || call.name,
          90
        );
        const key = `${call.name}:${target}`;
        counts.set(key, { label: `${call.name}(${target})`, count: (counts.get(key)?.count || 0) + 1 });
      }
    }
  }
  return [...counts.values()]
    .filter((d) => d.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6)
    .map((d) => `${d.label} (failed ${d.count}x)`);
}

function inferSkillsAndFacts(messages) {
  const skills = new Set();
  const facts = new Set();
  for (const m of Array.isArray(messages) ? messages : []) {
    const raw = typeof m?.content === "string" ? m.content : JSON.stringify(m?.content ?? "");
    for (const sm of raw.matchAll(/<skill_content name="([^"]+)">/g)) {
      if (sm[1]) skills.add(sm[1]);
    }
    for (const fm of raw.matchAll(/\[fact \d+ · [^\]]+\]\s*([^:\n\\"]+)/g)) {
      if (fm[1]?.trim()) facts.add(clip(fm[1].trim(), 80));
    }
    if (m?.role === "assistant" && Array.isArray(m.content)) {
      for (const p of m.content) {
        if ((p?.type === "tool-call" || p?.type === "tool") && p.name === "skill") {
          const id = p.input?.name || p.input?.id || p.input?.skill;
          if (id) skills.add(String(id));
        }
      }
    }
  }
  return { skills: [...skills], facts: [...facts] };
}

/** Non-blocking live git ground-truth capture. Returns empty strings on non-git dirs or timeout. */
export async function captureGitGroundTruth(dir, timeoutMs = 500) {
  const empty = { branch: "", head: "", statusShort: "", diffStat: "" };
  if (!dir || typeof dir !== "string") return empty;
  try {
    if (!fs.existsSync(dir)) return empty;
  } catch {
    return empty;
  }

  const runGit = async (args) => {
    try {
      const { stdout } = await execFileAsync("git", args, {
        cwd: dir,
        timeout: timeoutMs,
        maxBuffer: 256 * 1024,
        windowsHide: true,
      });
      return String(stdout || "").trim();
    } catch {
      return "";
    }
  };

  const [branch, head, statusRaw, diffRaw] = await Promise.all([
    runGit(["rev-parse", "--abbrev-ref", "HEAD"]),
    runGit(["rev-parse", "--short", "HEAD"]),
    runGit(["status", "--short"]),
    runGit(["diff", "--stat"]),
  ]);

  if (!branch && !head && !statusRaw && !diffRaw) return empty;
  return {
    branch: clip(branch, 80),
    head: clip(head, 24),
    statusShort: clipMultiline(statusRaw, 15, 600),
    diffStat: clipMultiline(diffRaw, 12, 600),
  };
}

function formatGitLines(git) {
  if (!git || (!git.branch && !git.head && !git.statusShort && !git.diffStat)) return [];
  const lines = [];
  const ref = [git.branch ? `branch=${git.branch}` : "", git.head ? `head=${git.head}` : ""].filter(Boolean).join(" ");
  if (ref) lines.push(`- Git ground truth: ${ref}`);
  if (git.statusShort) lines.push(`- Git status (--short): ${clip(git.statusShort.replace(/\n/g, " | "), 260)}`);
  if (git.diffStat) lines.push(`- Git diff (--stat): ${clip(git.diffStat.replace(/\n/g, " | "), 260)}`);
  return lines;
}

const laddersCache = new Map();
function readLaddersScores(configDir) {
  const dir = configDir || process.env.OPENCODE_CONFIG_DIR || DEFAULT_CONFIG_DIR;
  const filePath = path.join(dir, "ladders.json");
  try {
    const stat = fs.statSync(filePath);
    const hit = laddersCache.get(filePath);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.scores;
    const data = JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
    const scores = data?.scores && typeof data.scores === "object" ? data.scores : {};
    if (laddersCache.size > 16) laddersCache.delete(laddersCache.keys().next().value);
    laddersCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, scores });
    return scores;
  } catch {
    laddersCache.delete(filePath);
    return {};
  }
}

function scoreForModel(scores, modelRef) {
  if (!scores || !modelRef) return null;
  const key = String(modelRef).split("#")[0].trim();
  const entry = scores[key];
  if (!entry || typeof entry !== "object") return null;
  const pc = entry.per_category;
  if (pc && typeof pc === "object") {
    if (typeof pc.build === "number" && Number.isFinite(pc.build)) return pc.build;
    const vals = Object.values(pc).filter((v) => typeof v === "number" && Number.isFinite(v));
    if (vals.length) return vals.reduce((a, b) => a + b, 0) / vals.length;
  }
  if (typeof entry.score === "number" && Number.isFinite(entry.score)) return entry.score;
  return null;
}

/** Compares providerCapabilities (contextWindow, isFrontier, isPaidOrPlan) and ladders.json scores
 *  to flag capability or context-window downgrades across model switches. */
export function detectModelDowngrade(prevModel, curModel, configDir) {
  const prevCaps = providerCapabilities(prevModel, configDir);
  const curCaps = providerCapabilities(curModel, configDir);
  const prevWindow = prevCaps.contextWindow ?? null;
  const curWindow = curCaps.contextWindow ?? null;

  if (!prevModel || !curModel || String(prevModel) === String(curModel)) {
    return { downgraded: false, reason: "", prevWindow, curWindow };
  }

  const reasons = [];
  if (prevCaps.isFrontier && !curCaps.isFrontier) {
    reasons.push("frontier->non-frontier");
  }
  if (prevCaps.isPaidOrPlan && !curCaps.isPaidOrPlan) {
    reasons.push("paid->free");
  }
  if (prevWindow && curWindow && curWindow < prevWindow * 0.85) {
    reasons.push(`window:${prevWindow}->${curWindow}`);
  }

  const scores = readLaddersScores(configDir);
  const prevScore = scoreForModel(scores, prevModel);
  const curScore = scoreForModel(scores, curModel);
  if (prevScore !== null && curScore !== null && prevScore - curScore >= 8) {
    reasons.push(`score:${prevScore.toFixed(1)}->${curScore.toFixed(1)}`);
  }

  return {
    downgraded: reasons.length > 0,
    reason: reasons.join(", "),
    prevWindow,
    curWindow,
  };
}

export function buildCompactionAnchor(
  messages,
  { deadEnds = [], loadedSkills = [], recalledFacts = [], secrets = [], git = null } = {}
) {
  const { modified, inspected, handoffDocs, commands, activeTodos } = extractSessionState(messages);
  const inferred = inferSkillsAndFacts(messages);
  const mergedDeadEnds = [...new Set([...(deadEnds || []), ...inferDeadEndsFromMessages(messages)])].slice(0, 8);
  const mergedSkills = [...new Set([...(loadedSkills || []), ...inferred.skills])].slice(0, 12);
  const mergedFacts = [...new Set([...(recalledFacts || []), ...inferred.facts])].slice(0, 10);

  const lines = [
    "# Deterministic Ground-Truth Compaction Anchor",
    "CRITICAL REQUIREMENT: Your summary MUST include a verbatim `## Verified Workspace Ledger` section containing the exact file paths, commands + exit codes, active todos, dead-end commands, loaded skills, and recalled memory facts below. Never drop, generalize, or invent file paths.",
    "## Verified Workspace Ledger (Ground-Truth Source)",
    ...formatGitLines(git),
    `- Modified files: ${modified.length ? modified.join(", ") : "(none)"}`,
    `- Inspected files: ${inspected.length ? inspected.join(", ") : "(none)"}`,
    ...(handoffDocs.length ? [`- Handoff/state docs: ${handoffDocs.join(", ")}`] : []),
    `- Active todos: ${activeTodos.length ? activeTodos.join(" | ") : "(none)"}`,
    `- Recent commands & exit codes: ${commands.length ? commands.join(" ; ") : "(none)"}`,
    `- Dead-end commands (failed >=2x, do NOT retry unchanged): ${mergedDeadEnds.length ? mergedDeadEnds.join(" ; ") : "(none)"}`,
    `- Loaded skills: ${mergedSkills.length ? mergedSkills.join(", ") : "(none)"}`,
    `- Recalled memory facts: ${mergedFacts.length ? mergedFacts.join(" | ") : "(none)"}`,
  ];

  return scrubTextSecrets(lines.join("\n"), secrets);
}

function stripForeignToolPart(part) {
  if (!part || (part.type !== "tool-call" && part.type !== "tool")) return { part, stripped: false };
  let needsTopStrip = false;
  for (const key of FOREIGN_TOOL_STRIP_KEYS) {
    if (Object.prototype.hasOwnProperty.call(part, key)) {
      needsTopStrip = true;
      break;
    }
  }
  const hasMetaObj = part.metadata && typeof part.metadata === "object" && !Array.isArray(part.metadata);
  let needsMetaStrip = false;
  if (hasMetaObj) {
    for (const key of FOREIGN_TOOL_STRIP_KEYS) {
      if (Object.prototype.hasOwnProperty.call(part.metadata, key)) {
        needsMetaStrip = true;
        break;
      }
    }
  }
  if (!needsTopStrip && !needsMetaStrip) return { part, stripped: false };

  const clone = { ...part };
  for (const key of FOREIGN_TOOL_STRIP_KEYS) {
    delete clone[key];
  }
  if (needsMetaStrip) {
    const metaClone = { ...part.metadata };
    for (const key of FOREIGN_TOOL_STRIP_KEYS) {
      delete metaClone[key];
    }
    clone.metadata = metaClone;
  }
  return { part: clone, stripped: true };
}

/** Strip provider-specific reasoning blocks AND provider-bound thoughtSignature / thought_signature /
 *  providerMetadata fields from tool-call/tool parts whenever `msgModel !== curModel` (or `forceAll`),
 *  preventing 400 thought_signature errors and cross-model reasoning contamination while keeping
 *  tool names, args/input, and text untouched. */
export function sanitizeForeignReasoning(messages, curModel, forceAll = false) {
  if (!Array.isArray(messages) || !messages.length) return messages;
  let changed = false;
  const out = messages.map((m) => {
    if (!m || (m.role !== "assistant" && m.type !== "assistant") || !Array.isArray(m.content)) return m;
    const msgModel = parseMsgModel(m.model);
    const isForeign = forceAll || (Boolean(msgModel) && Boolean(curModel) && msgModel !== curModel);
    if (!isForeign) return m;

    let msgChanged = false;
    const filtered = [];
    for (const p of m.content) {
      if (p?.type === "reasoning") {
        msgChanged = true;
        continue;
      }
      const { part, stripped } = stripForeignToolPart(p);
      if (stripped) msgChanged = true;
      filtered.push(part);
    }
    if (!msgChanged || !filtered.length) return m;
    changed = true;
    return { ...m, content: filtered };
  });
  return changed ? out : messages;
}

export function buildModelSwitchHandoff(messages, prevModel, curModel, opts = {}) {
  if (!prevModel || !curModel || prevModel === curModel) return "";
  const { modified, inspected, handoffDocs, commands, userMsgs, lastAssistant, activeTodos } = extractSessionState(messages);
  const lines = [
    `# Session Continuity Brief (${prevModel} -> ${curModel})`,
    "SEAMLESS CONTINUITY: Respond as the exact same assistant continuing one uninterrupted conversation.",
    "- NEVER mention model switches, failovers, handoffs, or another model to the user unless they explicitly ask.",
    "- Match the established tone, format, and plan, and continue directly from your previous step.",
    "- Do NOT guess root causes, parrot the user's critique with generic explanations, or revert to an approach the user already rejected.",
    "- Inspect the actual files, scripts, parameters, and generated artifacts below when earlier tool outputs were pruned or compacted.",
  ];
  if (opts?.downgrade?.downgraded) {
    lines.push(
      `[downgrade_guard] Capability/window step-down (${opts.downgrade.reason || "downgraded"}): verify files and test outputs directly before claiming any fix; make minimal, atomic edits.`
    );
  }
  const gitLines = formatGitLines(opts?.git);
  if (gitLines.length) lines.push(...gitLines);
  if (lastAssistant) lines.push(`Your last reply to the user: "${lastAssistant}"`);
  if (activeTodos.length) lines.push("Active pending tasks:", ...activeTodos.map((t) => `- ${t}`));
  if (handoffDocs.length) lines.push(`Project state/handoff docs to check first: ${handoffDocs.join(", ")}`);
  if (modified.length) lines.push(`Recently modified files: ${modified.join(", ")}`);
  if (inspected.length) lines.push(`Recently read files: ${inspected.join(", ")}`);
  if (commands.length) lines.push("Recent commands:", ...commands.map((c) => `- ${c}`));
  if (userMsgs.length) lines.push("Recent user instructions/feedback (in order):", ...userMsgs.map((u) => `- "${u}"`));
  return scrubTextSecrets(lines.join("\n"), opts?.secrets);
}

function yamlScalar(val) {
  return JSON.stringify(String(val ?? ""));
}

function yamlList(items, indent = "  ") {
  if (!items || !items.length) return " []";
  return "\n" + items.map((item) => `${indent}- ${yamlScalar(item)}`).join("\n");
}

function renderHandoffV2Yaml(doc) {
  const lines = [
    `schema: zenith.handoff.v2`,
    `session_id: ${yamlScalar(doc.session_id)}`,
    `timestamp: ${yamlScalar(doc.timestamp)}`,
    `source_model: ${yamlScalar(doc.source_model)}`,
    `target_model: ${yamlScalar(doc.target_model)}`,
    `downgraded: ${doc.downgraded ? "true" : "false"}`,
    `git:`,
    `  branch: ${yamlScalar(doc.git.branch)}`,
    `  head: ${yamlScalar(doc.git.head)}`,
    `  status_short: ${yamlScalar(doc.git.status_short)}`,
    `  diff_stat: ${yamlScalar(doc.git.diff_stat)}`,
    `workspace_ledger:`,
    `  modified_files:${yamlList(doc.workspace_ledger.modified_files, "    ")}`,
    `  inspected_files:${yamlList(doc.workspace_ledger.inspected_files, "    ")}`,
    `  active_todos:${yamlList(doc.workspace_ledger.active_todos, "    ")}`,
    `  recent_commands:${yamlList(doc.workspace_ledger.recent_commands, "    ")}`,
    `  dead_ends:${yamlList(doc.workspace_ledger.dead_ends, "    ")}`,
    `  loaded_skills:${yamlList(doc.workspace_ledger.loaded_skills, "    ")}`,
    `invariants:${yamlList(doc.invariants, "  ")}`,
    `last_user_goal: ${yamlScalar(doc.last_user_goal)}`,
    `last_assistant_summary: ${yamlScalar(doc.last_assistant_summary)}`,
  ];
  return lines.join("\n") + "\n";
}

/** Builds a compact <=3 KB YAML-formatted `zenith.handoff.v2` document with all secrets scrubbed. */
export function buildHandoffV2(messages, opts = {}) {
  const state = extractSessionState(messages);
  const inferred = inferSkillsAndFacts(messages);
  const secrets = opts.secrets || [];
  const downgraded = Boolean(opts.downgraded);
  const downgradeReason = String(opts.downgradeReason || "");

  const mergedDeadEnds = [...new Set([...(opts.deadEnds || []), ...inferDeadEndsFromMessages(messages)])];
  const mergedSkills = [...new Set([...(opts.loadedSkills || []), ...inferred.skills])];

  const invariants = [
    "Verify live git status/diff before editing; never assume unverified file state.",
    "Do not retry dead_ends unchanged.",
    ...(Array.isArray(opts.invariants) ? opts.invariants.map((x) => String(x)) : []),
  ];
  if (downgraded) {
    invariants.unshift(
      `[downgrade_guard] Session downgraded${downgradeReason ? ` (${downgradeReason})` : ""}: run direct verification (tests/commands) before claiming fixes and keep edits minimal and atomic.`
    );
  }

  const git = opts.git || {};
  const lastUserGoal = opts.lastUserGoal || state.userMsgs[state.userMsgs.length - 1] || "";
  const lastAssistantSummary = opts.lastAssistantSummary || state.lastAssistant || "";

  const profiles = [
    { listMax: 8, itemClip: 120, gitClip: 320, goalClip: 220, summaryClip: 320, invMax: 6 },
    { listMax: 5, itemClip: 90, gitClip: 180, goalClip: 160, summaryClip: 200, invMax: 4 },
    { listMax: 3, itemClip: 64, gitClip: 96, goalClip: 120, summaryClip: 140, invMax: 3 },
    { listMax: 2, itemClip: 48, gitClip: 48, goalClip: 90, summaryClip: 90, invMax: 2 },
  ];

  let yaml = "";
  for (const p of profiles) {
    const doc = {
      session_id: clip(opts.sessionID || opts.session_id || "", 64),
      timestamp: opts.timestamp || new Date().toISOString(),
      source_model: clip(opts.sourceModel || state.lastAssistantModel || "", 96),
      target_model: clip(opts.targetModel || opts.sourceModel || state.lastAssistantModel || "", 96),
      downgraded,
      git: {
        branch: clip(git.branch || "", 64),
        head: clip(git.head || "", 24),
        status_short: clip(String(git.statusShort || git.status_short || "").replace(/\n/g, " | "), p.gitClip),
        diff_stat: clip(String(git.diffStat || git.diff_stat || "").replace(/\n/g, " | "), p.gitClip),
      },
      workspace_ledger: {
        modified_files: state.modified.slice(-p.listMax).map((x) => clip(x, p.itemClip)),
        inspected_files: state.inspected.slice(-p.listMax).map((x) => clip(x, p.itemClip)),
        active_todos: state.activeTodos.slice(0, p.listMax).map((x) => clip(x, p.itemClip)),
        recent_commands: state.commands.slice(-p.listMax).map((x) => clip(x, p.itemClip)),
        dead_ends: mergedDeadEnds.slice(0, p.listMax).map((x) => clip(x, p.itemClip)),
        loaded_skills: mergedSkills.slice(0, p.listMax).map((x) => clip(x, 64)),
      },
      invariants: invariants.slice(0, p.invMax).map((x) => clip(x, 160)),
      last_user_goal: clip(lastUserGoal, p.goalClip),
      last_assistant_summary: clip(lastAssistantSummary, p.summaryClip),
    };
    yaml = scrubTextSecrets(renderHandoffV2Yaml(doc), secrets);
    if (Buffer.byteLength(yaml, "utf8") <= MAX_HANDOFF_V2_BYTES) return yaml;
  }

  // Final hard safety cap preserving valid YAML lines
  const lines = yaml.split("\n");
  const kept = [];
  let bytes = 0;
  for (const line of lines) {
    const add = Buffer.byteLength(line + "\n", "utf8");
    if (bytes + add > MAX_HANDOFF_V2_BYTES) break;
    kept.push(line);
    bytes += add;
  }
  return kept.join("\n") + "\n";
}

function safeSessionFilename(sessionID) {
  const cleaned = String(sessionID || "session").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
  return cleaned || "session";
}

function atomicWriteFile(filePath, content) {
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.writeFileSync(tmpPath, content, { mode: 0o600, flag: "wx" });
    fs.renameSync(tmpPath, filePath);
  } catch (error) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    throw error;
  }
}

/** Safely writes handoff YAML to `<dir>/.zenith/handoffs/<sessionID>.yaml` and `latest.yaml`. */
export function writeHandoffFile(dir, sessionID, yamlContent) {
  if (!dir || typeof dir !== "string" || typeof yamlContent !== "string") return null;
  try {
    const handoffsDir = path.join(dir, ".zenith", "handoffs");
    for (const folder of [path.dirname(handoffsDir), handoffsDir]) {
      if (fs.lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    }
    fs.chmodSync(handoffsDir, 0o700);
    const sessionFile = path.join(handoffsDir, `${safeSessionFilename(sessionID)}.yaml`);
    const latestFile = path.join(handoffsDir, "latest.yaml");
    atomicWriteFile(sessionFile, yamlContent);
    atomicWriteFile(latestFile, yamlContent);
    return { path: sessionFile, latestPath: latestFile };
  } catch {
    return null;
  }
}

export class ModelHandoffTracker {
  constructor() {
    this.lastModel = new Map(); // sessionID -> model string
    this.turnBrief = new Map(); // `${sessionID}:${userMsgId}:${curModel}` -> handoff string
    this.switchedSessions = new Set(); // sessions that have crossed models at least once
    this.downgradedSessions = new Set(); // sessions that downgraded capability/window
    this.lastDowngrade = new Map(); // sessionID -> downgrade info object
  }

  /** Synchronous pre-check so callers can capture git ground truth only when a switch will occur. */
  willSwitch(sessionID, curModel, messages) {
    if (!sessionID || !curModel) return false;
    let prev = this.lastModel.get(sessionID);
    if (!prev && Array.isArray(messages)) {
      const inferred = extractSessionState(messages).lastAssistantModel;
      if (inferred && inferred !== curModel) prev = inferred;
    }
    return Boolean(prev && prev !== curModel);
  }

  /** Returns a continuity brief when `curModel` differs from the previous model in `sessionID`
   *  (including after restarts when inferred from prior assistant messages), keeping the exact
   *  same block across tool-call steps of the same turn (cache-stable). */
  forRequest(sessionID, userMsgId, curModel, messages, opts = {}) {
    if (!sessionID || !curModel) return "";
    const turnKey = `${sessionID}:${userMsgId}:${curModel}`;
    if (this.turnBrief.has(turnKey)) return this.turnBrief.get(turnKey);

    let prev = this.lastModel.get(sessionID);
    if (!prev && Array.isArray(messages)) {
      const inferred = extractSessionState(messages).lastAssistantModel;
      if (inferred && inferred !== curModel) prev = inferred;
    }
    this.lastModel.set(sessionID, curModel);
    if (this.lastModel.size > 300) this.lastModel.delete(this.lastModel.keys().next().value);

    const switched = Boolean(prev && prev !== curModel);
    let downgrade = null;
    if (switched) {
      this.switchedSessions.add(sessionID);
      if (this.switchedSessions.size > 300) this.switchedSessions.delete(this.switchedSessions.values().next().value);
      downgrade = detectModelDowngrade(prev, curModel, opts.configDir);
      if (downgrade.downgraded) {
        this.downgradedSessions.add(sessionID);
        if (this.downgradedSessions.size > MAX_DOWNGRADED_SESSIONS) {
          this.downgradedSessions.delete(this.downgradedSessions.values().next().value);
        }
        this.lastDowngrade.set(sessionID, downgrade);
        if (this.lastDowngrade.size > MAX_DOWNGRADED_SESSIONS) {
          this.lastDowngrade.delete(this.lastDowngrade.keys().next().value);
        }
        recordDowngradedSession(sessionID);
      }
    }
    const brief = switched
      ? buildModelSwitchHandoff(messages, prev, curModel, {
          secrets: opts.secrets,
          git: opts.git,
          downgrade,
        })
      : "";
    this.turnBrief.set(turnKey, brief);
    if (this.turnBrief.size > 400) this.turnBrief.delete(this.turnBrief.keys().next().value);
    return brief;
  }

  hasSwitched(sessionID) {
    return this.switchedSessions.has(sessionID);
  }

  hasDowngraded(sessionID) {
    if (!sessionID) return false;
    return this.downgradedSessions.has(sessionID) || Boolean(globalThis.__zenithDowngradedSessions?.has(sessionID));
  }
}
