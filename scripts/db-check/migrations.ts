import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The invariants `db:check` reads off the migration FILES (M73 T73.3, D-004
 * rule 9): 4 naming and order, 5 the released lock, 6 the contract header,
 * 7 `ANALYZE` after a rewrite, and 8's two rules about what a module's
 * migration may do. Pure: each takes the folder's contents and returns what
 * it finds, so the tests hold them over fixture folders and the gate over the
 * real one.
 *
 * Invariants 1–3 need a database; they are `database.ts`'s.
 */

export type Severity = "fail" | "warn";

export interface Finding {
  invariant: number;
  /** The migration it is about, when it is about one. */
  migration?: string;
  message: string;
  severity: Severity;
}

/**
 * Each invariant's section in `docs/migrations.md` (M73 T73.7 AC2): the
 * report prints it beside every finding, and a test holds each anchor to a
 * heading on the page.
 */
export const INVARIANTS: Readonly<Record<number, { title: string; anchor: string }>> = {
  1: {
    title: "the chain applies to an empty database",
    anchor: "invariant-1-the-chain-applies-to-an-empty-database",
  },
  2: {
    title: "the chain builds what the schema says",
    anchor: "invariant-2-the-chain-builds-what-the-schema-says",
  },
  3: {
    title: "the database and the folder agree",
    anchor: "invariant-3-the-database-and-the-folder-agree",
  },
  4: {
    title: "names, order and the depends-on header",
    anchor: "invariant-4-names-order-and-the-depends-on-header",
  },
  5: {
    title: "a released migration never changes",
    anchor: "invariant-5-a-released-migration-never-changes",
  },
  6: {
    title: "a destructive statement names its release",
    anchor: "invariant-6-a-destructive-statement-names-its-release",
  },
  7: {
    title: "a rewrite ends with ANALYZE",
    anchor: "invariant-7-a-rewrite-ends-with-analyze",
  },
  8: {
    title: "where keys point, and what a module's migration may touch",
    anchor: "invariant-8-where-keys-point-and-what-a-modules-migration-may-touch",
  },
  9: {
    title: "a statement that blocks writes says why",
    anchor: "invariant-9-a-statement-that-blocks-writes-says-why",
  },
  10: {
    title: "a project's declared foreign keys hold",
    anchor: "invariant-10-a-projects-declared-foreign-keys-hold",
  },
};

export interface Migration {
  name: string;
  sql: string;
}

/** The one name invariants 4, 6 and 7 treat as the squash's (T73.5, D73.3). */
export const BASELINE = "00000000000000_baseline";

/** The migration lock (M75 T75.2, #1355): `<name> <sha256>` per line. */
export const LOCK_FILE = "RELEASED.lock";

/** Every folder holding a `migration.sql`, in the order Prisma applies them. */
export function readMigrations(dir: string): Migration[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "migration.sql")))
    .map((entry) => entry.name)
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(dir, name, "migration.sql"), "utf8") }));
}

export interface ParsedName {
  timestamp: string;
  /** The module a `<module>__` migration belongs to; undefined for the kernel's. */
  module?: string;
}

const KERNEL_NAME = /^(\d{14})_([a-z0-9]+(?:_[a-z0-9]+)*)$/;
// A module's id is snake_case (`defineModule`), so it may hold single
// underscores, as a first-party module's (`chat_bots`, M81 T81.16) and a project's
// (`metered_lookup`, #1380) do. The two together are what end it: a kernel's
// name never has them.
const MODULE_NAME = /^(\d{14})_([a-z0-9]+(?:_[a-z0-9]+)*)__([a-z0-9]+(?:_[a-z0-9]+)*)$/;

/** `YYYYMMDDHHMMSS_<name>` or `YYYYMMDDHHMMSS_<module>__<name>`, or null. */
export function parseName(name: string): ParsedName | null {
  const module = MODULE_NAME.exec(name);
  if (module) return { timestamp: module[1]!, module: module[2]! };
  const kernel = KERNEL_NAME.exec(name);
  return kernel ? { timestamp: kernel[1]! } : null;
}

