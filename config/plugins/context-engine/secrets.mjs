// Secret guard: API keys and tokens never reach the model provider.
// Why: 2026-11-24 a free model debugging @video-gen ran `grep -v '^#' free-models.env`; the sed it piped
// through masked only *API_KEY= lines, so HF_TOKEN, FAL_KEY, CLOUDFLARE_API_TOKEN and the OpenRouter key
// went to the provider in a tool result. AGENTS.md already forbade it; weak models ignore rules, so the
// request view is cleaned mechanically: every known secret value becomes `<redacted:NAME>` in tool results,
// tool inputs and the agent's own text. Commands that use `$NAME` still work (the shell expands it).
import fs from "fs";
import os from "os";
import path from "path";
import { resultText } from "./linkcheck.mjs";

const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|CREDENTIALS?)$/i;
const ENV_SECRET_NAME = /(?:KEY|TOKEN|SECRET|PASS(?:WORD|WD)?|AUTH|CRED(?:ENTIAL)?S?|COOKIE|BEARER|PRIVATE|DSN|DATABASE_URL|REDIS_URL|WEBHOOK)/i;
const SECRET_VALUE_PREFIX = /^(?:sk-|ghp_|gho_|ghu_|ghs_|github_pat_|AIza|nvapi-|gsk_|xai-|hf_|eyJ|AKIA|glpat-|xox[bprs]-|r8_|postgres(?:ql)?:\/\/[^/\s]+:[^@\s]+@|mysql:\/\/[^/\s]+:[^@\s]+@|mongodb(?:\+srv)?:\/\/[^/\s]+:[^@\s]+@|redis:\/\/[^/\s]*:[^@\s]+@)/;
const MIN_LEN = 12;

export const VAULT_GUARD_TAG = "[harness secret guard";

const SAFE_ENV_TEMPLATE_RE = /\.(?:example|sample|template|dist|schema)(?:\.|$)/i;
const PROJECT_DOTENV_BASENAME_RE = /^\.env(?:\.[A-Za-z0-9_.-]+)?$/i;

