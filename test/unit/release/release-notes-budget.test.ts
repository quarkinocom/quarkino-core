import { describe, expect, it } from "vitest";
import { fitNotes, NOTES_BUDGET } from "../../../scripts/release/notes.mjs";

/**
 * GitHub refuses a release body over 125,000 characters. 1.0.0-rc.2's commit
 * notes were 136,311, and its release was refused after the tag was pushed.
 * `scripts/release/notes.mjs` keeps them to a budget that leaves the upgrade
 * notes room.
 */

const REPO = "https://github.com/quarkinocom/quarkino-core";
const line = (n: number) =>
  `* **admin:** change number ${n} says what is now true ([${"a".repeat(6)}${n % 10}](${REPO}/commit/${"a".repeat(39)}${n % 10})), references [#${n}](${REPO}/issues/${n})`;
const notes = (count: number) =>
  `## [1.0.0-rc.2](${REPO}/compare/v1.0.0-rc.1...v1.0.0-rc.2)\n\n### Features\n\n` +
  Array.from({ length: count }, (_, n) => line(n)).join("\n") +
  "\n";
const compareUrl = `${REPO}/compare/v1.0.0-rc.1...v1.0.0-rc.2`;

describe("the commit notes fit a GitHub release", () => {
  it("leaves notes under the budget exactly as they are", () => {
    const small = notes(10);
    expect(fitNotes(small, { compareUrl })).toBe(small);
  });

  it("drops the commit links first, and keeps every change and its issue link", () => {
    const big = notes(600);
    expect(big.length).toBeGreaterThan(NOTES_BUDGET);
    const fitted = fitNotes(big, { compareUrl });
    expect(fitted.length).toBeLessThanOrEqual(NOTES_BUDGET);
    expect(fitted).not.toContain("/commit/");
    expect(fitted.match(/^\* /gm)).toHaveLength(600);
    expect(fitted).toContain(`[#599](${REPO}/issues/599)`);
  });

  it("ends at a whole line with the comparison when even that is too long, and says how many it left out", () => {
    const huge = notes(2000);
    const fitted = fitNotes(huge, { compareUrl });
    expect(fitted.length).toBeLessThanOrEqual(NOTES_BUDGET);
    const kept = fitted.match(/^\* /gm)?.length ?? 0;
    expect(kept).toBeGreaterThan(0);
    expect(fitted).toContain(`…and ${2000 - kept} more: the full list is ${compareUrl}.`);
    for (const each of fitted.split("\n").filter((l) => l.startsWith("* "))) {
      expect(each).toMatch(/references \[#\d+\]\([^)]+\)$/);
    }
  });

  it("leaves room for the upgrade notes under GitHub's 125,000 characters", () => {
    expect(NOTES_BUDGET).toBeLessThanOrEqual(125_000 - 20_000);
  });
});
