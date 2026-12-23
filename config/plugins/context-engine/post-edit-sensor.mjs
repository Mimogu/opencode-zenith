// Zero-Turn-Waste Post-Edit Syntax & Symbol Micro-Sensor.
// Runs in `tool.hook("execute.after")` on succeeded file-modifying calls.
// Appends 0 bytes when valid; appends a concise 1-4 line diagnostic notice when broken.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const SENSOR_TAG = "[harness post-edit sensor]";

const EDIT_TOOLS = new Set(["edit", "write", "patch", "multiedit", "apply_patch"]);
const SKIP_PATH_RE = /(?:^|[\\/])(?:__fixtures__|__snapshots__|fixtures?|templates?)(?:[\\/]|$)|\.snap$|\.template(?:\.[^/\\]+)?$|\.(?:tpl|tmpl|hbs|mustache|ejs|eta|j2|jinja2?)$/i;
const TEMPLATE_PLACEHOLDER_RE = /\{\{[^{}\n]+\}\}/;
const ANSI_RE = /\x1B\[[0-?]*[ -/]*[@-~]/g;
const MAX_CHECK_BYTES = 2 * 1024 * 1024;

const JS_LOADERS = new Map([
  [".js", "js"],
  [".mjs", "js"],
  [".cjs", "js"],
  [".jsx", "jsx"],
  [".ts", "ts"],
  [".tsx", "tsx"],
]);

export function extractEditedPaths(tool, input) {
  const name = String(tool || "").toLowerCase();
  if (!EDIT_TOOLS.has(name) || !input || typeof input !== "object") return [];
  const raw = [];
  const direct = input.filePath ?? input.path ?? input.file_path ?? input.target;
  if (typeof direct === "string" && direct.trim()) raw.push(direct.trim());

  if (Array.isArray(input.edits)) {
    for (const ed of input.edits) {
      const p = ed?.filePath ?? ed?.path ?? ed?.file_path;
      if (typeof p === "string" && p.trim()) raw.push(p.trim());
    }
  }

  if (name === "apply_patch" || name === "patch") {
    const patchBody = String(input.patch ?? input.patchText ?? input.diff ?? input.content ?? "");
    if (patchBody) {
      for (const m of patchBody.matchAll(/^\*\*\*\s+(?:Update|Add)\s+File:\s+(.+)$/gm)) {
        if (m[1]?.trim()) raw.push(m[1].trim());
      }
      for (const m of patchBody.matchAll(/^\+\+\+\s+(?:b\/)?([^\t\r\n]+)$/gm)) {
        const p = m[1]?.trim();
        if (p && p !== "/dev/null") raw.push(p);
      }
    }
  }

  const baseDir = typeof (input.workdir ?? input.cwd) === "string" ? (input.workdir ?? input.cwd) : "";
  const seen = new Set();
  const out = [];
  for (const p of raw) {
    const resolved = path.isAbsolute(p) ? p : baseDir ? path.resolve(baseDir, p) : path.resolve(p);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      out.push({ display: p, resolved });
    }
  }
  return out;
}

export function shouldSkipSensorPath(filePath) {
  if (!filePath) return true;
  return SKIP_PATH_RE.test(filePath);
}

function cleanDiagLines(text, maxLines = 4) {
  return String(text || "")
    .replace(ANSI_RE, "")
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)
    .slice(0, maxLines);
}

function formatBunTranspilerError(err) {
  if (Array.isArray(err?.errors) && err.errors.length > 0) {
    const lines = [];
    for (const item of err.errors.slice(0, 3)) {
      if (item?.position && item.position.line != null) {
        const loc = `line ${item.position.line}:${item.position.column ?? 0}`;
        lines.push(`${loc}: ${item.message || "Syntax error"}`);
      } else {
        const rendered = typeof Bun !== "undefined" && Bun.inspect ? Bun.inspect(item) : String(item?.message || item);
        for (const l of cleanDiagLines(rendered, 2)) lines.push(l);
      }
      if (lines.length >= 4) break;
    }
    if (lines.length) return lines.slice(0, 4);
  }
  return cleanDiagLines(err?.message || String(err), 4);
}

