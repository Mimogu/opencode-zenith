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
  const chain = ["opencode/flint-40b-free", "opencode/iceman-free", "nvidia/nvidia/nemotron-3-ultra", "opencode/beam-free", "opencode/hy4-flash-free"];
  const meta = { "opencode/iceman-free": { context: 262144 }, "nvidia/nvidia/nemotron-3-ultra": { context: 1048576 },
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
  const fin = new ReadableStream({ async pull(c) { await new Promise((r) => setTimeout(r, 60)); const p = parts.shift(); p ? c.enqueue(enc.encode(p)) : c.close(); } });
  const out = await new Response(watchStream(fin, { stallMs: 100, tickMs: 20 })).text();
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
  expect(src).toMatch(/strongModel\(currentModel,\s*\{\s*avoidCooling:\s*true\s*\}\)/);
});

test("standbyModels falls back to declared NVIDIA models when reviewer-ranking has no nvidia rows", async () => {
  const { standbyModels, strongModel } = await import("../plugins/context-engine/strong-model.mjs");
  const st = standbyModels();
  expect(st.length).toBeGreaterThan(0);
  expect(st.every((m) => m.startsWith("nvidia/"))).toBe(true);
  // when all primary omniroute strong routes are cooling, strongModel picks a standby NVIDIA route
  const cool = new Set([
    "omniroute/omni-code",
    "omniroute/antigravity/claude-sonnet-4-6",
    "omniroute/antigravity/claude-opus-4-6-thinking",
    "omniroute/agy/claude-sonnet-4-6",
  ]);
  const pick = strongModel("omniroute/omni-code", { avoidCooling: true, cool });
  expect(pick).toMatch(/^nvidia\//);
});

test("content-safety rejections fail over within the attempt, skipping Claude routes", async () => {
  const { CONTENT_REJECTED, nextSafetyModel } = await import("../plugins/auto-failover/index.js");
  expect(CONTENT_REJECTED.test("input rejected by content safety screening")).toBe(true);
  expect(CONTENT_REJECTED.test("rate limit exceeded")).toBe(false);
  const chain = [
    "opencode/muse-ember-1.1-free",
    "omniroute/agy/claude-sonnet-4-6",
    "explabs/gpt-6-luna",
    "omniroute/omni-code",
    "nvidia/nvidia/nemotron-3-ultra-550b-a55b",
  ];
  const saver = {version: 1, routingProfile: "subscription-saver", providers: ["opencode"],
    localModels: [], paidModels: [], paidActions: []};
  expect(nextSafetyModel(chain[1], "build", chain, saver, {})).toBe(chain[0]);
  expect(nextSafetyModel(chain[1], "build", chain.slice(1), saver, {})).toBeNull();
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
    "nvidia/nvidia/nemotron-3-ultra-550b-a55b",
  ];
  // With OMNIROUTE_API_KEY set, a 401 on omniroute/sambanova/* only cools sambanova routes
  expect(missingKeyModels("omniroute/sambanova/MiniMax-M3.1-Flash", all, { OMNIROUTE_API_KEY: "sk-local" }).sort()).toEqual([
    "omniroute/sambanova/MiniMax-M3.1-Flash",
    "omniroute/sambanova/gpt-oss-120b",
  ]);
  // Without OMNIROUTE_API_KEY, all omniroute/* routes are cooled
  expect(missingKeyModels("omniroute/sambanova/MiniMax-M3.1-Flash", all, {}).length).toBe(5);
  // Direct providers still cool their whole provider prefix
  expect(missingKeyModels("nvidia/nvidia/nemotron-3-ultra-550b-a55b", all, { OMNIROUTE_API_KEY: "sk-local" })).toEqual([
    "nvidia/nvidia/nemotron-3-ultra-550b-a55b",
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
      "lib/balanced.mjs",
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
