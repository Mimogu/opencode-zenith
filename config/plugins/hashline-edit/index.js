// Hashline Edit & RLM Analyzer plugin for OpenCode v2.6.7.
//
// Registers three custom tools via OpenCode v2 `ctx.tool.transform`:
//   - hashline_read : Read a file with `<lineNum>#<hash>|<content>` anchors.
//   - hashline_edit : Atomic, optimistic-concurrency line/range edits verified by content hash.
//   - rlm_analyze   : Read-only, bounded Python 3 REPL analyzer for huge files/directories.
//
// Off: OPENCODE_NO_HASHLINE_EDIT=1.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  decide as decideReadOnly,
  blockedMessage as readonlyBlockedMessage,
  setSessionAgent,
} from "../readonly-guard/index.js";

const require = createRequire(import.meta.url);
const SELF_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const configDir = () => path.resolve(process.env.OPENCODE_CONFIG_DIR || SELF_DIR);

// 32 unambiguous uppercase alphanumeric characters (excludes 0, 1, I, O) => 1024 buckets per 2-char hash.
export const HASH_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const DEFAULT_READ_MAX_LINES = 400;
export const DEFAULT_RLM_TIMEOUT_MS = 15_000;
export const MAX_RLM_TIMEOUT_MS = 15_000;
export const DEFAULT_RLM_MAX_OUTPUT_BYTES = 12 * 1024;
export const MAX_RLM_MAX_OUTPUT_BYTES = 12 * 1024;
const RLM_FLOOD_KILL_BYTES = 256 * 1024;

const ANCHOR_RE = /^(\d+)#([23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{2})$/;
const VALID_OPS = new Set(["replace_line", "replace_range", "insert_after", "delete_range"]);

const MAX_SESSION_DIRS = 500;
const sessionDirs = new Map(); // sessionID -> directory

function capMap(map, key, val, max = MAX_SESSION_DIRS) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > max) map.delete(map.keys().next().value);
}

function expandHome(p) {
  if (typeof p !== "string") return "";
  const trimmed = p.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function dbPath() {
  if (process.env.OPENCODE_DB_PATH) return process.env.OPENCODE_DB_PATH;
  const cfg = configDir();
  const liveCfg = path.resolve(path.join(os.homedir(), ".config", "opencode"));
  if (process.env.OPENCODE_CONFIG_DIR && cfg !== liveCfg) {
    const isolated = path.join(cfg, "state", "opencode.db");
    if (fs.existsSync(isolated)) return isolated;
  }
  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local/share");
  return path.join(dataHome, "opencode/opencode.db");
}

function querySessionDirFromDb(sessionID) {
  if (!sessionID) return "";
  const file = dbPath();
  if (!file || !fs.existsSync(file)) return "";
  try {
    const { Database } = require("bun:sqlite");
    const db = new Database(file, { readonly: true });
    try {
      const dir = db.query("SELECT directory FROM session_v2 WHERE id = ?").get(sessionID)?.directory;
      return typeof dir === "string" && dir.trim() ? dir.trim() : "";
    } finally {
      db.close();
    }
  } catch {
    try {
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        const dir = db.prepare("SELECT directory FROM session_v2 WHERE id = ?").get(sessionID)?.directory;
        return typeof dir === "string" && dir.trim() ? dir.trim() : "";
      } finally {
        db.close();
      }
    } catch {
      return "";
    }
  }
}

export function setSessionDirectory(sessionID, directory) {
  if (!sessionID) return;
  const clean = expandHome(typeof directory === "string" ? directory : "");
  if (!clean) {
    sessionDirs.delete(String(sessionID));
    return;
  }
  capMap(sessionDirs, String(sessionID), path.resolve(clean));
}

export function getSessionDirectory(sessionID) {
  if (!sessionID) return "";
  const sid = String(sessionID);
  const cached = sessionDirs.get(sid);
  if (cached) return cached;
  const fromDb = querySessionDirFromDb(sid);
  if (fromDb) {
    const resolved = path.resolve(expandHome(fromDb));
    capMap(sessionDirs, sid, resolved);
    return resolved;
  }
  return "";
}

export function clearSessionDirectories() {
  sessionDirs.clear();
}

export function resolveSessionDirectory({ input = {}, toolCtx = {}, fallbackDir = "" } = {}) {
  const candidates = [
    input?.workdir,
    input?.cwd,
    toolCtx?.workdir,
    toolCtx?.cwd,
    toolCtx?.directory,
    toolCtx?.location?.directory,
  ];
  for (const c of candidates) {
    const expanded = expandHome(typeof c === "string" ? c : "");
    if (expanded) return path.resolve(expanded);
  }
  const sid = toolCtx?.sessionID ?? input?.sessionID;
  if (sid) {
    const dir = getSessionDirectory(sid);
    if (dir) return dir;
  }
  const pluginLoc = expandHome(
    typeof (toolCtx?._pluginCtx?.location?.directory ?? fallbackDir) === "string"
      ? (toolCtx?._pluginCtx?.location?.directory ?? fallbackDir)
      : ""
  );
  if (pluginLoc) return path.resolve(pluginLoc);
  return process.cwd();
}

async function resolveSessionDirectoryAsync({ input = {}, toolCtx = {} } = {}) {
  const explicitCandidates = [
    input?.workdir,
    input?.cwd,
    toolCtx?.workdir,
    toolCtx?.cwd,
    toolCtx?.directory,
    toolCtx?.location?.directory,
  ];
  for (const c of explicitCandidates) {
    const expanded = expandHome(typeof c === "string" ? c : "");
    if (expanded) return path.resolve(expanded);
  }
  const sid = toolCtx?.sessionID ?? input?.sessionID;
  if (sid) {
    const syncDir = getSessionDirectory(sid);
    if (syncDir) return syncDir;
    const sessionGet = toolCtx?._pluginCtx?.session?.get;
    if (typeof sessionGet === "function") {
      try {
        const info = await sessionGet({ sessionID: String(sid) });
        const remoteDir = expandHome(info?.location?.directory ?? info?.directory ?? "");
        if (remoteDir) {
          const resolved = path.resolve(remoteDir);
          setSessionDirectory(sid, resolved);
          return resolved;
        }
      } catch {}
    }
  }
  const pluginLoc = expandHome(
    typeof toolCtx?._pluginCtx?.location?.directory === "string"
      ? toolCtx._pluginCtx.location.directory
      : ""
  );
  if (pluginLoc) return path.resolve(pluginLoc);
  return process.cwd();
}

