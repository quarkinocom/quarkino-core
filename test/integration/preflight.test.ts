import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PreflightDeps, PreflightReport } from "../../src/cli/preflight/run.js";
import { PROBES } from "../../src/cli/preflight/probes.js";
import { buildReferenceRegistry } from "../../src/data/reference/registry.js";
import { shippedMigrations } from "../../src/data/schema-state.js";
import { resolveModuleSelection } from "../../src/modules/selection.js";
import { cli } from "../helpers/cli.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { fingerprint } from "../helpers/table-fingerprint.js";

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * `quarkino preflight` (M74 T74.7): each condition an install or an upgrade
 * must find, refused in turn with exit 2, its name and its fix, and nothing
 * written; then everything met, with the plan.
 *
 * The worker's database is the instance for the environment and server cases.
 * Three of its own: one empty, one holding another application's table, and
 * one with a migration history written by hand, read against a migrations
 * folder of two, so a failed, an unknown and a pending migration cost no
 * migration run. Versions a server does not run are the probes', stubbed.
 */

const workerUrl = new URL(process.env.DATABASE_URL!);
const scratchUrl = (suffix: string) => {
  const url = new URL(workerUrl);
  url.pathname = `${workerUrl.pathname}_pf_${suffix}`;
  return url.toString();
};
const EMPTY = scratchUrl("empty");
const FOREIGN = scratchUrl("foreign");
const HISTORY = scratchUrl("history");

async function sql(url: string, ...statements: string[]): Promise<void> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    for (const statement of statements) await client.query(statement);
  } finally {
    await client.end();
  }
}
const adminUrl = (() => {
  const url = new URL(workerUrl);
  url.pathname = "/postgres";
  return url.toString();
})();
const nameOf = (url: string) => new URL(url).pathname.slice(1);

const scratch = mkdtempSync(join(tmpdir(), "preflight-"));
const MIGRATIONS = join(scratch, "migrations");
const ONE = "20260101000000_one";
const TWO = "20260102000000_two";
const INSTALLED_AT = "2026-09-01T00:00:00Z";

/** The migrations the history database is read against: two. */
function writeMigrations(): void {
  for (const name of [ONE, TWO]) {
    mkdirSync(join(MIGRATIONS, name), { recursive: true });
    writeFileSync(join(MIGRATIONS, name, "migration.sql"), "SELECT 1;\n");
  }
}

/** The history database's `_prisma_migrations`: each name, finished or not. */
async function history(rows: [name: string, finished: boolean][], version = "0.0.0-development") {
  await sql(
    HISTORY,
    "TRUNCATE _prisma_migrations",
    ...rows.map(
      ([name, finished], index) =>
        `INSERT INTO _prisma_migrations (id, checksum, migration_name, finished_at)
         VALUES ('${index}', 'x', '${name}', ${finished ? "now()" : "NULL"})`,
    ),
    `UPDATE instance_bootstrap SET version = '${version}'`,
  );
}

const BASE_ENV = { ...process.env };
const env = (overrides: Record<string, string | undefined>) => {
  const out: Record<string, string | undefined> = { ...BASE_ENV, ...overrides };
  for (const [key, value] of Object.entries(overrides)) if (value === undefined) delete out[key];
  return out as NodeJS.ProcessEnv;
};

/** `quarkino preflight <kind> --json`, the report and the exit code. */
async function preflight(
  argv: string[],
  overrides: Record<string, string | undefined> = {},
  deps: Partial<PreflightDeps> = {},
) {
  const run = await cli(["preflight", ...argv, "--json"], {
    env: env(overrides),
    cwd: scratch,
    preflight: deps,
  });
  const report = run.json().result as PreflightReport;
  const check = (name: string) => report.checks.find((entry) => entry.check === name)!;
  return { code: run.code, report, check, errors: (run.json().errors as string[]) ?? [] };
}

const stub = (probes: Partial<PreflightDeps["probes"]>): Partial<PreflightDeps> => ({
  probes: { ...PROBES, ...probes },
});
const postgresAt = (versionNum: number) =>
  stub({
    database: async (url, dir) => ({
      ...(await PROBES.database(url, dir)),
      serverVersionNum: versionNum,
    }),
  });

