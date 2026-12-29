import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";

const expectations = {
  verifier: [64, 48],
  "code-reviewer": [48, 36],
  "comment-sicko": [48, 36],
  "database-reviewer": [48, 36],
  "security-reviewer": [48, 36],
  "thermo-quality-review": [48, 36],
  "thermo-review": [48, 36],
  explorer: [24, 18],
  "docs-lookup": [24, 18],
};

for (const [agent, [steps, checkpoint]] of Object.entries(expectations)) {
  test(`${agent} reserves a final reporting checkpoint`, () => {
    const source = readFileSync(new URL(`../agents/${agent}.md`, import.meta.url), "utf8");
    expect(source).toMatch(new RegExp(`^steps: ${steps}$`, "m"));
    expect(source).toContain(`return the report by step ${checkpoint}, even if incomplete`);
    expect(source).toContain("never end with only an intention to investigate");
  });
}
