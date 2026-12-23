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
  custom: ["subagent", "fallback"],
};

function listed(model, list) {
  if (!Array.isArray(list) || typeof model !== "string") return false;
  const id = model.split("#")[0];
  return list.includes(id) || list.includes(model);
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
      optList("excludedModels")
    ) {
      return { nonFreeModels: [], strongModels: [], weakModels: [], excludedModels: [], ...cfg };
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
    excludedModels: [],
  };
}

export function isFreeModel(model, cfg = loadZenithConfig()) {
  if (typeof model !== "string") return false;
  const id = model.split("#")[0];
  if (!id.includes("/")) return false;
  const provider = id.split("/")[0];
  if (listed(model, cfg?.excludedModels)) return false;
  if (
    provider === "opencode-go" ||
    listed(model, cfg?.nonFreeModels) ||
    listed(model, cfg?.paidModels)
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
  if (!id.includes("/")) return false;
  if (listed(model, cfg?.excludedModels)) return false;
  const provider = id.split("/")[0];
  if (provider === "opencode-go") return true;
  if (listed(model, cfg?.paidModels) || listed(model, cfg?.nonFreeModels)) return true;
  if (listed(model, cfg?.localModels)) return false;
  if (provider === "openai" || provider === "anthropic") return true;
  if (provider === "openrouter" && !/:free$/.test(id)) return true;
  return false;
}

// Manual primary selections don't pass through this policy. Only explicitly
// authorized providers and exact model IDs can participate in automation.
export function allowed(model, action, cfg = loadZenithConfig()) {
  if (cfg?.version !== 1 || typeof model !== "string") return false;
  const id = model.split("#")[0];
  if (!id.includes("/")) return false;
  if (listed(model, cfg.excludedModels)) return false;
  if (["background", "default"].includes(action) && !isFreeModel(model, cfg)) return false;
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
  return Boolean(
    profiles[cfg.routingProfile]?.includes(action) &&
      Array.isArray(cfg.paidActions) &&
      cfg.paidActions.includes(action) &&
      listed(model, cfg.paidModels)
  );
}
