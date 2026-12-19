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
    if (cfg?.version === 1 && Object.hasOwn(profiles, cfg.routingProfile) &&
        ["providers", "localModels", "paidModels", "paidActions"].every(k =>
          Array.isArray(cfg[k]) && cfg[k].every(v => typeof v === "string"))) return cfg;
  } catch {}
  return { routingProfile: "free-only", providers: [], localModels: [], paidModels: [], paidActions: [] };
}

// Manual primary selections don't pass through this policy. Only explicitly
// authorized providers and exact model IDs can participate in automation.
export function allowed(model, action, cfg = loadZenithConfig()) {
  if (typeof model !== "string" || !model.includes("/")) return false;
  const id = model.split("#")[0];
  const provider = id.split("/")[0];
  if (!cfg.providers.includes(provider)) return false;
  if (cfg.localModels.includes(id) || /^opencode\/[^/]+-free$/.test(id) ||
      /^openrouter\/.+:free$/.test(id)) return true;
  return profiles[cfg.routingProfile].includes(action) &&
    cfg.paidActions.includes(action) && cfg.paidModels.includes(id);
}
