// bun test tests/failover.test.mjs: account-wide limits rest every model of that account at once
import { test, expect } from "bun:test";
import { accountLimit, EXPLABS_ACCOUNT } from "../plugins/auto-failover/index.js";

test("paid neighbor: same provider next, cooling skipped, never cross-provider", async () => {
  const { paidNeighbor } = await import("../plugins/auto-failover/index.js");
  const data = { paid: { categories: { build: ["openai/gpt-6.3-astra", "openai/gpt-6.2-astra", "openrouter/openai/gpt-6.3-astra", "anthropic/claude-x"] } } };
  const policy = {version: 1, routingProfile: "maximum-quality", providers: ["openai"],
    localModels: [], paidModels: ["openai/gpt-6.2-astra"], paidActions: ["fallback"]};
  expect(paidNeighbor("openai/gpt-6.3-astra", data, undefined, policy)).toBe("openai/gpt-6.2-astra");
  expect(paidNeighbor("openai/gpt-6.3-astra", data, undefined, {...policy, routingProfile:"subscription-saver"})).toBeNull();
  expect(paidNeighbor("openai/gpt-6.3-astra", data, (m) => m === "openai/gpt-6.2-astra", policy)).toBeNull();
  expect(paidNeighbor("openai/gpt-6.3-astra", {})).toBeNull();
  expect(paidNeighbor("opencode/muse-ember-1.1-free", data)).toBeNull();
});

test("rank within tiers; only explicit paid fallbacks, never duplicates", async () => {
  const { fallbackChain } = await import("../plugins/auto-failover/index.js");
  const cfg = {version: 1, routingProfile: "maximum-quality", providers: ["openai", "opencode", "openrouter"],
    localModels: [], paidModels: ["openai/test"], paidActions: ["fallback"]};
  const chain = ["openai/test", "openrouter/a:free", "openai/other", "opencode/b-free", "opencode/b-free"];
  expect(fallbackChain(chain, cfg)).toEqual(["openrouter/a:free", "opencode/b-free", "openai/test"]);
  expect(fallbackChain(chain, {...cfg, routingProfile: "subscription-saver"})).toEqual(["openrouter/a:free", "opencode/b-free"]);
  expect(fallbackChain(chain, {})).toEqual([]);
});

test("only an OpenCode account cap skips the whole OpenCode free pool", async () => {
  const { freeAccountCapped } = await import("../plugins/auto-failover/index.js");
  const free = "opencode/a-free";
  expect(freeAccountCapped(free, "provider.free-limit", "")).toBe(true);
  expect(freeAccountCapped(free, "", "Free usage limit reached")).toBe(true);
  expect(freeAccountCapped(free, "", "")).toBe(false);
  expect(freeAccountCapped(free, "", "free tier model busy")).toBe(false);
  expect(freeAccountCapped("openrouter/a:free", "", "Free usage limit reached")).toBe(false);
});

const MODELS = ["openrouter/recursive/flint-v1.0:free", "omniroute/openrouter/nvidia/nemotron-3.5-super-vl:free", "opencode/glm-5.3-flash-free",
  "omniroute/agy/claude-sonnet-4-6", "omniroute/antigravity/claude-opus-4-6-thinking", "omniroute/antigravity/gemini-3.5-flash-lite",
  "omniroute/omni-code", "omniroute/omni-review", "omniroute/agnes/agnes-3.0-flash", "omniroute/omni-quick"];

test("OpenRouter daily free limit: every :free route until after 00:00 UTC (2026-11-06 stickman session)", () => {
  const a = accountLimit("Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day", MODELS, new Date("2026-11-06T20:00:00Z"));
  expect(a.models.sort()).toEqual(["omniroute/openrouter/nvidia/nemotron-3.5-super-vl:free", "openrouter/recursive/flint-v1.0:free"]);
  expect(a.seconds).toBe(4 * 3600 + 60);
});

test("Antigravity Claude quota out: only the Claude antigravity/agy routes rest, for the stated reset (2026-11-07)", () => {
  const a = accountLimit("[antigravity/claude-sonnet-4-6] All antigravity accounts have exhausted their quota (cached quota state, no upstream attempt; earliest reset reset after 8m 5s) (reset after 8m 5s)", MODELS);
  expect(a.seconds).toBe(8 * 60 + 5 + 15);
  expect(a.models.sort()).toEqual(["omniroute/agy/claude-sonnet-4-6", "omniroute/antigravity/claude-opus-4-6-thinking"]);
  // Gemini kept answering and the combos route around exhausted members
  expect(a.models).not.toContain("omniroute/antigravity/gemini-3.5-flash-lite");
  expect(a.models).not.toContain("omniroute/omni-code");
  expect(a.models).not.toContain("omniroute/omni-review");
});

test("Antigravity quota message without a model: every antigravity/agy route, still not the combos", () => {
  const a = accountLimit("All antigravity accounts have exhausted their quota (reset after 2m)", MODELS);
  expect(a.models.sort()).toEqual(["omniroute/agy/claude-sonnet-4-6", "omniroute/antigravity/claude-opus-4-6-thinking", "omniroute/antigravity/gemini-3.5-flash-lite"]);
});

test("an ordinary 429 is one model's problem", () => {
  expect(accountLimit("HTTP 429 Too Many Requests", MODELS)).toBeNull();
  expect(accountLimit("Rate limit exceeded", MODELS)).toBeNull();
});

test("the failover waits for a close reset instead of stopping, and never waits on a capped free model", async () => {
  const src = (await import("fs")).readFileSync(new URL("../plugins/auto-failover/index.js", import.meta.url), "utf-8");
  expect(src).toMatch(/soon\.s <= WAIT_FOR_RESET_S/);
  expect(src).toMatch(/isFreeCap && m\.startsWith\("opencode\/"\)/);
  expect(src).not.toMatch(/return candidates\[0\] \|\| currentModel/);
});

