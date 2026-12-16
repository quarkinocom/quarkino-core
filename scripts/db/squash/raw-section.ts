import type { Catalogue, ObjectClass } from "./catalogue.js";

/**
 * What the baseline adds to `prisma migrate diff --from-empty` (M73 T73.5):
 * each piece read from the chain's database (A) where the diff's (B) lacks it
 * or has it with another definition, never retyped.
 *
 * Two passes, because the first changes what the second sees: replacing a
 * column with a generated one drops the diff's indexes on it, which the second
 * pass then finds missing and recreates. A difference neither pass knows how
 * to reproduce is `unhandled`, and the build refuses to write a baseline while
 * any remains: nothing here is skipped quietly.
 */

export interface RawGroup {
  title: string;
  statements: string[];
}

export interface RawSection {
  groups: RawGroup[];
  unhandled: string[];
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** `table.name` → its two halves; a table name never holds a dot here. */
function halves(key: string): [string, string] {
  const at = key.indexOf(".");
  return [key.slice(0, at), key.slice(at + 1)];
}

/** A class's entries by key, so the section's order never depends on how they were read (AC6). */
const sorted = <T>(map: ReadonlyMap<string, T>): [string, T][] =>
  [...map].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));

const labelsOf = (list: string) => [...list.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1]!);

/**
 * The diff, with each enum's labels in the chain's order (AC10). The order is
 * the one `ORDER BY` follows, and the chain set it with `ADD VALUE`s the
 * schema file lists elsewhere; Postgres cannot reorder labels afterwards, so
 * the type is written in that order to begin with.
 */
export function withChainEnumOrder(
  diff: string,
  a: Catalogue,
): { sql: string; reordered: string[]; unhandled: string[] } {
  const reordered: string[] = [];
  const unhandled: string[] = [];
  const sql = diff.replace(
    /^CREATE TYPE "([^"]+)" AS ENUM \((.*)\);$/gm,
    (statement, name: string, labels: string) => {
      const chain = a.enums.get(name);
      if (chain === undefined) {
        unhandled.push(`enums: ${name} is in the schema and not in the chain`);
        return statement;
      }
      if ([...labelsOf(chain)].sort().join("\n") !== [...labelsOf(labels)].sort().join("\n")) {
        unhandled.push(`enums: ${name} has other labels in the schema than in the chain`);
        return statement;
      }
      if (chain === labels) return statement;
      reordered.push(name);
      return `CREATE TYPE "${name}" AS ENUM (${chain});`;
    },
  );
  return { sql, reordered, unhandled };
}

/** The first pass: tables and columns, the only changes that can drop another object. */
export function columnSection(a: Catalogue, b: Catalogue): RawSection {
  const statements: string[] = [];
  const unhandled: string[] = [];
  for (const [table] of sorted(a.tables)) {
    if (!b.tables.has(table)) unhandled.push(`tables: ${table} is only in the chain`);
    else if (a.tables.get(table) !== b.tables.get(table)) {
      unhandled.push(`tables: ${table} has other storage options in the chain`);
    }
  }
  for (const table of b.tables.keys()) {
    if (!a.tables.has(table)) unhandled.push(`tables: ${table} is only in the schema`);
  }
  for (const [key, left] of sorted(a.columnDetails)) {
    const right = b.columnDetails.get(key);
    if (!right) {
      if (b.tables.has(left.table)) unhandled.push(`columns: ${key} is only in the chain`);
      continue;
    }
    if (a.columns.get(key) === b.columns.get(key)) continue;
    const table = quote(left.table);
    const column = quote(left.column);
    if (
      left.type !== right.type ||
      left.collation !== right.collation ||
      left.identity !== right.identity ||
      (right.generated && !left.generated)
    ) {
      unhandled.push(
        `columns: ${key} differs in a way the build does not reproduce\n    chain:  ${a.columns.get(key)}\n    schema: ${b.columns.get(key)}`,
      );
      continue;
    }
    if (left.generated) {
      if (right.generated && right.def === left.def && right.notnull === left.notnull) continue;
      // A plain column cannot become a generated one in place (Postgres 17).
      statements.push(
        `ALTER TABLE ${table} DROP COLUMN ${column};`,
        `ALTER TABLE ${table} ADD COLUMN ${column} ${left.type} GENERATED ALWAYS AS (${left.def}) STORED${left.notnull ? " NOT NULL" : ""};`,
      );
      continue;
    }
    if (left.def !== right.def) {
      statements.push(
        left.def === null
          ? `ALTER TABLE ${table} ALTER COLUMN ${column} DROP DEFAULT;`
          : `ALTER TABLE ${table} ALTER COLUMN ${column} SET DEFAULT ${left.def};`,
      );
    }
    if (left.notnull !== right.notnull) {
      statements.push(
        `ALTER TABLE ${table} ALTER COLUMN ${column} ${left.notnull ? "SET" : "DROP"} NOT NULL;`,
      );
    }
  }
  for (const [key, right] of b.columnDetails) {
    if (!a.columnDetails.has(key) && a.tables.has(right.table)) {
      unhandled.push(`columns: ${key} is only in the schema`);
    }
  }
  return {
    groups: [
      {
        title: "Columns the schema cannot describe: generated columns, NOT NULL lists, defaults",
        statements,
      },
    ],
    unhandled,
  };
}