export function resolveToolPath(rawPath, baseDir) {
  const expanded = expandHome(rawPath);
  if (!expanded) return "";
  if (path.isAbsolute(expanded)) return path.normalize(expanded);
  return path.resolve(baseDir || process.cwd(), expanded);
}

/**
 * Deterministic, fast 2-character content hash for a single line.
 * Normalizes trailing `\r` so CRLF and LF produce identical anchors.
 */
export function hashLine(text) {
  const normalized = String(text ?? "").replace(/\r$/, "");
  let h = 0x811c9dc5; // FNV-1a 32-bit offset basis
  for (let i = 0; i < normalized.length; i++) {
    h ^= normalized.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // Murmur3 fmix32 avalanche so 1-char changes diffuse uniformly across both characters.
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  h >>>= 0;
  return HASH_ALPHABET[(h >>> 5) & 31] + HASH_ALPHABET[h & 31];
}

/** Split file content into lines while preserving UTF-8 BOM, EOL style, and trailing newline metadata. */
export function splitLines(content) {
  const rawStr = String(content ?? "");
  const hasBom = rawStr.startsWith("\uFEFF");
  const str = hasBom ? rawStr.slice(1) : rawStr;
  if (str.length === 0) return { lines: [], hasTrailingNewline: false, eol: "\n", hasBom };

  let crlfCount = 0;
  let lfOnlyCount = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] === "\n") {
      if (i > 0 && str[i - 1] === "\r") crlfCount++;
      else lfOnlyCount++;
    }
  }
  const eol = crlfCount > 0 && crlfCount >= lfOnlyCount ? "\r\n" : "\n";
  const hasTrailingNewline = str.endsWith("\n");
  const raw = hasTrailingNewline ? str.slice(0, str.endsWith("\r\n") ? -2 : -1) : str;
  return { lines: raw.split(/\r?\n/), hasTrailingNewline, eol, hasBom };
}

function joinLines(lines, { hasTrailingNewline, eol, hasBom = false }) {
  const prefix = hasBom ? "\uFEFF" : "";
  if (!lines.length) return prefix;
  return prefix + lines.join(eol) + (hasTrailingNewline ? eol : "");
}

/**
 * Format text (or a line range of text) as `<lineNum>#<hash>|<content>`.
 * Line numbers are 1-based inclusive.
 */
export function formatHashlined(content, { startLine = 1, endLine = null, maxLines = DEFAULT_READ_MAX_LINES } = {}) {
  const { lines } = splitLines(content);
  const total = lines.length;
  if (total === 0) return "";
  const start = Math.max(1, Math.floor(Number(startLine) || 1));
  if (start > total) return "";
  const cap = Math.max(1, Math.floor(Number(maxLines) || DEFAULT_READ_MAX_LINES));
  const requestedEnd = endLine == null ? total : Math.floor(Number(endLine) || total);
  const end = Math.min(total, requestedEnd, start + cap - 1);
  if (end < start) return "";
  const out = [];
  for (let i = start; i <= end; i++) {
    const line = lines[i - 1];
    out.push(`${i}#${hashLine(line)}|${line}`);
  }
  return out.join("\n");
}

function formatFreshHint(lines, targetLine, radius = 2) {
  if (!lines.length) return "(file is empty)";
  const clamped = Math.max(1, Math.min(lines.length, targetLine));
  const start = Math.max(1, clamped - radius);
  const end = Math.min(lines.length, clamped + radius);
  const out = [];
  for (let i = start; i <= end; i++) {
    const marker = i === clamped ? ">" : " ";
    out.push(`${marker} ${i}#${hashLine(lines[i - 1])}|${lines[i - 1]}`);
  }
  return out.join("\n");
}

/**
 * Parse and verify an anchor (`"42#VK"`) against a 0-indexed `lines` array.
 * Returns `{ ok: true, lineNum, hash }` or `{ ok: false, error, lineNum?, expectedHash?, actualHash?, hint? }`.
 */
export function verifyAnchor(lines, anchor) {
  const raw = String(anchor ?? "").trim().toUpperCase();
  const m = ANCHOR_RE.exec(raw);
  if (!m) {
    return {
      ok: false,
      error: `Invalid anchor "${anchor}". Expected "<lineNum>#<2-char-hash>" (e.g. "42#VK").`,
    };
  }
  const lineNum = Number(m[1]);
  const expectedHash = m[2];
  if (!Number.isSafeInteger(lineNum) || lineNum < 1 || lineNum > lines.length) {
    return {
      ok: false,
      lineNum,
      expectedHash,
      actualHash: null,
      error: `Anchor "${raw}" is out of range (file has ${lines.length} line(s)).`,
      hint: formatFreshHint(lines, lineNum),
    };
  }
  const actualHash = hashLine(lines[lineNum - 1]);
  if (actualHash !== expectedHash) {
    return {
      ok: false,
      lineNum,
      expectedHash,
      actualHash,
      error: `Stale anchor "${raw}": line ${lineNum} now hashes to "${actualHash}".`,
      hint: formatFreshHint(lines, lineNum),
    };
  }
  return { ok: true, lineNum, hash: actualHash };
}

function splitReplacementContent(value) {
  const str = String(value ?? "");
  if (str === "") return [""];
  // Preserve exact lines so intentional blank lines are never silently dropped,
  // normalizing CRLF to plain lines since joinLines restores file EOL.
  return str.replace(/\r\n/g, "\n").split("\n");
}

/**
 * Apply an array of hash-anchored edits atomically in memory.
 * Optimistic concurrency: verifies EVERY anchor before mutating anything.
 * Applies edits bottom-up so line shifts never corrupt earlier anchors.
 */