beforeAll(async () => {
  writeMigrations();
  for (const url of [EMPTY, FOREIGN, HISTORY]) {
    await sql(
      adminUrl,
      `DROP DATABASE IF EXISTS "${nameOf(url)}" WITH (FORCE)`,
      `CREATE DATABASE "${nameOf(url)}"`,
    );
  }
  await sql(FOREIGN, "CREATE TABLE crm_contacts (id int PRIMARY KEY, name text)");
  await sql(
    HISTORY,
    `CREATE TABLE _prisma_migrations (id text PRIMARY KEY, checksum text NOT NULL,
       finished_at timestamptz, migration_name text NOT NULL, logs text,
       rolled_back_at timestamptz, started_at timestamptz NOT NULL DEFAULT now(),
       applied_steps_count int NOT NULL DEFAULT 0)`,
    `CREATE TABLE instance_bootstrap (id text PRIMARY KEY, version text NOT NULL,
       bootstrapped_at timestamptz NOT NULL)`,
    `INSERT INTO instance_bootstrap VALUES ('instance', '0.0.0-development', '${INSTALLED_AT}')`,
  );
  await resetDatabase();
}, 120_000);

afterAll(async () => {
  for (const url of [EMPTY, FOREIGN, HISTORY]) {
    await sql(adminUrl, `DROP DATABASE IF EXISTS "${nameOf(url)}" WITH (FORCE)`);
  }
  rmSync(scratch, { recursive: true, force: true });
});

describe("each condition refused in turn: exit 2, its name, its fix, nothing written (AC1)", () => {
  const cases: [
    name: string,
    check: string,
    words: string,
    run: () => ReturnType<typeof preflight>,
  ][] = [
    [
      "the environment invalid",
      "environment",
      "GOOGLE_CLIENT_ID is not set",
      () => preflight(["install"], { GOOGLE_CLIENT_ID: undefined }),
    ],
    [
      "a generated secret missing",
      "secrets",
      "OTP_PEPPER is not set",
      () => preflight(["install"], { OTP_PEPPER: undefined }),
    ],
    [
      "two secrets holding one value",
      "secrets",
      "JWT_SECRET and COOKIE_SECRET hold the same value",
      () => preflight(["install"], { JWT_SECRET: "p".repeat(48), COOKIE_SECRET: "p".repeat(48) }),
    ],
    [
      "QUARKINO_MODULES unresolvable",
      "modules",
      "names an unknown module: nope",
      () => preflight(["install"], { QUARKINO_MODULES: "content,nope" }),
    ],
    [
      "Postgres unreachable",
      "postgres",
      "localhost:1/nowhere did not answer",
      () =>
        preflight(["install"], {
          DATABASE_URL: "postgresql://postgres:a-password@localhost:1/nowhere",
        }),
    ],
    [
      "Postgres below 17 (AC5)",
      "postgres",
      "runs Postgres 16.4; the minimum is 17",
      () => preflight(["install"], {}, postgresAt(160004)),
    ],
    [
      "Redis unreachable",
      "redis",
      "localhost:1 did not answer",
      () => preflight(["install"], { REDIS_URL: "redis://localhost:1" }),
    ],
    [
      "Redis below 7",
      "redis",
      "runs Redis 6.2.14; the minimum is 7",
      () => preflight(["install"], {}, stub({ redisVersion: async () => "6.2.14" })),
    ],
    [
      "an install into a database that is not an instance",
      "database",
      "it holds 1 table and no migration history",
      () => preflight(["install"], { DATABASE_URL: FOREIGN }),
    ],
    [
      "an unloadable QUARKINO_LOCALES_DIR",
      "locales",
      "QUARKINO_LOCALES_DIR",
      () => preflight(["install"], { QUARKINO_LOCALES_DIR: join(scratch, "no-such-directory") }),
    ],
  ];

  let before: string;
  beforeAll(async () => {
    before = await fingerprint(prisma);
  });

  it.each(cases)(
    "%s",
    async (_name, check, words, run) => {
      const { code, check: find, errors } = await run();
      expect(code).toBe(2);
      const refused = find(check);
      expect(refused, check).toMatchObject({ status: "refused" });
      expect(refused.message).toContain(words);
      expect(refused.fix).toMatch(/\S/);
      expect(errors.some((line) => line.includes(refused.message))).toBe(true);
      expect(errors.at(-1)).toMatch(/^✖ Preflight refused: \d+ checks?\. Nothing was written\.$/);
    },
    30_000,
  );

  it("🔒 never prints the database's password", async () => {
    const run = await cli(["preflight", "install"], {
      env: env({ DATABASE_URL: "postgresql://postgres:a-password@localhost:1/nowhere" }),
      preflight: {},
    });
    expect(run.lines.join("\n")).not.toContain("a-password");
  });

  it("wrote nothing to the instance", async () => {
    expect(await fingerprint(prisma)).toBe(before);
  });
});

