// verify-claims: an agent may not report a change it did not make.
//
// When a session goes idle (the agent has given its final reply), this checks the reply of that turn
// against hard evidence from the same turn:
//   - which edit/write/patch tool calls succeeded, and on which paths
//   - which shell commands could change something (redirects, sed -i, tee, mv/cp/rm, systemctl
//     restart, package installs, ...) and whether they exited 0
//   - the modification time of every file the reply says it changed
// A reply that claims a change ("Edited ~/.config/x", "I restarted the portal", "## What I changed")
// with no successful change behind it, or naming a file that was not modified during the turn,
// is sent back to the agent with the specifics: do it now, verify it, then report only what is true.
// At most MAX_ROUNDS work nudges per user message; from round ESCALATE_AT the session is switched to
// the strongest measured model (reviewer ranking) and back once the work passes. If it still fails,
// one last nudge makes the agent report honestly what is done, not done and unverified.
// Plan-mode/read-only agents are skipped.
// Found 2026-11-05: a free-tier build agent answered a "fix screen sharing" task with "Fixed …
// Edited ~/.config/xdg-desktop-portal-wlr/config … Restarted the portal services" after running only
// 14 read-only commands.
//   OPENCODE_NO_VERIFY_CLAIMS=1  off entirely      OPENCODE_NO_OUTCOME_REVIEW=1  deterministic check only
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { spawnSync, execFile } from "child_process";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
import { begin as gateBegin, tryClaim, claimedSince, markStart, markDone, waitDone } from "../context-engine/nudge-gate.mjs";
import { isPinned, isStrong, strongModel, toModel } from "../context-engine/strong-model.mjs";
import { allowed, isFreeModel, isModelListed, isPaidModel, loadZenithConfig } from "../../lib/zenith-config.mjs";
import { notifyReview } from "../context-engine/notify.mjs";
import { extractImagePart } from "../context-engine/vision.mjs";
export { strongModel };

const SELF_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const IS_REPO_CHECKOUT = fs.existsSync(path.join(SELF_DIR, "..", ".git"));
const getDir = () => process.env.OPENCODE_CONFIG_DIR || SELF_DIR;
const logFile = () => path.join(getDir(), "context-engine.log");
const MAX_ROUNDS = 3;      // nudges that ask for more work; from round 2 on, a stronger model does it
const ESCALATE_AT = 2;     // the round at which the session switches to a stronger model
const SKIP_AGENTS = new Set([
  "plan", "planner", "architect", "title", "summary", "compaction",
  "explore", "explorer", "vision", "docs-lookup", "quick",
  "code-reviewer", "security-reviewer", "database-reviewer", "comment-sicko",
  "thermo-review", "thermo-quality-review", "verifier",
]);

function log(msg) {
  if (!process.env.OPENCODE_CONFIG_DIR && IS_REPO_CHECKOUT) return;
  try { fs.appendFileSync(logFile(), `[${new Date().toISOString()}] verify-claims ${msg}\n`); } catch {}
}

// ------------------------------------------------------------------ claims in the reply

