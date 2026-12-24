// bun test tests/browsers_finder.test.mjs: browser choice (browsers.mjs) and skills.sh auto-install
// (skill-finder.mjs), with a fake browser list and a mocked network.
import { test, expect, beforeEach, afterEach, afterAll } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { Browsers, browserSheet, browserServers, browserToolNames } from "../plugins/context-engine/browsers.mjs";
import { SkillFinder, DEFAULTS, isGenericCodingTask, candidateAlignment } from "../plugins/context-engine/skill-finder.mjs";
import { _testing as embedTesting } from "../plugins/context-engine/embed.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bf-test-"));
const LIST = [
  { id: "firefox", name: "Firefox", engine: "gecko", mcp: "browse", automatable: true, aliases: ["firefox"] },
  { id: "chrome", name: "Google Chrome", engine: "chromium", mcp: "browse", automatable: true, aliases: ["chrome"] },
  { id: "opera", name: "Opera GX", engine: "chromium", mcp: "browse", automatable: true, aliases: ["gx", "opera", "opera gx"] },
];
const fakeCtl = path.join(tmp, "browser-ctl");
fs.writeFileSync(fakeCtl, `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify(LIST)}\nEOF\n`, { mode: 0o755 });

test("named browser wins; own-browser without a name asks; plain web tasks add nothing", async () => {
  const b = new Browsers({ bin: fakeCtl });
  const named = await b.decide("open youtube in firefox");
  expect(named?.why).toBe("named:firefox");
  expect(named.text).toContain('search({ namespace: "browse" })');
  expect(named.text).toContain("new tab");
  expect(named.text).toContain("close only that tab");
  expect(named.text).not.toMatch(/playwright|camofox|my-browser|my-firefox|browser-ctl start/);
  expect(named.text).toContain("Never enter credentials");
  expect((await b.decide("log in to github with Opera GX"))?.why).toBe("named:opera");
  const ask = await b.decide("use my browser to check my inbox");
  expect(ask?.why).toBe("ask");
  expect(ask.text).toContain("Firefox (id `firefox`");
  expect(ask.text).toContain("Rune browser tools");
  expect(ask.text).not.toContain("built-in headless browser");
  expect(ask.text).not.toMatch(/browser-ctl start|playwright|camofox/);
  expect(await b.decide("search the web for the latest bun release")).toBeNull();
  expect(await b.decide("debug the extension with chrome devtools")).toBeNull();
  expect(await b.decide("why is my code slow")).toBeNull();
  expect(await b.decide("update routing for actual browser (when available)")).toBeNull();
  expect(await b.decide("use native browser tools")).toBeNull();
  expect(await b.decide("use the Rune browser")).toBeNull();
  expect(await b.decide("use the browser subagent")).toBeNull();
});

test("native browser requires discovery; connected browser, Rune and Exa have separate routes", () => {
  expect(browserServers()).toEqual(["browser", "browse", "rune", "exa"]);
  expect(browserSheet("browser")).toContain('search({ namespace: "browser" })');
  expect(browserSheet("browser")).toContain("only when available");
  expect(browserSheet("browser")).toContain("authorized delegation");
  expect(browserToolNames("browser")).toBeNull();
  expect(browserSheet("browse")).toContain('search({ namespace: "browse" })');
  expect(browserSheet("rune")).toContain('search({ namespace: "rune"');
  expect(browserSheet("exa")).toContain("web_search_exa");
  expect(browserSheet("exa")).toContain("web_fetch_exa");
  for (const s of ["playwright", "chrome-devtools", "browser-profile", "camofox", "my-browser", "my-firefox"]) expect(browserSheet(s)).toBe("");
  expect(browserToolNames("browse")).toContain("navigate");
  for (const s of ["playwright", "chrome-devtools", "browser-profile", "camofox", "my-browser", "my-firefox"]) expect(browserToolNames(s)).toBeNull();
});

