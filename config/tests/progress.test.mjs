delete process.env.OPENCODE_SILENT_EVERY;
delete process.env.OPENCODE_TAIL_RECITE_EVERY;
import { test, expect } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  addProgressNotes,
  addTailRecitation,
  buildActiveObjectives,
  captureWorkspaceSnapshot,
  writeCheckpoint,
  listCheckpoints,
  restoreCheckpoint,
  isNarration,
  SILENT_EVERY,
  TAIL_RECITE_EVERY,
  ACTIVE_OBJECTIVES_TAG,
  CANCEL_REQUEST,
  CANCEL_REPLY_NOTE,
} from "../plugins/context-engine/progress.mjs";

const user = (text, id) => ({ role: "user", id, content: [{ type: "text", text }] });
let n = 0;
// one assistant step: optional text, then `calls` tool calls, each with its result
const step = (text, calls = 1) => {
  const ids = Array.from({ length: calls }, () => `c${++n}`);
  return [
    { role: "assistant", content: [...(text ? [{ type: "text", text }] : []), ...ids.map((id) => ({ type: "tool-call", id, name: "shell", input: { command: "true" } }))] },
    { role: "tool", content: ids.map((id) => ({ type: "tool-result", id, name: "shell", result: { type: "text", value: "ok" } })) },
  ];
};
const notesIn = (messages) => messages.flatMap((m) => (m.role === "tool" ? m.content : []))
  .map((p) => p.result.value).filter((v) => v.includes("[harness progress note"));

test("narration detection looks at the first sentence only", () => {
  expect(isNarration("Let me check the config.")).toBe(true);
  expect(isNarration("Now let me read the env file.")).toBe(true);
  expect(isNarration("Okay, I'll install it now.")).toBe(true);
  expect(isNarration("Sudo works. Now let me install Hyprland.")).toBe(false);
  expect(isNarration("Found it: the bar waits on a 3 s timer. Let me fix that.")).toBe(false);
  expect(isNarration("Hyprland installed; next the shell config.")).toBe(false);
});

test("a note after 5 silent steps, and again after 10", () => {
  const msgs = [user("fix my bar", "u1"), ...step("Checking the bar config first."), ...Array.from({ length: 10 }, () => step("")).flat()];
  const r = addProgressNotes(msgs, "u1", { every: 5 });
  expect(r.notes).toBe(2);
  expect(notesIn(r.messages)[0]).toContain("last 5 steps");
  expect(notesIn(r.messages)[1]).toContain("last 10 steps");
  expect(notesIn(msgs).length).toBe(0); // input untouched
});

test("an update resets the silence count", () => {
  const msgs = [user("go", "u1"), ...step("Plan: check, fix, test."), ...step("", 3), ...step("The timer is the cause; fixing it."), ...step("", 3)];
  expect(addProgressNotes(msgs, "u1", { every: 5 }).notes).toBe(0);
});

test("two announcement-only updates in a row get one note; the opening plan does not count", () => {
  const msgs = [user("go", "u1"), ...step("I'll start by looking at the config."), ...step("Let me read the env file."), ...step("Now let me check the logs.")];
  const r = addProgressNotes(msgs, "u1", { every: 5 });
  expect(r.notes).toBe(1);
  expect(notesIn(r.messages)[0]).toContain("only announced the next step");
  const good = [user("go", "u1"), ...step("I'll start by looking at the config."), ...step("The env file sets the wrong path. Let me fix it."), ...step("Fixed; now testing.")];
  expect(addProgressNotes(good, "u1", { every: 5 }).notes).toBe(0);
});

test("earlier turns are left alone and notes are stable from step to step", () => {
  const old = [user("old task", "u0"), ...Array.from({ length: 12 }, () => step("")).flat(), { role: "assistant", content: [{ type: "text", text: "Done." }] }];
  const now = [user("new task", "u1"), ...Array.from({ length: 6 }, () => step("")).flat()];
  const r1 = addProgressNotes([...old, ...now], "u1", { every: 5 });
  expect(r1.notes).toBe(1);
  // the next step adds one more call: the note already given stays byte-identical
  const r2 = addProgressNotes([...old, ...now, ...step("")], "u1", { every: 5 });
  expect(JSON.stringify(r2.messages.slice(0, -2))).toBe(JSON.stringify(r1.messages));
});

test("parallel calls in one step count as one step", () => {
  const msgs = [user("go", "u1"), ...step("Checking five logs at once."), ...step("", 5), ...step("", 4)];
  expect(addProgressNotes(msgs, "u1").notes).toBe(0);
});

test("a result that already carries a note is not noted twice", () => {
  const msgs = [user("go", "u1"), ...Array.from({ length: 5 }, () => step("")).flat()];
  const once = addProgressNotes(msgs, "u1").messages;
  expect(addProgressNotes(once, "u1").notes).toBe(0);
});