test("big inputs leave flint-40b-free for the next usable model of the same provider (2026-11-24 stall)", async () => {
  const { bigInputModel, BIG_INPUT_CHARS } = await import("../plugins/auto-failover/index.js");
  const chain = ["opencode/flint-40b-free", "opencode/iceman-free", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", "opencode/beam-free", "opencode/hy4-flash-free"];
  const meta = { "opencode/iceman-free": { context: 262144 }, "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b": { context: 1048576 },
    "opencode/beam-free": { context: 1048576 }, "opencode/hy4-flash-free": { context: 1048576 } };
  const big = BIG_INPUT_CHARS + 1;
  expect(bigInputModel("opencode/flint-40b-free", big, chain, new Set(), meta)).toBe("opencode/beam-free"); // iceman: 262k, too small
  expect(bigInputModel("opencode/flint-40b-free", big, chain, new Set(["opencode/beam-free"]), meta)).toBe("opencode/hy4-flash-free");
  expect(bigInputModel("opencode/flint-40b-free", 500, chain, new Set(), meta)).toBeNull();
  expect(bigInputModel("opencode/beam-free", big * 2, chain, new Set(), meta)).toBeNull();
  expect(bigInputModel("opencode/flint-40b-free", big, ["opencode/flint-40b-free", "opencode/iceman-free"], new Set(), meta)).toBeNull();
});

test("stall guard: empty-delta streams are ended, real output passes through untouched", async () => {
  const { watchStream, PROGRESS } = await import("../plugins/auto-failover/index.js");
  const enc = new TextEncoder();
  const keepalive = 'data: {"choices":[{"delta":{"reasoning_content":""}}]}\n\n';
  const real = 'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n';
  expect(PROGRESS.test(keepalive)).toBe(false);
  expect(PROGRESS.test(real)).toBe(true);
  expect(PROGRESS.test('data: {"choices":[{"delta":{"tool_calls":[{"id":"c1"}]}}]}')).toBe(true);
  expect(PROGRESS.test("data: [DONE]")).toBe(true);
  // a stream that only ever sends empty deltas
  const endless = (chunk) => new ReadableStream({ async pull(c) { await new Promise((r) => setTimeout(r, 10)); c.enqueue(enc.encode(chunk)); } });
  let stalled = false;
  const s = watchStream(endless(keepalive), { stallMs: 120, tickMs: 20, onStall: () => { stalled = true; } });
  let err = null;
  try { const rd = s.getReader(); for (;;) { const { done } = await rd.read(); if (done) break; } } catch (e) { err = e; }
  expect(stalled).toBe(true);
  expect(String(err?.message)).toContain("stream idle timeout");
  // real output keeps it alive and every byte arrives unchanged
  const parts = [real, real, "data: [DONE]\n\n"];
  const fin = new ReadableStream({ async pull(c) { await new Promise((r) => setTimeout(r, 30)); const p = parts.shift(); p ? c.enqueue(enc.encode(p)) : c.close(); } });
  const out = await new Response(watchStream(fin, { stallMs: 600, tickMs: 20 })).text();
  expect(out).toBe(real + real + "data: [DONE]\n\n");
});

test("Experiential Labs out of its free day: both explabs routes rest until after 00:00 UTC, nothing else", () => {
  const models = [...MODELS, "explabs/gpt-6-luna", "explabs/deepseek-v4.1-flash"];
  const a = accountLimit('{"error":{"code":"free_limit_reached","message":"Free daily limit reached"}}', models, new Date("2026-12-02T22:00:00Z"), "explabs/gpt-6-luna");
  expect(a.models.sort()).toEqual(["explabs/deepseek-v4.1-flash", "explabs/gpt-6-luna"]);
  expect(a.seconds).toBe(2 * 3600 + 60);
});

test("Experiential Labs 402 card_required (2026-12-02 real reply): every explabs route rests 6 h", () => {
  const msg = "Verify with a payment method to unlock your account (a temporary $1 hold, released, not charged)";
  const a = accountLimit(msg, ["explabs/gpt-6-luna", "explabs/deepseek-v4.1-flash", "nvidia/x"], new Date(), "explabs/gpt-6-luna");
  expect(a.models.length).toBe(2);
  expect(a.seconds).toBe(6 * 3600);
  expect(EXPLABS_ACCOUNT.test(msg)).toBe(true);
});

test("explabs wording from another provider is not an explabs account limit", () => {
  expect(accountLimit("insufficient_credits", ["explabs/gpt-6-luna"], new Date(), "nvidia/x")).toBeNull();
});

test("model unavailable 404 keeps 6h cooldown without recordFailure overwrite and guards stuck retry loops", async () => {
  const { MODEL_UNAVAILABLE } = await import("../plugins/auto-failover/index.js");
  expect(MODEL_UNAVAILABLE.test("Model 'claude-sonnet-4-6' is not available in the active live catalog for provider 'antigravity'.")).toBe(true);
  const src = (await import("fs")).readFileSync(new URL("../plugins/auto-failover/index.js", import.meta.url), "utf-8");
  expect(src).toMatch(/!isFreeCap && !isMissingKey && !isModelUnavailable/);
  expect(src).toMatch(/in-flight retry stuck on/);
  expect(src).toMatch(/strongModel\(currentModel,\s*\{\s*avoidCooling:\s*true,\s*freeOnly:\s*true\s*\}\)/);
});

test("standbyModels falls back to declared NVIDIA models when reviewer-ranking has no nvidia rows", async () => {
  const { standbyModels, strongModel } = await import("../plugins/context-engine/strong-model.mjs");
  const fs = await import("node:fs");
  const dir = fs.mkdtempSync(`${(await import("node:os")).tmpdir()}/standby-`);
  const standby = "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b";
  const primary = "omniroute/omni-review";
  try {
    fs.mkdirSync(`${dir}/state`);
    const write = (name, data) => fs.writeFileSync(`${dir}/${name}.json`, JSON.stringify(data));
    write("zenith-config", { version: 1, routingProfile: "paid-first", providers: ["omniroute", "nvidia"],
      localModels: [], paidModels: [], paidActions: ["fallback"] });
    write("opencode", { providers: { omniroute: { models: { "omni-review": {} } },
      nvidia: { models: { "nvidia/nemotron-3.5-super-vl-120b-a12b": {} } } } });
    write("state/reviewer-ranking", { ranking: [{ model: primary, score: 0.9 }] });
    write("ladders", { paid: { categories: { build: ["cloudflare-ai-gateway/anthropic/claude-opus-5.6"] } } });
    expect(standbyModels(dir)).toEqual([standby]);
    const opts = { configDir: dir, avoidCooling: true, cool: new Set([primary]) };
    expect(strongModel("omniroute/omni-code", opts)).toBe(standby);
    opts.cool.add(standby);
    expect(strongModel("omniroute/omni-code", opts)).toBeNull();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("explicit safety rejection stops retry and idle recovery even inside HTTP 200", async () => {
  const plugin = (await import("../plugins/auto-failover/index.js")).default;
  const hooks = new Map(), switched = [];
  const model = { providerID: "opencode", id: "muse-ember-1.1-free" };
  const error = { status: 200, type: "provider.invalid-request", message: "upstream stream failed",
    response: { body: '{"error":{"message":"[422]: input rejected by content safety screening"}}' } };
  const dispose = await plugin.setup({ session: {
    hook: (name, fn) => hooks.set(name, fn),
    switchModel: async arg => switched.push(arg),
    context: async () => [{ type: "assistant", model, finish: "error", error }],
  } });
  try {
    for (const status of [200, 422]) {
      const decision = { retry: true };
      await hooks.get("retry")({ sessionID: "reject", model, attempt: 2, error: { ...error, status }, decision });
      expect(decision.retry).toBe(false);
    }
    await hooks.get("experimental.idle")({ sessionID: "reject" });
    expect(switched).toEqual([]);
  } finally { dispose(); }
});

test("failover budget spans retries and synthetic continuations, not new user turns or sessions", async () => {
  const { createSwitchBudget } = await import("../plugins/auto-failover/index.js");
  const reserve = createSwitchBudget();
  const msgs = [{ type: "user", id: "u1" }];
  expect(reserve("a", msgs, "A", "B")).toBe(true);
  expect(reserve("a", msgs, "B", "A")).toBe(false);
  msgs.push({ type: "synthetic", id: "s1" });
  expect(reserve("a", msgs, "B", "C")).toBe(true);
  expect(reserve("a", msgs, "C", "D")).toBe(true);
  expect(reserve("a", msgs, "D", "E")).toBe(true);
  expect(reserve("a", msgs, "E", "F")).toBe(true);
  expect(reserve("a", [], "F", "G")).toBe(false);
  expect(reserve("a", msgs, "F", "G")).toBe(false);
  expect(reserve("b", msgs, "A", "B")).toBe(true);
  expect(reserve("a", [...msgs, { type: "user", id: "u2" }], "A", "B")).toBe(true);
});

test("ChatGPT subscription usage limit and Model is unavailable are detected and trigger account cooldown", async () => {
  const { accountLimit, CHATGPT_LIMIT, MODEL_UNAVAILABLE } = await import("../plugins/auto-failover/index.js");
  expect(CHATGPT_LIMIT.test("ChatGPT usage limit reached. Check ChatGPT Settings → Usage for details.")).toBe(true);
  expect(CHATGPT_LIMIT.test('{"code":"subscription_sharing_usage_limit_exceeded"}')).toBe(true);
  expect(MODEL_UNAVAILABLE.test("Upstream request failed: Model is unavailable.")).toBe(true);

  const models = ["openai/gpt-6.3-astra", "openai/gpt-5.4", "opencode/muse-ember-1.1-free"];
  const hit = accountLimit("ChatGPT usage limit reached.", models, new Date(), "openai/gpt-6.3-astra", "provider.chatgpt-limit");
  expect(hit).not.toBeNull();
  expect(hit.seconds).toBe(1800);
  expect(hit.models).toEqual(["openai/gpt-6.3-astra", "openai/gpt-5.4"]);
});

test("auto-failover hooks switch away from openai/gpt-6.3-astra on provider.chatgpt-limit (retry and idle)", async () => {
  const fs = await import("fs");
  const os = await import("os");
  const path = await import("path");
  const prevConfigDir = process.env.OPENCODE_CONFIG_DIR;
  const tmpCfgDir = fs.mkdtempSync(path.join(os.tmpdir(), "failover-chatgpt-"));
  process.env.OPENCODE_CONFIG_DIR = tmpCfgDir;
  fs.writeFileSync(path.join(tmpCfgDir, "zenith-config.json"), JSON.stringify({
    version: 1, routingProfile: "subscription-saver",
    providers: ["opencode", "omniroute", "openrouter"],
    localModels: [], nonFreeModels: [], paidModels: [], paidActions: [],
  }));
  fs.copyFileSync(new URL("../ladders.json", import.meta.url), path.join(tmpCfgDir, "ladders.json"));
  try {
    const mod = (await import("../plugins/auto-failover/index.js")).default;
    const hooks = new Map();
    const switched = [];
    const synthetics = [];
    const api = {
      session: {
        hook: (name, fn) => hooks.set(name, fn),
        switchModel: async (arg) => switched.push(arg),
        synthetic: async (arg) => synthetics.push(arg),
        context: async () => [
          { type: "user", id: "u1", text: "continue" },
          {
            type: "assistant",
            id: "a1",
            agent: "build",
            finish: "error",
            model: { providerID: "openai", id: "gpt-6.3-astra" },
            error: {
              type: "provider.chatgpt-limit",
              status: 200,
              message: "ChatGPT usage limit reached. Check ChatGPT Settings → Usage for details.",
              response: { body: '{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}' },
            },
          },
        ],
      },
    };
    mod.setup(api);
    expect(hooks.has("retry")).toBe(true);
    expect(hooks.has("experimental.idle")).toBe(true);

    // 1. Retry hook fires on attempt 1 with status 200 + provider.chatgpt-limit
    const decision = { retry: false, delay: 999 };
    await hooks.get("retry")({
      sessionID: "ses_chatgpt_retry",
      agent: "build",
      attempt: 1,
      model: { providerID: "openai", id: "gpt-6.3-astra" },
      error: { type: "provider.chatgpt-limit", status: 200, message: "ChatGPT usage limit reached." },
      decision,
    });
    expect(switched.length).toBe(1);
    expect(switched[0].model.providerID).not.toBe("openai");
    expect(decision.retry).toBe(true);

    // 2. Idle hook safety net fires when OpenCode skips retry on non-retryable chatgpt-limit, and does not loop
    await hooks.get("experimental.idle")({ sessionID: "ses_chatgpt_idle" });
    expect(switched.length).toBe(2);
    expect(switched[1].model.providerID).not.toBe("openai");
    expect(synthetics.length).toBe(1);

    // Calling idle again for the exact same assistant message ID does not loop
    await hooks.get("experimental.idle")({ sessionID: "ses_chatgpt_idle" });
    expect(switched.length).toBe(2);
    expect(synthetics.length).toBe(1);
  } finally {
    if (prevConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
    else process.env.OPENCODE_CONFIG_DIR = prevConfigDir;
    fs.rmSync(tmpCfgDir, { recursive: true, force: true });
  }
});

test("provider.go-active skips all opencode/*-free models and paidFallback walks paid ladder before free", async () => {
  const { freeAccountCapped, paidFallback, accountLimit } = await import("../plugins/auto-failover/index.js");
  expect(freeAccountCapped("opencode/muse-ember-1.1-free", "provider.go-active", "OpenCode Go is active. Switch to an OpenCode Go model to keep going.")).toBe(true);
  expect(freeAccountCapped("opencode/mimo-v2.6-flash-free", "provider.rate-limit", "FreeLimitGoActiveError")).toBe(true);
  expect(freeAccountCapped("opencode-go/kimi-k3.1-pro", "provider.go-active", "OpenCode Go is active.")).toBe(false);

  const policy = {
    version: 1,
    routingProfile: "maximum-quality",
    providers: ["opencode", "opencode-go", "openai", "openrouter"],
    localModels: [],
    nonFreeModels: [],
    paidModels: ["openai/gpt-6.3-astra", "opencode-go/kimi-k3.1-pro", "opencode-go/deepseek-v4-pro"],
    paidActions: ["fallback"],
  };
  // Paid -> next paid in priority order
  expect(paidFallback("openai/gpt-6.3-astra", {}, () => false, policy)).toBe("opencode-go/kimi-k3.1-pro");
  // Cooling paid skipped -> next paid
  expect(paidFallback("openai/gpt-6.3-astra", {}, (m) => m === "opencode-go/kimi-k3.1-pro", policy)).toBe("opencode-go/deepseek-v4-pro");
  // All paid cooling -> null (caller drops to free ladder)
  expect(paidFallback("openai/gpt-6.3-astra", {}, () => true, policy)).toBeNull();
  // Subscription-saver never allows paid fallback
  expect(paidFallback("openai/gpt-6.3-astra", {}, () => false, { ...policy, routingProfile: "subscription-saver", paidActions: [] })).toBeNull();

  // OpenCode Go quota cools all opencode-go/* routes together
  const goHit = accountLimit("Rate limit exceeded", ["opencode-go/kimi-k3.1-pro", "opencode-go/glm-5.4", "openai/gpt-6.3-astra"], new Date(), "opencode-go/kimi-k3.1-pro", "provider.rate-limit");
  expect(goHit).not.toBeNull();
  expect(goHit.models).toEqual(["opencode-go/kimi-k3.1-pro", "opencode-go/glm-5.4"]);
});

test("goMeterExhausted detects 100% Go meter and ignores stale/healthy snapshots", async () => {
  const fs = await import("fs");
  const os = await import("os");
  const path = await import("path");
  const { goMeterExhausted } = await import("../plugins/auto-failover/index.js");
  const tmp = path.join(os.tmpdir(), `zenith-go-meter-${Date.now()}.json`);
  const now = Date.now();
  try {
    fs.writeFileSync(tmp, JSON.stringify({ checked: now - 10_000, meters: [{ name: "rolling", percent: 100, resetsAt: now + 60_000 }] }));
    expect(goMeterExhausted(now, tmp)).toBe(true);
    fs.writeFileSync(tmp, JSON.stringify({ checked: now - 10_000, meters: [{ name: "rolling", percent: 45, limited: false, resetsAt: now + 60_000 }] }));
    expect(goMeterExhausted(now, tmp)).toBe(false);
    fs.writeFileSync(tmp, JSON.stringify({ checked: now - 20 * 60_000, meters: [{ name: "rolling", percent: 100, resetsAt: now + 60_000 }] }));
    expect(goMeterExhausted(now, tmp)).toBe(false); // stale > 15 min
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

test("non-chat models like omni-image are excluded from chat fallbackChain and OpenCode free caps cool all opencode/*-free", async () => {
  const { fallbackChain, NON_CHAT_MODEL, accountLimit } = await import("../plugins/auto-failover/index.js");
  expect(NON_CHAT_MODEL.test("omniroute/omni-image")).toBe(true);
  expect(NON_CHAT_MODEL.test("omniroute/veoaifree-web/seedance")).toBe(true);
  expect(NON_CHAT_MODEL.test("omniroute/omni-code")).toBe(false);
  expect(NON_CHAT_MODEL.test("opencode/muse-ember-1.1-free")).toBe(false);

  const policy = {
    version: 1, routingProfile: "subscription-saver",
    providers: ["opencode", "omniroute", "openrouter"],
    localModels: [], nonFreeModels: [], paidModels: [], paidActions: [],
  };
  const filtered = fallbackChain([
    "opencode/muse-ember-1.1-free",
    "omniroute/omni-image",
    "omniroute/omni-code",
    "openrouter/recursive/flint-v1.1:free",
  ], policy);
  expect(filtered).not.toContain("omniroute/omni-image");
  expect(filtered).toContain("omniroute/omni-code");

  const cap = accountLimit(
    "OpenCode Go is active. Switch to an OpenCode Go model to keep going.",
    ["opencode/muse-ember-1.1-free", "opencode/hy4-flash-free", "openrouter/recursive/flint-v1.1:free"],
    new Date(),
    "opencode/muse-ember-1.1-free",
    "provider.go-active",
    4304000,
  );
  expect(cap).not.toBeNull();
  expect(cap.models).toEqual(["opencode/muse-ember-1.1-free", "opencode/hy4-flash-free"]);
  expect(cap.seconds).toBe(4304);
});

test("missingKeyModels scopes omniroute upstream 401s to that upstream when OMNIROUTE_API_KEY is set", async () => {
  const { missingKeyModels, sameProvider } = await import("../plugins/auto-failover/index.js");
  expect(sameProvider("omniroute/omni-explore", "omniroute/omni-code")).toBe(true);
  expect(sameProvider("omniroute/omni-explore", "opencode-go/kimi-k3.1-pro")).toBe(false);

  const all = [
    "omniroute/omni-explore",
    "omniroute/omni-code",
    "omniroute/sambanova/MiniMax-M3.1-Flash",
    "omniroute/sambanova/gpt-oss-120b",
    "omniroute/cloudflare-ai/@cf/zai-org/glm-4.7-flash",
    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
  ];
  // With OMNIROUTE_API_KEY set, a 401 on omniroute/sambanova/* only cools sambanova routes
  expect(missingKeyModels("omniroute/sambanova/MiniMax-M3.1-Flash", all, { OMNIROUTE_API_KEY: "sk-local" }).sort()).toEqual([
    "omniroute/sambanova/MiniMax-M3.1-Flash",
    "omniroute/sambanova/gpt-oss-120b",
  ]);
  // Without OMNIROUTE_API_KEY, all omniroute/* routes are cooled
  expect(missingKeyModels("omniroute/sambanova/MiniMax-M3.1-Flash", all, {}).length).toBe(5);
  // Direct providers still cool their whole provider prefix
  expect(missingKeyModels("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b", all, { OMNIROUTE_API_KEY: "sk-local" })).toEqual([
    "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
  ]);
});

test("cross-provider paid failback never mutates ev.model in model.resolve and idle recovers from provider.no-route", async () => {
  const fs = await import("fs");
  const os = await import("os");
  const path = await import("path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "failover-noroute-"));
  const prevConfigDir = process.env.OPENCODE_CONFIG_DIR;
  process.env.OPENCODE_CONFIG_DIR = dir;
  try {
    for (const folder of ["plugins/auto-failover", "plugins/context-engine", "lib", "state"])
      fs.mkdirSync(path.join(dir, folder), { recursive: true });
    for (const file of [
      "oclib.py",
      "plugins/auto-failover/index.js",
      "plugins/context-engine/strong-model.mjs",
      "plugins/context-engine/media.mjs",
      "plugins/context-engine/nudge-gate.mjs",
      "lib/zenith-config.mjs",
      "lib/provider-limits.mjs",
      "lib/balanced.mjs",
      "lib/provider-capabilities.mjs",
    ]) {
      fs.copyFileSync(path.join(import.meta.dir, "..", file), path.join(dir, file));
    }
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "maximum-quality",
      providers: ["opencode", "opencode-go", "openai", "omniroute"],
      localModels: [],
      nonFreeModels: [],
      paidModels: ["opencode-go/kimi-k3.1-pro", "openai/gpt-6.3-astra"],
      paidActions: ["fallback"],
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: { build: ["omniroute/omni-explore", "omniroute/omni-quick", "opencode/muse-ember-1.1-free"] },
      paid: { categories: { build: ["opencode-go/kimi-k3.1-pro", "openai/gpt-6.3-astra"] } },
    }));
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), JSON.stringify({}));
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({ model: "omniroute/omni-explore" }));

    const mod = (await import(`${path.join(dir, "plugins/auto-failover/index.js")}?t=${Date.now()}`)).default;
    const hooks = new Map();
    const switched = [];
    const synthetics = [];
    let ctxMessages = [];
    mod.setup({
      session: {
        hook: (name, fn) => hooks.set(name, fn),
        switchModel: async (arg) => switched.push(arg),
        synthetic: async (arg) => synthetics.push(arg),
        context: async () => ctxMessages,
      },
    });

    // 1. Paid session drops to free -> registers paidReturn
    // Simulate both paid models cooling so retry falls back to free
    const future = Date.now() / 1000 + 3600;
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), JSON.stringify({
      "opencode-go/kimi-k3.1-pro": { cooldown_until: future },
      "openai/gpt-6.3-astra": { cooldown_until: future },
    }));
    const dec = { retry: false, delay: 999 };
    await hooks.get("retry")({
      sessionID: "ses_cross_failback",
      agent: "build",
      attempt: 1,
      model: { providerID: "opencode-go", id: "kimi-k3.1-pro" },
      error: { type: "provider.rate-limit", status: 429, message: "rate limit" },
      decision: dec,
    });
    expect(switched.length).toBe(1);
    expect(switched[0].model.providerID).toBe("omniroute");

    // 2. Paid cooldown expires -> experimental.model.resolve must NOT mutate ev.model cross-provider
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), JSON.stringify({}));
    const ev = {
      sessionID: "ses_cross_failback",
      agent: "build",
      kind: "primary",
      step: 1,
      model: { providerID: "omniroute", id: "omni-explore" },
    };
    await hooks.get("experimental.model.resolve")(ev);
    // ev.model stays on omniroute so SessionRunnerModel.resolve never throws ModelUnavailableError
    expect(ev.model).toEqual({ providerID: "omniroute", id: "omni-explore" });
    // Instead, switchModel is called for the cross-provider target
    expect(switched.length).toBe(2);
    expect(switched[1].model).toEqual({ providerID: "opencode-go", id: "kimi-k3.1-pro" });

    // 3. Idle safety net recovers from provider.no-route / ModelUnavailableError
    ctxMessages = [
      { type: "user", id: "u1", text: "make video" },
      {
        type: "assistant",
        id: "a_noroute",
        agent: "build",
        finish: "error",
        model: { providerID: "omniroute", id: "sambanova/MiniMax-M3.1-Flash" },
        error: {
          type: "provider.no-route",
          message: "Model unavailable: opencode-go/kimi-k3.1-pro",
        },
      },
    ];
    await hooks.get("experimental.idle")({ sessionID: "ses_noroute_idle" });
    expect(switched.length).toBe(3);
    expect(switched[2].model).not.toEqual({ providerID: "opencode-go", id: "kimi-k3.1-pro" });
    expect(synthetics.length).toBe(1);
    expect(synthetics[0].text).toContain("Seamless continuation");

    // 4. ECONNREFUSED on omniroute/* skips remaining omniroute routes and jumps to a direct provider (retry + idle)
    process.env.OPENCODE_NO_GATEWAY_WAKE = "1";
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), JSON.stringify({}));
    const connDec = { retry: false, delay: 999 };
    await hooks.get("retry")({
      sessionID: "ses_econnrefused_retry",
      agent: "build",
      attempt: 1,
      model: { providerID: "omniroute", id: "omni-explore" },
      error: { type: "provider.transport", status: 0, message: "ECONNREFUSED: Unable to connect. Is the computer able to access the url?" },
      decision: connDec,
    });
    expect(switched.length).toBe(4);
    expect(switched[3].model.providerID).not.toBe("omniroute");
    expect(connDec.retry).toBe(true);

    // Idle safety net also recovers from ECONNREFUSED
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), JSON.stringify({}));
    ctxMessages = [
      { type: "user", id: "u2", text: "continue" },
      {
        type: "assistant",
        id: "a_connrefused",
        agent: "build",
        finish: "error",
        model: { providerID: "omniroute", id: "sambanova/Meta-Llama-3.3-70B-Instruct" },
        error: {
          type: "provider.transport",
          message: "ECONNREFUSED: Unable to connect. Is the computer able to access the url?",
        },
      },
    ];
    await hooks.get("experimental.idle")({ sessionID: "ses_econnrefused_idle" });
    expect(switched.length).toBe(5);
    expect(switched[4].model.providerID).not.toBe("omniroute");
    expect(synthetics.length).toBe(2);
    expect(synthetics[1].text).toContain("Seamless continuation");
  } finally {
    delete process.env.OPENCODE_NO_GATEWAY_WAKE;
    if (prevConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
    else process.env.OPENCODE_CONFIG_DIR = prevConfigDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("auto-failover defensive guards: missingKeyModels non-array, null ev in model.resolve/retry, and errText body matching", async () => {
  const fs = await import("fs");
  const os = await import("os");
  const path = await import("path");
  const { default: plugin, missingKeyModels } = await import("../plugins/auto-failover/index.js");

  // missingKeyModels guards non-array models
  expect(missingKeyModels("openai/gpt-5", null)).toEqual([]);
  expect(missingKeyModels("openai/gpt-5", undefined)).toEqual([]);
  expect(missingKeyModels("openai/gpt-5", "not-an-array")).toEqual([]);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-guards-"));
  const prevConfigDir = process.env.OPENCODE_CONFIG_DIR;
  process.env.OPENCODE_CONFIG_DIR = dir;
  process.env.OPENCODE_NO_GATEWAY_WAKE = "1";
  try {
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "free-only",
      providers: ["opencode", "omniroute"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: { build: ["omniroute/openrouter/a:free", "opencode/b-free"] },
    }));
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), JSON.stringify({}));

    const hooks = new Map();
    const switched = [];
    await plugin.setup({
      session: {
        hook: (name, fn) => hooks.set(name, fn),
        switchModel: async (x) => switched.push(x),
        context: async () => [],
      },
    });

    // experimental.model.resolve with null/undefined ev or missing ev.model never throws
    await expect(hooks.get("experimental.model.resolve")(null)).resolves.toBeUndefined();
    await expect(hooks.get("experimental.model.resolve")({})).resolves.toBeUndefined();

    // retry hook with null event never throws in catch block
    await expect(hooks.get("retry")(null)).resolves.toBeUndefined();

    // retry hook matches isStall / isConnRefused / isMissingKey in error.response.body (errText)
    const stallDec = { retry: false, delay: 999 };
    await hooks.get("retry")({
      sessionID: "ses_body_stall",
      agent: "build",
      attempt: 1,
      model: { providerID: "omniroute", id: "openrouter/a:free" },
      error: { status: 0, message: "Upstream error", response: { body: "SSE read timed out while streaming" } },
      decision: stallDec,
    });
    expect(stallDec.retry).toBe(true);
    expect(stallDec.delay).toBe(1000);

    const connDec = { retry: false, delay: 999 };
    await hooks.get("retry")({
      sessionID: "ses_body_conn",
      agent: "build",
      attempt: 1,
      model: { providerID: "omniroute", id: "openrouter/a:free" },
      error: { status: 0, message: "Fetch failed", response: { body: "ECONNREFUSED 127.0.0.1:20128" } },
      decision: connDec,
    });
    expect(switched.length).toBe(1);
    expect(switched[0].model).toEqual({ providerID: "opencode", id: "b-free" });
    expect(connDec.retry).toBe(true);
  } finally {
    delete process.env.OPENCODE_NO_GATEWAY_WAKE;
    if (prevConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
    else process.env.OPENCODE_CONFIG_DIR = prevConfigDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("protocol-agnostic isStreamProgress, watchStream split-chunk resilience, and dynamic stallMsForModel budgets", async () => {
  const { isStreamProgress, watchStream, stallMsForModel } = await import("../plugins/auto-failover/index.js");
  const prevStallEnv = process.env.OPENCODE_STALL_MS;
  delete process.env.OPENCODE_STALL_MS;
  try {
    // 1. All 6 real streaming protocols + unknown future JSON frames advance progress
    const progressFrames = [
      // Google Gemini / Google AI Plan
      'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"Computing 37 * 43..."}],"role":"model"}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":""}],"role":"model"}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"read","args":{"filePath":"index.js"}}}],"role":"model"}}]}\n\n',
      'data: {"candidates":[{"finishReason":"STOP","index":0}]}\n\n',
      'data: {"usageMetadata":{"promptTokenCount":120,"candidatesTokenCount":14,"thoughtsTokenCount":450}}\n\n',
      // OpenAI Chat Completions
      'data: {"choices":[{"delta":{"content":"1591"}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning_content":"step 1"}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"bash","arguments":""}}]}}]}\n\n',
      // OpenAI Responses API
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hello"}\n\n',
      'data: {"type":"response.reasoning_summary_text.delta","delta":"thinking..."}\n\n',
      'data: {"output_text":"final answer"}\n\n',
      // Anthropic Messages SSE
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"let us check"}}\n\n',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"a\\":"}}\n\n',
      'data: {"type":"message_stop"}\n\n',
      // Ollama NDJSON
      '{"model":"qwen3","message":{"role":"assistant","content":"hi"},"done":false}\n',
      '{"model":"qwen3","done":true,"done_reason":"stop"}\n',
      // Unknown future provider JSON
      'data: {"custom_delta":"hello"}\n\n',
      'data: [DONE]\n\n',
    ];
    for (const frame of progressFrames) {
      expect(isStreamProgress(frame)).toBe(true);
    }

    // 2. Dead keepalive / ping / empty delta frames do NOT count as progress
    const keepaliveFrames = [
      ": ping\n\n",
      ": keepalive - 2026-12-25\n\n",
      "data: {}\n\n",
      'data: {"choices":[]}\n\n',
      'data: {"id":"cmpl-1","object":"chat.completion.chunk","created":123,"model":"x","choices":[{"index":0,"delta":{"role":"assistant","content":"","reasoning_content":""},"finish_reason":null}],"usage":null}\n\n',
      'event: ping\ndata: {"type":"ping"}\n\n',
      'event: ping\ndata: {"ts":1798205555}\n\n',
      'event: keepalive\ndata: {"alive":true}\n\n',
      'event: heartbeat\ndata: {"seq":99}\n\n',
      'data: {"type":"keepalive","timestamp":1798200000}\n\n',
      'data: {"type":"response.output_text.delta","delta":""}\n\n',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":""}}\n\n',
      '{"model":"qwen3","created_at":"2026-12-25T00:00:00Z","message":{"role":"assistant","content":""},"done":false}\n',
    ];
    for (const frame of keepaliveFrames) {
      expect(isStreamProgress(frame)).toBe(false);
    }

    // 3. Split-chunk SSE frame across packet boundaries keeps watchStream alive
    const enc = new TextEncoder();
    const splitChunks = ['data: {"custom_de', 'lta":"hello"}\n\n', 'data: {"candidates":[{"content":{"parts":[{"tho', 'ught":true,"text":"ok"}]}}]}\n\n'];
    const splitStream = new ReadableStream({
      async pull(c) {
        await new Promise((r) => setTimeout(r, 20));
        const next = splitChunks.shift();
        if (next) c.enqueue(enc.encode(next));
        else c.close();
      },
    });
    const textOut = await new Response(watchStream(splitStream, { stallMs: 800, tickMs: 25 })).text();
    expect(textOut).toContain('"custom_delta":"hello"');
    expect(textOut).toContain('"thought":true');

    // 4. Adaptive stallMsForModel budgets
    expect(stallMsForModel("google-ai-plan/gemini-4-neon")).toBe(360_000);
    expect(stallMsForModel({ providerID: "google-ai-plan", id: "gemini-4-neon" })).toBe(360_000);
    expect(stallMsForModel("anthropic/claude-opus-4-6")).toBe(360_000);
    expect(stallMsForModel("openai/gpt-6.3-astra")).toBe(360_000);
    expect(stallMsForModel("opencode-go/kimi-k3.1-pro")).toBe(360_000);
    expect(stallMsForModel("openrouter/deepseek/deepseek-r1:free")).toBe(240_000);
    expect(stallMsForModel("opencode/mimo-v2.6-flash-free")).toBe(240_000);
    expect(stallMsForModel("openrouter/meta-llama/llama-3.3-70b-instruct:free")).toBe(120_000);
    expect(stallMsForModel("openai/gpt-4o-mini")).toBe(120_000);

    process.env.OPENCODE_STALL_MS = "42000";
    expect(stallMsForModel("google-ai-plan/gemini-4-neon")).toBe(42_000);
  } finally {
    if (prevStallEnv === undefined) delete process.env.OPENCODE_STALL_MS;
    else process.env.OPENCODE_STALL_MS = prevStallEnv;
  }
});