function normalizeSlashPath(raw, cwd = "") {
  let s = String(raw || "").trim().replace(/^['"`]|['"`]$/g, "");
  if (!s) return "";
  const home = os.homedir().replace(/\\/g, "/");
  s = s.replace(/\\/g, "/");
  if (s === "~") s = home;
  else if (s.startsWith("~/")) s = `${home}/${s.slice(2)}`;
  s = s
    .replace(/^\$\{?HOME\}?(?=\/|$)/, home)
    .replace(/^\$\{?USERPROFILE\}?(?=\/|$)/i, home)
    .replace(/^\$\{?XDG_CONFIG_HOME\}?(?=\/|$)/, `${home}/.config`)
    .replace(/^\$\{?XDG_DATA_HOME\}?(?=\/|$)/, `${home}/.local/share`);
  if (!s.startsWith("/") && !/^[A-Za-z]:\//.test(s) && cwd) {
    const base = String(cwd).replace(/\\/g, "/").replace(/\/+$/, "");
    if (base) s = `${base}/${s.replace(/^\.\//, "")}`;
  }
  return s.replace(/\/+/g, "/");
}

/** Return a human-readable credential-vault label if `rawPath` points to a Zenith or system vault, else null. */
function matchNormalizedVaultPath(norm) {
  if (!norm) return null;
  const lower = norm.toLowerCase();
  const base = lower.slice(lower.lastIndexOf("/") + 1);
  if (SAFE_ENV_TEMPLATE_RE.test(base)) return null;
  if (
    base === "free-models.env" ||
    base === "free-models.fish" ||
    /^free-models\.(?:env|fish)?[*?\[]/.test(base) ||
    base === "free-models*" ||
    (/\/opencode\//.test(lower) && (/[*?\[\]]/.test(base) && /env|fish|free-models/.test(base)))
  ) {
    return "Zenith free-models credential vault";
  }
  if (
    base === "storage.sqlite" ||
    /(?:^|\/)\.omniroute(?:\/|$)/.test(lower)
  ) {
    return "OmniRoute storage.sqlite credential vault";
  }
  if (/(?:^|\/)opencode\/auth(?:\.(?:json|\*|\?)|[*?])/.test(lower)) return "OpenCode auth.json credential vault";
  if (/(?:^|\/)\.ssh(?:\/|$)/.test(lower)) return "~/.ssh credential directory";
  if (/(?:^|\/)\.gnupg(?:\/|$)/.test(lower)) return "~/.gnupg key directory";
  if (/(?:^|\/)\.aws\/credentials(?:\b|$)/.test(lower)) return "~/.aws/credentials vault";
  if (base === ".netrc" || base === ".git-credentials") return `${base} credential file`;
  if (/^\/proc\/(?:self|\d+)\/environ$/.test(lower)) return "/proc environ credential dump";
  return null;
}

export function matchCredentialVaultPath(rawPath, cwd = "") {
  const norm = normalizeSlashPath(rawPath, cwd);
  const direct = matchNormalizedVaultPath(norm);
  if (direct) return direct;
  if (norm && !/[*?\[\]]/.test(norm)) {
    try {
      const real = fs.realpathSync(norm).replace(/\\/g, "/");
      if (real && real !== norm) {
        const resolved = matchNormalizedVaultPath(real);
        if (resolved) return resolved;
      }
    } catch {}
  }
  return null;
}

const SHELL_OR_CODE_VAULT_PATTERNS = [
  { re: /(?:^|[\s"'`=/\\])(?:free-models\.(?:env|fish|\*|\?)|free-models[*?][^\s"'`;|&><)]*)(?=$|[\s"'`;|&><)])/i, label: "Zenith free-models credential vault" },
  { re: /(?:\.config[/\\]opencode|opencode)[/\\][^\s"'`;|&><)]*(?:\*[^\s"'`;|&><)]*env[^\s"'`;|&><)]*|\?[^\s"'`;|&><)]*env[^\s"'`;|&><)]*|\*\.fish\b)/i, label: "Zenith free-models credential vault" },
  { re: /\bcd\s+[^\n;|&]*?\.config[/\\]opencode\b[\s\S]{0,200}?(?:\*[^\s"'`;|&><)]*env|\*\.fish\b|free-models)/i, label: "Zenith free-models credential vault" },
  { re: /(?:^|[\s"'`=/\\:])storage\.sqlite(?:-(?:wal|shm)|\*|\?)?(?=$|[\s"'`?;|&><)])/i, label: "OmniRoute storage.sqlite credential vault" },
  { re: /(?:^|[\s"'`=/\\])\.omniroute(?:[/\\]|(?=$|[\s"'`;|&><)]))/i, label: "OmniRoute credential vault directory" },
  { re: /(?:^|[\s"'`=/\\])opencode[/\\]auth(?:\.(?:json|\*|\?)|[*?][^\s"'`;|&><)]*)(?=$|[\s"'`;|&><)])/i, label: "OpenCode auth.json credential vault" },
  { re: /(?:~|\$\{?HOME\}?|\$\{?USERPROFILE\}?|\/home\/[^/\s"'`]+|\/root|\/Users\/[^/\s"'`]+|[A-Za-z]:[/\\]Users[/\\][^/\\\s"'`]+)[/\\]\.ssh(?:[/\\]|(?=$|[\s"'`;|&><)]))/i, label: "~/.ssh credential directory" },
  { re: /(?:~|\$\{?HOME\}?|\$\{?USERPROFILE\}?|\/home\/[^/\s"'`]+|\/root|\/Users\/[^/\s"'`]+|[A-Za-z]:[/\\]Users[/\\][^/\\\s"'`]+)[/\\]\.gnupg(?:[/\\]|(?=$|[\s"'`;|&><)]))/i, label: "~/.gnupg key directory" },
  { re: /(?:^|[\s"'`=/\\])\.aws[/\\]credentials(?=$|[\s"'`;|&><)])/i, label: "~/.aws/credentials vault" },
  { re: /(?:^|[\s"'`=/\\])\.(?:netrc|git-credentials)(?=$|[\s"'`;|&><)])/i, label: "system git/netrc credential file" },
  { re: /\/proc\/(?:self|\d+|\*|\$\{?\w+\}?)\/environ\b/i, label: "/proc environ credential dump" },
  { re: /\bopencode\.db\b[\s\S]{0,400}?\b(?:from|join|into|update|table_info\s*\(|\.?dump)\s*["'`]?(?:credential|env_secret)\b|\b(?:from|join|\.dump)\s+["'`]?(?:credential|env_secret)\b[\s\S]{0,400}?\bopencode\.db\b/i, label: "OpenCode SQLite credential table" },
];

export function detectVaultAccessInText(src) {
  const text = String(src || "");
  if (!text.trim()) return null;
  for (const { re, label } of SHELL_OR_CODE_VAULT_PATTERNS) {
    if (re.test(text)) return label;
  }
  return null;
}

export function isProjectDotenvPath(rawPath) {
  const norm = String(rawPath || "").trim().replace(/\\/g, "/");
  if (!norm) return false;
  const base = norm.slice(norm.lastIndexOf("/") + 1);
  if (SAFE_ENV_TEMPLATE_RE.test(base)) return false;
  if (base.toLowerCase() === "free-models.env") return false;
  return PROJECT_DOTENV_BASENAME_RE.test(base);
}

/** Redact `KEY=value` secret assignments in `.env` content while preserving variable names and comments. */
export function redactDotenvContent(text) {
  let redacted = 0;
  const lines = String(text || "").split("\n").map((line) => {
    const m = line.match(/^(\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*)(.+)$/);
    if (!m) return line;
    const prefix = m[1];
    const key = m[2];
    const rawVal = m[3].trim();
    if (!rawVal || rawVal.startsWith("#")) return line;
    let val = rawVal;
    let comment = "";
    if (/^(["']).*\1(?:\s+#.*)?$/.test(rawVal)) {
      const q = rawVal[0];
      const end = rawVal.lastIndexOf(q);
      val = rawVal.slice(1, end);
      comment = rawVal.slice(end + 1);
    } else {
      const cm = rawVal.match(/^(\S+)(\s+#.*)$/);
      if (cm) {
        val = cm[1];
        comment = cm[2];
      }
    }
    const trimmed = val.trim();
    if (!trimmed || trimmed.startsWith("<redacted:") || /^(?:true|false|0|1|\d+|development|production|test|staging|local|localhost|127\.0\.0\.1)$/i.test(trimmed)) {
      return line;
    }
    if (ENV_SECRET_NAME.test(key) || SECRET_VALUE_PREFIX.test(trimmed) || trimmed.length >= MIN_LEN) {
      redacted += 1;
      return `${prefix}<redacted:${key}>${comment}`;
    }
    return line;
  });
  return { text: redacted ? lines.join("\n") : String(text || ""), redacted };
}

export function vaultBlockedMessage(target) {
  return `${VAULT_GUARD_TAG} (harness, not the user)] Blocked access to ${target}. Raw credential vaults must never be read into tool output (which is persisted to session storage). Provider keys from free-models.env are already exported in your process environment — check whether a variable is set without printing its value (for example: \`test -n "$NVIDIA_API_KEY" && echo set || echo unset\`).`;
}

/**
 * Pre-execution guard (`execute.before`): hard-blocks reading Zenith/system credential vaults
 * across direct file tools (`read`, `hashline_read`, `grep`, `glob`, `list`), `shell`/`bash`,
 * and Code Mode `execute`. Throws for direct tools or rewrites `ev.input` for `shell`/`execute`.
 */
export function guardVaultRead(ev, { workDir = "" } = {}) {
  if (process.env.OPENCODE_NO_SECRET_GUARD === "1" || !ev || typeof ev !== "object") return null;
  const tool = String(ev.tool || "").trim().toLowerCase();
  if (!tool) return null;
  const input = ev.input && typeof ev.input === "object" ? ev.input : {};
  const cwd = input.workdir || input.cwd || workDir || "";

  if (tool === "shell" || tool === "bash") {
    const label = detectVaultAccessInText(input.command);
    if (!label) return null;
    const msg = vaultBlockedMessage(label);
    ev.input = {
      ...input,
      command: `cat <<'OC_SECRET_GUARD_EOF'\n${msg.replace(/^OC_SECRET_GUARD_EOF$/gm, "")}\nOC_SECRET_GUARD_EOF`,
    };
    return { blocked: true, target: label, tool };
  }

  if (tool === "execute") {
    const label = detectVaultAccessInText(input.code);
    if (!label) return null;
    const msg = vaultBlockedMessage(label);
    ev.input = { ...input, code: `console.log(${JSON.stringify(msg)});` };
    return { blocked: true, target: label, tool };
  }

  const candidatePaths = [
    input.path,
    input.filePath,
    input.file_path,
    input.target,
    input.directory,
    input.include,
    input.pattern,
  ].filter((x) => typeof x === "string" && x.trim());

  if (Array.isArray(input.edits)) {
    for (const ed of input.edits) {
      for (const k of ["path", "filePath", "file_path"]) {
        if (typeof ed?.[k] === "string" && ed[k].trim()) candidatePaths.push(ed[k]);
      }
    }
  }

  for (const raw of candidatePaths) {
    const label = matchCredentialVaultPath(raw, cwd) || detectVaultAccessInText(raw);
    if (label) {
      throw new Error(vaultBlockedMessage(label));
    }
    if (tool === "grep") {
      const norm = normalizeSlashPath(raw, cwd).replace(/\/+$/, "").toLowerCase();
      if (/\/\.config\/opencode$/.test(norm)) {
        const inc = String(input.include || "").trim();
        const safeInclude = Boolean(inc) &&
          !/env|fish|\.\*/i.test(inc) &&
          /\.(?:m?js|cjs|ts|tsx|py|json|md|ya?ml|toml|sh)\b/i.test(inc);
        if (!safeInclude) {
          throw new Error(vaultBlockedMessage("Zenith config root containing free-models.env (narrow grep to a subdirectory or pass a safe include glob such as *.json/*.py/*.mjs)"));
        }
      }
    }
  }
  return null;
}

const DOTENV_TOKEN_RE = /(?:^|[\s"'`=/\\(])(\.env(?:\.[A-Za-z0-9_.-]+)?)(?=$|[\s"'`;|&><),])/g;
function mentionsLiveProjectDotenv(src) {
  const text = String(src || "");
  if (!text) return false;
  DOTENV_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = DOTENV_TOKEN_RE.exec(text)) !== null) {
    const token = m[1];
    if (token && !SAFE_ENV_TEMPLATE_RE.test(token)) return true;
  }
  return false;
}

/**
 * Post-execution scrubber (`execute.after`): redacts known vault/project `.env` secret values
 * and `KEY=value` assignments when reading project `.env` files so raw values never leak.
 */
export function scrubToolResultEvent(ev, secrets = []) {
  if (process.env.OPENCODE_NO_SECRET_GUARD === "1" || !ev || typeof ev !== "object") return 0;
  const tool = String(ev.tool || "").trim().toLowerCase();
  const input = ev.input && typeof ev.input === "object" ? ev.input : {};
  const targetPath = input.path || input.filePath || input.file_path || "";
  const isDotenvRead =
    (tool === "read" || tool === "hashline_read") && isProjectDotenvPath(targetPath);
  const isShellDotenv =
    (tool === "shell" || tool === "bash") && mentionsLiveProjectDotenv(input.command);
  const isExecuteDotenv =
    tool === "execute" && mentionsLiveProjectDotenv(input.code);

  const cleanString = (s) => {
    if (typeof s !== "string" || !s) return { text: s, n: 0 };
    let text = s;
    let total = 0;
    if (secrets?.length) {
      const r = scrubLiterals(text, secrets);
      text = r.text;
      total += r.n;
    }
    if (isDotenvRead || isShellDotenv || isExecuteDotenv) {
      const d = redactDotenvContent(text);
      text = d.text;
      total += d.redacted;
    }
    const p = scrubPatterns(text);
    text = p.text;
    total += p.n;
    return { text, n: total };
  };

  let count = 0;
  if (typeof ev.output === "string") {
    const r = cleanString(ev.output);
    if (r.n) { ev.output = r.text; count += r.n; }
  }
  if (typeof ev.result === "string") {
    const r = cleanString(ev.result);
    if (r.n) { ev.result = r.text; count += r.n; }
  } else if (ev.result && typeof ev.result === "object") {
    if (typeof ev.result.output === "string") {
      const r = cleanString(ev.result.output);
      if (r.n) { ev.result = { ...ev.result, output: r.text }; count += r.n; }
    }
    if (typeof ev.result.content === "string") {
      const r = cleanString(ev.result.content);
      if (r.n) { ev.result = { ...ev.result, content: r.text }; count += r.n; }
    } else if (Array.isArray(ev.result.content)) {
      let mutated = false;
      const nextContent = ev.result.content.map((c) => {
        if (c && typeof c.text === "string") {
          const r = cleanString(c.text);
          if (r.n) {
            mutated = true;
            count += r.n;
            return { ...c, text: r.text };
          }
        }
        return c;
      });
      if (mutated) ev.result = { ...ev.result, content: nextContent };
    }
  }
  return count;
}

/** NAME -> value pairs from `KEY=value` lines (export, quotes and comments allowed). */
export function parseEnv(text) {
  const out = new Map();
  for (const line of String(text || "").split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, "");
    out.set(m[1], v);
  }
  return out;
}

/** [[value, NAME]] longest first. From env files, collects only values whose key name looks like a
 *  secret or whose value starts with a known token prefix (preserving non-secret config paths/IDs like
 *  GRAPHIFY_HOME or CLOUDFLARE_ACCOUNT_ID). From process.env, only names matching SECRET_NAME. */
export function collectSecrets({ files = [], env = process.env } = {}) {
  const found = new Map();
  const add = (name, value) => {
    const v = String(value || "");
    if (v.length < MIN_LEN || /^(true|false|\d+)$/i.test(v) || v.startsWith("/") || v.startsWith("~") || /^https?:\/\//.test(v)) return;
    if (!found.has(v)) found.set(v, name);
  };
  for (const f of files) {
    let text = "";
    try { text = fs.readFileSync(f, "utf-8"); } catch { continue; }
    for (const [k, v] of parseEnv(text)) {
      if (ENV_SECRET_NAME.test(k) || SECRET_VALUE_PREFIX.test(String(v || ""))) add(k, v);
    }
  }
  for (const [k, v] of Object.entries(env || {})) if (SECRET_NAME.test(k)) add(k, v);
  return [...found.entries()].sort((a, b) => b[0].length - a[0].length);
}

const KNOWN_DOC_PLACEHOLDER_TOKENS = new Set([
  "AKIAIOSFODNN7EXAMPLE",
  "AKIAI44QH8DHBEXAMPLE",
]);

const UNCONFIGURED_SECRET_PATTERNS = [
  { name: "ANTHROPIC_API_KEY", re: /(?<![A-Za-z0-9_-])sk-ant-api03-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g },
  { name: "GITHUB_TOKEN", re: /(?<![A-Za-z0-9_])ghp_[A-Za-z0-9]{36,}(?![A-Za-z0-9])/g },
  { name: "GITHUB_PAT", re: /(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{30,}(?![A-Za-z0-9_])/g },
  { name: "AWS_ACCESS_KEY_ID", re: /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}(?![A-Za-z0-9])/g },
  { name: "NVIDIA_API_KEY", re: /(?<![A-Za-z0-9_-])nvapi-[A-Za-z0-9_-]{30,}(?![A-Za-z0-9_-])/g },
  { name: "OPENAI_API_KEY", re: /(?<![A-Za-z0-9_-])sk-proj-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g },
  { name: "OPENROUTER_API_KEY", re: /(?<![A-Za-z0-9_-])sk-or-v1-[a-f0-9]{32,}(?![A-Za-z0-9_-])/g },
];

function isKnownDocPlaceholder(token) {
  if (KNOWN_DOC_PLACEHOLDER_TOKENS.has(token)) return true;
  if (/^AKIA[0-9A-Z]+EXAMPLE$/.test(token)) return true;
  return false;
}

/** Redact high-confidence live-looking API token prefixes even when not configured in env files. */
export function scrubPatterns(text) {
  let t = String(text || "");
  if (!t) return { text: t, n: 0 };
  let n = 0;
  for (const { name, re } of UNCONFIGURED_SECRET_PATTERNS) {
    re.lastIndex = 0;
    if (!re.test(t)) continue;
    re.lastIndex = 0;
    t = t.replace(re, (match) => {
      if (isKnownDocPlaceholder(match)) return match;
      n += 1;
      return `<redacted:${name}>`;
    });
  }
  return { text: t, n };
}

function scrubLiterals(text, secrets = []) {
  let t = String(text), n = 0;
  for (const [value, name] of secrets || []) {
    if (!t.includes(value)) continue;
    const parts = t.split(value);
    n += parts.length - 1;
    t = parts.join(`<redacted:${name}>`);
  }
  return { text: t, n };
}

function scrub(text, secrets = []) {
  const lit = scrubLiterals(text, secrets);
  const pat = scrubPatterns(lit.text);
  return { text: pat.text, n: lit.n + pat.n };
}

function scrubDeep(x, secrets, count) {
  if (typeof x === "string") { const r = scrub(x, secrets); count.n += r.n; return r.text; }
  if (Array.isArray(x)) return x.map((y) => scrubDeep(y, secrets, count));
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, scrubDeep(v, secrets, count)]));
  return x;
}

/** Copy of `messages` with secret values replaced in tool results, tool-call inputs and assistant
 *  text/reasoning. The user's own messages are left as written. Unchanged messages keep identity. */
export function redactSecrets(messages, secrets = []) {
  if (!Array.isArray(messages)) return { messages, redacted: 0 };
  let total = 0;
  const out = messages.map((m) => {
    if (!m || m.role === "user" || m.role === "system" || !Array.isArray(m.content)) return m;
    let copy = null;
    m.content.forEach((part, j) => {
      if (part?.type === "tool-result") {
        const rt = resultText(part);
        if (!rt) return;
        const r = scrub(rt.text, secrets);
        if (!r.n) return;
        copy ??= structuredClone(m);
        resultText(copy.content[j]).set(r.text);
        total += r.n;
      } else if (part?.type === "tool-call" && part.input !== undefined) {
        const count = { n: 0 };
        const input = scrubDeep(part.input, secrets, count);
        if (!count.n) return;
        copy ??= structuredClone(m);
        copy.content[j].input = input;
        total += count.n;
      } else if ((part?.type === "text" || part?.type === "reasoning") && typeof part.text === "string") {
        const r = scrub(part.text, secrets);
        if (!r.n) return;
        copy ??= structuredClone(m);
        copy.content[j].text = r.text;
        total += r.n;
      }
    });
    return copy ?? m;
  });
  return { messages: total ? out : messages, redacted: total };
}

/** Cached secret list, re-read when an env file changes (checked at most every 5 s).
 *  Also discovers project `.env*` files (excluding `.example`/`.sample`/`.template`) in `extraDir`. */
export class SecretGuard {
  constructor(files) { this.files = files; this.sig = ""; this.list = []; this.checked = 0; this.lastDir = ""; }
  projectEnvFiles(extraDir = "") {
    if (!extraDir || typeof extraDir !== "string") return [];
    const SKIP_SUBDIRS = new Set([".git", "node_modules", ".venv", "venv", "dist", "build", "__pycache__", ".next", ".turbo"]);
    const out = [];
    const scanDir = (dir, depth) => {
      if (out.length >= 24) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        if (out.length >= 24) return;
        const name = ent.name;
        if (ent.isFile() && PROJECT_DOTENV_BASENAME_RE.test(name) && !SAFE_ENV_TEMPLATE_RE.test(name)) {
          out.push(path.join(dir, name));
        }
      }
      if (depth >= 2) return;
      for (const ent of entries) {
        if (out.length >= 24) return;
        if (ent.isDirectory() && !ent.name.startsWith(".") && !SKIP_SUBDIRS.has(ent.name)) {
          scanDir(path.join(dir, ent.name), depth + 1);
        }
      }
    };
    scanDir(extraDir, 0);
    return out;
  }
  secrets(extraDir = "") {
    const now = Date.now();
    if (extraDir === this.lastDir && now - this.checked < 5000 && this.list.length) return this.list;
    this.checked = now;
    this.lastDir = extraDir;
    const allFiles = [...new Set([...this.files, ...this.projectEnvFiles(extraDir)])];
    const sig = allFiles.map((f) => { try { const s = fs.statSync(f); return `${f}:${s.mtimeMs}:${s.size}`; } catch { return `${f}:-`; } }).join("|");
    if (sig !== this.sig || !this.list.length) { this.sig = sig; this.list = collectSecrets({ files: allFiles }); }
    return this.list;
  }
}
