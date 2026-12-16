import { describe, expect, it } from "vitest";
import {
  draftMigration,
  parseArguments,
  type DraftInput,
} from "../../scripts/db-check/new-migration.js";
import { BASELINE, checkNaming } from "../../scripts/db-check/migrations.js";

/**
 * `npm run db:migration`'s draft (M73 T73.7): the folder name `db:check`
 * invariant 4 accepts, a timestamp after the folder's last one, and a module's
 * `-- depends-on:` header naming a migration it may build on.
 */

const GRAPH = new Map<string, readonly string[]>([
  ["content", []],
  ["commerce", ["content"]],
  ["engagement", ["content"]],
]);
const EXISTING = [
  BASELINE,
  "20261001000000_add_thing",
  "20261001000100_content__pages",
  "20261001000200_engagement__reactions",
];
const input = (over: Partial<DraftInput> = {}): DraftInput => ({
  name: "loyalty_points",
  now: new Date(Date.UTC(2026, 9, 2, 8, 30, 15)),
  existing: EXISTING,
  dependsOn: GRAPH,
  statements: ['-- CreateTable\nCREATE TABLE "things" ("id" TEXT NOT NULL)'],
  ...over,
});
/** The folder's own module migrations carry their headers, so only the draft is on trial. */
const HEADERS: Record<string, string> = {
  "20261001000100_content__pages": "-- depends-on: 20261001000000_add_thing\n",
  "20261001000200_engagement__reactions": "-- depends-on: 20261001000100_content__pages\n",
};
const migrationsWith = (draft: { folder: string; sql: string }) => [
  ...EXISTING.map((name) => ({ name, sql: `${HEADERS[name] ?? ""}SELECT 1;\n` })),
  { name: draft.folder, sql: draft.sql },
];

describe("drafting a migration", () => {
  it("names a kernel migration by the clock, with Prisma's statements", () => {
    const draft = draftMigration(input());
    expect(draft).toEqual({
      folder: "20261002083015_loyalty_points",
      sql: '-- CreateTable\nCREATE TABLE "things" ("id" TEXT NOT NULL);\n',
    });
    expect(checkNaming(migrationsWith(draft), GRAPH)).toEqual([]);
  });

  it("sorts after the folder's last migration when the clock does not", () => {
    const draft = draftMigration(input({ now: new Date(Date.UTC(2026, 8, 1)) }));
    expect(draft.folder).toBe("20261001000201_loyalty_points");
    const past = draftMigration(
      input({
        existing: [...EXISTING, "20991231235959_future"],
        now: new Date(Date.UTC(2026, 0, 1)),
      }),
    );
    expect(past.folder).toBe("21000101000000_loyalty_points");
  });

  it("heads a module's draft with the last migration it may build on, not a sibling's", () => {
    const draft = draftMigration(input({ module: "commerce" }));
    expect(draft.folder).toBe("20261002083015_commerce__loyalty_points");
    expect(draft.sql.split("\n")[0]).toBe("-- depends-on: 20261001000100_content__pages");
    expect(checkNaming(migrationsWith(draft), GRAPH)).toEqual([]);
  });

  it("says so when Prisma has nothing to write", () => {
    expect(draftMigration(input({ statements: [] })).sql).toBe(
      "-- prisma/schema/ and the migrations agree: write the raw SQL this migration adds.\n",
    );
  });

  it("refuses a name invariant 4 would refuse, and a module that does not exist", () => {
    for (const name of ["Loyalty", "loyalty-points", "a__b", "_a", ""]) {
      expect(() => draftMigration(input({ name })), name).toThrow(/is not lower-case words/);
    }
    expect(() => draftMigration(input({ module: "billing" }))).toThrow(/no module "billing"/);
  });
});

describe("reading the command line", () => {
  it("takes the name first or last, with or without a module", () => {
    expect(parseArguments(["loyalty_points"])).toEqual({ name: "loyalty_points" });
    expect(parseArguments(["loyalty_points", "--module", "commerce"])).toEqual({
      name: "loyalty_points",
      module: "commerce",
    });
    expect(parseArguments(["--module", "commerce", "loyalty_points"])).toEqual({
      name: "loyalty_points",
      module: "commerce",
    });
    expect(parseArguments([])).toEqual({});
  });
});
