import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELF_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function configDir() {
  return process.env.OPENCODE_CONFIG_DIR || SELF_DIR;
}

const profiles = {
  "free-only": [],
  "subscription-saver": [],
  balanced: ["subagent"],
  "maximum-quality": ["subagent", "fallback"],
  "paid-first": ["default", "subagent", "chore", "fallback"],
  custom: ["subagent", "fallback"],
};

export const DEFAULT_EXCLUDED_MODELS = [
  "opencode/subq-savant-1.4-free",
  "nvidia/nvidia/nemotron-3-ultra-550b-a55b",
  "openrouter/nvidia/nemotron-3-ultra-550b-a55b",
  "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
  "omniroute/nvidia/nvidia/nemotron-3-ultra-550b-a55b",
  "omniroute/openrouter/nvidia/nemotron-3-ultra-550b-a55b",
  "omniroute/openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
  "nvidia/stepfun-ai/step-5-preview",
  "nvidia/poolside/laguna-xs-2.1",
  "omniroute/nvidia/stepfun-ai/step-5-preview",
  "omniroute/nvidia/poolside/laguna-xs-2.1",
  "ddgw/*",
  "omniroute/ddgw/*",
];

export const KNOWN_PAID_PROVIDERS = new Set([
  "google-ai-plan",
  "anthropic",
  "openai",
  "google",
  "opencode-go",
  "claude-agent",
  "github-copilot",
  "vertex",
  "google-vertex",
  "bedrock",
  "amazon-bedrock",
  "azure",
  "xai",
]);

export const PAID_PROVIDER_SUFFIX_RE = /-(?:plan|pro|sub|subscription|copilot|enterprise)$/i;
export const RETIRED_PROVIDER_RE = /(?:^|\/)ddgw\//i;

export function isModelListed(model, list) {
  if (!Array.isArray(list) || typeof model !== "string") return false;
  const trimmed = model.trim();
  const id = trimmed.split("#")[0];
  for (const entry of list) {
    if (typeof entry !== "string" || !entry) continue;
    if (entry === id || entry === trimmed) return true;
    if (entry.endsWith("/*")) {
      const prefix = entry.slice(0, -1);
      if (prefix.length > 1 && id.startsWith(prefix)) return true;
    }
  }
  return false;
}

const listed = isModelListed;

let priceCache;
function meteredModels(filename) {
  const file = path.join(path.dirname(filename), "ladders.json");
  try {
    const { mtimeMs, size } = fs.statSync(file);
    if (priceCache?.file === file && priceCache.mtimeMs === mtimeMs && priceCache.size === size) {
      return priceCache.models;
    }
    const { meta } = JSON.parse(fs.readFileSync(file, "utf8"));
    const models = Object.keys(meta ?? {}).filter(id =>
      [meta[id]?.cost_input, meta[id]?.cost_output].some(cost => typeof cost === "number" && cost > 0));
    priceCache = { file, mtimeMs, size, models };
    return models;
  } catch {
    return priceCache?.file === file ? priceCache.models : [];
  }
}

export function loadZenithConfig(filename = path.join(configDir(), "zenith-config.json")) {
  try {
    const cfg = JSON.parse(fs.readFileSync(filename, "utf8").replace(/^\uFEFF/, ""));
    const optList = (k) => cfg[k] === undefined || (Array.isArray(cfg[k]) && cfg[k].every((v) => typeof v === "string"));
    if (
      cfg?.version === 1 &&
      Object.hasOwn(profiles, cfg.routingProfile) &&
      ["providers", "localModels", "paidModels", "paidActions"].every(
        (k) => Array.isArray(cfg[k]) && cfg[k].every((v) => typeof v === "string")
      ) &&
      optList("nonFreeModels") &&
      optList("strongModels") &&
      optList("weakModels") &&
      optList("excludedModels") &&
      optList("goModels") &&
      optList("goEconomy")
    ) {
      return {
        strongModels: [],
        weakModels: [],
        goModels: [],
        goEconomy: [],
        ...cfg,
        excludedModels: [...new Set([...DEFAULT_EXCLUDED_MODELS, ...(cfg.excludedModels ?? [])])],
        nonFreeModels: [...new Set([...(cfg.nonFreeModels ?? []), ...meteredModels(filename)])],
      };
    }
  } catch {}
  return {
    routingProfile: "free-only",
    providers: [],
    localModels: [],
    paidModels: [],
    paidActions: [],
    nonFreeModels: [],
    strongModels: [],
    weakModels: [],
    excludedModels: [...DEFAULT_EXCLUDED_MODELS],
    goModels: [],
    goEconomy: [],
  };
}

