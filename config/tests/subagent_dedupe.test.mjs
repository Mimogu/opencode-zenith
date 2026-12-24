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
    { routingPolicy: { version: 1, routingProfile: "free-only", providers: ["opencode"], localModels: [] } });
  hook(sub("s4", "Look at /tmp/a.png"));
  const out = hook(sub("s4", "Look at /tmp/a.png"));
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
