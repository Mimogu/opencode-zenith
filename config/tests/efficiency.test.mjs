import { expect, test, beforeAll, afterAll } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { allowed, loadZenithConfig } from "../lib/zenith-config.mjs";
import { routeChild } from "../plugins/subagent-dedupe/index.js";
import { snapshot, diffSnapshots, record, takePrevious, observeRequest } from "../plugins/context-engine/cache-diagnostics.mjs";
import { contextBudget } from "../plugins/context-engine/context-budget.mjs";
import { preprocessToolOutputs } from "../plugins/context-engine/tool-output.mjs";
import { prune } from "../plugins/context-engine/prune.mjs";
import { reviewEnsemble, permittedReviewer } from "../plugins/verify-claims/index.js";
import { Vision } from "../plugins/context-engine/vision.mjs";

let origConfigDir;
let suiteTmpDir;
beforeAll(() => {
  origConfigDir = process.env.OPENCODE_CONFIG_DIR;
  suiteTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "efficiency-suite-"));
  fs.writeFileSync(path.join(suiteTmpDir, ".cooldown_state.json"), "{}");
  fs.writeFileSync(path.join(suiteTmpDir, "ladders.json"), JSON.stringify({
    categories: {
      build: ["opencode/muse-ember-1.1-free", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"],
      review: ["opencode/muse-ember-1.1-free", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"],
      explore: ["opencode/muse-ember-1.1-free", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"],
      plan: ["opencode/muse-ember-1.1-free", "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b"],
    },
  }));
  process.env.OPENCODE_CONFIG_DIR = suiteTmpDir;
});

afterAll(() => {
  if (origConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
  else process.env.OPENCODE_CONFIG_DIR = origConfigDir;
  if (suiteTmpDir) {
    try { fs.rmSync(suiteTmpDir, { recursive: true, force: true }); } catch {}
  }
});

test("disabled image helper never creates scratch files or calls the gateway", async () => {
  const vision = new Vision({ selectModel: () => null });
  expect(await vision.read("offline", "AA==", "image/png")).toBe("");
});

const saver = loadZenithConfig(`${import.meta.dir}/../zenith-config.example.json`);
const paid = "other/premium";
test("an unspecified child prefers free routes and blocks unauthorized paid models", () => {
  const blockedPolicy = {...saver, routingProfile: "balanced", providers: ["openai"],
    paidActions: [], paidModels: ["openai/gpt-5"]};
  const call = {tool: "subagent", input: {agent: "verifier"}};
  expect(routeChild(call, blockedPolicy)).toContain("blocked");

  const mixedPolicy = {...saver, routingProfile: "balanced", providers: ["opencode", "openai"],
    paidActions: ["subagent"], paidModels: ["openai/gpt-5"]};
  const freeFirst = {tool: "subagent", input: {agent: "verifier"}};
  expect(routeChild(freeFirst, mixedPolicy)).toBeNull();
  expect(freeFirst.input.model).not.toBe("openai/gpt-5");

  call.input.model = mixedPolicy.paidModels[0];
  expect(routeChild(call, mixedPolicy)).toBeNull();
});
test("local-only routing cannot escape to a public free model", () => {
  const local = {...saver, providers: ["local"], localModels: ["local/model"]};
  for (const action of ["fallback", "subagent", "background"]) {
    expect(allowed("opencode/a-free", action, local)).toBe(false);
    expect(allowed("openrouter/x:free", action, local)).toBe(false);
  }
  expect(allowed("openrouter/x:free", "fallback", saver)).toBe(true);
  expect(allowed("openrouter/x:free", "background", saver)).toBe(false);
});
test("an environment override cannot authorize a background reviewer", () => {
  const old = process.env.VERIFY_REVIEWER;
  try {
    process.env.VERIFY_REVIEWER = "omni-code";
    expect(permittedReviewer("omni-code", saver)).toBe(false);
  } finally {
    if (old === undefined) delete process.env.VERIFY_REVIEWER;
    else process.env.VERIFY_REVIEWER = old;
  }
});
test("subscription saver: never auto-upgrade or inherit premium", async () => {
  expect(saver.routingProfile).toBe("subscription-saver");
  const e = { tool: "subagent", input: { model: paid, agent: "verifier" } };
  expect(routeChild(e, saver)).toBeNull();
  expect(e.input.model).toBe("opencode/muse-ember-1.1-free");
  const follow = { tool: "subagent", input: { sessionID: "ses_child", prompt: "continue" } };
  expect(routeChild(follow, saver)).toBeNull();
  expect(follow.input.sessionID).toBe("ses_child");
  expect(follow.input.model).toBe(e.input.model);
  expect(await reviewEnsemble([], saver)).toBeNull();
  expect(allowed("other/fake-free", "fallback", saver)).toBe(false);
  expect(routeChild(e, loadZenithConfig("/missing"))).toContain("blocked");
});

test("paid routes require profile, action, provider and model authorization", () => {
  for (const [routingProfile, actions] of Object.entries({
    "free-only": [], "subscription-saver": [], balanced: ["subagent"],
    "maximum-quality": ["fallback", "subagent"], custom: ["fallback", "subagent"],
  })) {
    const policy = { ...saver, routingProfile, providers: ["other"], paidModels: [paid],
      paidActions: ["subagent", "fallback", "background"] };
    for (const action of policy.paidActions) {
      expect(allowed(paid, action, policy)).toBe(actions.includes(action));
      expect(allowed("other/unknown", action, policy)).toBe(false);
      expect(allowed(paid, action, { ...policy, paidActions: [] })).toBe(false);
    }
  }
});

const text = "a".repeat(500);
const user = { role: "user", content: "next" };
const step = (id, input, value = text, name = "read") => [
  { role: "assistant", content: [{ type: "tool-call", id, name, input }] },
  { role: "tool", content: [{ type: "tool-result", id, name, result: { type: "text", value } }] },
];
const input = { path: "/file", offset: 1, limit: 10 };
test("different ranges, outcomes, versions, directories, edits and ambiguous IDs retain evidence", () => {
  const failed = step("b", input);
  failed[1].content[0].state = { status: "error" };
  for (const later of [step("b", { ...input, offset: 11 }), step("b", input, text+"x"), failed,
    step("b", { ...input, cwd: "/other" }), step("a", input),
    [...step("c", input, "ok", "edit"), ...step("b", input)]]) {
    expect(prune([user, ...step("a", input), user, ...later]).stats.deduped).toBe(0);
  }
  const shell = id => step(id, { command: "git status" }, text+id, "shell");
  expect(prune([user, ...shell("a"), user, ...shell("b")]).stats.deduped).toBe(0);
});

test("net savings and signed reasoning survive across turns; stable cached prefix", () => {
  const msgs = [user, ...step("a", input), user, ...step("b", input), user, ...step("c", { path: "/other" })];
  const signed = { type: "reasoning", text, providerOptions: { signature: "signed" } };
  msgs[1].content.unshift(signed);
  const { messages, stats } = prune(msgs, { keepRecent: 1, chunk: 1 });
  expect(stats.deduped).toBe(1);
  expect(stats.saved).toBe(text.length - messages[2].content[0].result.value.length);
  expect(messages[1].content[0]).toEqual(signed);
  expect(msgs[2].content[0].result.value).toBe(text);
  expect(prune(msgs, { hasCache: true, contextUtilization: .4 }).messages).toBe(msgs);
});

test("budget uses metadata, not guessed provider windows", () => {
  expect(contextBudget([], { providerID: "openai" }).zone).toBe("unknown");
  expect(contextBudget([text], { limit: { context: 100 } }).emergency).toBe(true);
});

test("build progress folding retains middle errors and original history", () => {
  const block = "Building core\n".repeat(500), value = block + "ERROR middle\n" + block;
  const msgs = step("a", {}, value, "shell");
  const result = preprocessToolOutputs(msgs);
  expect(result.saved).toBeGreaterThan(0);
  expect(result.messages[1].content[0].result.value).toContain("ERROR middle");
  expect(msgs[1].content[0].result.value).toBe(value);
  const read = step("b", {}, value);
  expect(preprocessToolOutputs(read).messages).toBe(read);
});

test("observer reports first rewritten system block or message, ignores appends", () => {
  const ev = (system, messages) => ({ sessionID: "observe-1", system, messages });
  const base = ev([{ type: "text", text: "sys" }], step("a", input));
  expect(observeRequest(base)).toBeNull();
  expect(observeRequest(ev(base.system, [...base.messages, ...step("b", input)]))).toBeNull(); // append only
  const rewritten = ev(base.system, [...step("a", input, "changed"), ...step("b", input)]);
  expect(observeRequest(rewritten)?.component).toContain("message[1]");
  observeRequest({ ...base, sessionID: "observe-2" });
  expect(observeRequest({ sessionID: "observe-2", system: [{ type: "text", text: "sys" }, { type: "text", text: "blk" }], messages: [] })?.component).toBe("system[1]");
});

test("snapshots detect tool arguments, output, and schemas without raw text", () => {
  const a = snapshot({ messages: step("a", input) });
  record("s", a);
  expect(takePrevious("s")).toEqual(a);
  expect(takePrevious("s")).toBeUndefined();
  expect(JSON.stringify(a)).not.toContain(text);
  for (const messages of [step("a", input, "new"), step("a", { ...input, limit: 1 })])
    expect(diffSnapshots(a, snapshot({ messages })).changed).toBe(true);
  expect(diffSnapshots(a, a).changed).toBe(false);
});

test("omniroute models are free by default unless listed in nonFreeModels", () => {
  const policy = {
    version: 1, routingProfile: "subscription-saver",
    providers: ["opencode", "omniroute"], localModels: [],
    nonFreeModels: ["omniroute/openai/gpt-6.3-astra", "omniroute/antigravity/claude-opus-4-6-thinking"],
    paidModels: [], paidActions: [],
  };
  for (const action of ["fallback", "subagent", "background"]) {
    expect(allowed("omniroute/omni-quick", action, policy)).toBe(true);
    expect(allowed("omniroute/any-future-model", action, policy)).toBe(true);
    expect(allowed("omniroute/openai/gpt-6.3-astra", action, policy)).toBe(false);
    expect(allowed("omniroute/antigravity/claude-opus-4-6-thinking", action, policy)).toBe(false);
  }
  const withoutProvider = { ...policy, providers: ["opencode"] };
  expect(allowed("omniroute/omni-quick", "fallback", withoutProvider)).toBe(false);
});
