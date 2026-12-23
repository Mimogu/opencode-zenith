// bun test tests/vision.test.mjs: image transcripts (plugins/context-engine/vision.mjs) with a fake `see`.
import { test, expect } from "bun:test";
import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { Vision } from "../plugins/context-engine/vision.mjs";
import { lastUserText } from "../plugins/context-engine/router.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vision-test-"));
const counter = path.join(tmp, "calls");
const fake = path.join(tmp, "see");
fs.writeFileSync(fake, `#!/bin/sh\necho x >> "${counter}"\n[ -f "${tmp}/fail" ] && { echo boom >&2; exit 1; }\necho "TRANSCRIPT of $(basename "$1")"\n`, { mode: 0o755 });

const img = (data, filename = "shot.png") => ({ type: "media", media: { source: { type: "base64", data, mediaType: "image/png" } }, filename });
const calls = () => (fs.existsSync(counter) ? fs.readFileSync(counter, "utf-8").trim().split("\n").length : 0);
const mk = () => new Vision({ seeBin: fake, cachePath: path.join(tmp, "cache.json"), scratch: path.join(tmp, "scratch") });

test("adds a transcript after each user image, keeps the image, caches by content", async () => {
  const v = mk();
  const msgs = [{ role: "user", content: [{ type: "text", text: "what is this" }, img("aGVsbG8=")] }, { role: "assistant", content: [img("aGVsbG8=")] }];
  const out = await v.annotate(msgs);
  expect(out[0].content.length).toBe(3);
  expect(out[0].content[1].type).toBe("media");
  expect(out[0].content[2].text).toStartWith('<image_transcript file="shot.png">');
  expect(out[0].content[2].text).toContain("TRANSCRIPT of");
  expect(out[1]).toBe(msgs[1]); // assistant images untouched
  const again = await mk().annotate(msgs); // new instance: disk cache, no second call
  expect(calls()).toBe(1);
  expect(again[0].content[2].text).toBe(out[0].content[2].text);
});

test("transcripts never count as the user's words for routing", async () => {
  const out = await mk().annotate([{ role: "user", id: "m1", content: [{ type: "text", text: "fix this" }, img("aGVsbG8=")] }]);
  expect(lastUserText(out).text).toBe("fix this");
});

test("image-only message is annotated; #noimgread opts out; no images = same array", async () => {
  const v = mk();
  const only = await v.annotate([{ role: "user", content: [img("b25seQ==")] }]);
  expect(only[0].content[1].text).toContain("<image_transcript");
  const opted = [{ role: "user", content: [{ type: "text", text: "#noimgread look" }, img("b3B0")] }];
  expect(await v.annotate(opted)).toBe(opted);
  const none = [{ role: "user", content: [{ type: "text", text: "hi" }] }];
  expect(await v.annotate(none)).toBe(none);
});

test("a failing see leaves the message unchanged and is retried later", async () => {
  fs.writeFileSync(path.join(tmp, "fail"), "");
  const v = mk();
  const msgs = [{ role: "user", content: [img("ZmFpbA==")] }];
  const before = calls();
  expect((await v.annotate(msgs))[0].content.length).toBe(1);
  fs.rmSync(path.join(tmp, "fail"));
  expect((await v.annotate(msgs))[0].content.length).toBe(2);
  expect(calls()).toBe(before + 2);
});

// ---- zenith-config nonFreeModels (full omniroute/... ids) ----
// OmniRoute is trusted unless a full id is listed; a listed model must never be
// selected or called, whatever form selectModel()/--model uses for it.

const SEE = new URL("../bin/see", import.meta.url).pathname;
const BLOCKED = "omniroute/agy/claude-sonnet-4-6";

// Per-test fake `see` recording its argv, with its own cache (no cross-test hits).
function mk2(tag, { selectModel, nonFree, nonFreeModels } = {}) {
  const dir = path.join(tmp, tag);
  fs.mkdirSync(dir, { recursive: true });
  const counter = path.join(dir, "calls");
  const fake = path.join(dir, "see");
  fs.writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${counter}"\necho "TRANSCRIPT ${tag}"\n`, { mode: 0o755 });
  let configPath;
  if (nonFree) {
    configPath = path.join(dir, "zenith-config.json");
    fs.writeFileSync(configPath, JSON.stringify({
      version: 1, routingProfile: "subscription-saver",
      providers: ["opencode", "omniroute", "openrouter"],
      localModels: [], nonFreeModels: nonFree, paidModels: [], paidActions: [],
    }));
  }
  const vision = new Vision({
    seeBin: fake, cachePath: path.join(dir, "cache.json"), scratch: path.join(dir, "scratch"),
    selectModel, configPath, nonFreeModels,
  });
  return {
    vision, dir,
    args: () => (fs.existsSync(counter) ? fs.readFileSync(counter, "utf-8") : ""),
    msgs: () => [{ role: "user", content: [img(Buffer.from(tag).toString("base64"))] }],
  };
}

