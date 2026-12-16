import { databaseName, withDatabase } from "../../db-check/database.js";

/**
 * 🔒 The only databases the squash creates, migrates and drops (M73 T73.5
 * AC5): `<name>_squash_a`, built from the chain, and `<name>_squash_b`, from
 * the baseline. Its own guard, not db:check's `_dbcheck` one nor the test
 * harness's character check, which accepts `quarkino_core`.
 */
export const SQUASH_DATABASE = /^[A-Za-z0-9_]+_squash_[ab]$/;

export function assertSquashDatabase(url: string, env: NodeJS.ProcessEnv = process.env): void {
  const name = databaseName(url);
  if (env.DATABASE_URL && databaseName(env.DATABASE_URL) === name) {
    throw new Error(`squash: refusing "${name}": it is DATABASE_URL's database`);
  }
  if (!SQUASH_DATABASE.test(name)) {
    throw new Error(
      `squash: refusing "${name}": the squash drops and recreates its databases, so it only ` +
        "uses ones whose names end in `_squash_a` or `_squash_b`",
    );
  }
}

/**
 * The two databases: `<database>_squash_a` and `_squash_b` on the server of
 * `SQUASH_DATABASE_URL`, `TEST_DATABASE_URL` or else `DATABASE_URL`, so a
 * worktree, a checkout and a test worker each get their own pair.
 */
export function squashUrls(env: NodeJS.ProcessEnv = process.env): { a: string; b: string } {
  const base = env.SQUASH_DATABASE_URL ?? env.TEST_DATABASE_URL ?? env.DATABASE_URL;
  if (!base) throw new Error("squash: set TEST_DATABASE_URL or DATABASE_URL");
  const url = new URL(base);
  url.search = "";
  const name = databaseName(base).replace(/_squash_[ab]$/, "");
  const urls = {
    a: withDatabase(url.toString(), `${name}_squash_a`),
    b: withDatabase(url.toString(), `${name}_squash_b`),
  };
  assertSquashDatabase(urls.a, env);
  assertSquashDatabase(urls.b, env);
  return urls;
}
