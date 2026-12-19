import { providerCapabilities } from "../../lib/provider-capabilities.mjs";

export function contextBudget(messages, model, system, tools) {
  const { caching, contextWindow } = providerCapabilities(model);
  // Heuristic only: never treat character counts as measured cache usage.
  const estimate = contextWindow ? Math.ceil(JSON.stringify([system, tools, messages]).length / 4) : null;
  const utilization = contextWindow ? estimate / contextWindow : null;
  const zone = utilization === null ? "unknown" :
    utilization >= .95 ? "emergency" : utilization >= .85 ? "compact" :
    utilization >= .75 ? "prepare-checkpoint" : utilization >= .60 ? "increase-retrieval" :
    utilization >= .40 ? "reduce-output" : "normal";
  return { estimate, utilization, zone, hasCache: caching !== false && utilization !== null, emergency: zone === "emergency" };
}
