// Progress notes: keep the user informed while a top-level agent works, the way Claude Code does.
// Measured 2026-11-13 on the user's real sessions: final replies already followed AGENTS.md "Replying to
// the user", but the messages in between either narrated each step ("Let me check… Now let me read…",
// session "End4-pC dotfile setup": 30 updates in 61 calls, nearly all announcements) or went silent
// (session "Wuthering Waves Steam compatibility": 7–11 tool calls with no message). Prompt text alone
// did not change that, so the note goes where a weak model is sure to read it: the tool result.
// Notes depend only on the conversation up to that tool result, so earlier steps keep identical bytes.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { resultText } from "./linkcheck.mjs";
import { extractSessionState } from "./handoff.mjs";

const TAG = "[harness progress note";
export const SILENT_EVERY = Number(process.env.OPENCODE_SILENT_EVERY || 5); // a note after 5, 10, 15… steps with no message to the user (parallel calls in one step count once)
export const TAIL_RECITE_EVERY = Number(process.env.OPENCODE_TAIL_RECITE_EVERY || 12); // Manus-style tail recitation every 12 tool steps
export const ACTIVE_OBJECTIVES_TAG = "<active-objectives";

// An update that only announces the next action. Matches its first sentence.
const NARRATION = /^\s*(?:(?:ok(?:ay)?|alright|great|good|perfect|now|next|then|first|so)[,!.:]?\s+)*(?:let me|let's|i(?:'ll| will| am going to|'m going to| need to| want to)|i'm now|time to|going to)\b/i;
const firstSentence = (t) => String(t).trim().split(/(?<=[.!?:])\s|\n/)[0] || "";
export const isNarration = (t) => NARRATION.test(firstSentence(t));

const SILENT_NOTE = (n) => `${TAG} (harness, not the user)] The user has seen no message from you for the last ${n} steps. Before your next tool call, write 1 short sentence for them: what you found, then what you are doing next (e.g. "The bar waits on a 3 s timer; fixing that next."). Do not paste tool output, recap previous turns, or re-post old summaries.`;
const NARRATION_NOTE = `${TAG} (harness, not the user)] Your last updates only announced the next step ("Let me…", "Now I'll…"). The user follows your work through these messages, so start each one with what you found or changed, then the next step in a few words (1 sentence max). Skip an update that would only say what you are about to do, and never repeat previous turn recaps.`;

/** Copy of `messages` with a progress note appended to the tool results where the user has waited too
 *  long for news, or where the last two updates were only announcements. `userId` is the id (or index)
 *  of the user message that started this turn; earlier turns are left alone. */
export function addProgressNotes(messages, userId, { every = SILENT_EVERY } = {}) {
  if (!Array.isArray(messages)) return { messages, notes: 0 };
  let start = messages.findIndex((m, k) => m?.role === "user" && (m.id || String(k)) === userId);
  if (start < 0) start = messages.findLastIndex((m) => m?.role === "user");
  if (start < 0) return { messages, notes: 0 };

  const want = new Map(); // tool-call id -> note text
  let silent = 0, updates = 0, narrated = 0;
  for (const m of messages.slice(start + 1)) {
    if (m?.role !== "assistant" || !Array.isArray(m.content)) continue;
    const text = m.content.filter((p) => p?.type === "text" && p.text?.trim()).map((p) => p.text).join(" ");
    let freshNarration = false;
    if (text) {
      silent = 0;
      updates += 1;
      // the first message of a turn may announce the plan; after that, announcements alone count
      if (updates > 1 && isNarration(text)) { narrated += 1; freshNarration = narrated >= 2; }
      else narrated = 0;
    }
    const call = m.content.find((p) => p?.type === "tool-call" && p.id); // the note goes on this step's first result
    if (!call) continue;
    if (!text) silent += 1;
    if (silent > 0 && silent % every === 0) want.set(call.id, SILENT_NOTE(silent));
    else if (freshNarration) { want.set(call.id, NARRATION_NOTE); narrated = 0; }
  }
  if (!want.size) return { messages, notes: 0 };

  let notes = 0;
  const out = messages.map((m, k) => {
    if (k <= start || !Array.isArray(m?.content) || !m.content.some((p) => p?.type === "tool-result" && want.has(p.id))) return m;
    const copy = structuredClone(m);
    copy.content.forEach((part) => {
      if (part?.type !== "tool-result" || !want.has(part.id)) return;
      const rt = resultText(part);
      if (!rt || rt.text.includes(TAG)) return;
      rt.set(`${rt.text}\n\n${want.get(part.id)}`);
      notes += 1;
    });
    return copy;
  });
  return { messages: notes ? out : messages, notes };
}

