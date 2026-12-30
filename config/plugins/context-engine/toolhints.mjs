import { fileURLToPath } from "url";
import path from "path";
import fs from "fs";
// Tool hints: a failed tool call gets one line telling the model what works instead, written
// into the error itself (the one place a weak model is guaranteed to read). Measured failure:
// 2026-11-04 a browser subagent hit "Web search rate limited (HTTP 429)" 16 times in one run and
// kept retrying the same provider, and fetched Amazon/Jumia with webfetch (503/403) instead of a
// browser. Hints depend only on the tool result text, so every step sends identical bytes.

import { resultText } from "./linkcheck.mjs";
import { shellWrites, validatorFor } from "./validators.mjs";
import { browserSheet, browserServers, browserToolNames } from "./browsers.mjs";

const TAG = "[harness hint";
const KNOWN_MCP = [...browserServers(), "context7", "memory"];
const DEFAULT_BASE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const mcpCache = new Map();
function mcpServers() {
  const base = path.resolve(process.env.OPENCODE_CONFIG_DIR || DEFAULT_BASE);
  if (mcpCache.has(base)) return mcpCache.get(base);
  let list = [...KNOWN_MCP];
  try {
    const cfgFile = ["opencode.json", "opencode.json.template"]
      .flatMap((f) => [path.join(base, f), path.join(DEFAULT_BASE, f)])
      .find((f) => fs.existsSync(f));
    if (cfgFile) {
      const mcp = JSON.parse(fs.readFileSync(cfgFile, "utf-8")).mcp || {};
      const configured = Object.keys(mcp.servers || mcp);
      list = [...new Set([...configured, ...KNOWN_MCP])];
    }
  } catch {}
  if (mcpCache.size > 32) mcpCache.clear();
  mcpCache.set(base, list);
  return list;
}
// hosts that answer plain fetches with 403/503/challenges but work in a real browser
const BOT_WALL = /\b(amazon\.[a-z.]+|jumia\.[a-z.]+|noon\.com|aliexpress\.com|ebay\.[a-z.]+|walmart\.com|bestbuy\.com|linkedin\.com|instagram\.com|facebook\.com|x\.com|twitter\.com|reddit\.com|cloudflare)\b/i;