export function applyHashlineEdits(content, edits) {
  if (!Array.isArray(edits) || edits.length === 0) {
    return {
      ok: false,
      content: String(content ?? ""),
      errors: [{ index: -1, error: "edits must be a non-empty array." }],
    };
  }

  const parsed = splitLines(content);
  const { lines } = parsed;
  const errors = [];
  const validated = [];

  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i];
    if (!edit || typeof edit !== "object") {
      errors.push({ index: i, error: `Edit #${i} must be an object.` });
      continue;
    }
    const op = String(edit.op ?? edit.operation ?? "").trim();
    if (!VALID_OPS.has(op)) {
      errors.push({
        index: i,
        error: `Edit #${i}: unsupported op "${op}". Expected one of: ${[...VALID_OPS].join(", ")}.`,
      });
      continue;
    }

    // Special case: empty-file sentinel anchor "0#00"
    if (String(edit.anchor ?? "").trim() === "0#00") {
      if (op !== "insert_after") {
        errors.push({
          index: i,
          error: `Edit #${i} (${op}): anchor "0#00" is only valid with op "insert_after" on an empty file.`,
        });
        continue;
      }
      if (lines.length > 0) {
        errors.push({
          index: i,
          lineNum: 1,
          expectedHash: "00",
          actualHash: hashLine(lines[0]),
          error: `Stale anchor "0#00": file is not empty (${lines.length} line(s)).`,
          hint: formatFreshHint(lines, 1),
        });
        continue;
      }
      if (typeof edit.content !== "string") {
        errors.push({ index: i, error: `Edit #${i} (${op}): content must be a string.` });
        continue;
      }
      validated.push({
        index: i,
        op,
        startLine: 0,
        endLine: 0,
        sortKey: 0.5,
        newLines: splitReplacementContent(edit.content),
      });
      continue;
    }

    const startCheck = verifyAnchor(lines, edit.anchor);
    if (!startCheck.ok) {
      errors.push({ index: i, ...startCheck });
      continue;
    }

    if (op === "replace_line") {
      if (typeof edit.content !== "string") {
        errors.push({ index: i, error: `Edit #${i} (replace_line): content must be a string.` });
        continue;
      }
      validated.push({
        index: i,
        op,
        startLine: startCheck.lineNum,
        endLine: startCheck.lineNum,
        sortKey: startCheck.lineNum,
        newLines: splitReplacementContent(edit.content),
      });
    } else if (op === "insert_after") {
      if (typeof edit.content !== "string") {
        errors.push({ index: i, error: `Edit #${i} (insert_after): content must be a string.` });
        continue;
      }
      validated.push({
        index: i,
        op,
        startLine: startCheck.lineNum,
        endLine: startCheck.lineNum,
        // Placed at lineNum + 0.5 so bottom-up ordering applies insert_after before any edit on lineNum itself.
        sortKey: startCheck.lineNum + 0.5,
        newLines: splitReplacementContent(edit.content),
      });
    } else if (op === "replace_range") {
      if (typeof edit.content !== "string") {
        errors.push({ index: i, error: `Edit #${i} (replace_range): content must be a string.` });
        continue;
      }
      if (edit.end_anchor == null || String(edit.end_anchor).trim() === "") {
        errors.push({ index: i, error: `Edit #${i} (replace_range): end_anchor is required.` });
        continue;
      }
      const endCheck = verifyAnchor(lines, edit.end_anchor);
      if (!endCheck.ok) {
        errors.push({ index: i, ...endCheck });
        continue;
      }
      if (endCheck.lineNum < startCheck.lineNum) {
        errors.push({
          index: i,
          error: `Edit #${i} (replace_range): end_anchor line ${endCheck.lineNum} is before start anchor line ${startCheck.lineNum}.`,
        });
        continue;
      }
      validated.push({
        index: i,
        op,
        startLine: startCheck.lineNum,
        endLine: endCheck.lineNum,
        sortKey: startCheck.lineNum,
        newLines: splitReplacementContent(edit.content),
      });
    } else if (op === "delete_range") {
      let endLineNum = startCheck.lineNum;
      if (edit.end_anchor != null && String(edit.end_anchor).trim() !== "") {
        const endCheck = verifyAnchor(lines, edit.end_anchor);
        if (!endCheck.ok) {
          errors.push({ index: i, ...endCheck });
          continue;
        }
        if (endCheck.lineNum < startCheck.lineNum) {
          errors.push({
            index: i,
            error: `Edit #${i} (delete_range): end_anchor line ${endCheck.lineNum} is before start anchor line ${startCheck.lineNum}.`,
          });
          continue;
        }
        endLineNum = endCheck.lineNum;
      }
      validated.push({
        index: i,
        op,
        startLine: startCheck.lineNum,
        endLine: endLineNum,
        sortKey: startCheck.lineNum,
        newLines: [],
      });
    }
  }

  if (errors.length > 0) {
    return { ok: false, content: String(content ?? ""), errors };
  }

  // Detect overlapping mutating ranges before applying anything.
  const mutating = validated
    .filter((e) => e.op !== "insert_after")
    .sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
  for (let i = 1; i < mutating.length; i++) {
    if (mutating[i].startLine <= mutating[i - 1].endLine) {
      return {
        ok: false,
        content: String(content ?? ""),
        errors: [
          {
            index: mutating[i].index,
            error: `Overlapping edits: edit #${mutating[i - 1].index} (lines ${mutating[i - 1].startLine}-${mutating[i - 1].endLine}) overlaps edit #${mutating[i].index} (lines ${mutating[i].startLine}-${mutating[i].endLine}).`,
          },
        ],
      };
    }
  }

  // Reject insert_after whose anchor falls inside a delete_range or replace_range in the same batch.
  const ranges = mutating.filter((e) => e.op === "delete_range" || e.op === "replace_range");
  const inserts = validated.filter((e) => e.op === "insert_after");
  for (const ins of inserts) {
    for (const rng of ranges) {
      if (ins.startLine >= rng.startLine && ins.startLine <= rng.endLine) {
        return {
          ok: false,
          content: String(content ?? ""),
          errors: [
            {
              index: ins.index,
              error: `Overlapping edits: insert_after edit #${ins.index} (anchor line ${ins.startLine}) falls inside ${rng.op} edit #${rng.index} (lines ${rng.startLine}-${rng.endLine}).`,
            },
          ],
        };
      }
    }
  }

  // Sort bottom-up (descending sortKey; stable tie-break by original index descending for multiple insert_after on same line).
  const ordered = [...validated].sort((a, b) => b.sortKey - a.sortKey || b.index - a.index);
  const nextLines = [...lines];

  for (const e of ordered) {
    if (e.op === "insert_after") {
      nextLines.splice(e.startLine, 0, ...e.newLines);
    } else if (e.op === "replace_line" || e.op === "replace_range") {
      nextLines.splice(e.startLine - 1, e.endLine - e.startLine + 1, ...e.newLines);
    } else if (e.op === "delete_range") {
      nextLines.splice(e.startLine - 1, e.endLine - e.startLine + 1);
    }
  }

  const hasTrailingNewline = lines.length === 0 ? true : parsed.hasTrailingNewline;
  const nextContent = joinLines(nextLines, {
    hasTrailingNewline,
    eol: parsed.eol,
    hasBom: parsed.hasBom,
  });
  return {
    ok: true,
    content: nextContent,
    applied: ordered.length,
    lineCount: nextLines.length,
  };
}

