import { test, expect, afterEach } from "bun:test";
import { chooseGo } from "../lib/balanced.mjs";
import { allowed } from "../lib/zenith-config.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tempDirs = [];
afterEach(() => {
  while (tempDirs.length) {
    const d = tempDirs.pop();
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

const now = 1000000;
const model = "opencode-go/hy4-flash";
const cfg = {version:1, providers:["omniroute","opencode"], routingProfile:"balanced",
  paidActions:[], paidModels:[], localModels:[], goModels:[model], goBalanceOff:true};
const state = {checked:now, models:[model], meters:["rolling","weekly","monthly"].map(
  name=>({name, percent:20, limited:false, resetsAt:now+300000}))};

test("trusted gateway except explicit paid models, including variants",()=>{
  const id="omniroute/auto/example";
  expect(allowed(id,"background",cfg)).toBe(true);
  const policy={...cfg, routingProfile:"custom", paidActions:["background"],paidModels:[id], nonFreeModels:[id]};
  expect(allowed(id+"#high","background",policy)).toBe(false);
});

test("fresh verified Go only; return to free on exhaustion, disconnection, stale or uncertain state",()=>{
  expect(chooseGo(cfg,state,{},now)).toBe(model);
  for(const patch of [{models:[]},{checked:0},{meters:[]},{meters:[...state.meters.slice(1),state.meters[1]]}]){
    expect(chooseGo(cfg,{...state,...patch},{},now)).toBeNull();
  }
  for(const patch of [{percent:96},{limited:true},{resetsAt:now-1},{percent:NaN}]){
    const meters=state.meters.map(m=>m.name==="weekly"?{...m,...patch}:m);
    expect(chooseGo(cfg,{...state,meters},{},now)).toBeNull();
  }
  for (const patch of [{routingProfile:"free-only"},{goBalanceOff:false},{nonFreeModels:[model]},{goModels:["openai/test"]}])
    expect(chooseGo({...cfg,...patch},state,{},now)).toBeNull();
  expect(chooseGo(cfg,state,{[model]:{cooldown_until:2000}},now)).toBeNull();
});

test("conserve when ahead of pace and restore normal choices after reset",()=>{
  const other="opencode-go/muse-ember-1.1";
  const policy={...cfg,goModels:[other,model],goEconomy:[model]};
  const pick=percent=>chooseGo(policy,{...state,models:[model,other],
    meters:state.meters.map(m=>m.name==="weekly"?{...m,percent,resetsAt:now+6*86400000}:m)}, {}, now);
  expect(pick(45)).toBe(model);
  expect(pick(87)).toBeNull();
  expect(pick(0)).toBe(other);
  expect(allowed(model,"background",{...cfg,providers:["opencode-go"],localModels:[model]})).toBe(false);
});

test("only a matching workspace and opt-in agent use Go; quota falls back to free",async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"balanced-"));
  tempDirs.push(dir);
  const prevConfigDir = process.env.OPENCODE_CONFIG_DIR;
  process.env.OPENCODE_CONFIG_DIR = dir;
  let cleanup;
  try {
    for(const folder of ["plugins/auto-failover","plugins/context-engine","lib","state"])
      fs.mkdirSync(path.join(dir,folder),{recursive:true});
    for(const file of ["oclib.py","plugins/auto-failover/index.js","plugins/context-engine/strong-model.mjs",
      "plugins/context-engine/media.mjs","plugins/context-engine/nudge-gate.mjs","lib/zenith-config.mjs","lib/provider-limits.mjs","lib/balanced.mjs"])
      fs.copyFileSync(path.join(import.meta.dir,"..",file),path.join(dir,file));
    const write=(name,value)=>fs.writeFileSync(path.join(dir,name),JSON.stringify(value));
    write("opencode.json",{model:"opencode/free-free"});
    write("zenith-config.json",cfg);
    write("ladders.json",{categories:{build:["opencode/free-free","omniroute/backup"]}});
    const clock=Date.now();
    const active={...state,workspace:"trusted",checked:clock,
      meters:state.meters.map(m=>({...m,resetsAt:clock+3600000}))};
    write("state/subscription.json",active);
    fs.writeFileSync(path.join(dir,"state/go-workspace.sha256"),"trusted");
    const plugin=(await import(path.join(dir,"plugins/auto-failover/index.js"))).default;
    const hooks={}, queued=[];
    cleanup = await plugin.setup({session:{hook:(name,f)=>hooks[name]=f,switchModel:async e=>{queued.push(e.model);}}});
    const resolve=async(agent="balanced",kind="primary",id="free-free")=>{
      const e={agent,kind,sessionID:"simulation",model:{providerID:"opencode",id}}, before=queued.length;
      await hooks["experimental.model.resolve"](e);
      return e.model.providerID === "opencode" && queued.length > before ? queued.at(-1).providerID : e.model.providerID;
    };
    expect(await resolve("build")).toBe("opencode");
    expect(await resolve("balanced","title")).toBe("opencode");
    expect(await resolve("balanced","primary","manual-free")).toBe("opencode");
    expect(await resolve()).toBe("opencode-go");
    write("state/subscription.json",{...active,workspace:"other"});
    expect(await resolve()).toBe("opencode");
    write("state/subscription.json",active);
    await hooks.retry({sessionID:"simulation",agent:"balanced",attempt:1,model,
      error:{status:429,type:"provider.quota",message:"quota exhausted"},decision:{}});
    expect(queued.at(-1)).toEqual({providerID:"opencode",id:"free-free"});
    expect(await resolve()).toBe("opencode");
    write("zenith-config.json",{...cfg,nonFreeModels:["omniroute/blocked"]});
    const vision=async()=>{
      const e={sessionID:"simulation",agent:"vision",kind:"primary",model:{providerID:"omniroute",id:"blocked"}};
      await hooks["experimental.model.resolve"](e);
      return queued.at(-1).providerID;
    };
    write(".cooldown_state.json",{"opencode/free-free":{cooldown_until:1e11},"omniroute/backup":{cooldown_until:1e11}});
    expect(await vision()).toBe("opencode");
    write("zenith-config.json",{...cfg,providers:[]});
    expect(await vision()).toBe("zenith-blocked");
  } finally {
    if (typeof cleanup === "function") cleanup();
    if (prevConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
    else process.env.OPENCODE_CONFIG_DIR = prevConfigDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
