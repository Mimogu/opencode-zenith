// Dynamic inline & stacked `/command` expander for context-engine.
// Discovers all `*.md` commands from OPENCODE_CONFIG_DIR/commands (with repo fallback),
// deduplicates OpenCode's native leading expansion algebraically (O(N), zero ReDoS),
// ignores code fences/inline code/URLs/paths, and emits KV-cache-safe `<slash_command>` blocks.
//   OPENCODE_NO_SLASH_EXPANDER=1   disable globally
//   #nocmds                        opt out for one prompt
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { frontmatter } from "./router.mjs";

const DEFAULT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export const MAX_INLINE_COMMANDS = 4;
export const MAX_SLASH_CHARS = 16_000;

const FRONTMATTER_RE = /^---\n[\s\S]*?\n---(?:\n|$)/;

const FENCED_CODE_RE = /^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/gm;
const INLINE_CODE_RE = /(`+)([^`\n]|(?<!`)`(?!`))*?\1/g;
const URL_RE = /\b(?:https?|ftp|file|ssh|git|ws|wss):\/\/[^\s<>)\]"']+/gi;
const MAILTO_RE = /\bmailto:[^\s<>)\]"']+/gi;
const MULTI_SEG_PATH_RE = /(^|[\s(\[{,;])((?:~|\.{1,2})?\/[a-z0-9._@%+-]+(?:\/[a-z0-9._@%+-]*)+)/gi;
const ROOT_FILE_EXT_RE = /(^|[\s(\[{,;])(\/[a-z0-9_-]+\.[a-z0-9]{1,8})(?=$|[\s)\]},;:])/gi;

const SLASH_TOKEN_RE = /(?:^|[\s(\[{,;])(\/([a-z0-9][a-z0-9_-]{0,63}))(?=$|[\s)\]},;!?:]|\.(?![a-z0-9]))/gi;

function maskSameLength(str) {
  return str.replace(/[^\n]/g, " ");
}

function trimLineEnds(str) {
  return str
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}

function normalizeText(src) {
  return String(src || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");
}

function parseBool(v) {
  if (typeof v === "boolean") return v;
  return String(v || "").trim().toLowerCase() === "true";
}

/** Parse a command markdown file: strips UTF-8 BOM, normalizes CRLF, reads YAML frontmatter, strips body. */
export function parseCommandFile(src, name = "", file = "") {
  const normalized = normalizeText(src);
  const fm = frontmatter(normalized);
  const body = normalized.replace(FRONTMATTER_RE, "").trim();
  const cmdName = String(name || path.basename(file, path.extname(file)))
    .trim()
    .toLowerCase();
  return {
    name: cmdName,
    file,
    description: typeof fm.description === "string" ? fm.description : "",
    agent: typeof fm.agent === "string" ? fm.agent.trim() : "",
    subagent: parseBool(fm.subagent),
    body,
  };
}

/** Replace fenced code blocks, inline backtick spans, URLs/URIs, multi-segment paths, and
 *  root filenames with extensions by equal-length spaces (preserving character offsets & newlines). */
export function stripIgnoredSpans(text) {
  let out = String(text || "");
  if (!out) return "";
  out = out.replace(FENCED_CODE_RE, (m) => maskSameLength(m));
  out = out.replace(INLINE_CODE_RE, (m) => maskSameLength(m));
  out = out.replace(URL_RE, (m) => maskSameLength(m));
  out = out.replace(MAILTO_RE, (m) => maskSameLength(m));
  out = out.replace(MULTI_SEG_PATH_RE, (_, lead, p) => `${lead}${maskSameLength(p)}`);
  out = out.replace(ROOT_FILE_EXT_RE, (_, lead, p) => `${lead}${maskSameLength(p)}`);
  return out;
}

/** Algebraically detect whether OpenCode natively expanded a leading `/cmd <args>` into `text`.
 *  O(N) per template, zero regex backtracking. Returns `{ nativeCommand, rawArgs, metaCommand }`. */
export function detectNativeExpansion(text, commandsMap, lastUserMsg = null) {
  const rawMeta = lastUserMsg?.metadata?.command;
  const metaCommand =
    typeof rawMeta === "string" && rawMeta.trim()
      ? rawMeta.trim().replace(/^\/+/, "").toLowerCase()
      : null;

  const norm = normalizeText(text).trim();
  if (!norm || !commandsMap || commandsMap.size === 0) {
    return { nativeCommand: null, rawArgs: String(text || ""), metaCommand };
  }

  let normTrimmedLines = null;
  const getNormTrimmed = () => {
    if (normTrimmedLines === null) normTrimmedLines = trimLineEnds(norm);
    return normTrimmedLines;
  };

  for (const cmd of commandsMap.values()) {
    const tpl = cmd?.body || "";
    if (tpl.length < 20) continue;

    if (tpl.includes("$ARGUMENTS")) {
      const parts = tpl.split("$ARGUMENTS");
      const k = parts.length - 1;
      let staticLen = 0;
      for (const p of parts) staticLen += p.length;
      if (staticLen < 20) continue;

      const diff = norm.length - staticLen;
      if (diff >= 0 && diff % k === 0) {
        const argLen = diff / k;
        const A = norm.slice(parts[0].length, parts[0].length + argLen);
        if (parts.join(A) === norm) {
          return { nativeCommand: cmd.name, rawArgs: A.trim(), metaCommand };
        }
      }

      // Whitespace-tolerant fallback when OpenCode trims trailing space on empty $ARGUMENTS
      if (getNormTrimmed() === trimLineEnds(parts.join(""))) {
        return { nativeCommand: cmd.name, rawArgs: "", metaCommand };
      }

      if (k === 1) {
        const p0 = parts[0].trimEnd();
        const p1 = parts[1].trimStart();
        if (p0.length + p1.length >= 20 && norm.startsWith(p0) && (!p1 || norm.endsWith(p1)) && norm.length >= p0.length + p1.length) {
          const mid = p1 ? norm.slice(p0.length, norm.length - p1.length) : norm.slice(p0.length);
          return { nativeCommand: cmd.name, rawArgs: mid.trim(), metaCommand };
        }
      }
    } else {
      if (norm === tpl) {
        return { nativeCommand: cmd.name, rawArgs: "", metaCommand };
      }
      if (norm.startsWith(tpl) && /^\s/.test(norm.slice(tpl.length))) {
        return { nativeCommand: cmd.name, rawArgs: norm.slice(tpl.length).trim(), metaCommand };
      }
    }
  }

  return { nativeCommand: null, rawArgs: String(text || ""), metaCommand };
}

/** Extract valid inline `/command` mentions from `rawArgs`, respecting dynamic command membership,
 *  exclusion set, caps, and cleanArgs computation (stripping matched tokens outside ignored spans). */
export function extractInlineCommands(
  rawArgs,
  commandsMap,
  excludeSet = new Set(),
  { maxCommands = MAX_INLINE_COMMANDS } = {}
) {
  const source = String(rawArgs || "");
  if (!source || !commandsMap || commandsMap.size === 0) {
    return { matched: [], cleanArgs: source.trim() };
  }

  const sanitized = stripIgnoredSpans(source);
  const matched = [];
  const seen = new Set();
  const stripSpans = [];

  SLASH_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = SLASH_TOKEN_RE.exec(sanitized)) !== null) {
    const token = m[1];
    const name = m[2].toLowerCase();
    if (!commandsMap.has(name) || excludeSet.has(name)) continue;

    const tokenStart = m.index + m[0].length - token.length;
    const tokenEnd = tokenStart + token.length;

    if (!seen.has(name)) {
      if (matched.length >= maxCommands) continue;
      seen.add(name);
      matched.push(commandsMap.get(name));
    }
    stripSpans.push([tokenStart, tokenEnd]);
  }

  if (!stripSpans.length) {
    return { matched: [], cleanArgs: source.trim() };
  }

  let out = "";
  let cursor = 0;
  for (const [start, end] of stripSpans) {
    if (start > cursor) out += source.slice(cursor, start);
    cursor = Math.max(cursor, end);
  }
  if (cursor < source.length) out += source.slice(cursor);

  const cleanArgs = out
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .trim();

  return { matched, cleanArgs };
}

function formatSlashBlocks(matched, cleanArgs, maxChars = MAX_SLASH_CHARS) {
  if (!matched.length) return "";
  const blocks = [];
  let total = 0;

  for (const cmd of matched) {
    const rendered = cmd.body.includes("$ARGUMENTS")
      ? cmd.body.replaceAll("$ARGUMENTS", cleanArgs)
      : cmd.body;
    const attrs = [
      `name="${cmd.name}"`,
      cmd.agent ? `agent="${cmd.agent}"` : "",
      cmd.subagent ? `subagent="true"` : "",
    ]
      .filter(Boolean)
      .join(" ");
    const open = `<slash_command ${attrs}>\n`;
    const close = `\n</slash_command>`;
    const full = `${open}${rendered}${close}`;
    const sepLen = blocks.length ? 2 : 0;

    if (total + sepLen + full.length <= maxChars) {
      blocks.push(full);
      total += sepLen + full.length;
    } else {
      const remaining = maxChars - total - sepLen - open.length - close.length - 16;
      if (remaining > 80) {
        const clipped = `${open}${rendered.slice(0, remaining).trimEnd()}\n...[truncated]${close}`;
        blocks.push(clipped);
        total += sepLen + clipped.length;
      }
      break;
    }
  }

  return blocks.join("\n\n");
}

export class SlashCommands {
  constructor({ configDir, defaultDir = DEFAULT_DIR, dirs } = {}) {
    this.configDir = configDir ? path.resolve(configDir) : null;
    this.defaultDir = path.resolve(defaultDir);
    this.customDirs = Array.isArray(dirs) ? dirs.map((d) => path.resolve(d)) : null;
    this._cacheKey = "";
    this._cacheSig = "";
    this._commands = new Map();
    this._fileCache = new Map(); // filePath -> { mtimeMs, size, cmd }
  }

  commandDirs() {
    if (this.customDirs) return this.customDirs;
    const cfg = this.configDir || path.resolve(process.env.OPENCODE_CONFIG_DIR || this.defaultDir);
    const dirs = [path.join(cfg, "commands")];
    if (path.resolve(cfg) !== this.defaultDir) {
      dirs.push(path.join(this.defaultDir, "commands"));
    }
    return dirs;
  }

  load() {
    const dirs = this.commandDirs();
    const key = dirs.join("|");
    const sigParts = [];
    const discovered = []; // [{ name, file, mtimeMs, size }]
    const seenNames = new Set();

    for (const dir of dirs) {
      let dirStat;
      try {
        dirStat = fs.statSync(dir);
      } catch {
        sigParts.push(`${dir}:-`);
        continue;
      }
      sigParts.push(`${dir}:${dirStat.mtimeMs}`);
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
        const name = entry.name.replace(/\.md$/i, "").toLowerCase();
        if (seenNames.has(name)) continue;
        const file = path.join(dir, entry.name);
        let st;
        try {
          st = fs.statSync(file);
        } catch {
          continue;
        }
        seenNames.add(name);
        sigParts.push(`${file}:${st.mtimeMs}:${st.size}`);
        discovered.push({ name, file, mtimeMs: st.mtimeMs, size: st.size });
      }
    }

    const sig = sigParts.join("|");
    if (key === this._cacheKey && sig === this._cacheSig) {
      return this._commands;
    }

    const map = new Map();
    const activeFiles = new Set();
    for (const item of discovered) {
      activeFiles.add(item.file);
      const cached = this._fileCache.get(item.file);
      if (cached && cached.mtimeMs === item.mtimeMs && cached.size === item.size) {
        map.set(item.name, cached.cmd);
        continue;
      }
      try {
        const src = fs.readFileSync(item.file, "utf-8");
        const cmd = parseCommandFile(src, item.name, item.file);
        this._fileCache.set(item.file, { mtimeMs: item.mtimeMs, size: item.size, cmd });
        map.set(item.name, cmd);
      } catch {}
    }

    for (const f of this._fileCache.keys()) {
      if (!activeFiles.has(f)) this._fileCache.delete(f);
    }

    this._cacheKey = key;
    this._cacheSig = sig;
    this._commands = map;
    return map;
  }

  resolve(text, { lastUserMsg = null, maxCommands = MAX_INLINE_COMMANDS, maxChars = MAX_SLASH_CHARS } = {}) {
    const raw = String(text || "");
    if (!raw.trim() || process.env.OPENCODE_NO_SLASH_EXPANDER === "1" || raw.includes("#nocmds")) {
      return { nativeCommand: null, matched: [], active: new Set(), cleanArgs: raw.trim(), block: "" };
    }

    const commandsMap = this.load();
    if (commandsMap.size === 0) {
      return { nativeCommand: null, matched: [], active: new Set(), cleanArgs: raw.trim(), block: "" };
    }

    const { nativeCommand, rawArgs, metaCommand } = detectNativeExpansion(raw, commandsMap, lastUserMsg);
    const excludeSet = new Set([nativeCommand, metaCommand].filter(Boolean));
    const { matched, cleanArgs } = extractInlineCommands(rawArgs, commandsMap, excludeSet, { maxCommands });
    const active = new Set([nativeCommand, metaCommand, ...matched.map((c) => c.name)].filter(Boolean));
    const block = formatSlashBlocks(matched, cleanArgs, maxChars);

    return { nativeCommand, matched, active, cleanArgs, block };
  }
}
