// bun test config/tests/verify_downgrade_stubs.test.mjs
// Tests for omniroute/omni-code skip blind spot, downgraded session enforcement,
// async deterministic stub detector, GUI visual guardrail, and cross-family verifier routing.
import { describe, test, expect } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { isStrong, _clearStrongCache } from "../plugins/context-engine/strong-model.mjs";
import {
  shouldSkipReview,
  detectIntroducedStubs,
  stubNudge,
  check,
  needsReview,
} from "../plugins/verify-claims/index.js";

const CFG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const BASE_POLICY = {
  version: 1,
  routingProfile: "subscription-saver",
  providers: ["opencode", "omniroute", "anthropic", "openai", "google-ai-plan"],
  localModels: [],
  nonFreeModels: [],
  paidModels: [],
  paidActions: [],
  strongModels: [],
  weakModels: [],
};

describe("omniroute/omni-code skip blind spot & downgraded sessions", () => {
  test("isStrong never blindly treats omniroute/omni-code or omniroute/* proxy routes as frontier strong models", () => {
    _clearStrongCache();
    expect(isStrong("omniroute/omni-code", BASE_POLICY)).toBe(false);
    expect(isStrong("omniroute/omni-review", BASE_POLICY)).toBe(false);
    expect(isStrong("omniroute/omni-quick", BASE_POLICY)).toBe(false);
    expect(isStrong("omniroute/auto/best-reasoning", BASE_POLICY)).toBe(false);
    expect(isStrong("omniroute/agy/claude-opus-4-6-thinking", BASE_POLICY)).toBe(false);

    // True frontier paid/direct models remain strong
    expect(isStrong("anthropic/claude-opus-5.5", BASE_POLICY)).toBe(true);
    expect(isStrong("openai/gpt-6.3-astra", BASE_POLICY)).toBe(true);
    expect(isStrong("google/gemini-4-carbon", BASE_POLICY)).toBe(true);
    expect(isStrong("opencode/muse-ember-1.1-free", BASE_POLICY)).toBe(false);
  });

  test("shouldSkipReview returns false for omniroute/* proxy routes and for downgraded sessions", () => {
    const prev = globalThis.__zenithDowngradedSessions;
    try {
      globalThis.__zenithDowngradedSessions = new Set(["sess-downgraded"]);

      // Proxy/combo routes NEVER skip verification
      expect(shouldSkipReview("omniroute/omni-code", "sess-clean", BASE_POLICY)).toBe(false);
      expect(shouldSkipReview("omniroute/omni-code", BASE_POLICY)).toBe(false);
      expect(shouldSkipReview("omniroute/omni-review", "sess-clean", BASE_POLICY)).toBe(false);
      expect(
        shouldSkipReview("omniroute/omni-code", "sess-clean", {
          ...BASE_POLICY,
          strongModels: ["omniroute/omni-code"],
        })
      ).toBe(false);

      // Non-downgraded frontier/paid models skip verification
      expect(shouldSkipReview("anthropic/claude-opus-5.5", "sess-clean", BASE_POLICY)).toBe(true);
      expect(shouldSkipReview("openai/gpt-6.3-astra", "sess-clean", BASE_POLICY)).toBe(true);
      expect(shouldSkipReview("google-ai-plan/gemini-3-pro", "sess-clean", BASE_POLICY)).toBe(true);

      // Downgraded sessions NEVER skip verification even on frontier/paid models
      expect(shouldSkipReview("anthropic/claude-opus-5.5", "sess-downgraded", BASE_POLICY)).toBe(false);
      expect(shouldSkipReview("openai/gpt-6.3-astra", "sess-downgraded", BASE_POLICY)).toBe(false);
      expect(shouldSkipReview("google-ai-plan/gemini-3-pro", "sess-downgraded", BASE_POLICY)).toBe(false);

      // check() and needsReview() respect sessionID downgrade status
      const turn = [
        { type: "user", id: "u1", text: "fix the auth bug", time: { created: 1_800_000_000_000 } },
        {
          type: "assistant",
          agent: "build",
          model: { providerID: "anthropic", id: "claude-opus-5.5" },
          content: [
            { type: "tool", name: "shell", state: { status: "completed", input: { command: "cat auth.js" }, metadata: { exit: 0 } } },
            { type: "text", text: "Fixed it." },
          ],
        },
      ];
      expect(check(turn, { sessionID: "sess-clean" })).toBeNull();
      expect(needsReview(turn, { sessionID: "sess-clean" })).toBe(false);
      expect(check(turn, { sessionID: "sess-downgraded" })).not.toBeNull();
      expect(needsReview(turn, { sessionID: "sess-downgraded" })).toBe(true);
    } finally {
      if (prev === undefined) delete globalThis.__zenithDowngradedSessions;
      else globalThis.__zenithDowngradedSessions = prev;
    }
  });
});