/**
 * Follow symlinks (including dangling symlinks!) so atomic rename updates the
 * target file rather than replacing a symlink with a regular file.
 */
function resolveSymlinkChain(filePath, maxHops = 40) {
  let cur = path.resolve(filePath);
  for (let hop = 0; hop < maxHops; hop++) {
    let lst;
    try {
      lst = fs.lstatSync(cur);
    } catch (err) {
      if (err?.code === "ENOENT") {
        // Parent directory itself might contain symlinks; canonicalize parent if it exists.
        const parent = path.dirname(cur);
        if (parent !== cur && fs.existsSync(parent)) {
          return path.join(fs.realpathSync(parent), path.basename(cur));
        }
        return cur;
      }
      throw err;
    }
    if (!lst.isSymbolicLink()) {
      try {
        return fs.realpathSync(cur);
      } catch {
        return cur;
      }
    }
    const linkTarget = fs.readlinkSync(cur);
    cur = path.resolve(path.dirname(cur), linkTarget);
  }
  const loopErr = new Error(`ELOOP: too many symbolic links encountered, open '${filePath}'`);
  loopErr.code = "ELOOP";
  throw loopErr;
}

/** Write file atomically via temp file in same directory + fsync + chmod + rename. */
export function writeFileAtomic(filePath, content) {
  const target = resolveSymlinkChain(filePath);
  let st = null;
  try {
    st = fs.statSync(target);
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  if (st) {
    if (st.isDirectory()) {
      const dirErr = new Error(`EISDIR: illegal operation on a directory, open '${target}'`);
      dirErr.code = "EISDIR";
      throw dirErr;
    }
    fs.accessSync(target, fs.constants.W_OK);
  }
  const dir = path.dirname(target);
  const base = path.basename(target);
  const tmpPath = path.join(
    dir,
    `.${base}.hashline-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`
  );
  const mode = st ? st.mode & 0o7777 : undefined;
  let fd = null;
  try {
    fd = fs.openSync(tmpPath, "wx", mode !== undefined ? mode & 0o777 : 0o666);
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    if (mode !== undefined) {
      fs.chmodSync(tmpPath, mode);
    }
    if (st && typeof process.getuid === "function" && process.getuid() === 0) {
      try {
        fs.chownSync(tmpPath, st.uid, st.gid);
      } catch {}
    }
    fs.renameSync(tmpPath, target);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

function formatEditErrors(filePath, errors) {
  const parts = [`hashline_edit aborted with ZERO changes to ${filePath}:`];
  for (const err of errors) {
    parts.push(`- ${err.error}`);
    if (err.hint) {
      parts.push(`  Current lines with fresh hashes:\n${err.hint.split("\n").map((l) => `  ${l}`).join("\n")}`);
    }
  }
  parts.push("Re-anchor your edits using the fresh hashes above and retry.");
  return parts.join("\n");
}

// Read-only Python wrapper for MIT RLM-style programmatic analysis.
// Blocks file-write modes, destructive stdlib fs mutations, FFI (`ctypes`), low-level
// `_posixsubprocess`, writable `mmap`, non-readonly `sqlite3.connect`, signal tampering,
// and process spawning at both Python API level and CPython C-runtime level (`sys.addaudithook`).
const RLM_PYTHON_WRAPPER = `
def _zenith_bootstrap():
    import builtins, io, os, pathlib, shutil, signal, sys, urllib.parse

    _orig_open = builtins.open
    _WRITE_CHARS = set("wax+")
    _WRITE_BYTES = set(b"wax+")

    def _has_write_mode(mode):
        if isinstance(mode, bytes):
            return any(b in _WRITE_BYTES for b in mode)
        if isinstance(mode, str):
            return any(ch in _WRITE_CHARS for ch in mode)
        return any(ch in _WRITE_CHARS for ch in str(mode))

    def _ro_open(file, mode="r", *args, **kwargs):
        if _has_write_mode(mode):
            raise PermissionError(f"rlm_analyze is read-only: open({file!r}, mode={mode!r}) is blocked")
        return _orig_open(file, mode, *args, **kwargs)

    def _blocked(name):
        def _fn(*args, **kwargs):
            raise PermissionError(f"rlm_analyze is read-only: {name}() is blocked")
        return _fn

    builtins.open = _ro_open
    io.open = _ro_open

    try:
        import _posixsubprocess
        if hasattr(_posixsubprocess, "fork_exec"):
            _posixsubprocess.fork_exec = _blocked("_posixsubprocess.fork_exec")
    except Exception:
        pass

    try:
        import _winapi
        if hasattr(_winapi, "CreateProcess"):
            _winapi.CreateProcess = _blocked("_winapi.CreateProcess")
    except Exception:
        pass

    for _attr in (
        "remove", "unlink", "rmdir", "removedirs", "rename", "renames", "replace",
        "mkdir", "makedirs", "truncate", "ftruncate", "chmod", "fchmod", "lchmod",
        "chown", "fchown", "lchown", "chflags", "lchflags", "utime",
        "symlink", "link", "mkfifo", "mknod", "setxattr", "removexattr",
        "kill", "killpg", "startfile", "system", "popen",
        "spawnl", "spawnle", "spawnlp", "spawnlpe", "spawnv", "spawnve", "spawnvp", "spawnvpe",
        "posix_spawn", "posix_spawnp",
        "execl", "execle", "execlp", "execlpe", "execv", "execve", "execvp", "execvpe",
        "fork", "forkpty",
    ):
        if hasattr(os, _attr):
            setattr(os, _attr, _blocked(f"os.{_attr}"))

    for _attr in (
        "rmtree", "move", "copy", "copy2", "copyfile", "copymode",
        "copystat", "copytree", "chown", "make_archive", "unpack_archive",
    ):
        if hasattr(shutil, _attr):
            setattr(shutil, _attr, _blocked(f"shutil.{_attr}"))

    for _attr in (
        "write_text", "write_bytes", "unlink", "rmdir", "mkdir", "rename",
        "replace", "touch", "chmod", "lchmod", "symlink_to", "hardlink_to", "link_to",
    ):
        if hasattr(pathlib.Path, _attr):
            setattr(pathlib.Path, _attr, _blocked(f"Path.{_attr}"))

    for _attr in ("signal", "pthread_kill", "raise_signal", "setitimer"):
        if hasattr(signal, _attr):
            setattr(signal, _attr, _blocked(f"signal.{_attr}"))

    _sqlite_approved = []

    def _validate_sqlite_ro(database, args, kwargs):
        if database == ":memory:":
            return ":memory:"
        try:
            db_raw = os.fspath(database)
        except TypeError:
            raise PermissionError("rlm_analyze is read-only: sqlite3.connect requires ':memory:' or 'file:...?mode=ro' with uri=True")
        if isinstance(db_raw, bytes):
            try:
                db_str = db_raw.decode("utf-8", "strict")
            except UnicodeDecodeError:
                raise PermissionError("rlm_analyze is read-only: invalid sqlite3 URI encoding")
        elif isinstance(db_raw, str):
            db_str = db_raw
        else:
            raise PermissionError("rlm_analyze is read-only: invalid sqlite3 database target")
        if chr(0) in db_str or not db_str.startswith("file:"):
            raise PermissionError("rlm_analyze is read-only: sqlite3.connect requires ':memory:' or 'file:...?mode=ro' with uri=True")
        uri_flag = kwargs["uri"] if "uri" in kwargs else (args[6] if len(args) > 6 else False)
        if uri_flag is not True:
            raise PermissionError("rlm_analyze is read-only: sqlite3.connect on 'file:' URIs requires uri=True")
        qs = urllib.parse.parse_qs(urllib.parse.urlsplit(db_str).query)
        if qs.get("mode") != ["ro"]:
            raise PermissionError("rlm_analyze is read-only: sqlite3.connect requires mode=ro")
        return db_str

    try:
        import sqlite3
        import _sqlite3
        _orig_sqlite_connect = _sqlite3.connect
        _orig_sqlite_Connection = _sqlite3.Connection

        def _ro_sqlite_connect(database, *args, **kwargs):
            approved = _validate_sqlite_ro(database, args, kwargs)
            _sqlite_approved.append(approved)
            try:
                return _orig_sqlite_connect(database, *args, **kwargs)
            finally:
                _sqlite_approved.pop()

        class _RoSqliteConnection(_orig_sqlite_Connection):
            def __init__(self, database, *args, **kwargs):
                approved = _validate_sqlite_ro(database, args, kwargs)
                _sqlite_approved.append(approved)
                try:
                    super().__init__(database, *args, **kwargs)
                finally:
                    _sqlite_approved.pop()

        sqlite3.connect = _ro_sqlite_connect
        _sqlite3.connect = _ro_sqlite_connect
        sqlite3.Connection = _RoSqliteConnection
        _sqlite3.Connection = _RoSqliteConnection
    except Exception:
        pass

    _BLOCKED_AUDIT_EVENTS = frozenset({
        "subprocess.Popen",
        "os.system",
        "os.popen",
        "os.posix_spawn",
        "os.spawn",
        "os.exec",
        "os.fork",
        "os.forkpty",
        "os.startfile",
        "os.kill",
        "os.killpg",
        "pty.fork",
        "pty.spawn",
        "os.remove",
        "os.unlink",
        "os.rename",
        "os.replace",
        "os.mkdir",
        "os.rmdir",
        "os.chmod",
        "os.chown",
        "os.lchown",
        "os.chflags",
        "os.truncate",
        "os.utime",
        "os.symlink",
        "os.link",
        "os.mkfifo",
        "os.mknod",
        "os.setxattr",
        "os.removexattr",
        "shutil.rmtree",
        "shutil.move",
        "shutil.copyfile",
        "shutil.copymode",
        "shutil.copystat",
        "shutil.copytree",
        "shutil.chown",
        "shutil.make_archive",
        "shutil.unpack_archive",
        "fcntl.fcntl",
        "fcntl.ioctl",
        "fcntl.flock",
        "fcntl.lockf",
        "webbrowser.open",
    })
    _BLOCKED_PREFIXES = ("winreg.", "ctypes.", "_winapi.CreateProcess", "ftplib.", "smtplib.")
    _OS_WRITE_MASK = (
        getattr(os, "O_WRONLY", 0)
        | getattr(os, "O_RDWR", 0)
        | getattr(os, "O_CREAT", 0)
        | getattr(os, "O_APPEND", 0)
        | getattr(os, "O_TRUNC", 0)
        | getattr(os, "O_TMPFILE", 0)
        | getattr(os, "O_EXCL", 0)
    )
    _O_ACCMODE = getattr(os, "O_ACCMODE", 3)
    _O_RDONLY = getattr(os, "O_RDONLY", 0)

    def _sqlite_ro_ok(db_arg):
        if db_arg == ":memory:":
            return True
        if _sqlite_approved and _sqlite_approved[-1] == db_arg:
            return True
        return False

    def _zenith_audit(event, args):
        if event in _BLOCKED_AUDIT_EVENTS or event.startswith(_BLOCKED_PREFIXES):
            raise PermissionError(f"rlm_analyze is read-only: {event} is blocked")
        if event == "open":
            mode = args[1] if len(args) > 1 else None
            flags = args[2] if len(args) > 2 else None
            if mode is not None and _has_write_mode(mode):
                raise PermissionError("rlm_analyze is read-only: write open mode is blocked")
            if isinstance(flags, int) and ((flags & _OS_WRITE_MASK) or ((flags & _O_ACCMODE) != _O_RDONLY)):
                raise PermissionError("rlm_analyze is read-only: write open flags are blocked")
        elif event == "sqlite3.connect":
            db_arg = args[0] if len(args) > 0 else None
            if not _sqlite_ro_ok(db_arg):
                raise PermissionError("rlm_analyze is read-only: sqlite3.connect requires ':memory:' or 'file:...?mode=ro' with uri=True")
        elif event == "mmap.__new__":
            fileno = args[0] if len(args) > 0 else -1
            access = args[2] if len(args) > 2 else 0
            # ACCESS_READ == 1, ACCESS_COPY == 3; reject file-backed writable shared mappings
            if fileno != -1 and access not in (1, 3):
                raise PermissionError("rlm_analyze is read-only: writable mmap is blocked")

    target = os.environ.get("RLM_TARGET_PATH", "")
    code = os.environ.get("RLM_CODE", "")
    compiled = compile(code, "<rlm_analyze>", "exec")
    sys.addaudithook(_zenith_audit)
    return compiled, target

_compiled, TARGET_PATH = _zenith_bootstrap()
del _zenith_bootstrap
exec(_compiled, {"__name__": "__main__", "TARGET_PATH": TARGET_PATH})
`;

let cachedPythonCmd = null;

/**
 * Resolve a working Python 3 command across Linux, macOS, and Windows
 * (skipping broken Windows Store `WindowsApps` stubs).
 */
export function resolvePythonCommand() {
  if (process.env.OPENCODE_PYTHON && process.env.OPENCODE_PYTHON.trim()) {
    return { bin: process.env.OPENCODE_PYTHON.trim(), prefixArgs: [] };
  }
  if (cachedPythonCmd) return cachedPythonCmd;

  const candidates =
    process.platform === "win32"
      ? [
          { bin: "python", prefixArgs: [] },
          { bin: "py", prefixArgs: ["-3"] },
          { bin: "python3", prefixArgs: [] },
        ]
      : [
          { bin: "python3", prefixArgs: [] },
          { bin: "python", prefixArgs: [] },
        ];

  for (const cand of candidates) {
    try {
      const probe = spawnSync(cand.bin, [...cand.prefixArgs, "-c", "import sys; raise SystemExit(0 if sys.version_info[0] >= 3 else 1)"], {
        timeout: 2000,
        stdio: "ignore",
        windowsHide: true,
      });
      if (!probe.error && probe.status === 0) {
        cachedPythonCmd = cand;
        return cand;
      }
    } catch {}
  }

  return process.platform === "win32"
    ? { bin: "python", prefixArgs: [] }
    : { bin: "python3", prefixArgs: [] };
}

/**
 * Slice a UTF-8 Buffer to at most `maxBytes` without leaving a trailing incomplete
 * multi-byte sequence (which `.toString("utf8")` would expand into a 3-byte U+FFFD).
 */
function sliceUtf8Buffer(buf, maxBytes) {
  if (maxBytes <= 0 || buf.length === 0) return Buffer.alloc(0);
  if (buf.length <= maxBytes) return buf;
  let end = maxBytes;
  // Walk back over UTF-8 continuation bytes (10xxxxxx = 0x80..0xBF), up to 3 bytes
  let cont = 0;
  while (end > 0 && cont < 3 && (buf[end - 1] & 0xc0) === 0x80) {
    end--;
    cont++;
  }
  if (end > 0) {
    const lead = buf[end - 1];
    let seqLen = 1;
    if ((lead & 0x80) === 0x00) seqLen = 1;
    else if ((lead & 0xe0) === 0xc0) seqLen = 2;
    else if ((lead & 0xf0) === 0xe0) seqLen = 3;
    else if ((lead & 0xf8) === 0xf0) seqLen = 4;
    else seqLen = 0; // orphan continuation byte
    if (seqLen === 0 || cont + 1 < seqLen) {
      end--;
    } else {
      end += cont;
    }
  }
  return buf.subarray(0, Math.max(0, end));
}

/**
 * Run a read-only Python 3 analysis snippet inside a bounded subprocess.
 * Hard-caps timeout at 15s and captured output at 12KB.
 */
export function runRlmAnalyze({
  code,
  targetPath = "",
  workdir = "",
  cwd: explicitCwd = "",
  sessionID = "",
  timeoutMs = DEFAULT_RLM_TIMEOUT_MS,
  maxOutputBytes = DEFAULT_RLM_MAX_OUTPUT_BYTES,
} = {}) {
  return new Promise((resolve) => {
    const snippet = String(code ?? "");
    if (!snippet.trim()) {
      resolve({ ok: false, exitCode: 1, timedOut: false, truncated: false, output: "Error: code must be a non-empty Python snippet." });
      return;
    }

    const effectiveTimeout = Math.max(100, Math.min(MAX_RLM_TIMEOUT_MS, Math.floor(Number(timeoutMs) || DEFAULT_RLM_TIMEOUT_MS)));
    const effectiveCap = Math.max(256, Math.min(MAX_RLM_MAX_OUTPUT_BYTES, Math.floor(Number(maxOutputBytes) || DEFAULT_RLM_MAX_OUTPUT_BYTES)));

    const baseDir = resolveSessionDirectory({
      input: { workdir, cwd: explicitCwd, sessionID },
    });
    const rawTarget = typeof targetPath === "string" ? targetPath.trim() : "";
    const resolvedTarget = rawTarget ? resolveToolPath(rawTarget, baseDir) : "";
    let spawnCwd = process.cwd();
    if (resolvedTarget) {
      try {
        const st = fs.statSync(resolvedTarget);
        spawnCwd = st.isDirectory() ? resolvedTarget : path.dirname(resolvedTarget);
      } catch {
        resolve({ ok: false, exitCode: 1, timedOut: false, truncated: false, output: `Error: target_path does not exist: ${resolvedTarget}` });
        return;
      }
    } else if (baseDir) {
      try {
        if (fs.statSync(baseDir).isDirectory()) spawnCwd = baseDir;
      } catch {}
    }

    const py = resolvePythonCommand();
    const child = spawn(py.bin, [...py.prefixArgs, "-u", "-c", RLM_PYTHON_WRAPPER], {
      cwd: spawnCwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONDONTWRITEBYTECODE: "1",
        PYTHONIOENCODING: "utf-8",
        RLM_TARGET_PATH: resolvedTarget,
        RLM_CODE: snippet,
      },
    });

    const chunks = [];
    let keptBytes = 0;
    let totalSeenBytes = 0;
    let truncated = false;
    let floodKilled = false;
    let timedOut = false;
    let settled = false;
    let forceKillTimer = null;
    let hardSettleTimer = null;

    const finish = (exitCode, errMsg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      if (hardSettleTimer) clearTimeout(hardSettleTimer);

      const rawBuf = sliceUtf8Buffer(Buffer.concat(chunks), effectiveCap);
      let out = rawBuf.toString("utf8");
      if (errMsg) {
        out = out ? `${out}\n${errMsg}` : errMsg;
      }
      const notes = [];
      if (timedOut) notes.push(`[rlm_analyze] Timed out after ${effectiveTimeout}ms.`);
      if (truncated) notes.push(`[rlm_analyze] Output truncated at ${effectiveCap} bytes (saw ${totalSeenBytes} bytes).`);
      if (notes.length) {
        const suffix = "\n" + notes.join("\n");
        const suffixBytes = Buffer.byteLength(suffix, "utf8");
        const outBuf = Buffer.from(out, "utf8");
        if (outBuf.length + suffixBytes > effectiveCap) {
          const allowed = Math.max(0, effectiveCap - suffixBytes);
          out = sliceUtf8Buffer(outBuf, allowed).toString("utf8");
        }
        out += suffix;
      }
      const ok = !timedOut && exitCode === 0 && !errMsg;
      resolve({
        ok,
        exitCode: exitCode ?? (timedOut ? 124 : 1),
        timedOut,
        truncated,
        output: out,
      });
    };

    const killChild = () => {
      try { child.kill("SIGTERM"); } catch {}
      if (!forceKillTimer) {
        forceKillTimer = setTimeout(() => {
          try { child.kill("SIGKILL"); } catch {}
          try { child.stdout?.destroy(); } catch {}
          try { child.stderr?.destroy(); } catch {}
          hardSettleTimer = setTimeout(() => finish(timedOut ? 124 : 1, null), 100);
          hardSettleTimer.unref?.();
        }, 200);
        forceKillTimer.unref?.();
      }
    };

    const onChunk = (buf) => {
      totalSeenBytes += buf.length;
      if (keptBytes < effectiveCap) {
        const remaining = effectiveCap - keptBytes;
        if (buf.length <= remaining) {
          chunks.push(buf);
          keptBytes += buf.length;
        } else {
          chunks.push(buf.subarray(0, remaining));
          keptBytes += remaining;
          truncated = true;
        }
      } else {
        truncated = true;
      }
      if (totalSeenBytes >= RLM_FLOOD_KILL_BYTES && !floodKilled) {
        floodKilled = true;
        killChild();
      }
    };

    child.stdout.on("data", onChunk);
    child.stderr.on("data", onChunk);

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, effectiveTimeout);

    child.on("error", (err) => finish(1, `Failed to spawn ${py.bin}: ${err.message}`));
    child.on("close", (code) => finish(code, null));
  });
}

// ------------------------------------------------------------------ OpenCode v2 tool handlers

export async function handleHashlineRead(input = {}, toolCtx = {}) {
  const rawInputPath = input?.file_path ?? input?.path;
  if (typeof rawInputPath !== "string" || !rawInputPath.trim()) {
    return { content: "Error: file_path is required." };
  }
  const baseDir = await resolveSessionDirectoryAsync({ input, toolCtx });
  const filePath = resolveToolPath(rawInputPath, baseDir);
  if (!filePath) {
    return { content: "Error: file_path is required." };
  }
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    return { content: `Error reading ${filePath}: ${err.message}` };
  }
  const { lines } = splitLines(raw);
  const total = lines.length;
  const startLine = Math.max(1, Math.floor(Number(input.start_line) || 1));
  const maxLines = Math.max(1, Math.min(1000, Math.floor(Number(input.max_lines) || DEFAULT_READ_MAX_LINES)));
  const requestedEnd = input.end_line == null ? total : Math.floor(Number(input.end_line) || total);
  const effectiveEnd = Math.min(total, requestedEnd, startLine + maxLines - 1);

  if (total === 0) {
    return { content: `${filePath} (0 lines; empty file — use insert_after with anchor "0#00" to add lines)` };
  }
  if (startLine > total) {
    return { content: `${filePath}: start_line ${startLine} exceeds file length (${total} lines).` };
  }

  const body = formatHashlined(raw, { startLine, endLine: effectiveEnd, maxLines });
  const truncated = effectiveEnd < Math.min(total, requestedEnd);
  const header = `${filePath} (lines ${startLine}-${effectiveEnd} of ${total}${truncated ? `, capped at ${maxLines} lines` : ""})`;
  return { content: `${header}\n${body}` };
}

