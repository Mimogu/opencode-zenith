import { test, expect } from "bun:test";
import { SessionHandoffCoordinator } from "../plugins/context-engine/session-handoff.mjs";
import { buildHandoffV2 } from "../plugins/context-engine/handoff.mjs";

const input = { sourceSessionID:"ses_original", workDir:process.cwd(), turn:"u1",
  handoffPath:"/test/session.yaml", yaml:"timestamp: today\nlast_user_goal: fix tests\n" };

const source = {location:{directory:input.workDir}};
const getSource = async ({sessionID}) => sessionID === input.sourceSessionID ? source : null;

test("lost create response and reload reuse one session and one link", async () => {
  let target, creates = 0;
  const session = {
    get: async q => {
      const existing = await getSource(q) ?? target;
      if (!existing) throw Object.assign(Error("Session not found"), {name:"SessionNotFoundError"});
      return existing;
    },
    create: async x => { creates++; target = x; throw Error("response lost"); },
    synthetic: async () => {},
  };
  const run = () => new SessionHandoffCoordinator({session}).create(input);
  const [a,b] = await Promise.all([run(), run()]);
  const again = await run();
  expect(creates).toBe(1);
  expect(a.link).toBe(`opencode://session/${target.id}`);
  expect(b.link).toBe(a.link);
  expect(again.link).toBe(a.link);
});

test("same turn survives concurrency, timestamp changes and reload without duplicate IDs", async () => {
  const calls = [];
  const api = {session:{
    get:async q => await getSource(q) ?? calls.find(x=>x.id===q.sessionID) ?? null,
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
  expect(calls.slice(3).map(x=>x.id)).toEqual(calls.slice(1,3).map(x=>x.id));
  expect(new Set(calls.map(x=>x.id)).size).toBe(3);
  expect((await c.create({...input,turn:"u2"})).link).not.toBe(a.link);
});

test("children, missing APIs and failed writes never advertise a target", async () => {
  let count = 0;
  const session = {get:async()=>({parentID:"ses_parent"}),create:async x=>{count++;return x},
    synthetic:async()=>{throw Error("offline")}};
  expect(await new SessionHandoffCoordinator({session}).create(input)).toBeNull();
  expect(count).toBe(0);
  session.get = getSource;
  expect(await new SessionHandoffCoordinator({session}).create(input)).toBeNull();
  expect(count).toBe(1);
  expect(await new SessionHandoffCoordinator({}).create(input)).toBeNull();
});

test("failed delivery is not cached; concurrent retries share one target and notice", async () => {
  let online = false, attempts = 0;
  const writes = [];
  const c = new SessionHandoffCoordinator({session:{
    get: async q => {
      if (q.sessionID !== input.sourceSessionID) return null;
      attempts++;
      if (!online) throw Error("offline");
      return {location:{directory:input.workDir}};
    },
    create: async x => x,
    synthetic: async x => writes.push(x),
  }});
  expect(await c.create(input)).toBeNull();
  expect(attempts).toBe(2);
  await c.onIdle(input.sourceSessionID);
  expect(writes).toHaveLength(0);
  online = true;
  const [a,b] = await Promise.all([c.create(input), c.create(input)]);
  expect(a.link).toBe(b.link);
  expect(attempts).toBe(3);
  await c.onIdle(input.sourceSessionID);
  expect(writes.map(x => x.resume)).toEqual([false,false]);
});

test("a failed snapshot write retries the same message without recreating the session", async () => {
  let created = 0;
  const writes = [];
  const c = new SessionHandoffCoordinator({session:{
    get: getSource,
    create: async x => { created++; return x; },
    synthetic: async x => {
      writes.push(x);
      if (writes.length === 1) throw Error("response lost");
    },
  }});
  expect((await c.create(input)).link).toContain("opencode://session/");
  expect(created).toBe(1);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});

test("cancellations and explicit refusals never trigger automatic retries", async () => {
  for (const error of [{name:"AbortError"}, {status:403}, {statusCode:429}]) {
    let attempts = 0;
    const c = new SessionHandoffCoordinator({session:{
      get: async () => { attempts++; throw error; },
      create: async x => x,
      synthetic: async () => {},
    }});
    expect(await c.create(input)).toBeNull();
    expect(attempts).toBe(1);
  }
});

test("an API error result cannot advertise an unseeded target", async () => {
  let writes = 0;
  const c = new SessionHandoffCoordinator({session:{
    get: getSource,
    create: async x => x,
    synthetic: async () => { writes++; return {error:{status:403}}; },
  }});
  expect(await c.create(input)).toBeNull();
  await c.onIdle(input.sourceSessionID);
  expect(writes).toBe(1);
});

test("background results do not replace the task", () => {
  const yaml = buildHandoffV2([{role:"user",text:"fix tests"},{role:"user",text:"<background-result>done</background-result>"}]);
  expect(yaml).toContain('last_user_goal: "fix tests"');
});