test("the list is re-read, so a newly installed browser is recognised", async () => {
  const b = new Browsers({ bin: fakeCtl });
  expect(await b.decide("open it in vivaldi")).toBeNull();
  fs.writeFileSync(fakeCtl, `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify([...LIST, { id: "vivaldi", name: "Vivaldi", engine: "chromium", mcp: "browse", automatable: true, aliases: ["vivaldi"] }])}\nEOF\n`, { mode: 0o755 });
  b.at = 0; // TTL expired
  expect((await b.decide("open it in vivaldi"))?.why).toBe("named:vivaldi");
});

// ------------------------------------------------------------------ skill finder
const realFetch = globalThis.fetch;
const origOmniKey = process.env.OMNIROUTE_API_KEY;
const origOmniUrl = process.env.OMNIROUTE_URL;
beforeEach(() => { process.env.OMNIROUTE_API_KEY = "test"; });
afterEach(() => {
  globalThis.fetch = realFetch;
  embedTesting.reset();
  if (origOmniUrl === undefined) delete process.env.OMNIROUTE_URL;
  else process.env.OMNIROUTE_URL = origOmniUrl;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  embedTesting.reset();
  if (origOmniKey === undefined) delete process.env.OMNIROUTE_API_KEY;
  else process.env.OMNIROUTE_API_KEY = origOmniKey;
});

const routes = path.join(tmp, "routes.json");
fs.writeFileSync(routes, JSON.stringify({ auto_install: { min_similarity: -1 } })); // no Ollama in tests

function mockNet({ needs = true, query = "stripe webhooks", results = [], pick = "1", searchStatus = 200, failModel = "" }) {
  const calls = { search: [], chat: 0, chatModels: [], urls: [] };
  globalThis.fetch = async (url, opts) => {
    url = String(url);
    calls.urls.push(url);
    if (url.includes("/api/search")) {
      calls.search.push(new URL(url).searchParams.get("q"));
      return new Response(JSON.stringify({ skills: calls.search.length === 1 && results.length > 1 ? [] : results }), { status: searchStatus });
    }
    if (url.includes("skills.sh/")) return new Response('<meta name="description" content="Stripe webhook handling for Next.js"/>');
    if (url.includes("/chat/completions")) {
      calls.chat++;
      const body = JSON.parse(opts.body);
      calls.chatModels.push(body.model);
      if (failModel && body.model === failModel) return new Response("fail", { status: 503 });
      const content = body.max_tokens > 10 ? JSON.stringify({ needs_skill: needs, query }) : pick;
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }));
    }
    if (url.includes("/api/embed")) return new Response("{}", { status: 500 });
    return realFetch(url, opts);
  };
  return calls;
}
const mkFinder = (extraPolicy = {}) => new SkillFinder({
  dir: tmp,
  routesPath: routes,
  statePath: path.join(tmp, `state-${Math.random()}.json`),
  policy: {
    version: 1,
    routingProfile: "free-only",
    providers: ["omniroute"],
    localModels: [],
    excludedModels: ["omniroute/auto/best-fast"],
    ...extraPolicy,
  },
});
const STRIPE = { id: "hookdeck/webhook-skills/stripe-webhooks", source: "hookdeck/webhook-skills", skillId: "stripe-webhooks", name: "stripe-webhooks", installs: 598 };

test("defaults use omni-quick (never excluded auto/best-fast), fall back to omni-explore, and respect OMNIROUTE_URL", async () => {
  expect(DEFAULTS.plan_model).toBe("omni-quick");
  expect(DEFAULTS.judge_model).toBe("omni-quick");
  process.env.OMNIROUTE_URL = "http://127.0.0.1:29999";
  const calls = mockNet({ needs: false, failModel: "omni-quick" });
  const f = mkFinder();
  expect(await f.find("explain what a mutex is in simple words please", new Set(), { dryRun: true })).toBeNull();
  expect(calls.chatModels).toEqual(["omni-quick", "omni-explore"]);
  expect(calls.urls[0]).toBe("http://127.0.0.1:29999/v1/chat/completions");
});

