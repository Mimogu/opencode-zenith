// Cache-safe Adaptive Reasoning Effort Router (<0.2 ms, zero I/O on warm mtime cache).
// Modulates per-step reasoning effort ("low" | "medium" | "high") via `ev.options`
// without mutating `ev.system`, `ev.tools`, or `ev.messages` (preserving 100% prompt cache hits).
// NEVER disables thinking ("none") on Claude/Anthropic models so signed thinking blocks remain valid.
import { providerCapabilities } from "../../lib/provider-capabilities.mjs";

const LOW_AGENTS = new Set([
  "explorer",
  "explore",
  "docs-lookup",
  "quick",
  "doc-updater",
  "title",
  "summary",
]);

const HIGH_AGENTS = new Set([
  "architect",
  "planner",
  "verifier",
  "code-reviewer",
  "security-reviewer",
  "database-reviewer",
  "build-error-resolver",
]);

const GATHER_TOOLS = new Set([
  "read",
  "grep",
  "glob",
  "list",
  "webfetch",
  "websearch",
  "codesearch",
]);

const BUGFIX_ARCH_RE = /\b(bug|fix|broken|crash(?:es|ing|ed)?|fail(?:s|ed|ing|ure)?|error|exception|traceback|panic|segfault|race condition|deadlock|memory leak|regression|corrupt(?:ed|ion)?|architect(?:ure)?|redesign|refactor|migrat(?:e|ion)|security|vulnerabilit(?:y|ies)|cve-\d+|root cause|debug|diagnos(?:e|is)|hangs?|stuck)\b/i;