export async function handleHashlineEdit(input = {}, toolCtx = {}) {
  // Defense-in-depth read-only agent enforcement (even if called directly without execute.before)
  const ro = decideReadOnly({
    tool: "hashline_edit",
    sessionID: toolCtx?.sessionID ?? input?.sessionID,
    agent: toolCtx?.agent ?? input?.agent,
    permissions: toolCtx?.permissions,
    input,
  });
  if (ro) {
    return { content: `Error: ${readonlyBlockedMessage(ro.agent, ro.reason)}` };
  }

  const rawInputPath = input?.file_path ?? input?.path;
  if (typeof rawInputPath !== "string" || !rawInputPath.trim()) {
    return { content: "Error: file_path is required." };
  }
  const baseDir = await resolveSessionDirectoryAsync({ input, toolCtx });
  const filePath = resolveToolPath(rawInputPath, baseDir);
  if (!filePath) {
    return { content: "Error: file_path is required." };
  }
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    return { content: `Error reading ${filePath}: ${err.message}` };
  }

  const res = applyHashlineEdits(raw, input.edits);
  if (!res.ok) {
    return { content: formatEditErrors(filePath, res.errors) };
  }

  try {
    writeFileAtomic(filePath, res.content);
  } catch (err) {
    return { content: `Error writing ${filePath}: ${err.message}` };
  }

  return {
    content: `Applied ${res.applied} edit(s) to ${filePath} (now ${res.lineCount} lines).`,
  };
}

