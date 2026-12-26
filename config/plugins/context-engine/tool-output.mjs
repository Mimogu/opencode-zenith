// 1. Fold repeated identical build progress lines on shell/bash outputs (preserving diagnostics).
// 2. Generalize >32 KB tool outputs: scrub secrets, offload full output to a private directory
//    (0o700 dir, 0o600 file, flag "wx") and replace inline text with a compact head (40 lines) +
//    tail (40 lines) + offload pointer. Idempotent & immutable.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scrubTextSecrets } from "./handoff.mjs";

const DEFAULT_OFFLOAD_THRESHOLD = 32 * 1024;
const HEAD_LINES = 40;
const TAIL_LINES = 40;
const SINGLE_LINE_EDGE_CHARS = 4000;
const ALREADY_OFFLOADED_RE = /\[zenith\] full output \(\d+ bytes\) offloaded to /;

function foldBuildProgress(text) {
  if (text.length < 4096 || /(?:\[rtk\]|trimmed to save context)/i.test(text)) return text;
  const lines = text.split("\n"), compact = [];
  for (let k = 0; k < lines.length;) {
    const line = lines[k++];
    compact.push(line);
    if (!/^\s*(?:Compiling|Building|Downloading|Installing) /.test(line) ||
        /error|warn|fail|exception|denied/i.test(line)) continue;
    const start = k;
    while (lines[k] === line) k++;
    if (k - start >= 4) compact.push(`[previous line repeated ${k - start} additional times]`);
    else for (let n = start; n < k; n++) compact.push(line);
  }
  const value = compact.join("\n");
  return value.length < text.length ? value : text;
}

function perUserTmpOffloadDir() {
  let userTag = "user";
  try {
    if (typeof process.getuid === "function") {
      userTag = String(process.getuid());
    } else {
      userTag = String(os.userInfo().username || "user").replace(/[^a-zA-Z0-9._-]/g, "_") || "user";
    }
  } catch {}
  return path.join(os.tmpdir(), `zenith-tool-outputs-${userTag}`);
}

function resolveOffloadDir(opts = {}) {
  if (opts.offloadDir) return opts.offloadDir;
  if (opts.dir) return path.join(opts.dir, ".zenith", "tool-outputs");
  return perUserTmpOffloadDir();
}

function offloadLargeOutput(text, opts = {}) {
  const maxBytes = Number.isFinite(opts.maxBytes) && opts.maxBytes > 0 ? opts.maxBytes : DEFAULT_OFFLOAD_THRESHOLD;
  if (ALREADY_OFFLOADED_RE.test(text)) return text;
  const rawBytes = Buffer.byteLength(text, "utf8");
  if (rawBytes <= maxBytes) return text;

  const safeText = scrubTextSecrets(text, opts.secrets);
  const bytes = Buffer.byteLength(safeText, "utf8");
  if (bytes <= maxBytes) return safeText;

  const hash = crypto.createHash("sha256").update(safeText, "utf8").digest("hex").slice(0, 16);
  const offloadDir = resolveOffloadDir(opts);
  const filePath = path.join(offloadDir, `${hash}.log`);
  try {
    fs.mkdirSync(offloadDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(offloadDir, 0o700); } catch {}
    try {
      fs.writeFileSync(filePath, safeText, { encoding: "utf8", mode: 0o600, flag: "wx" });
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
    }
  } catch {
    return text;
  }

  const marker = `[zenith] full output (${bytes} bytes) offloaded to ${filePath} — use read/grep to inspect`;
  const lines = safeText.split("\n");
  let compact;
  if (lines.length > HEAD_LINES + TAIL_LINES) {
    const head = lines.slice(0, HEAD_LINES).join("\n");
    const tail = lines.slice(-TAIL_LINES).join("\n");
    compact = `${head}\n\n${marker}\n\n${tail}`;
  } else {
    const head = safeText.slice(0, SINGLE_LINE_EDGE_CHARS);
    const tail = safeText.slice(-SINGLE_LINE_EDGE_CHARS);
    compact = `${head}\n\n${marker}\n\n${tail}`;
  }
  return compact.length < text.length ? compact : text;
}

export function preprocessToolOutputs(messages, opts = {}) {
  let out = messages, saved = 0;
  for (const [i, m] of (Array.isArray(messages) ? messages : []).entries()) {
    if (m?.role !== "tool" || !Array.isArray(m.content)) continue;
    for (const [j, p] of m.content.entries()) {
      if (p?.type !== "tool-result" || p.result?.type !== "text") continue;
      const orig = p.result.value;
      if (typeof orig !== "string") continue;

      let value = orig;
      if (["shell", "bash"].includes(p.name) && !p.state?.metadata?.exit && p.state?.status !== "error") {
        value = foldBuildProgress(value);
      }
      value = offloadLargeOutput(value, opts);

      if (value.length >= orig.length) continue;
      if (out === messages) out = messages.slice();
      if (out[i] === m) out[i] = { ...m, content: m.content.slice() };
      out[i].content[j] = { ...p, result: { ...p.result, value } };
      saved += orig.length - value.length;
    }
  }
  return { messages: out, saved };
}
