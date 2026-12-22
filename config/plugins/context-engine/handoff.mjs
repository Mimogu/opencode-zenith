// Deterministic model-switch handoff brief (<1 ms, zero LLM calls).
// When a session switches models mid-conversation (failover, failback, or manual switch),
// older tool outputs may already be pruned or compacted. This module extracts concrete
// recent state (modified files, inspected files, commands run, and recent user feedback)
// so the incoming model inspects real evidence instead of guessing or reverting to
// previously rejected approaches.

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

  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m) continue;
    const role = m.role || m.type;
    if (role === "user") {
      const t = textOf(m.content ?? m.text).trim();
      if (t && !CHECKPOINT_RE.test(t)) {
        userMsgs.push(clip(t, 220));
        if (userMsgs.length > 3) userMsgs.shift();
      }
      continue;
    }
    if (role !== "assistant" || !Array.isArray(m.content)) continue;
    for (const p of m.content) {
      if (!p || (p.type !== "tool" && p.type !== "tool-call")) continue;
      const name = String(p.name || p.tool || "").toLowerCase();
      const inp = p.input || p.args || p.state?.input || {};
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
  return { modified, inspected, handoffDocs, commands, userMsgs };
}

export function buildModelSwitchHandoff(messages, prevModel, curModel) {
  if (!prevModel || !curModel || prevModel === curModel) return "";
  const { modified, inspected, handoffDocs, commands, userMsgs } = extractSessionState(messages);
  const lines = [
    `# Model Handoff (${prevModel} -> ${curModel})`,
    "You just took over this session from another model. Earlier tool outputs may be pruned or compacted.",
    "RULES BEFORE ACTING:",
    "- Do NOT guess root causes, parrot the user's critique with generic explanations, or revert to an approach the user already rejected.",
    "- Inspect the actual files, scripts, parameters, and generated artifacts below to verify what really happened before diagnosing or changing strategy.",
  ];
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
  }

  /** Returns a handoff block when `curModel` differs from the previous model in `sessionID`,
   *  keeping the exact same block across tool-call steps of the same turn (cache-stable). */
  forRequest(sessionID, userMsgId, curModel, messages) {
    if (!sessionID || !curModel) return "";
    const turnKey = `${sessionID}:${userMsgId}:${curModel}`;
    if (this.turnBrief.has(turnKey)) return this.turnBrief.get(turnKey);

    const prev = this.lastModel.get(sessionID);
    this.lastModel.set(sessionID, curModel);
    if (this.lastModel.size > 300) this.lastModel.delete(this.lastModel.keys().next().value);

    const brief = prev && prev !== curModel ? buildModelSwitchHandoff(messages, prev, curModel) : "";
    this.turnBrief.set(turnKey, brief);
    if (this.turnBrief.size > 400) this.turnBrief.delete(this.turnBrief.keys().next().value);
    return brief;
  }
}