/** The migration a module's first line says it builds on. */
export function dependsOnHeader(sql: string): string | undefined {
  return /^-- depends-on: (\S+)\s*$/.exec(sql.split("\n", 1)[0] ?? "")?.[1];
}

/** A module, and every module it depends on, however indirectly. */
export function closure(
  id: string,
  dependsOn: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  const seen = new Set<string>([id]);
  const pending = [...(dependsOn.get(id) ?? [])];
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (seen.has(next)) continue;
    seen.add(next);
    pending.push(...(dependsOn.get(next) ?? []));
  }
  return seen;
}

function realTimestamp(timestamp: string): boolean {
  const [y, mo, d, h, mi, s] = [0, 4, 6, 8, 10, 12].map((at, i) =>
    Number(timestamp.slice(at, i === 0 ? 4 : at + 2)),
  );
  const date = new Date(Date.UTC(y!, mo! - 1, d!, h!, mi!, s!));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === mo! - 1 &&
    date.getUTCDate() === d &&
    date.getUTCHours() === h &&
    date.getUTCMinutes() === mi &&
    date.getUTCSeconds() === s
  );
}

/**
 * Invariant 4: every name is well formed with a real timestamp, no two share a
 * timestamp (their order would be the alphabet's, not the author's), a
 * `<module>__` name names a module that exists, and its first line is a
 * `-- depends-on:` naming an earlier migration of the kernel, of the same
 * module, or of a module it depends on (Django's `dependencies`, carried as a
 * header).
 */
