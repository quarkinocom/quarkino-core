import "dotenv/config";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DEPENDS_ON, MIGRATIONS, declaredKeys, unexplained } from "./check.js";
import { CANNOT_EXPRESS } from "./lists.js";
import {
  checkDatabaseUrl,
  databaseName,
  deploy,
  diffAgainstSchema,
  drop,
  recreate,
  withDatabase,
} from "./database.js";
import { BASELINE, closure, LOCK_FILE, parseName, readMigrations, sha256 } from "./migrations.js";

/**
 * `npm run db:migration -- <name> [--module <id>]` (M73 T73.7): a new
 * migration's folder, drafted, in place of `prisma migrate dev`.
 *
 * It builds the folder into a disposable database (`<db>_dbcheck_draft`),
 * asks Prisma what would take that database to `prisma/schema/`, sets aside
 * what the schema cannot express (the list `db:check` keeps) and the drop of
 * each key `projects/project.json` declares (#1455), and writes the
 * rest into `prisma/migrations/<timestamp>_[<module>__]<name>/migration.sql`.
 * A module's draft starts with its `-- depends-on:` header. Nothing is
 * applied anywhere: the author adds what the schema cannot declare
 * (docs/migrations.md), then runs `npm run db:check`.
 *
 * `migrate dev` does neither: it writes every statement Prisma's diff holds,
 * the ones that undo the raw section included, into the new migration, and
 * names it by the clock even when the folder's last name sorts later.
 */

const NAME = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;

export interface DraftInput {
  name: string;
  module?: string;
  now: Date;
  /** The folder's migration names. */
  existing: readonly string[];
  dependsOn: ReadonlyMap<string, readonly string[]>;
  /** The statements Prisma's diff holds, with the permanent list set aside. */
  statements: readonly string[];
}

export interface Draft {
  folder: string;
  sql: string;
}

const stamp = (date: Date) => date.toISOString().replace(/\D/g, "").slice(0, 14);

function dateOf(timestamp: string): Date {
  const [y, mo, d, h, mi, s] = [0, 4, 6, 8, 10, 12].map((at, i) =>
    Number(timestamp.slice(at, i === 0 ? 4 : at + 2)),
  );
  return new Date(Date.UTC(y!, mo! - 1, d!, h!, mi!, s!));
}

/**
 * The draft's folder name and SQL. Its timestamp is now, or one second after
 * the folder's last one when that sorts later: a new migration must run after
 * every migration already there, whatever the clock says.
 */
export function draftMigration(input: DraftInput): Draft {
  if (!NAME.test(input.name)) {
    throw new Error(
      `db:migration: "${input.name}" is not lower-case words joined by single underscores`,
    );
  }
  if (input.module !== undefined && !input.dependsOn.has(input.module)) {
    throw new Error(`db:migration: there is no module "${input.module}"`);
  }
  const stamps = input.existing
    .map((name) => (name === BASELINE ? undefined : parseName(name)?.timestamp))
    .filter((timestamp): timestamp is string => timestamp !== undefined)
    .sort();
  const last = stamps.at(-1);
  let timestamp = stamp(input.now);
  if (last !== undefined && timestamp <= last) {
    timestamp = stamp(new Date(dateOf(last).getTime() + 1000));
  }
  const folder = `${timestamp}_${input.module ? `${input.module}__` : ""}${input.name}`;

  const lines: string[] = [];
  if (input.module !== undefined) {
    const allowed = closure(input.module, input.dependsOn);
    const builds = [...input.existing]
      .sort()
      .filter((name) => {
        const owner = name === BASELINE ? undefined : parseName(name)?.module;
        return owner === undefined || allowed.has(owner);
      })
      .at(-1);
    if (builds === undefined) {
      throw new Error(`db:migration: no migration in the folder for ${folder} to depend on`);
    }
    lines.push(`-- depends-on: ${builds}`);
  }
  lines.push(
    input.statements.length > 0
      ? `${input.statements.join(";\n\n")};`
      : "-- prisma/schema/ and the migrations agree: write the raw SQL this migration adds.",
  );
  return { folder, sql: `${lines.join("\n")}\n` };
}

/** `<name> [--module <id>]`, in either order. */
export function parseArguments(args: readonly string[]): { name?: string; module?: string } {
  const at = args.indexOf("--module");
  const module = at >= 0 ? args[at + 1] : undefined;
  const name = args.find((arg, index) => !arg.startsWith("--") && (at < 0 || index !== at + 1));
  return { ...(name !== undefined ? { name } : {}), ...(module !== undefined ? { module } : {}) };
}

async function main(): Promise<void> {
  const { name, module } = parseArguments(process.argv.slice(2));
  if (!name) {
    console.error("usage: npm run db:migration -- <name> [--module <id>]");
    process.exitCode = 1;
    return;
  }
  const existing = readMigrations(MIGRATIONS).map((migration) => migration.name);
  const base = checkDatabaseUrl();
  const url = withDatabase(base, `${databaseName(base)}_draft`);
  let statements: string[];
  await recreate(url);
  try {
    const deployed = await deploy(url);
    if (!deployed.ok) {
      throw new Error(
        `db:migration: the folder does not apply (${deployed.failed ?? "see npm run db:check"})`,
      );
    }
    statements = unexplained(diffAgainstSchema(url), CANNOT_EXPRESS, declaredKeys());
  } finally {
    await drop(url);
  }
  const draft = draftMigration({
    name,
    ...(module !== undefined ? { module } : {}),
    now: new Date(),
    existing,
    dependsOn: DEPENDS_ON,
    statements,
  });
  const dir = join(MIGRATIONS, draft.folder);
  if (existsSync(dir)) throw new Error(`db:migration: ${dir} exists`);
  mkdirSync(dir);
  writeFileSync(join(dir, "migration.sql"), draft.sql);
  // Locked as drafted, so the folder and the lock never disagree about which
  // migrations exist. Its own line only: no other is rewritten here. `db:lock`
  // locks it again once the SQL is final (#1355).
  appendFileSync(join(MIGRATIONS, LOCK_FILE), `${draft.folder} ${sha256(draft.sql)}\n`);
  console.log(
    `db:migration: wrote prisma/migrations/${draft.folder}/migration.sql ` +
      `(${statements.length} statement(s) from prisma/schema/).\n` +
      "Add what the schema cannot declare (docs/migrations.md). When the SQL is final, run\n" +
      "`npm run db:lock`, then `npm run db:check`.\n" +
      "The merge request adds an upgrade note of kind: migration (docs/upgrade-notes/README.md).",
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