const RULES = [
  {
    // 2026-11-06 a fast model called memory_add directly, got this, and told the user "noted"
    when: (name, text) => /No tool named "[^"]+" is currently available/i.test(text),
    hint: "MCP tools are not called directly here: run them inside `execute`, e.g. `await tools.memory.memory_add({ domain, title, content, origin, evidence })`. If unsure of the server or the fields, first `await search({ query: \"<tool name>\" })` in `execute`. Then call it again; until it succeeds, do not tell the user it was done.",
  },
  {
    // a real 429 from a search call (not search results that merely mention rate limits)
    when: (name, text) => /\bHTTP 429\b|rate[- ]limited \(|Too Many Requests|"(?:status|code)":\s*429\b/i.test(text)
      && (/search/i.test(name) || (name === "execute" && text.length < 3000 && /search|exa/i.test(text))),
    hint: "Rate limited. Read known URLs directly via Code Mode `fetch()` (or `webfetch` on OpenCode 2.6.x) if permitted. Avoid repeating the limited request; native `websearch` may also use Exa. " + browserSheet("exa"),
  },
  {
    when: (name, text) => (/webfetch|fetch/i.test(name) || (name === "execute" && /\b(?:fetch|webfetch|HTTP|status)\b/i.test(text))) && BOT_WALL.test(text) && /\b(403|429|503)\b|Just a moment|Robot Check|captcha|timed out|Transport error/i.test(text),
    hint: "The page is unverified. Read the title, price and stock only from a loaded page. " + browserSheet("browser"),
  },
  {
    when: (name, text) => (/webfetch|fetch/i.test(name) || (name === "execute" && /\b(?:fetch|webfetch|Transport error|non 2xx status code)\b/i.test(text))) && /\b(500|502|503|504)\b|timed out|Transport error|ECONNRESET|ETIMEDOUT/i.test(text),
    hint: "Retry once. If still inaccessible, report the failure without claiming page contents. " + browserSheet("browser"),
  },
  {
    // 2026-11-06 the read-only verifier had python3 refused 5 times in rephrased forms, then spent
    // 8 minutes hand-computing float arithmetic it could not run
    when: (name, text) => /^(shell|bash)$/.test(name) && /permission\.rejected|Permission denied: shell\b/i.test(text),
    hint: "Only this command was refused, not the shell: commands on your allow-list (git status/diff/log, ls, cat, grep, tests and linters for a verifier) still work when run alone, one per call. A chain (&&, ;, |) is refused when any part is not allowed, so split it (2026-11-24: one refused chain made the verifier report every phase BLOCKED). Rephrasing a refused command (cd …&&, another interpreter, a pipe) is refused too. If you are a read-only subagent: do not work the result out by hand at length; read the code, and put the exact command under \"Needs running\" in your report for the caller to run. Otherwise it needs the user's approval: ask, or report it.",
  },
  {
    // OpenCode connects MCP servers on first use (4-10 s): until then a call answers "Unknown tool
    // '<server>.<tool>'". 2026-11-18 a headless run read that as "playwright does not exist", started
    // Firefox by hand, tried other tools and needed 37 steps; 17 such results in a week.
    when: (name, text) => /^execute$/.test(name) && mcpServers().includes((text.match(/Unknown tool '([\w-]+)\.[\w-]+'/) || [])[1]),
    hint: (name, text) => {
      const [, server, tool] = text.match(/Unknown tool '([\w-]+)\.([\w-]+)'/);
      const known = browserToolNames(server);
      if (browserSheet(server)) {
        const reason = known?.includes(tool) ? "The connection may still be starting." : "Check the tool name and availability.";
        return `${reason} ${browserSheet(server)} Retry only if listed. If unavailable, report it; never switch without permission.`;
      }
      return `The ${server} server is still starting: OpenCode connects each MCP server on its first use, which takes a few seconds. Repeat the same call to tools["${server}"].${tool} (do not switch to another browser or tool, do not start a browser by hand). If it still says Unknown tool after two tries, run \`await search({ query: "${server} ${tool}" })\` in execute and use the exact name it returns.`;
    },
  },
  {
    // a browser server answering 500 on every tab is broken server-side, not a bad call: do not
    // spend the task reinstalling it (2026-11-18 a broken browser cache cost 10 min and 663 MB)
    when: (name, text) => /^execute$/.test(name) && /(?:browser?|rune) (?:server )?error: 5\d\d|(?:browser?|rune).{0,40}Internal server error/i.test(text),
    hint: "Report the browser server error. Do not switch browsers, restart, reinstall or download anything without permission.",
  },
  {
    // OpenCode runs subagents in the background: 2026-11-18 one image was sent to the vision subagent 16
    // times, each call answering "working in the background"
    when: (name, text) => /^(subagent|task)$/.test(name) && /working in the background/i.test(text),
    hint: "It is already running; calling it again starts another copy and returns this same note. Do not call it again for the same task: continue with other work, or end your step; its answer arrives as a <subagent> message. To look at one image file now, run `see <file> \"question\"` in the shell instead: it answers in the same call.",
  },
  {
    when: (name, text) => /^(shell|bash)$/.test(name) && /command not found|No such file or directory.*\/bin\//i.test(text),
    hint: "Find the real command before trying again: `command -v <name>`, `pacman -Qo <path>`, `pacman -F <name>` or `<tool> --help`. Do not guess a different command name.",
  },
  {
    when: (name, text) => /^(edit|patch|multiedit)$/.test(name) && /oldString not found|not found in content|multiple matches|found multiple times|mismatch/i.test(text),
    hint: "Switch to `hashline_read` + `hashline_edit` for deterministic hash-anchored line edits without whitespace or uniqueness mismatches.",
  },
  {
    when: (name, text) => /^read$/.test(name) && /too large|exceeds|truncated|bytes\)/i.test(text) && text.length > 4000,
    hint: "For very large files/logs, use `rlm_analyze` to run a bounded read-only Python query instead of pulling raw chunks into context.",
  },
];

