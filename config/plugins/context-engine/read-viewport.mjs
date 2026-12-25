// SWE-Agent ACI Viewport & Structural Symbol-Outline Guard for Giant `read`s.
// Tracks explicit `offset`/`limit` in `execute.before`; in `execute.after`:
//   - passes through untouched if output <= 28,000 chars, OR (explicit offset/limit and <= 60,000 chars)
//   - replaces unbounded giant reads (> 28,000 chars, or bounded > 60,000 chars) with:
//     Head (first 120 lines) + Line-numbered structural symbol/heading outline (up to 120 entries)
//     + Tail (last 40 lines) + actionable `[harness read viewport: ...]` footer.

export const UNBOUNDED_READ_MAX_CHARS = 28_000;
export const BOUNDED_READ_MAX_CHARS = 60_000;
export const HEAD_LINES = 120;
export const TAIL_LINES = 40;
export const MAX_OUTLINE_ENTRIES = 120;
const MAX_LINE_CHARS = 500;

const LINE_PREFIX_RE = /^\s*(\d+)(?:[:|\t]|->)\s?(.*)$/;

const SYMBOL_PATTERNS = [
  /^#{1,4}\s+\S/, // Markdown headings
  /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|namespace)\s+[A-Za-z_$][\w$]*/,
  /^\s*export\s+(?:const|let|var)\s+[A-Za-z_$][\w$]*/,
  /^\s*(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
  /^\s{2,4}(?:public\s+|private\s+|protected\s+)?(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?(?!if\b|for\b|while\b|switch\b|catch\b|return\b)[A-Za-z_$][\w$]*\s*\([^;]*\{\s*$/,
  /^\s*(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(/,
  /^\s*class\s+[A-Za-z_]\w*/,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|trait|impl|mod|type)\s+[A-Za-z_]\w*/,
  /^\s*func\s+(?:\([^)]+\)\s*)?[A-Za-z_]\w*/,
  /^\s*(?:function\s+[A-Za-z_][\w-]*|[A-Za-z_][\w-]*\s*\(\s*\))\s*\{/,
  /^\s*\[[A-Za-z0-9_."-]+\]\s*$/,
];

function hasExplicitOffsetOrLimit(input) {
  if (!input || typeof input !== "object") return false;
  return (
    (input.offset !== undefined && input.offset !== null) ||
    (input.limit !== undefined && input.limit !== null)
  );
}

function readPathFromInput(input) {
  if (!input || typeof input !== "object") return "file";
  return String(input.filePath ?? input.path ?? input.file_path ?? "file") || "file";
}

function clipLine(line, max = MAX_LINE_CHARS) {
  return line.length <= max ? line : `${line.slice(0, max)} … [line truncated]`;
}

export function extractSymbolOutline(lines, maxEntries = MAX_OUTLINE_ENTRIES) {
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const m = LINE_PREFIX_RE.exec(rawLine);
    const lineNum = m ? Number(m[1]) : i + 1;
    const code = m ? m[2] : rawLine;
    if (!code || code.length > 260) continue;
    if (SYMBOL_PATTERNS.some((re) => re.test(code))) {
      entries.push({ line: lineNum, text: code.trim().slice(0, 140) });
    }
  }
  if (entries.length <= maxEntries) return { selected: entries, total: entries.length };
  const sampled = [];
  for (let k = 0; k < maxEntries; k++) {
    const idx = Math.min(entries.length - 1, Math.floor((k * entries.length) / maxEntries));
    sampled.push(entries[idx]);
  }
  return { selected: sampled, total: entries.length };
}

export function formatReadViewport(text, filePath = "file") {
  const lines = String(text || "").split("\n");
  const totalLines = lines.length;
  const kb = Math.max(1, Math.round(Buffer.byteLength(text, "utf8") / 1024));

  const head = lines.slice(0, HEAD_LINES).map((l) => clipLine(l));
  const tailStart = Math.max(HEAD_LINES, totalLines - TAIL_LINES);
  const tail = lines.slice(tailStart).map((l) => clipLine(l));
  const { selected, total } = extractSymbolOutline(lines, MAX_OUTLINE_ENTRIES);

  const outlineBlock = selected.length
    ? [
        `--- Structural Symbol / Heading Outline (${selected.length}${total > selected.length ? ` of ${total}` : ""} entries) ---`,
        ...selected.map((e) => `L${e.line}: ${e.text}`),
      ]
    : [`--- Structural Symbol / Heading Outline (0 entries detected; ${ Math.max(0, tailStart - HEAD_LINES) } middle lines omitted) ---`];

  const footer = `[harness read viewport: ${filePath} is ${totalLines} lines (${kb} KB). Call read({ filePath: "${filePath}", offset: <line>, limit: 200 }) to inspect specific sections.]`;

  return [
    ...head,
    "",
    ...outlineBlock,
    "",
    ...(tail.length ? [`--- Tail (last ${tail.length} lines) ---`, ...tail, ""] : []),
    footer,
  ].join("\n");
}

function readToolAfterText(ev) {
  if (!ev) return "";
  if (typeof ev.result === "string") return ev.result;
  if (ev.result && typeof ev.result === "object") {
    if (typeof ev.result.value === "string") return ev.result.value;
    if (typeof ev.result.content === "string") return ev.result.content;
    if (Array.isArray(ev.result.content)) {
      const texts = ev.result.content.filter((c) => c?.type === "text" && typeof c.text === "string");
      if (texts.length) return texts.map((c) => c.text).join("\n");
    }
    if (typeof ev.result.output === "string") return ev.result.output;
  }
  if (typeof ev.output === "string") return ev.output;
  return "";
}

function replaceToolAfterText(ev, nextText) {
  if (typeof ev.result === "string") {
    ev.result = nextText;
  } else if (ev.result && typeof ev.result === "object") {
    const nextResult = { ...ev.result };
    if (typeof nextResult.content === "string") {
      nextResult.content = nextText;
    } else if (Array.isArray(nextResult.content)) {
      const nonText = nextResult.content.filter((c) => c?.type !== "text");
      nextResult.content = [{ type: "text", text: nextText }, ...nonText];
    }
    if (typeof nextResult.output === "string") nextResult.output = nextText;
    if (typeof nextResult.value === "string") nextResult.value = nextText;
    ev.result = nextResult;
  }
  if (typeof ev.output === "string") {
    ev.output = nextText;
  }
}

export class ReadViewport {
  constructor() {
    this.inflight = new Map();
  }

  keyFor(ev) {
    if (ev?.id) return `id:${ev.id}`;
    if (ev?.sessionID) return `ses:${ev.sessionID}`;
    return "";
  }

  onBefore(ev) {
    if (process.env.OPENCODE_NO_READ_VIEWPORT === "1") return;
    if (String(ev?.tool || "").toLowerCase() !== "read") return;
    const key = this.keyFor(ev);
    if (!key) return;
    this.inflight.set(key, {
      bounded: hasExplicitOffsetOrLimit(ev.input),
      filePath: readPathFromInput(ev.input),
    });
    if (this.inflight.size > 500) {
      this.inflight.delete(this.inflight.keys().next().value);
    }
  }

  onAfter(ev) {
    if (process.env.OPENCODE_NO_READ_VIEWPORT === "1") return false;
    if (String(ev?.tool || "").toLowerCase() !== "read") return false;
    const key = this.keyFor(ev);
    const tracked = key ? this.inflight.get(key) : null;
    if (key) this.inflight.delete(key);

    if (ev?.status === "error" || ev?.error) return false;
    const text = readToolAfterText(ev);
    if (!text || text.includes("[harness read viewport:")) return false;

    const bounded = tracked ? tracked.bounded : hasExplicitOffsetOrLimit(ev.input);
    const maxChars = bounded ? BOUNDED_READ_MAX_CHARS : UNBOUNDED_READ_MAX_CHARS;
    if (text.length <= maxChars) return false;

    const filePath = tracked?.filePath && tracked.filePath !== "file"
      ? tracked.filePath
      : readPathFromInput(ev.input);
    const replaced = formatReadViewport(text, filePath);
    replaceToolAfterText(ev, replaced);
    return true;
  }
}
