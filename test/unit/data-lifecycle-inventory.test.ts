import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LAYERS,
  crossCheck,
  dataStatements,
  parseAppendixSection,
  splitSql,
  tableCells,
} from "../../scripts/data-lifecycle/inventory.js";

/**
 * D-003's appendix (M71 T71.1 AC1 to AC3).
 *
 * Both sections were held to lists `scripts/data-lifecycle/inventory.ts`
 * derived from the code, and both are frozen records now, each held to
 * itself: one row per id, each with a destination, and the count it was
 * frozen at. The seed's steps since the seed was retired (M71 T71.11); the
 * migration statements since the squash replaced the chain with a baseline
 * that writes no rows (M73 T73.6).
 */

/** The retired seed's steps, as T71.1 inventoried them and T71.4 to T71.10 moved them. */
const FROZEN_SEED_STEPS = 49;

/** The chain's statements that wrote rows, as the squash left them: 105 in 61 migrations. */
const FROZEN_MIGRATION_STATEMENTS = 105;

/** Each id once, and each row naming where it went: a record that names no destination is not one. */
function heldToItself(rows: ReturnType<typeof parseAppendixSection>): void {
  expect(crossCheck([...new Set(rows.map((row) => row.id))], rows)).toEqual({
    missing: [],
    extra: [],
    repeated: [],
  });
  const nowhere = rows.filter((row) => !(row.cells.at(-1) ?? "").trim());
  expect(nowhere.map((row) => row.id)).toEqual([]);
}

const REPO = join(import.meta.dirname, "../..");
const ADR = readFileSync(join(REPO, "docs/decisions/D-003-data-lifecycle.md"), "utf8");
const seedRows = parseAppendixSection(ADR, "### A. Seed steps");
const statementRows = parseAppendixSection(ADR, "### B. Migration statements");

describe("D-003's appendix (M71 T71.1)", () => {
  it("lists every seed step exactly once (AC1)", () => {
    // Frozen: the count is the record's, and a row lost or added is an edit to
    // history rather than to the code.
    expect(seedRows).toHaveLength(FROZEN_SEED_STEPS);
    expect(seedRows.map((row) => row.id)).toContain(
      "src/services/notifications/events/sync.ts#syncNotificationEvents",
    );
    heldToItself(seedRows);
  });

  it("lists every migration statement that wrote rows exactly once (AC2)", () => {
    // Frozen at the squash (M73 T73.6): the chain these rows list is one
    // baseline now, which writes no rows, so the record is held to itself.
    expect(statementRows).toHaveLength(FROZEN_MIGRATION_STATEMENTS);
    expect(statementRows.map((row) => row.id)).toContain("20260822140000_roles_as_data#1");
    heldToItself(statementRows);
  });

  it("gives every row a layer from D71.1, and an owner", () => {
    const unknown = [...seedRows, ...statementRows].filter(
      (row) =>
        row.layers.some((layer) => !(LAYERS as readonly string[]).includes(layer)) ||
        !/kernel|content|commerce|engagement/.test(row.owner),
    );
    expect(unknown.map((row) => `${row.id}: ${row.layers.join(" + ")} / ${row.owner}`)).toEqual([]);
  });

  it("names the stable key and both field modes of every reference row (AC3)", () => {
    const vague = [...seedRows, ...statementRows]
      .filter((row) => row.layers.includes("reference"))
      .filter((row) => {
        const detail = row.cells.join(" ");
        // A row that is the same definition as another may say so instead.
        if (/the same definition as/.test(detail)) return false;
        return !(/key:/.test(detail) && /converge:/.test(detail) && /default:/.test(detail));
      });
    expect(vague.map((row) => row.id)).toEqual([]);
  });

  it("says why a fresh database needs nothing from each backfill (T71.5 AC2)", () => {
    const silent = statementRows
      .filter((row) => row.layers.includes("backfill"))
      .filter((row) => (row.cells[3] ?? "").trim().length < 20);
    expect(silent.map((row) => row.id)).toEqual([]);
  });

  it("keeps AC4's two items on the not-decided list", () => {
    const notDecided = ADR.slice(ADR.indexOf("## Not decided here"), ADR.indexOf("## Appendix"));
    expect(notDecided).toContain("OD11");
    expect(notDecided).toContain("IDEA-P1.2");
  });
});

describe("the SQL splitter", () => {
  it("ends a statement at a semicolon, and only outside comments, quotes and dollar bodies", () => {
    const sql = [
      "-- a comment; with a semicolon",
      'INSERT INTO "a" ("x") VALUES (\'one; two\');',
      "/* block; comment */ UPDATE b SET y = 'it''s; fine';",
      "DO $$ BEGIN UPDATE c SET z = 1; END $$;",
      'CREATE TABLE "d;e" (id int);',
    ].join("\n");
    expect(splitSql(sql)).toEqual([
      'INSERT INTO "a" ("x") VALUES (\'one; two\')',
      "UPDATE b SET y = 'it''s; fine'",
      "DO $$ BEGIN UPDATE c SET z = 1; END $$",
      'CREATE TABLE "d;e" (id int)',
    ]);
  });

  it("counts the statements that write, and not a block that only mentions a write", () => {
    const sql = [
      'INSERT INTO "a" VALUES (1);',
      "DELETE FROM b WHERE true;",
      "WITH x AS (SELECT 1) INSERT INTO c SELECT * FROM x;",
      "DO $$ BEGIN RAISE EXCEPTION 'move or delete them first'; END $$;",
      "DO $$ BEGIN UPDATE d SET y = 2; END $$;",
      "CREATE FUNCTION f() RETURNS trigger AS $$ BEGIN INSERT INTO e VALUES (1); END $$ LANGUAGE plpgsql;",
      "SELECT 1;",
    ].join("\n");
    expect(dataStatements(sql).map((s) => `${s.kind} ${s.table}`)).toEqual([
      "INSERT a",
      "DELETE b",
      "WITH c",
      "DO d",
    ]);
  });

  it("reads a table row's cells, keeping a pipe inside a code span", () => {
    expect(tableCells("| `a|b` | reference | kernel |")).toEqual(["`a|b`", "reference", "kernel"]);
  });
});
