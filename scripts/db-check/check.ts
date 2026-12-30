import "dotenv/config";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  readSchemaSources,
  readWholeSchema,
  SCHEMA_DIR,
} from "../../src/data/models/schema-source.js";
import { modelOwners } from "../deps/tables.js";
import {
  REFERENCE_EXCEPTIONS,
  classifyReference,
  referenceKey,
} from "../../src/data/models/references.js";
import { schemaState } from "../../src/data/schema-state.js";
import type { ProjectForeignKey } from "../project/project-file.js";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { installProcessComposition } from "../../src/modules/composed.js";
import {
  FIRST_PARTY_UNITS,
  REGISTERED_UNITS,
  registeredComposition,
} from "../../src/modules/first-party-units.js";
import { modelOwner as registeredOwner } from "../../src/services/authz/scoped-tables.js";
import { contractByTable, readContract } from "../data-contract/contract.js";
import { readProjectFile } from "../project/project-file.js";
import {
  assertDisposable,
  checkDatabaseUrl,
  databaseName,
  deploy,
  diffAgainstSchema,
  drop,
  foreignKeys,
  recreate,
  type CatalogueKey,
} from "./database.js";
import { checkDeclaredKeys, isDeclaredKeyDrop } from "./declared-keys.js";
import { CANNOT_EXPRESS, type CannotExpressEntry } from "./lists.js";
import {
  checkAnalyze,
  checkContractOf,
  checkLock,
  checkModuleMigrations,
  checkNaming,
  checkOnline,
  INVARIANTS,
  LOCK_FILE,
  parseLock,
  readMigrations,
  type Finding,
  type Migration,
} from "./migrations.js";

/**
 * `npm run db:check` (M73 T73.3, D-004 rule 9): the migration invariants, as
 * a gate step of its own.
 *
 *   1. the migrations apply to an empty database;
 *   2. what they build is what `prisma/schema/` says, once the objects the
 *      schema cannot express are set aside;
 *   3. that database and the folder agree both ways (`schemaState()`);
 *   4. names, order and a module migration's `-- depends-on:` header;
 *   5. every migration is in `RELEASED.lock` with its sha256, and one that
 *      has reached `main` never changes (`--base <commit>` gives the lock
 *      to hold it to);
 *   6. a destructive statement carries `-- contract-of:`;
 *   7. a table rewrite ends with `ANALYZE`;
 *   8. the data-layer rules: no foreign key from the kernel to a module or
 *      against a `dependsOn` edge beyond the recorded exceptions, and a
 *      module's migration never alters a kernel table or creates an
 *      unprefixed one;
 *   9. a statement that blocks writes to a table that already exists is in
 *      its online form or carries `-- lock-ok:`.
 *
 *  10. a foreign key `projects/project.json` declares (#1455) is allowed (to a
 *      published column, from a project's own table) and is in the database,
 *      with its target and `ON DELETE`.
 *
 * 6, 9 and 8's data-contract rule were warnings until `RELEASED.lock` existed
 * (M75 T75.2); with it they fail.
 *
 * 🔒 It creates, migrates and drops one database, whose name must end in
 * `_dbcheck` and must not be `DATABASE_URL`'s: it refuses anything else
 * before connecting.
 */

export const REPO = join(import.meta.dirname, "../..");
export const MIGRATIONS = join(REPO, "prisma/migrations");

/**
 * Every registered module with what it depends on: the core's, and those of a
 * project built on it (#1380). A project's migration is named for its module
 * and held to a module's rules, as a first-party one is.
 */
export const DEPENDS_ON = new Map(
  REGISTERED_UNITS.filter((unit) => unit.id !== "kernel").map((module) => [
    module.id,
    module.dependsOn,
  ]),
);

/**
 * A model's owner: the unit that classifies it, or, for a model marked
 * `@@ignore`, which no registry holds, the unit whose folder declares it. Its
 * table is in the database until the drop, and is somebody's until then.
 */
const ignoredOwners = (() => {
  const declared = modelOwners(SCHEMA_DIR);
  const read = readSchemaSources();
  return new Map(
    [...declared].filter(([model]) => !new RegExp(`^model ${model} `, "m").test(read)),
  );
})();
const modelOwner = (model: string) => registeredOwner(model) ?? ignoredOwners.get(model);

/** Each model's table, and each relation field's columns, from the schema. */
export function schemaTables(source: string = readWholeSchema()) {
  const tableOf = new Map<string, string>();
  const columnsOf = new Map<string, string[]>();
  for (const [, model, body] of source.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    tableOf.set(model!, /@@map\("([^"]+)"\)/.exec(body!)?.[1] ?? model!);
    const columnOf = new Map<string, string>();
    for (const [, field, rest] of body!.matchAll(/^\s+(\w+)\s+\w+(?:\[\]|\?)?\s*(.*)$/gm)) {
      columnOf.set(field!, /@map\("([^"]+)"\)/.exec(rest!)?.[1] ?? field!);
    }
    for (const [, field, keys] of body!.matchAll(
      /^\s+(\w+)\s+\w+\??\s+@relation\([^)]*\bfields:\s*\[([^\]]*)\]/gm,
    )) {
      columnsOf.set(
        `${model}.${field}`,
        keys!.split(",").map((key) => columnOf.get(key.trim()) ?? key.trim()),
      );
    }
  }
  return { tableOf, columnsOf };
}