const TRIGGER_STATE: Record<string, string> = {
  D: "DISABLE TRIGGER",
  R: "ENABLE REPLICA TRIGGER",
  A: "ENABLE ALWAYS TRIGGER",
};

/**
 * The classes neither pass writes: a difference in one is unhandled. The
 * derived ones (generated columns, partial and expression indexes) are
 * written through their parents.
 */
const NOT_WRITTEN: readonly ObjectClass[] = [
  "sequences",
  "views",
  "policies",
  "comments",
  "extensions",
];

/** The second pass: functions, indexes, constraints and triggers, in the order each needs. */
export function objectSection(a: Catalogue, b: Catalogue): RawSection {
  const unhandled: string[] = [];
  const onlyInSchema = (name: ObjectClass) => {
    for (const key of b[name].keys()) {
      if (!a[name].has(key)) unhandled.push(`${name}: ${key} is only in the schema`);
    }
  };

  const functions: string[] = [];
  for (const [key, def] of sorted(a.functions)) {
    // `pg_get_functiondef` writes `CREATE OR REPLACE`: a changed one is replaced.
    if (b.functions.get(key) !== def) functions.push(`${def.trimEnd()};`);
  }
  onlyInSchema("functions");

  const indexes: string[] = [];
  for (const [name, def] of sorted(a.indexes)) {
    const other = b.indexes.get(name);
    if (other === def) continue;
    if (other !== undefined) indexes.push(`DROP INDEX ${quote(name)};`);
    indexes.push(`${def};`);
  }
  onlyInSchema("indexes");

  const constraints: string[] = [];
  for (const name of [
    "primary keys",
    "unique constraints",
    "checks",
    "foreign keys",
    "exclusions",
  ] as const) {
    for (const [key, def] of sorted(a[name])) {
      const other = b[name].get(key);
      if (other === def) continue;
      const [table, constraint] = halves(key);
      const backed = name === "primary keys" || name === "unique constraints";
      if (name === "exclusions" || (backed && other !== undefined)) {
        // Dropping either drops the index it owns, which the index pass has
        // already settled; nothing today needs it.
        unhandled.push(`${name}: ${key} differs, and the build does not rewrite one`);
        continue;
      }
      if (other !== undefined) {
        constraints.push(`ALTER TABLE ${quote(table)} DROP CONSTRAINT ${quote(constraint)};`);
      }
      constraints.push(
        backed && a.indexes.has(constraint)
          ? // The diff built the index; the chain made it a constraint as well.
            `ALTER TABLE ${quote(table)} ADD CONSTRAINT ${quote(constraint)} ${name === "primary keys" ? "PRIMARY KEY" : "UNIQUE"} USING INDEX ${quote(constraint)};`
          : `ALTER TABLE ${quote(table)} ADD CONSTRAINT ${quote(constraint)} ${def};`,
      );
    }
    onlyInSchema(name);
  }

  const triggers: string[] = [];
  for (const [key, def] of sorted(a.triggers)) {
    const other = b.triggers.get(key);
    if (other === def) continue;
    const [table, trigger] = halves(key);
    if (other !== undefined) triggers.push(`DROP TRIGGER ${quote(trigger)} ON ${quote(table)};`);
    const [, create, state] = /^([\s\S]*?)(?: \[enabled (.)\])?$/.exec(def)!;
    triggers.push(`${create};`);
    if (state)
      triggers.push(`ALTER TABLE ${quote(table)} ${TRIGGER_STATE[state]} ${quote(trigger)};`);
  }
  onlyInSchema("triggers");

  for (const name of NOT_WRITTEN) {
    for (const [key, def] of sorted(a[name])) {
      if (b[name].get(key) !== def)
        unhandled.push(`${name}: ${key} differs, and the build does not write one`);
    }
    onlyInSchema(name);
  }

  return {
    groups: [
      { title: "Functions", statements: functions },
      {
        title:
          "Indexes the schema cannot describe: partial, expression, operator class, NULLS NOT DISTINCT",
        statements: indexes,
      },
      {
        title: "Constraints: CHECKs, and a unique index the chain made a constraint",
        statements: constraints,
      },
      { title: "Triggers", statements: triggers },
    ],
    unhandled,
  };
}

/** The raw section as SQL, a comment heading each non-empty group. */
export function renderGroups(groups: readonly RawGroup[]): string {
  return groups
    .filter((group) => group.statements.length > 0)
    .map((group) => [`-- ${group.title}`, ...group.statements].join("\n"))
    .join("\n\n");
}