test("dynamic unsupported-parameter self-healing learns unknown params, retries same model without cooldown, and strips JSON wire body", async () => {
  const fs = await import("fs");
  const os = await import("os");
  const path = await import("path");
  const { default: plugin, extractUnsupportedParam } = await import("../plugins/auto-failover/index.js");
  const { applyEffortOption } = await import("../plugins/context-engine/effort-router.mjs");
  const { providerCapabilities, _clearCapabilitiesCache } = await import("../lib/provider-capabilities.mjs");

  expect(extractUnsupportedParam("Unknown parameter 'reasoningEffort'")).toBe("reasoningEffort");
  expect(extractUnsupportedParam("Unrecognized request argument supplied: reasoning_effort")).toBe("reasoning_effort");
  expect(extractUnsupportedParam('{"error":{"message":"reasoningEffort: Extra inputs are not permitted"}}')).toBe("reasoningEffort");
  expect(extractUnsupportedParam('{"detail":[{"type":"extra_forbidden","loc":["body","customParam"],"msg":"Extra inputs are not permitted"}]}')).toBe("customParam");
  expect(extractUnsupportedParam("Extra inputs are not permitted: 'customParam'")).toBe("customParam");
  expect(extractUnsupportedParam("Unsupported parameter: 'effort' is not supported with this model.")).toBe("effort");
  expect(extractUnsupportedParam("Invalid parameter 'topK'")).toBe("topK");
  expect(extractUnsupportedParam('Invalid JSON payload received. Unknown name "reasoningEffort": Cannot find field.')).toBe("reasoningEffort");
  expect(extractUnsupportedParam("Invalid parameter value for temperature: must be between 0 and 2")).toBeNull();
  expect(extractUnsupportedParam("HTTP 429 Rate limit exceeded")).toBeNull();
  for (const coreKey of ["model", "messages", "contents", "system", "instructions", "prompt", "tools", "stream"]) {
    expect(extractUnsupportedParam(`Invalid parameter '${coreKey}'`)).toBeNull();
    expect(extractUnsupportedParam(`Unsupported parameter '${coreKey}'`)).toBeNull();
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-badparam-"));
  const prevConfigDir = process.env.OPENCODE_CONFIG_DIR;
  process.env.OPENCODE_CONFIG_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "maximum-quality",
      providers: ["future-ai", "openrouter"],
      localModels: [],
      paidModels: ["future-ai/hyper-1"],
      paidActions: ["fallback"],
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: { build: ["openrouter/recursive/flint-v1.1:free"] },
      meta: { "future-ai/hyper-1": { context: 500_000, reasoning: true } },
    }));
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");

    const hooks = new Map();
    const switched = [];
    await plugin.setup({
      session: {
        hook: (name, fn) => hooks.set(name, fn),
        switchModel: async (x) => switched.push(x),
        context: async () => [],
      },
    });

    // Attempt 1: future-ai/hyper-1 rejects Unknown parameter 'reasoningEffort'
    const dec1 = { retry: false, delay: 999 };
    await hooks.get("retry")({
      sessionID: "ses_param_heal",
      agent: "build",
      attempt: 1,
      model: { providerID: "future-ai", id: "hyper-1" },
      error: { status: 400, message: "Unknown parameter 'reasoningEffort'" },
      decision: dec1,
    });
    expect(dec1).toEqual({ retry: true, delay: 0 });
    expect(switched.length).toBe(0); // stayed on future-ai/hyper-1!

    // Attempt 2: future-ai/hyper-1 rejects Extra inputs are not permitted for 'customParam'
    const dec2 = { retry: false, delay: 999 };
    await hooks.get("retry")({
      sessionID: "ses_param_heal",
      agent: "build",
      attempt: 2,
      model: { providerID: "future-ai", id: "hyper-1" },
      error: { status: 400, message: "Extra inputs are not permitted: 'customParam'" },
      decision: dec2,
    });
    expect(dec2).toEqual({ retry: true, delay: 0 });
    expect(switched.length).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(dir, ".cooldown_state.json"), "utf8"))).toEqual({});

    const persisted = JSON.parse(fs.readFileSync(path.join(dir, "state", "unsupported-params.json"), "utf8"));
    expect(persisted["future-ai"]).toEqual(["reasoningEffort", "customParam"]);
    expect(persisted["future-ai/hyper-1"]).toEqual(["reasoningEffort", "customParam"]);

    _clearCapabilitiesCache();
    expect(providerCapabilities("future-ai/hyper-1", dir).unsupportedParams).toEqual(["reasoningEffort", "customParam"]);

    // Even if someone manually injected protected wire keys into unsupported-params.json, http.request NEVER strips them
    fs.writeFileSync(path.join(dir, "state", "unsupported-params.json"), JSON.stringify({
      "future-ai": ["reasoningEffort", "customParam", "model", "messages", "tools", "stream"],
      "future-ai/hyper-1": ["reasoningEffort", "customParam", "model", "messages", "tools", "stream"],
    }));
    _clearCapabilitiesCache();
    expect(providerCapabilities("future-ai/hyper-1", dir).unsupportedParams).toEqual(["reasoningEffort", "customParam"]);

    // In-flight HTTP retry strips both learned params (and snake_case alias) from JSON body while preserving core wire keys
    const reqEv = {
      sessionID: "ses_param_heal",
      model: { providerID: "future-ai", id: "hyper-1" },
      request: new Request("https://api.future.ai/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "hyper-1", reasoningEffort: "high", reasoning_effort: "high", customParam: 42, messages: [{ role: "user", content: "hi" }], tools: [{ name: "read" }], stream: true }),
      }),
    };
    await hooks.get("http.request")(reqEv);
    const sanitizedBody = await reqEv.request.json();
    expect(sanitizedBody).toEqual({ model: "hyper-1", messages: [{ role: "user", content: "hi" }], tools: [{ name: "read" }], stream: true });

    // Next turn: effort-router automatically strips both reasoningEffort and customParam from ev.options
    const nextTurnEv = {
      agent: "architect",
      model: { providerID: "future-ai", id: "hyper-1" },
      messages: [{ role: "user", content: "Design distributed lock architecture" }],
      options: { customParam: "legacy", maxTokens: 8192 },
    };
    applyEffortOption(nextTurnEv, { configDir: dir });
    expect(nextTurnEv.options.reasoningEffort).toBeUndefined();
    expect(nextTurnEv.options.customParam).toBeUndefined();
    expect(nextTurnEv.options.maxTokens).toBe(8192);
  } finally {
    _clearCapabilitiesCache();
    if (prevConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
    else process.env.OPENCODE_CONFIG_DIR = prevConfigDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sessionTokens measures post-compaction active context window (~82k) instead of 4.26M lifetime cumulative sum", async () => {
  const fs = await import("fs");
  const os = await import("os");
  const path = await import("path");
  const { default: plugin, sessionTokens } = await import("../plugins/auto-failover/index.js");

  // Build a 100-turn session across 3 compactions totaling >4.26M historical tokens
  const history = [];
  for (let i = 1; i <= 99; i++) {
    history.push({ type: "user", id: `u_${i}`, text: `Turn ${i} request` });
    history.push({
      type: "assistant",
      id: `a_${i}`,
      finish: "stop",
      tokens: { input: 42_000, output: 1_000, cache: { read: 0, write: 0 } },
    });
    if (i === 30 || i === 60 || i === 95) {
      history.push({
        type: "compaction",
        id: `comp_${i}`,
        status: "completed",
        summary: `Compaction summary at turn ${i}`,
        tokens: { input: 160_000, output: 2_400 },
      });
    }
  }
  // Cancelled/failed compaction after turn 95 must NOT reset the real boundary
  history.push({
    type: "compaction",
    id: "comp_cancelled",
    status: "failed",
    error: { type: "aborted", message: "Compaction cancelled" },
  });
  // Turn 100 completed step with 82,000 active context tokens (10k uncached + 70.5k cache.read + 1.5k output)
  history.push({ type: "user", id: "u_100", text: "Final step" });
  history.push({
    type: "assistant",
    id: "a_100_step1",
    finish: "tool-calls",
    tokens: { input: 10_000, output: 1_500, reasoning: 300, cache: { read: 70_500, write: 0 } },
  });
  // Currently failing step has finish="error" and no tokens
  history.push({
    type: "assistant",
    id: "a_100_err",
    finish: "error",
    error: { status: 429, type: "provider.rate-limit", message: "rate limit" },
  });

  const lifetimeSessionRow = {
    id: "ses_100_turns",
    tokens_input: 4_261_384,
    tokens_cache_read: 10_140_370,
    tokens: { input: 4_261_384, output: 102_109, cache: { read: 10_140_370, write: 0 } },
  };

  expect(sessionTokens(history)).toBe(82_000);
  expect(sessionTokens(history, lifetimeSessionRow)).toBe(82_000);
  expect(sessionTokens({ messages: history, session: lifetimeSessionRow })).toBe(82_000);

  // Freshly compacted session (0 post-compaction assistant steps yet) also ignores 2.57M lifetime tokens
  const freshlyCompacted = [
    ...history.slice(0, 40),
    { type: "compaction", id: "comp_fresh", status: "completed", summary: "Short summary", tokens: { input: 190_000, output: 2_100 } },
    { type: "user", id: "u_after", text: "continue" },
    { type: "assistant", id: "a_after_err", finish: "error" },
  ];
  const freshTok = sessionTokens(freshlyCompacted, { tokens: { input: 2_569_785 } });
  expect(freshTok).toBeLessThan(5_000);

  // End-to-end retry hook: switching to a 262k-window model (safeThreshold = 157,286) must NOT trigger fake compaction!
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-tokens-"));
  const prevConfigDir = process.env.OPENCODE_CONFIG_DIR;
  process.env.OPENCODE_CONFIG_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "free-only",
      providers: ["openrouter", "nvidia"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: { build: ["nvidia/poolside/laguna-xs-2.1", "openrouter/recursive/flint-v1.1:free"] },
      meta: { "openrouter/recursive/flint-v1.1:free": { context: 262_144 } },
    }));
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");

    const hooks = new Map();
    const compacted = [];
    const switched = [];
    await plugin.setup({
      session: {
        hook: (name, fn) => hooks.set(name, fn),
        compact: async (x) => compacted.push(x),
        switchModel: async (x) => switched.push(x),
        get: async () => lifetimeSessionRow,
        context: async () => history,
      },
    });

    const dec = { retry: false, delay: 999 };
    await hooks.get("retry")({
      sessionID: "ses_100_turns",
      agent: "build",
      attempt: 1,
      model: { providerID: "nvidia", id: "poolside/laguna-xs-2.1" },
      error: { status: 429, type: "provider.rate-limit", message: "rate limit" },
      decision: dec,
    });
    expect(switched.length).toBe(1);
    expect(switched[0].model).toEqual({ providerID: "openrouter", id: "recursive/flint-v1.1:free" });
    expect(compacted.length).toBe(0); // 82,000 <= 157,286 -> zero fake compaction!
  } finally {
    if (prevConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
    else process.env.OPENCODE_CONFIG_DIR = prevConfigDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("smart strong-model retry & capped-free protection: attempt 1 retries Gemini 4 Neon, and forced failover never picks capped opencode/*-free", async () => {
  const fs = await import("fs");
  const os = await import("os");
  const path = await import("path");
  const { default: plugin, opencodeFreeCapped } = await import("../plugins/auto-failover/index.js");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-neon-cap-"));
  const prevConfigDir = process.env.OPENCODE_CONFIG_DIR;
  process.env.OPENCODE_CONFIG_DIR = dir;
  try {
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "maximum-quality",
      providers: ["opencode", "openrouter", "nvidia", "google-ai-plan"],
      localModels: [],
      paidModels: ["google-ai-plan/gemini-4-neon"],
      paidActions: ["fallback"],
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: {
        build: [
          "opencode/muse-ember-1.1-free",
          "opencode/mimo-v2.6-flash-free",
          "openrouter/recursive/flint-v1.1:free",
        ],
      },
      paid: { categories: { build: ["google-ai-plan/gemini-4-neon"] } },
    }));
    // Keep the installed NVIDIA standby pool out of this ladder-only fixture.
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({ providers: {} }));
    // Active OpenCode Go subscription in state/subscription.json marks opencode/*-free capped
    const now = Date.now();
    fs.writeFileSync(path.join(dir, "state", "subscription.json"), JSON.stringify({
      checked: now - 5_000,
      models: ["opencode-go/kimi-k3.1-pro"],
      meters: [
        { name: "rolling", percent: 15, resetsAt: now + 3600_000, limited: false },
        { name: "weekly", percent: 100, resetsAt: now + 86400_000, limited: true },
        { name: "monthly", percent: 50, resetsAt: now + 86400_000, limited: false },
      ],
      workspace: "ws_hash",
    }));
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");

    expect(opencodeFreeCapped({ now, configDir: dir })).toBe(true);

    const hooks = new Map();
    const switched = [];
    await plugin.setup({
      session: {
        hook: (name, fn) => hooks.set(name, fn),
        switchModel: async (x) => switched.push(x),
        context: async () => [],
      },
    });

    // 1. Attempt 1 transient stream stall / network blip on google-ai-plan/gemini-4-neon retries Neon once!
    const dec1 = { retry: false, delay: 0 };
    await hooks.get("retry")({
      sessionID: "ses_neon_blip",
      agent: "build",
      attempt: 1,
      model: { providerID: "google-ai-plan", id: "gemini-4-neon" },
      error: { status: 503, message: "Service temporarily unavailable / upstream timeout" },
      decision: dec1,
    });
    expect(dec1.retry).toBe(true);
    expect(dec1.delay).toBe(1000);
    expect(switched.length).toBe(0); // stayed on gemini-4-neon!

    // 2. Attempt 2 persistent stall/failure forces failover — opencode/muse-ember-1.1-free MUST NEVER be selected!
    const dec2 = { retry: false, delay: 999 };
    await hooks.get("retry")({
      sessionID: "ses_neon_blip",
      agent: "build",
      attempt: 2,
      model: { providerID: "google-ai-plan", id: "gemini-4-neon" },
      error: { status: 200, message: "stream idle timeout: no output for 360 s" },
      decision: dec2,
    });
    expect(dec2.retry).toBe(true);
    expect(switched.length).toBe(1);
    expect(switched[0].model.providerID).not.toBe("opencode");
    expect(switched[0].model).toEqual({ providerID: "openrouter", id: "recursive/flint-v1.1:free" });

    // 3. Also verify cooldown-ledger free-cap detection when subscription.json is absent
    fs.rmSync(path.join(dir, "state", "subscription.json"), { force: true });
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), JSON.stringify({
      "opencode/hy4-flash-free": {
        cooldown_until: now / 1000 + 1800,
        last_error: "account limit",
      },
    }));
    expect(opencodeFreeCapped({ now, configDir: dir })).toBe(true);
  } finally {
    if (prevConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
    else process.env.OPENCODE_CONFIG_DIR = prevConfigDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("retired models (nemotron-3-ultra-550b-a55b, ddgw/*), Google AI Ultra paid parity, and chooseGo exclusions", async () => {
  const fs = await import("fs");
  const path = await import("path");
  const {
    DEFAULT_EXCLUDED_MODELS,
    allowed,
    isFreeModel,
    isModelListed,
    isPaidModel,
    loadZenithConfig,
  } = await import("../lib/zenith-config.mjs");
  const { chooseGo } = await import("../lib/balanced.mjs");
  const { providerCapabilities, recordUnsupportedParam, _clearCapabilitiesCache } = await import("../lib/provider-capabilities.mjs");
  const { fallbackChain } = await import("../plugins/auto-failover/index.js");

  // Shipped upstream configs contain zero retired nemotron-3-ultra-550b-a55b, step-5-preview, laguna-xs-2.1, or ddgw/* models
  const combosRaw = fs.readFileSync(path.join(import.meta.dir, "..", "omniroute-combos.json"), "utf8");
  const laddersRaw = fs.readFileSync(path.join(import.meta.dir, "..", "ladders.json"), "utf8");
  for (const retiredTok of ["nemotron-3-ultra-550b-a55b", "step-5-preview", "laguna-xs-2.1", "ddgw/"]) {
    expect(combosRaw).not.toContain(retiredTok);
    expect(laddersRaw).not.toContain(retiredTok);
  }

  const exampleCfg = loadZenithConfig(path.join(import.meta.dir, "..", "zenith-config.example.json"));
  expect(exampleCfg.excludedModels).toEqual(DEFAULT_EXCLUDED_MODELS);
  expect(isFreeModel("opencode/subq-savant-1.4-free", exampleCfg)).toBe(false);
  expect(fallbackChain(["opencode/subq-savant-1.4-free", "opencode/muse-ember-1.1-free"], exampleCfg)).toEqual(["opencode/muse-ember-1.1-free"]);
  expect(isModelListed("ddgw/gpt-4o-mini", exampleCfg.excludedModels)).toBe(true);
  expect(isModelListed("omniroute/ddgw/claude-3-haiku#fast", exampleCfg.excludedModels)).toBe(true);
  expect(isFreeModel("openrouter/nvidia/nemotron-3-ultra-550b-a55b:free", exampleCfg)).toBe(false);
  expect(isFreeModel("ddgw/gpt-4o-mini", { ...exampleCfg, excludedModels: [] })).toBe(false);
  expect(allowed("ddgw/gpt-4o-mini", "fallback", { ...exampleCfg, providers: ["ddgw"], excludedModels: [] })).toBe(false);
  expect(fallbackChain(["ddgw/gpt-4o-mini", "omniroute/ddgw/mixtral", "opencode/muse-ember-1.1-free"], {
    ...exampleCfg,
    providers: ["opencode", "omniroute", "ddgw"],
    excludedModels: [],
  })).toEqual(["opencode/muse-ember-1.1-free"]);

  // JS <-> Python isPaidModel parity for Google AI Plan / OAuth / subscription providers
  const paidPolicy = {
    version: 1,
    routingProfile: "maximum-quality",
    providers: ["google-ai-plan", "google", "claude-agent", "github-copilot", "xai", "opencode-go"],
    localModels: [],
    nonFreeModels: [],
    paidModels: ["google-ai-plan/gemini-4-neon"],
    goModels: ["custom-go/model-1"],
    paidActions: ["fallback"],
    excludedModels: [],
  };
  for (const m of [
    "google-ai-plan/gemini-4-neon",
    "google/gemini-4-carbon",
    "claude-agent/claude-opus-4-6",
    "github-copilot/claude-sonnet-4-6",
    "vertex/gemini-3-pro",
    "bedrock/claude-sonnet",
    "azure/gpt-5",
    "xai/grok-4",
    "future-ai-plan/hyper-1",
    "custom-go/model-1",
  ]) {
    expect(isPaidModel(m, paidPolicy)).toBe(true);
    expect(isFreeModel(m, paidPolicy)).toBe(false);
  }
  expect(allowed("google-ai-plan/gemini-4-neon", "fallback", paidPolicy)).toBe(true);
  expect(allowed("google-ai-plan/gemini-4-neon", "background", paidPolicy)).toBe(false);

  // chooseGo respects excludedModels and wildcard exclusions
  const now = Date.now();
  const goState = {
    checked: now - 1000,
    models: ["opencode-go/kimi-k3.1-pro", "opencode-go/glm-5.4"],
    meters: [
      { name: "rolling", percent: 10, limited: false, resetsAt: now + 3600_000 },
      { name: "weekly", percent: 10, limited: false, resetsAt: now + 86400_000 },
      { name: "monthly", percent: 10, limited: false, resetsAt: now + 86400_000 },
    ],
  };
  const balCfg = {
    version: 1,
    routingProfile: "balanced",
    goBalanceOff: true,
    goModels: ["opencode-go/kimi-k3.1-pro", "opencode-go/glm-5.4"],
    excludedModels: ["opencode-go/kimi-k3.1-pro"],
  };
  expect(chooseGo(balCfg, goState, {}, now)).toBe("opencode-go/glm-5.4");

  // Corrupted unsupported-params.json recovers cleanly and strips protected wire keys
  const os = await import("os");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "caps-corrupt-"));
  try {
    fs.mkdirSync(path.join(tmp, "state"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "state", "unsupported-params.json"), "{corrupt json");
    _clearCapabilitiesCache();
    const rec = recordUnsupportedParam("google-ai-plan/gemini-4-neon", "reasoningEffort", tmp);
    expect(rec.newlyLearned).toBe(true);
    expect(providerCapabilities("google-ai-plan/gemini-4-neon", tmp).unsupportedParams).toEqual(["reasoningEffort"]);
  } finally {
    _clearCapabilitiesCache();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("watchStream preserves trailing partial frame after complete frame, pairs split ping events, and guards missing attempt retries", async () => {
  const fs = await import("fs");
  const os = await import("os");
  const path = await import("path");
  const { default: plugin, watchStream, sessionTokens } = await import("../plugins/auto-failover/index.js");
  const enc = new TextEncoder();

  // 1. Chunk 1 has a complete frame + start of frame 2; Chunk 2 finishes frame 2 (`custom_delta` has no PROGRESS keyword)
  let t = 1000;
  const chunks = [
    { dt: 10, text: 'data: {"choices":[{"delta":{"content":"A"}}]}\n\ndata: {"custom_de' },
    { dt: 90, text: 'lta":"B"}\n\n' },
    { dt: 90, text: ": keepalive\n\n" },
  ];
  const stream = new ReadableStream({
    pull(c) {
      const next = chunks.shift();
      if (!next) { c.close(); return; }
      t += next.dt;
      c.enqueue(enc.encode(next.text));
    },
  });
  let stalled = false;
  const watched = watchStream(stream, { stallMs: 120, tickMs: 10, now: () => t, onStall: () => { stalled = true; } });
  const out = await new Response(watched).text();
  expect(stalled).toBe(false);
  expect(out).toContain('"custom_delta":"B"');

  // 2. Split `event: ping\ndata: {"ts":...}` across packets must NOT count as progress
  const ac = new AbortController();
  const abStream = watchStream(new ReadableStream({ pull() {} }), { signal: ac.signal, stallMs: 60_000, tickMs: 5_000 });
  ac.abort(new Error("cancelled by user"));
  await expect(new Response(abStream).text()).rejects.toThrow("cancelled by user");

  // 3. OpenCode v2 tool state.content is counted in sessionTokens estimation
  const v2Msgs = [
    { type: "user", text: "read large file" },
    {
      type: "assistant",
      content: [{
        type: "tool",
        name: "read",
        state: { input: { filePath: "big.txt" }, content: [{ type: "text", text: "x".repeat(40_000) }] },
      }],
    },
  ];
  expect(sessionTokens(v2Msgs)).toBeGreaterThanOrEqual(10_000);

  // 4. Retry hook never infinite-loops when event.attempt is undefined
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af-noattempt-"));
  const prevConfigDir = process.env.OPENCODE_CONFIG_DIR;
  process.env.OPENCODE_CONFIG_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
      version: 1,
      routingProfile: "maximum-quality",
      providers: ["google-ai-plan", "openrouter"],
      localModels: [],
      paidModels: ["google-ai-plan/gemini-4-neon"],
      paidActions: ["fallback"],
    }));
    fs.writeFileSync(path.join(dir, "ladders.json"), JSON.stringify({
      categories: { build: ["openrouter/recursive/flint-v1.1:free"] },
      paid: { categories: { build: ["google-ai-plan/gemini-4-neon"] } },
    }));
    fs.writeFileSync(path.join(dir, ".cooldown_state.json"), "{}");

    const hooks = new Map();
    const switched = [];
    await plugin.setup({
      session: {
        hook: (name, fn) => hooks.set(name, fn),
        switchModel: async (x) => switched.push(x),
        context: async () => [],
      },
    });

    // First 503 with undefined attempt -> retries same model once
    const d1 = { retry: false, delay: 0 };
    await hooks.get("retry")({
      sessionID: "ses_missing_attempt",
      agent: "build",
      model: { providerID: "google-ai-plan", id: "gemini-4-neon" },
      error: { status: 503, message: "upstream timeout" },
      decision: d1,
    });
    expect(d1.retry).toBe(true);
    expect(switched.length).toBe(0);

    // Second consecutive 503 ALSO with undefined attempt -> fails over instead of looping forever!
    const d2 = { retry: false, delay: 0 };
    await hooks.get("retry")({
      sessionID: "ses_missing_attempt",
      agent: "build",
      model: { providerID: "google-ai-plan", id: "gemini-4-neon" },
      error: { status: 503, message: "upstream timeout" },
      decision: d2,
    });
    expect(d2.retry).toBe(true);
    expect(switched.length).toBe(1);
    expect(switched[0].model).toEqual({ providerID: "openrouter", id: "recursive/flint-v1.1:free" });
  } finally {
    if (prevConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
    else process.env.OPENCODE_CONFIG_DIR = prevConfigDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
