// Cache-safe Adaptive Reasoning Effort Router (<0.2 ms, zero I/O on warm mtime cache).
// Modulates per-step reasoning effort ("low" | "medium" | "high") via `ev.options`
// without mutating `ev.system`, `ev.tools`, or `ev.messages` (preserving 100% prompt cache hits).
// NEVER disables thinking ("none") on Claude/Anthropic models so signed thinking blocks remain valid.
import { providerCapabilities, expandParamAliases, isProtectedWireParam } from "../../lib/provider-capabilities.mjs";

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
  "thermo-review",
  "thermo-quality-review",
  "comment-sicko",
]);

const GATHER_TOOLS = new Set([
  "read",
  "hashline_read",
  "rlm_analyze",
  "grep",
  "glob",
  "list",
  "webfetch",
  "websearch",
  "codesearch",
]);

const MECHANICAL_EDIT_TOOLS = new Set(["edit", "write", "hashline_edit"]);
const FORMAT_CMD_RE = /^\s*(?:npx\s+|bunx\s+)?(?:prettier|eslint\s+--fix|biome\s+(?:format|check\s+--write)|ruff\s+format|black|isort|gofmt|rustfmt|clang-format|shfmt)\b/i;
const TEST_CMD_RE = /\b(?:bun\s+test|npm\s+(?:run\s+)?test|pnpm\s+(?:run\s+)?test|yarn\s+test|pytest|vitest|jest|cargo\s+test|go\s+test|rspec|unittest|mocha|ava|tap)\b/i;

const BUGFIX_ARCH_RE = /\b(bug|fix|broken|crash(?:es|ing|ed)?|fail(?:s|ed|ing|ure)?|error|exception|traceback|panic|segfault|race condition|deadlock|memory leak|regression|corrupt(?:ed|ion)?|architect(?:ure)?|redesign|refactor|migrat(?:e|ion)|security|vulnerabilit(?:y|ies)|cve-\d+|root cause|debug|diagnos(?:e|is)|hangs?|stuck)\b/i;
const SECURITY_ARCH_DEEP_RE = /\b(architect(?:ure)?|redesign|security\s+audit|vulnerabilit(?:y|ies)|cve-\d+|auth(?:entication|orization)?\s+bypass|privilege\s+escalation|distributed\s+lock|deadlock|cross-service|multi-file\s+refactor)\b/i;
const MULTI_FILE_PROMPT_RE = /\b(across\s+(?:all|multiple|several)\s+(?:files|modules|services|packages)|multi-file|end-to-end\s+refactor|entire\s+codebase)\b/i;