describe("the migration history, and an upgrade's path (AC1–AC3, AC6–AC8)", () => {
  const upgrade =
    (
      rows: [string, boolean][],
      options: { version?: string; target?: string; args?: string[]; policy?: object } = {},
    ) =>
    async () => {
      await history(rows, options.version);
      let policyFile: string | undefined;
      if (options.policy) {
        policyFile = join(scratch, `policy-${Math.random().toString(36).slice(2)}.json`);
        writeFileSync(policyFile, JSON.stringify(options.policy));
      }
      return preflight(
        ["upgrade", ...(options.args ?? [])],
        { DATABASE_URL: HISTORY, QUARKINO_VERSION: options.target },
        { migrations: MIGRATIONS, ...(policyFile ? { policyFile } : {}) },
      );
    };

  it("refuses a failed migration", async () => {
    const { code, check } = await upgrade([
      [ONE, true],
      [TWO, false],
    ])();
    expect(code).toBe(2);
    expect(check("migrations")).toMatchObject({
      status: "refused",
      message: `${TWO} started and never finished`,
    });
  });

  it("refuses a migration this build does not have: the database is newer", async () => {
    const newer = "20990101000000_from_a_newer_build";
    const { code, report } = await upgrade([
      [ONE, true],
      [TWO, true],
      [newer, true],
    ])();
    expect(code).toBe(2);
    const refused = report.checks.filter((entry) => entry.status === "refused");
    expect(refused.map((entry) => entry.check)).toEqual(["upgrade path", "migrations"]);
    expect(refused[1]!.message).toContain(`${newer}, which this build does not have`);
  });

  it("refuses 1.2.0 to 2.1.0 across the stop 1.9, naming it (AC2)", async () => {
    const { code, check } = await upgrade(
      [
        [ONE, true],
        [TWO, true],
      ],
      {
        version: "1.2.0",
        target: "2.1.0",
        policy: { minUpgradeFrom: "1.0.0", requiredStops: ["1.9"] },
      },
    )();
    expect(code).toBe(2);
    expect(check("upgrade path")).toMatchObject({
      status: "refused",
      message: "1.2.0 to 2.1.0 crosses the required stop 1.9",
      fix: "upgrade to the newest 1.9 release first, then to 2.1.0",
    });
  });

  it("refuses a downgrade (AC3)", async () => {
    const { code, check } = await upgrade(
      [
        [ONE, true],
        [TWO, true],
      ],
      {
        version: "2.1.0",
        target: "2.0.0",
      },
    )();
    expect(code).toBe(2);
    expect(check("upgrade path").message).toBe(
      "this build is 2.0.0, older than the installed 2.1.0: a downgrade is refused",
    );
  });

  it("judges a development install by its history, and says so (AC6)", async () => {
    const { code, check } = await upgrade(
      [
        [ONE, true],
        [TWO, true],
      ],
      { target: "1.4.0" },
    )();
    expect(code).toBe(0);
    expect(check("upgrade path")).toMatchObject({ status: "ok" });
    expect(check("upgrade path").message).toMatch(
      /^installed version 0\.0\.0-development: a development install, checked by its migration history/,
    );
  });

  it("refuses pending migrations with no backup acknowledged", async () => {
    const { code, check } = await upgrade([[ONE, true]])();
    expect(code).toBe(2);
    expect(check("migrations")).toMatchObject({ status: "ok", message: `1 to apply: ${TWO}` });
    expect(check("backup")).toMatchObject({
      status: "refused",
      message: "1 migration is pending, and no backup is acknowledged",
    });
    expect(check("backup").fix).toContain("--backup-file <path>");
  });

  it("takes --backup-confirmed, or a dump written since the install (AC7)", async () => {
    expect((await upgrade([[ONE, true]], { args: ["--backup-confirmed"] })()).code).toBe(0);

    const dump = join(scratch, "before-upgrade.dump");
    writeFileSync(dump, Buffer.concat([Buffer.from("PGDMP"), Buffer.alloc(32)]));
    const valid = await upgrade([[ONE, true]], {
      args: ["--backup-file", "before-upgrade.dump"],
    })();
    expect(valid.code).toBe(0);
    expect(valid.check("backup").message).toBe(`${dump}: a custom-format dump, 37 bytes`);

    utimesSync(dump, new Date("2026-08-01T00:00:00Z"), new Date("2026-08-01T00:00:00Z"));
    const stale = await upgrade([[ONE, true]], { args: ["--backup-file", dump] })();
    expect(stale.code).toBe(2);
    expect(stale.check("backup").message).toContain(
      `before the install on ${new Date(INSTALLED_AT).toISOString()}`,
    );

    const missing = await upgrade([[ONE, true]], { args: ["--backup-file", "gone.dump"] })();
    expect(missing.check("backup").message).toBe(
      `${join(scratch, "gone.dump")}: there is no file there`,
    );
  });

  it("asks for no backup when nothing is pending (AC8)", async () => {
    const { code, check, report } = await upgrade([
      [ONE, true],
      [TWO, true],
    ])();
    expect(code).toBe(0);
    expect(check("backup")).toEqual({
      check: "backup",
      status: "skipped",
      message: "no migration is pending, so none is asked for",
    });
    expect(report.plan?.migrations).toEqual([]);
  });

  it("refuses an upgrade of a database with no instance", async () => {
    const { code, check } = await preflight(["upgrade"], { DATABASE_URL: EMPTY });
    expect(code).toBe(2);
    expect(check("upgrade path")).toMatchObject({
      status: "refused",
      message: "the database is empty: there is no instance to upgrade",
      fix: "install it instead: `quarkino install`",
    });
  });
});

