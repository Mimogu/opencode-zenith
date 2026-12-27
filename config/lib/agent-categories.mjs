// Canonical agent -> ladder category mapping shared across plugins (auto-failover, subagent-dedupe, etc.).
// Covers all 23 agents in config/agents/ plus common aliases and internal harness roles.

export const AGENT_CATEGORY = Object.freeze({
  // Primary & coding / execution agents
  build: "build",
  coder: "build",
  balanced: "build",
  browser: "build",
  "build-error-resolver": "build",
  "refactor-cleaner": "build",
  "tdd-guide": "build",
  "e2e-runner": "build",
  "harness-optimizer": "build",

  // Planning / architecture agents
  architect: "plan",
  planner: "plan",
  plan: "plan",

  // Exploration / documentation / compaction agents
  explorer: "explore",
  explore: "explore",
  "docs-lookup": "explore",
  "doc-updater": "explore",
  compaction: "explore",

  // Review / verification agents
  verifier: "review",
  review: "review",
  reviewer: "review",
  "code-reviewer": "review",
  "security-reviewer": "review",
  "database-reviewer": "review",
  "thermo-review": "review",
  "thermo-quality-review": "review",
  "comment-sicko": "review",

  // Quick / lightweight / local agents
  quick: "quick",
  local: "quick",
  text: "quick",

  // Dedicated multimodal vision agent
  vision: "vision",

  // Internal roles
  breakwater: "breakwater",
});

/** Resolves the canonical ladder category for an agent name (or `fallback` when unknown). */
export function categoryForAgent(agent, fallback = "build") {
  if (typeof agent !== "string") return fallback;
  const key = agent.trim();
  if (!key) return fallback;
  return AGENT_CATEGORY[key] || AGENT_CATEGORY[key.toLowerCase()] || fallback;
}