test("a request that needs no skill stops after the plan call and is cached", async () => {
  const calls = mockNet({ needs: false });
  const f = mkFinder();
  expect(await f.find("explain what a mutex is in simple words please", new Set(), { dryRun: true })).toBeNull();
  expect(calls.search.length).toBe(0);
  expect(await f.find("explain what a mutex is in simple words please", new Set(), { dryRun: true })).toBeNull();
  expect(calls.chat).toBe(1); // negative cache: no second plan call
});

test("empty search drops the last word; installed, non-GitHub and unpopular skills are filtered", async () => {
  const results = [STRIPE, { ...STRIPE, id: "x/y/stripe", skillId: "stripe", installs: 5 }, { ...STRIPE, id: "open.feishu.cn/s", source: "open.feishu.cn", skillId: "s", installs: 99999 }];
  const calls = mockNet({ query: "stripe webhooks nextjs", results });
  const r = await mkFinder().find("set up stripe webhooks in my next.js app router project", new Set(), { dryRun: true });
  expect(calls.search).toEqual(["stripe webhooks nextjs", "stripe webhooks"]);
  expect(r?.id).toBe("stripe-webhooks");
  mockNet({ results: [STRIPE] });
  expect(await mkFinder().find("set up stripe webhooks in my next.js app router project", new Set(["stripe-webhooks"]), { dryRun: true })).toBeNull();
});

test("judge 0 = nothing installed; short or chatty prompts never search; 429 pauses the finder", async () => {
  mockNet({ results: [STRIPE], pick: "0" });
  expect(await mkFinder().find("build a SwiftUI settings screen with toggles", new Set(), { dryRun: true })).toBeNull();
  const calls = mockNet({ results: [STRIPE] });
  const f = mkFinder();
  expect(await f.find("thanks!", new Set(), { dryRun: true })).toBeNull();
  expect(await f.find("hi there how are you", new Set(), { dryRun: true })).toBeNull();
  expect(calls.chat).toBe(0);
  mockNet({ results: [STRIPE], searchStatus: 429 });
  expect(await f.find("set up stripe webhooks in my next.js project please", new Set(), { dryRun: true })).toBeNull();
  const c2 = mockNet({ results: [STRIPE] });
  expect(await f.find("configure stripe billing portal for my saas app", new Set(), { dryRun: true })).toBeNull();
  expect(c2.chat).toBe(0); // backing off
});


test("precision gate blocks generic Python CLI prompts and off-topic markitdown installs", async () => {
  expect(DEFAULTS.min_similarity).toBeGreaterThanOrEqual(0.45);
  expect(isGenericCodingTask("write a python cli script to parse log files and print counts")).toBe(true);
  expect(isGenericCodingTask("convert my report.pdf to markdown using markitdown")).toBe(false);

  const MARKITDOWN = {
    id: "microsoft/skills/markitdown",
    source: "microsoft/skills",
    skillId: "markitdown",
    name: "markitdown",
    installs: 5000,
    desc: "Convert PDF, Word, Excel, PowerPoint, and HTML files to Markdown using Microsoft MarkItDown",
  };
  expect(candidateAlignment("write a python cli script to count lines in a directory", "python cli", MARKITDOWN).ok).toBe(false);
  expect(candidateAlignment("convert my report.pdf to markdown using markitdown", "markitdown pdf", MARKITDOWN).ok).toBe(true);

  // Generic Python CLI prompt must be blocked before any gateway/search call
  const calls1 = mockNet({ query: "python cli", results: [MARKITDOWN], pick: "1" });
  expect(await mkFinder().find("write a python cli script to parse log files and print counts", new Set(), { dryRun: true })).toBeNull();
  expect(calls1.chat).toBe(0);
  expect(calls1.search.length).toBe(0);

  // Even when a non-generic prompt searches and gets an off-topic candidate, alignment gate rejects it before judge
  const calls2 = mockNet({ query: "swiftui toggles", results: [MARKITDOWN], pick: "1" });
  expect(await mkFinder().find("build a SwiftUI settings screen with custom toggle animations", new Set(), { dryRun: true })).toBeNull();
  expect(calls2.chat).toBe(1); // plan ran, judge was never called because alignment rejected markitdown
});