/** Invariant 8 on the catalogue: each key's direction, excused only by the shared list. */
export function checkCatalogueKeys(keys: readonly CatalogueKey[], source?: string): Finding[] {
  const { tableOf, columnsOf } = schemaTables(source);
  const modelOf = new Map([...tableOf].map(([model, table]) => [table, model]));
  const excused = new Map(
    REFERENCE_EXCEPTIONS.map((exception) => [
      `${tableOf.get(exception.model)}(${(columnsOf.get(referenceKey(exception)) ?? []).join(",")})`,
      exception,
    ]),
  );
  const findings: Finding[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    const at = `${key.table}(${key.columns.join(",")})`;
    const model = modelOf.get(key.table);
    const target = modelOf.get(key.target);
    const kind =
      model && target
        ? classifyReference({ model, field: key.constraint, target }, modelOwner, DEPENDS_ON)
        : "unowned";
    if (kind !== "kernel-to-module" && kind !== "against-dependency" && kind !== "unowned")
      continue;
    if (excused.has(at)) {
      seen.add(at);
      continue;
    }
    findings.push({
      invariant: 8,
      message: `${key.constraint} on ${at} → ${key.target} is ${kind}`,
      severity: "fail",
    });
  }
  for (const [at, exception] of excused) {
    if (seen.has(at)) continue;
    findings.push({
      invariant: 8,
      message: `the exception for ${referenceKey(exception)} → ${exception.target} names a key the database no longer has; remove it`,
      severity: "fail",
    });
  }
  return findings;
}

/**
 * Invariant 2's diff, statement by statement, less what the schema cannot
 * express and the drop of each key a project declares (#1455): the key is in
 * the project's migration and not in the schema, so the diff wants it gone.
 */
export function unexplained(
  diff: string,
  permanent: readonly CannotExpressEntry[] = CANNOT_EXPRESS,
  declared: readonly ProjectForeignKey[] = [],
): string[] {
  const statements = diff
    .split(/;\s*\n/)
    .map((statement) => statement.trim().replace(/;$/, ""))
    .filter((statement) => statement.replace(/^--.*$/gm, "").trim() !== "");
  return statements.filter(
    (statement) =>
      !permanent.some((entry) => entry.statement.test(statement)) &&
      !isDeclaredKeyDrop(statement, declared),
  );
}

/** The file invariants, over any migration folder (the tests' fixtures included). */
export function fileFindings(
  dir: string,
  migrations: readonly Migration[] = readMigrations(dir),
  /** The merge base's lock, where there is one to read (invariant 5). */
  baseLock?: ReadonlyMap<string, string>,
) {
  const { tableOf } = schemaTables();
  const ownerOfTable = new Map([...tableOf].map(([model, table]) => [table, modelOwner(model)]));
  const lock = checkLock(dir, migrations, baseLock);
  return {
    lockActive: lock.active,
    findings: [
      ...checkNaming(migrations, DEPENDS_ON),
      ...lock.findings,
      ...checkContractOf(migrations, lock.active),
      ...checkAnalyze(migrations),
      ...checkOnline(migrations, lock.active),
      ...checkModuleMigrations(
        migrations,
        (table) => ownerOfTable.get(table),
        contractByTable(readContract(readSchemaSources(), modelOwner)),
        lock.active,
      ),
    ],
  };
}

/** The keys `projects/project.json` declares; none in the core, which has no such file. */
export function declaredKeys(root: string = REPO): readonly ProjectForeignKey[] {
  return readProjectFile(root)?.foreignKeys ?? [];
}

/** Invariant 10 over the migrated database's keys, with what the build knows of its tables. */
export function declaredKeyFindings(
  declared: readonly ProjectForeignKey[],
  held: Awaited<ReturnType<typeof foreignKeys>>,
): Finding[] {
  if (declared.length === 0) return [];
  const { tableOf } = schemaTables();
  const firstParty = new Set(FIRST_PARTY_UNITS.map((unit) => unit.id));
  return checkDeclaredKeys({
    declared,
    contract: contractByTable(readContract(readSchemaSources(), modelOwner)),
    ownerOfTable: new Map([...tableOf].map(([model, table]) => [table, modelOwner(model)])),
    projectOwners: new Set(
      REGISTERED_UNITS.filter((unit) => !firstParty.has(unit.id)).map((unit) => unit.id),
    ),
    held,
  });
}

