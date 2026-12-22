import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `quarkino upgrade` (M74 T74.8), in this process against the worker's own
 * database, so the mail it sends is read from the provider it hands mail to,
 * and no worker runs: what reaches ops, reaches ops from the command.
 *
 * The build's migrations are a copy of the real folder with migrations of
 * the test's own after them (`2999…`): one that applies, one that fails. What
 * they leave in the database is removed after each case, so the files after
 * this one find the schema they expect.
 */

const sendMock = vi.fn(async (_config: unknown, _message: unknown) => undefined);
const fakeProvider = {
  type: "EMAIL_SMTP",
  kind: "email",
  renderContract: "email",
  configFields: [],
  limits: { maxAttempts: 3, ratePerWindow: 600, windowSeconds: 60 },
  receipts: "none" as const,
  send: sendMock,
  verify: vi.fn(),
};
vi.mock("../../src/services/notifications/providers/registry.js", () => ({
  resolveProvider: () => fakeProvider,
  findProvider: () => fakeProvider,
  typesOfKind: () => ["EMAIL_SMTP"],
  transportTypeForKind: () => "EMAIL_SMTP",
  kindForType: () => "email",
  registeredProviders: () => [fakeProvider],
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { cli } = await import("../helpers/cli.js");
const { bootstrapInstance } = await import("../../src/data/bootstrap/bootstrap.js");
const { inFirstParty } = await import("../helpers/composition.js");
const { MIGRATIONS_DIR } = await import("../../src/data/schema-state.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { logger } = await import("../../src/lib/logger.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { systemInfo } = await import("../../src/services/system/system-info.service.js");
const { UPGRADE_LOCK_KEY } = await import("../../src/cli/upgrade.js");

const REPO = join(import.meta.dirname, "../..");
const PROBE = "29990101000000_upgrade_probe";
const BREAKS = "29990101000001_upgrade_breaks";
const OPS = "ops@upgrade.example.test";
const TARGET = "9.8.7";
const REASON = "opening_balance";

const scratch = mkdtempSync(join(tmpdir(), "quarkino-upgrade-"));

/** This build's migrations: the real ones, then `extra`, each a folder of its own. */
function migrationsWith(extra: Record<string, string>): string {
  const dir = mkdtempSync(join(scratch, "migrations-"));
  cpSync(MIGRATIONS_DIR, dir, { recursive: true });
  for (const [name, sql] of Object.entries(extra)) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, "migration.sql"), sql);
  }
  return dir;
}

/** What the test's migrations left: gone, so the schema is the real folder's again. */
async function removeTestMigrations(): Promise<void> {
  await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "upgrade_probe", "upgrade_probe_two"`);
  await prisma.$executeRawUnsafe(
    `DELETE FROM _prisma_migrations WHERE migration_name LIKE '2999%'`,
  );
}

const upgrade = (migrations?: string, env: Record<string, string> = {}) =>
  cli(["upgrade", "--json"], {
    env: { ...process.env, QUARKINO_VERSION: TARGET, ...env },
    client: prisma,
    migrate: migrations !== undefined,
    ...(migrations ? { migrations } : {}),
  });

/** A reason's `isSystem`, which the reference sync converges: flipped, a sync puts it back. */
const isSystem = async () =>
  (await prisma.stockReason.findUniqueOrThrow({ where: { key: REASON } })).isSystem;
async function flipIsSystem(): Promise<boolean> {
  const before = await isSystem();
  await prisma.stockReason.update({ where: { key: REASON }, data: { isSystem: !before } });
  return before;
}

const opsInbox = (value: string) =>
  prisma.setting.updateMany({ where: { key: "ops_notification_emails" }, data: { value } });

/** The mail ops got: to, subject, body. */
const mailed = () =>
  sendMock.mock.calls.map(
    ([, message]) => message as { to: string; subject: string; html: string },
  );

beforeAll(async () => {
  await resetDatabase();
  // The instance is installed in a composition, as `quarkino install` installs
  // it; the upgrade under test composes its own.
  const installed = await inFirstParty(() =>
    bootstrapInstance(
      prisma,
      { owner: { email: "owner@upgrade.example.test" } },
      { modules: "all" },
    ),
  );
  if (installed.alreadyBootstrapped) throw new Error("expected a fresh instance");
  await prisma.notificationChannel.create({
    data: {
      name: "SMTP · ops",
      type: "EMAIL_SMTP",
      isActive: true,
      config: {
        host: "smtp.test",
        port: 587,
        user: "u",
        password: encryptSecret("p"),
        fromEmail: "x@y.co",
      },
    },
  });
  await prisma.setting.updateMany({
    where: { key: "lead_notification_emails" },
    data: { value: "" },
  });
}, 120_000);

beforeEach(async () => {
  sendMock.mockClear();
  await opsInbox(OPS);
  await prisma.instanceUpgrade.deleteMany();
});

afterAll(async () => {
  await removeTestMigrations();
  await resetDatabase();
  rmSync(scratch, { recursive: true, force: true });
});

describe("an upgrade that completes (AC2)", () => {
  it("applies, syncs, records a completed row, and delivers ops their notice with no worker", async () => {
    const was = await flipIsSystem();
    try {
      const run = await upgrade(
        migrationsWith({ [PROBE]: 'CREATE TABLE "upgrade_probe" (id int);\n' }),
      );
      expect(run.code, run.stderr.join("\n")).toBe(0);
      expect(run.json().result).toMatchObject({
        to: TARGET,
        status: "completed",
        migrationsApplied: [PROBE],
        notification: "delivered",
      });

      const [row, ...others] = await prisma.instanceUpgrade.findMany();
      expect(others).toEqual([]);
      expect(row).toMatchObject({
        status: "COMPLETED",
        toVersion: TARGET,
        migrationsApplied: [PROBE],
        failedPhase: null,
        notification: "delivered",
      });
      expect(row!.finishedAt).not.toBeNull();
      expect(row!.sync).toMatchObject({ converged: expect.any(Number) });
      // The sync ran: the flipped field is back.
      expect(await isSystem()).toBe(was);

      const [mail, ...more] = mailed();
      expect(more).toEqual([]);
      expect(mail!.to).toBe(OPS);
      expect(mail!.subject).toContain(`Upgraded to ${TARGET}`);
      expect(mail!.html).toMatch(
        new RegExp(`to <strong>${TARGET.replace(/\./g, "\\.")}</strong> completed in \\d+\\.\\d s`),
      );
      // Delivered here: nothing is left queued for a worker to send twice.
      expect(
        await prisma.notificationDelivery.count({ where: { originId: row!.id, status: "SENT" } }),
      ).toBe(1);
      expect(run.stderr).toContain("notification: delivered");
    } finally {
      await removeTestMigrations();
    }
  }, 180_000);
});

describe("an upgrade whose migration fails (AC3, AC8)", () => {
  it("records the failed migration, tells ops, exits 1, and does not sync", async () => {
    const flipped = !(await flipIsSystem());
    try {
      const run = await upgrade(
        migrationsWith({
          [PROBE]: 'CREATE TABLE "upgrade_probe" (id int);\n',
          [BREAKS]: 'CREATE TABLE "upgrade_probe_two" (id int);\nSELECT 1/0;\n',
        }),
      );
      expect(run.code).toBe(1);
      expect(run.json().result).toMatchObject({
        status: "failed",
        phase: "migrate",
        migration: BREAKS,
        error: "division by zero",
        migrationsApplied: [PROBE],
        notification: "delivered",
      });
      expect(await prisma.instanceUpgrade.findFirstOrThrow()).toMatchObject({
        status: "FAILED",
        failedPhase: "migrate",
        failedMigration: BREAKS,
        error: "division by zero",
        migrationsApplied: [PROBE],
      });
      // No sync on a schema that is not this build's: the flipped field stays flipped.
      expect(await isSystem()).toBe(flipped);

      const [mail] = mailed();
      expect(mail!.subject).toContain(`The upgrade to ${TARGET} failed`);
      expect(mail!.html).toContain(`stopped at <strong>migrate</strong>. Migration: ${BREAKS}.`);
      expect(mail!.html).toContain("division by zero");
    } finally {
      await flipIsSystem();
      await removeTestMigrations();
    }
  }, 180_000);
});

describe("with no ops inbox (AC6)", () => {
  it("succeeds, skips the notice saying so, and /admin/system/info shows the upgrade", async () => {
    await opsInbox("");
    const said = vi.spyOn(logger, "info");
    try {
      const run = await upgrade();
      expect(run.code, run.stderr.join("\n")).toBe(0);
      expect(run.json().result).toMatchObject({ status: "completed", notification: "skipped" });
      expect(sendMock).not.toHaveBeenCalled();
      expect(said).toHaveBeenCalledWith(
        { eventKey: "system.upgrade_completed" },
        "notification skipped: no ops recipient is configured, or the event is off",
      );
    } finally {
      said.mockRestore();
    }
    const selection = selectModules("all");
    const info = await systemInfo(selection, composeUnits(selection.units));
    expect(info.lastUpgrade).toMatchObject({
      toVersion: TARGET,
      status: "COMPLETED",
      notification: "skipped",
      finishedAt: expect.any(String),
    });
  }, 120_000);

  it("run as `src/cli.ts`, prints the one document on stdout and the log on stderr (T74.10)", async () => {
    // The skipped notice is logged. In this process the log goes to the
    // runner's stdout, not the command's, so only a process of its own shows
    // where it lands: on stdout it made a document no one could parse.
    await opsInbox("");
    const child = spawn(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), join(REPO, "src/cli.ts"), "upgrade", "--json"],
      {
        // Not the checkout: the command reads the `.env` where it runs, and
        // `--import` resolves from there too, so tsx is named by its URL.
        cwd: scratch,
        env: { ...process.env, QUARKINO_VERSION: "9.8.9", LOG_LEVEL: "info" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
    expect(code, stderr).toBe(0);
    // All of stdout as one document: a log line beside it would throw here.
    expect(JSON.parse(stdout)).toMatchObject({
      result: { status: "completed", notification: "skipped" },
    });
    expect(stderr).toContain(
      "notification skipped: no ops recipient is configured, or the event is off",
    );
  }, 120_000);
});

describe("with an inbox and no channel that takes the notice (T74.11)", () => {
  it("skips it, and the log gives the delivery's reason, not a missing inbox", async () => {
    // The install walkthrough: the inbox set, no mail relay. The log said
    // "no ops recipient is configured", and the recipient was.
    await prisma.notificationChannel.updateMany({ data: { isActive: false } });
    const said = vi.spyOn(logger, "info");
    try {
      const run = await upgrade();
      expect(run.code, run.stderr.join("\n")).toBe(0);
      expect(run.json().result).toMatchObject({ status: "completed", notification: "skipped" });
      expect(sendMock).not.toHaveBeenCalled();
      const skipped = said.mock.calls
        .map(([, message]) => String(message))
        .filter((message) => message.startsWith("notification skipped"));
      expect(skipped).toEqual([expect.stringMatching(/^notification skipped: no email channel/)]);
    } finally {
      said.mockRestore();
      await prisma.notificationChannel.updateMany({ data: { isActive: true } });
    }
  }, 120_000);
});

describe("a run with nothing to upgrade (T74.9: the bundle runs one on every `up`)", () => {
  it("syncs, records no run, tells nobody, and still marks a dead run interrupted", async () => {
    const first = await upgrade();
    expect(first.code, first.stderr.join("\n")).toBe(0);
    expect(await prisma.instanceUpgrade.count()).toBe(1);
    sendMock.mockClear();
    // A run that died, as the lock case leaves one.
    await prisma.instanceUpgrade.create({
      data: { fromVersion: TARGET, toVersion: "9.8.8", startedAt: new Date() },
    });
    const was = await flipIsSystem();
    try {
      const again = await upgrade();
      expect(again.code, again.stderr.join("\n")).toBe(0);
      expect(again.json().result).toMatchObject({
        from: TARGET,
        to: TARGET,
        status: "current",
        migrationsApplied: [],
      });
      expect(again.json().result).not.toHaveProperty("notification");
      expect(again.stderr).toContain(`Already at ${TARGET}, with no migration pending.`);
      expect(again.stderr).toContain("⚠ 1 earlier run died running: now interrupted.");
      // The sync ran all the same.
      expect(await isSystem()).toBe(was);
      const rows = await prisma.instanceUpgrade.findMany({ orderBy: { startedAt: "asc" } });
      expect(rows.map((row) => [row.toVersion, row.status])).toEqual([
        [TARGET, "COMPLETED"],
        ["9.8.8", "INTERRUPTED"],
      ]);
      expect(sendMock).not.toHaveBeenCalled();
    } finally {
      if ((await isSystem()) !== was) await flipIsSystem();
    }
  }, 120_000);
});

describe("the lock (AC1, AC9)", () => {
  /** A stand-in upgrade in a process of its own: holding the lock, its row RUNNING. */
  function holder() {
    // Node itself with tsx's loader, not the `tsx` binary: that one runs the
    // script in a child of its own, which a SIGKILL to it would leave running.
    const child = spawn(
      process.execPath,
      ["--import", "tsx", join(REPO, "test/helpers/upgrade-lock-holder.ts")],
      { cwd: REPO, env: { ...process.env }, stdio: ["ignore", "pipe", "pipe"] },
    );
    const holding = new Promise<void>((resolve, reject) => {
      let out = "";
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString();
        if (out.includes("holding")) resolve();
      });
      child.on("exit", (code) => reject(new Error(`the holder exited ${code}: ${out}`)));
    });
    const exited = new Promise<void>((resolve) => child.on("exit", () => resolve()));
    return { child, holding, exited };
  }

  it("refuses a second run while one holds it, writing nothing; a killed holder frees it at once", async () => {
    const run = holder();
    try {
      await run.holding;
      // On a connection of its own, under a key that is not Prisma Migrate's.
      // In THIS database: `pg_locks` is the whole server's, and another
      // worker's upgrade holds the same key in its own (main's pipeline 8111
      // read two rows here).
      expect(UPGRADE_LOCK_KEY).not.toBe(72707369);
      const held = await prisma.$queryRaw<{ application: string }[]>`
        SELECT a.application_name AS application FROM pg_locks l
          JOIN pg_stat_activity a ON a.pid = l.pid
          JOIN pg_database d ON d.oid = l.database
         WHERE l.locktype = 'advisory' AND l.objid = ${UPGRADE_LOCK_KEY}::oid AND l.granted
           AND d.datname = current_database()`;
      expect(held).toEqual([{ application: "quarkino upgrade" }]);

      const rows = await prisma.instanceUpgrade.count();
      const second = await upgrade();
      expect(second.code).toBe(1);
      expect(second.stderr).toContain("✖ Another upgrade is running. This one did nothing.");
      expect(await prisma.instanceUpgrade.count()).toBe(rows);
    } finally {
      run.child.kill("SIGKILL");
      await run.exited;
    }

    const next = await upgrade();
    expect(next.code, next.stderr.join("\n")).toBe(0);
    expect(next.stderr).toContain("⚠ 1 earlier run died running: now interrupted.");
    const byStatus = await prisma.instanceUpgrade.findMany({
      select: { status: true, finishedAt: true },
    });
    expect(byStatus.map((row) => row.status).sort()).toEqual(["COMPLETED", "INTERRUPTED"]);
    expect(byStatus.every((row) => row.finishedAt !== null)).toBe(true);
  }, 120_000);
});