test("cancellation requests get short confirmation note", () => {
  expect(CANCEL_REQUEST.test("ok stop")).toBe(true);
  expect(CANCEL_REQUEST.test("cancel")).toBe(true);
  expect(CANCEL_REQUEST.test("never mind")).toBe(true);
  expect(CANCEL_REQUEST.test("leave it")).toBe(true);
  expect(CANCEL_REQUEST.test("stop the process")).toBe(true);
  expect(CANCEL_REQUEST.test("fix the bug")).toBe(false);
  expect(CANCEL_REPLY_NOTE).toContain("Reply with 1 short sentence confirming the stop");
});

test("Manus-style tail-recitation injects <active-objectives> every 12 tool steps and preserves KV-cache prefix stability", () => {
  expect(TAIL_RECITE_EVERY).toBe(12);
  const msgs = [user("Ship coupled rewind and verify tests", "u1")];
  // Step 1: todowrite
  msgs.push(
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          id: "t1",
          name: "todowrite",
          input: {
            todos: [
              { content: "Implement tail recitation", status: "completed" },
              { content: "Wire coupled rewind", status: "in_progress" },
              { content: "Run bun test suite", status: "pending" },
            ],
          },
        },
      ],
    },
    { role: "tool", content: [{ type: "tool-result", id: "t1", name: "todowrite", result: { type: "text", value: "updated" } }] }
  );
  // Step 2: edit a file
  msgs.push(
    { role: "assistant", content: [{ type: "tool-call", id: "t2", name: "edit", input: { filePath: "src/rewind.mjs" } }] },
    { role: "tool", content: [{ type: "tool-result", id: "t2", name: "edit", result: { type: "text", value: "edited" } }] }
  );
  // Steps 3..12: 10 more tool steps
  for (let i = 3; i <= 12; i++) {
    msgs.push(...step(""));
  }

  // At 11 steps -> no recitation yet
  expect(addTailRecitation(msgs.slice(0, -2), "u1").recitations).toBe(0);

  // At 12 steps -> injects <active-objectives step="12"> at tail
  const r12 = addTailRecitation(msgs, "u1");
  expect(r12.recitations).toBe(1);
  const tailVal = r12.messages.at(-1).content[0].result.value;
  expect(tailVal).toContain('<active-objectives step="12">');
  expect(tailVal).toContain("Goal: Ship coupled rewind and verify tests");
  expect(tailVal).toContain("[in_progress] Wire coupled rewind");
  expect(tailVal).toContain("[pending] Run bun test suite");
  expect(tailVal).not.toContain("Implement tail recitation");
  expect(tailVal).toContain("Remaining checks:");
  expect(tailVal).toContain("src/rewind.mjs");

  // Running again on already-recited messages does not duplicate
  expect(addTailRecitation(r12.messages, "u1").recitations).toBe(0);

  // Appending step 13 keeps steps 1..12 100% byte-identical (KV-cache prefix stability!)
  const msgs13 = [...msgs, ...step("")];
  const r13 = addTailRecitation(msgs13, "u1");
  expect(JSON.stringify(r13.messages.slice(0, -2))).toBe(JSON.stringify(r12.messages));

  // Fallback extraction from todo.md write when todowrite wasn't used
  const todoMdMsgs = [
    user("Finish checklist", "u2"),
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          id: "w1",
          name: "write",
          input: { filePath: "todo.md", content: "- [x] Done item\n- [ ] Check edge cases\n" },
        },
      ],
    },
    { role: "tool", content: [{ type: "tool-result", id: "w1", name: "write", result: { type: "text", value: "ok" } }] },
  ];
  const block = buildActiveObjectives(todoMdMsgs, "u2", { stepCount: 6 });
  expect(block).toContain("[pending] Check edge cases");
  expect(block).not.toContain("Done item");
});

