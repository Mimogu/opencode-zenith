// bun test tests/subagent_dedupe.test.mjs: a repeated identical subagent request with nothing changed is held.
import { test, expect } from "bun:test";
import gate, { decide } from "../plugins/subagent-dedupe/index.js";

const sub = (sid, prompt, agent = "vision") => ({ tool: "subagent", sessionID: sid, input: { agent, prompt, description: "Inspect slides" } });

test("the 2026-11-18 slides loop: the same vision request again with nothing changed is held", () => {
  expect(decide(sub("s1", "Inspect the 3 slide images for layout defects"))).toBeNull();
  expect(decide(sub("s1", "Inspect the 3 slide images  for layout defects"))).toContain("Not started again");
  expect(decide(sub("s1", "Inspect the 3 slide images for layout defects"))).toContain("Not started again");
});

test("a re-check after an edit or a shell command runs; a different request or session runs", () => {
  expect(decide(sub("s2", "Check the deck"))).toBeNull();
  decide({ tool: "edit", sessionID: "s2", input: { path: "/x/deck.js" } });
  expect(decide(sub("s2", "Check the deck"))).toBeNull();
  expect(decide(sub("s2", "Check the deck"))).not.toBeNull();
  decide({ tool: "shell", sessionID: "s2", input: { command: "node build.js" } });
  expect(decide(sub("s2", "Check the deck"))).toBeNull();
  expect(decide(sub("s2", "Check the title slide only"))).toBeNull();
  expect(decide(sub("s3", "Check the deck"))).toBeNull();
  expect(decide(sub("s2", "Check the deck", "explorer"))).toBeNull();
});

test("the hook turns a held call into an execute note", async () => {
  let hook;
  await gate.setup({ tool: { hook: (n, fn) => { if (n === "execute.before") hook = fn; } } },
    { routingPolicy: { version: 1, routingProfile: "free-only", providers: [], localModels: ["local/test"] } });
  const request = () => sub("s4", "Check the deck", "explorer");
  expect(hook(request()).tool).toBe("subagent");
  const out = hook(request());
  expect(out.tool).toBe("execute");
  expect(out.input.code).toContain("Not started again");
});

test("review 2026-11-18: same long preamble but a different image or file runs; a failed call can be retried", async () => {
  const { settle } = await import("../plugins/subagent-dedupe/index.js");
  const pre = "You are checking slides. ".repeat(40);
  expect(decide(sub("s5", `${pre} Look at slide-1.jpg`))).toBeNull();
  expect(decide(sub("s5", `${pre} Look at slide-2.jpg`))).toBeNull();
  const call = { ...sub("s5", "Summarise the report"), id: "c1" };
  expect(decide(call)).toBeNull();
  settle({ sessionID: "s5", id: "c1", error: "subagent crashed" });
  expect(decide({ ...sub("s5", "Summarise the report"), id: "c2" })).toBeNull();
  expect(decide({ ...sub("s5", "Summarise the report"), id: "c3" })).not.toBeNull();
});

test("hashline_edit & apply_patch reset dedupe; circular/BigInt inputs and null cfg do not throw", async () => {
  const { routeChild } = await import("../plugins/subagent-dedupe/index.js");
  // hashline_edit and apply_patch count as changes
  expect(decide(sub("s6", "Review auth.js"))).toBeNull();
  decide({ tool: "hashline_edit", sessionID: "s6", input: { file_path: "/x/auth.js" } });
  expect(decide(sub("s6", "Review auth.js"))).toBeNull();
  expect(decide(sub("s6", "Review auth.js"))).not.toBeNull();
  decide({ tool: "apply_patch", sessionID: "s6", input: { patchText: "*** Update File: /x/auth.js" } });
  expect(decide(sub("s6", "Review auth.js"))).toBeNull();

  // Circular object + BigInt in input never throw
  const circ = { agent: "vision", prompt: "Inspect circular", count: 42n };
  circ.self = circ;
  expect(decide({ tool: "subagent", sessionID: "s7", input: circ })).toBeNull();
  expect(decide({ tool: "subagent", sessionID: "s7", input: circ })).toContain("Not started again");

  // routeChild with null cfg does not throw
  expect(() => routeChild({ tool: "subagent", input: { agent: "explorer", prompt: "hi" } }, null)).not.toThrow();
});

test("Code Mode execute mutations reset dedupe, settle refunds status:error, and routeChild maps thermo-review/comment-sicko/quick to proper categories", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { settle, routeChild } = await import("../plugins/subagent-dedupe/index.js");

  // 1. Mutating Code Mode execute resets dedupe, while read-only Code Mode execute does NOT
  expect(decide(sub("s8", "Audit plugins"))).toBeNull();
  decide({ tool: "execute", sessionID: "s8", input: { code: `return await tools["hashline_read"]({ file_path: "a.js" });` } });
  expect(decide(sub("s8", "Audit plugins"))).toContain("Not started again");
  decide({ tool: "execute", sessionID: "s8", input: { code: `await tools["hashline_edit"]({ file_path: "a.js", edits: [] });` } });
  expect(decide(sub("s8", "Audit plugins"))).toBeNull();

  // 2. settle refunds OpenCode v2 status === "error" or content starting with "Error:"
  expect(decide({ ...sub("s9", "Run check"), id: "err_call_1" })).toBeNull();
  settle({ sessionID: "s9", id: "err_call_1", status: "completed", result: { content: [{ type: "text", text: "Error: subagent timed out" }] } });
  expect(decide({ ...sub("s9", "Run check"), id: "err_call_2" })).toBeNull();

  // 3. routeChild maps thermo-review, thermo-quality-review, comment-sicko to review ladder (not build)
  const tmpCfg = fs.mkdtempSync(path.join(os.tmpdir(), "dedupe-ladder-"));
  const prevCfg = process.env.OPENCODE_CONFIG_DIR;
  process.env.OPENCODE_CONFIG_DIR = tmpCfg;
  try {
    fs.writeFileSync(
      path.join(tmpCfg, "ladders.json"),
      JSON.stringify({
        categories: {
          build: ["omniroute/build-only-free"],
          review: ["omniroute/review-only-free"],
          plan: ["omniroute/plan-only-free"],
          quick: ["omniroute/quick-only-free"],
        },
      })
    );
    const policy = {
      version: 1,
      routingProfile: "free-only",
      providers: ["omniroute"],
      localModels: [],
      nonFreeModels: [],
      excludedModels: ["opencode/muse-ember-1.1-free"],
    };
    for (const reviewAgent of ["thermo-review", "thermo-quality-review", "comment-sicko", "reviewer"]) {
      const ev = { tool: "subagent", input: { agent: reviewAgent, prompt: "audit diff" } };
      expect(routeChild(ev, policy)).toBeNull();
      expect(ev.input.model).toBe("omniroute/review-only-free");
    }
    const planEv = { tool: "subagent", input: { agent: "plan", prompt: "design" } };
    expect(routeChild(planEv, policy)).toBeNull();
    expect(planEv.input.model).toBe("omniroute/plan-only-free");
  } finally {
    if (prevCfg === undefined) delete process.env.OPENCODE_CONFIG_DIR;
    else process.env.OPENCODE_CONFIG_DIR = prevCfg;
    fs.rmSync(tmpCfg, { recursive: true, force: true });
  }
});
