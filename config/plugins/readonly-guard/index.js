// Read-only guard: programmatic disk-mutation protection for read-only agents
// (`explorer`, `quick`, `verifier`, `planner`, `plan`, `reviewer`, `code-reviewer`,
// `security-reviewer`, `database-reviewer`, `architect`, `docs-lookup`, `comment-sicko`,
// `thermo-review`, `thermo-quality-review`, and any custom agent with `edit: deny`).
//
// Enforces read-only execution across all three OpenCode v2.7.0+ tool channels:
//   1. Direct & Code-Mode-inner (`codemode: true`) file mutation tools (`hashline_edit`, `edit`, `write`, `patch`, `multiedit`, `apply_patch`).
//   2. Code Mode `execute` scripts invoking mutating `tools[...]` or `fs.*`/`Bun.write` APIs.
//   3. Shell/bash commands with output redirections (`>`, `>>`, `>|`, `&>`, `<>`), in-place editors
//      (`sed -i`, `perl -i`, `awk -i inplace`, `--fix`), destructive utilities (`rm`, `mv`, `cp`,
//      `chmod`, `chown`, `truncate`, `dd`, `tee`, `mkdir`, `touch`, `ln`, `patch`, mutating `git`),
//      command substitutions (`$(...)`, `` `...` ``), heredocs, and inline interpreter writes (`python -c`, `node -e`).
//
// Off: OPENCODE_NO_READONLY_GUARD=1.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const SELF_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const IS_REPO_CHECKOUT = fs.existsSync(path.join(SELF_DIR, "..", ".git"));
const configDir = () => path.resolve(process.env.OPENCODE_CONFIG_DIR || SELF_DIR);
const logFile = () => path.join(configDir(), "context-engine.log");

export const TAG = "[harness readonly guard";

export const BUILTIN_READONLY_AGENTS = new Set([
  "plan",
  "planner",
  "explore",
  "explorer",
  "review",
  "reviewer",
  "quick",
  "verifier",
  "architect",
  "docs-lookup",
  "code-reviewer",
  "security-reviewer",
  "database-reviewer",
  "comment-sicko",
  "thermo-review",
  "thermo-quality-review",
]);

const MUTATING_TOOLS = new Set([
  "edit",
  "write",
  "patch",
  "multiedit",
  "apply_patch",
  "hashline_edit",
  "create_file",
  "delete_file",
  "notebook_edit",
]);

const MAX_SESSIONS = 500;
const sessionAgents = new Map(); // sessionID -> agentName
const agentPermCache = new Map(); // filePath -> { mtimeMs, readonly }

function log(msg) {
  if (!process.env.OPENCODE_CONFIG_DIR && IS_REPO_CHECKOUT) return;
  try {
    fs.appendFileSync(logFile(), `[${new Date().toISOString()}] readonly-guard ${msg}\n`);
  } catch {}
}

function capMap(map, key, val, max = MAX_SESSIONS) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > max) map.delete(map.keys().next().value);
}

export function dbPath() {
  if (process.env.OPENCODE_DB_PATH) return process.env.OPENCODE_DB_PATH;
  const cfg = configDir();
  const liveCfg = path.resolve(path.join(os.homedir(), ".config", "opencode"));
  if (process.env.OPENCODE_CONFIG_DIR && cfg !== liveCfg) {
    const candidate = path.join(cfg, "state", "opencode.db");
    if (fs.existsSync(candidate)) return candidate;
  }
  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local/share");
  return path.join(dataHome, "opencode/opencode.db");
}

function openReadonlySqlite(file) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    const { Database } = require("bun:sqlite");
    const db = new Database(file, { readonly: true });
    return {
      get: (sql, ...params) => db.query(sql).get(...params),
      all: (sql, ...params) => db.query(sql).all(...params),
      close: () => db.close(),
    };
  } catch {
    try {
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(file, { readOnly: true });
      return {
        get: (sql, ...params) => db.prepare(sql).get(...params),
        all: (sql, ...params) => db.prepare(sql).all(...params),
        close: () => db.close(),
      };
    } catch {
      return null;
    }
  }
}

export function setSessionAgent(sessionID, agentName) {
  if (!sessionID) return;
  if (!agentName || typeof agentName !== "string") {
    sessionAgents.delete(sessionID);
    return;
  }
  capMap(sessionAgents, String(sessionID), agentName.trim());
}

export function getSessionAgent(sessionID) {
  if (!sessionID) return "";
  return sessionAgents.get(String(sessionID)) || "";
}

export function clearSessionAgents() {
  sessionAgents.clear();
  agentPermCache.clear();
}

function evaluateEditPermissions(rules) {
  if (!Array.isArray(rules) || !rules.length) return null;
  let verdict = null;
  for (const r of rules) {
    if (!r || typeof r !== "object") continue;
    const action = String(r.action || "").trim().toLowerCase();
    const resource = r.resource == null ? "*" : String(r.resource).trim();
    const effect = String(r.effect || "").trim().toLowerCase();
    if ((action === "edit" || action === "*") && (resource === "*" || resource === "**")) {
      if (effect === "deny") verdict = true;
      else if (effect === "allow") verdict = false;
    }
  }
  return verdict;
}