export function checkFileSyntaxAndSymbols(filePath) {
  if (shouldSkipSensorPath(filePath)) return null;
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size > MAX_CHECK_BYTES) return null;

  const ext = path.extname(filePath).toLowerCase();
  if (!ext) return null;

  if (ext === ".json") {
    let src = "";
    try {
      src = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    } catch {
      return null;
    }
    if (TEMPLATE_PLACEHOLDER_RE.test(src)) return null;
    try {
      JSON.parse(src);
      return null;
    } catch (e) {
      return cleanDiagLines(e?.message || String(e), 4);
    }
  }

  if (ext === ".toml") {
    if (typeof Bun === "undefined" || typeof Bun.TOML?.parse !== "function") return null;
    let src = "";
    try {
      src = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    } catch {
      return null;
    }
    if (TEMPLATE_PLACEHOLDER_RE.test(src)) return null;
    try {
      Bun.TOML.parse(src);
      return null;
    } catch (e) {
      return cleanDiagLines(e?.message || String(e), 4);
    }
  }

  if (JS_LOADERS.has(ext)) {
    const loader = JS_LOADERS.get(ext);
    let src = "";
    try {
      src = fs.readFileSync(filePath, "utf8");
    } catch {
      return null;
    }
    // Preserve exact line numbers when stripping a leading shebang line.
    const normalized = src.startsWith("#!") ? src.replace(/^#![^\r\n]*/, "//") : src;
    if (typeof Bun !== "undefined" && typeof Bun.Transpiler === "function") {
      try {
        const transpiler = new Bun.Transpiler({ loader });
        transpiler.scan(normalized);
        transpiler.transformSync(normalized);
        return null;
      } catch (e) {
        return formatBunTranspilerError(e);
      }
    }
    if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
      const res = spawnSync("node", ["--check", filePath], { timeout: 400, encoding: "utf8" });
      if (res.error || res.signal || res.status === 0) return null;
      return cleanDiagLines(res.stderr || res.stdout, 4);
    }
    return null;
  }

  if (ext === ".py") {
    const ruff = spawnSync(
      "ruff",
      ["check", "--select=E9,F63,F7,F82", "--output-format=concise", "--quiet", filePath],
      { timeout: 400, encoding: "utf8" }
    );
    if (!ruff.error) {
      if (ruff.signal || ruff.status === 0) return null;
      const lines = cleanDiagLines(ruff.stdout || ruff.stderr, 4);
      return lines.length ? lines : null;
    }
    if (ruff.error.code === "ENOENT") {
      const pyc = spawnSync("python3", ["-m", "py_compile", filePath], { timeout: 400, encoding: "utf8" });
      if (pyc.error || pyc.signal || pyc.status === 0) return null;
      const lines = cleanDiagLines(pyc.stderr || pyc.stdout, 4);
      return lines.length ? lines : null;
    }
    return null;
  }

  if (ext === ".sh" || ext === ".bash") {
    const sh = spawnSync("bash", ["-n", filePath], { timeout: 300, encoding: "utf8" });
    if (sh.error || sh.signal || sh.status === 0) return null;
    const lines = cleanDiagLines(sh.stderr || sh.stdout, 4);
    return lines.length ? lines : null;
  }

  return null;
}

export function appendToToolAfterEvent(ev, suffix) {
  if (!ev || !suffix) return false;
  let touched = false;

  if (typeof ev.result === "string") {
    if (!ev.result.includes(SENSOR_TAG)) {
      ev.result = ev.result + suffix;
      touched = true;
    }
  } else if (ev.result && typeof ev.result === "object") {
    const nextResult = { ...ev.result };
    if (Array.isArray(nextResult.content)) {
      const already = nextResult.content.some((c) => typeof c?.text === "string" && c.text.includes(SENSOR_TAG));
      if (!already) {
        const content = nextResult.content.slice();
        let lastTextIdx = -1;
        for (let i = content.length - 1; i >= 0; i--) {
          if (content[i]?.type === "text" && typeof content[i].text === "string") {
            lastTextIdx = i;
            break;
          }
        }
        if (lastTextIdx >= 0) {
          content[lastTextIdx] = { ...content[lastTextIdx], text: content[lastTextIdx].text + suffix };
        } else {
          content.push({ type: "text", text: suffix.trimStart() });
        }
        nextResult.content = content;
        touched = true;
      }
    }
    if (typeof nextResult.output === "string" && !nextResult.output.includes(SENSOR_TAG)) {
      nextResult.output = nextResult.output + suffix;
      touched = true;
    }
    if (typeof nextResult.value === "string" && !nextResult.value.includes(SENSOR_TAG)) {
      nextResult.value = nextResult.value + suffix;
      touched = true;
    }
    if (touched) ev.result = nextResult;
  }

  if (typeof ev.output === "string" && !ev.output.includes(SENSOR_TAG)) {
    ev.output = ev.output + suffix;
    touched = true;
  }

  return touched;
}

export function runPostEditSensor(ev) {
  if (!ev || process.env.OPENCODE_NO_POST_EDIT_SENSOR === "1") return null;
  if (ev.status === "error" || ev.error) return null;
  const tool = String(ev.tool || "").toLowerCase();
  if (!EDIT_TOOLS.has(tool)) return null;

  // Do not run if the edit tool reported failure inside its own output
  const existingText =
    typeof ev.result === "string"
      ? ev.result
      : typeof ev.output === "string"
        ? ev.output
        : (Array.isArray(ev.result?.content) ? ev.result.content.map((c) => c?.text || "").join("\n") : "") ||
          String(ev.result?.output ?? ev.result?.value ?? "");
  if (/^\s*(?:Error:|### Error\b|oldString not found|Failed to apply)/m.test(existingText.slice(0, 500))) {
    return null;
  }

  const targets = extractEditedPaths(tool, ev.input);
  if (!targets.length) return null;

  const notices = [];
  for (const { display, resolved } of targets) {
    if (shouldSkipSensorPath(display) || shouldSkipSensorPath(resolved)) continue;
    const issues = checkFileSyntaxAndSymbols(resolved);
    if (issues && issues.length > 0) {
      notices.push(
        `\n\n${SENSOR_TAG} Syntax/symbol issue in ${display}:\n${issues.slice(0, 4).join("\n")}\nFix before continuing.`
      );
    }
  }

  if (!notices.length) return null;
  const suffix = notices.join("");
  appendToToolAfterEvent(ev, suffix);
  return suffix;
}
