// bun test ~/.config/opencode/tests/hashline_edit.test.mjs
import { test, expect, describe } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import plugin, {
  HASH_ALPHABET,
  DEFAULT_RLM_MAX_OUTPUT_BYTES,
  hashLine,
  formatHashlined,
  verifyAnchor,
  applyHashlineEdits,
  writeFileAtomic,
  runRlmAnalyze,
  handleHashlineRead,
  handleHashlineEdit,
  handleRlmAnalyze,
} from "../plugins/hashline-edit/index.js";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hashline-edit-test-"));
process.on("exit", () => fs.rmSync(tmpDir, { recursive: true, force: true }));

describe("hashLine", () => {
  test("is deterministic, 2 chars from clean 32-char alphabet, and normalizes trailing CR", () => {
    expect(HASH_ALPHABET.length).toBe(32);
    expect(/[01IO]/.test(HASH_ALPHABET)).toBe(false);

    const samples = [
      "",
      "const x = 1;",
      "  return foo(bar, baz);",
      "function hello() { console.log('world'); }",
      "unicode: café 🚀 日本語",
    ];
    for (const s of samples) {
      const h1 = hashLine(s);
      const h2 = hashLine(s);
      const hCr = hashLine(`${s}\r`);
      expect(h1).toBe(h2);
      expect(h1).toBe(hCr);
      expect(h1.length).toBe(2);
      for (const ch of h1) {
        expect(HASH_ALPHABET.includes(ch)).toBe(true);
      }
    }
  });

  test("collision sanity: high uniqueness across 500 distinct lines", () => {
    const seen = new Set();
    for (let i = 0; i < 500; i++) {
      seen.add(hashLine(`line number ${i}: payload_${i * 17}_end`));
    }
    // Birthday paradox for 500 items in 1024 buckets expects ~395 unique values;
    // require at least 340 unique hashes to confirm healthy avalanche distribution.
    expect(seen.size).toBeGreaterThan(340);
  });
});

describe("formatHashlined", () => {
  const sample = ["alpha", "beta", "gamma", "delta", "epsilon"].join("\n") + "\n";

  test("formats 1-based line numbers with matching hashes", () => {
    const out = formatHashlined(sample);
    const rows = out.split("\n");
    expect(rows.length).toBe(5);
    expect(rows[0]).toBe(`1#${hashLine("alpha")}|alpha`);
    expect(rows[4]).toBe(`5#${hashLine("epsilon")}|epsilon`);
  });

  test("slices viewport via startLine, endLine, and maxLines", () => {
    const slice = formatHashlined(sample, { startLine: 2, endLine: 4 });
    expect(slice.split("\n")).toEqual([
      `2#${hashLine("beta")}|beta`,
      `3#${hashLine("gamma")}|gamma`,
      `4#${hashLine("delta")}|delta`,
    ]);

    const capped = formatHashlined(sample, { startLine: 1, maxLines: 2 });
    expect(capped.split("\n")).toEqual([
      `1#${hashLine("alpha")}|alpha`,
      `2#${hashLine("beta")}|beta`,
    ]);

    expect(formatHashlined("", { startLine: 1 })).toBe("");
    expect(formatHashlined(sample, { startLine: 99 })).toBe("");
  });
});

describe("verifyAnchor", () => {
  const lines = ["first", "second", "third", "fourth"];

  test("accepts matching anchor and rejects stale, out-of-range, and malformed anchors", () => {
    const ok = verifyAnchor(lines, `2#${hashLine("second")}`);
    expect(ok).toEqual({ ok: true, lineNum: 2, hash: hashLine("second") });

    const wrongHash = hashLine("second") === "AA" ? "BB" : "AA";
    const stale = verifyAnchor(lines, `2#${wrongHash}`);
    expect(stale.ok).toBe(false);
    expect(stale.actualHash).toBe(hashLine("second"));
    expect(stale.hint).toContain(`> 2#${hashLine("second")}|second`);

    const oob = verifyAnchor(lines, "10#AA");
    expect(oob.ok).toBe(false);
    expect(oob.error).toContain("out of range");

    const bad = verifyAnchor(lines, "not-an-anchor");
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("Invalid anchor");
  });
});

