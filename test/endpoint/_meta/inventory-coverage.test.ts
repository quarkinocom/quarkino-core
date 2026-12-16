import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Every endpoint has its scenario document and a test that names it (#1334).
 *
 * `gen:inventory` prints `772 endpoints (765 documented, 765 tested)` and its
 * check passes on that line: it holds the inventory to the surface, not the
 * surface to its documents. Six routes were added with tests whose document
 * was never written, and one with no endpoint test at all, and nothing said so.
 *
 * Read from the generated inventory, which `gen:inventory:check` keeps equal
 * to the surface: a row whose progress cell has an open `scen` or `tests` box
 * is an endpoint a reader cannot find the contract of. `npm run gen:scenarios`
 * scaffolds the document; the test is a `describe("METHOD /path — …")`.
 */

const rows = readFileSync("docs/endpoints/INVENTORY.md", "utf8")
  .split("\n")
  .filter((line) => /^\| (GET|POST|PUT|PATCH|DELETE) \//.test(line))
  .map((line) => {
    const cells = line.split("|").map((cell) => cell.trim());
    return { id: cells[1]!, progress: cells.find((cell) => cell.includes("scen")) ?? "" };
  });

describe("the endpoint inventory has no undocumented or untested row", () => {
  it("reads a real population", () => {
    expect(rows.length).toBeGreaterThan(700);
    expect(rows.every((row) => /[☑☐] scen · [☑☐] tests/.test(row.progress))).toBe(true);
  });

  it("every endpoint has a scenario document", () => {
    expect(rows.filter((row) => row.progress.includes("☐ scen")).map((row) => row.id)).toEqual([]);
  });

  it("every endpoint is named by a test", () => {
    expect(rows.filter((row) => row.progress.includes("☐ tests")).map((row) => row.id)).toEqual([]);
  });
});