// A failed Code Mode call gets discovery instructions for the namespaces it used.
const CALL_ERROR = /### Error|\bError:|is not a function|Invalid arguments|Missing key|Unknown identifier|Invalid function format|cannot receive keyboard focus|not found in the current page snapshot|No tool named/i;
function browserHint(name, input, text) {
  if (!/^execute$/.test(name) || !CALL_ERROR.test(text)) return "";
  const code = String(input?.code || "");
  const used = [...new Set([...code.matchAll(/tools\s*\[\s*["'`]([\w-]+)["'`]\s*\]|tools\.([\w]+)/g)].map((m) => m[1] || m[2]))];
  const known = browserServers();
  const servers = used.filter((s) => known.includes(s));
  if (!servers.length) return "";
  return `${servers.map((s) => browserSheet(s)).join("\n")}\nUse only live names and fields; do not retry the same call unchanged.`;
}

/** A config file of the user's machine was just written: name the command that makes the program
 *  itself check it (validators.mjs). Depends only on the call's input, so every step sends the same bytes. */
function configHint(name, input) {
  if (!input) return "";
  const files = /^(write|edit|patch|multiedit|hashline_edit)$/.test(name) ? [input.path ?? input.filePath ?? input.file_path]
    : /^(shell|bash)$/.test(name) ? shellWrites(input.command, input.workdir) : [];
  for (const f of files) {
    const v = f && validatorFor(f, input.workdir);
    if (v && !(/^(shell|bash)$/.test(name) && v.ran.test(String(input.command)))) {
      return `This is a config file the program reads at startup. Check it now, before anything else: \`${v.cmd}\`, and fix what it reports. ${v.note ? v.note + " " : ""}Options, functions and keys you did not see in the installed docs or example config are guesses: confirm each or leave it out. Until the check passes, do not tell the user it works.`;
    }
  }
  return "";
}

/** Copy of `messages` with a hint appended to each failed tool result a rule matches, and to each
 *  write of a machine config file that has a checker. */
export function addHints(messages) {
  if (!Array.isArray(messages)) return { messages, hints: 0 };
  let hints = 0;
  const inputs = new Map(); // tool-call id -> input
  for (const m of messages) {
    if (!Array.isArray(m?.content)) continue;
    for (const p of m.content) if (p?.type === "tool-call" && p.id) inputs.set(p.id, p.input);
  }
  const out = messages.map((m) => {
    if (!Array.isArray(m?.content) || !m.content.some((p) => p?.type === "tool-result")) return m;
    let copy = null;
    m.content.forEach((part, j) => {
      if (part?.type !== "tool-result") return;
      const failed = part.result?.type === "error" || part.result?.type === "error-text";
      const rt = resultText(part);
      if (!rt || rt.text.includes(TAG)) return;
      const name = String(part.name || "");
      let hint = "";
      // shell and execute (MCP calls in Code Mode) report failures inside a normal result
      if (failed || /^(shell|bash|execute|subagent|task)$/.test(name)) { const rule = RULES.find((r) => r.when(name, rt.text)); hint = typeof rule?.hint === "function" ? rule.hint(name, rt.text) : rule?.hint || ""; }
      if (!hint) hint = browserHint(name, inputs.get(part.id), rt.text);
      if (!hint && !failed) hint = configHint(name, inputs.get(part.id));
      if (!hint) return;
      copy ??= structuredClone(m);
      resultText(copy.content[j]).set(`${rt.text}\n\n${TAG} (harness, not the user)] ${hint}`);
      hints += 1;
    });
    return copy ?? m;
  });
  return { messages: hints ? out : messages, hints };
}

export const _internal = { RULES, BOT_WALL };