describe("applyHashlineEdits", () => {
  const baseLines = ["line1", "line2", "line3", "line4", "line5", "line6"];
  const baseText = baseLines.join("\n") + "\n";
  const anc = (n) => `${n}#${hashLine(baseLines[n - 1])}`;

  test("replace_line replaces a single line (and supports multi-line expansion)", () => {
    const res = applyHashlineEdits(baseText, [
      { op: "replace_line", anchor: anc(2), content: "LINE_TWO_A\nLINE_TWO_B" },
    ]);
    expect(res.ok).toBe(true);
    expect(res.content).toBe("line1\nLINE_TWO_A\nLINE_TWO_B\nline3\nline4\nline5\nline6\n");
  });

  test("replace_range replaces an inclusive span", () => {
    const res = applyHashlineEdits(baseText, [
      { op: "replace_range", anchor: anc(2), end_anchor: anc(4), content: "REPLACED_BLOCK" },
    ]);
    expect(res.ok).toBe(true);
    expect(res.content).toBe("line1\nREPLACED_BLOCK\nline5\nline6\n");
  });

  test("insert_after inserts lines immediately after anchor (and supports empty file with 0#00)", () => {
    const res = applyHashlineEdits(baseText, [
      { op: "insert_after", anchor: anc(3), content: "insertedA\ninsertedB" },
    ]);
    expect(res.ok).toBe(true);
    expect(res.content).toBe("line1\nline2\nline3\ninsertedA\ninsertedB\nline4\nline5\nline6\n");

    const emptyRes = applyHashlineEdits("", [
      { op: "insert_after", anchor: "0#00", content: "first line" },
    ]);
    expect(emptyRes.ok).toBe(true);
    expect(emptyRes.content).toBe("first line\n");
  });

  test("delete_range deletes single line or multi-line span", () => {
    const single = applyHashlineEdits(baseText, [{ op: "delete_range", anchor: anc(3) }]);
    expect(single.ok).toBe(true);
    expect(single.content).toBe("line1\nline2\nline4\nline5\nline6\n");

    const span = applyHashlineEdits(baseText, [
      { op: "delete_range", anchor: anc(2), end_anchor: anc(5) },
    ]);
    expect(span.ok).toBe(true);
    expect(span.content).toBe("line1\nline6\n");
  });

  test("multi-edit applies bottom-up regardless of input order so line shifts never corrupt earlier edits", () => {
    // Provide edits in top-down order with insertions, deletions, and replacements mixed.
    const res = applyHashlineEdits(baseText, [
      { op: "insert_after", anchor: anc(1), content: "after1_a\nafter1_b" },
      { op: "replace_line", anchor: anc(2), content: "TWO!" },
      { op: "delete_range", anchor: anc(3), end_anchor: anc(4) },
      { op: "replace_range", anchor: anc(5), end_anchor: anc(6), content: "FIVE_AND_SIX" },
    ]);
    expect(res.ok).toBe(true);
    expect(res.applied).toBe(4);
    expect(res.content).toBe("line1\nafter1_a\nafter1_b\nTWO!\nFIVE_AND_SIX\n");
  });

  test("preserves CRLF line endings and no-trailing-newline files", () => {
    const crlf = "a\r\nb\r\nc";
    const res = applyHashlineEdits(crlf, [
      { op: "replace_line", anchor: `2#${hashLine("b")}`, content: "B2" },
    ]);
    expect(res.ok).toBe(true);
    expect(res.content).toBe("a\r\nB2\r\nc");
  });

  test("stale-hash rejection aborts with zero mutation and provides fresh hash hints", () => {
    const badHash = hashLine("line4") === "ZZ" ? "YY" : "ZZ";
    const res = applyHashlineEdits(baseText, [
      { op: "replace_line", anchor: anc(1), content: "SHOULD_NOT_APPLY" },
      { op: "replace_line", anchor: `4#${badHash}`, content: "STALE" },
    ]);
    expect(res.ok).toBe(false);
    expect(res.content).toBe(baseText);
    expect(res.errors.length).toBe(1);
    expect(res.errors[0].actualHash).toBe(hashLine("line4"));
    expect(res.errors[0].hint).toContain(`> 4#${hashLine("line4")}|line4`);
  });

  test("overlapping edits are rejected with zero mutation", () => {
    const res = applyHashlineEdits(baseText, [
      { op: "replace_range", anchor: anc(2), end_anchor: anc(4), content: "X" },
      { op: "delete_range", anchor: anc(3), end_anchor: anc(5) },
    ]);
    expect(res.ok).toBe(false);
    expect(res.content).toBe(baseText);
    expect(res.errors[0].error).toContain("Overlapping");
  });
});

