// bun test tests/nudge_gate.test.mjs: two end-of-turn checkers never both send the agent back on one idle,
// and sequential experimental.idle hook execution never stalls in waitDone().
import { test, expect, beforeEach } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import {
  begin,
  tryClaim,
  claimedSince,
  markStart,
  markDone,
  isInFlight,
  waitDone,
  _resetNudgeGateForTest,
} from "../plugins/context-engine/nudge-gate.mjs";

beforeEach(() => {
  _resetNudgeGateForTest();
});

test("second checker on the same idle is refused; next idle is free again", async () => {
  const a = begin(), b = begin();
  expect(tryClaim("s1", "verify-claims", a).ok).toBe(true);
  const second = tryClaim("s1", "answer-check", b);
  expect(second.ok).toBe(false);
  expect(second.by).toBe("verify-claims");
  await new Promise((r) => setTimeout(r, 5));
  expect(tryClaim("s1", "answer-check", begin()).ok).toBe(true); // a later idle
  expect(tryClaim("s2", "answer-check", begin()).ok).toBe(true); // other session unaffected
});

test("the same checker may send again on a later idle", async () => {
  const t = begin();
  expect(tryClaim("s3", "verify-claims", t).ok).toBe(true);
  await new Promise((r) => setTimeout(r, 5));
  expect(tryClaim("s3", "verify-claims", begin()).ok).toBe(true);
});

test("same-source duplicate claims on the same idle or rapid auto-failover bursts are refused", async () => {
  const idleEv = { sessionID: "s_same_idle", background: [] };
  const t = begin(idleEv);
  expect(tryClaim("s_same_idle", "verify-claims", t).ok).toBe(true);
  expect(tryClaim("s_same_idle", "verify-claims", begin(idleEv))).toEqual({ ok: false, by: "verify-claims" });

  // Rapid auto-failover duplicates from racing instances are blocked even with fresh Date.now()
  expect(tryClaim("s_af_race", "auto-failover", Date.now()).ok).toBe(true);
  await new Promise((r) => setTimeout(r, 15));
  expect(tryClaim("s_af_race", "auto-failover", Date.now())).toEqual({ ok: false, by: "auto-failover" });

  // Distinct claimKeys allow a legitimate second failover in the same session, while duplicate claimKeys are blocked
  expect(tryClaim("s_af_key", "auto-failover", Date.now(), { claimKey: "err-1" }).ok).toBe(true);
  await new Promise((r) => setTimeout(r, 10));
  expect(tryClaim("s_af_key", "auto-failover", Date.now(), { claimKey: "err-1" })).toEqual({ ok: false, by: "auto-failover" });
  expect(tryClaim("s_af_key", "auto-failover", Date.now(), { claimKey: "err-2" }).ok).toBe(true);
});

test("sequential idle hooks sharing the same idle event object block double nudges even across async gaps", async () => {
  const idleEv1 = { sessionID: "ses_seq_ev", background: [] };
  const t1 = begin(idleEv1);
  expect(tryClaim("ses_seq_ev", "verify-claims", t1).ok).toBe(true);

  // Second hook starts 15 ms later sequentially for the SAME idle event object
  await new Promise((r) => setTimeout(r, 15));
  const t2 = begin(idleEv1);
  expect(t2).toBe(t1);
  expect(tryClaim("ses_seq_ev", "answer-check", t2)).toEqual({ ok: false, by: "verify-claims" });
  expect(claimedSince("ses_seq_ev", t2)).toBe("verify-claims");

  // Next turn's idle event is a fresh object -> free again
  await new Promise((r) => setTimeout(r, 5));
  const idleEv2 = { sessionID: "ses_seq_ev", background: [] };
  expect(tryClaim("ses_seq_ev", "answer-check", begin(idleEv2)).ok).toBe(true);
});