export async function handleRlmAnalyze(input = {}, toolCtx = {}) {
  const baseDir = await resolveSessionDirectoryAsync({ input, toolCtx });
  const res = await runRlmAnalyze({
    code: input?.code,
    targetPath: input?.target_path ?? "",
    workdir: baseDir,
    sessionID: toolCtx?.sessionID ?? input?.sessionID ?? "",
    timeoutMs: input?.timeout_ms,
    maxOutputBytes: input?.max_output_bytes,
  });
  if (!res.ok) {
    return { content: `[rlm_analyze exit=${res.exitCode}${res.timedOut ? " timeout" : ""}]\n${res.output}` };
  }
  return { content: res.output || "(no output)" };
}

// ------------------------------------------------------------------ OpenCode v2 plugin export

export const TOOL_DEFINITIONS = [
  {
    name: "hashline_read",
    description:
      "Read a file with deterministic 2-char content hashes on every line (`<lineNum>#<hash>|<content>`). Use these anchors with `hashline_edit` for safe, zero-drift edits.",
    input: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Path to the file to read." },
        start_line: { type: "integer", description: "1-based start line (default 1)." },
        end_line: { type: "integer", description: "1-based inclusive end line (optional)." },
        max_lines: { type: "integer", description: "Maximum lines to return (default 400, max 1000)." },
        workdir: { type: "string", description: "Optional working directory used to resolve relative paths." },
      },
      required: ["file_path"],
      additionalProperties: false,
    },
    execute: handleHashlineRead,
  },
  {
    name: "hashline_edit",
    description:
      "Atomically apply hash-anchored edits (`replace_line`, `replace_range`, `insert_after`, `delete_range`) to a file. Verifies every anchor hash before writing; aborts with zero mutation and fresh hash hints on any mismatch.",
    input: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Path to the file to edit." },
        edits: {
          type: "array",
          description: "List of hash-anchored edits to apply atomically.",
          items: {
            type: "object",
            properties: {
              op: {
                type: "string",
                enum: ["replace_line", "replace_range", "insert_after", "delete_range"],
                description: "Edit operation.",
              },
              anchor: { type: "string", description: 'Start anchor in "<lineNum>#<hash>" format (e.g. "42#VK").' },
              end_anchor: { type: "string", description: 'Inclusive end anchor for replace_range / delete_range (e.g. "48#Q9").' },
              content: { type: "string", description: "Replacement or inserted text (required for replace_line, replace_range, insert_after)." },
            },
            required: ["op", "anchor"],
            additionalProperties: false,
          },
        },
        workdir: { type: "string", description: "Optional working directory used to resolve relative paths." },
      },
      required: ["file_path", "edits"],
      additionalProperties: false,
    },
    execute: handleHashlineEdit,
  },
  {
    name: "rlm_analyze",
    description:
      "Run a read-only Python 3 analysis snippet over large files or directories (multi-MB logs, JSON, CSV, codebases) in a bounded subprocess (15s timeout, 12KB output cap) to keep huge corpora out of the context window. `TARGET_PATH` is available as a global.",
    input: {
      type: "object",
      properties: {
        code: { type: "string", description: "Read-only Python 3 snippet to execute; print the compact summary." },
        target_path: { type: "string", description: "Optional file or directory path exposed as TARGET_PATH and working directory." },
        timeout_ms: { type: "integer", description: "Optional timeout in milliseconds (default/max 15000)." },
        max_output_bytes: { type: "integer", description: "Optional output cap in bytes (default/max 12288)." },
        workdir: { type: "string", description: "Optional working directory used to resolve relative paths." },
      },
      required: ["code"],
      additionalProperties: false,
    },
    execute: handleRlmAnalyze,
  },
];