describe("OpenCode tool handlers & plugin registration", () => {
  test("hashline_read and hashline_edit round-trip on disk with atomic write and zero mutation on stale hash", async () => {
    const file = path.join(tmpDir, "sample.txt");
    const original = "one\ntwo\nthree\nfour\n";
    fs.writeFileSync(file, original, "utf8");

    const readOut = await handleHashlineRead({ file_path: file, start_line: 1, end_line: 4 });
    expect(readOut.content).toContain(`2#${hashLine("two")}|two`);

    // Stale edit must NOT touch the file on disk
    const badHash = hashLine("two") === "22" ? "33" : "22";
    const staleOut = await handleHashlineEdit({
      file_path: file,
      edits: [{ op: "replace_line", anchor: `2#${badHash}`, content: "MUTATED" }],
    });
    expect(staleOut.content).toContain("ZERO changes");
    expect(staleOut.content).toContain(`2#${hashLine("two")}|two`);
    expect(fs.readFileSync(file, "utf8")).toBe(original);

    // Valid edit applies atomically
    const okOut = await handleHashlineEdit({
      file_path: file,
      edits: [
        { op: "replace_line", anchor: `2#${hashLine("two")}`, content: "TWO" },
        { op: "insert_after", anchor: `4#${hashLine("four")}`, content: "five" },
      ],
    });
    expect(okOut.content).toContain("Applied 2 edit(s)");
    expect(fs.readFileSync(file, "utf8")).toBe("one\nTWO\nthree\nfour\nfive\n");
  });

  test("plugin default export registers all 3 tools via OpenCode v2 ctx.tool.transform", async () => {
    expect(plugin.id).toBe("hashline-edit");
    const registered = [];
    const mockCtx = {
      tool: {
        async transform(fn) {
          fn({ add: (def) => registered.push(def) });
        },
      },
    };
    await plugin.setup(mockCtx);
    expect(registered.map((t) => t.name).sort()).toEqual([
      "hashline_edit",
      "hashline_read",
      "rlm_analyze",
    ]);
    for (const t of registered) {
      expect(typeof t.description).toBe("string");
      expect(t.input?.type).toBe("object");
      expect(typeof t.execute).toBe("function");
    }
  });
});

describe("rlm_analyze", () => {
  test("analyzes a multi-MB synthetic log file cleanly without loading it into context", async () => {
    const bigLog = path.join(tmpDir, "multi_mb.log");
    // Build a ~2.6 MB synthetic log (40,000 lines)
    const lines = [];
    for (let i = 0; i < 40_000; i++) {
      const level = i % 500 === 0 ? "ERROR" : i % 100 === 0 ? "WARN" : "INFO";
      lines.push(`2026-12-24T16:00:00Z [${level}] worker-${i % 8} request_id=req_${i} latency_ms=${(i % 47) + 1} msg=handled_ok`);
    }
    fs.writeFileSync(bigLog, lines.join("\n") + "\n", "utf8");
    expect(fs.statSync(bigLog).size).toBeGreaterThan(2 * 1024 * 1024);

    const res = await handleRlmAnalyze({
      target_path: bigLog,
      code: `
from collections import Counter
counts = Counter()
with open(TARGET_PATH, "r", encoding="utf-8") as f:
    for line in f:
        if "[ERROR]" in line:
            counts["ERROR"] += 1
        elif "[WARN]" in line:
            counts["WARN"] += 1
        else:
            counts["INFO"] += 1
print(f"ERROR={counts['ERROR']} WARN={counts['WARN']} INFO={counts['INFO']}")
`,
    });
    expect(res.content.trim()).toBe("ERROR=80 WARN=320 INFO=39600");
  });

  test("enforces bounded output cap (<= 12KB) on verbose scripts", async () => {
    const res = await runRlmAnalyze({
      code: `
for i in range(50000):
    print("A" * 100)
`,
    });
    expect(res.truncated).toBe(true);
    expect(Buffer.byteLength(res.output, "utf8")).toBeLessThanOrEqual(DEFAULT_RLM_MAX_OUTPUT_BYTES);
    expect(res.output).toContain("Output truncated");
  });

  test("enforces timeout guard on runaway scripts", async () => {
    const t0 = Date.now();
    const res = await runRlmAnalyze({
      timeoutMs: 400,
      code: `
import time
time.sleep(10)
print("unreachable")
`,
    });
    const elapsed = Date.now() - t0;
    expect(res.ok).toBe(false);
    expect(res.timedOut).toBe(true);
    expect(res.output).toContain("Timed out");
    expect(elapsed).toBeLessThan(3000);
  });

  test("enforces read-only guard against file writes and deletions", async () => {
    const victim = path.join(tmpDir, "do-not-touch.txt");
    fs.writeFileSync(victim, "intact\n", "utf8");

    const writeRes = await runRlmAnalyze({
      targetPath: victim,
      code: `open(TARGET_PATH, "w").write("pwned")`,
    });
    expect(writeRes.ok).toBe(false);
    expect(writeRes.output).toContain("PermissionError");
    expect(fs.readFileSync(victim, "utf8")).toBe("intact\n");

    const delRes = await runRlmAnalyze({
      targetPath: victim,
      code: `import os; os.remove(TARGET_PATH)`,
    });
    expect(delRes.ok).toBe(false);
    expect(delRes.output).toContain("PermissionError");
    expect(fs.existsSync(victim)).toBe(true);
  });

  test("CPython sys.addaudithook blocks all 7 shell/C-API breakouts with zero files created", async () => {
    const breakouts = [
      {
        name: "os.system",
        target: path.join(tmpDir, "pwn_os_system.txt"),
        code: (p) => `import os; os.system("touch " + ${JSON.stringify(p)})`,
      },
      {
        name: "subprocess.run",
        target: path.join(tmpDir, "pwn_subprocess.txt"),
        code: (p) => `import subprocess; subprocess.run(["touch", ${JSON.stringify(p)}])`,
      },
      {
        name: "os.popen",
        target: path.join(tmpDir, "pwn_popen.txt"),
        code: (p) => `import os; os.popen("touch " + ${JSON.stringify(p)}).read()`,
      },
      {
        name: "os.open(O_WRONLY|O_CREAT)",
        target: path.join(tmpDir, "pwn_os_open.txt"),
        code: (p) => `import os; fd = os.open(${JSON.stringify(p)}, os.O_WRONLY | os.O_CREAT, 0o600); os.write(fd, b"x"); os.close(fd)`,
      },
      {
        name: "io.FileIO('w')",
        target: path.join(tmpDir, "pwn_fileio.txt"),
        code: (p) => `import io; io.FileIO(${JSON.stringify(p)}, "w").write(b"x")`,
      },
      {
        name: "_io.open('w')",
        target: path.join(tmpDir, "pwn_c_io_open.txt"),
        code: (p) => `import _io; _io.open(${JSON.stringify(p)}, "w").write("x")`,
      },
      {
        name: "exec(__import__('subprocess').run(...))",
        target: path.join(tmpDir, "pwn_exec_subprocess.txt"),
        code: (p) => `exec("__import__('subprocess').run(['touch', " + repr(${JSON.stringify(p)}) + "])")`,
      },
    ];

    for (const b of breakouts) {
      const res = await runRlmAnalyze({
        targetPath: tmpDir,
        code: b.code(b.target),
      });
      expect(res.ok).toBe(false);
      expect(res.output).toContain("PermissionError");
      expect(fs.existsSync(b.target)).toBe(false);
    }
  });
});

