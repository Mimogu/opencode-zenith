import fs from "node:fs";
import path from "node:path";
import { configDir as getDir, loadZenithConfig } from "./zenith-config.mjs";

/** True when `state/subscription.json` (fresh within 15 min) reports an exhausted OpenCode Go meter. */
export function goMeterExhausted(now = Date.now(), subPath = path.join(getDir(), "state/subscription.json")) {
  try {
    const st = JSON.parse(fs.readFileSync(subPath, "utf-8"));
    if (!Number.isFinite(st?.checked) || st.checked > now || now - st.checked > 15 * 60_000 || !Array.isArray(st.meters)) return false;
    return st.meters.some((m) => (m?.limited === true || Number(m?.percent) >= 100) &&
      (!Number.isFinite(m?.resetsAt) || m.resetsAt > now));
  } catch { return false; }
}

export function isOpencodeFreeModel(model) {
  return /^opencode\/[^/]+-free$/.test(String(model || "").split("#")[0]);
}

/** True when OpenCode Go is active or the OpenCode free tier is marked capped in
 *  `state/subscription.json` or `.cooldown_state.json`, so `opencode/*-free` must never be selected. */
export function opencodeFreeCapped({
  now = Date.now(),
  configDir = getDir(),
  state = null,
  policy = null,
} = {}) {
  try {
    const subPath = path.join(configDir, "state", "subscription.json");
    if (fs.existsSync(subPath)) {
      const sub = JSON.parse(fs.readFileSync(subPath, "utf-8"));
      if (sub && typeof sub === "object") {
        if (
          sub.freeCapped === true ||
          sub.free_capped === true ||
          sub.freeLimited === true ||
          sub.capped === true ||
          sub.opencodeFreeCapped === true ||
          sub.freeTierCapped === true ||
          sub.goActive === true ||
          sub.plan === "go" ||
          sub.tier === "go" ||
          sub.status === "go-active" ||
          sub.free?.limited === true ||
          Number(sub.free?.percent) >= 100
        ) {
          return true;
        }
        const fresh = Number.isFinite(sub.checked) && sub.checked <= now && now - sub.checked <= 24 * 3600_000;
        const hasGoModels = Array.isArray(sub.models) && sub.models.some((m) => String(m).startsWith("opencode-go/"));
        const hasGoMeters = Array.isArray(sub.meters) && sub.meters.length > 0;
        const meterExhausted = Array.isArray(sub.meters) && sub.meters.some(
          (m) => (m?.limited === true || Number(m?.percent) >= 100) && (!Number.isFinite(m?.resetsAt) || m.resetsAt > now)
        );
        if (fresh && (hasGoModels || hasGoMeters)) {
          if (meterExhausted) return true;
          const pol = policy || loadZenithConfig(path.join(configDir, "zenith-config.json"));
          if (pol?.routingProfile !== "balanced") return true;
        }
      }
    }
  } catch {}

  try {
    const st = state || JSON.parse(fs.readFileSync(path.join(configDir, ".cooldown_state.json"), "utf-8"));
    const nowSec = now / 1000;
    let coolingFreeCount = 0;
    for (const [m, info] of Object.entries(st || {})) {
      if (!isOpencodeFreeModel(m) || !(Number(info?.cooldown_until) > nowSec)) continue;
      coolingFreeCount++;
      if (/account limit|free[-_ ]?(?:tier|usage|limit|cap)|go[-_ ]?active|FreeLimitGoActive/i.test(String(info?.last_error || ""))) {
        return true;
      }
    }
    if (coolingFreeCount >= 2) return true;
  } catch {}

  return false;
}
