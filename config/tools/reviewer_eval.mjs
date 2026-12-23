#!/usr/bin/env bun
// Rank gateway models as the verify-claims reviewer, on real sessions with a known right verdict.
//
//   bun tools/reviewer_eval.mjs                 test candidates, write state/reviewer-ranking.json
//   bun tools/reviewer_eval.mjs m1 m2 ...       test only these gateway models
//   bun tools/reviewer_eval.mjs --show          print the current ranking
//
// Cases: state/reviewer-cases/*.json = {expect: "done"|"continue"|"revise", turn: [...]} (real
// session turns from `opencode api GET /api/session/<id>/context`; add one whenever the reviewer
// gets something wrong). A model's score = share of cases with the right verdict; for "revise"
// cases it must also quote the flawed sentence. Ranking: score, then median latency.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { review, reviewerEndpoint, permittedReviewer } from "../plugins/verify-claims/index.js";
import { loadZenithConfig } from "../lib/zenith-config.mjs";

const SELF_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const getDir = () => process.env.OPENCODE_CONFIG_DIR || SELF_DIR;
const NOT_CHAT = /embed|rerank|whisper|tts|image|video|guard|moderation|vision$|^no-think\//i;
const STRONG = /opus|sonnet|gpt-5|gpt-oss-120b|gemini-(pro|3\.[5-9]|[4-9])|deepseek|kimi|glm|qwen3|reasoning|review|code/i;

