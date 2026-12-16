import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * D-005 held to what it maps (M74 T74.1): every decision and acceptance
 * criterion of #1149 has a row, and every task a row names exists in the
 * breakdown, with the AC numbers it cites. A mapping that names `T74.4 AC9`
 * when T74.4 has eight criteria is a mapping nobody checked.
 */

const ROOT = join(import.meta.dirname, "../..");
const ADR = readFileSync(join(ROOT, "docs/decisions/D-005-versions-and-upgrades.md"), "utf8");
const BREAKDOWN = readFileSync(join(ROOT, "docs/milestones/M74-release-engineering.md"), "utf8");

const table = /## #1149, decision by decision\n[\s\S]*?\n((?:\|.*\|\n)+)/.exec(ADR)?.[1] ?? "";
const rows = table
  .split("\n")
  .filter((line) => /^\| (?:D|AC)\d/.test(line))
  .map((line) => line.split("|").map((cell) => cell.trim()));

/** Each M74 task's number of acceptance criteria, read from the breakdown. */
const criteria = new Map<string, number>();
for (const [, id, body] of BREAKDOWN.matchAll(
  /^### (T74\.\d+) — [\s\S]*?\n([\s\S]*?)(?=^### |^---$)/gm,
)) {
  const section = /\*\*Acceptance Criteria \(AC\):\*\*\n([\s\S]*?)\*\*Definition of Done/.exec(
    body!,
  );
  criteria.set(id!, [...(section?.[1] ?? "").matchAll(/^(\d+)\. /gm)].length);
}

describe("D-005 maps #1149 (T74.1 AC1)", () => {
  it("has one row for each of D1–D7 and AC1–AC8, and no other", () => {
    expect(rows.map((row) => row[1])).toEqual([
      ...["D1", "D2", "D3", "D4", "D5", "D6", "D7"],
      ...["AC1", "AC2", "AC3", "AC4", "AC5", "AC6", "AC7", "AC8"],
    ]);
  });

  it("names, in every row, a task that exists, with criteria it has", () => {
    expect(criteria.size, "the breakdown's tasks were not read").toBe(11);
    const problems: string[] = [];
    for (const row of rows) {
      const satisfied = row[3] ?? "";
      const tasks = [...satisfied.matchAll(/T74\.(\d+)((?: AC\d+(?:–AC\d+)?,?)*)/g)];
      if (tasks.length === 0 && !/M7[35]/.test(satisfied))
        problems.push(`${row[1]}: names no task`);
      for (const [, n, acs] of tasks) {
        const id = `T74.${n}`;
        const count = criteria.get(id);
        if (count === undefined) {
          problems.push(`${row[1]}: ${id} is not a task`);
          continue;
        }
        for (const [, number] of (acs ?? "").matchAll(/AC(\d+)/g)) {
          if (Number(number) > count) problems.push(`${row[1]}: ${id} has no AC${number}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("names exactly the three deviations the breakdown approved", () => {
    const deviations = rows
      .filter((row) => /\*\*deviation/i.test(row[3] ?? ""))
      .map((row) => row[1]);
    expect(deviations).toEqual(["D2", "D4", "D7", "AC1", "AC4"]);
    expect(ADR).toMatch(/The \*\*deviations\*\* are three: the `package\.json` write-back/);
  });
});

describe("D-005's other criteria (T74.1 AC2–AC5)", () => {
  it("defines experimental for the module API: no promise, a minor with a note", () => {
    expect(ADR).toMatch(/"Experimental" means: no SemVer promise/);
    expect(ADR).toMatch(/released as a \*\*minor\*\*, and its release notes carry an upgrade note/);
  });

  it("cites GitLab and Conventional Commits, and marks its inferences", () => {
    for (const source of [
      "https://docs.gitlab.com/update/upgrade_paths/",
      "https://docs.gitlab.com/policy/maintenance/",
      "https://docs.gitlab.com/administration/packages/container_registry/",
      "https://www.conventionalcommits.org/en/v1.0.0/",
    ]) {
      expect(ADR).toContain(source);
    }
    expect(ADR).toContain("**[inference]**");
  });

  it("says deleting a tag frees no disk without garbage collection, and what is known of it here", () => {
    expect(ADR).toMatch(/\*\*Deleting a tag frees no disk by itself\.\*\*/);
    expect(ADR).toMatch(/\*\*On the company's GitLab, unconfirmed\.\*\*/);
  });

  it("defines the development version's rule, which T74.7 AC6 tests", () => {
    expect(ADR).toMatch(/### 7\. A development build's version: `0\.0\.0-development`/);
    expect(ADR).toMatch(/has \*\*no place in the release order\.\*\*/);
    expect(BREAKDOWN).toMatch(
      /6\. Given an installed version of `0\.0\.0-development`, then preflight applies the rule D-005 defines/,
    );
  });
});
