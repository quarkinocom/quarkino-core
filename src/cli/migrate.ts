import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `prisma migrate deploy`, run by `install` before anything is written (M74
 * T74.6). The LOCAL Prisma CLI, pinned by M73 T73.8: `npx --no` refuses to
 * fetch a package it does not find, so an image without it fails here rather
 * than downloading whatever version a registry offers.
 *
 * From the package root, where `prisma.config.ts` names the schema folder and
 * the migrations: `src/cli/` in a checkout, `dist/cli/` in the image, both two
 * levels down.
 */

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

export class MigrationFailedError extends Error {
  constructor(readonly output: string) {
    super("the migrations did not apply");
    this.name = "MigrationFailedError";
  }
}

/**
 * A Prisma config for a migrations folder that is not this build's: a test's
 * (M74 T74.8). Beside `prisma/config`, which it imports, and never committed.
 */
function configFor(migrations: string): string {
  const folder = resolve(migrations);
  if (!existsSync(folder)) throw new MigrationFailedError(`${folder} is not a folder`);
  const dir = join(ROOT, "node_modules/.cache/quarkino-cli");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `prisma.config.${process.pid}.${Date.now()}.ts`);
  writeFileSync(
    path,
    [
      'import { defineConfig } from "prisma/config";',
      "export default defineConfig({",
      `  schema: ${JSON.stringify(join(ROOT, "prisma/schema"))},`,
      `  migrations: { path: ${JSON.stringify(folder)} },`,
      "  datasource: { url: process.env.DATABASE_URL! },",
      "});",
      "",
    ].join("\n"),
  );
  return path;
}

/** The migrations `migrate deploy` printed as applied, in order: its ``Applying migration `x` `` lines. */
export function appliedIn(lines: readonly string[]): string[] {
  return lines
    .map((line) => /Applying migration `([^`]+)`/.exec(line)?.[1])
    .filter((name): name is string => name !== undefined);
}

/**
 * Apply every pending migration to the database `env.DATABASE_URL` names; its
 * output, in lines. `migrations` names another folder, for a test.
 */
export function applyMigrations(env: NodeJS.ProcessEnv, migrations?: string): string[] {
  const config = migrations ? ["--config", configFor(migrations)] : [];
  const result = spawnSync("npx", ["--no", "prisma", "migrate", "deploy", ...config], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.error) throw new MigrationFailedError(result.error.message);
  if (result.status !== 0) throw new MigrationFailedError(output);
  return output.split("\n").filter((line) => line.trim() !== "");
}
