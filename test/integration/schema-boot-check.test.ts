import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import {
  checkSchemaAtBoot,
  MIGRATIONS_DIR,
  SchemaBehindError,
  shippedMigrations,
  type RawQuery,
} from "../../src/data/schema-state.js";
import { prisma, resetDatabase, seedOrderWorkflowForTest } from "../helpers/db.js";

/**
 * The API's boot check (M74 T74.8): a database behind the image stops the
 * boot, one ahead of it starts in rollback mode. The two ends a reader cares
 * about run as the process itself, `src/server.ts` spawned: the exit code and
 * the log line are the process's, and nothing in this one stands in for them.
 *
 * The database is moved, not the build: a finished row for a migration the
 * build does not ship puts it ahead, the newest shipped one marked rolled back
 * puts it behind, and a row never finished is a migration that failed. Each is
 * undone after its case, so the file after this one finds the schema it
 * expects.
 */

const REPO = join(import.meta.dirname, "../..");
const NEWEST = shippedMigrations().at(-1)!;
const AHEAD = "29990101000010_boot_ahead";
const FAILED = "29990101000011_boot_failed";
const BEHIND = "the database is behind this image: run `quarkino upgrade`";

const scratch = mkdtempSync(join(tmpdir(), "quarkino-boot-check-"));

async function recordFinished(name: string): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at, finished_at, applied_steps_count)
    VALUES (${randomUUID()}, 'boot-check', ${name}, now(), now(), 1)`;
}
async function recordFailed(name: string): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at, applied_steps_count)
    VALUES (${randomUUID()}, 'boot-check', ${name}, now(), 0)`;
}
const rollBackNewest = (rolledBack: boolean) =>
  rolledBack
    ? prisma.$executeRaw`UPDATE _prisma_migrations SET rolled_back_at = now() WHERE migration_name = ${NEWEST}`
    : prisma.$executeRaw`UPDATE _prisma_migrations SET rolled_back_at = NULL WHERE migration_name = ${NEWEST}`;

/** This build's migrations, and one more the database has not seen. */
function buildWithExtra(): string {
  const dir = mkdtempSync(join(scratch, "migrations-"));
  cpSync(MIGRATIONS_DIR, dir, { recursive: true });
  mkdirSync(join(dir, AHEAD));
  writeFileSync(join(dir, AHEAD, "migration.sql"), 'CREATE TABLE "boot_ahead" (id int);\n');
  return dir;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

/** `src/server.ts` as its own process, on this worker's database and a port of its own. */
function server(port: number) {
  const child = spawn(process.execPath, ["--import", "tsx", join(REPO, "src/server.ts")], {
    cwd: REPO,
    env: { ...process.env, PORT: String(port), LOG_LEVEL: "info" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  return { child, exited, output: () => output };
}

/** The first answer the process gives on `path`, or null when it exited first. */
async function firstAnswer(
  port: number,
  path: string,
  run: ReturnType<typeof server>,
): Promise<Response | null> {
  let gone = false;
  void run.exited.then(() => (gone = true));
  const deadline = Date.now() + 60_000;
  while (!gone && Date.now() < deadline) {
    try {
      return await fetch(`http://127.0.0.1:${port}${path}`);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  return null;
}

beforeAll(async () => {
  await resetDatabase();
});

afterEach(async () => {
  await prisma.$executeRawUnsafe(
    `DELETE FROM _prisma_migrations WHERE migration_name LIKE '299901010000%'`,
  );
  await rollBackNewest(false);
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("an image newer than its database (AC4)", () => {
  it("refuses to build the app, naming the migration it lacks", async () => {
    const refused = buildApp({ checkSchema: true, migrations: buildWithExtra() });
    await expect(refused).rejects.toBeInstanceOf(SchemaBehindError);
    await expect(refused).rejects.toThrow(`${BEHIND}\n  ${AHEAD} is not applied`);
  });

  it("the server process exits 1 saying so, and never listens", async () => {
    await rollBackNewest(true);
    const port = await freePort();
    const run = server(port);
    const answer = await firstAnswer(port, "/health", run);
    if (answer) run.child.kill("SIGKILL");
    const code = await run.exited;
    expect(answer, run.output()).toBeNull();
    expect(code, run.output()).toBe(1);
    expect(run.output()).toContain(BEHIND);
    expect(run.output()).toContain(`${NEWEST} is not applied`);
  }, 120_000);
});

describe("an image older than its database: a rollback (AC5)", () => {
  it("the server process starts, says rollback mode, and serves reads", async () => {
    await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "boot_ahead" (id int)`);
    await recordFinished(AHEAD);
    const port = await freePort();
    const run = server(port);
    try {
      const ready = await firstAnswer(port, "/health/ready", run);
      expect(ready?.status, run.output()).toBe(200);
      const site = await fetch(`http://127.0.0.1:${port}/seo/site`);
      expect(site.status, run.output()).toBe(200);
      expect(run.output()).toContain("schema ahead of code by 1 (rollback mode)");
    } finally {
      run.child.kill("SIGTERM");
      await run.exited;
      await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "boot_ahead"`);
    }
  }, 120_000);
});

describe("a migration that failed (AC10)", () => {
  it("refuses the boot naming it, before the stored data is read", async () => {
    // The stored workflow alone would stop the boot too, naming its effect:
    // the schema's refusal is the one said, so the schema is read first.
    await seedOrderWorkflowForTest();
    await prisma.orderTransition.update({
      where: { key: "hand_to_courier" },
      data: { effectKeys: { push: "effect.probe_missing" } },
    });
    await recordFailed(FAILED);
    try {
      const refused = buildApp({ modules: "all", checkSchema: true, verifyStoredData: true });
      await expect(refused).rejects.toThrow(
        `${BEHIND}\n  ${FAILED} failed halfway: resolve it first (docs/migrations.md)`,
      );
      await expect(refused).rejects.not.toThrow(/effect\.probe_missing/);
    } finally {
      await resetDatabase();
    }
  });
});

describe("what the check costs (AC7)", () => {
  it("one query, and well under 50 ms", async () => {
    let queries = 0;
    const counting: RawQuery = {
      $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]) {
        queries += 1;
        return prisma.$queryRaw<T>(query, ...values);
      },
    };
    await checkSchemaAtBoot(counting, { warn: () => {} });
    expect(queries).toBe(1);

    // The best of five: what the check costs, not what the machine was doing.
    const timings: number[] = [];
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      await checkSchemaAtBoot(prisma, { warn: () => {} });
      timings.push(performance.now() - started);
    }
    expect(Math.min(...timings)).toBeLessThan(50);
  });

  it("says rollback mode once, with the migrations it does not know", async () => {
    await recordFinished(AHEAD);
    const warned: Array<{ object: object; message: string }> = [];
    const state = await checkSchemaAtBoot(prisma, {
      warn: (object, message) => warned.push({ object, message }),
    });
    expect(state.unknown).toEqual([AHEAD]);
    expect(warned).toEqual([
      { object: { unknown: [AHEAD] }, message: "schema ahead of code by 1 (rollback mode)" },
    ]);
  });
});
