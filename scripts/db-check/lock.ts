import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { lockAt, MIGRATIONS, REPO } from "./check.js";
import {
  LOCK_FILE,
  parseLock,
  readMigrations,
  renderLock,
  sha256,
  type Migration,
} from "./migrations.js";

/**
 * `npm run db:lock` (#1355): writes `prisma/migrations/RELEASED.lock` for the
 * folder as it stands, once a new migration's SQL is final.
 *
 *     npm run db:lock -- [--base <commit>]
 *
 * It is the `atlas migrate hash` of this repository, with one refusal Atlas
 * leaves to review: a migration the merge base already locks is never
 * re-locked. Its file has run somewhere, so a change to it is a new migration,
 * and this command says so and writes nothing. `--base` defaults to the merge
 * base with `origin/main`.
 */
export interface LockPlan {
  /** Why nothing may be written; empty when the lock can be. */
  refused: string[];
  /** The lock file's next text. */
  next: string;
  /** The migrations whose line is new or changed, and the lines that go. */
  changed: string[];
  dropped: string[];
}

/** What `db:lock` would write, and what stops it. */
export function planLock(
  migrations: readonly Migration[],
  current: ReadonlyMap<string, string>,
  merged: ReadonlyMap<string, string>,
): LockPlan {
  const byName = new Map(migrations.map((m) => [m.name, m.sql]));
  const refused = [...merged].flatMap(([name, hash]) => {
    const sql = byName.get(name);
    if (sql === undefined) return [`${name} is on main and its folder is gone`];
    return sha256(sql) === hash ? [] : [`${name} is on main and its migration.sql changed`];
  });
  const next = renderLock(migrations);
  const after = parseLock(next);
  return {
    refused,
    next,
    changed: [...after].filter(([name, hash]) => current.get(name) !== hash).map(([name]) => name),
    dropped: [...current.keys()].filter((name) => !after.has(name)),
  };
}

function main(): number {
  const at = process.argv.indexOf("--base");
  const given = at === -1 ? undefined : process.argv[at + 1];
  const base =
    given ??
    spawnSync("git", ["merge-base", "HEAD", "origin/main"], {
      cwd: REPO,
      encoding: "utf8",
    }).stdout.trim();
  const merged = (base ? lockAt(base) : undefined) ?? new Map<string, string>();
  const migrations = readMigrations(MIGRATIONS);
  const path = join(MIGRATIONS, LOCK_FILE);
  const current = existsSync(path)
    ? parseLock(readFileSync(path, "utf8"))
    : new Map<string, string>();
  const plan = planLock(migrations, current, merged);
  if (plan.refused.length > 0) {
    console.error(
      `db:lock: nothing written.\n${plan.refused.map((line) => `  ${line}`).join("\n")}\n` +
        "A migration that has reached main is never edited or removed: restore it " +
        "(`git checkout <base> -- prisma/migrations/<name>`) and write a new migration.",
    );
    return 1;
  }
  writeFileSync(path, plan.next);
  console.log(
    plan.changed.length + plan.dropped.length === 0
      ? `db:lock: ${LOCK_FILE} is current (${migrations.length} migration(s)).`
      : `db:lock: wrote ${LOCK_FILE} — locked ${plan.changed.join(", ") || "nothing new"}` +
          (plan.dropped.length > 0 ? `; dropped ${plan.dropped.join(", ")}` : "") +
          ".",
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
