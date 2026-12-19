// All replacements live in the request view, never in stored session history.
const KEEP = Number(process.env.OPENCODE_PRUNE_KEEP || 10);
const CHUNK = Number(process.env.OPENCODE_PRUNE_CHUNK || 8);
const parts = m => Array.isArray(m?.content) ? m.content : [];
function realUser(m) {
  if (m?.role !== "user" || m.metadata?.synthetic || m.metadata?.goalID || m.type === "synthetic") return false;
  const texts = typeof m.content === "string" ? [m.content] : parts(m).filter(p => p.type === "text").map(p => p.text);
  return texts.some(t => t?.trim() && !/^\s*<system-reminder>/.test(t));
}

function stable(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
}

// A repeated call ID is ambiguous. Never pair it or discard either result.
function pairedResults(messages) {
  const calls = new Map(), results = new Map(), matches = new Map();
  let epoch = 0;
  for (const m of messages) {
    for (const p of parts(m)) {
      if (m.role === "assistant" && p.type === "tool-call") {
        if (p.id) calls.set(p.id, calls.has(p.id) ? null : { call: p, epoch });
        if (!["read", "grep", "glob", "list"].includes(p.name) &&
            !(["shell", "bash"].includes(p.name) && /^(git status|journalctl -b)$/.test(p.input?.command))) epoch++;
      } else if (m.role === "tool" && p.type === "tool-result" && p.id) {
        results.set(p.id, results.has(p.id) ? null : p);
        if (!calls.has(p.id)) calls.set(p.id, null);
      }
    }
  }
  for (const [id, result] of results) {
    const pair = calls.get(id);
    if (!pair || !result || result.name !== pair.call.name || result.result?.type !== "text" ||
        typeof result.result.value !== "string" || result.isError || result.error ||
        (result.state?.status && result.state.status !== "completed") ||
        result.state?.metadata?.exit || result.state?.exit || result.metadata?.exit) continue;
    matches.set(result, pair);
  }
  return matches;
}

function duplicates(pairs) {
  const seen = new Map(), duplicate = new Set();
  for (const [result, { call, epoch }] of pairs) {
    if (!call.input || result.result.value.length < 200) continue;
    if (!["read", "grep", "glob", "list"].includes(call.name) &&
        !(["shell", "bash"].includes(call.name) && /^(git status|journalctl -b)$/.test(call.input.command))) continue;
    const { id, ...outcome } = result;
    const key = stable([epoch, call.name, call.input, call.metadata, outcome]);
    if (seen.has(key)) duplicate.add(seen.get(key));
    seen.set(key, result);
  }
  return duplicate;
}

const catalog = "The Code Mode tool catalog has changed.";
const skills = "The available skills have changed.";
function collapseNotices(messages, out, stats) {
  const newer = new Set();
  for (let i = messages.length - 1; i >= 0; --i) {
    const m = messages[i], [part] = parts(m);
    if (m?.role !== "system" || parts(m).length !== 1 || part?.type !== "text" || typeof part.text !== "string") continue;
    const sections = part.text.split(/(?=^(?:The Code Mode tool catalog has changed\.|The following namespace inventories changed|The available skills have changed\.|New skills are available|The following skill IDs are no longer available|The following skills have changed|The instructions |The environment you are running in is now))/m);
    const keep = sections.filter(s => {
      if (s.startsWith(catalog) || s.startsWith("The following namespace inventories changed")) return !newer.has(catalog);
      if (s.startsWith(skills) || /^(New skills are available|The following skill IDs are no longer available|The following skills have changed)/.test(s)) return !newer.has(skills);
      return true;
    });
    for (const s of sections) for (const key of [catalog, skills]) if (s.startsWith(key)) newer.add(key);
    if (keep.length === sections.length) continue;
    const text = keep.join("").trim();
    stats.notices += sections.length - keep.length;
    stats.saved += part.text.length - text.length;
    out[i] = text ? { ...m, content: [{ ...part, text }] } : null;
  }
}

function trim(text, name) {
  const read = name === "read";
  if (text.length <= (read ? 6000 : 2500) || !/^(read|shell|bash|grep|glob|list|webfetch|websearch)$/.test(name)) return text;
  const head = read ? 2500 : 1200, tail = read ? 1000 : 800;
  const middle = text.slice(head, -tail);
  if (/\b(error|failed|warning|traceback|exception|denied|fatal|signature)\b/i.test(middle)) return text;
  return `${text.slice(0, head)}\n[… ${middle.length} chars of earlier ${name} output trimmed to save context; original retained in session history …]\n${text.slice(-tail)}`;
}

export function prune(messages, { keepRecent = KEEP, chunk = CHUNK, hasCache = false,
  contextUtilization = 0, emergency = false } = {}) {
  const stats = { reasoning: 0, deduped: 0, trimmed: 0, notices: 0, aged: 0, saved: 0 };
  if (!Array.isArray(messages) || messages.length < 3 ||
      (hasCache && !emergency && contextUtilization < .85)) return { messages, stats };
  const out = messages.slice();
  collapseNotices(messages, out, stats);
  const boundary = messages.findLastIndex(realUser);
  const steps = [];
  for (let i = Math.max(0, boundary); i < messages.length; i++) if (messages[i]?.role === "assistant") steps.push(i);
  const aged = Math.floor((steps.length - Math.max(1, keepRecent)) / chunk) * chunk;
  const end = boundary >= 0 && aged > 0 ? steps[aged] : boundary;
  if (end > 0) {
    const pairs = pairedResults(messages), repeated = duplicates(pairs);
    for (let i = 0; i < end; i++) {
      const m = messages[i];
      if (!parts(m).length) continue;
      let changed = false;
      const content = m.content.flatMap(p => {
        if (m.role === "assistant" && p.type === "reasoning" && typeof p.text === "string" &&
            Object.keys(p).every(k => k === "type" || k === "text")) {
          const drop = i < boundary && m.content.some(x => x.type !== "reasoning");
          const text = drop ? "" : `${p.text.slice(0, 300)} [earlier reasoning shortened]`;
          if (text.length < p.text.length) {
            stats.reasoning++;
            stats.saved += p.text.length - text.length;
            changed = true;
            return drop ? [] : [{ ...p, text }];
          }
        }
        if (!pairs.has(p)) return [p];
        const old = p.result.value;
        const value = repeated.has(p) ? "[Output omitted: identical call and result repeated later.]" : trim(old, p.name);
        if (value === old) return [p];
        if (repeated.has(p)) stats.deduped++;
        else stats.trimmed++;
        stats.aged++;
        stats.saved += old.length - value.length;
        changed = true;
        return [{ ...p, result: { ...p.result, value } }];
      });
      if (changed) out[i] = { ...m, content };
    }
  }
  return { messages: stats.saved ? out.filter(Boolean) : messages, stats };
}

export function supersedeSystemCatalog(system, messages) {
  if (!Array.isArray(system) || !Array.isArray(messages) ||
      !messages.some(m => m?.role === "system" && parts(m).some(p => p.text?.startsWith(catalog)))) return 0;
  const head = "## Code Mode tools (call only inside `execute`)";
  const note = `${head}\n\nSuperseded: the current catalog is in the latest "${catalog}" message in the conversation.`;
  let saved = 0;
  for (const block of system) {
    const text = block?.text;
    if (typeof text !== "string") continue;
    const i = text.indexOf(head), j = text.indexOf("\n\nSkills provide specialized instructions", i);
    if (i < 0 || j - i <= note.length) continue;
    block.text = text.slice(0, i) + note + text.slice(j);
    saved += j - i - note.length;
  }
  return saved;
}