// Appended to the user's message of every top-level turn: AGENTS.md says the same, but sits ~100 lines
// up; 2026-11-13 two live runs on Claude Sonnet (omni-code) both opened "Now I have the full picture.
// Here's the breakdown:" followed by --- dividers. Same text every turn, so the request prefix is stable.
export const REPLY_NOTE = `<system-reminder>
How to write your messages to the user (from the harness, not the user; do not mention it):
- While working: every few steps, 1–2 sentences that lead with what you found, then what is next ("The bar waits on a 3 s timer; fixing that next."), never "Let me…" alone.
- Final reply: the first sentence is the answer or the outcome itself (numbers, names, "Fixed: …"), never "Here's the report/breakdown/summary" or "Now I have the full picture". Short ## headings, bullets or a table, no --- dividers, no emojis; what the user must do goes last under its own heading.
</system-reminder>`;

export const CANCEL_REQUEST = /^\s*(?:ok\s+)?(?:stop|cancel|abort|never\s*mind|leave it|quit|exit|don'?t bother|forget it)\b/i;
export const CANCEL_REPLY_NOTE = `<system-reminder>
The user cancelled or asked to stop. Reply with 1 short sentence confirming the stop. Do not produce headings, lists, or status summaries.
</system-reminder>`;

// ============================================================================
// Manus-Style Periodic `todo.md` Tail-Recitation (KV-Cache Prefix Safe)
// ============================================================================

const clipText = (s, n) => {
  const t = String(s || "")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
};

function messageText(m) {
  if (!m) return "";
  if (typeof m.content === "string") return m.content;
  if (!Array.isArray(m.content)) return "";
  return m.content
    .filter((p) => p?.type === "text" && typeof p.text === "string" && !p.text.trim().startsWith("<system-reminder>"))
    .map((p) => p.text)
    .join(" ");
}

function extractTodoMdUnchecked(messages) {
  let latest = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!Array.isArray(m?.content)) continue;
    for (const p of m.content) {
      if (m.role === "assistant" && (p?.type === "tool-call" || p?.type === "tool")) {
        const inp = p.input || p.args || p.state?.input || {};
        const fp = String(inp.filePath || inp.path || inp.file_path || "");
        if (/(?:^|\/)todo\.md$/i.test(fp) && typeof inp.content === "string") {
          const items = [...inp.content.matchAll(/^\s*[-*]\s+\[\s\]\s+(.+)$/gm)]
            .slice(0, 6)
            .map((match) => `[pending] ${clipText(match[1], 100)}`);
          if (items.length) latest = items;
        }
      }
    }
  }
  return latest;
}

const VERIFY_CMD_RE = /\b(?:test|pytest|vitest|jest|cargo\s+check|cargo\s+test|go\s+test|tsc|eslint|ruff|lint|build|verify)\b/i;

