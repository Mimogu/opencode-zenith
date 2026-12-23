import fs from "node:fs";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(new URL("../zenith-config.json", import.meta.url));
const profiles = {
  "free-only": [],
  "subscription-saver": [],
  balanced: ["subagent"],
  "maximum-quality": ["subagent", "fallback"],
  custom: ["subagent", "fallback", "background"],
};

export function loadZenithConfig(filename = file) {
  try {
    const cfg = JSON.parse(fs.readFileSync(filename, "utf8").replace(/^\uFEFF/, ""));
    const optList = (k) => cfg[k] === undefined || (Array.isArray(cfg[k]) && cfg[k].every(v => typeof v === "string"));
    if (cfg?.version === 1 && Object.hasOwn(profiles, cfg.routingProfile) &&
        ["providers", "localModels", "paidModels", "paidActions"].every(k =>
          Array.isArray(cfg[k]) && cfg[k].every(v => typeof v === "string")) &&
        optList("nonFreeModels") && optList("strongModels") && optList("weakModels") && optList("excludedModels")) {
      return { nonFreeModels: [], strongModels: [], weakModels: [], excludedModels: [], ...cfg };
    }
  } catch {}
  return { routingProfile: "free-only", providers: [], localModels: [], paidModels: [], paidActions: [], nonFreeModels: [], strongModels: [], weakModels: [], excludedModels: [] };
}

export function isFreeModel(model, cfg = loadZenithConfig()) {
  if (typeof model !== "string" || !model.includes("/")) return false;
  const id = model.split("#")[0];
  const provider = id.split("/")[0];
  const excluded = Array.isArray(cfg?.excludedModels) ? cfg.excludedModels : [];
  if (excluded.includes(id) || excluded.includes(model)) return false;
  const nonFree = Array.isArray(cfg?.nonFreeModels) ? cfg.nonFreeModels : [];
  if (provider === "opencode-go" || nonFree.includes(id) || nonFree.includes(model) ||
      cfg.paidModels?.includes(id) || cfg.paidModels?.includes(model)) return false;
  const local = Array.isArray(cfg?.localModels) ? cfg.localModels : [];
  return local.includes(id) || provider === "omniroute" ||
    /^opencode\/[^/]+-free$/.test(id) || /^openrouter\/.+:free$/.test(id);
}

export function isPaidModel(model, cfg = loadZenithConfig()) {
  if (typeof model !== "string" || !model.includes("/")) return false;
  return !isFreeModel(model, cfg);
}

// Manual primary selections don't pass through this policy. Only explicitly
// authorized providers and exact model IDs can participate in automation.
export function allowed(model, action, cfg = loadZenithConfig()) {
  if (cfg?.version !== 1 || typeof model !== "string" || !model.includes("/")) return false;
  const id = model.split("#")[0];
  const provider = id.split("/")[0];
  const excluded = Array.isArray(cfg?.excludedModels) ? cfg.excludedModels : [];
  if (excluded.includes(id) || excluded.includes(model)) return false;
  const nonFree = Array.isArray(cfg?.nonFreeModels) ? cfg.nonFreeModels : [];
  if (action === "background" && (nonFree.includes(id) || nonFree.includes(model))) return false;
  if (isFreeModel(model, cfg)) return cfg.providers.includes(provider) ||
    (["fallback", "subagent"].includes(action) && (cfg.localModels.includes(id) ||
      (cfg.routingProfile === "subscription-saver" && cfg.providers.includes("opencode") && provider === "openrouter")));
  if (!cfg.providers.includes(provider)) return false;
  return profiles[cfg.routingProfile].includes(action) &&
    cfg.paidActions.includes(action) && cfg.paidModels.includes(id);
}