const ERROR_TEXT_RE = /^\s*(?:error|Error:|ERROR|### Error)\b|\b(?:Traceback \(most recent call last\)|SyntaxError:|TypeError:|ReferenceError:|AssertionError|command not found|No such file or directory|Permission denied|exit(?:ed with)? code [1-9]\d*)\b|\[HARNESS CIRCUIT BREAKER\]|\[harness post-edit sensor\]/m;

const CLAUDE_MODEL_RE = /\b(?:claude|sonnet|opus|haiku|fable)\b|(?:^|\/)(?:omni-code|omni-review)$/i;
const FREE_MODEL_RE = /:free\b|openrouter\/.*:free/i;

export function isFreeTierModel(model) {
  if (!model) return false;
  if (typeof model === "string") return FREE_MODEL_RE.test(model);
  const provider = String(model.providerID || "");
  const id = String(model.id ?? model.modelID ?? model.model ?? "");
  return FREE_MODEL_RE.test(id) || FREE_MODEL_RE.test(`${provider}/${id}`);
}

export function isClaudeOrAnthropicModel(model, configDir) {
  if (!model) return false;
  if (typeof model === "object") {
    const cacheFmt = String(model.compatibility?.cacheFormat || model.capabilities?.cacheFormat || "").toLowerCase();
    const family = String(model.family || model.capabilities?.family || "").toLowerCase();
    if (cacheFmt === "anthropic" || family.includes("claude") || family.includes("anthropic")) return true;
  }
  const caps = providerCapabilities(model, configDir);
  if (
    caps.provider === "anthropic" ||
    caps.provider === "claude-agent" ||
    caps.isAnthropic === true ||
    String(caps.cacheFormat || "").toLowerCase() === "anthropic" ||
    /\b(?:claude|anthropic)\b/i.test(String(caps.family || ""))
  ) {
    return true;
  }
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

function analyzeTurnSignals(msgs, lastUserIdx) {
  const start = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
  const callById = new Map();
  const modifiedFiles = new Set();
  const testOutcomes = []; // boolean: true = failed, false = passed

  for (let i = start; i < msgs.length; i++) {
    const m = msgs[i];
    if (!Array.isArray(m?.content)) continue;
    if (m.role === "assistant") {
      for (const p of m.content) {
        if (p?.type !== "tool-call" && p?.type !== "tool") continue;
        const name = String(p.name || p.tool || "").toLowerCase();
        const inp = p.input || p.args || p.state?.input || {};
        if (p.id) callById.set(p.id, { name, input: inp });
        if (name === "edit" || name === "write" || name === "patch" || name === "multiedit" || name === "apply_patch" || name === "hashline_edit") {
          const fp = inp.filePath || inp.path || inp.file_path || inp.target;
          if (fp) modifiedFiles.add(String(fp));
          if (Array.isArray(inp.edits)) {
            for (const ed of inp.edits) {
              const efp = ed?.filePath || ed?.path || ed?.file_path;
              if (efp) modifiedFiles.add(String(efp));
            }
          }
        }
      }
    } else if (m.role === "tool") {
      for (const p of m.content) {
        if (p?.type !== "tool-result") continue;
        const call = p.id ? callById.get(p.id) : null;
        if (!call) continue;
        if (call.name === "shell" || call.name === "bash" || call.name === "run_command") {
          const cmd = String(call.input?.command || call.input?.cmd || "");
          if (TEST_CMD_RE.test(cmd)) {
            testOutcomes.push(didToolPartFail(p));
          }
        }
      }
    }
  }

  let consecutiveTestFailures = 0;
  for (let i = testOutcomes.length - 1; i >= 0; i--) {
    if (testOutcomes[i]) consecutiveTestFailures++;
    else break;
  }

  return {
    consecutiveTestFailures,
    modifiedFiles: modifiedFiles.size,
  };
}

function isRoutineMechanicalCalls(calls) {
  if (!calls.length) return false;
  if (calls.every((c) => GATHER_TOOLS.has(String(c.name || c.tool || "").toLowerCase()))) {
    return "pure-gather";
  }
  if (calls.length === 1) {
    const c = calls[0];
    const name = String(c.name || c.tool || "").toLowerCase();
    if (MECHANICAL_EDIT_TOOLS.has(name)) return "routine-single-edit";
    if (name === "shell" || name === "bash") {
      const cmd = String((c.input || c.args || {}).command || "");
      if (FORMAT_CMD_RE.test(cmd)) return "routine-format";
    }
  }
  return "";
}

function makeDecision(effort, reason, { consecutiveTestFailures = 0, modifiedFiles = 0 } = {}) {
  const escalated = effort === "high" || effort === "xhigh";
  return {
    effort,
    reason,
    escalated,
    mode: escalated ? "planner" : "executor",
    consecutiveTestFailures,
    modifiedFiles,
  };
}

export function classifyEffort({
  agent = "",
  messages = [],
  userText = "",
  breakerTripped = false,
  breakerTrips = 0,
  deadEndCount = 0,
  boosted = false,
} = {}) {
  const ag = String(agent || "").toLowerCase();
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

  const signals = lastAssistantIdx >= 0 ? analyzeTurnSignals(msgs, lastUserIdx) : { consecutiveTestFailures: 0, modifiedFiles: 0 };

  if (boosted) return makeDecision("xhigh", "cmd:boost", signals);
  if (LOW_AGENTS.has(ag)) return makeDecision("low", `agent:${ag}`);

  // Repeated circuit-breaker trips / dead-ends or consecutive test failures (>=2) -> xhigh
  if (breakerTrips >= 2 || (breakerTripped && deadEndCount >= 2)) {
    return makeDecision("xhigh", "breaker-repeated-trip", signals);
  }
  if (signals.consecutiveTestFailures >= 2) {
    return makeDecision("xhigh", "consecutive-test-failures", signals);
  }

  if (HIGH_AGENTS.has(ag)) return makeDecision("high", `agent:${ag}`, signals);
  if (breakerTripped) return makeDecision("high", "breaker-trip", signals);

  const promptText = userText || extractLatestTurnUserText(msgs, lastUserIdx);
  const promptHead = promptText.slice(0, 4000);

  // Step 1 of the current user turn (no assistant step yet after the user message)
  if (lastAssistantIdx < 0) {
    if (SECURITY_ARCH_DEEP_RE.test(promptHead) && MULTI_FILE_PROMPT_RE.test(promptHead)) {
      return makeDecision("xhigh", "step1-multi-file-arch-security", signals);
    }
    if (BUGFIX_ARCH_RE.test(promptHead)) {
      return makeDecision("high", "step1-bugfix-arch", signals);
    }
    return makeDecision("medium", "step1-default", signals);
  }

  // Inspect only the latest assistant step and any tool results following it (<0.05 ms)
  let hadToolResult = false;
  let hadToolError = false;
  for (let i = lastAssistantIdx + 1; i < msgs.length; i++) {
    const m = msgs[i];
    if (m?.role !== "tool" || !Array.isArray(m.content)) continue;
    for (const part of m.content) {
      if (part?.type !== "tool-result") continue;
      hadToolResult = true;
      if (didToolPartFail(part)) {
        hadToolError = true;
      }
    }
  }

  // Multi-file architecture/debugging/security escalation
  if (hadToolError) {
    if (signals.modifiedFiles >= 3 || SECURITY_ARCH_DEEP_RE.test(promptHead)) {
      return makeDecision("xhigh", "post-tool-error-complex", signals);
    }
    return makeDecision("high", "post-tool-error", signals);
  }

  if (signals.modifiedFiles >= 3) {
    if (SECURITY_ARCH_DEEP_RE.test(promptHead)) {
      return makeDecision("xhigh", "multi-file-arch-security", signals);
    }
    return makeDecision("high", "multi-file-scope", signals);
  }

  const lastAssistant = msgs[lastAssistantIdx];
  const calls = Array.isArray(lastAssistant?.content)
    ? lastAssistant.content.filter((p) => p?.type === "tool-call" || p?.type === "tool")
    : [];

  if (calls.length > 0 && hadToolResult) {
    const mech = isRoutineMechanicalCalls(calls);
    if (mech) return makeDecision("low", mech, signals);
  }

  return makeDecision("medium", "default", signals);
}

export function sanitizeModelOptions(model, options, configDir, capsArg = null) {
  if (!options || typeof options !== "object") return options;
  const caps = capsArg || providerCapabilities(model, configDir);
  if (!caps.unsupportedParams?.length) return options;
  const blocked = expandParamAliases(caps.unsupportedParams);
  let mutated = false;
  const cleaned = { ...options };
  for (const k of Object.keys(cleaned)) {
    if (!isProtectedWireParam(k) && blocked.has(k)) {
      delete cleaned[k];
      mutated = true;
    }
  }
  return mutated ? cleaned : options;
}

export function applyEffortOption(
  ev,
  { userText = "", breakerTripped = false, breakerTrips = 0, deadEndCount = 0, boosted = false, configDir, onEffortHint } = {}
) {
  if (!ev || process.env.OPENCODE_NO_EFFORT_ROUTER === "1") return null;
  const caps = providerCapabilities(ev.model, configDir);
  if (!caps.supportsReasoning) {
    if (ev.options && typeof ev.options === "object" && caps.unsupportedParams?.length) {
      ev.options = sanitizeModelOptions(ev.model, ev.options, configDir, caps);
    }
    return null;
  }

  const decision = classifyEffort({
    agent: ev.agent,
    messages: ev.messages,
    userText,
    breakerTripped,
    breakerTrips,
    deadEndCount,
    boosted,
  });

  // Never allow "none" or disable thinking on Claude/Anthropic models mid-session.
  let safeEffort =
    decision.effort === "low" || decision.effort === "medium" || decision.effort === "high" || decision.effort === "xhigh"
      ? decision.effort
      : "medium";
  let effectiveReason = decision.reason;

  // Explicit `/boost` escalates to xhigh (bypasses free-cap; Anthropic wire safety still maps xhigh -> high).
  // Otherwise cap free-tier / slow `:free` models at "medium" to prevent multi-minute reasoning monologues.
  if (boosted) {
    safeEffort = "xhigh";
    effectiveReason = "cmd:boost";
  } else if (isFreeTierModel(ev.model) && (safeEffort === "high" || safeEffort === "xhigh")) {
    safeEffort = "medium";
    effectiveReason = `${decision.reason}:free-cap`;
  }
  let nextOptions = { ...(ev.options || {}) };

  if (isClaudeOrAnthropicModel(ev.model, configDir)) {
    if (nextOptions.thinking?.type === "disabled") delete nextOptions.thinking;
    if (nextOptions.enableThinking === false) delete nextOptions.enableThinking;
    if (nextOptions.reasoningEffort === "none" || nextOptions.reasoningEffort === "disabled") {
      delete nextOptions.reasoningEffort;
    }
    if (nextOptions.effort === "none" || nextOptions.effort === "disabled") {
      delete nextOptions.effort;
    }
  }

  const pid = String(caps.provider || ev.model?.providerID || "").toLowerCase();
  if (pid === "anthropic" || pid === "claude-agent") {
    // Anthropic / claude-agent native `effort` supports low/medium/high (map xhigh -> high for wire safety)
    nextOptions.effort = safeEffort === "xhigh" ? "high" : safeEffort;
  } else if (pid === "google" || pid === "google-ai-plan" || pid.startsWith("google-")) {
    // Google / Google AI Ultra Plan APIs reject OpenAI's `reasoningEffort` parameter
    // ("Unknown parameter 'reasoningEffort'") and manage thinking via native model variants.
    delete nextOptions.reasoningEffort;
  } else {
    nextOptions.reasoningEffort = safeEffort;
  }

  if (caps.unsupportedParams?.length) {
    nextOptions = sanitizeModelOptions(ev.model, nextOptions, configDir, caps);
  }

  ev.options = nextOptions;

  const modelStr = typeof ev.model === "string"
    ? ev.model
    : ev.model
      ? `${ev.model.providerID || ""}${ev.model.providerID ? "/" : ""}${ev.model.id ?? ev.model.modelID ?? ev.model.model ?? ""}`
      : "";

  const escalated = safeEffort === "high" || safeEffort === "xhigh";
  const mode = escalated ? "planner" : "executor";
  const effortHint = {
    effort: safeEffort,
    reason: effectiveReason,
    escalated,
    mode,
    agent: String(ev.agent || ""),
    model: modelStr,
    consecutiveTestFailures: decision.consecutiveTestFailures,
    modifiedFiles: decision.modifiedFiles,
  };
  ev.effortHint = effortHint;
  if (typeof onEffortHint === "function") {
    try { onEffortHint(effortHint); } catch {}
  }

  return { ...decision, effort: safeEffort, reason: effectiveReason, escalated, mode, effortHint };
}