export function checkNaming(
  migrations: readonly Migration[],
  dependsOn: ReadonlyMap<string, readonly string[]>,
): Finding[] {
  const findings: Finding[] = [];
  const fail = (migration: string, message: string) =>
    findings.push({ invariant: 4, migration, message, severity: "fail" });
  const names = migrations.map((m) => m.name);
  const firstAt = new Map<string, string>();

  for (const { name, sql } of migrations) {
    if (name === BASELINE) continue;
    const parsed = parseName(name);
    if (!parsed) {
      fail(name, "is not `YYYYMMDDHHMMSS_<name>` or `YYYYMMDDHHMMSS_<module>__<name>`, lower case");
      continue;
    }
    if (!realTimestamp(parsed.timestamp)) fail(name, `${parsed.timestamp} is not a real time`);
    const earlier = firstAt.get(parsed.timestamp);
    if (earlier) fail(name, `shares its timestamp with ${earlier}`);
    else firstAt.set(parsed.timestamp, name);

    if (parsed.module === undefined) continue;
    if (!dependsOn.has(parsed.module)) {
      fail(name, `names the module "${parsed.module}", which does not exist`);
      continue;
    }
    const header = dependsOnHeader(sql);
    if (header === undefined) {
      fail(name, "has no `-- depends-on: <migration>` first line");
      continue;
    }
    if (!names.includes(header)) {
      fail(name, `depends on ${header}, which is not in the folder`);
      continue;
    }
    if (header >= name) {
      fail(name, `depends on ${header}, which does not sort before it`);
      continue;
    }
    const owner = parseName(header)?.module;
    if (owner !== undefined && !closure(parsed.module, dependsOn).has(owner)) {
      fail(
        name,
        `depends on ${header}, of "${owner}", which "${parsed.module}" does not depend on`,
      );
    }
  }
  return findings;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** A lock file's lines: `<name> <sha256>`, one migration each. */
export function parseLock(text: string): Map<string, string> {
  const lines = new Map<string, string>();
  for (const line of text.split("\n")) {
    const entry = /^(\S+) ([0-9a-f]{64})$/.exec(line.trim());
    if (entry) lines.set(entry[1]!, entry[2]!);
  }
  return lines;
}

/** The lock file's text for these migrations, in the folder's order. */
export function renderLock(migrations: readonly Migration[]): string {
  return migrations.map(({ name, sql }) => `${name} ${sha256(sql)}\n`).join("");
}

/**
 * Invariant 5: the lock names every migration with its sha256, and a
 * migration that has reached `main` never changes (#1355).
 *
 * A migration is locked when it is written (`npm run db:migration`, then
 * `npm run db:lock` once its SQL is final), as Atlas does with `atlas.sum`,
 * and not when a release is cut: the stage box follows `main`, so a merged
 * migration has run somewhere, and the release job writes nothing back to
 * git. So three things are held:
 *
 *  - every migration in the folder has a line, and every line a folder;
 *  - each line's sha256 is its file's;
 *  - a line `base` holds (the merge base's lock) is still there, unchanged.
 *    This is the one that makes a merged migration immutable: without it an
 *    edit followed by `db:lock` would pass the first two.
 *
 * `base` is `undefined` where there is no merge base to read (a pipeline on
 * `main`, a clone too shallow): the third is then not checked, and the report
 * says so. With no lock file the lock is inactive, which the tests' fixtures
 * and nothing else rely on.
 */
export function checkLock(
  dir: string,
  migrations: readonly Migration[],
  base?: ReadonlyMap<string, string>,
): {
  active: boolean;
  findings: Finding[];
} {
  const path = join(dir, LOCK_FILE);
  if (!existsSync(path)) return { active: false, findings: [] };
  const byName = new Map(migrations.map((m) => [m.name, m.sql]));
  const lock = parseLock(readFileSync(path, "utf8"));
  const findings: Finding[] = [];
  const fail = (migration: string, message: string) =>
    findings.push({ invariant: 5, migration, message, severity: "fail" });

  for (const [name, hash] of lock) {
    const sql = byName.get(name);
    const merged = base?.has(name) ?? false;
    if (sql === undefined) {
      fail(name, merged ? "is on main and its folder is gone" : "is locked and its folder is gone");
    } else if (sha256(sql) !== hash) {
      fail(
        name,
        merged
          ? "is on main and its migration.sql changed: write a new migration instead"
          : "changed since it was locked: run `npm run db:lock` once its SQL is final",
      );
    }
  }
  for (const { name } of migrations) {
    if (!lock.has(name)) fail(name, "has no line in RELEASED.lock: run `npm run db:lock`");
  }
  for (const [name, hash] of base ?? []) {
    if (!lock.has(name)) fail(name, "is on main and its lock line is gone");
    else if (lock.get(name) !== hash) {
      fail(name, "is on main and its lock line changed: a merged migration is never re-locked");
    }
  }
  return { active: true, findings };
}

/** The statements D73.3 calls destructive: they break the code of the release before. */
const DESTRUCTIVE = [
  /\bDROP\s+COLUMN\b/i,
  /\bDROP\s+TABLE\b/i,
  /\bALTER\s+TABLE\s+[^;]*?\bRENAME\b/i,
  /\bALTER\s+COLUMN\s+"?\w+"?\s+SET\s+NOT\s+NULL\b/i,
  /\bALTER\s+COLUMN\s+"?\w+"?\s+(?:SET\s+DATA\s+)?TYPE\b/i,
];

/** SQL with its comments removed, so a sentence about a DROP is not one. */
export function withoutComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, "");
}

/**
 * Invariant 6: a destructive statement carries `-- contract-of: <version>`,
 * the release whose code stopped using the old shape. A warning before 1.0,
 * a failure once the lock exists.
 */
export function checkContractOf(migrations: readonly Migration[], released: boolean): Finding[] {
  const findings: Finding[] = [];
  for (const { name, sql } of migrations) {
    if (name === BASELINE) continue;
    const body = withoutComments(sql);
    const hit = DESTRUCTIVE.find((pattern) => pattern.test(body));
    if (!hit || /^-- contract-of: \S+/m.test(sql)) continue;
    findings.push({
      invariant: 6,
      migration: name,
      message: `has a destructive statement (${hit.exec(body)![0].replace(/\s+/g, " ")}) and no \`-- contract-of: <version>\``,
      severity: released ? "fail" : "warn",
    });
  }
  return findings;
}

