// bun test tests/undo_guard.test.mjs: what an agent deletes or overwrites in the user's config is kept first.
import { test, expect } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { rmTargets, isProtected, backup, prune } from "../plugins/undo-guard/index.js";

const HOME = os.homedir();
// real, existing protected paths to aim at (nothing is deleted: only the parser and the copy run)
const dir = fs.mkdtempSync(path.join(HOME, ".config", "undo-guard-test-"));
const a = path.join(dir, "hypridle.conf"), sub = path.join(dir, "illogical-impulse");
fs.writeFileSync(a, "listener { timeout = 600 }\n");
fs.mkdirSync(sub); fs.writeFileSync(path.join(sub, "config.json"), "{}\n");
const rel = (p) => p.replace(HOME, "~");
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));

test("the 2026-11-11 command: rm behind echo, several per line", () => {
  const cmd = `echo "=== Removing old configs ==="; rm -f ${a}; rm -rf ${sub}; echo "EXIT: $?"; ls ${dir} 2>&1`;
  expect(rmTargets(cmd).sort()).toEqual([a, sub].sort());
});

test("~, $HOME, cd, sudo, sh -c, globs and quotes are followed", () => {
  expect(rmTargets(`rm -rf ${rel(sub)}`)).toEqual([sub]);
  expect(rmTargets(`rm -rf "$HOME/${path.relative(HOME, sub)}"`)).toEqual([sub]);
  expect(rmTargets(`cd ${dir} && rm -f hypridle.conf`)).toEqual([a]);
  expect(rmTargets(`echo 'pw' | sudo -S rm -rf ${sub}`)).toEqual([sub]);
  expect(rmTargets(`echo 'pw' | sudo -S sh -c "rm -rf ${sub}; rm -f ${a}"`).sort()).toEqual([a, sub].sort());
  expect(rmTargets(`rm -rf ${dir}/*`).sort()).toEqual([a, sub].sort());
  expect(rmTargets("rm -f hypridle.conf", dir)).toEqual([a]);
});

test("scratch, caches, unknown variables and missing paths are left alone", () => {
  expect(rmTargets("rm -rf /var/tmp/pip-scratch/* /tmp/x")).toEqual([]);
  expect(rmTargets(`rm -rf ${HOME}/.cache/thumbnails`)).toEqual([]);
  expect(rmTargets('rm -rf "$D/film.mp4"')).toEqual([]);
  expect(rmTargets(`rm -f ${dir}/does-not-exist`)).toEqual([]);
  expect(rmTargets(`grep -r rm ${a}; echo rm ${a}`)).toEqual([]);
  expect(isProtected(path.join(HOME, ".config"))).toBe(false);
  expect(isProtected(path.join(HOME, ".zshrc"))).toBe(true);
  expect(isProtected(path.join(HOME, ".config/x/node_modules/y"))).toBe(false);
});

test("backup keeps the tree under its absolute path, skips what is too big, and prune ages it out", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "undo-"));
  const r = backup([a, sub, path.join(sub, "config.json")], { sessionID: "ses_abc12345xyz", why: "rm -rf x", root });
  expect(r.saved.sort()).toEqual([a, sub].sort());
  expect(fs.readFileSync(path.join(r.dir, a), "utf-8")).toContain("timeout = 600");
  expect(fs.existsSync(path.join(r.dir, sub, "config.json"))).toBe(true);
  expect(fs.readFileSync(path.join(root, "INDEX.log"), "utf-8")).toContain("ses_abc12345xyz");
  if (process.platform !== "win32") {
    expect(fs.statSync(root).mode & 0o777).toBe(0o700);
    expect(fs.statSync(r.dir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(root, "INDEX.log")).mode & 0o777).toBe(0o600);
  }
  expect(backup([sub], { root, maxItem: 1 }).skipped.length).toBe(1);
  expect(prune(root, { now: Date.now() + 15 * 86_400_000 })).toBeGreaterThan(0);
  expect(fs.readdirSync(root).filter((n) => /^\d{8}-/.test(n))).toEqual([]);
  fs.rmSync(root, { recursive: true, force: true });
});