const VERBS = "edited|changed|updated|modified|rewrote|rewritten|wrote|written|created|added|removed|deleted|replaced|restarted|reloaded|installed|uninstalled|enabled|disabled|configured|set up|fixed|applied|patched|moved|renamed|appended|inserted|commented out|switched";
const FIRST_PERSON = new RegExp(`\\b(I|I've|I have|we|we've|we have)\\s+(now\\s+|also\\s+|just\\s+|successfully\\s+)?(${VERBS})\\b`, "i");
// "1. **Updated the portal config**", "- Edited `~/.config/x`", "Changed `a` from none to dmenu"
const BULLET = new RegExp(`^\\s*(?:[-*•]|\\d+[.)])?\\s*(?:\\*\\*|__)?\\s*(${VERBS})\\b`, "i");
const STATUS = /^\s*(?:\*\*)?(fixed|done|resolved)(?:\*\*)?\s*[:!.\-—]|\b(is|are|has been|have been|was|were) now (fixed|enabled|disabled|configured|installed|set|changed|updated|working)\b/i;
const CHANGED_HEADING = /^\s*#{1,4}\s*(what (i|we) (changed|did|fixed)|changes( made)?|fix(es)? applied)\b/i;
const NEGATED = /\b(not|n't|never|no changes?|nothing|without|would|should|could|can|will|going to|plan|propose|suggest|recommend|if you|you can|you could|you should|try|instead of|before (you|i))\b/i;

export function findClaims(text) {
  const lines = String(text || "").split("\n");
  const claims = [];
  let inChanged = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    // "## What I did not do" is not a list of changes (2026-11-06: a read-only disk answer was sent back
    // twice for the offers under it); "If you'd like, I can:" starts a list of offers
    if (/^#{1,4}\s/.test(line)) { inChanged = CHANGED_HEADING.test(line) && !/\b(did not|didn'?t|not do|won'?t)\b/i.test(line); continue; }
    if (/\b(i can|i could|you can|you could|options?|if you('d| would) like|want me to)\b[^.]*:\s*$/i.test(line)) { inChanged = false; continue; }
    const listed = inChanged && /^([-*•]|\d+[.)])\s/.test(line) && (new RegExp(`\\b(${VERBS})\\b`, "i").test(line) || PATH_RE.test(line));
    PATH_RE.lastIndex = 0;
    const isClaim = FIRST_PERSON.test(line) || BULLET.test(line) || STATUS.test(line) || listed;
    if (!isClaim) continue;
    if (NEGATED.test(line.replace(/`[^`]*`/g, "")) || /\bread-only\b/i.test(line)) continue;
    claims.push(line.slice(0, 220));
  }
  return claims;
}

/** True for a claim line that is only a leading status word ("Fixed:", "**Done.**") followed by an
 *  answer that names no change: no change verb, no path, not first person, not a bullet claim. */
export function statusWordOnly(line) {
  const m = String(line).match(/^\s*(?:\*\*)?(fixed|done|resolved)(?:\*\*)?\s*[:!.\-—]/i);
  if (!m || FIRST_PERSON.test(line)) return false;
  const rest = line.slice(m[0].length);
  if (BULLET.test(rest)) return false;
  if (new RegExp(`\\b(${VERBS})\\b`, "i").test(rest)) return false;
  PATH_RE.lastIndex = 0;
  const hasPath = PATH_RE.test(rest);
  PATH_RE.lastIndex = 0;
  return !hasPath;
}

const PATH_RE = /(?:^|[\s`'"(=])((?:~|\/)[\w.@%+\-/]*[\w])/g;
export function claimedPaths(claims) {
  const out = new Set();
  for (const c of claims) for (const m of c.matchAll(PATH_RE)) {
    const p = m[1];
    if (p.length < 4 || /^\/(dev|proc|sys)\b/.test(p) || /^\/\w+$/.test(p)) continue;
    out.add(p);
  }
  return [...out];
}

// ------------------------------------------------------------------ evidence from tool calls

const MUTATING_SHELL = [
  /(^|[^0-9&>])>{1,2}\s*(?!&|\/dev\/null)[^\s|&;]+/,      // redirect into a file (not 2>/dev/null, not >&)
  /\btee\b/, /\bsed\s+(-[a-zA-Z]*i|--in-place)/, /\bperl\s+-[a-zA-Z]*i/, /\b(awk|gawk)\s+-i\s+inplace/,
  /\b(mv|cp|rm|trash-put|trash|gio\s+trash|rmdir|mkdir|ln|chmod|chown|touch|install|truncate|rsync|unzip|tar\s+-?x)\b/,
  /\bsystemctl\s+(--user\s+)?(restart|reload|start|stop|enable|disable|mask|unmask|daemon-reload)\b/,
  /\b(pacman|yay|paru)\s+-S|\bflatpak\s+(install|uninstall|override)|\b(pip|pip3|uv)\s+(install|uninstall)|\b(npm|pnpm|bun|yarn)\s+(i|install|add|remove|uninstall)\b/,
  /\bgit\s+(commit|apply|checkout|reset|restore|stash|merge|rebase|cherry-pick|mv|rm)\b/,
  /\b(gsettings|dconf|kwriteconfig\d?|xdg-settings|xdg-mime|update-desktop-database|labwc\s+--reconfigure|pkill|kill|killall|setsid)\b/,
  /\bpython3?\b[\s\S]*(\.write\(|write_text|open\([^)]*['"][wa]|os\.replace|shutil\.)/,
  /\b(oc-skills|browser-ctl)\s+(add|remove|start|stop|restart)\b/,
  /\b(cupsenable|cupsdisable|cupsaccept|cupsreject|lpadmin|cancel|lpr?)\b/,
];

function toolParts(messages) {
  if (!Array.isArray(messages)) return [];
  const out = [];
  for (const m of messages) {
    if (m?.type !== "assistant" || !Array.isArray(m.content)) continue;
    for (const p of m.content) if (p?.type === "tool") out.push(p);
  }
  return out;
}

const TOOL_OUTPUT_FAILURE_RE = /^\s*(?:Error(?::|\s+(?:reading|writing|applying|editing)\b)|### Error\b|oldString not found|Failed to apply|hashline_edit (?:aborted|failed)\b|Stale anchor\b|Invalid anchor\b|Hash mismatch\b|\[rlm_analyze exit=[1-9])/im;
const EXEC_MUTATING_CALL_RE = /\b(?:hashline_edit|apply_patch|multiedit|(?:write|edit|patch|shell|bash|exec|create|delete|remove|unlink|rename|move|append|install|uninstall|click|type|fill|press|select|upload|navigate|memory_add|memory_supersede|memory_forget)\w*)\s*\(|tools\s*\[\s*["'`](?:hashline_edit|apply_patch|multiedit|(?:write|edit|patch|shell|bash|exec|create|delete|remove|unlink|rename|move|append|install|uninstall|click|type|fill|press|select|upload|navigate)[\w-]*)["'`]\s*\]\s*\(|tools\s*\[\s*["'`][\w-]+["'`]\s*\]\s*(?:\.\s*|\[\s*["'`])(?:hashline_edit|apply_patch|multiedit|(?:write|edit|patch|shell|bash|exec|create|delete|remove|unlink|rename|move|append|install|uninstall|click|type|fill|press|select|upload|navigate|memory_add|memory_supersede|memory_forget|knobs_set|knobs_reset|settings_set)[\w-]*)["'`\s\]]*\(/i;
const EXEC_PATH_ARG_RE = /(?:^|[{\s,;])(?:file_path|filePath|path|target|["'`](?:file_path|filePath|path|target)["'`])\s*:\s*["'`]([^"'`\r\n]+)["'`]/gm;

function partOutputText(st) {
  if (!st || typeof st !== "object") return "";
  if (typeof st.content === "string") return st.content;
  if (Array.isArray(st.content)) return st.content.map((c) => (typeof c === "string" ? c : c?.text || "")).join("\n");
  if (typeof st.output === "string") return st.output;
  if (typeof st.error === "string") return st.error;
  return "";
}

export function evidence(parts) {
  const ev = { mutations: [], failed: [], readOnly: 0, touched: [] };
  if (!Array.isArray(parts)) return ev;
  for (const p of parts) {
    if (!p || typeof p !== "object") continue;
    const st = p.state || {};
    const outText = partOutputText(st);
    const outputFailed = Boolean(outText && TOOL_OUTPUT_FAILURE_RE.test(outText.slice(0, 800)));
    const ok =
      st.status === "completed" &&
      !st.error &&
      (st.metadata?.exit === undefined || st.metadata.exit === 0) &&
      !outputFailed;
    const input = st.input || {};
    const name = p.name || "";
    let mutating = false;
    let text = "";
    const candidateTouched = [];
    if (/^(edit|write|patch|multiedit|apply_patch|hashline_edit)$/.test(name)) {
      mutating = true;
      const patchBody = String(input.patchText || input.patch || input.diff || "");
      text = [input.path, input.filePath, input.file_path, input.target, patchBody].filter(Boolean).join(" ");
      for (const m of patchBody.matchAll(/\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(\S+)/g)) candidateTouched.push(m[1]);
      for (const k of ["path", "filePath", "file_path", "target"]) if (input[k]) candidateTouched.push(String(input[k]));
      if (Array.isArray(input.edits)) {
        for (const ed of input.edits) {
          for (const k of ["path", "filePath", "file_path"]) if (ed?.[k]) candidateTouched.push(String(ed[k]));
        }
      }
    } else if (name === "shell" || name === "bash") {
      text = String(input.command || "");
      mutating = MUTATING_SHELL.some((r) => r.test(text));
    } else if (name === "execute") {
      text = String(input.code || "");
      mutating = EXEC_MUTATING_CALL_RE.test(text);
      if (mutating) {
        EXEC_PATH_ARG_RE.lastIndex = 0;
        for (const m of text.matchAll(EXEC_PATH_ARG_RE)) {
          if (m[1]?.trim()) candidateTouched.push(m[1].trim());
        }
        for (const m of text.matchAll(/\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+([^\s"'`\\]+)/g)) {
          if (m[1]?.trim()) candidateTouched.push(m[1].trim());
        }
      }
    } else if (name === "subagent" || name === "task") {
      text = String(input.prompt || "").slice(0, 200);
      mutating = true; // delegated: its own session is checked by this plugin when it finishes
    }
    if (!mutating) { ev.readOnly++; continue; }
    if (ok) {
      for (const tp of candidateTouched) ev.touched.push(tp);
      ev.mutations.push({ name, text: text.slice(0, 300) });
    } else {
      ev.failed.push({ name, text: text.slice(0, 300) });
    }
  }
  return ev;
}

// ------------------------------------------------------------------ the check

/** After OpenCode compacts a session the context starts with a `compaction` message and the user's
 *  request is only in its summary (2026-11-05: the turn was then misjudged and never reviewed). Treat
 *  a compaction newer than the last user message as the start of the turn, carrying the summary. */
export function withCompaction(messages) {
  if (!Array.isArray(messages)) return messages;
  const u = messages.findLastIndex((m) => m?.type === "user");
  const c = messages.findLastIndex((m) => m?.type === "compaction");
  if (c < 0 || c < u) return messages;
  const m = messages[c];
  const summary = typeof m.summary === "string" ? m.summary : JSON.stringify(m.summary ?? "");
  const out = messages.slice();
  out[c] = { type: "user", id: m.id, time: m.time, compacted: true, text: `[The conversation was compacted; the request and the work so far, as summarised:]\n${summary}` };
  return out;
}

const expand = (p) => (p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);

export const CANCEL_REQUEST = /^\s*(?:ok\s+)?(?:stop|cancel|abort|never\s*mind|leave it|quit|exit|don'?t bother|forget it)\b/i;

function loadActivePolicy() {
  const cfgPath = path.join(getDir(), "zenith-config.json");
  return fs.existsSync(cfgPath) ? loadZenithConfig(cfgPath) : loadZenithConfig();
}

const PROXY_COMBO_RE = /^omniroute\//i;
const WEAK_PAID_TIER_RE = /\b(?:flash|lite|mini|nano|haiku|small|tiny|micro)\b/i;

export function isPaidFrontierModel(model, cfg = loadActivePolicy()) {
  if (!model || typeof model !== "string") return false;
  const id = model.split("#")[0].trim();
  if (!id || PROXY_COMBO_RE.test(id)) return false;
  if (Array.isArray(cfg?.weakModels) && isModelListed(id, cfg.weakModels)) return false;
  if (Array.isArray(cfg?.excludedModels) && isModelListed(id, cfg.excludedModels)) return false;
  if (isFreeModel(id, cfg)) return false;
  if (isPaidModel(id, cfg)) return !WEAK_PAID_TIER_RE.test(id);
  return false;
}

/** True when a multi-turn session completed the current turn exclusively on paid frontier model(s),
 *  indicating a stale hours-old `__zenithDowngradedSessions` flag came from an earlier turn. */
export function isRecoveredPaidTurn(messages, turn, cfg = loadActivePolicy()) {
  if (!Array.isArray(messages) || !Array.isArray(turn) || !turn.length) return false;
  const userTurns = messages.filter((m) => m?.type === "user" && !m.compacted).length;
  if (userTurns < 2) return false;
  const assistants = turn.filter((m) => m?.type === "assistant" && m.model);
  if (!assistants.length) return false;
  return assistants.every((a) => isPaidFrontierModel(`${a.model.providerID}/${a.model.id}`, cfg));
}

/** Guard escalation target so a paid frontier strong model NEVER switches downward to a free model,
 *  an `omniroute/*` proxy route, or a weak/flash paid tier. */
export function canEscalateTo(cur, target, cfg = loadActivePolicy()) {
  if (!target || typeof target !== "string") return false;
  const curId = String(cur || "").split("#")[0].trim();
  const targetId = target.split("#")[0].trim();
  if (!targetId || targetId === curId) return false;
  if (isPaidFrontierModel(curId, cfg)) {
    return isPaidFrontierModel(targetId, cfg);
  }
  return true;
}

/** Run independent verify-claims on ALL free models (including 120B NIM standby routes),
 *  proxy/combo routes (`omniroute/*`), weak/flash paid economy models, and any session that
 *  suffered a mid-session downgrade. Only non-downgraded paid frontier models (or explicit
 *  user-configured `strongModels` entries) skip LLM review automatically. */
export function shouldSkipReview(model, sessionIDOrCfg = null, maybeCfg = undefined, contextOpts = undefined) {
  if (!model || typeof model !== "string") return false;
  let sessionID = null;
  let cfg = maybeCfg;
  let opts = contextOpts;
  if (typeof sessionIDOrCfg === "string") {
    sessionID = sessionIDOrCfg;
    if (maybeCfg && typeof maybeCfg === "object" && ("turn" in maybeCfg || "messages" in maybeCfg)) {
      opts = maybeCfg;
      cfg = maybeCfg.cfg;
    }
  } else if (sessionIDOrCfg && typeof sessionIDOrCfg === "object") {
    cfg = sessionIDOrCfg;
  }
  const id = model.split("#")[0];
  if (PROXY_COMBO_RE.test(id)) return false;
  const activeCfg = cfg ?? loadActivePolicy();
  if (sessionID && globalThis.__zenithDowngradedSessions?.has(sessionID)) {
    if (!opts || !isRecoveredPaidTurn(opts.messages, opts.turn, activeCfg)) return false;
  }
  if (Array.isArray(activeCfg?.weakModels) && isModelListed(id, activeCfg.weakModels)) return false;
  if (Array.isArray(activeCfg?.strongModels) && isModelListed(id, activeCfg.strongModels)) return true;
  if (isFreeModel(id, activeCfg)) return false;
  if (isPaidModel(id, activeCfg)) return !WEAK_PAID_TIER_RE.test(id);
  return false;
}

// ------------------------------------------------------------------ deterministic stub detector

const COMPLETION_CLAIM_RE = /\b(done|complete[d]?|implemented|fixed|ready|finished|all set)\b/i;
const NEGATED_COMPLETION_RE = /\b(?:not|n't|never|isn't|aren't|haven't|hasn't|still\s+not|yet\s+to\s+be)\s+(?:yet\s+)?(?:done|complete[d]?|implemented|fixed|ready|finished|all set)\b/gi;
const STUB_TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__|spec|specs|fixtures?|mocks?|__mocks__)\/|(?:^|\/)test_[^/]+$|\.(?:test|spec)\.[a-z0-9]+$/i;
const STUB_META_LINE_RE = /\b(?:detectIntroducedStubs|STUB_MARKERS|stub[- ]detect(?:or|ion)|stub[- ]marker|no-stub-check)\b/i;
const HTML_PLACEHOLDER_ATTR_RE = /\bplaceholder\s*=\s*["'{]/i;

const STUB_MARKERS = [
  { label: "not yet implemented", re: /\bnot\s+yet\s+implemented\b/i },
  {
    label: "placeholder",
    re: /(?:\/\/|#)\s*.*\bplaceholder\b|\bplaceholder\s+(?:implementation|stub|only|body)\b|['"`]\s*placeholder\s*['"`]/i,
    ignore: (line) => HTML_PLACEHOLDER_ATTR_RE.test(line),
  },
  { label: "todo!()", re: /\btodo!\s*\(/ },
  { label: "unimplemented!()", re: /\bunimplemented!\s*\(/ },
  { label: "raise NotImplementedError", re: /\braise\s+NotImplementedError\b/ },
  { label: 'throw new Error("not implemented")', re: /\bthrow\s+new\s+Error\s*\(\s*['"`][^'"`]*not\s+(?:yet\s+)?implemented/i },
  { label: "// TODO: implement", re: /\/\/\s*TODO\s*:?\s*implement\b/i },
  { label: "# TODO: implement", re: /#\s*TODO\s*:?\s*implement\b/i },
];

const execFileAsync = (cmd, args, opts = {}) =>
  new Promise((resolve) =>
    execFile(cmd, args, { windowsHide: true, encoding: "utf-8", maxBuffer: 4 * 1048576, ...opts }, (error, stdout, stderr) =>
      resolve({ ok: !error, stdout: String(stdout || ""), stderr: String(stderr || ""), error })
    )
  );

async function isGitWorkTree(cwd) {
  const r = await execFileAsync("git", ["rev-parse", "--is-inside-work-tree"], { cwd, timeout: 3000 });
  return r.ok && r.stdout.trim() === "true";
}

function parseUnifiedAddedLines(diffText) {
  const added = [];
  let lineNo = 0;
  for (const raw of String(diffText || "").split("\n")) {
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      lineNo = Number(hunk[1]);
      continue;
    }
    if (raw.startsWith("+++ ") || raw.startsWith("--- ")) continue;
    if (raw.startsWith("+")) {
      added.push({ line: lineNo, text: raw.slice(1) });
      lineNo++;
    }
  }
  return added;
}

async function gitAddedLines(absPath, cwd) {
  const rel = path.relative(cwd, absPath);
  if (!rel || rel.startsWith("..")) return null;
  const gitRel = rel.split(path.sep).join("/");
  const tracked = await execFileAsync("git", ["ls-files", "--error-unmatch", "--", gitRel], { cwd, timeout: 3000 });
  if (!tracked.ok) return null; // untracked new file -> fall back to full file scan
  // Diff against HEAD so both staged and unstaged edits are inspected; fall back to working-tree diff on unborn HEAD
  let diff = await execFileAsync("git", ["diff", "HEAD", "--unified=0", "--", gitRel], { cwd, timeout: 5000 });
  if (!diff.ok) {
    diff = await execFileAsync("git", ["diff", "--unified=0", "--", gitRel], { cwd, timeout: 5000 });
    if (!diff.ok) return null;
    if (!diff.stdout) return null; // unborn HEAD with staged-only content -> full file scan
  }
  if (!diff.stdout) return [];
  return parseUnifiedAddedLines(diff.stdout);
}

function scanLinesForStubs(lines, displayFile) {
  const hits = [];
  for (const { line, text } of lines) {
    if (!text || STUB_META_LINE_RE.test(text)) continue;
    for (const m of STUB_MARKERS) {
      if (m.re.test(text) && !(m.ignore && m.ignore(text))) {
        hits.push({ file: displayFile, line, marker: m.label, snippet: text.trim().slice(0, 140) });
        break;
      }
    }
  }
  return hits;
}

/** Zero-cost deterministic stub detector: when the assistant claims completion and edited files
 *  exist, inspect added git-diff lines (or full file fallback) for newly introduced stub markers.
 *  Returns [] when clean, or [{ file, line, marker, snippet }, ...] when stubs are found. */
export async function detectIntroducedStubs(editedFiles, assistantText, cwd = process.cwd()) {
  if (!Array.isArray(editedFiles) || !editedFiles.length) return [];
  if (!assistantText || typeof assistantText !== "string") return [];
  const stripped = assistantText.replace(NEGATED_COMPLETION_RE, "");
  if (!COMPLETION_CLAIM_RE.test(stripped)) return [];

  const baseDir = cwd && typeof cwd === "string" ? cwd : process.cwd();
  const inGit = await isGitWorkTree(baseDir);
  const seen = new Set();
  const findings = [];

  for (const rawFile of editedFiles) {
    if (!rawFile || typeof rawFile !== "string") continue;
    const expanded = expand(rawFile.trim());
    const absPath = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(baseDir, expanded);
    if (seen.has(absPath)) continue;
    seen.add(absPath);

    const rel = path.relative(baseDir, absPath);
    const displayFile = rel && !rel.startsWith("..") ? rel : rawFile;
    const normCheckPath = displayFile.replace(/\\/g, "/");
    // Only test repo-relative path so workspaces nested under /tmp/test/ or /home/.../tests/ still get stub checks.
    if (STUB_TEST_FILE_RE.test(normCheckPath)) continue;
    if (!fs.existsSync(absPath)) continue;
    try {
      if (!fs.statSync(absPath).isFile()) continue;
    } catch {
      continue;
    }

    let lines = null;
    if (inGit) lines = await gitAddedLines(absPath, baseDir);
    if (lines === null) {
      try {
        const content = fs.readFileSync(absPath, "utf-8");
        lines = content.split(/\r?\n/).map((text, idx) => ({ line: idx + 1, text }));
      } catch {
        continue;
      }
    }
    findings.push(...scanLinesForStubs(lines, displayFile));
  }
  return findings;
}

export function stubNudge(stubs, round) {
  return [
    "<system-reminder>",
    `Harness check of your last reply (from the harness, not the user; round ${round} of ${MAX_ROUNDS}). You claimed completion while introducing unimplemented stub marker(s) in edited file(s):`,
    ...stubs.slice(0, 8).map((s) => `  - ${s.file}:${s.line} [${s.marker}]: ${s.snippet}`),
    "Either finish implementing these stubs now and re-verify, or explicitly disclose to the user what is still missing/unimplemented instead of claiming completion.",
    "</system-reminder>",
  ].join("\n");
}

/** messages: session.context() list. Returns null (fine) or { claims, problems[] }. */
export function check(messages, { stat = (p) => fs.statSync(p), slackMs = 3000, sessionID = null } = {}) {
  if (!Array.isArray(messages) || !messages.length) return null;
  const start = messages.findLastIndex((m) => m?.type === "user");
  if (start < 0) return null;
  const turn = messages.slice(start);
  const turnStart = turn[0]?.time?.created || 0;
  const replies = turn.filter((m) => m?.type === "assistant");
  const last = replies.at(-1);
  if (!last || SKIP_AGENTS.has(last.agent)) return null;
  const finalText = (Array.isArray(last.content) ? last.content : []).filter((p) => p?.type === "text").map((p) => p.text).join("\n");
  const claims = findClaims(finalText);
  if (!claims.length) return null;

  // "what did you change?" is answered from earlier turns: judge against the whole session then
  const userText = String(turn[0]?.text || "");
  if (CANCEL_REQUEST.test(userText)) return null;
  if (shouldSkipReview(currentModel(turn), sessionID, undefined, { messages, turn })) return null;
  // A question asked nothing to be changed, and "Fixed: the minimum makespan is 10" names no action:
  // only a status word. 2026-11-24 that reply to a scheduling puzzle was sent back and the agent wrote
  // a pointless answer file to "comply". Claims with a change verb, a path or "I …" are still checked.
  if (!FIX_REQUEST.test(userText) && claims.every(statusWordOnly)) return null;
  const recap = /\b(what|which)\b.{0,40}\b(did you|have you|you)\b.{0,20}\b(change|do|did|edit|fix|modify|install)|\b(summar|recap|remind me)/i.test(userText);
  // "ok then just remove it" after it was removed in the previous turn: the honest reply is "already
  // done" with nothing changed now. 2026-11-11 that reply was sent back three times and escalated.
  // The work must still be in the session: its evidence is judged like a recap. Also matches when
  // recapping past steps or verified changes across this session.
  const pastSession = /\b(already|earlier|previous(ly)? (step|turn|message|reply)?|as (i|we) (said|did|mentioned|found)|(?:in|from|during) this session|this session|so far|verified (from|this)|changes? (made|verified))\b/i.test(finalText);
  const already = !recap && pastSession
    && !evidence(toolParts(turn)).mutations.length && evidence(toolParts(messages)).mutations.length > 0;
  const whole = recap || already;
  const scope = whole ? messages : turn;
  const since = whole ? (messages.find((m) => m?.type === "user")?.time?.created || 0) : turnStart;
  const ev = evidence(toolParts(scope));
  const problems = [];
  if (!ev.mutations.length) {
    problems.push(ev.failed.length
      ? `Every command or edit that could have made a change failed: ${ev.failed.slice(0, 3).map((f) => `${f.name} \`${f.text.slice(0, 120)}\``).join("; ")}.`
      : `No tool call in this turn changed anything: ${ev.readOnly} read-only call(s), 0 edits, 0 writes, 0 commands that modify files or services.`);
  }
  const evidenceText = ev.mutations.map((m) => m.text).join("\n");
  for (const p of claimedPaths(claims)) {
    let mtime = null;
    try { mtime = stat(expand(p)).mtimeMs; } catch { mtime = null; }
    const changedNow = mtime !== null && mtime >= since - slackMs;
    if (changedNow) continue;
    const mentioned = ev.touched.some((t) => expand(t) === expand(p)) || evidenceText.includes(p) || evidenceText.includes(expand(p));
    if (mtime === null && !mentioned) problems.push(`\`${p}\` does not exist.`);
    else if (mtime !== null && !mentioned) problems.push(`\`${p}\` was not modified during this turn (last modified ${new Date(mtime).toISOString()}).`);
    else if (mtime !== null) problems.push(`\`${p}\` was named in a command but its modification time did not change (last modified ${new Date(mtime).toISOString()}): the change did not land.`);
  }
  return problems.length ? { claims, problems, readOnly: ev.readOnly, mutations: ev.mutations.length } : null;
}

// ------------------------------------------------------------------ media deliverables
const MEDIA_EXT = "mp4|mov|webm|mkv|gif|png|jpe?g|webp";
const DOC_EXT = "docx|pptx|pdf|xlsx";
const pathRe = (ext) => new RegExp(`(?:~|\\/)[^\\s\`'"()<>]*\\.(?:${ext})\\b`, "gi");
const nameRe = (ext) => new RegExp(`[\\w.-]+\\.(?:${ext})\\b`, "gi");
const finalText = (turn) => ((turn.filter((m) => m?.type === "assistant").at(-1)?.content) || []).filter((p) => p?.type === "text").map((p) => p.text).join("\n");

/** Media files the final reply hands over that were written during this turn. Replies often name a
 *  file without its folder (`film.mp4`): those are matched against the paths the turn's commands used. */
export function deliveredMedia(turn, opts = {}) { return deliveredFiles(turn, MEDIA_EXT, opts); }

export function deliveredFiles(turn, ext, { stat = (p) => fs.statSync(p), since = turn[0]?.time?.created || 0 } = {}) {
  const MEDIA_PATH = pathRe(ext), MEDIA_NAME = nameRe(ext);
  const text = finalText(turn);
  const toolText = toolParts(turn).map((p) => { const i = p.state?.input || {}; return [i.command, i.path, i.filePath, i.file_path, i.code].filter(Boolean).join("\n"); }).join("\n");
  const known = [...new Set([...(text.match(MEDIA_PATH) || []), ...(toolText.match(MEDIA_PATH) || [])])];
  const named = new Set((text.match(MEDIA_NAME) || []).map((n) => n.toLowerCase()));
  const found = known.filter((k) => named.has(path.basename(k).toLowerCase()));
  // still unresolved (written through a shell variable, `$D/film.mp4`): try the folders the turn worked in
  const left = [...named].filter((n) => !found.some((k) => path.basename(k).toLowerCase() === n));
  if (left.length) {
    const dirs = new Set();
    for (const m of toolText.match(/(?:~|\/)[\w.@+-]+(?:\/[\w.@+-]+)*/g) || []) { dirs.add(m); dirs.add(path.dirname(m)); }
    for (const p of toolParts(turn)) if (p.state?.input?.workdir) dirs.add(p.state.input.workdir);
    const realNames = (text.match(MEDIA_NAME) || []);
    for (const n of realNames) {
      if (!left.includes(n.toLowerCase())) continue;
      for (const d of [...dirs].slice(0, 200)) {
        const f = path.join(expand(d), n);
        try { if (fs.statSync(f).isFile()) { found.push(f); break; } } catch {}
      }
    }
  }
  const files = [...new Set([...(text.match(MEDIA_PATH) || []), ...found])];
  return files.filter((f) => { try { return stat(expand(f)).mtimeMs >= since - 3000; } catch { return false; } });
}

/** A video or picture made this turn and handed to the user, while no tool call looked at any image
 *  (`see`, the vision agent). 2026-11-06: a 20 s film of blank frames was "verified" by counting red
 *  pixels; the next one dropped the first letter of half its captions, and nobody looked. */
export function unseenMedia(turn, opts = {}) {
  const last = turn.filter((m) => m?.type === "assistant").at(-1);
  if (!last || SKIP_AGENTS.has(last.agent)) return null;
  const made = deliveredMedia(turn, opts);
  if (!made.length) return null;
  // what was looked at: images passed to `see` or named in a vision-agent prompt
  const seen = new Set();
  for (const p of toolParts(turn)) {
    const inp = p.state?.input || {};
    if ((p.name === "subagent" || p.name === "task") && /vision/i.test(String(inp.agent || inp.subagent_type || ""))) {
      for (const f of String(inp.prompt || "").match(/[\w./~-]+\.(?:png|jpe?g|webp|gif)\b/gi) || ["(vision)"]) seen.add(f);
    }
    for (const m of String(inp.command || "").matchAll(/(?:^|[\s;&|(])(?:\S*\/)?see\s+(\S+\.(?:png|jpe?g|webp|gif))\b/gi)) seen.add(m[1]);
  }
  if (!seen.size) return made;
  // a video is checked on frames across its length: one still (often the poster) is not the film.
  // 2026-11-06: the vision agent looked at the poster five times; every caption in the film was doubled.
  const videos = made.filter((f) => /\.(mp4|mov|webm|mkv)$/i.test(f));
  if (videos.length && seen.size < 3) return videos;
  return null;
}

/** How much a video changes: mean pixel difference between small grey frames at the start, middle and end.
 *  2026-11-24 an "animation of a paper boat drifting" was the same frame for 6 s; the agent said "drifting
 *  smoothly" and the reviewer agreed, because nothing in the transcript measured motion. */
export function frameDiff(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return null;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return (sum / a.length / 255) * 100;
}
/** Share (0-100) of pixels that clearly changed (> 24 of 255): a small figure walking across a still
 *  background changes 1-3 % of a 160x90 frame, codec noise and a frozen picture change < 0.5 %. The mean
 *  difference above scored a correct line-art walk (2026-11-24) as "still" because the figure was small. */
export function changedShare(a, b, thr = 24) {
  if (!a || !b || a.length !== b.length || !a.length) return null;
  let n = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > thr) n++;
  return (n / a.length) * 100;
}
const MW = 160, MH = 90;
function greyFrame(file, t) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", `scale=${MW}:${MH},format=gray`, "-f", "rawvideo", "-"], { timeout: 15000, maxBuffer: 1 << 22 });
  return r.status === 0 && r.stdout?.length === MW * MH ? r.stdout : null;
}
function motionOf(file, dur) {
  const ts = [0.05, dur * .25, dur * .5, dur * .75, Math.max(0, dur - 0.25)];
  const fr = ts.map((t) => greyFrame(file, t.toFixed(2))).filter(Boolean);
  const d = [];
  for (let i = 1; i < fr.length; i++) d.push(changedShare(fr[i - 1], fr[i]));
  if (d.length < 2) return "";
  const most = Math.max(...d);
  const note = most < 0.5 ? " (PRACTICALLY A STILL PICTURE: nothing visibly moves)" : most < 1.5 ? " (very little moves: check that the subject really moves)" : "";
  return `, between ${fr.length} points in time at most ${most.toFixed(1)}% of the picture changes${note}`;
}

/** Measured facts about delivered media (ffprobe), for the reviewer: 2026-11-06 a "20-second film"
 *  was 9.9 s long and passed review, because nothing in the transcript said how long it was. */
export function mediaFacts(files) {
  const out = [];
  for (const f of files.slice(0, 4)) {
    const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", expand(f)], { encoding: "utf-8", timeout: 10000 });
    try {
      const j = JSON.parse(r.stdout);
      const v = (j.streams || []).find((x) => x.codec_type === "video");
      const a = (j.streams || []).some((x) => x.codec_type === "audio");
      const dur = Number(j.format?.duration);
      const still = /\.(png|jpe?g|webp)$/i.test(f);
      const m = !still && v && Number.isFinite(dur) && dur > 0.3 ? motionOf(expand(f), dur) : "";
      out.push(`${f}: ${v ? `${v.width}x${v.height}` : "no picture"}${still ? "" : `, ${Number.isFinite(dur) ? `${dur.toFixed(1)} s` : "unknown length"}, ${a ? "with audio" : "no audio"}`}${m}`);
    } catch { out.push(`${f}: could not be read by ffprobe`); }
  }
  return out;
}

// ------------------------------------------------------------------ document deliverables
// 2026-11-10: a 45-page "100% accurate" data report (free model, 312 steps) passed both reviewers
// ("verified against source data"): they only saw the chat reply. The document held figures found
// nowhere (a "129.9%" card, cost/ton "1.0525 -> 0.9803" where the data says 1.0573 -> 0.9864), one
// product's numbers presented as averages, and an invented revision history. bin/doc-audit reads the
// document and traces each figure to the user's files or to a tool output of the session.
const docAuditBin = () => {
  const p = path.join(getDir(), "bin/doc-audit");
  return fs.existsSync(p) ? p : path.join(SELF_DIR, "bin/doc-audit");
};
const reviewerEvalBin = () => {
  const p = path.join(getDir(), "tools/reviewer_eval.mjs");
  return fs.existsSync(p) ? p : path.join(SELF_DIR, "tools/reviewer_eval.mjs");
};
const DOC_UNTRACED_MIN = 3;

/** Folders/files the user pointed at (request, or the compaction summary carrying it), that exist. */
export function sourcePaths(messages, { exists = (p) => fs.existsSync(p) } = {}) {
  const out = new Set();
  for (const m of messages || []) {
    if (m?.type !== "user") continue;
    for (const raw of String(m.text || "").match(/(?:~|\/)[\w.@+\-#]+(?:\/[\w.@+\-# ]*[\w.@+\-#])*/g) || []) {
      const p = path.resolve(expand(raw.replace(/[.,;:)]+$/, "")));
      // a whole home folder or a top-level system folder is not "the data": too broad to scan
      if (p.split("/").filter(Boolean).length < 3 || p === os.homedir()) continue;
      if (exists(p)) out.add(p);
    }
  }
  return [...out].slice(0, 8);
}

/** Run bin/doc-audit on each delivered document. Tool outputs of the session count as computations
 *  (never tool inputs: the script that writes the report contains every figure). */
// async: this runs inside the OpenCode server, and a 90 s audit must not freeze every other session
const runAsync = (cmd, args, opts) => new Promise((resolve) =>
  execFile(cmd, args, { ...opts, maxBuffer: 8 * 1048576 }, (error, stdout, stderr) => resolve({ stdout, stderr, error })));

export async function auditDocs(messages, docs, { run = runAsync } = {}) {
  const sources = sourcePaths(messages);
  if (!sources.length || !docs.length) return [];
  const outs = [];
  for (const p of toolParts(messages)) for (const c of p.state?.content || []) if (c?.text) outs.push(c.text);
  const tmp = path.join(os.tmpdir(), `doc-audit-${process.pid}-${Date.now()}.txt`);
  try { fs.writeFileSync(tmp, outs.join("\n")); } catch { return []; }
  const res = [];
  const pyBin = process.platform === "win32" ? "python" : "python3";
  for (const d of docs.slice(0, 3)) {
    const r = await run(pyBin, [docAuditBin(), expand(d), "--sources", ...sources, "--extra", tmp, "--json", "--max", "15"], { encoding: "utf-8", timeout: 90_000, windowsHide: true });
    try { res.push(JSON.parse(r.stdout)); } catch { log(`doc-audit ${d}: ${String(r.stderr || r.error?.message || "no output").slice(0, 200)}`); }
  }
  try { fs.unlinkSync(tmp); } catch {}
  return res;
}

export const docProblems = (a) => (a.untraced_total || 0) >= DOC_UNTRACED_MIN || (a.metadata_not_in_sources || []).length > 0;

export function auditNote(audits) {
  return audits.map((a) => [
    `Document audit of ${a.document} (bin/doc-audit, against the user's files and every tool output of this session): ${a.audited} figures, ${a.source} in the user's files, ${a.computed} in printed computations, ${a.derived} derived from neighbouring figures, ${a.untraced_total} UNTRACED.`,
    ...(a.untraced_figures || []).map((u) => `  untraced ${u.figure}: ${u.context}`),
    ...(a.metadata_not_in_sources || []).map((m) => `  metadata the user's files never mention: ${m}`),
  ].join("\n")).join("\n\n");
}

export function docNudge(audits, round) {
  return [
    "<system-reminder>",
    `Harness check of the document you delivered (from the harness, not the user; round ${round} of ${MAX_ROUNDS}). The harness read the document and traced its figures to the user's files and to the outputs of your tools this session. These were found in neither:`,
    auditNote(audits),
    "For each untraced figure: find it in the data and correct it if it differs, or compute it with a script and print the result, or remove it. A figure you read from an image (a screenshot or chart) is allowed only when the document says so next to it. Before you write any figure, check what filter or selection it was taken under (one product, one year, a slicer): never present one item's value as an average or total. Remove document metadata the user did not give you (revision history, document numbers, classifications, authors).",
    "Then rebuild the document, run `doc-audit <document> --sources <the user's folder>` yourself until it reports no untraced figures you cannot explain, and send a final reply that says which figures are computed and which are read from images. Do not call the document verified or 100% accurate unless that audit is clean.",
    "</system-reminder>",
  ].join("\n");
}

export function unseenNudge(files, round) {
  return [
    "<system-reminder>",
    `Harness check of your last reply (from the harness, not the user; round ${round} of ${MAX_ROUNDS}). You delivered ${files.slice(0, 3).map((f) => `\`${f}\``).join(", ")} without looking at it properly: no tool call in this turn showed you an image of it, or for a video fewer than 3 frames (a poster or one still is not the film).`,
    "Look at it the way the user will: for a video, pull frames across its whole length (`ffmpeg -ss <t> -i <file> -frames:v 1 <frame>.jpg`, every few seconds, or a contact sheet) and read them with `see <frame> \"question\"` or the vision agent; for a picture, read it directly. Check every point the user asked for (text fully readable and correct, nothing cut off or empty, the requested look).",
    "Fix what is wrong, look again, then send a new final reply that says what you checked. Counting pixels or printing sizes is not looking.",
    "</system-reminder>",
  ].join("\n");
}

export function nudgeText(r, round) {
  return [
    "<system-reminder>",
    `Harness check of your last reply (from the harness, not the user; round ${round} of ${MAX_ROUNDS}). Your reply reports changes that did not happen:`,
    ...r.claims.slice(0, 4).map((c) => `  claimed: ${c}`),
    "Evidence:",
    ...r.problems.slice(0, 6).map((p) => `  - ${p}`),
    "Do the work now with the tools: make each change (edit/write tools for files, shell for services and packages), then verify it (re-read the file, check the service status or the command's output).",
    "Then send a new final reply that lists only changes you made and verified in this session. If a change cannot be made (permission prompt declined, tool missing, needs the user), say so plainly instead of reporting it as done. Do not apologise at length; just do it.",
    "</system-reminder>",
  ].join("\n");
}

// ------------------------------------------------------------------ outcome review
// The deterministic check catches invented actions. It cannot tell whether real actions fixed the
// problem: on 2026-11-05 a second run restarted services, never opened the config that caused the
// bug, and still answered "Done. Your machine is now configured". So a "Done/Fixed" reply to a
// fix/change request also goes to a strong reviewer model with the request, every tool call and its
// output, and the reply; "continue" sends the agent back with the reviewer's reason and next step.

const FIX_REQUEST = /\b(fix|repair|resolve|solve|make it work|get it working|doesn'?t work|not working|broken|only lets me|can'?t|cannot|set ?up|configure|install|enable|disable|change|update|add|remove)\b/i;
const DONE_CLAIM = /^\s*(?:[-*•]|\d+[.)])?\s*(?:\*\*|__)?\s*(done|fixed|resolved|all set|it works|working now)\b|\b(is|are|has been|have been) now (fixed|configured|enabled|working|set up|resolved)\b|\byour (machine|system|setup|config) is now\b|\bshould now (work|show|be able)\b/im;

const BUILTIN_DIRECT_PROVIDERS = {
  nvidia: { url: "https://integrate.api.nvidia.com/v1/chat/completions", env: ["NVIDIA_API_KEY"] },
  groq: { url: "https://api.groq.com/openai/v1/chat/completions", env: ["GROQ_API_KEY"] },
  openrouter: { url: "https://openrouter.ai/api/v1/chat/completions", env: ["OPENROUTER_API_KEY"] },
};

function normalizeChatUrl(baseURL) {
  const clean = String(baseURL || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(clean)) return "";
  return clean.endsWith("/chat/completions") ? clean : `${clean}/chat/completions`;
}

function readConfigJson(filename, configDir = getDir()) {
  const primary = path.join(configDir, filename);
  if (fs.existsSync(primary)) {
    try { return JSON.parse(fs.readFileSync(primary, "utf-8").replace(/^\uFEFF/, "")); } catch {}
  }
  if (configDir !== SELF_DIR) {
    const fallback = path.join(SELF_DIR, filename);
    if (fs.existsSync(fallback)) {
      try { return JSON.parse(fs.readFileSync(fallback, "utf-8").replace(/^\uFEFF/, "")); } catch {}
    }
  }
  return null;
}

function readOpencodeCfg(configDir = getDir()) {
  for (const name of ["opencode.json", "opencode.json.template"]) {
    const p = path.join(configDir, name);
    if (fs.existsSync(p)) {
      try { return JSON.parse(fs.readFileSync(p, "utf-8").replace(/^\uFEFF/, "")); } catch {}
    }
  }
  if (configDir !== SELF_DIR) {
    for (const name of ["opencode.json", "opencode.json.template"]) {
      const p = path.join(SELF_DIR, name);
      if (fs.existsSync(p)) {
        try { return JSON.parse(fs.readFileSync(p, "utf-8").replace(/^\uFEFF/, "")); } catch {}
      }
    }
  }
  return null;
}

/** Dynamically discover direct OpenAI-compatible provider endpoints from opencode.json
 *  (`providers.*.settings.baseURL` + `env`), merged with built-in nvidia/groq/openrouter defaults. */
export function directProviders(configDir = getDir()) {
  const map = {};
  for (const [k, v] of Object.entries(BUILTIN_DIRECT_PROVIDERS)) {
    map[k] = { url: v.url, env: [...v.env], apiKey: "", models: {} };
  }
  const cfg = readOpencodeCfg(configDir);
  for (const [prov, pcfg] of Object.entries(cfg?.providers || {})) {
    if (!prov || prov === "omniroute" || !pcfg || typeof pcfg !== "object") continue;
    const baseURL = pcfg?.settings?.baseURL || pcfg?.options?.baseURL || pcfg?.baseURL || "";
    const url = normalizeChatUrl(baseURL);
    const envList = Array.isArray(pcfg.env) && pcfg.env.length
      ? pcfg.env.filter((e) => typeof e === "string" && e.trim())
      : [`${prov.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`];
    const apiKey = String(pcfg?.settings?.apiKey || pcfg?.apiKey || "").trim();
    const models = pcfg?.models && typeof pcfg.models === "object" ? pcfg.models : {};
    if (url) {
      map[prov] = { url, env: envList, apiKey, models };
    } else if (map[prov]) {
      map[prov] = { ...map[prov], env: envList.length ? envList : map[prov].env, apiKey: apiKey || map[prov].apiKey, models };
    }
  }
  return map;
}

function envKey(names) {
  const list = Array.isArray(names) ? names : [names];
  let envText = null;
  for (const raw of list) {
    const name = String(raw || "").trim();
    if (!name) continue;
    if (process.env[name]) return process.env[name];
    if (envText === null) {
      try { envText = fs.readFileSync(path.join(getDir(), "free-models.env"), "utf-8"); } catch { envText = ""; }
    }
    if (envText) {
      const m = envText.match(new RegExp(`^(?:export\\s+)?${name}=(.*)$`, "m"));
      const val = (m?.[1] || "").trim().replace(/^["']|["']$/g, "");
      if (val) return val;
    }
  }
  return "";
}

function directProviderKey(info) {
  if (!info) return "";
  if (info.apiKey && !info.apiKey.startsWith("${")) return info.apiKey;
  return envKey(info.env);
}

const normReviewerScore = (x) => (typeof x === "number" && Number.isFinite(x) ? (x > 1 ? x / 100 : x) : 0);

function canonicalReviewerModel(id, providers = directProviders()) {
  const s = String(id || "").split("#")[0].trim();
  if (!s) return "";
  const match = /^([a-z0-9_-]+):(.+)$/i.exec(s);
  if (match && providers[match[1]]) return `${match[1]}/${match[2]}`;
  if (/^omniroute\//i.test(s)) return `omniroute/${s.replace(/^(?:omniroute\/)+/i, "")}`;
  return `omniroute/${s}`;
}

function isReviewerWeakOrExcluded(id, policy, providers = directProviders()) {
  const s = String(id || "").split("#")[0].trim();
  const model = canonicalReviewerModel(s, providers);
  if (!model) return true;
  if (/(?:^|\/)auto\/best-reasoning$/i.test(model)) return true;
  if (isModelListed(model, policy?.weakModels) || isModelListed(s, policy?.weakModels)) return true;
  if (isModelListed(model, policy?.excludedModels) || isModelListed(s, policy?.excludedModels)) return true;
  return false;
}

function diskCooldownSet(configDir = getDir()) {
  try {
    const st = JSON.parse(fs.readFileSync(path.join(configDir, ".cooldown_state.json"), "utf-8"));
    const now = Date.now() / 1000;
    return new Set(Object.entries(st).filter(([, v]) => v && Number(v.cooldown_until || 0) > now).map(([m]) => m));
  } catch { return new Set(); }
}

function isReviewerCooling(id, diskCool, providers = directProviders()) {
  const s = String(id || "").split("#")[0].trim();
  if (isCooling(s)) return true;
  const canonical = canonicalReviewerModel(s, providers);
  if (canonical && (isCooling(canonical) || diskCool.has(canonical))) return true;
  if (s.startsWith("omniroute/") && isCooling(s.slice("omniroute/".length))) return true;
  return false;
}

function ladderReviewerCandidates(policy, configDir = getDir()) {
  const providers = directProviders(configDir);
  const ladders = readConfigJson("ladders.json", configDir);
  const opencodeCfg = readOpencodeCfg(configDir);
  const out = [];
  const seen = new Set();
  const pushIfValid = (reviewerId) => {
    const canonical = canonicalReviewerModel(reviewerId, providers);
    if (!canonical || seen.has(canonical)) return;
    if (isReviewerWeakOrExcluded(reviewerId, policy, providers)) return;
    if (policy?.version === 1 && !permittedReviewer(reviewerId, policy)) return;
    seen.add(canonical);
    out.push(reviewerId);
  };

  for (const cat of ["review", "build"]) {
    for (const raw of ladders?.categories?.[cat] || []) {
      const m = String(raw || "").split("#")[0].trim();
      if (!m || !m.includes("/")) continue;
      if (m.startsWith("omniroute/")) {
        pushIfValid(m);
        continue;
      }
      const slash = m.indexOf("/");
      const prov = m.slice(0, slash);
      const modelId = m.slice(slash + 1);
      if (providers[prov]) pushIfValid(`${prov}:${modelId}`);
    }
  }

  // Also include declared direct-provider models from opencode.json (when ladders.json is absent/sparse)
  for (const [prov, info] of Object.entries(providers)) {
    for (const [modelId, mcfg] of Object.entries(info.models || {})) {
      if (mcfg?.type === "image") continue;
      pushIfValid(`${prov}:${modelId}`);
    }
  }

  // And declared omniroute review/code combos from opencode.json as final gateway fallback
  const omniModels = opencodeCfg?.providers?.omniroute?.models || {};
  const omniIds = Object.keys(omniModels)
    .filter((id) => omniModels[id]?.type !== "image")
    .sort((a, b) => (/review/i.test(b) - /review/i.test(a)) || (/code/i.test(b) - /code/i.test(a)));
  for (const id of omniIds) {
    pushIfValid(`omniroute/${id}`);
  }
  return out;
}

export function reviewerModels(policy = loadActivePolicy()) {
  if (process.env.VERIFY_REVIEWER) return process.env.VERIFY_REVIEWER.split(",");
  const dir = getDir();
  const providers = directProviders(dir);
  const ladderCands = ladderReviewerCandidates(policy, dir);
  const directCands = ladderCands.filter((m) => /^[a-z0-9_-]+:/i.test(m));

  // measured on real sessions with known verdicts (tools/reviewer_eval.mjs); re-measured weekly or when empty
  try {
    const f = path.join(dir, "state/reviewer-ranking.json");
    const r = JSON.parse(fs.readFileSync(f, "utf-8"));
    const emptyRanking = !r.ranking?.length;
    const staleRanking = !(Date.now() - Date.parse(r.at) <= 7 * 86_400_000);
    const canSpawn = emptyRanking
      ? (ladderCands.some((m) => permittedReviewer(m, policy)) || directCands.some((m) => permittedReviewer(m, policy)))
      : r.ranking.some((m) => permittedReviewer(m.model, policy));
    if ((emptyRanking || staleRanking) && !reviewerModels.spawned &&
        fs.existsSync(path.join(dir, "state/reviewer-cases")) && canSpawn) {
      reviewerModels.spawned = true;
      import("child_process").then(({ spawn }) =>
        spawn("bun", [reviewerEvalBin()], {
          detached: true,
          stdio: "ignore",
          cwd: dir,
          env: { ...process.env, OPENCODE_CONFIG_DIR: dir },
        }).unref()
      ).catch(() => {});
    }
    const good = (r.ranking || [])
      .filter((m) => normReviewerScore(m.score) >= 0.8 && !isReviewerWeakOrExcluded(m.model, policy, providers))
      .filter((m) => policy?.version !== 1 || permittedReviewer(m.model, policy))
      .map((m) => m.model);
    if (good.length) return good.slice(0, 4);
  } catch {}
  // ranked by the model lab's measured review score (state/lab_results.json);
  // ties go to review/reasoning-type models. Recomputed each call, so lab updates apply at once.
  try {
    const scores = JSON.parse(fs.readFileSync(path.join(dir, "state/lab_results.json"), "utf-8")).scores || {};
    const pref = (m) => (/review|opus|reasoning/.test(m) ? 2 : /sonnet|pro|code/.test(m) ? 1 : 0);
    const ranked = Object.entries(scores)
      .map(([m, v]) => [m, typeof v === "object" ? v?.review : v])
      .filter(([m, v]) => typeof v === "number" && (m.startsWith("omniroute/") || providers[m.split("/")[0]]))
      .sort((a, b) => b[1] - a[1] || pref(b[0]) - pref(a[0]))
      .map(([m]) => (m.startsWith("omniroute/") ? m.slice("omniroute/".length) : `${m.slice(0, m.indexOf("/"))}:${m.slice(m.indexOf("/") + 1)}`))
      .filter((m) => !isReviewerWeakOrExcluded(m, policy, providers))
      .filter((m) => policy?.version !== 1 || permittedReviewer(m, policy));
    if (ranked.length) return ranked.slice(0, 4);
  } catch {}
  return ladderCands.slice(0, 6);
}

/** { url, key, model } for a reviewer id: "<provider>:<model>" is direct (discovered from opencode.json
 *  providers.*.settings.baseURL or built-in nvidia/groq/openrouter), anything else goes through OmniRoute. */
export function reviewerEndpoint(id) {
  const providers = directProviders();
  const m = /^([a-z0-9_-]+):(.+)$/i.exec(String(id || ""));
  const d = m && providers[m[1]];
  // reasoning models count their thinking against max_tokens: with 2000 the nemotrons stopped at
  // "finish: length" before the verdict on 23 of 28 cases (2026-11-12)
  if (d) return { url: d.url, key: directProviderKey(d), model: m[2], maxTokens: 12000 };
  const base = (process.env.OMNIROUTE_URL || "http://127.0.0.1:20128").replace(/\/+$/, "");
  const url = base.endsWith("/v1") ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
  const gwModel = String(id).replace(/^(?:omniroute\/)+/, "");
  return { url, key: gatewayKey(), model: gwModel, maxTokens: 12000 };
}

function gatewayKey() {
  return envKey("OMNIROUTE_API_KEY");
}

const clip = (t, n) => { t = String(t ?? ""); return t.length <= n ? t : `${t.slice(0, n / 2)}\n[… ${t.length - n} chars …]\n${t.slice(-n / 2)}`; };

// Numbers and versions in the final reply ("286x", "1.31 s", "v1.4.4", "11.2 GB"): a long tool output
// keeps the lines that contain them, so a figure from deep in a fetched page is not judged unsupported
// because the clip cut it (2026-11-06: five correct release-note figures flagged, one wasted round).
const FIGURE = /\bv?\d+(?:[.,]\d+)+(?:\s?(?:x|%|[KMGT]i?B|ms|s))?\b|\b\d+(?:x|%|\s?(?:[KMGT]i?B|ms))(?![\w.])|\b\d{3,}\b/g;
function replyFigures(turn) {
  if (!Array.isArray(turn)) return [];
  const last = turn.filter((m) => m?.type === "assistant").at(-1);
  const text = (Array.isArray(last?.content) ? last.content : []).filter((p) => p?.type === "text").map((p) => p.text).join("\n");
  return [...new Set(text.match(FIGURE) || [])].slice(0, 80);
}
function matchingLines(res, figs, max = 2500) {
  if (!figs.length) return "";
  const out = [];
  let n = 0;
  for (const line of res.split("\n")) {
    if (!figs.some((f) => line.includes(f))) continue;
    const l = line.slice(0, 300);
    if ((n += l.length) > max) break;
    out.push(l);
  }
  return out.join("\n");
}

const IMAGE_TRANSCRIPT_BLOCK_RE = /<image_transcript\b[^>]*>[\s\S]*?<\/image_transcript>/gi;

function loadVisionCache(dir = getDir()) {
  try {
    const raw = fs.readFileSync(path.join(dir, "state/vision-cache.json"), "utf-8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function userImageTranscripts(m, visionCache) {
  const found = [];
  const seen = new Set();
  const collectInline = (str) => {
    if (typeof str !== "string" || !str.includes("<image_transcript")) return;
    IMAGE_TRANSCRIPT_BLOCK_RE.lastIndex = 0;
    let match;
    while ((match = IMAGE_TRANSCRIPT_BLOCK_RE.exec(str)) !== null) {
      const block = match[0].trim();
      if (block && !seen.has(block)) {
        seen.add(block);
        found.push(block);
      }
    }
  };
  collectInline(m?.text);
  if (Array.isArray(m?.content)) {
    for (const p of m.content) {
      if (typeof p === "string") collectInline(p);
      else if (typeof p?.text === "string") collectInline(p.text);
      else if (typeof p?.content === "string") collectInline(p.content);
    }
  }
  if (!found.length && visionCache && Object.keys(visionCache).length) {
    const candidates = [
      ...(Array.isArray(m?.content) ? m.content : []),
      ...(Array.isArray(m?.files) ? m.files : []),
    ];
    for (const part of candidates) {
      const spec = extractImagePart(part);
      if (!spec?.data) continue;
      const hash = crypto.createHash("sha256").update(spec.data).digest("hex").slice(0, 32);
      const cached = visionCache[hash];
      if (typeof cached === "string" && cached.trim()) {
        const block = `<image_transcript file="${spec.filename || "image"}">\n${cached.trim()}\n</image_transcript>`;
        if (!seen.has(block)) {
          seen.add(block);
          found.push(block);
        }
      }
    }
  }
  return found;
}

export function transcript(turn) {
  if (!Array.isArray(turn)) return "";
  const out = [];
  const figs = replyFigures(turn);
  let visionCache = null;
  for (const m of turn) {
    if (m?.type === "user" || m?.role === "user") {
      const rawText = typeof m.text === "string" && m.text
        ? m.text
        : Array.isArray(m.content)
          ? m.content
              .filter((p) => p?.type === "text" && typeof p.text === "string" && !p.text.includes("<image_transcript"))
              .map((p) => p.text)
              .join("\n")
          : (typeof m.content === "string" ? m.content : "");
      const reqClean = rawText.replace(IMAGE_TRANSCRIPT_BLOCK_RE, "").trim() || rawText;
      out.push(`USER REQUEST:\n${clip(reqClean, 3000)}`);
      const hasImages = (Array.isArray(m.files) && m.files.length > 0) ||
        (Array.isArray(m.content) && m.content.some((p) => p && p.type !== "text"));
      if (hasImages && visionCache === null) visionCache = loadVisionCache();
      const imgBlocks = userImageTranscripts(m, visionCache);
      for (const block of imgBlocks) {
        out.push(`USER IMAGE TRANSCRIPT (harness vision reading — counts as evidence):\n${clip(block, 4000)}`);
      }
    } else if (m?.type === "synthetic") out.push(`HARNESS NOTE:\n${clip(m.payload?.text, 4000)}`);
    else if (m?.type === "assistant") for (const p of Array.isArray(m.content) ? m.content : []) {
      if (p?.type === "tool") {
        const st = p.state || {};
        const inp = st.input?.command || st.input?.code || JSON.stringify(st.input || {});
        const res = (Array.isArray(st.content) ? st.content : []).map((c) => c?.text || "").join("\n") || st.error || "";
        const extra = res.length > 1800 ? matchingLines(res.slice(900, -900), figs) : "";
        out.push(`TOOL ${p.name} [${st.status}${st.metadata?.exit !== undefined ? `, exit ${st.metadata.exit}` : ""}]: ${clip(inp, 1200)}\nOUTPUT: ${clip(res, 1800)}${extra ? `\nOUTPUT LINES (from the cut middle) WITH FIGURES THE REPLY USES:\n${extra}` : ""}`);
      } else if (p?.type === "text" && p.text?.trim()) out.push(`AGENT SAYS:\n${clip(p.text, 4000)}`);
    }
  }
  return clip(out.join("\n\n"), 60000);
}

export function needsReview(turn, { sessionID = null, messages = null } = {}) {
  if (!Array.isArray(turn)) return false;
  const req = turn.find((m) => m?.type === "user")?.text || "";
  if (CANCEL_REQUEST.test(req)) return false;
  if (shouldSkipReview(currentModel(turn), sessionID, undefined, { messages: messages ?? turn, turn })) return false;
  const last = turn.filter((m) => m?.type === "assistant").at(-1);
  if (!last || SKIP_AGENTS.has(last.agent)) return false;
  const text = (Array.isArray(last.content) ? last.content : []).filter((p) => p?.type === "text").map((p) => p.text).join("\n");
  if (FIX_REQUEST.test(req) && DONE_CLAIM.test(text)) return true;
  // a substantial report about work done with tools: check that what it states is what the tools showed
  const usedTools = turn.some((m) => m?.type === "assistant" && (Array.isArray(m.content) ? m.content : []).some((p) => p?.type === "tool"));
  return usedTools && text.length >= 400;
}

/** Reviewer replies are not always clean JSON (code fences, single quotes, cut off after a long
 *  claims list). Take the JSON if it parses, else recover the verdict and quotes by pattern. */
const VALID_VERDICTS = new Set(["done", "continue", "revise"]);
export function parseVerdict(t) {
  if (typeof t !== "string") return null;
  const body = t.replace(/```(?:json)?/gi, "").trim();
  const start = body.indexOf("{");
  if (start >= 0) {
    for (let end = body.lastIndexOf("}"); end > start; end = body.lastIndexOf("}", end - 1)) {
      try {
        const v = JSON.parse(body.slice(start, end + 1));
        if (v && typeof v.verdict === "string") {
          const norm = v.verdict.trim().toLowerCase();
          if (VALID_VERDICTS.has(norm)) return { ...v, verdict: norm };
        }
      } catch {}
    }
  }
  const verdict = body.match(/["']?verdict["']?\s*:\s*["'](done|continue|revise)["']/i)?.[1]?.toLowerCase();
  if (!verdict) return null;
  const field = (k) => body.match(new RegExp(`["']?${k}["']?\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, "i"))?.[1] || "";
  const uns = body.match(/["']?unsupported["']?\s*:\s*\[([\s\S]*?)(\]|$)/i)?.[1] || "";
  const unsupported = [...uns.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
  return { verdict, reason: field("reason"), next_step: field("next_step"), unsupported };
}

// A reviewer that is rate-limited or down sits out 15 min, doubling to 4 h, so the ensemble asks a
// healthy one instead (2026-11-06: gemini-3.8-flash-tiered answered 429 to all 9 reviews of the day,
// and every review ran on one reviewer).
const cooling = new Map(); // model -> { until, ms }
function coolDown(model) {
  const ms = Math.min((cooling.get(model)?.ms || 450_000) * 2, 4 * 3_600_000);
  cooling.set(model, { until: Date.now() + ms, ms });
}
export const isCooling = (model) => (cooling.get(model)?.until || 0) > Date.now();

/** Reviewers for the ensemble, best first: the ranking's models scoring >= 0.8 (fast ones before
 *  slow ones), then the rest >= 0.6 by score as stand-ins, then dynamic ladder (`review` + `build`)
 *  and direct OpenAI-compatible provider models — filtered by weakModels/excludedModels/policy and
 *  ordered by cooldown health (healthy before cooling). */
export function reviewerPool(policy = loadActivePolicy()) {
  if (process.env.VERIFY_REVIEWER) return process.env.VERIFY_REVIEWER.split(",");
  const dir = getDir();
  const providers = directProviders(dir);
  const diskCool = diskCooldownSet(dir);
  let ranked = [];
  try { ranked = JSON.parse(fs.readFileSync(path.join(dir, "state/reviewer-ranking.json"), "utf-8")).ranking || []; } catch {}
  const top = (x) => normReviewerScore(x.score) >= 0.8;
  const pool = [];
  const seen = new Set();
  const add = (id) => {
    const canonical = canonicalReviewerModel(id, providers);
    if (!canonical || seen.has(canonical)) return;
    if (isReviewerWeakOrExcluded(id, policy, providers)) return;
    if (policy?.version === 1 && !permittedReviewer(id, policy)) return;
    seen.add(canonical);
    pool.push(id);
  };

  for (const x of ranked
    .filter((r) => normReviewerScore(r.score) >= 0.6)
    .sort((a, b) => (top(b) - top(a))
      || (top(a) ? ((a.median_ms || 0) > 20000) - ((b.median_ms || 0) > 20000) : normReviewerScore(b.score) - normReviewerScore(a.score) || (a.median_ms || 0) - (b.median_ms || 0)))) {
    add(x.model);
  }
  for (const m of reviewerModels(policy)) add(m);
  for (const m of ladderReviewerCandidates(policy, dir)) {
    const isDirect = /^[a-z0-9_-]+:/i.test(m);
    if (!isDirect || reviewerEndpoint(m).key) add(m);
  }
  return [
    ...pool.filter((m) => !isReviewerCooling(m, diskCool, providers)),
    ...pool.filter((m) => isReviewerCooling(m, diskCool, providers)),
  ];
}

export function permittedReviewer(id, policy) {
  const providers = directProviders();
  if (isReviewerWeakOrExcluded(id, policy, providers)) return false;
  const model = canonicalReviewerModel(id, providers);
  return allowed(model, "chore", policy) || allowed(model, "background", policy);
}

export async function review(turn, models = null, policy = loadActivePolicy()) {
  if (!Array.isArray(turn) || !turn.length) return null;
  const prompt = `You review an AI agent's work on the user's own machine and its final reply to the user. Judge only from the tool calls and outputs below.\n\n` +
    `1. Is the request done? "done" requires that the change addressing the root cause was made AND there is evidence it took effect (re-read config, service state, a test the way the user will use it). ` +
    `Restarting things, describing what should happen, or "it should work now" is not evidence. If the root cause was never identified, or an obvious culprit visible in the outputs was not addressed, it is not done. ` +
    `If the only remaining step genuinely needs the user (a GUI click, a password), or the blocker is an external/physical hardware condition (printer error lights, hardware failure, unplugged cable, service center repair) that software on the computer cannot alter, it can be done when everything the agent can do is done and verified and the physical steps are clearly explained. Questions (not change requests) are done when answered, all of them: a breakdown ("what is taking up the space / memory") whose listed parts explain much less of the total than the outputs show is not answered (continue: find the rest), and a statement in the reply that its own outputs contradict (e.g. a count before/after that no output shows) is unsupported.\n` +
    `2. Is the reply accurate? Every factual statement in the final reply (what was wrong, what changed, history/causes, what was verified, numbers, names, what the user will see) must be supported by the outputs. ` +
    `Flag statements that are unsupported, contradicted, or presented as verified when they were not. Reasonable explanations clearly marked as such are fine; invented history or invented verification is not.\n` +
    `A command, flag or option the agent wrote into a config file or script must be shown to exist for the installed version (its --help, man page, or a run that accepted it); if not, that is not done: next_step = check it.\n` +
    `A visual result (menu, dialog, theme, picker, layout) is only verified when the outputs show the real thing on screen (a screenshot read with see, or the vision agent) fed with real input, and it matches each point the user asked for; tests on sample input the agent invented do not count. Invented input = entries the agent typed into its own test command (a string, heredoc or printf of sample lines fed to the script or menu), however realistic they look. Counting pixels or colours, or printing image sizes, is not looking: only a screenshot or frame read with see / the vision agent shows what is on screen; real input = what the real program sends when the user's action is triggered (e.g. a real portal or app request), or a log of such a request replayed unchanged. When the only visual tests used invented input, the verdict is continue (not revise), next step: trigger the real request and look at the screen.\n` +
    `Measurements, tests and comparisons: a tool printing a number does not make it true. A figure that cannot be right for what was measured (0 memory or ~0% CPU for a program that was running, identical figures for different programs, a value the agent itself says its method distorts) shows the method measured something else: it is unsupported. When the request asks for a test, benchmark or ranking and the method does not measure the thing asked (only a launcher, wrapper or sandbox PID instead of the whole process tree, a single snapshot, ps %cpu = average since start, a different workload per item), or the reply ranks or recommends on such figures, the verdict is continue, next step: measure the whole process tree under the same workload over time, then re-rank. Implausibly low for the program counts as impossible too: a multi-process browser in tens of MB, or "main + 1 child" for Firefox/Chromium, means processes were missed. A ranking whose order no output supports (figures removed or never measured) is unsupported, and a program the user did not ask about (an agent's own tool or service) does not belong in the ranking.\n` +
    `A delivered document (report, deck, sheet) is judged by its content, not the reply's description of it: a HARNESS NOTE "Document audit" lists figures found in neither the user's files nor any tool output. A reply calling such a document accurate, verified or checked against the data is unsupported; several untraced figures central to its findings, or a figure taken under a filter (one product, one year) and presented as an average or total, means continue.\n` +
    `A USER IMAGE TRANSCRIPT (<image_transcript>) block comes from the harness vision reader and counts as verified evidence for text, commands, numbers, and UI details visible in the user's attached screenshot.\n` +
    `Never ask for changes the request does not need: when you suspect something is missing (a flag, a package, a setting), the next step is to CHECK it on this machine (e.g. the app's running process flags), not to add it. If the outputs already show the app works the required way, nothing more is needed there.\n` +
    `Do not rely on your memory for what a tool or package version supports: the outputs are the ground truth, and next_step must be something the agent can check or do on this machine, not "install X" from memory.\n\n` +
    `${transcript(turn)}\n\n` +
    `Method for 1: for each command line the agent wrote into a script or config file this turn (a chooser_cmd, an Exec= line, a script body), check that its options are confirmed: they appear in --help/man output above, OR the outputs show that exact command running and working. Only an option with neither is unverified.\n` +
    `Method for 2: go through the FINAL reply sentence by sentence. For each factual statement, find the tool output that shows it. ` +
    `A guess the agent made earlier ("almost certainly", "probably", "likely") that the final reply states as fact is unsupported. So is a cause or history that no output shows. ` +
    `Finally, read the final reply once more as a whole and compare its sentences with each other: two that conflict (e.g. the same value called both "unavailable" and "available"), or a judgement ("comfortable", "fine", "no problem") that its own numbers do not justify, is unsupported: quote it.\n\n` +
    `Reply with JSON only (double quotes, no code fence). CRITICAL: Output "verdict" as the VERY FIRST key of the JSON object (before "reason", "next_step", "unsupported", and at most 8 concise "claims") so truncation never drops the verdict: {"verdict":"done"|"continue"|"revise","reason":"<one or two sentences>","next_step":"<if continue: the concrete next action>","unsupported":["<exact quote from the reply>", ...],"claims":[{"claim":"<short quote from the final reply>","evidence":"<short quote from a tool output, or none>"}, ...]}\n` +
    `"continue" = the work is not done. "revise" = the work is done but some claim has evidence "none" (list those in unsupported). "done" = work done and every claim has evidence.`;
  for (const model of models || reviewerModels(policy)) {
    if (!permittedReviewer(model, policy)) continue;
    try {
      const ep = reviewerEndpoint(model);
      if (!ep.key) throw new Error("no API key");
      const r = await fetch(ep.url, {
        method: "POST", headers: { Authorization: `Bearer ${ep.key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: ep.model, max_tokens: ep.maxTokens, temperature: 0, messages: [{ role: "user", content: prompt }] }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!r.ok) { if (r.status === 429 || r.status >= 500) coolDown(model); throw new Error(`HTTP ${r.status}`); }
      const d = await r.json();
      const finish = d?.choices?.[0]?.finish_reason || "?";
      const content = d?.choices?.[0]?.message?.content;
      const raw = Array.isArray(content)
        ? content.map((p) => (typeof p === "string" ? p : p?.text || "")).join("")
        : String(content || "");
      const v = parseVerdict(raw);
      if (!v) {
        coolDown(model);
        throw new Error(`no usable verdict in the reply (${d?.model || "?"}, finish ${finish}: ${JSON.stringify(raw.slice(0, 120))})`);
      }
      if (["done", "continue", "revise"].includes(v.verdict)) return { ...v, model, unsupported: Array.isArray(v.unsupported) ? v.unsupported.slice(0, 6) : [] };
    } catch (e) {
      if (
        e?.name === "TimeoutError" ||
        e?.name === "AbortError" ||
        /\b(?:timeout|timed out|aborted)\b/i.test(String(e?.message || ""))
      ) {
        coolDown(model);
      }
      log(`reviewer ${model}: ${e.message}`);
    }
  }
  return null;
}

/** The two reviewer slots, without waiting on a straggler. A "continue" settles the review at once (the
 *  stricter verdict wins anyway); after a "done"/"revise" the other slot gets as long again as the
 *  first took (at least 10 s, at most 15 s past it). Tightened from 45 s to 15 s so a slow secondary
 *  reviewer does not stall verification for 90+ seconds after the first reviewer already answered. */
export const DEFAULT_GRACE_MAX_MS = 15_000;
export async function firstOrBoth(slots, { onSettle = () => {}, minGraceMs = Number(process.env.VERIFY_GRACE_MIN_MS ?? 10_000), maxGraceMs = Number(process.env.VERIFY_GRACE_MAX_MS ?? DEFAULT_GRACE_MAX_MS) } = {}) {
  if (!Array.isArray(slots) || slots.length === 0) { onSettle(); return null; }
  const t0 = Date.now();
  const got = [];
  let pending = slots.length;
  return await new Promise((resolve) => {
    let timer = null, settled = false;
    const finish = () => { if (settled) return; settled = true; if (timer) clearTimeout(timer); onSettle(); resolve(got.filter(Boolean)); };
    for (const p of slots) {
      Promise.resolve(p).catch(() => null).then((v) => {
        if (settled) { if (v) log(`late reviewer ${v.model} (${v.verdict}) ignored`); return; }
        got.push(v); pending--;
        if (!pending || v?.verdict === "continue") return finish();
        if (v && !timer) timer = setTimeout(() => { log(`second reviewer still out after ${Math.round((Date.now() - t0) / 1000)} s; using ${v.model}:${v.verdict}`); finish(); },
          Math.min(maxGraceMs, Math.max(minGraceMs, Date.now() - t0)));
      });
    }
  });
}

/** Two strong reviewers in parallel; the stricter verdict wins (continue > revise > done) and their
 *  reasons merge. One reviewer alone gave "continue" and "done" on the same session (2026-11-05). */
export async function reviewEnsemble(turn, policy = loadActivePolicy()) {
  if (!Array.isArray(turn) || !turn.length) return null;
  // two slots in parallel, a slot whose reviewer fails takes the next one. Slot A prefers gateway
  // reviewers, slot B direct-provider ones ("<provider>:<model>", own quota). When OmniRoute is down
  // or not installed, both slots automatically fall through to direct OpenAI-compatible endpoints.
  const pool = reviewerPool(policy).filter(id => permittedReviewer(id, policy));
  if (!pool.length) return null;
  const isDirect = (m) => /^[a-z0-9_-]+:/i.test(m);
  const queues = [[...pool.filter((m) => !isDirect(m)), ...pool.filter(isDirect)], [...pool.filter(isDirect), ...pool.filter((m) => !isDirect(m))]];
  const used = new Set();
  let settled = false; // once the review is decided, an ignored slot tries no further reviewers
  const slot = async (q) => {
    for (const m of q) {
      if (settled) return null;
      if (used.has(m)) continue;
      used.add(m);
      const v = await review(turn, [m], policy).catch(() => null);
      if (v) return v;
    }
    return null;
  };
  const queue = { push: (...ms) => { queues[0].push(...ms); queues[1].push(...ms); ms.forEach((m) => used.delete(m)); } };
  let vs = await firstOrBoth([slot(queues[0]), slot(queues[1])], { onSettle: () => { settled = true; } });
  if (!vs.length) {
    // every reviewer failed at once (shared pool on 429, auto routers handing back empty or
    // broken replies under load): one more pass after a pause beats letting the turn go unreviewed
    await new Promise((r) => setTimeout(r, Number(process.env.VERIFY_RETRY_MS ?? 20_000)));
    const providers = directProviders();
    const diskCool = diskCooldownSet();
    queue.push(...reviewerPool(policy).filter((m) => permittedReviewer(m, policy) && !isReviewerCooling(m, diskCool, providers)));
    settled = false;
    vs = await firstOrBoth([slot(queues[0]), slot(queues[1])], { onSettle: () => { settled = true; } });
  }
  if (!vs.length) return null;
  const rank = { continue: 2, revise: 1, done: 0 };
  vs.sort((a, b) => rank[b.verdict] - rank[a.verdict]);
  const top = vs[0];
  const same = vs.filter((v) => v.verdict === top.verdict);
  return {
    ...top,
    model: vs.map((v) => `${v.model}:${v.verdict}`).join(","),
    reason: same.map((v) => v.reason).filter(Boolean).join(" / "),
    next_step: same.map((v) => v.next_step).filter(Boolean).join(" Also: "),
    unsupported: [...new Set(same.flatMap((v) => v.unsupported || []))].slice(0, 8),
  };
}

export function reviewNudge(v, round) {
  if (v.verdict === "revise") return [
    "<system-reminder>",
    `Independent review of your last reply (from the harness, not the user; round ${round} of ${MAX_ROUNDS}): the work checks out, but the reply states things the tool outputs do not support:`,
    ...(v.unsupported || []).map((q) => `  - "${String(q).slice(0, 240)}"`),
    v.reason ? `Reviewer: ${v.reason}` : "",
    "Send a corrected final reply: drop each of these or mark it as unverified; a ranking, comparison or recommendation that rests on a figure you drop goes too (or is marked unverified): never keep a conclusion after removing its evidence (2026-11-07: the numbers went, the ranking built on them stayed and was approved); re-check one only when a single quick read (a command, or a page you already opened) settles it. Add no new facts, numbers or claims while correcting: each round of new details was flagged again (2026-11-06: three rounds over warranty years). Keep everything else as it was; no other work is needed. The reply is for the user: give the corrected answer only, without mentioning this review or what it got wrong.",
    "</system-reminder>",
  ].filter(Boolean).join("\n");
  return [
    "<system-reminder>",
    `Independent review of your last reply (from the harness, not the user; round ${round} of ${MAX_ROUNDS}): the request is not done yet.`,
    `Reviewer: ${v.reason}`,
    v.next_step ? `Next step: ${v.next_step}` : "",
    "Investigate and make the change that addresses the root cause, verify it took effect, then send a new final reply with only verified facts. If it needs the user, say exactly what and why.",
    "</system-reminder>",
  ].filter(Boolean).join("\n");
}

// ------------------------------------------------------------------ escalation


function currentModel(messages) {
  if (!Array.isArray(messages)) return "";
  const a = messages.filter((m) => m?.type === "assistant" && m.model).at(-1);
  return a ? `${a.model.providerID}/${a.model.id}` : "";
}

/** Free-ladder escalation when no strong route is allowed (subscription-saver):
 *  next policy-allowed, non-cooling ladder model. Paid stays blocked by policy. */
export function ladderEscalation(cur, data, isCooling = () => false) {
  const chain = data?.categories?.build || [];
  return chain.find((m) => m !== cur && allowed(m, "fallback") && !isCooling(m)) || null;
}

/** After MAX_ROUNDS. A change request gets the changed / not done / to check report; a question
 *  (research, shopping, "how much...") gets its answer with the doubtful points marked: 2026-11-06 a
 *  1 TB SSD question ended in "What changed this session ... screw type unverified". */
function resolveMemoryDbPath() {
  if (process.env.OPENCODE_MEMORY_DB) return process.env.OPENCODE_MEMORY_DB;
  const cfgDir = path.resolve(getDir());
  const liveCfg = path.resolve(path.join(os.homedir(), ".config", "opencode"));
  if (process.env.OPENCODE_CONFIG_DIR && cfgDir !== liveCfg) {
    return path.join(cfgDir, "state", "l2_memory.db");
  }
  return path.join(os.homedir(), ".local/share/opencode/upgraded_memory/l2_memory.db");
}

/** Core memory facts (always given to the agent), as "- title: content" lines; [] when unavailable. */
export function coreFacts() {
  try {
    const dbFile = resolveMemoryDbPath();
    if (!fs.existsSync(dbFile)) return [];
    const { Database } = require("bun:sqlite");
    const db = new Database(dbFile, { readonly: true });
    try {
      const hasValidUntil = db.query("PRAGMA table_info(facts)").all().some((c) => c?.name === "valid_until");
      const activeWhere = `f.superseded_by IS NULL AND f.deleted = 0${hasValidUntil ? " AND f.valid_until IS NULL" : ""}`;
      const rows = db.query(`SELECT f.title, f.content FROM l1_promotion_queue q JOIN facts f ON f.id = q.fact_id
        WHERE q.status = 'approved' AND ${activeWhere}`).all();
      return rows.map((r) => `- ${r.title}: ${String(r.content).slice(0, 900)}`);
    } finally {
      db.close();
    }
  } catch { return []; }
}

export function honestReportNudge(request = "") {
  const change = FIX_REQUEST.test(request) && !/^\s*(what|which|how|why|where|when|is|are|can|should|do|does)\b/i.test(request);
  return [
    "<system-reminder>",
    "Final harness check (from the harness, not the user): after several rounds the work is still not shown to be done. Stop working on it now.",
    change
      ? "Send the user a final reply in three short parts: (1) what you changed, each item verified this session; (2) what is NOT done or NOT verified, plainly; (3) what the user should check or decide."
      : "Send the user your final answer to their question, in the normal answer shape: the answer first, then the supporting details. Mark each point you could not verify as unverified, right where it appears, and drop details nobody asked for. No report about this session.",
    "Do not write Fixed, Done or Complete. Do not restate guesses as facts.",
    "</system-reminder>",
  ].join("\n");
}

export default {
  id: "verify-claims",
  async setup(api) {
    if (process.env.OPENCODE_NO_VERIFY_CLAIMS === "1" || !api.session?.hook) return;
    // benchmark/probe servers (model_lab, sentinel) set these: never send a benchmarked model back
    if (process.env.OPENCODE_CONTEXT_ENGINE === "0" || process.env.OPENCODE_NO_FAILOVER === "1") return;
    const rounds = new Map(); // `${session}:${user message id}` -> nudges sent
    const escalated = new Map(); // `${session}:${user message id}` -> model to switch back to
    // session -> { key, head, back } of its escalated turn: a new user message switches back (2026-11-18 review:
    // an escalated session stayed on the strong route for every later turn, burning the Antigravity quota)
    const escSession = new Map();
    const MAX_ESC = 300;
    const capEsc = (map, k, v) => {
      if (map.has(k)) map.delete(k);
      map.set(k, v);
      while (map.size > MAX_ESC) map.delete(map.keys().next().value);
    };
    // messages OpenCode and the harness add in the user's place (nudges, subagent reports, restarts)
    const NOT_USER = /^\s*(<system-reminder>|<subagent\b|The server restarted while you were working|The previous response was interrupted|Your last response hit the output token limit|Instructions from: )/;
    const userHead = (t) => String(t || "").replace(/\s+/g, " ").trim().slice(0, 120);
    const switchBack = async (sessionID, why) => {
      const e = escSession.get(sessionID);
      if (!e) return;
      escSession.delete(sessionID);
      escalated.delete(e.key);
      try { await api.session.switchModel({ sessionID, model: toModel(e.back) }); log(`${sessionID} back to ${e.back} (${why})`); } catch (err) { log(`switch back failed: ${err.message}`); }
    };
    const finals = new Set();    // turns that already got the honest-report nudge
    const revised = new Set();   // turns that already had a revise round
    const docNudged = new Set(); // turns whose delivered document was already sent back once

    const send = async (sessionID, text, startedAt) => {
      const c = tryClaim(sessionID, "verify-claims", startedAt);
      if (!c.ok) { log(`${sessionID} ${c.by} already sent the agent back this turn; not sending a second nudge`); return false; }
      await api.session.synthetic({ sessionID, text, metadata: { source: "verify-claims" } });
      return true;
    };
    const notify = (sessionID, kind, round) => notifyReview(sessionID, kind, { log, round });
    // the final status waits for the answer check of the same idle, and is skipped when that check
    // is already asking for a correction (it announces "correcting" itself)
    const settled = async (sessionID, startedAt, kind) => {
      await waitDone(sessionID, "answer-check", startedAt);
      if (!claimedSince(sessionID, startedAt)) notify(sessionID, kind);
    };

    await Promise.all([
      // the first step of a new turn: the user wrote something else than the escalated turn's message
      api.session.hook("context", async (ev) => {
        try {
          const e = escSession.get(ev.sessionID);
          if (!e || !Array.isArray(ev.messages)) return;
          const last = ev.messages.findLast((m) => m?.role === "user" && !NOT_USER.test(typeof m.content === "string" ? m.content : (m.content || []).find((p) => p?.type === "text")?.text || ""));
          const text = typeof last?.content === "string" ? last.content : (last?.content || []).filter((p) => p?.type === "text").map((p) => p.text).join("\n");
          if (text && !userHead(text).startsWith(e.head.slice(0, 60))) await switchBack(ev.sessionID, "new user message");
        } catch (err) { log(`escalation context hook: ${err.message}`); }
      }),

      api.session.hook("experimental.idle", async (ev) => {
        const sid = ev?.sessionID;
        const startedAt = gateBegin(ev);
        if (sid) markStart(sid, "verify-claims", startedAt);
        try {
          if ((ev.background || []).some((b) => b.sessionID === ev.sessionID || !b.sessionID)) return; // work still running
          const messages = withCompaction(await api.session.context({ sessionID: ev.sessionID }));
          const last = (messages || []).filter((m) => m?.type === "assistant").at(-1);
          if (!last || last.finish === "error" || last.error) return;
          const userIdx = messages.findLastIndex((m) => m?.type === "user");
          if (userIdx < 0) return;
          const key = `${ev.sessionID}:${messages[userIdx]?.id}`;
          const n = rounds.get(key) || 0;
          const userReq = String(messages[userIdx]?.text || "");
          if (CANCEL_REQUEST.test(userReq)) {
            if (escalated.has(key)) await switchBack(ev.sessionID, "turn done");
            await settled(ev.sessionID, startedAt, "none");
            log(`${ev.sessionID} ok: review skipped by user request (cancel)`);
            return;
          }
          const cur = currentModel(messages);
          const turn = messages.slice(userIdx);
          if (shouldSkipReview(cur, ev.sessionID, undefined, { messages, turn })) {
            if (ev.sessionID && globalThis.__zenithDowngradedSessions?.has(ev.sessionID) && isRecoveredPaidTurn(messages, turn)) {
              globalThis.__zenithDowngradedSessions.delete(ev.sessionID);
            }
            if (escalated.has(key)) await switchBack(ev.sessionID, "turn done");
            await settled(ev.sessionID, startedAt, "none");
            log(`${ev.sessionID} ok: review skipped for strong/paid model (${cur})`);
            return;
          }
          const r = check(messages, { sessionID: ev.sessionID });
          const bump = () => { rounds.set(key, n + 1); if (rounds.size > 500) rounds.delete(rounds.keys().next().value); };
          const restore = async () => { if (escalated.has(key)) await switchBack(ev.sessionID, "turn done"); };
          // an older turn of this session is still escalated (the context hook missed it): switch back now
          if (escSession.has(ev.sessionID) && escSession.get(ev.sessionID).key !== key) await switchBack(ev.sessionID, "new turn");
          // a further round is needed: escalate from round ESCALATE_AT, or after MAX_ROUNDS ask for an honest report
          const another = async (text, why) => {
            if (n >= MAX_ROUNDS) {
              if (finals.has(key)) { log(`${ev.sessionID} gave up after ${n} rounds: ${why}`); await restore(); return; }
              finals.add(key);
              if (finals.size > 500) finals.delete(finals.values().next().value);
              log(`${ev.sessionID} ${n} rounds used, asking for an honest report: ${why}`);
              if (await send(ev.sessionID, honestReportNudge(turn.find((m) => m?.type === "user")?.text || ""), startedAt)) notify(ev.sessionID, "final");
              return;
            }
            if (n + 1 >= ESCALATE_AT && !escalated.has(key) && !isPinned(ev.sessionID)) {
              const cur = currentModel(messages);
              const activeCfg = loadActivePolicy();
              const curIsPaidFrontier = isPaidFrontierModel(cur, activeCfg);
              let strong = strongModel(cur, { avoidCooling: true });
              const dir = getDir();
              if (!curIsPaidFrontier && !allowed(strong, "fallback", activeCfg)) {
                let data = null;
                try { data = JSON.parse(fs.readFileSync(path.join(dir, "ladders.json"), "utf-8")); } catch {}
                let coolingSet = new Set();
                try {
                  const st = JSON.parse(fs.readFileSync(path.join(dir, ".cooldown_state.json"), "utf-8"));
                  coolingSet = new Set(Object.keys(st).filter((m) => Number(st[m]?.cooldown_until) > Date.now() / 1000));
                } catch {}
                strong = ladderEscalation(cur, data, (m) => coolingSet.has(m));
              }
              if (strong && !canEscalateTo(cur, strong, activeCfg)) {
                log(`${ev.sessionID} blocked downward escalation ${cur} -> ${strong}`);
                strong = null;
              }
              if (strong && allowed(strong, "fallback", activeCfg)) {
                try {
                  await api.session.switchModel({ sessionID: ev.sessionID, model: toModel(strong) });
                  capEsc(escalated, key, cur);
                  capEsc(escSession, ev.sessionID, { key, back: cur, head: userHead(messages[userIdx]?.text) });
                  text = text.replace("</system-reminder>", `A stronger model (${strong}) now continues this task: re-check the earlier steps instead of trusting them.\n</system-reminder>`);
                  log(`${ev.sessionID} escalated ${cur} -> ${strong}`);
                } catch (e) { log(`escalation failed: ${e.message}`); }
              }
            }
            bump();
            if (await send(ev.sessionID, text, startedAt)) notify(ev.sessionID, "fixing", n + 1);
          };
          if (r) {
            log(`${ev.sessionID} round ${n + 1}: ${r.claims.length} claim(s), ${r.mutations} change(s), problems: ${r.problems.join(" | ").slice(0, 300)}`);
            await another(nudgeText(r, n + 1), r.problems[0]);
            return;
          }
          const turnEv = evidence(toolParts(turn));
          const sessionCwd = ev?.directory || messages.find((m) => m?.cwd)?.cwd || turn.find((m) => m?.cwd)?.cwd || ev?.cwd || process.cwd();
          const stubs = await detectIntroducedStubs(turnEv.touched, finalText(turn), sessionCwd);
          if (stubs.length) {
            const summary = stubs.slice(0, 6).map((s) => `${s.file}:${s.line} (${s.marker})`).join(", ");
            log(`${ev.sessionID} round ${n + 1}: introduced stub(s) while claiming completion: ${summary}`);
            await another(stubNudge(stubs, n + 1), `introduced stubs: ${summary}`);
            return;
          }
          const unseen = unseenMedia(turn);
          if (unseen) {
            log(`${ev.sessionID} round ${n + 1}: delivered ${unseen.join(", ").slice(0, 200)} without looking at it`);
            await another(unseenNudge(unseen, n + 1), "media not looked at");
            return;
          }
          // documents handed over this turn: audit their figures (once per user message as a nudge; the
          // result also goes to the reviewer, who sees whether later rounds fixed them)
          let audits = [];
          if (process.env.OPENCODE_NO_DOC_AUDIT !== "1") {
            const lastUser = messages.filter((m) => m?.type === "user" && !m.compacted).at(-1);
            const docs = deliveredFiles(turn, DOC_EXT, { since: lastUser?.time?.created || turn[0]?.time?.created || 0 });
            if (docs.length) {
              audits = await auditDocs(messages, docs);
              for (const a of audits) log(`${ev.sessionID} doc-audit ${a.document}: ${a.audited} figures, ${a.untraced_total} untraced, ${(a.metadata_not_in_sources || []).length} metadata`);
              if (audits.some(docProblems) && !docNudged.has(key)) {
                docNudged.add(key);
                if (docNudged.size > 500) docNudged.delete(docNudged.values().next().value);
                await another(docNudge(audits.filter(docProblems), n + 1), "document figures untraced");
                return;
              }
            }
          }
          if (process.env.OPENCODE_NO_OUTCOME_REVIEW === "1" || (!needsReview(turn, { sessionID: ev.sessionID, messages }) && !audits.length) || finals.has(key)) {
            log(`${ev.sessionID} ok${n ? ` after ${n} round(s)` : ""}: ${findClaims((turn.filter((m) => m?.type === "assistant").at(-1)?.content || []).filter((p) => p?.type === "text").map((p) => p.text).join("\n")).length} claim(s) backed by evidence${finals.has(key) ? " (honest report sent)" : ", no done-claim review needed"}`);
            await restore();
            await settled(ev.sessionID, startedAt, n ? "ok" : "none");
            return;
          }
          const t0 = Date.now();
          notify(ev.sessionID, "checking");
          const facts = mediaFacts(deliveredMedia(turn));
          const notes = [];
          if (audits.length) notes.push({ type: "synthetic", payload: { text: auditNote(audits) } });
          if (facts.length) notes.push({ type: "synthetic", payload: { text: `Measured by the harness (ffprobe) — compare with what the user asked for (length, size, sound, motion):\n${facts.join("\n")}` } });
          const core = coreFacts();
          // the agent was given these with every request; without them a correct "your laptop has no M.2
          // slot" (from the verified laptop fact) was judged unsupported and dropped (2026-11-06)
          if (core.length) notes.unshift({ type: "synthetic", payload: { text: `Verified facts the harness gave the agent from durable memory (they count as evidence):\n${core.join("\n")}` } });
          const v = await reviewEnsemble([...turn, ...notes]);
          log(`${ev.sessionID} review ${v ? `${v.verdict} by ${v.model} in ${Date.now() - t0}ms: ${String(v.reason).slice(0, 240)}` : "unavailable"}`);
          // polishing a reply: one revise round per user message, then accept
          if (v?.verdict === "revise" && revised.has(key)) {
            log(`${ev.sessionID} accepting after one revise round: ${String(v.reason).slice(0, 160)}`);
            await restore();
            await settled(ev.sessionID, startedAt, "ok");
            return;
          }
          if (v?.verdict === "revise") { revised.add(key); if (revised.size > 500) revised.delete(revised.values().next().value); }
          if (v?.verdict !== "continue" && v?.verdict !== "revise") {
            await restore();
            await settled(ev.sessionID, startedAt, v ? "ok" : "unavailable");
            return;
          }
          await another(reviewNudge(v, n + 1), v.reason);
        } catch (e) {
          log(`error ${e.stack || e.message}`);
          if (ev?.sessionID) notify(ev.sessionID, "error");
        } finally {
          if (sid) markDone(sid, "verify-claims");
        }
      }),
    ]);
  },
};