export function isFreeModel(model, cfg = loadZenithConfig()) {
  if (typeof model !== "string") return false;
  const id = model.split("#")[0];
  if (!id.includes("/")) return false;
  const provider = id.split("/")[0];
  if (RETIRED_PROVIDER_RE.test(id) || listed(model, cfg?.excludedModels)) return false;
  if (
    provider === "opencode-go" ||
    listed(model, cfg?.nonFreeModels) ||
    listed(model, cfg?.paidModels) ||
    listed(model, cfg?.goModels)
  ) {
    return false;
  }
  if (listed(model, cfg?.localModels)) return true;
  return (
    provider === "omniroute" ||
    provider === "nvidia" ||
    provider === "explabs" ||
    id === "opencode/big-pickle" ||
    /^opencode\/[^/]+-free$/.test(id) ||
    /^openrouter\/.+:free$/.test(id)
  );
}

export function isPaidModel(model, cfg = loadZenithConfig()) {
  if (typeof model !== "string") return false;
  const id = model.split("#")[0];
  const slash = id.indexOf("/");
  if (slash <= 0 || slash === id.length - 1) return false;
  if (RETIRED_PROVIDER_RE.test(id) || listed(model, cfg?.excludedModels)) return false;
  const provider = id.slice(0, slash);
  if (provider === "opencode-go") return true;
  if (
    listed(model, cfg?.paidModels) ||
    listed(model, cfg?.goModels) ||
    listed(model, cfg?.nonFreeModels)
  ) {
    return true;
  }
  if (listed(model, cfg?.localModels)) return false;
  if (KNOWN_PAID_PROVIDERS.has(provider) || PAID_PROVIDER_SUFFIX_RE.test(provider)) return true;
  if (provider === "openrouter" && !/:free$/i.test(id)) return true;
  return false;
}

// Manual primary selections don't pass through this policy. Only explicitly
// authorized providers and exact model IDs can participate in automation.
export function allowed(model, action, cfg = loadZenithConfig()) {
  if (cfg?.version !== 1 || typeof model !== "string") return false;
  const id = model.split("#")[0];
  if (!id.includes("/")) return false;
  if (RETIRED_PROVIDER_RE.test(id) || listed(model, cfg.excludedModels)) return false;
  if (action === "background" && !isFreeModel(model, cfg)) return false;
  if (["default", "chore"].includes(action) && cfg.routingProfile !== "paid-first" && !isFreeModel(model, cfg)) {
    return false;
  }
  const provider = id.split("/")[0];
  const providers = Array.isArray(cfg.providers) ? cfg.providers : [];
  if (isFreeModel(model, cfg)) {
    return (
      providers.includes(provider) ||
      (["fallback", "subagent"].includes(action) &&
        (listed(model, cfg.localModels) ||
          (cfg.routingProfile === "subscription-saver" &&
            providers.includes("opencode") &&
            provider === "openrouter")))
    );
  }
  if (!providers.includes(provider)) return false;
  if (!profiles[cfg.routingProfile]?.includes(action)) return false;
  if (!Array.isArray(cfg.paidActions) || !cfg.paidActions.includes(action)) return false;
  if (cfg.routingProfile === "paid-first") {
    const explicitPaid = [
      ...(Array.isArray(cfg.paidModels) ? cfg.paidModels : []),
      ...(Array.isArray(cfg.goModels) ? cfg.goModels : []),
      ...(Array.isArray(cfg.goEconomy) ? cfg.goEconomy : []),
    ];
    if (explicitPaid.length > 0) {
      return listed(model, explicitPaid);
    }
    return isPaidModel(model, cfg) && !listed(model, cfg.nonFreeModels);
  }
  return Boolean(listed(model, cfg.paidModels));
}