test("shell overwrites are kept too: >, tee, sed -i, perl -i, truncate, cp/mv/install/ln onto a file", () => {
  expect(rmTargets(`cat > ${a} <<'EOF'\nlistener {}\nEOF`)).toEqual([a]);
  expect(rmTargets(`echo x >${a}`)).toEqual([a]);
  expect(rmTargets(`echo x > ${rel(a)}`)).toEqual([a]);
  expect(rmTargets(`printf 'x' | sudo tee ${a} >/dev/null`)).toEqual([a]);
  expect(rmTargets(`sed -i 's/600/300/' ${a}`)).toEqual([a]);
  expect(rmTargets(`sed -i -e 's/a/b/' -e 's/c/d/' ${a}`)).toEqual([a]);
  expect(rmTargets(`perl -pi -e 's/a/b/' ${a}`)).toEqual([a]);
  expect(rmTargets(`truncate -s 0 ${a}`)).toEqual([a]);
  expect(rmTargets(`cp /etc/hostname ${a}`)).toEqual([a]);
  expect(rmTargets(`mv /var/tmp/new.conf ${rel(a)}`)).toEqual([a]);
  expect(rmTargets(`cp -r /var/tmp/x/hypridle.conf /var/tmp/x/nope ${dir}`)).toEqual([a]); // into a folder: the file it replaces
  expect(rmTargets(`ln -sf /var/tmp/x ${a}`)).toEqual([a]);
});

test("appends, error logs, /dev/null, quotes and copies out of config are not overwrites", () => {
  expect(rmTargets(`echo x >> ${a}`)).toEqual([]);
  expect(rmTargets(`cmd 2> ${a}`)).toEqual([]);
  expect(rmTargets(`echo x | tee -a ${a}`)).toEqual([]);
  expect(rmTargets(`sed 's/a/b/' ${a} > /var/tmp/out`)).toEqual([]);
  expect(rmTargets(`echo "a > ${a}"`)).toEqual([]);
  expect(rmTargets(`cp ${a} /var/tmp/backup.conf`)).toEqual([]);
  expect(rmTargets(`ls > /dev/null 2>&1`)).toEqual([]);
});

test("review 2026-11-18: wrappers (env, nohup, timeout, setsid, xargs, nice -n) and >| are seen", async () => {
  const { shellPaths } = await import("../plugins/undo-guard/index.js");
  const H = os.homedir();
  const cases = [
    ["env rm -rf ~/.config/hypr", "deleted", `${H}/.config/hypr`],
    ["env -u FOO BAR=1 rm -f ~/.config/x.conf", "deleted", `${H}/.config/x.conf`],
    ["nohup rm -f ~/.config/x.conf &", "deleted", `${H}/.config/x.conf`],
    ["timeout 5 rm ~/.config/a.conf", "deleted", `${H}/.config/a.conf`],
    ["setsid -f rm ~/.config/b.conf", "deleted", `${H}/.config/b.conf`],
    ["nice -n 10 rm ~/.config/c.conf", "deleted", `${H}/.config/c.conf`],
    ["sudo -u root env rm /etc/foo.conf", "deleted", "/etc/foo.conf"],
    ["echo x >| ~/.config/y.conf", "written", `${H}/.config/y.conf`],
  ];
  for (const [cmd, kind, want] of cases) expect(shellPaths(cmd)[kind]).toContain(want);
  expect(shellPaths("ls | grep conf").deleted).toEqual([]);
});

test("unbalanced '[' in glob does not throw SyntaxError and onTool backs up real symlink target contents", async () => {
  const { shellPaths, onTool } = await import("../plugins/undo-guard/index.js");
  // Unbalanced '[' in filename should never throw SyntaxError
  expect(() => shellPaths(`rm -f ${dir}/file[unbalanced.conf`)).not.toThrow();
  const bracketFile = path.join(dir, "file[unbalanced.conf");
  fs.writeFileSync(bracketFile, "bracket-content\n");
  expect(rmTargets(`rm -f ${bracketFile}`)).toEqual([bracketFile]);

  // Symlink in protected dir: onTool should back up real target's contents, not a symlink
  const realDir = fs.mkdtempSync(path.join(os.tmpdir(), "undo-symlink-real-"));
  const realTarget = path.join(realDir, "real.conf");
  fs.writeFileSync(realTarget, "ORIGINAL_SECRET_CONTENT\n");
  const symPath = path.join(dir, "linked.conf");
  fs.symlinkSync(realTarget, symPath);
  try {
    const res = onTool({ tool: "hashline_edit", sessionID: "ses_sym_test", input: { file_path: symPath } });
    expect(res).not.toBeNull();
    expect(res.saved).toContain(fs.realpathSync(realTarget));
    const backedUp = path.join(res.dir, fs.realpathSync(realTarget));
    expect(fs.lstatSync(backedUp).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(backedUp, "utf8")).toBe("ORIGINAL_SECRET_CONTENT\n");
    fs.rmSync(res.dir, { recursive: true, force: true });
  } finally {
    fs.rmSync(realDir, { recursive: true, force: true });
  }
});

