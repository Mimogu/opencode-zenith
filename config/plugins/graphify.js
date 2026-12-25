// graphify OpenCode plugin
// Appends a knowledge graph reminder to the first tool output of a session
// when graphify-out/graph.json exists, without ever mutating shell inputs in
// execute.before (which would bypass OpenCode permission prompts and rtk.ts).
//
// One file for both runtimes. OpenCode 2 reads `id` and `setup()` from the
// default export; OpenCode 1 (1.3.4 and later) reads `server()` from it. Each
// ignores the other's function. Nothing is imported from an opencode package:
// a plain file in .opencode/plugins/ cannot resolve one.
import { existsSync } from "fs";
import { join } from "path";

export const REMINDER_NOTE =
  "\n[graphify] Project knowledge graph detected at graphify-out/graph.json — inspect graphify-out/GRAPH_REPORT.md before broad grep sweeps.";

const WATCHED_TOOLS = new Set(["shell", "bash", "read", "hashline_read", "rlm_analyze", "grep", "glob"]);
const MAX_REMINDED = 500;

const hasGraph = (directory) =>
  typeof directory === "string" && directory.length > 0 && existsSync(join(directory, "graphify-out", "graph.json"));

// A project and a directory above it (often ~) can each hold a copy of this
// file, and OpenCode loads both. OpenCode 2 fails the second plugin with the
// same id ("Duplicate plugin ID"), so the id carries this file's location. The
// copies share one record of who was reminded, so a session gets one reminder.
const location = [...import.meta.url].reduce((hash, ch) => (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0, 7);
const reminded = (globalThis.__graphifyReminded ??= new Set());

function markReminded(key) {
  if (reminded.has(key)) reminded.delete(key);
  reminded.add(key);
  while (reminded.size > MAX_REMINDED) {
    reminded.delete(reminded.values().next().value);
  }
}

function appendToEvent(event) {
  let appended = false;
  if (typeof event.result === "string") {
    event.result = event.result + REMINDER_NOTE;
    appended = true;
  } else if (event.result && typeof event.result === "object") {
    const next = { ...event.result };
    if (typeof next.content === "string") {
      next.content = next.content + REMINDER_NOTE;
      appended = true;
    } else if (Array.isArray(next.content)) {
      const idx = next.content.findLastIndex((c) => c?.type === "text" && typeof c.text === "string");
      if (idx >= 0) {
        next.content = next.content.map((c, i) => (i === idx ? { ...c, text: c.text + REMINDER_NOTE } : c));
      } else {
        next.content = [...next.content, { type: "text", text: REMINDER_NOTE.trimStart() }];
      }
      appended = true;
    }
    if (typeof next.output === "string") {
      next.output = next.output + REMINDER_NOTE;
      appended = true;
    }
    if (appended) event.result = next;
  }
  if (typeof event.output === "string") {
    event.output = event.output + REMINDER_NOTE;
    appended = true;
  }
  return appended;
}

export default {
  id: `graphify-${location.toString(16)}`,

  // OpenCode 2: hook execute.after so shell commands are never modified before permission checks.
  async setup(ctx) {
    await ctx?.tool?.hook?.("execute.after", (event) => {
      if (!event || event.status === "error" || event.error) return;
      const tool = String(event.tool ?? "").toLowerCase();
      if (!WATCHED_TOOLS.has(tool)) return;
      const dir = ctx?.location?.directory || event.input?.workdir || event.input?.cwd;
      const key = event.sessionID || dir;
      if (!key || reminded.has(key)) return;
      if (!hasGraph(dir)) return;

      if (appendToEvent(event)) {
        markReminded(key);
      }
    });
  },

  // OpenCode 1: hook tool.execute.after so output.args.command is never mutated before execution.
  async server({ directory }) {
    return {
      "tool.execute.after": async (input, output) => {
        const tool = String(input?.tool ?? "").toLowerCase();
        if (!WATCHED_TOOLS.has(tool) || !output || typeof output !== "object") return;
        if (reminded.has(directory)) return;
        if (!hasGraph(directory)) return;

        if (typeof output.output === "string") {
          output.output = output.output + REMINDER_NOTE;
          markReminded(directory);
        } else if (typeof output.result === "string") {
          output.result = output.result + REMINDER_NOTE;
          markReminded(directory);
        }
      },
    };
  },
};