test("waitDone returns immediately (<25ms) without stalling when hooks run sequentially or peer skipped", async () => {
  // 1. Sequential order A: verify-claims runs BEFORE context-engine's answer-check (peer not started)
  const t0 = performance.now();
  const startedA = begin();
  const resNotStarted = await waitDone("ses_seq_a", "answer-check", startedA, 20_000);
  const elapsedA = performance.now() - t0;
  expect(resNotStarted).toBe(false);
  expect(elapsedA).toBeLessThan(25);

  // 2. Sequential order B: context-engine's answer-check ALREADY ran and finished BEFORE verify-claims started
  const startedEarly = begin();
  markStart("ses_seq_b", "answer-check", startedEarly);
  markDone("ses_seq_b", "answer-check");
  expect(isInFlight("ses_seq_b", "answer-check")).toBe(false);
  await new Promise((r) => setTimeout(r, 10));

  const t1 = performance.now();
  const startedLate = begin();
  const resAlreadyFinishedEarlier = await waitDone("ses_seq_b", "answer-check", startedLate, 20_000);
  const elapsedB = performance.now() - t1;
  expect(resAlreadyFinishedEarlier).toBe(false);
  expect(elapsedB).toBeLessThan(25);
});

test("waitDone waits ONLY while peer check is genuinely in-flight concurrently and wakes immediately on markDone", async () => {
  // 1. Same-tick Promise.all([waitDone(...), peerHook()]) where waitDone is invoked first
  const tStart = begin();
  const tWall = performance.now();
  const [waitedOk] = await Promise.all([
    waitDone("ses_conc_1", "answer-check", tStart, 5_000),
    (async () => {
      markStart("ses_conc_1", "answer-check", tStart);
      expect(isInFlight("ses_conc_1", "answer-check")).toBe(true);
      await new Promise((r) => setTimeout(r, 60));
      markDone("ses_conc_1", "answer-check");
    })(),
  ]);
  const dt = performance.now() - tWall;
  expect(waitedOk).toBe(true);
  expect(isInFlight("ses_conc_1", "answer-check")).toBe(false);
  expect(dt).toBeGreaterThanOrEqual(45);
  expect(dt).toBeLessThan(220); // event-driven wake, no 250ms polling lag or 20s hang!

  // 2. In-flight peer exceeding timeoutMs resolves false at timeoutMs
  const tTimeout = begin();
  markStart("ses_conc_timeout", "answer-check", tTimeout);
  const t2 = performance.now();
  expect(await waitDone("ses_conc_timeout", "answer-check", tTimeout, 45)).toBe(false);
  expect(performance.now() - t2).toBeLessThan(200);
  markDone("ses_conc_timeout", "answer-check");
});