/** SQL with each comment blanked in place, so an offset in it is one in the file. */
function commentsBlanked(sql: string): string {
  const blank = (comment: string) => comment.replace(/[^\n]/g, " ");
  return sql.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/--[^\n]*/g, blank);
}

const TABLE = String.raw`(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?"?(\w+)"?`;

/**
 * The statements that hold a lock which blocks writes for as long as the
 * table is large, each with the online form `docs/migrations.md` gives. The
 * first group is the table.
 */
const BLOCKING: readonly { pattern: RegExp; what: string; instead: string }[] = [
  {
    pattern:
      /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY\b)[^;]*?\bON\s+(?:ONLY\s+)?"?(\w+)"?/gi,
    what: "builds an index",
    instead: "CREATE INDEX CONCURRENTLY, alone in its migration",
  },
  {
    pattern: new RegExp(
      String.raw`\bALTER\s+TABLE\s+${TABLE}[^;]*?\bADD\s+(?:CONSTRAINT\s+"?\w+"?\s+)?(?:FOREIGN\s+KEY|CHECK)\b(?![^;]*\bNOT\s+VALID\b)`,
      "gi",
    ),
    what: "adds a constraint that scans the table",
    instead: "add it NOT VALID, then VALIDATE CONSTRAINT in the next migration",
  },
  {
    pattern: new RegExp(
      String.raw`\bALTER\s+TABLE\s+${TABLE}[^;]*?\bADD\s+(?:CONSTRAINT\s+"?\w+"?\s+)?(?:UNIQUE|PRIMARY\s+KEY)\b(?!\s+USING\s+INDEX\b)`,
      "gi",
    ),
    what: "adds a constraint that builds its index",
    instead: "build the index CONCURRENTLY first, then ADD CONSTRAINT … USING INDEX",
  },
  {
    pattern: new RegExp(
      String.raw`\bALTER\s+TABLE\s+${TABLE}[^;]*?\bALTER\s+COLUMN\s+"?\w+"?\s+SET\s+NOT\s+NULL\b`,
      "gi",
    ),
    what: "sets a column NOT NULL",
    instead: "prove it with a validated CHECK (… IS NOT NULL) first",
  },
  {
    pattern: new RegExp(
      String.raw`\bALTER\s+TABLE\s+${TABLE}[^;]*?\bALTER\s+COLUMN\s+"?\w+"?\s+(?:SET\s+DATA\s+)?TYPE\b`,
      "gi",
    ),
    what: "changes a column's type",
    instead: "add a new column, backfill it, and contract the old one a release later",
  },
];

/**
 * Invariant 9 (#1211): a statement that blocks writes to a table for as long
 * as the table is large is written in its online form, or carries
 * `-- lock-ok: <reason>` above it. A table the same migration creates is
 * empty, and is left alone. A warning before 1.0, when no instance holds
 * rows to block; a failure once the lock exists. Every migration but the
 * baseline is read, on every run: a migration was held to this when it was
 * merged, so one on `main` passes already.
 */
export function checkOnline(migrations: readonly Migration[], locked: boolean): Finding[] {
  const findings: Finding[] = [];
  for (const { name, sql } of migrations) {
    if (name === BASELINE) continue;
    const body = commentsBlanked(sql);
    const created = new Set(
      [...body.matchAll(/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?/gi)].map(
        (m) => m[1]!,
      ),
    );
    for (const { pattern, what, instead } of BLOCKING) {
      for (const hit of body.matchAll(pattern)) {
        const table = hit[1]!;
        if (created.has(table)) continue;
        // The statement's own comments: what the file holds between the end
        // of the statement before and the end of this one.
        const from = body.lastIndexOf(";", hit.index) + 1;
        const to = body.indexOf(";", hit.index);
        if (/^[ \t]*-- lock-ok: \S/m.test(sql.slice(from, to === -1 ? undefined : to))) continue;
        findings.push({
          invariant: 9,
          migration: name,
          message: `${what} on "${table}" under a lock that blocks writes (${instead}), and has no \`-- lock-ok: <reason>\``,
          severity: locked ? "fail" : "warn",
        });
      }
    }
  }
  return findings;
}