test("Coupled workspace + transcript /rewind snapshots inside a git repo (non-destructive stash create + restore)", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ce-rewind-git-"));
  const repoDir = path.join(tmpRoot, "repo");
  const ckptDir = path.join(tmpRoot, "checkpoints");
  fs.mkdirSync(repoDir, { recursive: true });
  try {
    const git = (args) => {
      const r = spawnSync("git", args, { cwd: repoDir, encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
      return r.stdout.trim();
    };
    git(["init"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    fs.writeFileSync(path.join(repoDir, "app.txt"), "v1-committed\n");
    git(["add", "app.txt"]);
    git(["commit", "-m", "initial"]);

    // Make dirty tracked edit + untracked file
    fs.writeFileSync(path.join(repoDir, "app.txt"), "v2-checkpointed-dirty\n");
    fs.writeFileSync(path.join(repoDir, "notes.txt"), "untracked-at-checkpoint\n");

    const msgs = [
      user("Refactor app.txt safely", "u1"),
      { role: "assistant", content: [{ type: "tool-call", id: "e1", name: "edit", input: { filePath: path.join(repoDir, "app.txt") } }] },
    ];
    const snap = writeCheckpoint({
      checkpointDir: ckptDir,
      sessionID: "ses_gitrewind",
      model: "omniroute/omni-code",
      agent: "build",
      messages: msgs,
      cwd: repoDir,
      label: "before-risky-change",
    });

    expect(snap).not.toBeNull();
    expect(snap.workspace?.kind).toBe("git");
    expect(snap.workspace?.head).toMatch(/^[0-9a-f]{40}$/);
    expect(snap.workspace?.stashTree).toMatch(/^[0-9a-f]{40}$/);
    expect(snap.workspace?.untracked.map((u) => u.path)).toEqual(["notes.txt"]);

    // Verify ZERO working-tree mutation and empty stash list!
    expect(fs.readFileSync(path.join(repoDir, "app.txt"), "utf8")).toBe("v2-checkpointed-dirty\n");
    expect(git(["stash", "list"])).toBe("");

    // listCheckpoints returns the saved checkpoint
    const listed = listCheckpoints({ checkpointDir: ckptDir, sessionID: "ses_gitrewind" });
    expect(listed.length).toBe(1);
    expect(listed[0].id).toBe(snap.id);
    expect(listed[0].label).toBe("before-risky-change");
    expect(listed[0].goal).toContain("Refactor app.txt safely");

    // Mutate working tree and delete untracked file
    fs.writeFileSync(path.join(repoDir, "app.txt"), "v3-broken\n");
    fs.rmSync(path.join(repoDir, "notes.txt"));

    // Restore workspace + transcript anchor
    const restored = restoreCheckpoint(snap.id, { checkpointDir: ckptDir, restoreWorkspace: true });
    expect(restored.ok).toBe(true);
    expect(restored.workspaceRestored).toBe(true);
    expect(restored.transcriptAnchor?.goal).toContain("Refactor app.txt safely");
    expect(fs.readFileSync(path.join(repoDir, "app.txt"), "utf8")).toBe("v2-checkpointed-dirty\n");
    expect(fs.readFileSync(path.join(repoDir, "notes.txt"), "utf8")).toBe("untracked-at-checkpoint\n");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("Coupled workspace + transcript /rewind snapshots outside a git repo (file-hash manifest + blob restore)", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ce-rewind-nogit-"));
  const workDir = path.join(tmpRoot, "work");
  const ckptDir = path.join(tmpRoot, "checkpoints");
  fs.mkdirSync(workDir, { recursive: true });
  try {
    const f1 = path.join(workDir, "config.json");
    fs.writeFileSync(f1, '{"mode":"good"}\n');

    const msgs = [
      user("Update config.json", "u1"),
      { role: "assistant", content: [{ type: "tool-call", id: "w1", name: "write", input: { filePath: f1 } }] },
    ];
    const snap = writeCheckpoint({
      checkpointDir: ckptDir,
      sessionID: "ses_nogit",
      messages: msgs,
      cwd: workDir,
    });

    expect(snap.workspace?.kind).toBe("files");
    expect(snap.workspace?.files.length).toBe(1);
    expect(snap.workspace?.files[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(snap.workspace?.files[0].hasBlob).toBe(true);

    // Corrupt file
    fs.writeFileSync(f1, '{"mode":"broken"}\n');

    // Transcript-only restore leaves file alone
    const metaOnly = restoreCheckpoint(snap.id, { checkpointDir: ckptDir, restoreWorkspace: false });
    expect(metaOnly.ok).toBe(true);
    expect(metaOnly.workspaceRestored).toBe(false);
    expect(fs.readFileSync(f1, "utf8")).toBe('{"mode":"broken"}\n');

    // Coupled restore brings back original content
    const full = restoreCheckpoint(snap.id, { checkpointDir: ckptDir, restoreWorkspace: true });
    expect(full.ok).toBe(true);
    expect(full.workspaceRestored).toBe(true);
    expect(fs.readFileSync(f1, "utf8")).toBe('{"mode":"good"}\n');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("restoreCheckpoint safely rejects JSON null session and snapshot files", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ce-rewind-null-"));
  const ckptDir = path.join(tmpRoot, "checkpoints");
  const snapDir = path.join(ckptDir, "snapshots");
  fs.mkdirSync(snapDir, { recursive: true });
  try {
    fs.writeFileSync(path.join(ckptDir, "ses_null.json"), "null");
    fs.writeFileSync(path.join(snapDir, "snap_null.json"), "null");

    const rSess = restoreCheckpoint("ses_null", { checkpointDir: ckptDir });
    expect(rSess.ok).toBe(false);
    expect(rSess.error).toBe("Invalid checkpoint data");

    const rSnap = restoreCheckpoint("snap_null", { checkpointDir: ckptDir });
    expect(rSnap.ok).toBe(false);
    expect(rSnap.error).toBe("Invalid checkpoint data");

    // listCheckpoints should also skip null snapshot files without crashing
    expect(listCheckpoints({ checkpointDir: ckptDir })).toEqual([]);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
