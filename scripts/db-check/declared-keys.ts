import type { ProjectForeignKey } from "../project/project-file.js";
import type { Finding } from "./migrations.js";

/**
 * A project's declared foreign keys (#1455), the part of `db:check` that
 * needs no database: which drift statements a declaration explains, and
 * whether the declarations hold.
 *
 * Prisma declares a foreign key as a relation, and a relation to `User` needs
 * a back-relation field on `model User`, a core file a project may not edit.
 * So the project writes the constraint in its own migration and declares it in
 * `projects/project.json`:
 *
 * - invariant 2's drift comparison wants to drop a key the schema does not
 *   hold; the statement that does exactly that, for a DECLARED key, is
 *   explained ({@link isDeclaredKeyDrop}), and nothing else is;
 * - invariant 10 checks each declaration against the migrated database
 *   ({@link checkDeclaredKeys}).
 */

/** The constraint's name: Prisma's convention, `<table>_<column>_fkey`. */
export function constraintName(key: ProjectForeignKey): string {
  const [table, column] = split(key.from);
  return `${table}_${column}_fkey`;
}

export function split(ref: string): [string, string] {
  const at = ref.indexOf(".");
  return [ref.slice(0, at), ref.slice(at + 1)];
}

/**
 * Whether `statement` (one of the drift's, trimmed, no trailing semicolon) is
 * the drop of a declared key: Prisma's `-- DropForeignKey` comment line, then
 * `ALTER TABLE "<t>" DROP CONSTRAINT "<t>_<c>_fkey"`, and nothing more.
 */
export function isDeclaredKeyDrop(
  statement: string,
  declared: readonly ProjectForeignKey[],
): boolean {
  return declared.some((key) => {
    const [table] = split(key.from);
    return (
      statement === `ALTER TABLE "${table}" DROP CONSTRAINT "${constraintName(key)}"` ||
      statement ===
        `-- DropForeignKey\nALTER TABLE "${table}" DROP CONSTRAINT "${constraintName(key)}"`
    );
  });
}

/** A foreign key as the migrated database holds it. */
export interface HeldKey {
  constraint: string;
  table: string;
  columns: string[];
  target: string;
  targetColumns: string[];
  /** `CASCADE`, `SET NULL`, `RESTRICT`, `NO ACTION` or `SET DEFAULT`. */
  onDelete: string;
}

export interface DeclaredKeysInput {
  declared: readonly ProjectForeignKey[];
  /** The data contract: each kernel table's published columns. */
  contract: ReadonlyMap<string, ReadonlySet<string>>;
  /** Each table's owner: `kernel`, a module's id, or undefined. */
  ownerOfTable: ReadonlyMap<string, string | undefined>;
  /** The ids of the modules a project added: the only owners a key may start from. */
  projectOwners: ReadonlySet<string>;
  /** Every foreign key in the migrated database. */
  held: readonly HeldKey[];
}

/** Invariant 10: each declared key is allowed, and is the one the database holds. */
export function checkDeclaredKeys(input: DeclaredKeysInput): Finding[] {
  const findings: Finding[] = [];
  const fail = (key: ProjectForeignKey, message: string) =>
    findings.push({
      invariant: 10,
      message: `${key.from} → ${key.to}: ${message}`,
      severity: "fail",
    });
  for (const key of input.declared) {
    const [table, column] = split(key.from);
    const [target, targetColumn] = split(key.to);
    let allowed = true;
    if (!input.contract.get(target)?.has(targetColumn)) {
      allowed = false;
      fail(
        key,
        `${key.to} is not a column docs/data-contract.md publishes; a project points only at one ` +
          "(the kernel adds a column to the contract with `/// @contract`)",
      );
    }
    const owner = input.ownerOfTable.get(table);
    if (owner === undefined || !input.projectOwners.has(owner)) {
      allowed = false;
      fail(
        key,
        owner === undefined
          ? `${table} is the table of no module this build registers; a declared key starts from a table of the project's`
          : `${table} is ${owner === "kernel" ? "the kernel's" : `the first-party module ${owner}'s`}; ` +
              "a project declares keys only from its own tables, and none ever runs from the " +
              "kernel to a project (D-004 rule 4)",
      );
    }
    if (!allowed) continue;
    const name = constraintName(key);
    const held = input.held.find((h) => h.table === table && h.constraint === name);
    if (!held) {
      fail(
        key,
        `the database has no constraint "${name}" on "${table}"; write it in the project's ` +
          `migration: ALTER TABLE "${table}" ADD CONSTRAINT "${name}" FOREIGN KEY ("${column}") ` +
          `REFERENCES "${target}"("${targetColumn}") ON DELETE ${key.onDelete};`,
      );
      continue;
    }
    if (
      held.columns.join(",") !== column ||
      held.target !== target ||
      held.targetColumns.join(",") !== targetColumn
    ) {
      fail(
        key,
        `"${name}" is on ${held.table}(${held.columns.join(",")}) → ` +
          `${held.target}(${held.targetColumns.join(",")}) in the database`,
      );
    } else if (held.onDelete !== key.onDelete) {
      fail(key, `"${name}" is ON DELETE ${held.onDelete} in the database, not ${key.onDelete}`);
    }
  }
  return findings;
}