test("vision.mjs: nonFreeModels full id blocks gateway and full forms, no see call", async () => {
  for (const [tag, model] of [
    ["blk-gateway", "agy/claude-sonnet-4-6"],
    ["blk-full", BLOCKED],
    ["blk-variant", `${BLOCKED}#high`],
  ]) {
    const h = mk2(tag, { nonFree: [BLOCKED], selectModel: () => model });
    const out = await h.vision.annotate(h.msgs());
    expect(out[0].content.length).toBe(1); // unchanged: no transcript
    expect(h.args()).toBe(""); // see never spawned
  }
  // slashless gateway id: omni-code is listed as omniroute/omni-code
  const h = mk2("blk-omnicode", { nonFree: ["omniroute/omni-code"], selectModel: () => "omni-code" });
  expect((await h.vision.annotate(h.msgs()))[0].content.length).toBe(1);
  expect(h.args()).toBe("");
  // injected list (no config file) blocks the same way
  const inj = mk2("blk-injected", { nonFreeModels: ["omniroute/agy/x"], selectModel: () => "agy/x" });
  expect((await inj.vision.annotate(inj.msgs()))[0].content.length).toBe(1);
  expect(inj.args()).toBe("");
});

test("vision.mjs: unlisted OmniRoute models stay trusted (default trust)", async () => {
  for (const [tag, model, wantArg] of [
    ["ok-full", "omniroute/agy/claude-opus-4-6-thinking", "agy/claude-opus-4-6-thinking"],
    ["ok-gateway", "agy/gemini-3.8-flash-tiered", "agy/gemini-3.8-flash-tiered"],
    ["ok-omnicode", "omni-code", "omni-code"],
  ]) {
    const h = mk2(tag, { nonFree: [BLOCKED, "omniroute/omni-code-x"], selectModel: () => model });
    const out = await h.vision.annotate(h.msgs());
    expect(out[0].content.length).toBe(2);
    expect(out[0].content[1].text).toContain(`TRANSCRIPT ${tag}`);
    expect(h.args()).toContain("\n--model\n");
    expect(h.args()).toContain(`\n${wantArg}\n`);
    expect(h.args()).not.toContain("omniroute/"); // gateway id on the wire
  }
});

test("vision.mjs: no selectModel still calls see without --model (see enforces policy)", async () => {
  const h = mk2("ok-noselect", { nonFree: [BLOCKED] });
  const out = await h.vision.annotate(h.msgs());
  expect(out[0].content.length).toBe(2);
  expect(h.args()).not.toContain("--model");
});

// ---- bin/see (python), offline: gateway/ask stubbed inside the snippet ----
const hasSeePolicy = fs.existsSync(SEE) && (fs.readFileSync(SEE, "utf-8").includes("vision_allowed") || fs.readFileSync(SEE, "utf-8").includes("non_free_models"));
const seeTest = test.if(hasSeePolicy);

function pyCfg(tag, nonFree, ranking) {
  const dir = path.join(tmp, tag);
  fs.mkdirSync(path.join(dir, "state"), { recursive: true });
  fs.writeFileSync(path.join(dir, "zenith-config.json"), JSON.stringify({
    version: 1, routingProfile: "subscription-saver",
    providers: ["opencode", "omniroute", "openrouter"],
    localModels: [], nonFreeModels: nonFree, paidModels: [], paidActions: [],
  }));
  if (ranking) fs.writeFileSync(path.join(dir, "state/vision-models.json"), JSON.stringify(ranking));
  return dir;
}

function runSeePy(tag, code, dir) {
  const script = path.join(dir, `snippet-${tag}.py`);
  fs.writeFileSync(script, code);
  const res = spawnSync("python3", [script], {
    encoding: "utf-8",
    env: { ...process.env, OPENCODE_CONFIG_DIR: dir, OMNIROUTE_API_KEY: "test-key", SEE_PATH: SEE },
  });
  if (res.status !== 0) throw new Error(`see snippet ${tag} failed (${res.status}): ${res.stderr}`);
  return res.stdout;
}

const PY_LOAD = `
import importlib.machinery, importlib.util, json, os, sys
loader = importlib.machinery.SourceFileLoader("see_mod", os.environ["SEE_PATH"])
spec = importlib.util.spec_from_loader("see_mod", loader)
see = importlib.util.module_from_spec(spec); loader.exec_module(see)
see.subprocess.Popen = lambda *a, **k: None  # never spawn a real background calibration
`;

const run = (score) => [{ score, latency: 1.0, at: 1 }];

