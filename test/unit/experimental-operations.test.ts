import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Every experimental operation under `/admin` has a row in
 * `docs/admin-panel/experimental.md`, which says when it becomes stable (#92).
 *
 * The panel builds the settled ones first, and thirty-two had no row. A row
 * names paths with how many operations it speaks for, so a new operation under
 * a path that already has a row is noticed too.
 */
interface Document {
  paths: Record<string, Record<string, { operationId?: string; "x-stability"?: string }>>;
}

const read = (path: string) => readFileSync(path, "utf8");
const document = JSON.parse(read("docs/endpoints/openapi.json")) as Document;

const operations = Object.entries(document.paths).flatMap(([path, methods]) =>
  Object.values(methods)
    .filter((operation) => operation["x-stability"] === "experimental")
    .map((operation) => ({ path: path.replace(/\/$/, ""), id: operation.operationId ?? "" })),
);

/** The paths of the table's first column, each with the count written after it. */
const rows = read("docs/admin-panel/experimental.md")
  .split("\n")
  .filter((line) => line.startsWith("| `/"))
  .flatMap((line) => [...line.split("|")[1]!.matchAll(/`(\/[^`]+)` \((\d+)\)/g)])
  .map(([, path, count]) => ({ path: path!, count: Number(count) }))
  .filter(({ path }) => path.startsWith("/admin"));

/** The row that speaks for an operation: the longest path it lies under. */
const rowOf = (path: string) =>
  rows
    .filter((row) => path === row.path || path.startsWith(`${row.path}/`))
    .sort((a, b) => b.path.length - a.path.length)[0];

describe("docs/admin-panel/experimental.md", () => {
  const admin = operations.filter(({ path }) => path.startsWith("/admin"));

  it("has a row for every experimental operation under /admin", () => {
    expect(admin.length, "the document names no experimental operation").toBeGreaterThan(50);
    expect(admin.filter(({ path }) => !rowOf(path)).map(({ id, path }) => `${id} ${path}`)).toEqual(
      [],
    );
  });

  it("counts them right, and keeps no row for operations that are gone or stable", () => {
    const counted = rows.map((row) => ({
      path: row.path,
      count: admin.filter(({ path }) => rowOf(path) === row).length,
    }));
    expect(rows).toEqual(counted);
  });
});