test("end-to-end plugin experimental.idle hooks: sequential (verify-claims -> context-engine) completes in <150ms without 20s hang, and concurrent coordinates cleanly", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nudge-gate-e2e-"));
  const dbPath = path.join(tmpDir, "state", "opencode.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.writeFileSync(
    path.join(tmpDir, "zenith-config.json"),
    JSON.stringify({
      version: 1,
      routingProfile: "free-only",
      providers: ["opencode", "omniroute"],
      localModels: [],
      paidModels: [],
      paidActions: [],
    })
  );

  const db = new Database(dbPath);
  db.run("CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT)");
  db.run("CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, data TEXT)");
  db.run("INSERT INTO session_v2 VALUES ('ses_e2e_seq', NULL, '/var/tmp/pip-scratch/opencode/taskbench/seq', 'seq')");
  db.run("INSERT INTO session_message VALUES ('u1', 'ses_e2e_seq', 'user', 1, ?)", [JSON.stringify({ text: "what is 2+2?" })]);
  db.run("INSERT INTO session_message VALUES ('a1', 'ses_e2e_seq', 'assistant', 2, ?)", [
    JSON.stringify({ agent: "build", finish: "stop", content: [{ type: "text", text: "4" }] }),
  ]);
  db.run("INSERT INTO session_v2 VALUES ('ses_e2e_conc', NULL, '/var/tmp/pip-scratch/opencode/taskbench/conc', 'conc')");
  db.run("INSERT INTO session_message VALUES ('u2', 'ses_e2e_conc', 'user', 1, ?)", [JSON.stringify({ text: "run tests" })]);
  db.run("INSERT INTO session_message VALUES ('a2', 'ses_e2e_conc', 'assistant', 2, ?)", [
    JSON.stringify({ agent: "build", finish: "stop", content: [{ type: "text", text: "All unit tests pass." }] }),
  ]);
  db.close();

  const savedEnv = {
    OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR,
    OPENCODE_DB_PATH: process.env.OPENCODE_DB_PATH,
    OPENCODE_NO_SKILL_ROUTER: process.env.OPENCODE_NO_SKILL_ROUTER,
    OPENCODE_NO_RECALL: process.env.OPENCODE_NO_RECALL,
    OPENCODE_NO_PLAYBOOKS: process.env.OPENCODE_NO_PLAYBOOKS,
    OPENCODE_NO_VISION: process.env.OPENCODE_NO_VISION,
    OPENCODE_NO_LINKCHECK: process.env.OPENCODE_NO_LINKCHECK,
    OPENCODE_NO_OUTCOME_REVIEW: process.env.OPENCODE_NO_OUTCOME_REVIEW,
    OPENCODE_NO_REVIEW_NOTIFY: process.env.OPENCODE_NO_REVIEW_NOTIFY,
  };
  process.env.OPENCODE_CONFIG_DIR = tmpDir;
  process.env.OPENCODE_DB_PATH = dbPath;
  process.env.OPENCODE_NO_SKILL_ROUTER = "1";
  process.env.OPENCODE_NO_RECALL = "1";
  process.env.OPENCODE_NO_PLAYBOOKS = "1";
  process.env.OPENCODE_NO_VISION = "1";
  process.env.OPENCODE_NO_LINKCHECK = "1";
  process.env.OPENCODE_NO_OUTCOME_REVIEW = "1";
  process.env.OPENCODE_NO_REVIEW_NOTIFY = "1";

  try {
    const verifyClaims = (await import("../plugins/verify-claims/index.js")).default;
    const contextEngine = (await import("../plugins/context-engine/index.js")).default;

    const vcHooks = {};
    const ceHooks = {};
    const synthetics = [];
    const contextBySession = {
      ses_e2e_seq: [
        { type: "user", id: "u1", text: "what is 2+2?", time: { created: Date.now() } },
        { type: "assistant", id: "a1", agent: "build", finish: "stop", content: [{ type: "text", text: "4" }] },
      ],
      ses_e2e_conc: [
        { type: "user", id: "u2", text: "run tests", time: { created: Date.now() } },
        { type: "assistant", id: "a2", agent: "build", finish: "stop", content: [{ type: "text", text: "All unit tests pass." }] },
      ],
    };

    await verifyClaims.setup({
      session: {
        hook: async (name, fn) => { vcHooks[name] = fn; },
        synthetic: async (p) => { synthetics.push(p); },
        context: async ({ sessionID }) => contextBySession[sessionID] || [],
        switchModel: async () => {},
      },
    });
    await contextEngine.setup({
      session: {
        hook: async (name, fn) => { if (name === "experimental.idle" && !ceHooks[name]) ceHooks[name] = fn; },
        synthetic: async (p) => { synthetics.push(p); },
        switchModel: async () => {},
      },
    });

    // Sequential execution: verify-claims awaited BEFORE context-engine's experimental.idle starts!
    const tSeq = performance.now();
    const seqEv = { sessionID: "ses_e2e_seq", background: [] };
    await vcHooks["experimental.idle"](seqEv);
    await ceHooks["experimental.idle"](seqEv);
    expect(performance.now() - tSeq).toBeLessThan(150); // Used to hang 20,000 ms!

    // Concurrent execution: both run via Promise.all; answer-check claims nudge on unexecuted test claim
    const concEv = { sessionID: "ses_e2e_conc", background: [] };
    await Promise.all([vcHooks["experimental.idle"](concEv), ceHooks["experimental.idle"](concEv)]);
    expect(synthetics.length).toBe(1);
    expect(synthetics[0].metadata?.source).toBe("answer-check");
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});
