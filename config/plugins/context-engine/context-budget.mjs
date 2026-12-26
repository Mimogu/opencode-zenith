import { providerCapabilities } from "../../lib/provider-capabilities.mjs";

const CHARS_PER_TOKEN = 3.2;

export function contextBudget(messages, model, system, tools, configDir, opts = {}) {
  const options =
    configDir && typeof configDir === "object" && !Array.isArray(configDir)
      ? configDir
      : (opts && typeof opts === "object" ? opts : {});
  const resolvedConfigDir = typeof configDir === "string" ? configDir : options.configDir;

  const { caching, contextWindow } = providerCapabilities(model, resolvedConfigDir);

  // Code-safe heuristic fallback (~3.2 chars/token) when provider-measured tokens are unavailable.
  const heuristicTokens = Math.ceil(JSON.stringify([system, tools, messages]).length / CHARS_PER_TOKEN);
  const measuredRaw = Number(options.measuredTokens);
  const measured = Number.isFinite(measuredRaw) && measuredRaw > 0;
  const estimatedTokens = measured ? Math.ceil(measuredRaw) : heuristicTokens;

  const compactionCount = Math.max(0, Number(options.compactionCount) || 0);
  const failoverSafeMode = Boolean(options.failoverSafeMode);

  const estimate = contextWindow ? estimatedTokens : null;
  const utilization = contextWindow ? estimate / contextWindow : null;

  // Dual-ceiling thresholds: both % of contextWindow AND absolute token caps.
  const t1 = contextWindow ? Math.min(Math.round(0.45 * contextWindow), 100_000) : 100_000;
  const t2Cap = failoverSafeMode ? 110_000 : 175_000;
  const t2 = contextWindow ? Math.min(Math.round(0.68 * contextWindow), t2Cap) : t2Cap;
  const t3 = contextWindow ? Math.min(Math.round(0.80 * contextWindow), 190_000) : 190_000;
  const t4 = contextWindow ? Math.min(Math.round(0.90 * contextWindow), 240_000) : 240_000;
  const thresholds = { mask: t1, compact: t2, rollover: t3, emergency: t4 };

  const emergency = estimatedTokens >= t4 || (utilization !== null && utilization >= 0.90);
  const shouldRollover = emergency || estimatedTokens >= t3 || compactionCount >= 2;
  const shouldCompact = shouldRollover || estimatedTokens >= t2;
  const shouldMask = shouldCompact || estimatedTokens >= t1;

  const tier =
    emergency ? "emergency" :
    shouldRollover ? "rollover" :
    shouldCompact ? "compact" :
    shouldMask ? "mask" :
    "normal";

  const zone = utilization === null ? "unknown" :
    emergency || utilization >= 0.95 ? "emergency" :
    shouldRollover || utilization >= 0.85 ? "compact" :
    shouldCompact || utilization >= 0.75 ? "prepare-checkpoint" :
    utilization >= 0.60 ? "increase-retrieval" :
    shouldMask || utilization >= 0.40 ? "reduce-output" : "normal";

  return {
    estimate,
    estimatedTokens,
    heuristicTokens,
    measured,
    contextWindow,
    utilization,
    zone,
    tier,
    thresholds,
    compactionCount,
    failoverSafeMode,
    hasCache: caching !== false && (caching === true || utilization !== null),
    shouldMask,
    shouldCompact,
    shouldRollover,
    emergency,
  };
}