/** Build a compact `<active-objectives>` tail reminder from conversation history up to this point. */
export function buildActiveObjectives(messages, userId, { stepCount = 0, remainingChecks = [] } = {}) {
  const msgs = Array.isArray(messages) ? messages : [];
  let start = msgs.findIndex((m, k) => m?.role === "user" && (m.id || String(k)) === userId);
  if (start < 0) start = msgs.findLastIndex((m) => m?.role === "user");
  const goal = start >= 0 ? clipText(messageText(msgs[start]), 180) : "";

  const state = extractSessionState(msgs);
  const todos = state.activeTodos.length ? state.activeTodos : extractTodoMdUnchecked(msgs);

  const checks = Array.isArray(remainingChecks) ? remainingChecks.filter(Boolean).map((c) => clipText(c, 120)) : [];
  if (!checks.length && state.modified.length) {
    const hasPassingVerify = state.commands.some((c) => VERIFY_CMD_RE.test(c) && /\[exit 0\]/.test(c));
    if (!hasPassingVerify) {
      checks.push(`Run verification/tests for modified files: ${state.modified.slice(-4).join(", ")}`);
    }
  }

  const lines = [`<active-objectives step="${stepCount}">`];
  if (goal) lines.push(`Goal: ${goal}`);
  if (todos.length) {
    lines.push("Active todos:");
    for (const t of todos) lines.push(`- ${t}`);
  } else {
    lines.push("Active todos: (none recorded)");
  }
  if (checks.length) {
    lines.push("Remaining checks:");
    for (const c of checks) lines.push(`- ${c}`);
  }
  lines.push("</active-objectives>");
  return lines.join("\n");
}

/** Inject a compact `<active-objectives>` tail reminder every `every` tool steps (default 12).
 *  Each reminder depends ONLY on messages up to that step so earlier steps remain byte-identical
 *  and the cached system prefix is never mutated (preserving >90% KV-cache hit rate). */
export function addTailRecitation(messages, userId, { every = TAIL_RECITE_EVERY, remainingChecks = [] } = {}) {
  if (!Array.isArray(messages) || !Number.isFinite(every) || every <= 0) return { messages, recitations: 0 };
  let start = messages.findIndex((m, k) => m?.role === "user" && (m.id || String(k)) === userId);
  if (start < 0) start = messages.findLastIndex((m) => m?.role === "user");
  if (start < 0) return { messages, recitations: 0 };

  const want = new Map(); // tool-call id -> <active-objectives> block
  let toolSteps = 0;
  for (let idx = start + 1; idx < messages.length; idx++) {
    const m = messages[idx];
    if (m?.role !== "assistant" || !Array.isArray(m.content)) continue;
    const calls = m.content.filter((p) => p?.type === "tool-call" && p.id);
    if (!calls.length) continue;
    toolSteps += 1;
    if (toolSteps % every === 0) {
      const tailCall = calls[calls.length - 1];
      want.set(
        tailCall.id,
        buildActiveObjectives(messages.slice(0, idx + 1), userId, { stepCount: toolSteps, remainingChecks })
      );
    }
  }
  if (!want.size) return { messages, recitations: 0 };

  let recitations = 0;
  const out = messages.map((m, k) => {
    if (k <= start || !Array.isArray(m?.content) || !m.content.some((p) => p?.type === "tool-result" && want.has(p.id))) {
      return m;
    }
    const copy = structuredClone(m);
    copy.content.forEach((part) => {
      if (part?.type !== "tool-result" || !want.has(part.id)) return;
      const rt = resultText(part);
      if (!rt || rt.text.includes(ACTIVE_OBJECTIVES_TAG)) return;
      rt.set(`${rt.text}\n\n${want.get(part.id)}`);
      recitations += 1;
    });
    return copy;
  });
  return { messages: recitations ? out : messages, recitations };
}

// ============================================================================
// Coupled Workspace + Transcript `/rewind` Snapshots
// ============================================================================

const MAX_BLOB_BYTES = 256 * 1024;
const MAX_HASH_BYTES = 2 * 1024 * 1024;
const MAX_TRACKED_FILES = 150;

function gitSync(args, cwd) {
  return spawnSync("git", args, { cwd, encoding: "utf8", timeout: 2500 });
}

function hashAndMaybeStoreBlob(absPath, blobDir) {
  try {
    const st = fs.statSync(absPath);
    if (!st.isFile() || st.size > MAX_HASH_BYTES) return null;
    const buf = fs.readFileSync(absPath);
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    let hasBlob = false;
    if (blobDir && st.size <= MAX_BLOB_BYTES) {
      fs.mkdirSync(blobDir, { recursive: true });
      const blobPath = path.join(blobDir, sha256);
      if (!fs.existsSync(blobPath)) {
        fs.writeFileSync(blobPath, buf, { mode: 0o600 });
      }
      hasBlob = true;
    }
    return { sha256, size: st.size, mtimeMs: Math.round(st.mtimeMs), hasBlob };
  } catch {
    return null;
  }
}