describe("everything met: exit 0, and the plan (AC4)", () => {
  // What the CLI itself syncs: the instance's own selection, read from the same
  // environment. An opt-in module that is not named seeds nothing, so "all" is
  // not the plan once an opt-in module (the helpdesk) owns reference data.
  const referenceData = buildReferenceRegistry(
    resolveModuleSelection(BASE_ENV.QUARKINO_MODULES).units,
  ).definitions.map((definition) => definition.key);

  it("for an install into an empty database: every migration, every definition", async () => {
    const run = await cli(["preflight", "install"], {
      env: env({ DATABASE_URL: EMPTY }),
      preflight: {},
    });
    expect(run.code, run.lines.join("\n")).toBe(0);
    const migrations = shippedMigrations();
    expect(run.stdout).toContain(
      `  migrations to apply: ${migrations.length}, ${migrations.join(", ")}`,
    );
    expect(run.stdout).toContain(
      `  reference data to sync: ${referenceData.length}, ${referenceData.join(", ")}`,
    );
    expect(run.stdout.at(-1)).toBe("✓ Preflight passed.");
    expect(run.stderr).toEqual([]);
  });

  it("for this instance, migrated and not installed", async () => {
    const { code, report, check } = await preflight(["install"]);
    expect(code).toBe(0);
    expect(check("database").message).toBe(
      "migrated, and not installed yet: install continues from there",
    );
    expect(report.plan).toEqual({ migrations: [], referenceData });
    expect(report.checks.map((entry) => [entry.check, entry.status])).toEqual([
      ["environment", "ok"],
      ["secrets", "ok"],
      ["modules", "ok"],
      ["postgres", "ok"],
      ["redis", "ok"],
      ["database", "ok"],
      ["migrations", "ok"],
      ["locales", "skipped"],
    ]);
  });
});

describe("install, refused by its preflight", () => {
  it("exits 2 and writes nothing", async () => {
    await resetDatabase();
    const run = await cli(["install", "--owner-email", "owner@preflight.example.test", "--json"], {
      env: env({}),
      client: prisma,
      preflight: stub({ redisVersion: async () => "6.2.14" }),
    });
    expect(run.code).toBe(2);
    const { preflight: report } = run.json().result as { preflight: PreflightReport };
    expect(report).toMatchObject({ kind: "install", ok: false, plan: null });
    expect(await prisma.instanceBootstrap.count()).toBe(0);
    expect(await prisma.user.count()).toBe(0);
  });

  it("with it met, installs", async () => {
    await resetDatabase();
    const run = await cli(["install", "--owner-email", "owner@preflight.example.test"], {
      env: env({}),
      client: prisma,
      preflight: {},
    });
    expect(run.code, run.lines.join("\n")).toBe(0);
    expect(run.stdout[0]).toBe("Preflight for install:");
    expect(await prisma.instanceBootstrap.count()).toBe(1);
  }, 120_000);
});
