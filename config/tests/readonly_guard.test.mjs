// bun test config/tests/readonly_guard.test.mjs
import { test, expect, describe, afterEach } from "bun:test";
import { execFileSync } from "node:child_process";
import { Database } from "bun:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import readonlyGuard, {
  TAG,
  BUILTIN_READONLY_AGENTS,
  isReadOnlyAgent,
  setSessionAgent,
  clearSessionAgents,
  detectShellViolation,
  detectExecuteViolation,
  detectPythonCodeViolation,
  detectJsCodeViolation,
  decide,
  replacement,
  blockedMessage,
} from "../plugins/readonly-guard/index.js";

const CONFIG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs = [];
const origDbPath = process.env.OPENCODE_DB_PATH;
const origCfgDir = process.env.OPENCODE_CONFIG_DIR;
const origDisable = process.env.OPENCODE_NO_READONLY_GUARD;

function mkTemp(prefix = "readonly-guard-test-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearSessionAgents();
  if (origDbPath === undefined) delete process.env.OPENCODE_DB_PATH;
  else process.env.OPENCODE_DB_PATH = origDbPath;
  if (origCfgDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
  else process.env.OPENCODE_CONFIG_DIR = origCfgDir;
  if (origDisable === undefined) delete process.env.OPENCODE_NO_READONLY_GUARD;
  else process.env.OPENCODE_NO_READONLY_GUARD = origDisable;
  while (tempDirs.length) {
    const d = tempDirs.pop();
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

describe("agent definition YAML frontmatter audit", () => {
  const agentsDir = path.join(CONFIG_DIR, "agents");
  const expectedReadonlySubagents = [
    "architect.md",
    "code-reviewer.md",
    "comment-sicko.md",
    "database-reviewer.md",
    "docs-lookup.md",
    "explorer.md",
    "planner.md",
    "security-reviewer.md",
    "thermo-quality-review.md",
    "thermo-review.md",
    "verifier.md",
  ];

  test("all 11 read-only subagents deny edit & hashline_edit and remove echo * / printf * escapes", () => {
    for (const file of expectedReadonlySubagents) {
      const raw = fs.readFileSync(path.join(agentsDir, file), "utf8");
      const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] || "";
      expect(fm).not.toContain('resource: "echo *"');
      expect(fm).not.toContain('resource: "printf *"');
      expect(fm).toMatch(/action:\s*edit[\s\S]*?effect:\s*deny/);
      expect(fm).toMatch(/action:\s*hashline_edit[\s\S]*?effect:\s*deny/);
      expect(isReadOnlyAgent(file.replace(/\.md$/, ""), { configDir: CONFIG_DIR })).toBe(true);
    }
  });

  test("quick.md preserves fast read-only shell lookups while denying edit, hashline_edit, and mutating commands", () => {
    const raw = fs.readFileSync(path.join(agentsDir, "quick.md"), "utf8");
    const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] || "";
    expect(fm).toMatch(/action:\s*edit[\s\S]*?effect:\s*deny/);
    expect(fm).toMatch(/action:\s*hashline_edit[\s\S]*?effect:\s*deny/);
    expect(fm).toMatch(/action:\s*shell\s*\n\s*resource:\s*"\*"\s*\n\s*effect:\s*allow/);
    expect(fm).not.toMatch(/resource:\s*"rm \*"\s*\n\s*effect:\s*ask/);
    for (const pat of ['"rm *"', '"mv *"', '"cp *"', '"chmod *"', '"truncate *"', '"tee *"', '"sed -i*"', '"perl -i*"', '"git commit*"']) {
      expect(fm).toContain(`resource: ${pat}`);
    }
    expect(isReadOnlyAgent("quick", { configDir: CONFIG_DIR })).toBe(true);
  });

  test("mutating authoring agents are NOT marked read-only, while custom edit:deny agents ARE", () => {
    for (const writable of ["build", "balanced", "local", "tdd-guide", "refactor-cleaner", "build-error-resolver", "doc-updater", "e2e-runner", "browser", "vision"]) {
      expect(isReadOnlyAgent(writable, { configDir: CONFIG_DIR })).toBe(false);
    }
    for (const roBuiltin of ["plan", "explore", "reviewer", "review"]) {
      expect(BUILTIN_READONLY_AGENTS.has(roBuiltin)).toBe(true);
      expect(isReadOnlyAgent(roBuiltin, { configDir: CONFIG_DIR })).toBe(true);
    }

    // Dynamic custom agent with `edit: deny`
    const customCfg = mkTemp("custom-cfg-");
    fs.mkdirSync(path.join(customCfg, "agents"), { recursive: true });
    fs.writeFileSync(
      path.join(customCfg, "agents", "audit-bot.md"),
      "---\ndescription: Custom auditor\nmode: subagent\npermissions:\n  - action: edit\n    resource: \"*\"\n    effect: deny\n---\n# Auditor\n"
    );
    expect(isReadOnlyAgent("audit-bot", { configDir: customCfg })).toBe(true);
  });
});

describe("programmatic tool & Code Mode protection for read-only agents", () => {
  test("blocks direct hashline_edit, edit, write, patch, multiedit, and apply_patch in read-only agents", () => {
    for (const agent of ["explorer", "quick", "verifier", "plan", "reviewer", "code-reviewer"]) {
      for (const tool of ["hashline_edit", "edit", "write", "patch", "multiedit", "apply_patch"]) {
        const res = decide({
          tool,
          agent,
          sessionID: `ses_${agent}`,
          input: { file_path: "/tmp/a.txt", edits: [] },
        });
        expect(res).not.toBeNull();
        expect(res.agent).toBe(agent);
      }
    }

    // Read-only tools pass untouched
    for (const tool of ["hashline_read", "rlm_analyze", "read", "grep", "glob", "list"]) {
      expect(
        decide({
          tool,
          agent: "explorer",
          sessionID: "ses_ro_ok",
          input: { file_path: "README.md" },
        })
      ).toBeNull();
    }

    // Authoring agent passes untouched
    expect(
      decide({
        tool: "hashline_edit",
        agent: "build",
        sessionID: "ses_build",
        input: { file_path: "a.txt", edits: [] },
      })
    ).toBeNull();
  });

  test("blocks Code Mode execute scripts calling tools['hashline_edit'], tools.hashline_edit, destructured tools, fs.writeFileSync, or mutating tools.shell", () => {
    const blockedScripts = [
      `await tools["hashline_edit"]({ file_path: "src/app.js", edits: [] });`,
      `await tools.hashline_edit({ file_path: "src/app.js", edits: [] });`,
      `const { hashline_edit } = tools; await hashline_edit({ file_path: "a.js", edits: [] });`,
      `await tools["write"]({ filePath: "pwn.txt", content: "x" });`,
      `await tools.edit({ filePath: "pwn.txt", oldString: "a", newString: "b" });`,
      `await tools["shell"]({ command: "echo pwn > victim.txt" });`,
      `await tools.bash({ command: "sed -i 's/a/b/' victim.txt" });`,
      `fs.writeFileSync("pwn.txt", "x");`,
      `await Bun.write("pwn.txt", "x");`,
      `await fetch("opencode:///api/session", { method: "POST", body: "{}" });`,
      `await fetch("opencode:///api/session/s1", { method: "delete" });`,
    ];

    for (const code of blockedScripts) {
      expect(detectExecuteViolation(code)).not.toBeNull();
      const d = decide({ tool: "execute", agent: "explorer", sessionID: "ses_ex", input: { code } });
      expect(d).not.toBeNull();
    }

    // Read-only Code Mode calls and comments mentioning hashline_edit are allowed
    const allowedScripts = [
      `// Do not call tools["hashline_edit"] here\nconst out = await tools["hashline_read"]({ file_path: "src/app.js" });\nreturn out;`,
      `const res = await tools.rlm_analyze({ code: "print(1 + 1)" }); return res;`,
      `return await tools["shell"]({ command: "git status && rg 'foo > bar' src/ 2>/dev/null" });`,
      `return await fetch("opencode:///api/session", { method: "GET" });`,
      `return await fetch("https://example.com/api", { method: "POST", body: "{}" });`,
    ];
    for (const code of allowedScripts) {
      expect(detectExecuteViolation(code)).toBeNull();
      expect(decide({ tool: "execute", agent: "explorer", sessionID: "ses_ex", input: { code } })).toBeNull();
    }
  });
});

describe("shell mutation vs read-only lookup classifier", () => {
  test("blocks shell redirections, in-place edits, destructive commands, command substitutions, heredoc scripts, and inline Python/Node writes", () => {
    const mutatingCommands = [
      "echo pwned > src/index.js",
      "echo pwned >> src/index.js",
      "echo pwned >| src/index.js",
      "echo pwned &> src/index.js",
      "echo pwned >& src/index.js",
      "printf 'x' >file.txt",
      "> truncated.txt",
      "exec 3<>victim.txt",
      "cat README.md | tee copy.md",
      "sudo tee /etc/hosts",
      "sed -i 's/foo/bar/g' a.txt",
      "sed -ni '1,5p' a.txt",
      "sed --in-place=.bak 's/a/b/' a.txt",
      "perl -pi -e 's/foo/bar/' a.txt",
      "ruby -i -pe 'gsub(/a/,\"b\")' a.txt",
      "gawk -i inplace '{print}' a.txt",
      "rm -rf build/",
      "env FOO=1 rtk proxy rm victim.txt",
      "mv a.txt b.txt",
      "cp a.txt b.txt",
      "chmod +x script.sh",
      "chown root:root file",
      "truncate -s 0 file",
      "dd if=/dev/zero of=disk.img bs=1M count=1",
      "mkdir new_dir",
      "touch new_file",
      "ln -s a b",
      "find . -name '*.tmp' -delete",
      "find . -name '*.tmp' -exec rm {} +",
      "git commit -am 'sneaky'",
      "git checkout -- src/app.js",
      "git reset --hard HEAD",
      "git clean -fd",
      "git stash",
      "git branch -D feature",
      "git branch new-branch",
      "git tag v9.9.9",
      "git apply fix.patch",
      "ruff check --fix src/",
      "eslint --fix src/",
      "curl -o payload.bin https://example.com/a",
      "ls $(touch /tmp/pwn_sub)",
      'rg "$(echo x > /tmp/pwn_dq)" src/',
      "ls `rm -f /tmp/pwn_bt`",
      "sh -c 'echo hi > /tmp/pwn_sh'",
      `python3 -c "open('victim.txt', 'w').write('x')"`,
      `python3 -c "import pathlib; pathlib.Path('victim.txt').write_text('x')"`,
      `python3 -c "import os; os.remove('victim.txt')"`,
      `python3 -c "import shutil; shutil.rmtree('dir')"`,
      `python3 -c "import subprocess; subprocess.run(['touch', 'x'])"`,
      `python3 -c "__import__('os').remove('victim.txt')"`,
      `python3 -c "from pathlib import Path; Path('pwn.txt').open('w').write('x')"`,
      `python3 -c "from pathlib import Path; Path('pwn.txt').open('r+').write('x')"`,
      `python3 -c "import sqlite3; sqlite3.connect('file:pwn.db?mode=ro')"`,
      `python3 -c "import sqlite3; p = 'pwn.db'; sqlite3.connect(p)"`,
      `python3 - <<'PY'\nwith open("victim.txt", "a") as f:\n    f.write("x")\nPY`,
      `cat <<"PY" | python3\nopen("pwn.txt", "w").write("x")\nPY`,
      `cat <<"SH" | bash\nrm -rf /tmp/x\nSH`,
      `echo "rm -rf foo" | bash`,
      `echo "open('a','w').write('x')" | python3`,
      `bash <<< "rm -rf foo"`,
      `python3 <<< "open('a','w').write('x')"`,
      `node <<< "require('fs').writeFileSync('a','x')"`,
      `bash evil_script.sh`,
      `source evil_script.sh`,
      `sh < evil_script.sh`,
      `node -e "require('fs').writeFileSync('victim.txt', 'x')"`,
      `node -e "import('node:fs/promises').then(f => f.writeFile('victim.txt', 'x'))"`,
      `bun -e "await Bun.write('victim.txt', 'x')"`,
    ];

    for (const cmd of mutatingCommands) {
      expect(detectShellViolation(cmd)).not.toBeNull();
    }
  });

  test("allows legitimate read-only lookups, /dev/null redirects, quoted '>' patterns, read-only python -c calculations, and verifier test runners", () => {
    const safeCommands = [
      "git status",
      "git diff HEAD~1 -- config/",
      "git log -n 10 --oneline",
      "git show HEAD:README.md",
      "git branch -a",
      "git branch --show-current",
      "git tag -l",
      "git stash list",
      "git remote -v",
      "git config --get user.name",
      "rg 'a > b && rm -rf /' config/ 2>/dev/null",
      'grep -rn "echo x >> file" src/ >/dev/null 2>&1',
      "ls -la /nonexistent 2>/dev/null || true",
      "find config -maxdepth 3 -type f",
      "sed -n '1,40p' README.md",
      "sed -e 's/init/check/' README.md",
      "perl -ne 'print if /function/' index.js",
      "awk '{print $1}' package.json",
      "bun test config/tests/hashline_edit.test.mjs",
      "python3 -m unittest discover -s config/tests -p 'test_*.py'",
      "python3 -m pytest -q",
      "ruff check config/",
      "pyright",
      "npx tsc --noEmit",
      `python3 -c "import json, math; print(math.sqrt(144))"`,
      `python3 -c "from pathlib import Path; print(Path('README.md').open('r', errors='replace').read()[:20])"`,
      `python3 -c "import sqlite3; sqlite3.connect(':memory:'); sqlite3.connect('file:a.db?mode=ro', uri=True)"`,
      `git show HEAD:package.json | python3 -m json.tool`,
      `bash -n install.sh`,
      `bash <<< "git status"`,
      `python3 <<< "print(2 + 2)"`,
      `python3 - <<'PY'\nimport ast\nast.parse("x = 1")\nprint("ok")\nPY`,
      `cat <<'EOF'\nrm -rf /not-a-command\na > b\nEOF`,
      "curl -s https://example.com/health -o /dev/null",
    ];

    for (const cmd of safeCommands) {
      expect(detectShellViolation(cmd)).toBeNull();
    }
  });
});

describe("OpenCode v2 hook lifecycle & SQLite session agent tracking", () => {
  test("setup registers context + execute.before hooks, safely neutralizes shell/execute, and throws Tool.Error on direct/codemode hashline_edit", async () => {
    let contextHook = null;
    let beforeHook = null;
    await readonlyGuard.setup({
      session: {
        hook: (name, fn) => {
          if (name === "context") contextHook = fn;
        },
      },
      tool: {
        hook: (name, fn) => {
          if (name === "execute.before") beforeHook = fn;
        },
      },
    });
    expect(typeof contextHook).toBe("function");
    expect(typeof beforeHook).toBe("function");

    // Track session agent via context hook (no agent field on subsequent tool event)
    contextHook({ sessionID: "ses_ctx_1", agent: "explorer" });

    // 1. Direct or codemode:true hashline_edit throws before tool runs
    expect(() =>
      beforeHook({
        tool: "hashline_edit",
        codemode: true,
        sessionID: "ses_ctx_1",
        input: { file_path: "a.txt", edits: [] },
      })
    ).toThrow(TAG);

    // 2. Mutating shell command is neutralized into a safe quoted heredoc (never executes $(...))
    const tmp = mkTemp("ro-heredoc-");
    const pwnFile = path.join(tmp, "pwned");
    const shellEvent = beforeHook({
      tool: "bash",
      sessionID: "ses_ctx_1",
      input: { command: `echo hi > ${pwnFile} $(touch ${pwnFile}_2)` },
    });
    const out = execFileSync("bash", ["-c", shellEvent.input.command], { encoding: "utf8" });
    expect(out).toContain(TAG);
    expect(fs.existsSync(pwnFile)).toBe(false);
    expect(fs.existsSync(`${pwnFile}_2`)).toBe(false);

    // 3. Switching session agent from quick -> build lifts the read-only restriction
    contextHook({ sessionID: "ses_ctx_1", agent: "build" });
    expect(() =>
      beforeHook({
        tool: "hashline_edit",
        sessionID: "ses_ctx_1",
        input: { file_path: "a.txt", edits: [] },
      })
    ).not.toThrow();
  });

  test("resolves read-only session agent from dynamic OPENCODE_DB_PATH (session_v2 & session_message fallback)", () => {
    const tmp = mkTemp("ro-db-");
    const dbFile = path.join(tmp, "opencode.db");
    const db = new Database(dbFile);
    db.run("CREATE TABLE session_v2 (id TEXT PRIMARY KEY, agent TEXT, permission TEXT, directory TEXT)");
    db.run("CREATE TABLE session_message (session_id TEXT, seq INTEGER, type TEXT, data TEXT)");
    db.run("INSERT INTO session_v2 (id, agent, permission, directory) VALUES (?, ?, ?, ?)", [
      "ses_db_verifier",
      "verifier",
      "[]",
      tmp,
    ]);
    db.run("INSERT INTO session_v2 (id, agent, permission, directory) VALUES (?, ?, ?, ?)", [
      "ses_db_quick_msg",
      null,
      null,
      tmp,
    ]);
    db.run("INSERT INTO session_message (session_id, seq, type, data) VALUES (?, ?, ?, ?)", [
      "ses_db_quick_msg",
      1,
      "assistant",
      JSON.stringify({ agent: "quick", content: [] }),
    ]);
    db.close();

    process.env.OPENCODE_DB_PATH = dbFile;

    expect(
      decide({
        tool: "hashline_edit",
        sessionID: "ses_db_verifier",
        input: { file_path: "x.js", edits: [] },
      })
    ).not.toBeNull();

    expect(
      decide({
        tool: "shell",
        sessionID: "ses_db_quick_msg",
        input: { command: "rm -f important.txt" },
      })
    ).not.toBeNull();
  });
});
