import { providerCapabilities } from "../../lib/provider-capabilities.mjs";

export function contextBudget(messages, model, system, tools, configDir) {
  const { caching, contextWindow } = providerCapabilities(model, configDir);
  // Heuristic only: never treat character counts as measured cache usage.
  const estimatedTokens = Math.ceil(JSON.stringify([system, tools, messages]).length / 4);
  const estimate = contextWindow ? estimatedTokens : null;
  const utilization = contextWindow ? estimate / contextWindow : null;
  const zone = utilization === null ? "unknown" :
    utilization >= .95 ? "emergency" : utilization >= .85 ? "compact" :
    utilization >= .75 ? "prepare-checkpoint" : utilization >= .60 ? "increase-retrieval" :
    utilization >= .40 ? "reduce-output" : "normal";
  return {
    estimate,
    estimatedTokens,
    contextWindow,
    utilization,
    zone,
    hasCache: caching !== false && (caching === true || utilization !== null),
    emergency: zone === "emergency",
  };
}
