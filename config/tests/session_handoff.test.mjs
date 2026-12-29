import { test, expect } from "bun:test";
import { SessionHandoffCoordinator } from "../plugins/context-engine/session-handoff.mjs";
import { buildHandoffV2 } from "../plugins/context-engine/handoff.mjs";

const input = { sourceSessionID:"ses_original", workDir:process.cwd(), turn:"u1",
  handoffPath:"/test/session.yaml", yaml:"timestamp: today\nlast_user_goal: fix tests\n" };

test("same turn survives concurrency, timestamp changes and reload without duplicate IDs", async () => {
  const calls = [];
  const api = {session:{
    get:async () => ({location:{directory:input.workDir}}),
    create:async x => {calls.push(x);return {data:x}},
    synthetic:async x => calls.push(x)
  }};
  const c = new SessionHandoffCoordinator(api);
  const [a,b] = await Promise.all([c.create(input),c.create(input)]);
  expect(a).toEqual(b);
  expect(a.link).toMatch(/^opencode:\/\/session\/ses_[a-f0-9]{25}$/);
  expect(calls.length).toBe(2);
  await c.onIdle(input.sourceSessionID);
  await c.onIdle(input.sourceSessionID);
  expect(calls.length).toBe(3);
  const next = new SessionHandoffCoordinator(api);
  await next.create({...input,yaml:input.yaml.replace("today","tomorrow")});
  await next.onIdle(input.sourceSessionID);
  expect(calls.slice(3).map(x=>x.id)).toEqual(calls.slice(0,3).map(x=>x.id));
  expect(new Set(calls.map(x=>x.id)).size).toBe(3);
  expect((await c.create({...input,turn:"u2"})).link).not.toBe(a.link);
});

test("children, missing APIs and failed writes never advertise a target", async () => {
  let count = 0;
  const session = {get:async()=>({parentID:"ses_parent"}),create:async x=>{count++;return x},
    synthetic:async()=>{throw Error("offline")}};
  expect(await new SessionHandoffCoordinator({session}).create(input)).toBeNull();
  expect(count).toBe(0);
  session.get = async()=>({location:{directory:input.workDir}});
  expect(await new SessionHandoffCoordinator({session}).create(input)).toBeNull();
  expect(count).toBe(1);
  expect(await new SessionHandoffCoordinator({}).create(input)).toBeNull();
});

test("background results do not replace the task", () => {
  const yaml = buildHandoffV2([{role:"user",text:"fix tests"},{role:"user",text:"<background-result>done</background-result>"}]);
  expect(yaml).toContain('last_user_goal: "fix tests"');
});
