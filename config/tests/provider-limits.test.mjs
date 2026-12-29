import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { goMeterExhausted, isOpencodeFreeModel, opencodeFreeCapped } from "../lib/provider-limits.mjs";

test("only OpenCode free model IDs and their variants share the free pool", () => {
  expect(isOpencodeFreeModel("opencode/demo-free#high")).toBe(true);
  for (const id of [null, undefined, "", "opencode-go/demo-free", "openrouter/demo:free"]) {
    expect(isOpencodeFreeModel(id)).toBe(false);
  }
});

test("inferred Go limits require a dated snapshot; explicit caps and cooldowns stand alone", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenith-limits-"));
  const file = path.join(dir, "state", "subscription.json");
  const now = 1_800_000_000_000;
  const check = (data, routingProfile = "free-only", state = {}) => {
    fs.writeFileSync(file, JSON.stringify(data));
    return opencodeFreeCapped({ configDir: dir, now, state, policy: { routingProfile } });
  };
  try {
    fs.mkdirSync(path.dirname(file));
    const meters = [{ limited: true, resetsAt: now + 1000 }];
    for (const checked of [undefined, null, "invalid", now - 86_400_001, now + 60_000]) {
      expect(check({ checked, meters })).toBe(false);
      expect(goMeterExhausted(now, file)).toBe(false);
    }
    expect(check({ freeCapped: true })).toBe(true);
    expect(check({ checked: now, meters }, "balanced")).toBe(true);
    expect(goMeterExhausted(now, file)).toBe(true);
    expect(check({ checked: now, meters: [{ percent: 10 }] }, "balanced")).toBe(false);
    expect(check({ checked: now - 86_400_000, models: ["opencode-go/m"] })).toBe(true);
    const cooling = { cooldown_until: now / 1000 + 60 };
    expect(check({}, "free-only", { "opencode/a-free": cooling, "opencode/b-free": cooling })).toBe(true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
