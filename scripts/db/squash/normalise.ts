/**
 * `pg_dump --schema-only` output, normalised for comparing two databases
 * (M73 T73.5 ST1): the squash's evidence for a merge request, beside the
 * catalogue comparison the tests use.
 *
 * Normalised away: comments, `SET`s, `\restrict` lines (their key is random),
 * whitespace, the order of statements within a class, and the order of a
 * table's columns and constraints (a column's position is the catalogue
 * comparison's to report, AC10). Kept: everything else, and in particular an
 * enum's label order, which `ORDER BY` follows, and every index's full
 * definition, so `NULLS NOT DISTINCT` under an unchanged name is a difference.
 */

/** Split SQL at top-level `;`, outside quotes, dollar quotes and comments, which it drops. */
export function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let at = 0;
  while (at < sql.length) {
    const rest = sql.slice(at);
    const char = sql[at]!;
    if (rest.startsWith("--")) {
      const end = sql.indexOf("\n", at);
      at = end < 0 ? sql.length : end;
      continue;
    }
    if (rest.startsWith("/*")) {
      const end = sql.indexOf("*/", at + 2);
      at = end < 0 ? sql.length : end + 2;
      continue;
    }
    const dollar = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(rest);
    if (dollar) {
      const end = sql.indexOf(dollar[0], at + dollar[0].length);
      const stop = end < 0 ? sql.length : end + dollar[0].length;
      current += sql.slice(at, stop);
      at = stop;
      continue;
    }
    if (char === "'" || char === '"') {
      let stop = at + 1;
      while (stop < sql.length) {
        if (sql[stop] === char && sql[stop + 1] === char) stop += 2;
        else if (sql[stop] === char) break;
        else stop += 1;
      }
      current += sql.slice(at, stop + 1);
      at = stop + 1;
      continue;
    }
    if (char === ";") {
      if (current.trim() !== "") statements.push(current.trim());
      current = "";
      at += 1;
      continue;
    }
    current += char;
    at += 1;
  }
  if (current.trim() !== "") statements.push(current.trim());
  return statements;
}

/** Split at a separator outside parentheses and quotes. */
function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = "";
  for (const char of text) {
    if (quote) {
      if (char === quote) quote = null;
    } else if (char === "'" || char === '"') quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === separator && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim() !== "") parts.push(current.trim());
  return parts;
}

const collapse = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim().replace(/[ \t]+/g, " "))
    .filter((line) => line !== "")
    .join("\n");

/** A `CREATE TABLE`'s columns and constraints, sorted: their order is not what is compared. */
function sortedTable(statement: string): string {
  const open = statement.indexOf("(");
  const close = statement.lastIndexOf(")");
  if (open < 0 || close < open) return statement;
  const members = splitTopLevel(statement.slice(open + 1, close), ",")
    .map((member) => member.replace(/\s+/g, " "))
    .sort();
  return `${statement.slice(0, open + 1)}\n${members.join(",\n")}\n${statement.slice(close)}`;
}

const CLASSES: [string, RegExp][] = [
  ["extensions", /^CREATE EXTENSION\b/i],
  ["types", /^CREATE TYPE\b/i],
  ["functions", /^CREATE (?:OR REPLACE )?(?:FUNCTION|PROCEDURE)\b/i],
  ["sequences", /^(?:CREATE|ALTER) SEQUENCE\b/i],
  ["tables", /^CREATE TABLE\b/i],
  ["defaults", /^ALTER TABLE\b[\s\S]*\bALTER COLUMN\b/i],
  ["primary keys", /^ALTER TABLE\b[\s\S]*\bADD CONSTRAINT\b\s+\S+\s+PRIMARY KEY\b/i],
  ["unique constraints", /^ALTER TABLE\b[\s\S]*\bADD CONSTRAINT\b\s+\S+\s+UNIQUE\b/i],
  ["checks", /^ALTER TABLE\b[\s\S]*\bADD CONSTRAINT\b\s+\S+\s+CHECK\b/i],
  ["foreign keys", /^ALTER TABLE\b[\s\S]*\bADD CONSTRAINT\b\s+\S+\s+FOREIGN KEY\b/i],
  ["indexes", /^CREATE (?:UNIQUE )?INDEX\b/i],
  ["triggers", /^CREATE (?:CONSTRAINT )?TRIGGER\b/i],
  ["comments", /^COMMENT ON\b/i],
];

const DROPPED = [
  /^SET\b/i,
  /^SELECT pg_catalog\.set_config\(/i,
  /_prisma_migrations\b/,
  /^(?:CREATE|ALTER|COMMENT ON) SCHEMA\b/i,
];

export interface NormalisedDump {
  /** Statements by class, each class sorted. */
  classes: Map<string, string[]>;
}

export function normaliseDump(dump: string): NormalisedDump {
  const text = dump
    .split("\n")
    .filter((line) => !line.startsWith("\\"))
    .join("\n");
  const classes = new Map<string, string[]>(
    [...CLASSES.map(([name]) => name), "other"].map((name) => [name, []]),
  );
  for (const raw of splitStatements(text)) {
    const statement = collapse(raw);
    if (DROPPED.some((pattern) => pattern.test(statement))) continue;
    const name = CLASSES.find(([, pattern]) => pattern.test(statement))?.[0] ?? "other";
    classes.get(name)!.push(name === "tables" ? sortedTable(statement) : statement);
  }
  for (const statements of classes.values()) statements.sort();
  return { classes };
}

export function renderDump(dump: NormalisedDump): string {
  return [...dump.classes]
    .filter(([, statements]) => statements.length > 0)
    .map(([name, statements]) => [`-- ${name}`, ...statements.map((s) => `${s};`)].join("\n"))
    .join("\n\n");
}

export const statementCount = (dump: NormalisedDump) =>
  [...dump.classes.values()].reduce((sum, statements) => sum + statements.length, 0);

/** Statements one side has and the other does not, by class. Empty when the dumps agree. */
export function compareDumps(a: NormalisedDump, b: NormalisedDump): string[] {
  const lines: string[] = [];
  for (const [name, left] of a.classes) {
    const right = b.classes.get(name) ?? [];
    const count = (list: string[]) => {
      const counts = new Map<string, number>();
      for (const item of list) counts.set(item, (counts.get(item) ?? 0) + 1);
      return counts;
    };
    const l = count(left);
    const r = count(right);
    for (const [statement, n] of l) {
      if ((r.get(statement) ?? 0) < n)
        lines.push(`${name}: only in A: ${statement.split("\n")[0]}`);
    }
    for (const [statement, n] of r) {
      if ((l.get(statement) ?? 0) < n)
        lines.push(`${name}: only in B: ${statement.split("\n")[0]}`);
    }
  }
  return lines;
}