/** Capture a lightweight, non-destructive workspace snapshot.
 *  - Inside a git repo: records HEAD + `git stash create` tree SHA (zero working-tree mutation) + untracked manifest.
 *  - Outside a git repo: records a SHA-256 file-hash manifest (and small content-addressed blobs) of recently touched files. */
export function captureWorkspaceSnapshot(cwd, touchedFiles = [], { blobDir } = {}) {
  if (!cwd || !fs.existsSync(cwd)) return null;
  const resolvedCwd = path.resolve(cwd);
  const inside = gitSync(["rev-parse", "--is-inside-work-tree"], resolvedCwd);
  if (inside.status === 0 && inside.stdout.trim() === "true") {
    const headRes = gitSync(["rev-parse", "HEAD"], resolvedCwd);
    const head = headRes.status === 0 ? headRes.stdout.trim() || null : null;
    const branchRes = gitSync(["rev-parse", "--abbrev-ref", "HEAD"], resolvedCwd);
    const branch = branchRes.status === 0 ? branchRes.stdout.trim() || null : null;
    // Non-destructive: `git stash create` builds a dangling stash commit without touching working tree, index, or stash list
    const stashRes = gitSync(["stash", "create"], resolvedCwd);
    const stashTree = stashRes.status === 0 ? stashRes.stdout.trim() || null : null;
    const untrackedRes = gitSync(["ls-files", "--others", "--exclude-standard"], resolvedCwd);
    const untrackedPaths = untrackedRes.status === 0
      ? untrackedRes.stdout.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, MAX_TRACKED_FILES)
      : [];
    const untracked = untrackedPaths.map((rel) => {
      const info = hashAndMaybeStoreBlob(path.join(resolvedCwd, rel), blobDir);
      return { path: rel, ...(info || { sha256: null, size: 0, hasBlob: false }) };
    });
    return { kind: "git", cwd: resolvedCwd, head, branch, stashTree, untracked };
  }

  const seen = new Set();
  const files = [];
  for (const raw of Array.isArray(touchedFiles) ? touchedFiles : []) {
    if (!raw || typeof raw !== "string") continue;
    const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(resolvedCwd, raw);
    if (seen.has(abs)) continue;
    seen.add(abs);
    const info = hashAndMaybeStoreBlob(abs, blobDir);
    if (info) files.push({ path: abs, ...info });
    if (files.length >= MAX_TRACKED_FILES) break;
  }
  return { kind: "files", cwd: resolvedCwd, files };
}

function extractTouchedFiles(messages, extra = []) {
  const files = new Set();
  for (const f of Array.isArray(extra) ? extra : []) if (f) files.add(String(f));
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!Array.isArray(m?.content)) continue;
    for (const p of m.content) {
      if (p?.type !== "tool-call" || !["edit", "write", "patch", "multiedit", "apply_patch", "hashline_edit"].includes(p.name)) continue;
      const inp = p.state?.input || p.input || {};
      const f = inp.path || inp.filePath || inp.file_path;
      if (f) files.add(String(f));
      if (Array.isArray(inp.edits)) {
        for (const ed of inp.edits) {
          const ef = ed?.path || ed?.filePath || ed?.file_path;
          if (ef) files.add(String(ef));
        }
      }
    }
  }
  return [...files];
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw err;
  }
}

