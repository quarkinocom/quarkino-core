import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEPENDS_ON, renderFindings, schemaTables } from "../../scripts/db-check/check.js";
import { CANNOT_EXPRESS } from "../../scripts/db-check/lists.js";
import {
  BASELINE,
  INVARIANTS,
  checkAnalyze,
  checkContractOf,
  checkOnline,
  checkModuleMigrations,
  checkNaming,
  type Migration,
} from "../../scripts/db-check/migrations.js";
import { contractByTable, readContract } from "../../scripts/data-contract/contract.js";
import { readSchemaSources } from "../../src/data/models/schema-source.js";
import { modelOwner } from "../../src/services/authz/scoped-tables.js";
import { MIGRATIONS_PAGE, pageAnchors, pageExamples } from "../helpers/migrations-page.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * `docs/migrations.md` held to the checker it documents (M73 T73.7): every
 * invariant's section exists and the report prints it (AC2), the warning about
 * `prisma migrate dev` names what it would write and the command to use
 * instead (AC4), and the page's own examples pass the invariants they
 * illustrate, and fail them when their header goes (AC5).
 */

const REPO = join(import.meta.dirname, "../..");
const PAGE = readFileSync(MIGRATIONS_PAGE, "utf8");
const EXAMPLES = pageExamples(PAGE);
const example = (id: string) => {
  const found = EXAMPLES.get(id);
  if (!found) throw new Error(`docs/migrations.md has no example "${id}"`);
  return found;
};
const asMigration = (id: string): Migration => ({ name: example(id).name!, sql: example(id).sql });
const withoutFirstLine = (migration: Migration): Migration => ({
  ...migration,
  sql: migration.sql.split("\n").slice(1).join("\n"),
});

describe("every db:check failure names its section (AC2)", () => {
  it("has a heading on the page for each of the ten invariants", () => {
    const anchors = pageAnchors(PAGE);
    expect(Object.keys(INVARIANTS)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    const missing = Object.entries(INVARIANTS)
      .filter(([, section]) => !anchors.has(section.anchor))
      .map(([invariant, section]) => `${invariant}: #${section.anchor}`);
    expect(missing).toEqual([]);
  });

  it("prints the section beside the findings of each invariant", () => {
    const lines = renderFindings("Failures:", [
      {
        invariant: 7,
        migration: "20261001000000_rewrite",
        message: "rewrites …",
        severity: "fail",
      },
      { invariant: 4, migration: "20261001000100_Bad", message: "is not …", severity: "fail" },
      { invariant: 4, migration: "20261001000200_Worse", message: "is not …", severity: "fail" },
    ]);
    expect(lines).toEqual([
      "",
      "Failures:",
      `  [4] ${INVARIANTS[4]!.title} — docs/migrations.md#${INVARIANTS[4]!.anchor}`,
      "      20261001000100_Bad is not …",
      "      20261001000200_Worse is not …",
      `  [7] ${INVARIANTS[7]!.title} — docs/migrations.md#${INVARIANTS[7]!.anchor}`,
      "      20261001000000_rewrite rewrites …",
    ]);
  });
});

describe("the warning about prisma migrate dev (AC4)", () => {
  const section = /### Why not `npm run prisma:migrate`\n([\s\S]*?)\n### /.exec(PAGE)?.[1] ?? "";

  it("says what it is, names every object it would undo, and names the command to use", () => {
    expect(section).toContain("`prisma migrate dev`");
    for (const entry of CANNOT_EXPRESS) {
      expect(section, entry.object).toContain(entry.object.split(".")[1]);
    }
    expect(section).toContain("`npm run db:migration`");
    const scripts = (
      JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    expect(scripts["prisma:migrate"]).toBe("prisma migrate dev");
    expect(scripts["db:migration"]).toBe("tsx scripts/db-check/new-migration.ts");
  });
});

describe("the page's examples pass what they illustrate", () => {
  it("has every example the tests run", () => {
    expect([...EXAMPLES.keys()].sort()).toEqual([
      "concurrently-constraint",
      "concurrently-index",
      "contract",
      "expand",
      "module-migration",
      "partial-index",
    ]);
  });

  it("the worked module migration passes invariant 4, and fails it without its header (AC5)", () => {
    const baseline: Migration = { name: BASELINE, sql: "SELECT 1;\n" };
    const migration = asMigration("module-migration");
    expect(checkNaming([baseline, migration], DEPENDS_ON)).toEqual([]);
    expect(checkNaming([baseline, withoutFirstLine(migration)], DEPENDS_ON)).toEqual([
      {
        invariant: 4,
        migration: migration.name,
        message: "has no `-- depends-on: <migration>` first line",
        severity: "fail",
      },
    ]);
  });

  it("the worked module migration touches only its own tables and the data contract (invariant 8)", () => {
    const { tableOf } = schemaTables();
    const owners = new Map([...tableOf].map(([model, table]) => [table, modelOwner(model)]));
    const contract = contractByTable(readContract(readSchemaSources(), modelOwner));
    expect(
      checkModuleMigrations(
        [asMigration("module-migration")],
        (table) => owners.get(table),
        contract,
        true,
      ),
    ).toEqual([]);
  });

  it("the contract half carries its release, and fails invariant 6 without it; the expand half needs none", () => {
    const contract = asMigration("contract");
    const expand = asMigration("expand");
    expect(checkContractOf([expand, contract], true)).toEqual([]);
    expect(checkAnalyze([expand, contract])).toEqual([]);
    // Invariant 9: the SET NOT NULL says why it may hold its lock; the two
    // index examples are the online form already.
    expect(
      checkOnline(
        [
          expand,
          contract,
          asMigration("concurrently-index"),
          asMigration("concurrently-constraint"),
        ],
        true,
      ),
    ).toEqual([]);
    const unexcused = { ...contract, sql: contract.sql.replace(/^-- lock-ok:.*\n/m, "") };
    expect(checkOnline([unexcused], true).map((f) => f.invariant)).toEqual([9]);
    expect(checkContractOf([withoutFirstLine(contract)], true)).toEqual([
      {
        invariant: 6,
        migration: contract.name,
        message: "has a destructive statement (DROP COLUMN) and no `-- contract-of: <version>`",
        severity: "fail",
      },
    ]);
  });
});
