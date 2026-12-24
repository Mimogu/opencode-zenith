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
import { spawn } from "node:child_process";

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

function expandHome(p) {
  if (typeof p !== "string") return "";
  const trimmed = p.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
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

/** Split file content into lines while preserving EOL style and trailing newline metadata. */
export function splitLines(content) {
  const str = String(content ?? "");
  if (str.length === 0) return { lines: [], hasTrailingNewline: false, eol: "\n" };
  const eol = str.includes("\r\n") ? "\r\n" : "\n";
  const hasTrailingNewline = str.endsWith("\n");
  const raw = hasTrailingNewline ? str.slice(0, str.endsWith("\r\n") ? -2 : -1) : str;
  return { lines: raw.split(/\r?\n/), hasTrailingNewline, eol };
}

function joinLines(lines, { hasTrailingNewline, eol }) {
  if (!lines.length) return "";
  return lines.join(eol) + (hasTrailingNewline ? eol : "");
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
  // Strip one trailing newline if the caller included it on a multi-line block?
  // No: preserve exact lines so intentional blank lines are never silently dropped,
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

    // Special case: inserting into an empty file with anchor "0#00"
    if (op === "insert_after" && String(edit.anchor ?? "").trim() === "0#00" && lines.length === 0) {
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
      if (!edit.end_anchor) {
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
  const mutating = validated.filter((e) => e.op !== "insert_after").sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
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
  const nextContent = joinLines(nextLines, { hasTrailingNewline, eol: parsed.eol });
  return {
    ok: true,
    content: nextContent,
    applied: ordered.length,
    lineCount: nextLines.length,
  };
}

/** Write file atomically via temp file in same directory + rename. */
export function writeFileAtomic(filePath, content) {
  const target = fs.existsSync(filePath) ? fs.realpathSync(filePath) : filePath;
  if (fs.existsSync(target)) {
    fs.accessSync(target, fs.constants.W_OK);
  }
  const dir = path.dirname(target);
  const base = path.basename(target);
  const tmpPath = path.join(dir, `.${base}.hashline-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`);
  let mode;
  try {
    mode = fs.statSync(target).mode & 0o777;
  } catch {}
  try {
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode });
    fs.renameSync(tmpPath, target);
  } catch (err) {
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
// Blocks file-write modes, destructive stdlib fs mutations, and process spawning at both
// Python API level (friendly errors) and CPython C-runtime level (sys.addaudithook).
const RLM_PYTHON_WRAPPER = `
import builtins, io, os, pathlib, shutil, sys

_orig_open = builtins.open
_orig_io_open = io.open
_WRITE_FLAGS = set("wax+")

def _ro_open(file, mode="r", *args, **kwargs):
    if any(ch in str(mode) for ch in _WRITE_FLAGS):
        raise PermissionError(f"rlm_analyze is read-only: open({file!r}, mode={mode!r}) is blocked")
    return _orig_open(file, mode, *args, **kwargs)

def _blocked(name):
    def _fn(*args, **kwargs):
        raise PermissionError(f"rlm_analyze is read-only: {name}() is blocked")
    return _fn

builtins.open = _ro_open
io.open = _ro_open
for _attr in ("remove", "unlink", "rmdir", "removedirs", "rename", "replace", "mkdir", "makedirs", "truncate", "chmod", "chown", "symlink", "link"):
    if hasattr(os, _attr):
        setattr(os, _attr, _blocked(f"os.{_attr}"))
for _attr in ("rmtree", "move", "copy", "copy2", "copyfile", "copytree"):
    if hasattr(shutil, _attr):
        setattr(shutil, _attr, _blocked(f"shutil.{_attr}"))
for _attr in ("write_text", "write_bytes", "unlink", "rmdir", "mkdir", "rename", "replace", "touch"):
    if hasattr(pathlib.Path, _attr):
        setattr(pathlib.Path, _attr, _blocked(f"Path.{_attr}"))

_BLOCKED_AUDIT_EVENTS = frozenset({
    "subprocess.Popen",
    "os.system",
    "os.posix_spawn",
    "os.exec",
    "os.fork",
    "os.forkpty",
    "pty.fork",
    "os.remove",
    "os.unlink",
    "os.rename",
    "os.mkdir",
    "os.rmdir",
    "os.chmod",
    "os.chown",
    "os.truncate",
    "os.symlink",
    "os.link",
    "shutil.rmtree",
    "shutil.move",
    "shutil.copyfile",
    "shutil.copytree",
})
_OS_WRITE_MASK = (
    getattr(os, "O_WRONLY", 0)
    | getattr(os, "O_RDWR", 0)
    | getattr(os, "O_CREAT", 0)
    | getattr(os, "O_APPEND", 0)
    | getattr(os, "O_TRUNC", 0)
)

def _zenith_audit(event, args):
    if event in _BLOCKED_AUDIT_EVENTS or event.startswith("winreg."):
        raise PermissionError(f"rlm_analyze is read-only: {event} is blocked")
    if event == "open":
        mode = args[1] if len(args) > 1 else None
        flags = args[2] if len(args) > 2 else None
        if isinstance(mode, str) and any(ch in mode for ch in _WRITE_FLAGS):
            raise PermissionError("rlm_analyze is read-only")
        if isinstance(flags, int) and (flags & _OS_WRITE_MASK):
            raise PermissionError("rlm_analyze is read-only")

TARGET_PATH = os.environ.get("RLM_TARGET_PATH", "")
_code = os.environ.get("RLM_CODE", "")
_compiled = compile(_code, "<rlm_analyze>", "exec")
sys.addaudithook(_zenith_audit)
exec(_compiled, {"__name__": "__main__", "TARGET_PATH": TARGET_PATH})
`;

/**
 * Run a read-only Python 3 analysis snippet inside a bounded subprocess.
 * Hard-caps timeout at 15s and captured output at 12KB.
 */
export function runRlmAnalyze({
  code,
  targetPath = "",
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

    const resolvedTarget = targetPath ? path.resolve(expandHome(targetPath)) : "";
    let cwd = process.cwd();
    if (resolvedTarget) {
      try {
        const st = fs.statSync(resolvedTarget);
        cwd = st.isDirectory() ? resolvedTarget : path.dirname(resolvedTarget);
      } catch {
        resolve({ ok: false, exitCode: 1, timedOut: false, truncated: false, output: `Error: target_path does not exist: ${resolvedTarget}` });
        return;
      }
    }

    const pythonBin = process.platform === "win32" ? "python" : "python3";
    const child = spawn(pythonBin, ["-u", "-c", RLM_PYTHON_WRAPPER], {
      cwd,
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

    const killChild = () => {
      try { child.kill("SIGTERM"); } catch {}
      setTimeout(() => {
        try { child.kill("SIGKILL"); } catch {}
      }, 200).unref();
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

    const finish = (exitCode, errMsg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let out = Buffer.concat(chunks).toString("utf8");
      if (errMsg) {
        out = out ? `${out}\n${errMsg}` : errMsg;
      }
      const notes = [];
      if (timedOut) notes.push(`[rlm_analyze] Timed out after ${effectiveTimeout}ms.`);
      if (truncated) notes.push(`[rlm_analyze] Output truncated at ${effectiveCap} bytes (saw ${totalSeenBytes} bytes).`);
      if (notes.length) {
        const suffix = "\n" + notes.join("\n");
        const suffixBytes = Buffer.byteLength(suffix, "utf8");
        if (Buffer.byteLength(out, "utf8") + suffixBytes > effectiveCap) {
          const allowed = Math.max(0, effectiveCap - suffixBytes);
          out = Buffer.from(out, "utf8").subarray(0, allowed).toString("utf8");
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

    child.on("error", (err) => finish(1, `Failed to spawn ${pythonBin}: ${err.message}`));
    child.on("close", (code) => finish(code, null));
  });
}

// ------------------------------------------------------------------ OpenCode v2 tool handlers

export async function handleHashlineRead(input = {}) {
  const filePath = path.resolve(expandHome(input.file_path ?? input.path ?? ""));
  if (!filePath || !input.file_path && !input.path) {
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

export async function handleHashlineEdit(input = {}) {
  const filePath = path.resolve(expandHome(input.file_path ?? input.path ?? ""));
  if (!input.file_path && !input.path) {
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

export async function handleRlmAnalyze(input = {}) {
  const res = await runRlmAnalyze({
    code: input.code,
    targetPath: input.target_path ?? "",
    timeoutMs: input.timeout_ms,
    maxOutputBytes: input.max_output_bytes,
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
    if (typeof ctx?.tool?.transform !== "function") return;
    await ctx.tool.transform((tools) => {
      for (const def of TOOL_DEFINITIONS) {
        tools.add(def);
      }
    });
  },
};