describe("hashline-edit safety regressions", () => {
  test("rejects insert_after whose anchor falls inside delete_range or replace_range in same batch", () => {
    const content = "l1\nl2\nl3\nl4\nl5\n";
    const h = (n, txt) => `${n}#${hashLine(txt)}`;

    const delOverlap = applyHashlineEdits(content, [
      { op: "delete_range", anchor: h(2, "l2"), end_anchor: h(4, "l4") },
      { op: "insert_after", anchor: h(3, "l3"), content: "inserted" },
    ]);
    expect(delOverlap.ok).toBe(false);
    expect(delOverlap.errors[0].error).toContain("Overlapping");

    const repOverlap = applyHashlineEdits(content, [
      { op: "replace_range", anchor: h(2, "l2"), end_anchor: h(4, "l4"), content: "rep" },
      { op: "insert_after", anchor: h(2, "l2"), content: "inserted" },
    ]);
    expect(repOverlap.ok).toBe(false);
    expect(repOverlap.errors[0].error).toContain("Overlapping");
  });

  test("writeFileAtomic preserves symlinks and fails cleanly on read-only (0444) files", () => {
    const realFile = path.join(tmpDir, "real-target.txt");
    const linkFile = path.join(tmpDir, "symlink-target.txt");
    fs.writeFileSync(realFile, "before\n", "utf8");
    fs.symlinkSync(realFile, linkFile);

    writeFileAtomic(linkFile, "after\n");
    expect(fs.lstatSync(linkFile).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(realFile, "utf8")).toBe("after\n");

    const roFile = path.join(tmpDir, "readonly.txt");
    fs.writeFileSync(roFile, "immutable\n", "utf8");
    fs.chmodSync(roFile, 0o444);
    try {
      expect(() => writeFileAtomic(roFile, "overwritten\n")).toThrow();
      expect(fs.readFileSync(roFile, "utf8")).toBe("immutable\n");
    } finally {
      fs.chmodSync(roFile, 0o644);
    }
  });
});