/** Write a coupled workspace + transcript checkpoint and update the session's latest checkpoint pointer. */
export function writeCheckpoint({
  checkpointDir,
  sessionID,
  checkpointId,
  model = "",
  agent = "",
  messages = [],
  turnEnvelopes = {},
  cwd = "",
  goal,
  label = "",
  touchedFiles = [],
} = {}) {
  if (!checkpointDir || !sessionID || !/^[a-zA-Z0-9_-]+$/.test(sessionID)) return null;
  const msgs = Array.isArray(messages) ? messages : [];
  const allTouched = extractTouchedFiles(msgs, touchedFiles);
  const lastUserIdx = msgs.findLastIndex((m) => m?.role === "user");
  const lastUserId = lastUserIdx >= 0 ? (msgs[lastUserIdx].id || String(lastUserIdx)) : null;
  const resolvedGoal = goal != null
    ? clipText(goal, 200)
    : lastUserIdx >= 0
      ? clipText(messageText(msgs[lastUserIdx]), 200)
      : "";
  const state = extractSessionState(msgs);
  const activeTodos = state.activeTodos.length ? state.activeTodos : extractTodoMdUnchecked(msgs);

  const blobDir = path.join(checkpointDir, "blobs");
  const workspace = cwd && fs.existsSync(cwd) ? captureWorkspaceSnapshot(cwd, allTouched, { blobDir }) : null;
  const at = new Date().toISOString();
  const id = checkpointId && /^[a-zA-Z0-9_.-]+$/.test(checkpointId)
    ? checkpointId
    : `${sessionID}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  const transcriptAnchor = {
    messageCount: msgs.length,
    lastUserId,
    goal: resolvedGoal,
    activeTodos,
    touchedFiles: allTouched,
  };

  const snapshot = {
    id,
    sessionID,
    at,
    label: String(label || ""),
    model: String(model || ""),
    agent: String(agent || ""),
    messages: msgs.length,
    fileCount: allTouched.length,
    transcriptAnchor,
    workspace,
  };

  const snapFile = path.join(checkpointDir, "snapshots", `${id}.json`);
  atomicWriteJson(snapFile, snapshot);

  const sessionFile = path.join(checkpointDir, `${sessionID}.json`);
  let prevHistory = [];
  try {
    const existing = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
    if (Array.isArray(existing?.history)) prevHistory = existing.history;
  } catch {}
  const history = [
    ...prevHistory.slice(-19),
    {
      id,
      at,
      label: snapshot.label,
      goal: resolvedGoal,
      messageCount: msgs.length,
      workspaceKind: workspace?.kind || null,
    },
  ];

  atomicWriteJson(sessionFile, {
    at,
    model: snapshot.model,
    agent: snapshot.agent,
    messages: msgs.length,
    fileCount: allTouched.length,
    turnEnvelopes: turnEnvelopes && typeof turnEnvelopes === "object" ? turnEnvelopes : {},
    latestCheckpointId: id,
    transcriptAnchor,
    workspace,
    history,
  });

  return snapshot;
}

/** List saved `/rewind` checkpoints (newest first), optionally filtered by `sessionID`. */
export function listCheckpoints({ checkpointDir, sessionID } = {}) {
  if (!checkpointDir) return [];
  const snapDir = path.join(checkpointDir, "snapshots");
  if (!fs.existsSync(snapDir)) return [];
  const items = [];
  for (const name of fs.readdirSync(snapDir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(snapDir, name), "utf8"));
      if (!data || typeof data !== "object" || Array.isArray(data)) continue;
      if (sessionID && data.sessionID !== sessionID) continue;
      items.push({
        id: data.id,
        sessionID: data.sessionID,
        at: data.at,
        label: data.label || "",
        model: data.model || "",
        agent: data.agent || "",
        messageCount: data.messages ?? data.transcriptAnchor?.messageCount ?? 0,
        fileCount: data.fileCount ?? 0,
        goal: data.transcriptAnchor?.goal || "",
        workspaceKind: data.workspace?.kind || null,
        head: data.workspace?.head || null,
        stashTree: data.workspace?.stashTree || null,
      });
    } catch {}
  }
  items.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")) || String(b.id || "").localeCompare(String(a.id || "")));
  return items;
}

/** Restore a saved checkpoint's transcript anchor and (when `restoreWorkspace: true`) its workspace snapshot. */
export function restoreCheckpoint(id, { checkpointDir, restoreWorkspace = false, cwd } = {}) {
  if (!id || !checkpointDir) return { ok: false, error: "Missing checkpoint id or checkpointDir" };
  let ckpt = null;
  const snapPath = path.join(checkpointDir, "snapshots", `${id}.json`);
  const sessionPath = path.join(checkpointDir, `${id}.json`);
  const isPlainObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  try {
    if (fs.existsSync(snapPath)) {
      const parsed = JSON.parse(fs.readFileSync(snapPath, "utf8"));
      if (!isPlainObj(parsed)) return { ok: false, error: "Invalid checkpoint data" };
      ckpt = parsed;
    } else if (fs.existsSync(sessionPath)) {
      const sess = JSON.parse(fs.readFileSync(sessionPath, "utf8"));
      if (!isPlainObj(sess)) return { ok: false, error: "Invalid checkpoint data" };
      if (sess.latestCheckpointId && fs.existsSync(path.join(checkpointDir, "snapshots", `${sess.latestCheckpointId}.json`))) {
        const parsed = JSON.parse(fs.readFileSync(path.join(checkpointDir, "snapshots", `${sess.latestCheckpointId}.json`), "utf8"));
        if (!isPlainObj(parsed)) return { ok: false, error: "Invalid checkpoint data" };
        ckpt = parsed;
      } else {
        ckpt = { id, sessionID: id, ...sess };
      }
    }
  } catch (e) {
    return { ok: false, error: `Failed to read checkpoint: ${e.message}` };
  }
  if (!ckpt) return { ok: false, error: `Checkpoint not found: ${id}` };

  const restoredFiles = [];
  const warnings = [];
  let workspaceRestored = false;

  if (restoreWorkspace && ckpt.workspace) {
    const ws = ckpt.workspace;
    const targetCwd = cwd ? path.resolve(cwd) : ws.cwd;
    const blobDir = path.join(checkpointDir, "blobs");

    if (ws.kind === "git") {
      if (!targetCwd || !fs.existsSync(targetCwd)) {
        return { ok: false, error: `Target directory does not exist: ${targetCwd}` };
      }
      if (ws.head) {
        const resetRes = gitSync(["reset", "--hard", ws.head], targetCwd);
        if (resetRes.status !== 0) {
          return { ok: false, error: `git reset failed: ${resetRes.stderr || resetRes.stdout}`.trim() };
        }
      }
      if (ws.stashTree) {
        const applyRes = gitSync(["stash", "apply", ws.stashTree], targetCwd);
        if (applyRes.status !== 0) {
          return { ok: false, error: `git stash apply failed: ${applyRes.stderr || applyRes.stdout}`.trim() };
        }
      }
      for (const u of Array.isArray(ws.untracked) ? ws.untracked : []) {
        if (!u?.path || !u.hasBlob || !u.sha256) continue;
        const blobPath = path.join(blobDir, u.sha256);
        if (!fs.existsSync(blobPath)) {
          warnings.push(`Missing blob for untracked file ${u.path}`);
          continue;
        }
        const dest = path.join(targetCwd, u.path);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, fs.readFileSync(blobPath));
        restoredFiles.push(u.path);
      }
      workspaceRestored = true;
    } else if (ws.kind === "files") {
      for (const f of Array.isArray(ws.files) ? ws.files : []) {
        if (!f?.path || !f.hasBlob || !f.sha256) continue;
        const blobPath = path.join(blobDir, f.sha256);
        if (!fs.existsSync(blobPath)) {
          warnings.push(`Missing blob for file ${f.path}`);
          continue;
        }
        fs.mkdirSync(path.dirname(f.path), { recursive: true });
        fs.writeFileSync(f.path, fs.readFileSync(blobPath));
        restoredFiles.push(f.path);
      }
      workspaceRestored = true;
    }
  }

  return {
    ok: true,
    id: ckpt.id || id,
    sessionID: ckpt.sessionID || "",
    at: ckpt.at || "",
    transcriptAnchor: ckpt.transcriptAnchor || null,
    workspace: ckpt.workspace || null,
    workspaceRestored,
    restoredFiles,
    warnings,
  };
}

export const _internal = { NARRATION, TAG, ACTIVE_OBJECTIVES_TAG };