seeTest("see: calibration candidates and ranked selection exclude nonFreeModels", () => {
  const dir = pyCfg("py-candidates", ["omniroute/agy/blocked", "omniroute/omni-code"], {
    models: {
      "agy/blocked": { runs: run(1.0) },
      "agy/ok": { runs: run(0.9) },
      "omni-code": { runs: run(1.0) },
    },
    at: Math.floor(Date.now() / 1000),
  });
  const out = runSeePy("candidates", PY_LOAD + `
see.gateway_models = lambda k: ["agy/blocked", "agy/ok", "omni-code", "auto/best-vision", "auto/other", "textonly/x"]
see.models_dev = lambda: {"blocked": True, "ok": True, "omni-code": True, "best-vision": True, "x": False}
print(json.dumps({"candidates": [m for m, _ in see.candidates("k")], "order": see.model_order("k")}))
`, dir);
  const j = JSON.parse(out.trim().split("\n").pop());
  expect(j.candidates).not.toContain("agy/blocked");
  expect(j.candidates).not.toContain("omni-code");
  expect(j.candidates).toContain("agy/ok");
  expect(j.candidates).toContain("auto/best-vision");
  expect(j.order).toEqual(["agy/ok"]); // blocked top scorers dropped from selection
});

seeTest("see: fallback selection never returns a nonFree auto/best-vision", () => {
  const dir = pyCfg("py-fallback", ["omniroute/agy/blocked", "omniroute/auto/best-vision"], {
    models: {}, at: Math.floor(Date.now() / 1000),
  });
  const out = runSeePy("fallback", PY_LOAD + `
see.gateway_models = lambda k: ["agy/blocked", "agy/ok"]
see.models_dev = lambda: {"blocked": True, "ok": True}
j1 = see.model_order("k")  # fallback pool, minus blocked
see.gateway_models = lambda k: ["agy/blocked"]
see.models_dev = lambda: {"blocked": True}
j2 = see.model_order("k")  # nothing permitted left: empty, not the blocked router
print(json.dumps({"j1": j1, "j2": j2}))
`, dir);
  const j = JSON.parse(out.trim().split("\n").pop());
  expect(j.j1).toEqual(["agy/ok"]);
  expect(j.j2).toEqual([]);
});

seeTest("see: ask() refuses nonFree models (gateway and full forms) without any HTTP call", () => {
  const dir = pyCfg("py-ask", ["omniroute/agy/blocked", "omniroute/omni-code"], null);
  const out = runSeePy("ask", PY_LOAD + `
calls = []
class Resp:
    def __enter__(self): return self
    def __exit__(self, *a): return False
    def read(self, n=-1): return json.dumps({"choices": [{"message": {"content": "hi"}}]}).encode()
def fake_urlopen(req, timeout=None):
    calls.append(json.loads(req.data.decode())); return Resp()
see.urllib.request.urlopen = fake_urlopen
results = {}
for name, model in [("blocked_full", "omniroute/agy/blocked"), ("blocked_gw", "agy/blocked"), ("blocked_slashless", "omni-code")]:
    try:
        see.ask(model, "k", "AA==", "q", 5); results[name] = "CALLED"
    except RuntimeError as e:
        results[name] = str(e)
results["http_calls_after_blocked"] = len(calls)
results["allowed_full"] = see.ask("omniroute/agy/ok", "k", "AA==", "q", 5)
results["allowed_gw_model"] = calls[-1]["model"]  # full id normalized to the gateway id
results["allowed_plain"] = see.ask("agy/ok2", "k", "AA==", "q", 5)
print(json.dumps(results))
`, dir);
  const j = JSON.parse(out.trim().split("\n").pop());
  expect(j.blocked_full).toContain("nonFreeModels");
  expect(j.blocked_gw).toContain("nonFreeModels");
  expect(j.blocked_slashless).toContain("nonFreeModels");
  expect(j.http_calls_after_blocked).toBe(0);
  expect(j.allowed_full).toBe("hi");
  expect(j.allowed_gw_model).toBe("agy/ok");
  expect(j.allowed_plain).toBe("hi");
});

seeTest("see: first_answer never calls a blocked model, explicit or ranked", () => {
  const dir = pyCfg("py-first", ["omniroute/agy/blocked"], {
    models: { "agy/blocked": { runs: run(1.0) }, "agy/ok": { runs: run(0.9) } },
    at: Math.floor(Date.now() / 1000),
  });
  const out = runSeePy("first", PY_LOAD + `
from types import SimpleNamespace
asked = []
def fake_ask(m, key, b64, prompt, timeout, max_tokens=1200):
    asked.append(m); return ("answer", m, 0.1)
see.ask = fake_ask
res = {}
try:
    see.first_answer(SimpleNamespace(model="omniroute/agy/blocked", timeout=1), "k", "AA==", "q")
    res["explicit"] = "CALLED"
except SystemExit as e:
    res["explicit"] = str(e)
res["asked_after_explicit"] = list(asked)
out, m, _ = see.first_answer(SimpleNamespace(model=None, timeout=1), "k", "AA==", "q")
res["ranked_model"] = m; res["asked"] = list(asked)
print(json.dumps(res))
`, dir);
  const j = JSON.parse(out.trim().split("\n").pop());
  expect(j.explicit).toContain("blocked by zenith-config nonFreeModels");
  expect(j.asked_after_explicit).toEqual([]);
  expect(j.ranked_model).toBe("agy/ok");
  expect(j.asked).toEqual(["agy/ok"]);
});