test("Code Mode execute (tools['hashline_edit'], tools.edit, tools.shell) and apply_patch back up protected files and honor dynamic OPENCODE_DB_PATH", async () => {
  const { Database } = await import("bun:sqlite");
  const { onTool } = await import("../plugins/undo-guard/index.js");
  const undoTmp = fs.mkdtempSync(path.join(os.tmpdir(), "undo-exec-root-"));
  const dbTmp = fs.mkdtempSync(path.join(os.tmpdir(), "undo-db-"));
  const dbFile = path.join(dbTmp, "opencode.db");

  const f1 = path.join(dir, "exec-hashline.conf");
  const f2 = path.join(dir, "exec-patch.conf");
  const f3 = path.join(dir, "exec-shell.conf");
  fs.writeFileSync(f1, "HASHLINE_V1\n");
  fs.writeFileSync(f2, "PATCH_V1\n");
  fs.writeFileSync(f3, "SHELL_V1\n");

  const db = new Database(dbFile);
  db.run("CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT)");
  db.run("INSERT INTO session_v2 (id, directory) VALUES (?, ?)", ["ses_undo_exec", dir]);
  db.close();

  const prevDb = process.env.OPENCODE_DB_PATH;
  const prevUndo = process.env.OPENCODE_UNDO_DIR;
  process.env.OPENCODE_DB_PATH = dbFile;
  process.env.OPENCODE_UNDO_DIR = undoTmp;
  try {
    // 1. Code Mode `execute` invoking `tools["hashline_edit"]` with relative path resolved via session_v2.directory
    const r1 = onTool({
      tool: "execute",
      sessionID: "ses_undo_exec",
      input: {
        code: `await tools["hashline_edit"]({ file_path: "exec-hashline.conf", edits: [{ op: "replace_line", anchor: "1#AA", content: "V2" }] });`,
      },
    });
    expect(r1).not.toBeNull();
    expect(r1.dir.startsWith(undoTmp)).toBe(true);
    expect(r1.saved).toContain(fs.realpathSync(f1));
    expect(fs.readFileSync(path.join(r1.dir, fs.realpathSync(f1)), "utf8")).toBe("HASHLINE_V1\n");

    // 2. Direct `apply_patch` extracting `*** Update File:` target
    const r2 = onTool({
      tool: "apply_patch",
      sessionID: "ses_undo_exec",
      input: {
        patchText: `*** Begin Patch\n*** Update File: exec-patch.conf\n@@\n-PATCH_V1\n+PATCH_V2\n*** End Patch`,
      },
    });
    expect(r2).not.toBeNull();
    expect(r2.saved).toContain(fs.realpathSync(f2));

    // 3. Code Mode `execute` invoking `tools.shell`
    const r3 = onTool({
      tool: "execute",
      sessionID: "ses_undo_exec",
      input: {
        code: `await tools.shell({ command: "rm -f exec-shell.conf" });`,
      },
    });
    expect(r3).not.toBeNull();
    expect(r3.saved).toContain(f3);
  } finally {
    if (prevDb === undefined) delete process.env.OPENCODE_DB_PATH;
    else process.env.OPENCODE_DB_PATH = prevDb;
    if (prevUndo === undefined) delete process.env.OPENCODE_UNDO_DIR;
    else process.env.OPENCODE_UNDO_DIR = prevUndo;
    fs.rmSync(undoTmp, { recursive: true, force: true });
    fs.rmSync(dbTmp, { recursive: true, force: true });
  }
});
