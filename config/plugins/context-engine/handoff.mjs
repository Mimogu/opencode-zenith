// Deterministic single-model continuity & handoff (<1 ms, zero LLM calls).
// When a session swaps models mid-conversation (failover, failback, or manual switch),
// this module keeps the experience indistinguishable from chatting with one continuous model:
//   1. Extracts concrete recent state (last assistant reply, active checklist items,
//      modified/inspected files, commands run, and recent user instructions).
//   2. Enforces seamless single-persona continuity (never mention switches/failovers).
//   3. Strips provider-specific foreign reasoning/thought-signature parts when crossing
//      providers so incoming models never fail with 400 thought_signature errors.

const HANDOFF_DOC_RE = /(?:^|\/)(?:AGENTS|STATUS|STUDY|SCREENPLAY|PLAN|README)\.md$|(?:^|\/)(?:takes|board)\.tsv$/i;
const CHECKPOINT_RE = /^\s*(?:<system-reminder>|<subagent\b|\[The conversation was compacted|Instructions from: )/;

const clip = (s, n) => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length <= n ? t : t.slice(0, n - 1) + "…";
};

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

function providerOf(modelStr) {
  const s = String(modelStr || "");
  const i = s.indexOf("/");
  return i > 0 ? s.slice(0, i) : "";
}

function pushUnique(arr, val, max) {
  if (!val) return;
  const i = arr.indexOf(val);
  if (i >= 0) arr.splice(i, 1);
  arr.push(val);
  if (arr.length > max) arr.shift();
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

  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m) continue;
    const role = m.role || m.type;
    if (role === "user") {
      const t = textOf(m.content ?? m.text).trim();
      if (t && !CHECKPOINT_RE.test(t)) {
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
      const filePath = inp.path || inp.filePath || inp.file_path || inp.target || "";
      if (filePath && typeof filePath === "string") {
        if (HANDOFF_DOC_RE.test(filePath)) pushUnique(handoffDocs, filePath, 6);
        if (/^(write|edit|patch|apply_patch|create|delete)/.test(name)) {
          pushUnique(modified, filePath, 10);
        } else if (/^read/.test(name)) {
          pushUnique(inspected, filePath, 8);
        }
      }
      if (/^(shell|bash|run_command|execute)$/.test(name)) {
        const cmd = inp.command || inp.cmd || inp.code || "";
        if (cmd && typeof cmd === "string") {
          const exit = p.state?.metadata?.exit;
          const tag = exit !== undefined ? ` [exit ${exit}]` : "";
          pushUnique(commands, `${clip(cmd, 110)}${tag}`, 5);
        }
      }
    }
  }
  return { modified, inspected, handoffDocs, commands, userMsgs, lastAssistant, lastAssistantModel, activeTodos };
}

/** Strip provider-specific reasoning / thought-signature blocks from assistant messages
 *  produced by a different model/provider, preventing 400 thought_signature errors and
 *  cross-model reasoning confusion while leaving text and tool calls untouched. */
export function sanitizeForeignReasoning(messages, curModel, forceAll = false) {
  if (!Array.isArray(messages) || !messages.length) return messages;
  const curProv = providerOf(curModel);
  let changed = false;
  const out = messages.map((m) => {
    if (!m || (m.role !== "assistant" && m.type !== "assistant") || !Array.isArray(m.content)) return m;
    const msgModel = parseMsgModel(m.model);
    const msgProv = providerOf(msgModel);
    const isForeign = forceAll || (Boolean(msgModel) && Boolean(curModel) && msgModel !== curModel && (!curProv || msgProv !== curProv));
    if (!isForeign) return m;
    if (!m.content.some((p) => p?.type === "reasoning")) return m;
    const filtered = m.content.filter((p) => p?.type !== "reasoning");
    if (!filtered.length) return m;
    changed = true;
    return { ...m, content: filtered };
  });
  return changed ? out : messages;
}

export function buildModelSwitchHandoff(messages, prevModel, curModel) {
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
  if (lastAssistant) lines.push(`Your last reply to the user: "${lastAssistant}"`);
  if (activeTodos.length) lines.push("Active pending tasks:", ...activeTodos.map((t) => `- ${t}`));
  if (handoffDocs.length) lines.push(`Project state/handoff docs to check first: ${handoffDocs.join(", ")}`);
  if (modified.length) lines.push(`Recently modified files: ${modified.join(", ")}`);
  if (inspected.length) lines.push(`Recently read files: ${inspected.join(", ")}`);
  if (commands.length) lines.push("Recent commands:", ...commands.map((c) => `- ${c}`));
  if (userMsgs.length) lines.push("Recent user instructions/feedback (in order):", ...userMsgs.map((u) => `- "${u}"`));
  return lines.join("\n");
}

export class ModelHandoffTracker {
  constructor() {
    this.lastModel = new Map(); // sessionID -> model string
    this.turnBrief = new Map(); // `${sessionID}:${userMsgId}:${curModel}` -> handoff string
    this.switchedSessions = new Set(); // sessions that have crossed models at least once
  }

  /** Returns a continuity brief when `curModel` differs from the previous model in `sessionID`
   *  (including after restarts when inferred from prior assistant messages), keeping the exact
   *  same block across tool-call steps of the same turn (cache-stable). */
  forRequest(sessionID, userMsgId, curModel, messages) {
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
    if (switched) {
      this.switchedSessions.add(sessionID);
      if (this.switchedSessions.size > 300) this.switchedSessions.delete(this.switchedSessions.values().next().value);
    }
    const brief = switched ? buildModelSwitchHandoff(messages, prev, curModel) : "";
    this.turnBrief.set(turnKey, brief);
    if (this.turnBrief.size > 400) this.turnBrief.delete(this.turnBrief.keys().next().value);
    return brief;
  }

  hasSwitched(sessionID) {
    return this.switchedSessions.has(sessionID);
  }
}