export default {
  id: "hashline-edit",
  async setup(ctx) {
    if (process.env.OPENCODE_NO_HASHLINE_EDIT === "1") return;

    await ctx?.session?.hook?.("context", (ev) => {
      if (!ev?.sessionID) return;
      if (typeof ev?.agent === "string" && ev.agent.trim()) {
        setSessionAgent(ev.sessionID, ev.agent);
      }
      const dir = ev?.directory ?? ev?.cwd ?? ev?.workdir ?? ev?.location?.directory ?? ctx?.location?.directory;
      if (typeof dir === "string" && dir.trim()) {
        setSessionDirectory(ev.sessionID, dir);
      }
    });

    await ctx?.tool?.hook?.("execute.before", (e) => {
      if (!e?.sessionID) return e;
      if (typeof e?.agent === "string" && e.agent.trim()) {
        setSessionAgent(e.sessionID, e.agent);
      }
      const dir = e?.directory ?? e?.location?.directory ?? ctx?.location?.directory;
      if (typeof dir === "string" && dir.trim()) {
        setSessionDirectory(e.sessionID, dir);
      }
      return e;
    });

    if (typeof ctx?.tool?.transform !== "function") return;
    await ctx.tool.transform((tools) => {
      for (const def of TOOL_DEFINITIONS) {
        tools.add({
          ...def,
          execute: (input, toolCtx) => def.execute(input, { ...toolCtx, _pluginCtx: ctx }),
        });
      }
    });
  },
};