describe("async deterministic stub detector", () => {
  test("catches stub markers on claimed completion and reports exact file:line", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-stubs-"));
    try {
      const rsFile = path.join(dir, "src", "handler.rs");
      const pyFile = path.join(dir, "src", "worker.py");
      const jsFile = path.join(dir, "src", "api.js");
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });

      fs.writeFileSync(
        rsFile,
        [
          "pub fn handle() {",
          "    let x = 1;",
          "    todo!()",
          "}",
          "pub fn fallback() {",
          "    unimplemented!()",
          "}",
        ].join("\n")
      );
      fs.writeFileSync(
        pyFile,
        [
          "def run():",
          "    # TODO: implement real sync",
          "    raise NotImplementedError('not yet implemented')",
        ].join("\n")
      );
      fs.writeFileSync(
        jsFile,
        [
          "export function fetchUser() {",
          "  // placeholder implementation",
          '  throw new Error("not implemented");',
          "}",
          "export function realHelper() {",
          "  // TODO: implement retry logic",
          "  return 42;",
          "}",
        ].join("\n")
      );

      const hits = await detectIntroducedStubs(
        ["src/handler.rs", "src/worker.py", "src/api.js"],
        "Done! Implemented the handler, worker, and API endpoints.",
        dir
      );

      const locs = hits.map((h) => `${h.file}:${h.line}`);
      expect(locs).toContain("src/handler.rs:3");
      expect(locs).toContain("src/handler.rs:6");
      expect(locs).toContain("src/worker.py:2");
      expect(locs).toContain("src/worker.py:3");
      expect(locs).toContain("src/api.js:2");
      expect(locs).toContain("src/api.js:3");
      expect(locs).toContain("src/api.js:6");

      const nudge = stubNudge(hits, 1);
      expect(nudge).toMatch(/src\/handler\.rs:3/);
      expect(nudge).toMatch(/todo!\(\)/);
      expect(nudge).toMatch(/explicitly disclose/i);

      // No completion claim or negated completion claim -> does not block
      expect(
        await detectIntroducedStubs(["src/handler.rs"], "Still investigating the handler design.", dir)
      ).toEqual([]);
      expect(
        await detectIntroducedStubs(["src/handler.rs"], "Not done yet — left todo!() for the next pass.", dir)
      ).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("ignores non-stub code, CSS ::placeholder, gtk_entry_set_placeholder_text, const placeholder = ..., HTML attrs, test files, and meta comments", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-stubs-clean-"));
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.mkdirSync(path.join(dir, "tests"), { recursive: true });

      fs.writeFileSync(
        path.join(dir, "src", "form.jsx"),
        [
          "export function SearchBox() {",
          "  const placeholder = getDefaultLabel();",
          '  return <input type="text" placeholder="Search items..." />;',
          "}",
          "// stub detector meta comment: todo!() and placeholder are checked by detectIntroducedStubs",
        ].join("\n")
      );
      fs.writeFileSync(
        path.join(dir, "src", "styles.css"),
        "input::placeholder { color: #888; opacity: 1; }\n"
      );
      fs.writeFileSync(
        path.join(dir, "src", "entry.c"),
        'gtk_entry_set_placeholder_text(GTK_ENTRY(entry), "Filter...");\n'
      );
      fs.writeFileSync(
        path.join(dir, "tests", "stub_fixture.test.mjs"),
        'const fixture = "todo!() unimplemented!() not yet implemented placeholder";\n'
      );
      fs.writeFileSync(
        path.join(dir, "src", "widget.spec.ts"),
        'throw new Error("not implemented");\n'
      );

      const hits = await detectIntroducedStubs(
        ["src/form.jsx", "src/styles.css", "src/entry.c", "tests/stub_fixture.test.mjs", "src/widget.spec.ts"],
        "All set! Implemented the search box, styles, GTK entry, and tests.",
        dir
      );
      expect(hits).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("uses git diff HEAD to catch both unstaged and staged stubs while ignoring untouched pre-existing stubs", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-stubs-git-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });

      const file = path.join(dir, "app.rs");
      fs.writeFileSync(
        file,
        [
          "fn legacy() {",
          "    // placeholder from old commit",
          "}",
          "fn active() {",
          '    println!("ok");',
          "}",
        ].join("\n") + "\n"
      );
      execFileSync("git", ["add", "app.rs"], { cwd: dir });
      execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir });

      // Edit only line 5 without adding stubs -> pre-existing line 2 placeholder is ignored
      fs.writeFileSync(
        file,
        [
          "fn legacy() {",
          "    // placeholder from old commit",
          "}",
          "fn active() {",
          '    println!("updated");',
          "}",
        ].join("\n") + "\n"
      );
      expect(await detectIntroducedStubs(["app.rs"], "Fixed active()!", dir)).toEqual([]);

      // Introduce a new stub on line 6 (unstaged)
      fs.writeFileSync(
        file,
        [
          "fn legacy() {",
          "    // placeholder from old commit",
          "}",
          "fn active() {",
          '    println!("updated");',
          "    todo!()",
          "}",
        ].join("\n") + "\n"
      );
      const unstagedHits = await detectIntroducedStubs(["app.rs"], "Implemented active()!", dir);
      expect(unstagedHits).toHaveLength(1);
      expect(unstagedHits[0].file).toBe("app.rs");
      expect(unstagedHits[0].line).toBe(6);
      expect(unstagedHits[0].marker).toBe("todo!()");

      // Stage the file -> git diff HEAD must STILL catch the staged stub!
      execFileSync("git", ["add", "app.rs"], { cwd: dir });
      const stagedHits = await detectIntroducedStubs(["app.rs"], "Implemented active()!", dir);
      expect(stagedHits).toHaveLength(1);
      expect(stagedHits[0].file).toBe("app.rs");
      expect(stagedHits[0].line).toBe(6);
      expect(stagedHits[0].marker).toBe("todo!()");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("guardrails & cross-family verifier routing", () => {
  test("playbooks.json contains [GUARDRAIL] GUI visual verification rule and verifier/code-reviewer avoid flash models", () => {
    const pb = JSON.parse(fs.readFileSync(path.join(CFG_DIR, "playbooks.json"), "utf-8"));
    const guiPb = pb.playbooks?.["gui-visual-verify"];
    expect(guiPb).toBeTruthy();
    expect(guiPb.title).toMatch(/\[GUARDRAIL\]/);
    const checklistText = guiPb.checklist.join("\n");
    expect(checklistText).toMatch(/grim|hyprctl/i);
    expect(checklistText).toMatch(/bin\/see/i);
    expect(checklistText).toMatch(/clipping.*overlap.*alignment/i);

    for (const agentFile of ["verifier.md", "code-reviewer.md"]) {
      const body = fs.readFileSync(path.join(CFG_DIR, "agents", agentFile), "utf-8");
      const modelLine = body.match(/^model:\s*(.+)$/m)?.[1]?.trim() || "";
      expect(modelLine.length).toBeGreaterThan(0);
      expect(modelLine).not.toMatch(/flash|lite|mini|quick|explore|muse-ember/i);
      expect(body).toMatch(/different model family/i);
    }
  });

  test("verify-claims/index.js resolves ev?.directory, uses windowsHide + cross-platform python", () => {
    const src = fs.readFileSync(path.join(CFG_DIR, "plugins", "verify-claims", "index.js"), "utf-8");
    expect(src).toContain("ev?.directory");
    expect(src).toContain("windowsHide: true");
    expect(src).toContain('process.platform === "win32" ? "python" : "python3"');
  });
});