const REWRITE = [
  /ALTER\s+TABLE\s+(?:ONLY\s+)?"?(\w+)"?[^;]*?\bALTER\s+COLUMN\s+"?\w+"?\s+(?:SET\s+DATA\s+)?TYPE\b/gi,
  /ALTER\s+TABLE\s+(?:ONLY\s+)?"?(\w+)"?[^;]*?\bADD\s+COLUMN\b[^;]*?\bGENERATED\s+ALWAYS\s+AS\b[^;]*?\bSTORED\b/gi,
  /ALTER\s+TABLE\s+(?:ONLY\s+)?"?(\w+)"?[^;]*?\bADD\s+COLUMN\b[^;]*?\bDEFAULT\s+(?:gen_random_uuid|random|clock_timestamp|uuid_generate_\w+|nextval)\s*\(/gi,
];

/**
 * Invariant 7: a statement that rewrites a table leaves it with no statistics,
 * and the planner guesses until autovacuum happens to analyse it. The
 * migration that rewrites ends with `ANALYZE <table>`.
 */
export function checkAnalyze(migrations: readonly Migration[]): Finding[] {
  const findings: Finding[] = [];
  for (const { name, sql } of migrations) {
    if (name === BASELINE) continue;
    const body = withoutComments(sql);
    const rewritten = new Set(
      REWRITE.flatMap((pattern) => [...body.matchAll(pattern)].map((m) => m[1]!)),
    );
    for (const table of rewritten) {
      if (new RegExp(`\\bANALYZE\\s+"?${table}"?\\s*;`, "i").test(body)) continue;
      findings.push({
        invariant: 7,
        migration: name,
        message: `rewrites "${table}" and does not end with \`ANALYZE "${table}"\``,
        severity: "fail",
      });
    }
  }
  return findings;
}

/**
 * Invariant 8's rules about what a module's migration may do (D-004 rules 2
 * and 3): it never alters a table the kernel owns, and every table it creates
 * carries its prefix. Which way its foreign keys point is read off the
 * migrated database (`database.ts`), with the same exception list as the
 * schema's check.
 */
export function checkModuleMigrations(
  migrations: readonly Migration[],
  ownerOfTable: (table: string) => string | undefined,
  /** The data contract's columns by kernel table (T73.4); a reference outside it is flagged. */
  contract: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  released = false,
): Finding[] {
  const findings: Finding[] = [];
  for (const { name, sql } of migrations) {
    const module = parseName(name)?.module;
    if (module === undefined) continue;
    const body = withoutComments(sql);
    for (const [, table] of body.matchAll(
      /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?"?(\w+)"?/gi,
    )) {
      if (ownerOfTable(table!) === "kernel") {
        findings.push({
          invariant: 8,
          migration: name,
          message: `alters the kernel's table "${table}"; extend it with a table of its own`,
          severity: "fail",
        });
      }
    }
    for (const [, table] of body.matchAll(
      /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?/gi,
    )) {
      if (!table!.startsWith(`${module}_`)) {
        findings.push({
          invariant: 8,
          migration: name,
          message: `creates "${table}", which is not prefixed "${module}_"`,
          severity: "fail",
        });
      }
    }
    // The data contract (T73.4): a module points only at kernel columns the
    // contract publishes. A warning before 1.0, a failure once the lock exists.
    for (const [, table, list] of body.matchAll(/\bREFERENCES\s+"?(\w+)"?\s*\(([^)]*)\)/gi)) {
      if (ownerOfTable(table!) !== "kernel") continue;
      const published = contract.get(table!) ?? new Set<string>();
      for (const column of list!.split(",").map((c) => c.trim().replace(/"/g, ""))) {
        if (published.has(column)) continue;
        findings.push({
          invariant: 8,
          migration: name,
          message: `references "${table}"("${column}"), which is not in the data contract (docs/data-contract.md)`,
          severity: released ? "fail" : "warn",
        });
      }
    }
  }
  return findings;
}