seeTest("see: calibrate asks only permitted models and prunes blocked ones from the ranking", () => {
  const dir = pyCfg("py-calibrate", ["omniroute/agy/blocked"], {
    models: { "agy/blocked": { runs: run(1.0) }, "agy/gone": { runs: run(1.0) } },
    at: 1,
  });
  const out = runSeePy("calibrate", PY_LOAD + `
see.gateway_models = lambda k: ["agy/blocked", "agy/ok", "omni-code"]
see.models_dev = lambda: {"blocked": True, "ok": True, "omni-code": True}
asked = []
def fake_ask(m, key, b64, prompt, timeout, max_tokens=1200):
    asked.append(m); return '{"invoice": "x", "total": "y", "build": "z", "button": [0, 0]}'
see.ask = fake_ask
see.calibrate("k", 10, quiet=True)
rk = json.loads(see.RANKING.read_text())
print(json.dumps({"asked": asked, "ranked": sorted(rk["models"])}))
`, dir);
  const j = JSON.parse(out.trim().split("\n").pop());
  expect(j.asked).not.toContain("agy/blocked");
  expect(j.asked).toContain("agy/ok");
  expect(j.ranked).not.toContain("agy/blocked");
});

seeTest("see: sync_vision_agent points at the best permitted model, not a blocked top scorer", () => {
  const dir = pyCfg("py-sync", ["omniroute/agy/blocked"], null);
  fs.mkdirSync(path.join(dir, "agents"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agents/vision.md"), "---\nmodel: omniroute/old\n---\nbody\n");
  fs.writeFileSync(path.join(dir, "oclib.py"),
    "import json, os\ndef update_config(fn):\n    cfg = {}\n    fn(cfg)\n    open(os.path.join(os.path.dirname(__file__), 'update.json'), 'w').write(json.dumps(cfg))\n");
  const out = runSeePy("sync", PY_LOAD + `
rk = {"models": {"agy/blocked": {"runs": [{"score": 1.0, "latency": 1, "at": 1}]},
                 "agy/ok": {"runs": [{"score": 0.9, "latency": 1, "at": 1}]}}, "at": 0}
print(json.dumps({"best": see.sync_vision_agent(rk)}))
`, dir);
  expect(JSON.parse(out.trim().split("\n").pop()).best).toBe("agy/ok");
  expect(fs.readFileSync(path.join(dir, "agents/vision.md"), "utf-8")).toContain("model: omniroute/agy/ok");
  const declared = fs.readFileSync(path.join(dir, "update.json"), "utf-8");
  expect(declared).toContain("agy/ok");
  expect(declared).not.toContain("blocked");
});

seeTest("see CLI: --models hides blocked models; --model blocked is refused before any request", () => {
  const dir = pyCfg("py-cli", ["omniroute/agy/blocked"], {
    models: { "agy/blocked": { runs: run(1.0) }, "agy/ok": { runs: run(0.9) } },
    at: Math.floor(Date.now() / 1000),
  });
  const env = { ...process.env, OPENCODE_CONFIG_DIR: dir, OMNIROUTE_API_KEY: "test-key", OMNIROUTE_URL: "http://127.0.0.1:9/v1" };
  const models = spawnSync("python3", [SEE, "--models"], { encoding: "utf-8", env });
  expect(models.status).toBe(0);
  expect(models.stdout).toContain("agy/ok");
  expect(models.stdout).not.toContain("agy/blocked");

  const png = path.join(dir, "img.png");
  const mkImg = spawnSync("python3", ["-c", `from PIL import Image; Image.new("RGB", (20, 20), "white").save(${JSON.stringify(png)})`], { encoding: "utf-8" });
  expect(mkImg.status).toBe(0);
  for (const model of ["omniroute/agy/blocked", "agy/blocked"]) {
    const r = spawnSync("python3", [SEE, png, "what is this", "--model", model, "--timeout", "5"], { encoding: "utf-8", env });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("blocked by zenith-config nonFreeModels");
    expect(r.stderr).not.toContain("urlopen error"); // refused locally, gateway never contacted
  }
  const ok = spawnSync("python3", [SEE, png, "what is this", "--model", "agy/ok", "--timeout", "5"], { encoding: "utf-8", env });
  expect(ok.status).not.toBe(0);
  expect(ok.stderr).toContain("urlopen error");
});
