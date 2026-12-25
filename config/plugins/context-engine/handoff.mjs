// Deterministic single-model continuity, model-switch handoff & ground-truth compaction anchoring (<1 ms, zero LLM calls).
// When a session swaps models mid-conversation (failover, failback, or manual switch),
// or compacts its context window, this module extracts deterministic workspace facts and
// enforces seamless continuity without losing modified files, exit codes, todos, or dead-ends.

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

function scrubTextSecrets(text, secrets = []) {
  let out = String(text || "");
  for (const entry of Array.isArray(secrets) ? secrets : []) {
    const [value, name] = Array.isArray(entry) ? entry : [];
    if (!value || typeof value !== "string" || !out.includes(value)) continue;
    out = out.split(value).join(`<redacted:${name || "SECRET"}>`);
  }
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

export function buildCompactionAnchor(
  messages,
  { deadEnds = [], loadedSkills = [], recalledFacts = [], secrets = [] } = {}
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