const ERROR_TEXT_RE = /^\s*(?:error|Error:|ERROR|### Error)\b|\b(?:Traceback \(most recent call last\)|SyntaxError:|TypeError:|ReferenceError:|AssertionError|command not found|No such file or directory|Permission denied|exit(?:ed with)? code [1-9]\d*)\b|\[HARNESS CIRCUIT BREAKER\]|\[harness post-edit sensor\]/m;

const CLAUDE_MODEL_RE = /\b(?:claude|sonnet|opus|haiku|fable)\b|(?:^|\/)(?:omni-code|omni-review)$/i;

export function isClaudeOrAnthropicModel(model) {
  if (!model) return false;
  if (typeof model === "string") return model.startsWith("anthropic/") || CLAUDE_MODEL_RE.test(model);
  const provider = String(model.providerID || "");
  const id = String(model.id ?? model.modelID ?? model.model ?? "");
  return provider === "anthropic" || CLAUDE_MODEL_RE.test(`${provider}/${id}`);
}

export function supportsReasoning(model, configDir) {
  return Boolean(providerCapabilities(model, configDir).supportsReasoning);
}

function extractResultString(part) {
  const r = part?.result;
  if (!r) return "";
  if (typeof r === "string") return r;
  if (r.type === "error") return String(r.value?.error?.message || r.value || "error");
  if (typeof r.value === "string") return r.value;
  if (Array.isArray(r.value)) {
    let acc = "";
    for (const item of r.value) {
      if (item?.type === "text" && typeof item.text === "string") {
        acc += item.text + "\n";
        if (acc.length >= 2000) break;
      }
    }
    return acc;
  }
  return "";
}

function didToolPartFail(part) {
  if (!part) return false;
  if (part.isError || part.error) return true;
  if (part.result?.type === "error" || part.result?.type === "error-text") return true;
  if (part.state?.status === "error") return true;
  const exit = part.state?.metadata?.exit ?? part.state?.exit ?? part.metadata?.exit;
  if (typeof exit === "number" && exit !== 0) return true;
  const text = extractResultString(part);
  return text ? ERROR_TEXT_RE.test(text.slice(0, 2000)) : false;
}

function extractLatestTurnUserText(messages, lastUserIdx) {
  if (lastUserIdx < 0) return "";
  const m = messages[lastUserIdx];
  if (typeof m?.content === "string") return m.content;
  if (!Array.isArray(m?.content)) return "";
  let out = "";
  for (const p of m.content) {
    if (p?.type === "text" && typeof p.text === "string" && !p.text.startsWith("<system-reminder>")) {
      out += (out ? "\n" : "") + p.text;
    }
  }
  return out;
}

export function classifyEffort({ agent = "", messages = [], userText = "", breakerTripped = false } = {}) {
  const ag = String(agent || "").toLowerCase();
  if (LOW_AGENTS.has(ag)) return { effort: "low", reason: `agent:${ag}` };
  if (HIGH_AGENTS.has(ag)) return { effort: "high", reason: `agent:${ag}` };
  if (breakerTripped) return { effort: "high", reason: "breaker-trip" };

  const msgs = Array.isArray(messages) ? messages : [];
  let lastUserIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }

  let lastAssistantIdx = -1;
  for (let i = msgs.length - 1; i > lastUserIdx; i--) {
    if (msgs[i]?.role === "assistant") {
      lastAssistantIdx = i;
      break;
    }
  }

  // Step 1 of the current user turn (no assistant step yet after the user message)
  if (lastAssistantIdx < 0) {
    const promptText = userText || extractLatestTurnUserText(msgs, lastUserIdx);
    if (BUGFIX_ARCH_RE.test(promptText.slice(0, 4000))) {
      return { effort: "high", reason: "step1-bugfix-arch" };
    }
    return { effort: "medium", reason: "step1-default" };
  }

  // Inspect only the latest assistant step and any tool results following it (<0.05 ms)
  let hadToolResult = false;
  for (let i = lastAssistantIdx + 1; i < msgs.length; i++) {
    const m = msgs[i];
    if (m?.role !== "tool" || !Array.isArray(m.content)) continue;
    for (const part of m.content) {
      if (part?.type !== "tool-result") continue;
      hadToolResult = true;
      if (didToolPartFail(part)) {
        return { effort: "high", reason: "post-tool-error" };
      }
    }
  }

  const lastAssistant = msgs[lastAssistantIdx];
  const calls = Array.isArray(lastAssistant?.content)
    ? lastAssistant.content.filter((p) => p?.type === "tool-call" || p?.type === "tool")
    : [];

  if (calls.length > 0 && hadToolResult && calls.every((c) => GATHER_TOOLS.has(String(c.name || c.tool || "").toLowerCase()))) {
    return { effort: "low", reason: "pure-gather" };
  }

  return { effort: "medium", reason: "default" };
}

export function applyEffortOption(ev, { userText = "", breakerTripped = false, configDir } = {}) {
  if (!ev || process.env.OPENCODE_NO_EFFORT_ROUTER === "1") return null;
  if (!supportsReasoning(ev.model, configDir)) return null;

  const { effort, reason } = classifyEffort({
    agent: ev.agent,
    messages: ev.messages,
    userText,
    breakerTripped,
  });

  // Never allow "none" or disable thinking on Claude/Anthropic models mid-session.
  const safeEffort = effort === "low" || effort === "medium" || effort === "high" ? effort : "medium";
  const nextOptions = { ...(ev.options || {}) };

  if (isClaudeOrAnthropicModel(ev.model)) {
    if (nextOptions.thinking?.type === "disabled") delete nextOptions.thinking;
    if (nextOptions.enableThinking === false) delete nextOptions.enableThinking;
    if (nextOptions.reasoningEffort === "none" || nextOptions.reasoningEffort === "disabled") {
      delete nextOptions.reasoningEffort;
    }
    if (nextOptions.effort === "none" || nextOptions.effort === "disabled") {
      delete nextOptions.effort;
    }
  }

  if (ev.model?.providerID === "anthropic") {
    nextOptions.effort = safeEffort;
  } else {
    nextOptions.reasoningEffort = safeEffort;
  }

  ev.options = nextOptions;
  return { effort: safeEffort, reason };
}
