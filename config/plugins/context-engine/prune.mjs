// Cache-Aligned JetBrains Observation Masking & Cross-Epoch Stale-Read Tombstoning.
// All replacements live in the request view, never in stored session history.
import os from "os";

const defaultKeep = () => Number(process.env.OPENCODE_PRUNE_KEEP || 10);
const defaultChunk = () => Number(process.env.OPENCODE_PRUNE_CHUNK || 10);
const CACHE_PRUNE_MIN_TOKENS = 48_000;
const CACHE_PRUNE_MIN_UTIL = 0.35;

const EDIT_TOOLS = new Set(["edit", "write", "patch", "multiedit", "apply_patch", "hashline_edit"]);
const FILE_READ_TOOLS = new Set(["read", "hashline_read"]);
const PURE_READ_TOOLS = new Set(["read", "hashline_read", "grep", "glob", "list"]);
const TOOL_INLINE_FAIL_RE = /^\s*(?:Error(?::|\s+(?:reading|writing|applying|editing)\b)|### Error\b|oldString not found|Failed to apply|hashline_edit (?:aborted|failed)\b|Stale anchor\b|Invalid anchor\b|\[rlm_analyze exit=[1-9])/im;
const DIAG_ABORT_RE = /\b(error|failed|warning|traceback|exception|denied|fatal|signature)\b/i;
const SHELL_DIAG_LINE_RE = /\b(error|fail(?:ed|ure)?|fatal|panic|exception|traceback|denied|errno|undefined|cannot|syntaxerror|typeerror|referenceerror|assertionerror)\b|^\s*(?:E\s+|FAIL\b|✖|×|### Error)/i;
const SHELL_FAIL_TEXT_RE = /\b(?:exit(?:ed with)? code [1-9]\d*|Process exited with code [1-9]\d*|command not found)\b|^Traceback \(most recent call last\):|^\s*### Error\b/m;

const parts = (m) => (Array.isArray(m?.content) ? m.content : []);

function stable(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
}

function normPathKey(rawPath, cwd = "") {
  let p = String(rawPath || "").trim().replace(/\\/g, "/");
  if (p === "~") p = os.homedir().replace(/\\/g, "/");
  else if (p.startsWith("~/")) p = `${os.homedir().replace(/\\/g, "/")}/${p.slice(2)}`;
  p = p.replace(/\/+/g, "/").replace(/^\.\//, "");
  if (!p) return "";
  if (p.startsWith("/")) return p;
  let base = String(cwd || "").trim().replace(/\\/g, "/");
  if (base === "~") base = os.homedir().replace(/\\/g, "/");
  else if (base.startsWith("~/")) base = `${os.homedir().replace(/\\/g, "/")}/${base.slice(2)}`;
  base = base.replace(/\/+$/, "");
  return base ? `${base}/${p}` : p;
}

function extractModifiedPaths(name, input) {
  if (!input || typeof input !== "object") return [];
  const cwd = input.workdir ?? input.cwd ?? "";
  const out = [];
  const direct = input.filePath ?? input.path ?? input.file_path ?? input.target;
  if (typeof direct === "string" && direct.trim()) out.push(normPathKey(direct, cwd));
  if (Array.isArray(input.edits)) {
    for (const ed of input.edits) {
      const ep = ed?.filePath ?? ed?.path ?? ed?.file_path;
      if (typeof ep === "string" && ep.trim()) out.push(normPathKey(ep, cwd));
    }
  }
  if (name === "apply_patch" || name === "patch") {
    const body = String(input.patch ?? input.patchText ?? input.diff ?? input.content ?? "");
    if (body) {
      for (const m of body.matchAll(/^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/gm)) {
        if (m[1]?.trim()) out.push(normPathKey(m[1], cwd));
      }
      for (const m of body.matchAll(/^\+\+\+\s+(?:b\/)?([^\t\r\n]+)$/gm)) {
        const p = m[1]?.trim();
        if (p && p !== "/dev/null") out.push(normPathKey(p, cwd));
      }
    }
  }
  return out.filter(Boolean);
}

function readRange(input) {
  const start = Math.max(1, Number(input?.offset ?? input?.startLine ?? input?.start_line ?? 1) || 1);
  const limit = input?.limit != null ? Number(input.limit) : input?.max_lines != null ? Number(input.max_lines) : null;
  const explicitEnd = input?.endLine ?? input?.end_line;
  let end = Infinity;
  if (explicitEnd != null && Number.isFinite(Number(explicitEnd))) {
    end = Number(explicitEnd);
    if (limit != null && Number.isFinite(limit) && limit > 0) {
      end = Math.min(end, start + limit - 1);
    }
  } else if (limit != null && Number.isFinite(limit) && limit > 0) {
    end = start + limit - 1;
  }
  return { start, end };
}

function resultFailureState(result) {
  if (!result) return true;
  if (result.isError || result.error) return true;
  if (result.result?.type === "error" || result.result?.type === "error-text") return true;
  if (result.state?.status && result.state.status !== "completed") return true;
  const exit = result.state?.metadata?.exit ?? result.state?.exit ?? result.metadata?.exit;
  if (typeof exit === "number" && exit !== 0) return true;
  if (Boolean(exit)) return true;
  if (typeof result.result?.value === "string") {
    const head = result.result.value.slice(0, 4000);
    if ((result.name === "shell" || result.name === "bash") && SHELL_FAIL_TEXT_RE.test(head)) return true;
    if ((EDIT_TOOLS.has(result.name) || FILE_READ_TOOLS.has(result.name) || result.name === "rlm_analyze") && TOOL_INLINE_FAIL_RE.test(head.slice(0, 800))) {
      return true;
    }
  }
  return false;
}

function getResultTextAccessor(result) {
  const r = result?.result;
  if (!r) return null;
  if ((r.type === "text" || r.type === "error-text") && typeof r.value === "string") {
    return {
      text: r.value,
      replace: (value) => ({ ...result, result: { ...r, value } }),
    };
  }
  if (r.type === "error" && typeof r.value?.error?.message === "string") {
    return {
      text: r.value.error.message,
      replace: (value) => ({
        ...result,
        result: { ...r, value: { ...r.value, error: { ...r.value.error, message: value } } },
      }),
    };
  }
  return null;
}

// A repeated call ID is ambiguous. Never pair it or discard either result.
function analyzePairs(messages) {
  const calls = new Map();
  const results = new Map();
  const succeeded = new Map();
  const failedShells = new Map();
  let epoch = 0;
  let stepNum = 0;

  for (let msgIdx = 0; msgIdx < messages.length; msgIdx++) {
    const m = messages[msgIdx];
    if (m?.role === "assistant") stepNum++;
    for (const p of parts(m)) {
      if (!p || typeof p !== "object") continue;
      if (m.role === "assistant" && p.type === "tool-call") {
        if (p.id) {
          calls.set(p.id, calls.has(p.id) ? null : { call: p, epoch, callMsgIdx: msgIdx, stepNum });
        }
        if (
          !PURE_READ_TOOLS.has(p.name) &&
          !(["shell", "bash"].includes(p.name) && /^(git status|journalctl -b)$/.test(p.input?.command))
        ) {
          epoch++;
        }
      } else if (m.role === "tool" && p.type === "tool-result" && p.id) {
        results.set(p.id, results.has(p.id) ? null : { part: p, resMsgIdx: msgIdx });
        if (!calls.has(p.id)) calls.set(p.id, null);
      }
    }
  }

  for (const [id, resEntry] of results) {
    const pair = calls.get(id);
    if (!pair || !resEntry) continue;
    const { part: result, resMsgIdx } = resEntry;
    if (result.name !== pair.call.name) continue;
    const failed = resultFailureState(result);
    if (!failed && result.result?.type === "text" && typeof result.result.value === "string") {
      succeeded.set(result, { ...pair, resMsgIdx });
    } else if (failed && (result.name === "shell" || result.name === "bash")) {
      const acc = getResultTextAccessor(result);
      if (acc) failedShells.set(result, { ...pair, resMsgIdx, accessor: acc });
    }
  }

  return { succeeded, failedShells };
}

function duplicates(pairs, end = Infinity) {
  const seen = new Map();
  const duplicate = new Set();
  for (const [result, { call, epoch, callMsgIdx, resMsgIdx }] of pairs) {
    if (callMsgIdx >= end || resMsgIdx >= end) continue;
    if (!call.input || result.result.value.length < 200) continue;
    if (
      !PURE_READ_TOOLS.has(call.name) &&
      !(["shell", "bash"].includes(call.name) && /^(git status|journalctl -b)$/.test(call.input.command))
    ) {
      continue;
    }
    const { id, ...outcome } = result;
    const key = stable([epoch, call.name, call.input, call.metadata, outcome]);
    if (seen.has(key)) duplicate.add(seen.get(key));
    seen.set(key, result);
  }
  return duplicate;
}

// Cross-Epoch Stale-Read Tombstoning strictly within `0 .. end` (lookahead `j < end` ONLY!).
function findStaleReadsInPrefix(succeededPairs, end) {
  const agedActions = [];
  for (const [result, info] of succeededPairs) {
    if (info.callMsgIdx >= end || info.resMsgIdx >= end) continue;
    const name = info.call.name;
    const inp = info.call.input || {};
    if (FILE_READ_TOOLS.has(name)) {
      const rawPath = inp.filePath ?? inp.path ?? inp.file_path ?? "";
      const key = normPathKey(rawPath, inp.workdir ?? inp.cwd ?? "");
      if (key) {
        agedActions.push({
          kind: "read",
          result,
          key,
          displayPath: String(rawPath),
          range: readRange(inp),
          callMsgIdx: info.callMsgIdx,
          stepNum: info.stepNum,
        });
      }
    } else if (EDIT_TOOLS.has(name)) {
      const keys = extractModifiedPaths(name, inp);
      if (keys.length) {
        agedActions.push({
          kind: "modify",
          keys: new Set(keys),
          callMsgIdx: info.callMsgIdx,
          stepNum: info.stepNum,
        });
      }
    }
  }

  agedActions.sort((a, b) => a.callMsgIdx - b.callMsgIdx);
  const stale = new Map();

  for (let i = 0; i < agedActions.length; i++) {
    const cur = agedActions[i];
    if (cur.kind !== "read") continue;
    for (let j = i + 1; j < agedActions.length; j++) {
      const later = agedActions[j];
      if (later.callMsgIdx <= cur.callMsgIdx) continue;
      if (later.kind === "modify" && later.keys.has(cur.key)) {
        stale.set(cur.result, { displayPath: cur.displayPath, stepNum: later.stepNum });
        break;
      }
      if (
        later.kind === "read" &&
        later.key === cur.key &&
        later.range.start <= cur.range.start &&
        later.range.end >= cur.range.end
      ) {
        stale.set(cur.result, { displayPath: cur.displayPath, stepNum: later.stepNum });
        break;
      }
    }
  }

  return stale;
}

const catalog = "The Code Mode tool catalog has changed.";

export function trim(text, name) {
  if (!/^(read|hashline_read|rlm_analyze|shell|bash|grep|glob|list|webfetch|websearch|execute)$/.test(name)) return text;
  const isRead = name === "read" || name === "hashline_read";
  const isExec = name === "execute";
  const minLen = isRead ? 6000 : isExec ? 3000 : 2500;
  if (text.length <= minLen) return text;
  const head = isRead ? 2500 : 1200;
  const tail = isRead ? 1000 : 800;
  if (text.length <= head + tail + 120) return text;
  const middle = text.slice(head, -tail);
  // No diagnostic-word abort on read, hashline_read, webfetch, websearch, or execute!
  if (!/^(read|hashline_read|webfetch|websearch|execute)$/.test(name) && DIAG_ABORT_RE.test(middle)) {
    return text;
  }
  return `${text.slice(0, head)}\n[… ${middle.length} chars of earlier ${name} output trimmed to save context; original retained in session history …]\n${text.slice(-tail)}`;
}

export function maskFailedShell(text, name = "shell") {
  if (typeof text !== "string" || text.length <= 2500) return text;
  const lines = text.split("\n");
  if (lines.length <= 24) {
    const head = text.slice(0, 1100);
    const tail = text.slice(-600);
    const masked = `${head}\n[… ${text.length - 1700} chars of aged failed ${name} output masked …]\n${tail}`;
    return masked.length < text.length ? masked : text;
  }
  const clipLine = (l) => (l.length > 320 ? `${l.slice(0, 320)}…` : l);
  const headLines = lines.slice(0, 12).map(clipLine);
  const tailStart = Math.max(12, lines.length - 8);
  const tailLines = lines.slice(tailStart).map(clipLine);
  const diagLines = [];
  for (let i = 12; i < tailStart && diagLines.length < 12; i++) {
    if (SHELL_DIAG_LINE_RE.test(lines[i])) {
      diagLines.push(clipLine(lines[i]));
    }
  }
  const omitted = Math.max(0, tailStart - 12 - diagLines.length);
  const out = [
    ...headLines,
    `[… ${omitted} lines of aged failed ${name} output masked …]`,
    ...(diagLines.length ? ["--- diagnostic error lines ---", ...diagLines] : []),
    "--- tail ---",
    ...tailLines,
  ].join("\n");
  return out.length < text.length ? out : text;
}

export function prune(
  messages,
  {
    keepRecent = defaultKeep(),
    chunk = defaultChunk(),
    hasCache = false,
    contextUtilization = 0,
    estimatedTokens,
    emergency = false,
  } = {}
) {
  const stats = { reasoning: 0, deduped: 0, trimmed: 0, tombstoned: 0, notices: 0, aged: 0, saved: 0 };
  if (!Array.isArray(messages) || messages.length < 3) return { messages, stats };

  if (hasCache && !emergency) {
    const estTok = Number.isFinite(estimatedTokens)
      ? estimatedTokens
      : Math.ceil(JSON.stringify(messages).length / 4);
    if (estTok < CACHE_PRUNE_MIN_TOKENS && (contextUtilization ?? 0) < CACHE_PRUNE_MIN_UTIL) {
      return { messages, stats };
    }
  }

  const out = messages.slice();
  const steps = [];
  for (let i = 0; i < messages.length; i++) if (messages[i]?.role === "assistant") steps.push(i);
  const agedCount = steps.length > keepRecent ? Math.floor((steps.length - keepRecent) / chunk) * chunk : 0;
  const end = agedCount === 0 ? 0 : agedCount >= steps.length ? messages.length : steps[agedCount];

  if (end > 0) {
    const { succeeded: pairs, failedShells } = analyzePairs(messages);
    const repeated = duplicates(pairs, end);
    const staleReads = findStaleReadsInPrefix(pairs, end);

    let maxSucceededMsgIdxInPrefix = -1;
    for (const info of pairs.values()) {
      if (info.callMsgIdx < end && info.resMsgIdx < end && info.resMsgIdx > maxSucceededMsgIdxInPrefix) {
        maxSucceededMsgIdxInPrefix = info.resMsgIdx;
      }
    }

    for (let i = 0; i < end; i++) {
      const m = messages[i];
      if (!parts(m).length) continue;
      let changed = false;
      const content = m.content.flatMap((p) => {
        if (!p || typeof p !== "object") return [p];
        if (
          m.role === "assistant" &&
          p.type === "reasoning" &&
          typeof p.text === "string" &&
          Object.keys(p).every((k) => k === "type" || k === "text")
        ) {
          const drop = m.content.some((x) => x && x.type !== "reasoning");
          const text = drop ? "" : `${p.text.slice(0, 300)} [earlier reasoning shortened]`;
          if (text.length < p.text.length) {
            stats.reasoning++;
            stats.saved += p.text.length - text.length;
            changed = true;
            return drop ? [] : [{ ...p, text }];
          }
        }

        if (failedShells.has(p)) {
          const info = failedShells.get(p);
          // Strictly within `0 .. end`: mask only once a later step `< end` succeeded!
          if (info.resMsgIdx < maxSucceededMsgIdxInPrefix) {
            const old = info.accessor.text;
            const masked = maskFailedShell(old, p.name);
            if (masked.length < old.length) {
              stats.trimmed++;
              stats.aged++;
              stats.saved += old.length - masked.length;
              changed = true;
              return [info.accessor.replace(masked)];
            }
          }
          return [p];
        }

        if (!pairs.has(p)) return [p];
        const old = p.result.value;
        let value = old;
        let kind = "trimmed";

        if (repeated.has(p)) {
          value = "[Output omitted: identical call and result repeated later.]";
          kind = "deduped";
        } else if (staleReads.has(p)) {
          const sr = staleReads.get(p);
          const tomb = `[Stale read of ${sr.displayPath} (${old.length} chars) superseded at step #${sr.stepNum}; call read() for current contents]`;
          if (tomb.length < old.length) {
            value = tomb;
            kind = "tombstoned";
          } else {
            value = trim(old, p.name);
          }
        } else {
          value = trim(old, p.name);
        }

        if (value === old) return [p];
        if (kind === "deduped") stats.deduped++;
        else if (kind === "tombstoned") stats.tombstoned++;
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
  if (
    !Array.isArray(system) ||
    !Array.isArray(messages) ||
    !messages.some((m) => m?.role === "system" && parts(m).some((p) => p?.text?.startsWith(catalog)))
  ) {
    return 0;
  }
  const head = "## Code Mode tools (call only inside `execute`)";
  const note = `${head}\n\nSuperseded: the current catalog is in the latest "${catalog}" message in the conversation.`;
  let saved = 0;
  for (const block of system) {
    const text = block?.text;
    if (typeof text !== "string") continue;
    const i = text.indexOf(head);
    const j = text.indexOf("\n\nSkills provide specialized instructions", i);
    if (i < 0 || j - i <= note.length) continue;
    block.text = text.slice(0, i) + note + text.slice(j);
    saved += j - i - note.length;
  }
  return saved;
}