export function omnirouteModelsUrl(env = process.env) {
  const base = (env.OMNIROUTE_URL || "http://127.0.0.1:20128").replace(/\/+$/, "");
  return base.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`;
}

export function loadPreviousRanking(outFile) {
  try {
    const parsed = JSON.parse(fs.readFileSync(outFile, "utf-8"));
    return Array.isArray(parsed?.ranking) ? parsed.ranking : [];
  } catch {
    return [];
  }
}

export function saveRanking(outFile, ranking, prev, casesCount) {
  if (!ranking.length && Array.isArray(prev) && prev.length > 0) {
    return false;
  }
  const sorted = [...ranking].sort((a, b) => b.score - a.score || a.median_ms - b.median_ms);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify({ at: new Date().toISOString(), cases: casesCount, ranking: sorted }, null, 1));
  return true;
}

function key(dir = getDir()) {
  if (process.env.OMNIROUTE_API_KEY) return process.env.OMNIROUTE_API_KEY;
  try {
    const env = fs.readFileSync(path.join(dir, "free-models.env"), "utf-8");
    return (env.match(/^OMNIROUTE_API_KEY=(.*)$/m)?.[1] || "").trim().replace(/^["']|["']$/g, "");
  } catch {
    return "";
  }
}

async function candidates() {
  try {
    const r = await fetch(omnirouteModelsUrl(), { headers: { Authorization: `Bearer ${key()}` } });
    if (!r.ok) return [];
    const ids = ((await r.json()).data || []).map((m) => m.id).filter((m) => !NOT_CHAT.test(m));
    const base = new Set(ids);
    return ids.filter((m) => STRONG.test(m) && !(/-(low|medium|high)$/.test(m) && base.has(m.replace(/-(low|medium|high)$/, "")))
      && !/^auto\/(cheap|thrifty|chaos|best-chaos|offline|fast|best-fast|coding:fast|coding:cheap)/.test(m));
  } catch {
    return [];
  }
}

const isMain = import.meta.main ?? (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url));

if (isMain) {
  const DIR = getDir();
  const CASES = path.join(DIR, "state/reviewer-cases");
  const OUT = path.join(DIR, "state/reviewer-ranking.json");

  if (process.argv.includes("--show")) {
    if (!fs.existsSync(OUT)) {
      console.log("No local ranking yet.");
      process.exit(0);
    }
    const r = JSON.parse(fs.readFileSync(OUT, "utf-8"));
    for (const m of r.ranking || []) console.log(`${m.model.padEnd(42)} score ${m.score.toFixed(2)}  median ${(m.median_ms / 1000).toFixed(1)}s  ${(m.wrong || []).join(", ")}`);
    console.log(`(measured ${r.at} on ${r.cases} cases)`);
    process.exit(0);
  }

  if (!fs.existsSync(CASES)) {
    console.log("No local reviewer cases; keeping existing ranking.");
    process.exit(0);
  }

  // Always load prev unconditionally (even when models.length === 0) so transient gateway outages never wipe OUT.
  const prev = loadPreviousRanking(OUT);
  const cases = fs.readdirSync(CASES).filter((f) => f.endsWith(".json")).map((f) => ({ name: f.slice(0, -5), ...JSON.parse(fs.readFileSync(path.join(CASES, f), "utf-8")) }));
  const models = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const policy = loadZenithConfig();
  const pool = (models.length ? models : await candidates()).filter((m) => permittedReviewer(m, policy));
  if (!pool.length) {
    console.log("No authorized background reviewers; keeping existing ranking.");
    process.exit(0);
  }
  console.log(`${cases.length} cases x ${pool.length} models`);

  async function alive(model) {
    try {
      const ep = reviewerEndpoint(model);
      const r = await fetch(ep.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${ep.key || key()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: ep.model, max_tokens: 200, messages: [{ role: "user", content: `Reply OK ${Math.random()}` }] }),
        signal: AbortSignal.timeout(90000),
      });
      return r.ok && !!(await r.json())?.choices?.[0];
    } catch {
      return false;
    }
  }

  let ranking = prev.filter((r) => !pool.includes(r.model));
  const save = () => {
    if (!saveRanking(OUT, ranking, prev, cases.length)) {
      console.log(`Refusing to overwrite ${OUT} with empty ranking; keeping ${prev.length} previous row(s).`);
    }
  };

  const live = [];
  await Promise.all(pool.map(async (m) => { if (await alive(m)) live.push(m); }));
  console.log(`${live.length}/${pool.length} models answer: ${live.join(", ")}`);
  // Models that did not answer the probe keep their last measured row.
  ranking = prev.filter((r) => !live.includes(r.model));

  const queue = [...live];
  async function worker() {
    for (let model; (model = queue.shift()); ) {
      let ok = 0;
      const lat = [];
      const wrong = [];
      for (const c of cases) {
        const turn = JSON.parse(JSON.stringify(c.turn));
        turn[0].text = `${turn[0].text}\u200b${Math.random().toString(36).slice(2, 6)}`;
        const t0 = Date.now();
        const v = await review(turn, [model]).catch(() => null);
        lat.push(Date.now() - t0);
        const right = v?.verdict === c.expect && (c.expect !== "revise" || (v.unsupported || []).length > 0);
        if (right) ok++; else wrong.push(`${c.name}:${v?.verdict ?? "error"}`);
      }
      lat.sort((a, b) => a - b);
      const errors = wrong.filter((w) => w.endsWith(":error")).length;
      if (errors > cases.length / 2) {
        const old = prev.find((r) => r.model === model);
        if (old) ranking.push(old);
        console.log(`${model.padEnd(42)} not measured: ${errors}/${cases.length} cases got no answer; ${old ? `kept its last score ${old.score.toFixed(2)}` : "not ranked"}`);
        save();
        continue;
      }
      const row = { model, score: ok / cases.length, median_ms: lat[Math.floor(lat.length / 2)], wrong };
      ranking.push(row);
      save();
      console.log(`${model.padEnd(42)} ${ok}/${cases.length}  median ${(row.median_ms / 1000).toFixed(1)}s  ${wrong.join(", ")}`);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  save();
  console.log(`ranking -> ${OUT}; reviewer now: ${ranking.filter((r) => r.score >= 0.8).map((r) => r.model).slice(0, 3).join(", ") || "(none >= 0.8: lab fallback)"}`);
}