async function databaseFindings(url: string): Promise<Finding[]> {
  const declared = declaredKeys();
  const findings: Finding[] = [];
  await recreate(url);
  const deployed = await deploy(url);
  if (!deployed.ok) {
    findings.push({
      invariant: 1,
      migration: deployed.failed,
      message: `does not apply to an empty database:\n${deployed.output.trim()}`,
      severity: "fail",
    });
    return findings;
  }
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const state = await schemaState(client, MIGRATIONS);
    for (const name of state.pending)
      findings.push({
        invariant: 3,
        migration: name,
        message: "is in the folder and not applied",
        severity: "fail",
      });
    for (const name of state.unknown)
      findings.push({
        invariant: 3,
        migration: name,
        message: "is applied and not in the folder",
        severity: "fail",
      });
    for (const name of state.failed)
      findings.push({ invariant: 3, migration: name, message: "failed halfway", severity: "fail" });
  } finally {
    await client.$disconnect();
  }
  const rest = unexplained(diffAgainstSchema(url), CANNOT_EXPRESS, declared);
  if (rest.length > 0) {
    findings.push({
      invariant: 2,
      message: `the migrations and prisma/schema/ differ:\n${rest.map((s) => `    ${s.replace(/\n/g, "\n    ")};`).join("\n")}`,
      severity: "fail",
    });
  }
  const held = await foreignKeys(url);
  findings.push(...checkCatalogueKeys(held), ...declaredKeyFindings(declared, held));
  return findings;
}

/**
 * A group of findings as report lines, by invariant, each invariant with the
 * section of `docs/migrations.md` that says what it means (T73.7 AC2).
 */
export function renderFindings(title: string, findings: readonly Finding[]): string[] {
  if (findings.length === 0) return [];
  const lines = ["", title];
  let current: number | undefined;
  for (const f of [...findings].sort((a, b) => a.invariant - b.invariant)) {
    if (f.invariant !== current) {
      current = f.invariant;
      const section = INVARIANTS[f.invariant];
      lines.push(
        section
          ? `  [${f.invariant}] ${section.title} — docs/migrations.md#${section.anchor}`
          : `  [${f.invariant}]`,
      );
    }
    lines.push(`      ${f.migration ? `${f.migration} ` : ""}${f.message}`);
  }
  return lines;
}

const option = (name: string) => {
  const at = process.argv.indexOf(name);
  const value = at === -1 ? undefined : process.argv[at + 1];
  return value && !value.startsWith("--") ? value : undefined;
};

const git = (args: string[]) =>
  spawnSync("git", args, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/**
 * The lock at `base`, as `deps:check` reads its ratchet there. `null` when the
 * commit has no lock (it predates it); `undefined` when the commit is not
 * here even after a fetch, as on a clone too shallow to reach it.
 */
export function lockAt(base: string): Map<string, string> | null | undefined {
  const hasCommit = () => git(["cat-file", "-e", `${base}^{commit}`]).status === 0;
  if (!hasCommit()) git(["fetch", "--depth=1", "origin", base]);
  if (!hasCommit()) return undefined;
  const shown = git(["show", `${base}:prisma/migrations/${LOCK_FILE}`]);
  return shown.status === 0 ? parseLock(shown.stdout) : null;
}

function print(title: string, findings: readonly Finding[]): void {
  for (const line of renderFindings(title, findings)) console.log(line);
}

async function main(): Promise<void> {
  // A reference's owner is read from the models the units declare (M76 D76.4):
  // the tree's, every registered unit's, whatever an instance runs.
  installProcessComposition(registeredComposition());
  const keep = process.argv.includes("--keep");
  const started = Date.now();
  const url = checkDatabaseUrl();
  assertDisposable(url);
  const migrations = readMigrations(MIGRATIONS);
  const base = option("--base");
  const baseLock = base ? lockAt(base) : undefined;
  const files = fileFindings(MIGRATIONS, migrations, baseLock ?? undefined);
  let databased: Finding[];
  try {
    databased = await databaseFindings(url);
  } finally {
    if (!keep) await drop(url);
  }
  const findings = [...files.findings, ...databased];
  const failures = findings.filter((f) => f.severity === "fail");
  const warnings = findings.filter((f) => f.severity === "warn");

  console.log(
    `db:check: ${migrations.length} migrations, database ${databaseName(url)}` +
      `${keep ? " (kept)" : ""}; lock ${files.lockActive ? "active" : "inactive"}, ` +
      (baseLock
        ? `held to the ${baseLock.size} line(s) of ${base}`
        : base
          ? `not held to ${base}: ${baseLock === null ? "it has no lock" : "the commit is not here"}`
          : "not held to a merge base (none given)"),
  );
  print("Failures:", failures);
  print("Warnings:", warnings);
  console.log(
    `\ndb:check ${failures.length === 0 ? "passed" : "failed"} in ${((Date.now() - started) / 1000).toFixed(1)} s` +
      ` — ${failures.length} failure(s), ${warnings.length} warning(s), ` +
      `${CANNOT_EXPRESS.length} object(s) the schema cannot express.`,
  );
  process.exitCode = failures.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
