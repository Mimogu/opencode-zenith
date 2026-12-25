import fs from "node:fs";
import path from "node:path";
import { allowed, configDir, isModelListed } from "./zenith-config.mjs";

const windows = { rolling: 5 / 24, weekly: 7, monthly: 31 };

// Only the opt-in primary agent may borrow Go. Never add subscriptions to free ladders.
export function chooseGo(cfg, state, cooldown, now = Date.now()) {
  if (
    cfg?.version !== 1 ||
    cfg.routingProfile !== "balanced" ||
    cfg.goBalanceOff !== true ||
    !Array.isArray(cfg.goModels) ||
    !Number.isSafeInteger(state?.checked) ||
    state.checked > now ||
    now - state.checked > 150000 ||
    !Array.isArray(state.models) ||
    !Array.isArray(state.meters) ||
    state.meters.length !== 3
  )
    return null;
  let conserve = false;
  for (const [name, days] of Object.entries(windows)) {
    const m = state.meters.find((row) => row?.name === name);
    if (
      !m ||
      m.limited !== false ||
      !Number.isFinite(m.percent) ||
      m.percent < 0 ||
      m.percent >= 95 ||
      !Number.isSafeInteger(m.resetsAt) ||
      m.resetsAt <= now
    )
      return null;
    const timeLeft = Math.min(1, (m.resetsAt - now) / (days * 86400000));
    if (m.percent >= 85 && timeLeft > 0.15) return null;
    if (m.percent >= 40 || 100 - m.percent < 80 * timeLeft) conserve = true;
  }
  const usable = cfg.goModels.filter(
    (id) =>
      typeof id === "string" &&
      /^opencode-go\/[\w.-]+$/.test(id) &&
      state.models.includes(id) &&
      !isModelListed(id, cfg.nonFreeModels) &&
      !isModelListed(id, cfg.excludedModels) &&
      !(cooldown[id]?.cooldown_until > now / 1000)
  );
  if (conserve) return Array.isArray(cfg.goEconomy) ? cfg.goEconomy.find((m) => usable.includes(m)) ?? null : null;
  return usable[0] ?? null;
}

export function balancedTarget(ev, cur, cfg, cooldown, pausedUntil, pinned) {
  if (
    ev.kind !== "primary" ||
    ev.agent !== "balanced" ||
    cfg.routingProfile !== "balanced" ||
    pausedUntil > Date.now() ||
    !allowed(cur, "background", cfg)
  )
    return null;
  const dir = configDir();
  const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
  let defaults, state, expectedWorkspace;
  try {
    defaults = read("opencode.json");
    if (defaults.pin_model || cur !== defaults.model || pinned(ev.sessionID)) return null;
    state = read("state/subscription.json");
    expectedWorkspace = fs.readFileSync(path.join(dir, "state/go-workspace.sha256"), "ascii").trim();
  } catch {
    return null;
  }
  if (!state?.workspace || state.workspace !== expectedWorkspace) return null;
  let ranked = cfg;
  try {
    const { at, observed } = read("state/adaptive.json");
    if (Date.now() / 1000 - at < 7 * 86400 && observed) {
      const score = (m) => Number(observed[m]?.delta) || 0;
      ranked = { ...cfg, goModels: [...cfg.goModels].sort((a, b) => score(b) - score(a)) };
    }
  } catch {
    /* Optional history: use the operator's order. */
  }
  return chooseGo(ranked, state, cooldown);
}
