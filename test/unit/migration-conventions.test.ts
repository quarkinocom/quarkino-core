import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Conventions a migration must follow, enforced over the SQL itself (M50 T50.1,
 * #552; M72 T72.5).
 *
 * ## No migration inserts a capability grant
 *
 * Grants became reference data in M71 T71.3: the system roles' grants are
 * synced on every install and upgrade from `system-roles.ts` and from the
 * capabilities each enabled module declares. A migration inserting one is a
 * second source that a module which is off cannot take back, and a grant the
 * sync would re-derive anyway.
 *
 * While the chain held the fifteen grant migrations that predate the rule, it
 * carried two lists: those fifteen, and the two that inserted blind (#552: an
 * `INSERT ... VALUES` of a hardcoded `role_id` dies on the foreign key against
 * an empty `roles`), with the convention that a grant JOINs against `roles`.
 * The squash removed every one of them (M73 T73.6), so the rule stands with no
 * exception, and the convention for writing a grant went with the last grant.
 *
 * ## The list is derived, never typed
 *
 * Every `migration.sql` is read from disk, and a scanner that found no
 * migration fails rather than passing over nothing.
 */

const MIGRATIONS_DIR = "prisma/migrations";

interface MigrationFile {
  readonly name: string;
  readonly sql: string;
}

function readMigrations(): MigrationFile[] {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => ({
      name,
      sql: readFileSync(join(MIGRATIONS_DIR, name, "migration.sql"), "utf8"),
    }));
}

/** Comments are prose about SQL, not SQL — a `--` line must never trip a rule. */
function withoutComments(sql: string): string {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
}

/**
 * The statements in `sql` that write `role_capabilities`, one string each.
 *
 * Split on `;` and kept only when the statement both INSERTs and names the
 * table, so a migration that merely creates the table or indexes it is not a
 * grant and is not judged as one.
 */
function grantStatements(sql: string): string[] {
  return withoutComments(sql)
    .split(";")
    .map((statement) => statement.trim())
    .filter(
      (statement) =>
        /\bINSERT\s+INTO\s+"?role_capabilities"?/i.test(statement) && statement.length > 0,
    );
}

describe("migration conventions", () => {
  const migrations = readMigrations();

  it("reads the migrations from disk rather than from a list", () => {
    // Guards the guard: a scanner that found nothing would pass the rule below
    // without having looked at anything.
    expect(migrations.length).toBeGreaterThan(0);
    expect(migrations.map((migration) => migration.name)).toContain("00000000000000_baseline");
    expect(migrations.filter((migration) => migration.sql.trim() === "")).toEqual([]);
  });

  it("recognises a grant in either form, and not a table that is only created", () => {
    // The detector the rule stands on, on the shapes it must catch: without
    // this, one that matched nothing would make the rule below vacuous.
    expect(
      grantStatements(
        'INSERT INTO "role_capabilities" ("role_id", "capability") VALUES (\'role_sys_x\', \'a:manage\');',
      ),
    ).toHaveLength(1);
    expect(
      grantStatements(
        "INSERT INTO role_capabilities SELECT r.id, v.c FROM (VALUES ('a:manage')) v(c) JOIN roles r ON true;",
      ),
    ).toHaveLength(1);
    expect(
      grantStatements(
        '-- INSERT INTO "role_capabilities"\nCREATE TABLE "role_capabilities" (id text);',
      ),
    ).toEqual([]);
  });

  it("inserts no capability grant: a grant is reference data (M72 T72.5)", () => {
    const granting = migrations
      .filter((migration) => grantStatements(migration.sql).length > 0)
      .map((migration) => migration.name);
    expect(
      granting,
      'these migrations INSERT INTO "role_capabilities". A system role\'s grants are synced ' +
        "from `system-roles.ts` and from the capabilities the enabled modules declare " +
        "(`grantedTo`), on every install and upgrade: declare the capability in its owner's " +
        "manifest instead. A custom role's grants are the operator's.",
    ).toEqual([]);
  });
});