function parseFrontmatterEditDeny(raw) {
  const fm = String(raw || "").match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!fm) return null;
  const lines = fm[1].split(/\r?\n/);
  let inPerms = false;
  const rules = [];
  let cur = null;
  for (const line of lines) {
    if (/^permissions\s*:/.test(line)) {
      inPerms = true;
      continue;
    }
    if (inPerms) {
      if (/^\S/.test(line)) break;
      const itemMatch = line.match(/^\s*-\s*(\w+)\s*:\s*(.*)$/);
      if (itemMatch) {
        if (cur) rules.push(cur);
        cur = { [itemMatch[1]]: itemMatch[2].trim().replace(/^["']|["']$/g, "") };
        continue;
      }
      const propMatch = line.match(/^\s+(\w+)\s*:\s*(.*)$/);
      if (propMatch && cur) {
        cur[propMatch[1]] = propMatch[2].trim().replace(/^["']|["']$/g, "");
      }
    }
  }
  if (cur) rules.push(cur);
  return evaluateEditPermissions(rules);
}

function inspectAgentMarkdown(agentName, cfgDir) {
  if (!agentName || typeof agentName !== "string" || /[/\\]/.test(agentName)) return null;
  const dirs = cfgDir === SELF_DIR ? [cfgDir] : [cfgDir, SELF_DIR];
  for (const base of dirs) {
    const file = path.join(base, "agents", `${agentName}.md`);
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      continue;
    }
    const cached = agentPermCache.get(file);
    if (cached && cached.mtimeMs === st.mtimeMs) return cached.readonly;
    try {
      const raw = fs.readFileSync(file, "utf8");
      const readonly = parseFrontmatterEditDeny(raw);
      capMap(agentPermCache, file, { mtimeMs: st.mtimeMs, readonly }, 200);
      return readonly;
    } catch {}
  }
  return null;
}

/**
 * Determine whether `agentName` (or an explicit `permissions` rule array) is read-only.
 */
export function isReadOnlyAgent(agentName, { configDir: cfgOverride, permissions } = {}) {
  const permVerdict = evaluateEditPermissions(permissions);
  if (permVerdict === true) return true;

  const clean = String(agentName || "").trim();
  if (!clean) return permVerdict === true;

  const lower = clean.toLowerCase();
  const dir = cfgOverride ? path.resolve(cfgOverride) : configDir();
  const mdVerdict = inspectAgentMarkdown(clean, dir) ?? (lower !== clean ? inspectAgentMarkdown(lower, dir) : null);
  if (mdVerdict !== null) return mdVerdict;

  if (permVerdict === false) return false;
  return BUILTIN_READONLY_AGENTS.has(lower);
}

function querySessionAgentFromDb(sessionID) {
  if (!sessionID) return { agent: "", permissions: null };
  const db = openReadonlySqlite(dbPath());
  if (!db) return { agent: "", permissions: null };
  try {
    const row = db.get("SELECT agent, permission FROM session_v2 WHERE id = ?", sessionID);
    let permissions = null;
    if (row?.permission && typeof row.permission === "string") {
      try {
        permissions = JSON.parse(row.permission);
      } catch {}
    }
    let agent = typeof row?.agent === "string" ? row.agent.trim() : "";
    if (!agent) {
      const msgs = db.all(
        "SELECT data FROM session_message WHERE session_id = ? AND type IN ('assistant', 'user') ORDER BY seq DESC LIMIT 5",
        sessionID
      );
      for (const m of msgs || []) {
        try {
          const parsed = JSON.parse(m.data);
          if (typeof parsed?.agent === "string" && parsed.agent.trim()) {
            agent = parsed.agent.trim();
            break;
          }
        } catch {}
      }
    }
    if (agent) setSessionAgent(sessionID, agent);
    return { agent, permissions };
  } catch {
    return { agent: "", permissions: null };
  } finally {
    try { db.close(); } catch {}
  }
}

export function resolveEventAgent(e) {
  const direct = typeof e?.agent === "string" ? e.agent.trim() : "";
  if (direct) {
    if (e?.sessionID) setSessionAgent(e.sessionID, direct);
    return { agent: direct, permissions: Array.isArray(e?.permissions) ? e.permissions : null };
  }
  const sid = e?.sessionID;
  if (sid) {
    const cached = getSessionAgent(sid);
    if (cached) {
      return { agent: cached, permissions: Array.isArray(e?.permissions) ? e.permissions : null };
    }
    const fromDb = querySessionAgentFromDb(sid);
    if (fromDb.agent || fromDb.permissions) {
      return {
        agent: fromDb.agent,
        permissions: Array.isArray(e?.permissions) ? e.permissions : fromDb.permissions,
      };
    }
  }
  return { agent: "", permissions: Array.isArray(e?.permissions) ? e.permissions : null };
}

// ------------------------------------------------------------------ Inline interpreter code scanners

const PYTHON_MUTATION_PATTERNS = [
  { re: /\.\s*open\s*\(\s*b?(["'])(?:[rwaxbtU+]*[wax+][rwaxbtU+]*|[wax][:|][\w*]*)\1/, why: "Python .open() in write/append/create mode" },
  { re: /\b(?:open|FileIO|ZipFile)\s*\((?:[^()]*|\([^()]*\))*?(?:,\s*|\bmode\s*=\s*)b?(["'])(?:[rwaxbtU+]*[wax+][rwaxbtU+]*|[wax][:|][\w*]*)\1/, why: "Python file open in write/append/create mode" },
  { re: /\b(?:shelve|dbm)\s*\.\s*open\s*\((?![^)]*(?:,\s*|\bflag\s*=\s*)(["'])r\1)/, why: "Python shelve/dbm open without read-only flag='r'" },
  { re: /(?:\bos|\))\s*\.\s*open\s*\([^)]*\bO_(?:WRONLY|RDWR|CREAT|APPEND|TRUNC|TMPFILE)\b/, why: "Python os.open with write/create flags" },
  { re: /\.\s*(?:write_text|write_bytes|unlink|rmdir|mkdir|rename|replace|touch|chmod|lchmod|symlink_to|hardlink_to|link_to)\s*\(/, why: "Python pathlib mutation method" },
  { re: /(?:\bos|\))\s*\.\s*(?:remove|unlink|rmdir|removedirs|rename|renames|replace|mkdir|makedirs|truncate|ftruncate|chmod|fchmod|lchmod|chown|fchown|lchown|utime|symlink|link|mkfifo|mknod|setxattr|removexattr|system|popen|spawn[lv]p?e?|posix_spawnp?|exec[lv]p?e?)\s*\(/, why: "Python os filesystem/process mutation" },
  { re: /(?:\bshutil|\))\s*\.\s*(?:rmtree|move|copy|copy2|copyfile|copytree|copymode|copystat|chown|make_archive|unpack_archive)\s*\(/, why: "Python shutil filesystem mutation" },
  { re: /(?:\bsubprocess|\))\s*\.\s*(?:run|Popen|call|check_call|check_output)\s*\(|__import__\s*\(\s*["'](?:subprocess|_posixsubprocess|pty|ctypes)["']\s*\)/, why: "Python subprocess execution inside read-only agent" },
  { re: /\b_posixsubprocess\b|\bctypes\b/, why: "Python low-level process/FFI module inside read-only agent" },
  { re: /(?:\btempfile|\))\s*\.\s*(?:NamedTemporaryFile|SpooledTemporaryFile|TemporaryDirectory|mkstemp|mkdtemp)\s*\(/, why: "Python tempfile creation" },
];

export function detectPythonCodeViolation(code) {
  const src = String(code || "");
  if (!src.trim()) return null;
  for (const { re, why } of PYTHON_MUTATION_PATTERNS) {
    if (re.test(src)) return why;
  }
  // Check sqlite3.connect / _sqlite3.connect / sqlite3.Connection unless explicitly :memory: or (file:...?mode=ro AND uri=True)
  for (const m of src.matchAll(/\b_?sqlite3\s*\.\s*(?:connect|Connection)\s*\(([^)]*)\)/g)) {
    const callArgs = (m[1] || "").trim();
    if (/^(["']):memory:\1(?:\s*,[\s\S]*)?$/.test(callArgs)) continue;
    const fileUriMatch = callArgs.match(/^(?:f?(?:["'])|\(?["'])file:[^"']*[?&]mode=ro(?:&|["'])/);
    const hasUriTrue = /\buri\s*=\s*True\b/.test(callArgs);
    if (fileUriMatch && hasUriTrue) continue;
    return `Python sqlite3.connect(${callArgs.slice(0, 60)}) requires ':memory:' or 'file:...?mode=ro' with uri=True`;
  }
  return null;
}

const JS_MUTATION_PATTERNS = [
  { re: /\b(?:writeFileSync|appendFileSync|rmSync|unlinkSync|rmdirSync|mkdirSync|mkdtempSync|renameSync|copyFileSync|cpSync|truncateSync|ftruncateSync|chmodSync|chownSync|symlinkSync|linkSync|utimesSync|createWriteStream)\s*\(/, why: "JS/Node sync fs mutation call" },
  { re: /(?:(?:\b(?:fs|fsPromises|promises)|\))\s*\.\s*)(?:writeFile|appendFile|rm|unlink|rmdir|mkdir|mkdtemp|rename|copyFile|cp|truncate|ftruncate|chmod|chown|symlink|link|utimes)\s*\(/, why: "JS/Node fs mutation call" },
  { re: /(?:require\s*\(\s*["'](?:node:)?fs(?:\/promises)?["']\s*\)|from\s+["'](?:node:)?fs(?:\/promises)?["']|import\s*\(\s*["'](?:node:)?fs(?:\/promises)?["']\s*\))[\s\S]*?\b(?:writeFile|appendFile|unlink|rmdir|mkdir|mkdtemp|rename|copyFile|cp|truncate|ftruncate|chmod|chown|symlink|link)\s*\(/, why: "JS/Node imported fs mutation call" },
  { re: /\bBun\s*\.\s*(?:write|spawn|spawnSync)\s*\(/, why: "Bun file/process mutation call" },
  { re: /\bDeno\s*\.\s*(?:writeTextFile|writeFile|remove|mkdir|rename|copyFile|chmod|truncate)\w*\s*\(/, why: "Deno fs mutation call" },
  { re: /\bchild_process\b|\b(?:execSync|execFileSync|spawnSync)\s*\(/, why: "JS child_process execution inside read-only agent" },
];

export function detectJsCodeViolation(code) {
  const src = String(code || "");
  if (!src.trim()) return null;
  for (const { re, why } of JS_MUTATION_PATTERNS) {
    if (re.test(src)) return why;
  }
  return null;
}

function detectPerlRubyViolation(code) {
  const src = String(code || "");
  if (!src.trim()) return null;
  if (/\bopen\s*\([^;]*[>+|]/.test(src)) return "inline script open() in write/pipe mode";
  if (/\b(?:unlink|rename|mkdir|rmdir|chmod|chown|truncate|symlink|link|utime|system|exec)\b/.test(src)) {
    return "inline script filesystem/process mutation";
  }
  if (/\b(?:File|IO)\s*\.\s*(?:write|binwrite|open|delete|unlink|rename|chmod|truncate)\b|\bFileUtils\b/.test(src)) {
    return "Ruby File/FileUtils mutation";
  }
  return null;
}

// ------------------------------------------------------------------ Shell command analyzer

/**
 * Strip heredoc bodies from a shell script while pairing each heredoc body
 * with the header line where `<<` appeared, so data inside `cat <<'EOF'` is never
 * misclassified as shell commands while `python3 - <<'PY'` / `bash <<'SH'` bodies ARE audited.
 */
function extractHeredocs(command) {
  const lines = String(command || "").split(/\r?\n/);
  const cleanLines = [];
  const heredocs = []; // { headerLine, body }

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    cleanLines.push(line);

    // Find unquoted `<<` or `<<-` (not `<<<` here-string) on `line`
    const markers = [];
    let quote = "";
    for (let j = 0; j < line.length; j++) {
      const c = line[j];
      if (quote) {
        if (c === "\\" && quote === '"') j++;
        else if (c === quote) quote = "";
        continue;
      }
      if (c === "\\") { j++; continue; }
      if (c === "'" || c === '"') { quote = c; continue; }
      if (c === "#" && (j === 0 || /\s/.test(line[j - 1]))) break;
      if (c === "<" && line[j + 1] === "<" && line[j + 2] !== "<") {
        let k = j + 2;
        const stripTabs = line[k] === "-";
        if (stripTabs) k++;
        while (k < line.length && /[ \t]/.test(line[k])) k++;
        let delim = "";
        let quotedDelim = false;
        if (line[k] === "'" || line[k] === '"') {
          quotedDelim = true;
          const q = line[k++];
          while (k < line.length && line[k] !== q) delim += line[k++];
          if (line[k] === q) k++;
        } else {
          if (line[k] === "\\") {
            quotedDelim = true;
            k++;
          }
          while (k < line.length && /[^\s;&|<>()]/.test(line[k])) delim += line[k++];
        }
        if (delim) {
          markers.push({ delim, stripTabs, quotedDelim });
          j = k - 1;
        }
      }
    }

    i++;
    for (const { delim, stripTabs, quotedDelim } of markers) {
      const bodyLines = [];
      while (i < lines.length) {
        const candidate = stripTabs ? lines[i].replace(/^\t+/, "") : lines[i];
        i++;
        if (candidate === delim) break;
        bodyLines.push(lines[i - 1]);
      }
      heredocs.push({ headerLine: line, body: bodyLines.join("\n"), quotedDelim });
    }
  }

  return { strippedCommand: cleanLines.join("\n"), heredocs };
}

/**
 * Extract unquoted and double-quoted `$(...)`, `` `...` ``, and `>(...)` command substitutions.
 * Single-quoted `'$(...)'` is literal text in POSIX shell and is ignored.
 */
function extractCommandSubstitutions(text) {
  const subs = [];
  const src = String(text || "");
  let quote = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote === "'") {
      if (c === "'") quote = "";
      continue;
    }
    if (c === "\\") {
      i++;
      continue;
    }
    if (!quote && c === "#" && (i === 0 || /\s/.test(src[i - 1]))) {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === "'" && !quote) {
      quote = "'";
      continue;
    }
    if (c === '"') {
      quote = quote === '"' ? "" : '"';
      continue;
    }
    // `$(...)` or process substitution `>(...)`
    if ((c === "$" && src[i + 1] === "(" && src[i + 2] !== "(") || (!quote && c === ">" && src[i + 1] === "(")) {
      let depth = 1;
      let innerQuote = "";
      let j = i + 2;
      for (; j < src.length && depth > 0; j++) {
        const ch = src[j];
        if (innerQuote === "'") {
          if (ch === "'") innerQuote = "";
          continue;
        }
        if (ch === "\\") { j++; continue; }
        if (ch === "'" && !innerQuote) { innerQuote = "'"; continue; }
        if (ch === '"') { innerQuote = innerQuote === '"' ? "" : '"'; continue; }
        if (ch === "(") depth++;
        else if (ch === ")") depth--;
      }
      subs.push(src.slice(i + 2, Math.max(i + 2, j - 1)));
      i = j - 1;
      continue;
    }
    // Backtick substitution `` `...` ``
    if (c === "`") {
      let j = i + 1;
      let buf = "";
      for (; j < src.length; j++) {
        if (src[j] === "\\") {
          if (src[j + 1] === "`" || src[j + 1] === "\\" || src[j + 1] === "$") {
            buf += src[j + 1];
            j++;
            continue;
          }
        }
        if (src[j] === "`") break;
        buf += src[j];
      }
      subs.push(buf);
      i = j;
    }
  }
  return subs;
}

function splitShellSegmentsWithMeta(text) {
  const out = [];
  const src = String(text || "");
  let cur = "";
  let quote = "";
  let parenDepth = 0;
  let pipedStdin = false;

  const pushSeg = (nextPiped) => {
    const trimmed = cur.trim();
    if (trimmed) {
      out.push({ text: trimmed, pipedStdin });
    }
    cur = "";
    pipedStdin = nextPiped;
  };

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      cur += c;
      if (c === "\\" && quote === '"') cur += src[++i] ?? "";
      else if (c === quote) quote = "";
      continue;
    }
    if (c === "\\") {
      cur += c + (src[++i] ?? "");
      continue;
    }
    if (c === "#" && (i === 0 || /[\s;|&()]/.test(src[i - 1]))) {
      while (i < src.length && src[i] !== "\n") i++;
      if (i < src.length) pushSeg(false);
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      cur += c;
      continue;
    }
    // Track `$(...)` so semicolons inside `$(...)` don't prematurely split the outer command
    if (c === "$" && src[i + 1] === "(") {
      parenDepth++;
      cur += "$(";
      i++;
      continue;
    }
    if (parenDepth > 0) {
      if (c === "(") parenDepth++;
      else if (c === ")") parenDepth--;
      cur += c;
      continue;
    }
    if (c === "(" || c === ")") {
      pushSeg(false);
      continue;
    }
    if (
      c === ";" ||
      c === "\n" ||
      (c === "|" && src[i - 1] !== ">") ||
      (c === "&" && !/[<>]/.test(src[i - 1] || "") && src[i + 1] !== ">")
    ) {
      if (c === "&" && /\d/.test(src[i - 1] || "") && src[i - 2] === ">") {
        cur += c;
        continue;
      }
      const isDouble = (c === "|" || c === "&") && src[i + 1] === c;
      const isPipe = c === "|" && !isDouble;
      pushSeg(isPipe);
      if (isDouble) i++;
      continue;
    }
    cur += c;
  }
  pushSeg(false);
  return out;
}

function splitShellSegments(text) {
  return splitShellSegmentsWithMeta(text).map((s) => s.text);
}

/**
 * Tokenize one simple shell command into `{ value, quoted, hasDynamicExpansion }` word tokens
 * and `{ op }` redirection operator tokens (`>`, `>>`, `>|`, `&>`, `&>>`, `2>`, `<>`, `>&`, `<`, `<<<`, etc.).
 */
function tokenizeShellSegment(seg) {
  const tokens = [];
  let cur = "";
  let hasQuote = false;
  let hasDynamicExpansion = false;
  const flush = () => {
    if (cur.length > 0 || hasQuote) {
      tokens.push({ value: cur, quoted: hasQuote, hasDynamicExpansion });
      cur = "";
      hasQuote = false;
      hasDynamicExpansion = false;
    }
  };

  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (c === "'") {
      hasQuote = true;
      i++;
      while (i < seg.length && seg[i] !== "'") cur += seg[i++];
      continue;
    }
    if (c === '"') {
      hasQuote = true;
      i++;
      while (i < seg.length && seg[i] !== '"') {
        if (seg[i] === "\\" && i + 1 < seg.length && /["\\$`]/.test(seg[i + 1])) {
          cur += seg[++i];
        } else {
          if (seg[i] === "$" || seg[i] === "`") hasDynamicExpansion = true;
          cur += seg[i];
        }
        i++;
      }
      continue;
    }
    if (c === "\\") {
      hasQuote = true;
      if (i + 1 < seg.length) cur += seg[++i];
      continue;
    }
    if (/\s/.test(c)) {
      flush();
      continue;
    }
    if (c === "$" || c === "`") {
      hasDynamicExpansion = true;
    }
    // Check redirection operators outside quotes
    if (c === ">" || c === "<" || (c === "&" && seg[i + 1] === ">")) {
      let fdPrefix = "";
      if (!hasQuote && /^\d+$/.test(cur) && (c === ">" || c === "<")) {
        fdPrefix = cur;
        cur = "";
      } else {
        flush();
      }
      let op = "";
      if (c === "&" && seg[i + 1] === ">" && seg[i + 2] === ">") { op = "&>>"; i += 2; }
      else if (c === "&" && seg[i + 1] === ">") { op = "&>"; i += 1; }
      else if (c === ">" && seg[i + 1] === ">") { op = ">>"; i += 1; }
      else if (c === ">" && seg[i + 1] === "|") { op = ">|"; i += 1; }
      else if (c === ">" && seg[i + 1] === "&") { op = ">&"; i += 1; }
      else if (c === "<" && seg[i + 1] === "<" && seg[i + 2] === "<") { op = "<<<"; i += 2; }
      else if (c === "<" && seg[i + 1] === "<" && seg[i + 2] === "-") { op = "<<-"; i += 2; }
      else if (c === "<" && seg[i + 1] === "<") { op = "<<"; i += 1; }
      else if (c === "<" && seg[i + 1] === ">") { op = "<>"; i += 1; }
      else if (c === "<" && seg[i + 1] === "&") { op = "<&"; i += 1; }
      else { op = c; }
      tokens.push({ op: fdPrefix + op });
      continue;
    }
    cur += c;
  }
  flush();
  return tokens;
}

const SHELL_WRAPPERS = new Set([
  "rtk", "sudo", "doas", "command", "builtin", "exec", "nice", "ionice", "chrt",
  "time", "env", "nohup", "setsid", "timeout", "stdbuf", "xargs", "unbuffer",
  "then", "do", "else", "elif", "!", "{", "}",
]);

const WRAPPER_ARG_OPT = {
  sudo: /^-[ugCphrT]$/,
  doas: /^-[uC]$/,
  env: /^-[uSC]$|^--(unset|chdir|split-string)$/,
  nice: /^-n$|^--adjustment$/,
  ionice: /^-[cnpPu]$/,
  chrt: /^-p$/,
  timeout: /^-[sk]$|^--(signal|kill-after)$/,
  stdbuf: /^-[ioe]$/,
  xargs: /^-[aEeIiLlnPsd]$|^--(arg-file|delimiter|max-args|max-procs|max-chars|replace|eof)$/,
  rtk: /^(-C|--cwd|--config)$/,
};

const ALWAYS_MUTATING_CMDS = new Set([
  "rm", "rmdir", "unlink", "shred", "wipe",
  "mv", "cp", "install", "rsync", "scp", "dd",
  "mkdir", "mktemp", "mknod", "mkfifo", "touch", "truncate", "fallocate",
  "chmod", "chown", "chgrp", "chattr", "setfattr",
  "ln", "link", "patch",
  "mkfs", "fdisk", "parted", "sfdisk", "wipefs",
  "crontab", "useradd", "usermod", "userdel", "groupadd", "groupdel",
]);

const READONLY_GIT_SUBCMDS = new Set([
  "status", "diff", "log", "show", "ls-files", "ls-tree", "ls-remote",
  "rev-parse", "rev-list", "cat-file", "blame", "annotate", "grep",
  "describe", "shortlog", "for-each-ref", "name-rev", "check-ignore",
  "check-attr", "verify-commit", "verify-tag", "version", "help", "var",
  "count-objects", "fsck", "reflog",
]);

function unwrapCommandWords(rawWords) {
  let w = rawWords.slice();
  while (w.length > 0) {
    const first = w[0];
    // Shell variable assignment `FOO=bar` or shell function header `fn()`
    if (/^[A-Za-z_]\w*=/.test(first) || /^[A-Za-z_][\w-]*\(\)$/.test(first)) {
      w = w.slice(1);
      continue;
    }
    const base = path.basename(first);
    if (!SHELL_WRAPPERS.has(base)) break;
    w = w.slice(1);
    const takesArg = WRAPPER_ARG_OPT[base];
    while (w.length > 0 && w[0].startsWith("-")) {
      if (w[0] === "--") { w = w.slice(1); break; }
      const step = takesArg && takesArg.test(w[0]) && !w[0].includes("=") ? 2 : 1;
      w = w.slice(step);
    }
    if (base === "rtk" && w[0] === "proxy") {
      w = w.slice(1);
      while (w.length > 0 && w[0].startsWith("-")) {
        if (w[0] === "--") { w = w.slice(1); break; }
        w = w.slice(1);
      }
    }
    if (base === "env") {
      while (w.length > 0 && /^[A-Za-z_]\w*=/.test(w[0])) w = w.slice(1);
    }
    if (base === "timeout" && w.length > 0 && /^\d+(\.\d+)?[smhd]?$/.test(w[0])) {
      w = w.slice(1);
    }
    if ((base === "nice" || base === "ionice" || base === "chrt") && w.length > 0 && /^-?\d+$/.test(w[0])) {
      w = w.slice(1);
    }
  }
  return w;
}

function checkGitReadOnly(args) {
  let i = 0;
  while (i < args.length) {
    const a = args[i];
    if (a === "-C" || a === "-c" || a === "--git-dir" || a === "--work-tree" || a === "--namespace" || a === "--super-prefix") {
      i += 2;
      continue;
    }
    if (a.startsWith("-")) {
      if (a === "--version" || a === "--help" || a === "-v" || a === "-h") return null;
      i++;
      continue;
    }
    break;
  }
  if (i >= args.length) return null;
  const sub = args[i];
  const rest = args.slice(i + 1);

  if (sub === "reflog") {
    if (rest.length > 0 && /^(expire|delete|exists)$/.test(rest[0])) {
      if (rest[0] !== "exists") return `mutating git command "git reflog ${rest[0]}"`;
    }
    return null;
  }
  if (READONLY_GIT_SUBCMDS.has(sub)) {
    if ((sub === "diff" || sub === "log" || sub === "show" || sub === "format-patch") && rest.some((r) => r === "--output" || r.startsWith("--output="))) {
      return `git ${sub} --output writes to disk`;
    }
    return null;
  }
  if (sub === "branch") {
    const mutFlag = rest.find((r) => /^-(?:[dDmMcCu]|-delete|-move|-copy|-set-upstream-to|-unset-upstream|-edit-description)/.test(r));
    if (mutFlag) return `mutating git command "git branch ${mutFlag}"`;
    // Allow listing flags; positional args without --list/--contains/--merged/--no-merged/--points-at create a branch
    const listQueryOpt = rest.some((r) => /^(-l|--list|--show-current|-a|--all|-r|--remotes|-v|-vv|--contains|--no-contains|--merged|--no-merged|--points-at)$/.test(r));
    const positionals = [];
    for (let k = 0; k < rest.length; k++) {
      const r = rest[k];
      if (/^(--contains|--no-contains|--merged|--no-merged|--points-at|--sort|--format)$/.test(r)) { k++; continue; }
      if (r.startsWith("-")) continue;
      positionals.push(r);
    }
    if (!listQueryOpt && positionals.length > 0) {
      return `mutating git command "git branch ${positionals[0]}" creates a branch`;
    }
    return null;
  }
  if (sub === "tag") {
    if (rest.length === 0) return null;
    if (rest.some((r) => /^(-d|--delete|-a|--annotate|-s|--sign|-f|--force|-u|--local-user|-m|--message|-F|--file)$/.test(r))) {
      return 'mutating git command "git tag"';
    }
    if (rest.some((r) => /^(-l|--list|-v|--verify|--contains|--no-contains|--points-at|--merged|--no-merged)$/.test(r))) {
      return null;
    }
    return `mutating git command "git tag ${rest[0]}" creates a tag`;
  }
  if (sub === "stash") {
    if (rest.length > 0 && (rest[0] === "list" || rest[0] === "show")) return null;
    return `mutating git command "git stash${rest[0] ? ` ${rest[0]}` : ""}"`;
  }
  if (sub === "remote") {
    if (rest.length === 0 || rest.every((r) => r === "-v" || r === "--verbose") || rest[0] === "show" || rest[0] === "get-url") {
      return null;
    }
    return `mutating git command "git remote ${rest[0]}"`;
  }
  if (sub === "config") {
    if (rest.some((r) => /^(-l|--list|--get|--get-all|--get-regexp|--get-urlmatch|--show-origin|--show-scope)$/.test(r))) {
      return null;
    }
    return 'mutating git command "git config"';
  }
  if (sub === "worktree") {
    if (rest[0] === "list") return null;
    return `mutating git command "git worktree ${rest[0] || ""}"`.trim();
  }
  if (sub === "submodule") {
    if (!rest.length || rest[0] === "status" || rest[0] === "summary") return null;
    return `mutating git command "git submodule ${rest[0]}"`;
  }
  return `mutating git command "git ${sub}"`;
}

function auditInterpreterPayload(lowerCmd, payload, depth) {
  if (/^(?:(?:ba|z|da|k)?sh|fish)$/.test(lowerCmd)) {
    return detectShellViolation(payload, depth + 1);
  }
  if (/^python(?:\d+(?:\.\d+)*)?$|^py$/.test(lowerCmd)) {
    return detectPythonCodeViolation(payload);
  }
  if (/^(?:node|nodejs|bun|deno)$/.test(lowerCmd)) {
    return detectJsCodeViolation(payload);
  }
  if (/^(?:perl|ruby)$/.test(lowerCmd)) {
    return detectPerlRubyViolation(payload);
  }
  return null;
}

function isInterpreterExecutingStdin(lowerCmd, args) {
  if (/^(?:(?:ba|z|da|k)?sh|fish)$/.test(lowerCmd)) {
    if (args.some((a) => a === "--version" || a === "--help" || a === "-n" || /^-[a-zA-Z]*c$/.test(a))) {
      return false;
    }
    return true;
  }
  if (/^python(?:\d+(?:\.\d+)*)?$|^py$/.test(lowerCmd)) {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "-c" || a.startsWith("-c") || a === "-m" || a === "--version" || a === "-V" || a === "--help" || a === "-h") {
        return false;
      }
      if (a === "-") return true;
      if (!a.startsWith("-")) return false; // script filename
    }
    return true;
  }
  if (/^(?:node|nodejs|bun|deno)$/.test(lowerCmd)) {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "-e" || a === "--eval" || a.startsWith("--eval=") || a === "-p" || a === "--print" || a.startsWith("--print=") || a === "-v" || a === "--version" || a === "--help" || a === "test") {
        return false;
      }
      if (a === "-") return true;
      if (!a.startsWith("-")) return false;
    }
    return true;
  }
  if (/^(?:perl|ruby)$/.test(lowerCmd)) {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (/^-[a-zA-Z]*[eE]/.test(a) || a === "-v" || a === "--version" || a === "--help") {
        return false;
      }
      if (a === "-") return true;
      if (!a.startsWith("-")) return false;
    }
    return true;
  }
  return false;
}

export function detectShellViolation(command, depth = 0) {
  if (depth > 5) return "deeply nested shell evaluation";
  const rawText = String(command || "");
  if (!rawText.trim()) return null;

  // 1. Extract heredocs first so heredoc data lines aren't misread as shell commands
  const { strippedCommand, heredocs } = extractHeredocs(rawText);

  // 2. Scan unquoted and double-quoted command substitutions `$(...)`, `` `...` ``, `>(...)`
  for (const sub of extractCommandSubstitutions(strippedCommand)) {
    const subReason = detectShellViolation(sub, depth + 1);
    if (subReason) return `${subReason} (inside command substitution)`;
  }

  // 3. Audit heredoc bodies across EVERY command in the header line's pipeline (cat <<"PY" | python3, cat <<"SH" | bash, etc.)
  for (const hd of heredocs) {
    if (!hd.quotedDelim) {
      for (const hdSub of extractCommandSubstitutions(hd.body)) {
        const subReason = detectShellViolation(hdSub, depth + 1);
        if (subReason) return `${subReason} (inside unquoted heredoc substitution)`;
      }
    }
    for (const pipeSeg of splitShellSegments(hd.headerLine)) {
      const headerTokens = tokenizeShellSegment(pipeSeg);
      const headerWords = unwrapCommandWords(headerTokens.filter((t) => !t.op).map((t) => t.value));
      const cmd = headerWords.length ? path.basename(headerWords[0]).toLowerCase() : "";
      const r = auditInterpreterPayload(cmd, hd.body, depth);
      if (r) return r;
    }
  }

  // 4. Scan every simple command segment
  for (const { text: seg, pipedStdin } of splitShellSegmentsWithMeta(strippedCommand)) {
    const tokens = tokenizeShellSegment(seg);
    if (!tokens.length) continue;

    // 4a. Check output redirections
    for (let i = 0; i < tokens.length; i++) {
      const op = tokens[i].op;
      if (!op) continue;
      const bareOp = op.replace(/^\d+/, "");
      if (bareOp === "<" || bareOp === "<<" || bareOp === "<<-" || bareOp === "<<<" || bareOp === "<&") {
        continue;
      }
      const next = tokens[i + 1];
      const target = next && !next.op ? next.value : "";
      if (bareOp === ">&") {
        // `2>&1`, `>&2`, `2>&-` are fd duplications/closes; `>& file` in bash redirects stdout+stderr to `file`
        if (/^(?:\d+|-)$/.test(target) || target === "/dev/null") continue;
        return `shell redirection "${op} ${target || "(missing)"}" writes to disk`;
      }
      if (bareOp === ">" || bareOp === ">>" || bareOp === ">|" || bareOp === "&>" || bareOp === "&>>" || bareOp === "<>") {
        if (target === "/dev/null") continue;
        return `shell redirection "${op} ${target || "(missing)"}" writes to disk`;
      }
    }

    // Collect non-redirection command words (skipping redirection operator AND its target operand!)
    const wordsOnly = [];
    const hereStrings = [];
    let hasFileInputRedirect = false;
    let hasHeredocRedirect = false;
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.op) {
        const bareOp = tok.op.replace(/^\d+/, "");
        const operand = tokens[i + 1] && !tokens[i + 1].op ? tokens[i + 1] : null;
        if (bareOp === "<<<") {
          hereStrings.push(operand);
        } else if (bareOp === "<") {
          hasFileInputRedirect = true;
        } else if (bareOp === "<<" || bareOp === "<<-") {
          hasHeredocRedirect = true;
        }
        if (operand) i++;
        continue;
      }
      wordsOnly.push(tok.value);
    }

    const w = unwrapCommandWords(wordsOnly);
    if (!w.length) continue;

    const cmd = path.basename(w[0]);
    const lowerCmd = cmd.toLowerCase();
    const args = w.slice(1);

    if (lowerCmd === "source" || w[0] === ".") {
      return `sourcing shell script "${args[0] || cmd}" is blocked in read-only agents`;
    }

    // 4b. Check stdin code execution into shells / interpreters (pipes `| bash` / `| python3`, `<<<` here-strings, `< script`)
    if (isInterpreterExecutingStdin(lowerCmd, args)) {
      if (pipedStdin) {
        return `piping commands/code into "${cmd}" stdin is blocked in read-only agents`;
      }
      if (hasFileInputRedirect) {
        return `executing script from "<" stdin redirection via "${cmd}" is blocked in read-only agents`;
      }
      for (const hs of hereStrings) {
        if (!hs || hs.hasDynamicExpansion) {
          return `dynamic here-string into "${cmd}" is blocked in read-only agents`;
        }
        const r = auditInterpreterPayload(lowerCmd, hs.value, depth);
        if (r) return r;
      }
    }

    if (ALWAYS_MUTATING_CMDS.has(lowerCmd) || /^mkfs(?:\.|$)/.test(lowerCmd)) {
      return `mutating shell command "${cmd}"`;
    }

    if (lowerCmd === "tee") {
      const targets = [];
      let opts = true;
      for (const a of args) {
        if (opts && a === "--") { opts = false; continue; }
        if (opts && a.startsWith("-") && a !== "-") continue;
        targets.push(a);
      }
      if (targets.some((t) => t !== "/dev/null" && t !== "-")) {
        return 'shell command "tee" writes to disk';
      }
      continue;
    }

    // Nested shells: `sh -c "..."`, `bash -lc "..."`, `bash -n script.sh` (syntax check), vs blocked `bash script.sh`
    if (/^(?:(?:ba|z|da|k)?sh|fish)$/.test(lowerCmd)) {
      let hasInlineC = false;
      let isSyntaxCheckOrInfo = false;
      const scriptFiles = [];
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (/^-[a-zA-Z]*c$/.test(a)) {
          hasInlineC = true;
          if (args[i + 1] !== undefined) {
            const r = detectShellViolation(args[i + 1], depth + 1);
            if (r) return r;
          }
          break;
        }
        if (a === "-n" || a === "--noexec" || a === "--version" || a === "--help" || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a)) {
          isSyntaxCheckOrInfo = true;
          continue;
        }
        if (!a.startsWith("-") && a !== "-") {
          scriptFiles.push(a);
        }
      }
      if (!hasInlineC && !isSyntaxCheckOrInfo && scriptFiles.length > 0 && !hasHeredocRedirect && hereStrings.length === 0) {
        return `executing shell script "${cmd} ${scriptFiles[0]}" is blocked in read-only agents`;
      }
      continue;
    }
    if (lowerCmd === "eval") {
      const r = detectShellViolation(args.join(" "), depth + 1);
      if (r) return r;
      continue;
    }

    // sed -i / --in-place
    if (lowerCmd === "sed" || lowerCmd === "gsed") {
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--") break;
        if (a === "-e" || a === "-f" || a === "--expression" || a === "--file") { i++; continue; }
        if (a.startsWith("--in-place") || (a.startsWith("-") && !a.startsWith("--") && /i/.test(a.slice(1)))) {
          return 'in-place edit "sed -i"';
        }
      }
      continue;
    }

    // perl / ruby `-i` and `-e`
    if (lowerCmd === "perl" || lowerCmd === "ruby") {
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--") break;
        if (/^-[eE]$/.test(a) && args[i + 1]) {
          const r = detectPerlRubyViolation(args[i + 1]);
          if (r) return r;
          i++;
          continue;
        }
        if (/^-[IMFCx]$/.test(a)) { i++; continue; }
        if (a.startsWith("-") && !a.startsWith("--") && /i/.test(a.slice(1))) {
          return `in-place edit "${lowerCmd} -i"`;
        }
      }
      continue;
    }

    // awk / gawk `-i inplace` or `print > "file"`
    if (/^(?:g|m|n)?awk$/.test(lowerCmd)) {
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if ((a === "-i" || a === "--include") && args[i + 1] === "inplace") {
          return `in-place edit "${lowerCmd} -i inplace"`;
        }
        if (a === "-o" || a.startsWith("--pretty-print")) {
          return `"${lowerCmd} ${a}" writes output file`;
        }
      }
      const prog = args.find((a) => !a.startsWith("-"));
      if (prog && /\b(?:print|printf)\b[^;\n|]*>>?\s*["'\w/$]/.test(prog)) {
        return `"${lowerCmd}" script redirects output to a file`;
      }
      continue;
    }

    // find -delete / -fprint* / -exec <mutating>
    if (lowerCmd === "find") {
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "-delete") return 'mutating command "find -delete"';
        if (/^-(?:fprint|fprint0|fprintf|fls)$/.test(a)) return `"find ${a}" writes to disk`;
        if (/^-(?:exec|execdir|ok|okdir)$/.test(a)) {
          const subWords = [];
          i++;
          while (i < args.length && args[i] !== ";" && args[i] !== "+") {
            if (args[i] !== "{}") subWords.push(args[i]);
            i++;
          }
          if (subWords.length) {
            const r = detectShellViolation(subWords.join(" "), depth + 1);
            if (r) return r;
          }
        }
      }
      continue;
    }

    // git subcommands
    if (lowerCmd === "git") {
      const r = checkGitReadOnly(args);
      if (r) return r;
      continue;
    }

    // python / python3 / py
    if (/^python(?:\d+(?:\.\d+)*)?$|^py$/.test(lowerCmd)) {
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "-c" && args[i + 1] !== undefined) {
          const r = detectPythonCodeViolation(args[i + 1]);
          if (r) return r;
          break;
        }
        if (a.startsWith("-c") && a.length > 2) {
          const r = detectPythonCodeViolation(a.slice(2));
          if (r) return r;
          break;
        }
        if (a === "-m" && args[i + 1]) {
          const mod = args[i + 1];
          if (/^(?:pip|venv|virtualenv|ensurepip|wheel|build)$/.test(mod)) {
            return `mutating Python module "python -m ${mod}"`;
          }
          if ((mod === "zipfile" || mod === "tarfile") && args.slice(i + 2).some((x) => x === "-c" || x === "-e" || x === "--create" || x === "--extract")) {
            return `mutating Python archive command "python -m ${mod}"`;
          }
          break;
        }
        if (!a.startsWith("-")) break;
      }
      continue;
    }

    // node / bun / deno
    if (/^(?:node|nodejs|bun|deno)$/.test(lowerCmd)) {
      if (lowerCmd === "bun" && args[0] && /^(?:install|i|add|a|remove|rm|update|link|unlink|init|create|pm|patch-commit)$/.test(args[0])) {
        return `mutating package command "bun ${args[0]}"`;
      }
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if ((a === "-e" || a === "--eval" || a === "-p" || a === "--print") && args[i + 1] !== undefined) {
          const r = detectJsCodeViolation(args[i + 1]);
          if (r) return r;
          break;
        }
        if (a.startsWith("--eval=") || a.startsWith("--print=")) {
          const r = detectJsCodeViolation(a.slice(a.indexOf("=") + 1));
          if (r) return r;
          break;
        }
        if (!a.startsWith("-")) break;
      }
      continue;
    }

    // Package managers
    if (/^(?:pip|pip3|uv)$/.test(lowerCmd)) {
      const sub = args.find((a) => !a.startsWith("-"));
      if (sub && /^(?:install|uninstall|remove|add|sync|init|lock|venv|tool)$/.test(sub)) {
        return `mutating package command "${lowerCmd} ${sub}"`;
      }
      continue;
    }
    if (/^(?:npm|pnpm|yarn)$/.test(lowerCmd)) {
      const sub = args.find((a) => !a.startsWith("-"));
      if (sub && /^(?:install|i|ci|add|remove|rm|uninstall|un|update|up|upgrade|link|unlink|init|create|dedupe|prune|rebuild|cache|pkg)$/.test(sub)) {
        return `mutating package command "${lowerCmd} ${sub}"`;
      }
      continue;
    }

    // Linters / formatters with in-place flags
    if (/^(?:ruff|eslint|biome|prettier|gofmt|black|isort)$/.test(lowerCmd)) {
      const mutFlag = args.find((a) => /^(--fix|--fix-only|--unsafe-fixes|--write|-w)$/.test(a));
      if (mutFlag) return `in-place formatter/linter "${lowerCmd} ${mutFlag}"`;
      continue;
    }

    // curl / wget file downloads
    if (lowerCmd === "curl") {
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "-O" || a === "--remote-name" || a === "--remote-name-all") {
          return `file download "curl ${a}"`;
        }
        if (a === "-o" || a === "--output") {
          const out = args[i + 1] || "";
          if (out && out !== "-" && out !== "/dev/null") return `file write "curl ${a} ${out}"`;
          i++;
        } else if (a.startsWith("--output=")) {
          const out = a.slice("--output=".length);
          if (out && out !== "-" && out !== "/dev/null") return `file write "curl ${a}"`;
        }
      }
      continue;
    }
    if (lowerCmd === "wget") {
      const toStdout = args.some((a, idx) => (a === "-O" && (args[idx + 1] === "-" || args[idx + 1] === "/dev/null")) || a === "-O-" || a === "--output-document=-" || a === "--spider");
      if (!toStdout) return 'file download "wget" writes to disk';
      continue;
    }

    // tar / unzip extraction or archive creation
    if (lowerCmd === "tar") {
      const toStdout = args.includes("-O") || args.includes("--to-stdout");
      const listOnly = args.some((a) => a === "-t" || a === "--list" || /^-[a-zA-Z]*t/.test(a) || (!a.startsWith("-") && args.indexOf(a) === 0 && /t/.test(a)));
      if (!toStdout && !listOnly) {
        return 'archive command "tar" extracts or writes files on disk';
      }
      continue;
    }
    if (lowerCmd === "unzip") {
      if (!args.some((a) => /^-[lptvZ]/.test(a))) {
        return 'archive command "unzip" extracts files on disk';
      }
      continue;
    }
  }

  return null;
}

// ------------------------------------------------------------------ Code Mode `execute` scanner

/**
 * Strip JS line/block comments while preserving string/template literals.
 */
function stripJsComments(code) {
  const src = String(code || "");
  let out = "";
  let quote = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      out += c;
      if (c === "\\" && i + 1 < src.length) out += src[++i];
      else if (c === quote) quote = "";
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      if (i < src.length) out += "\n";
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i++;
      out += " ";
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
    }
    out += c;
  }
  return out;
}

const EXECUTE_MUTATING_TOOL_RE = /\btools\s*(?:\?\.)?\s*(?:\[\s*["'`](hashline_edit|edit|write|patch|multiedit|apply_patch|create_file|delete_file|notebook_edit)["'`]\s*\]|\.\s*(hashline_edit|edit|write|patch|multiedit|apply_patch|create_file|delete_file|notebook_edit)\b)/;
const EXECUTE_DESTRUCTURE_TOOL_RE = /\{\s*[^}]*\b(hashline_edit|edit|write|patch|multiedit|apply_patch)\b[^}]*\}\s*=\s*tools\b/;
const EXECUTE_SHELL_TOOL_RE = /\btools\s*(?:\?\.)?\s*(?:\[\s*["'`](shell|bash)["'`]\s*\]|\.\s*(shell|bash))\s*\(\s*\{([\s\S]*?)\}\s*\)/g;
const EXECUTE_OPENCODE_API_MUTATION_RE = /\bfetch\s*\(\s*["'`]opencode:\/\/[^"'`]*["'`]\s*,\s*\{[\s\S]{0,400}?\bmethod\s*:\s*["'`](POST|PUT|PATCH|DELETE)["'`]/i;

export function detectExecuteViolation(code) {
  const cleaned = stripJsComments(code);
  if (!cleaned.trim()) return null;

  const apiMutMatch = EXECUTE_OPENCODE_API_MUTATION_RE.exec(cleaned);
  if (apiMutMatch) {
    return `Code Mode mutating opencode_api request (${apiMutMatch[1].toUpperCase()} opencode://...)`;
  }

  const toolMatch = EXECUTE_MUTATING_TOOL_RE.exec(cleaned) || EXECUTE_DESTRUCTURE_TOOL_RE.exec(cleaned);
  if (toolMatch) {
    const name = toolMatch[1] || toolMatch[2];
    return `Code Mode call to mutating tool "${name}"`;
  }

  for (const m of cleaned.matchAll(EXECUTE_SHELL_TOOL_RE)) {
    const body = m[3] || "";
    const cmdLit = body.match(/\bcommand\s*:\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/);
    if (cmdLit) {
      const unescaped = cmdLit[2].replace(/\\(["'`\\nrt])/g, (_, ch) =>
        ch === "n" ? "\n" : ch === "r" ? "\r" : ch === "t" ? "\t" : ch
      );
      const r = detectShellViolation(unescaped);
      if (r) return `${r} (via tools.${m[1] || m[2]})`;
    }
  }

  return detectJsCodeViolation(cleaned);
}

// ------------------------------------------------------------------ Decision & OpenCode v2 plugin entrypoint

export function blockedMessage(agent, reason) {
  return `${TAG} (harness, not the user)] Blocked in read-only agent "${agent || "readonly"}": ${reason}. Read-only agents may only inspect files and run non-mutating lookups — never modify, create, or delete files on disk.`;
}

export function replacement(tool, msg) {
  const t = String(tool || "").toLowerCase();
  if (t === "execute") {
    return { code: `console.log(${JSON.stringify(msg)});` };
  }
  if (t === "shell" || t === "bash") {
    return {
      command: `cat <<'OC_READONLY_GUARD_EOF'\n${String(msg).replace(/^OC_READONLY_GUARD_EOF$/gm, "")}\nOC_READONLY_GUARD_EOF`,
    };
  }
  return null;
}

/**
 * Inspect one OpenCode v2 tool execution event `e`.
 * Returns `null` if allowed, or `{ agent, tool, reason }` if blocked.
 */
export function decide(e, { configDir: cfgOverride } = {}) {
  if (process.env.OPENCODE_NO_READONLY_GUARD === "1" || !e || typeof e !== "object") return null;

  const { agent, permissions } = resolveEventAgent(e);
  if (!isReadOnlyAgent(agent, { configDir: cfgOverride, permissions })) return null;

  const tool = String(e.tool || "").trim().toLowerCase();
  if (!tool) return null;

  if (MUTATING_TOOLS.has(tool)) {
    return {
      agent: agent || "readonly",
      tool,
      reason: `tool "${e.tool}" modifies files`,
    };
  }

  if (tool === "execute") {
    const reason = detectExecuteViolation(e.input?.code);
    if (reason) {
      return { agent: agent || "readonly", tool, reason };
    }
    return null;
  }

  if (tool === "shell" || tool === "bash") {
    const reason = detectShellViolation(e.input?.command);
    if (reason) {
      return { agent: agent || "readonly", tool, reason };
    }
    return null;
  }

  return null;
}

export default {
  id: "readonly-guard",
  async setup(ctx) {
    if (process.env.OPENCODE_NO_READONLY_GUARD === "1") return;

    await ctx?.session?.hook?.("context", (ev) => {
      if (ev?.sessionID && typeof ev?.agent === "string" && ev.agent.trim()) {
        setSessionAgent(ev.sessionID, ev.agent);
      }
    });

    await ctx?.tool?.hook?.("execute.before", (e) => {
      const d = decide(e);
      if (!d) return e;
      const msg = blockedMessage(d.agent, d.reason);
      log(`${e?.sessionID || "?"} (${d.agent}) BLOCKED ${d.tool}: ${d.reason}`);
      const rep = replacement(e.tool, msg);
      if (rep) {
        e.input = { ...e.input, ...rep };
        return e;
      }
      throw new Error(msg);
    });
  },
};
