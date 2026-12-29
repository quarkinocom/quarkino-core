import { performance } from "node:perf_hooks";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { limitDatabaseSessions, prisma } from "../../src/database/prisma.js";
import { sessionLimitsOf } from "../../src/database/session-limits.js";

/**
 * #292: what a held lock, a slow statement and a transaction left open do to a
 * request, once the process has its limits.
 *
 * The lock is held by a connection of the test's own until it lets go, so each
 * outcome is a limit's doing and not a delay's. The limits are read from the
 * environment, as `server.ts` reads them, and set before the first query.
 */
await limitDatabaseSessions(
  sessionLimitsOf("api", {
    DATABASE_STATEMENT_TIMEOUT_SECONDS: "2",
    DATABASE_LOCK_TIMEOUT_SECONDS: "1",
    DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_SECONDS: "3",
  }),
);

vi.mock("../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));

const { buildApp } = await import("../../src/app.js");

const LOCK = 292_292;
const take = (tx: Pick<typeof prisma, "$executeRaw">) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK}::bigint)`;

describe("#292: the database's limits on a request", () => {
  let app: FastifyInstance;
  let holder: pg.Client;
  /** Looks at the sessions: a transaction reads one snapshot of them, so not the holder. */
  let watcher: pg.Client;

  beforeAll(async () => {
    app = await buildApp();
    app.get("/t/lock", () => take(prisma));
    app.get("/t/lock-in-transaction", () => prisma.$transaction((tx) => take(tx)));
    app.get("/t/lock-past-its-transaction", () =>
      prisma.$transaction((tx) => take(tx), { timeout: 300 }),
    );
    app.get("/t/row", () =>
      prisma.setting.updateMany({ where: { key: "site_name" }, data: { updatedAt: new Date() } }),
    );
    // The lock comes after the transaction's own time and before the limit.
    app.get("/t/lock-too-late", () =>
      prisma.$transaction(
        async (tx) => {
          await take(tx);
          return tx.$queryRaw`SELECT 1 AS ok`;
        },
        { timeout: 200 },
      ),
    );
    app.get("/t/slow", () => prisma.$queryRaw`SELECT 1 AS ok FROM pg_sleep(30)`);
    app.get("/t/defect", async () => {
      let escaped: Pick<typeof prisma, "$queryRaw"> | undefined;
      await prisma.$transaction((tx) => Promise.resolve(void (escaped = tx)));
      return escaped!.$queryRaw`SELECT 1 AS ok`;
    });
    await app.ready();
    holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    watcher = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await watcher.connect();
  });
  afterEach(async () => {
    await holder.query("ROLLBACK");
  });
  afterAll(async () => {
    await holder.end();
    await watcher.end();
    await app.close();
  });

  const get = async (url: string) => {
    const started = performance.now();
    const response = await app.inject({ method: "GET", url });
    return { response, ms: performance.now() - started };
  };
  const hold = async () => {
    await holder.query("BEGIN");
    await holder.query("SELECT pg_advisory_xact_lock($1)", [LOCK]);
    await holder.query("LOCK TABLE settings IN SHARE MODE");
  };
  /** The sessions of this database, the holder's aside, that still wait for a lock or run a statement. */
  const stillBusy = async () => {
    const { rows } = await watcher.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE datname = current_database() AND pid <> ALL ($1::int[])
         AND backend_type = 'client backend' AND state <> 'idle'`,
      [[holder, watcher].map((client) => (client as unknown as { processID: number }).processID)],
    );
    return rows[0]!.n;
  };

  it.each([
    ["a statement outside a transaction", "/t/lock"],
    ["one in a transaction", "/t/lock-in-transaction"],
    ["one whose transaction had less time than the limit", "/t/lock-past-its-transaction"],
    ["a model's update of a locked table", "/t/row"],
  ])(
    "a lock somebody holds: %s is a 503 to retry, and its connection is given back",
    async (_, url) => {
      await hold();
      const { response, ms } = await get(url);
      expect(response.statusCode).toBe(503);
      expect(response.json<{ error: { code: string; key: string } }>().error).toMatchObject({
        code: "SERVICE_UNAVAILABLE",
        key: "database.took_too_long",
      });
      expect(response.headers["retry-after"]).toBe("5");
      expect(ms).toBeLessThan(5_000);
      expect(await stillBusy()).toBe(0);
      // The same request, once the lock is let go: nothing of the refusal is left.
      await holder.query("ROLLBACK");
      expect((await get(url)).response.statusCode).toBe(200);
    },
  );

  it("answers in the caller's language", async () => {
    await hold();
    const response = await app.inject({
      method: "GET",
      url: "/t/lock",
      headers: { "accept-language": "fa" },
    });
    expect(response.json<{ error: { message: string } }>().error.message).toContain("متوقف شد");
  });

  it("a lock that comes after the transaction's own time is a 503 too", async () => {
    await hold();
    const answer = get("/t/lock-too-late");
    await vi.waitFor(async () => expect(await stillBusy()).toBe(1), { interval: 20 });
    await new Promise((resolve) => setTimeout(resolve, 400));
    await holder.query("ROLLBACK");
    const { response } = await answer;
    expect(response.statusCode).toBe(503);
    expect(response.json<{ error: { key: string } }>().error.key).toBe("database.took_too_long");
  });

  it("a slow statement is ended at its limit", async () => {
    const { response, ms } = await get("/t/slow");
    expect(response.statusCode).toBe(503);
    expect(ms).toBeLessThan(6_000);
    expect(await stillBusy()).toBe(0);
  });

  it("a transaction used after it ended is still a defect, and a 500", async () => {
    expect((await get("/t/defect")).response.statusCode).toBe(500);
  });

  it("a transaction left open is ended, and the pool goes on", async () => {
    await expect(
      prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1 AS ok`;
          await new Promise((resolve) => setTimeout(resolve, 3_500));
          return tx.$queryRaw`SELECT 1 AS ok`;
        },
        { timeout: 8_000 },
      ),
    ).rejects.toThrow();
    expect(await prisma.$queryRaw`SELECT 1 AS ok`).toEqual([{ ok: 1 }]);
  });

  it("a transaction given longer than the limits keeps its own time, and only for itself", async () => {
    const read = (tx: Pick<typeof prisma, "$queryRaw">) =>
      tx.$queryRaw<
        { statement: string; lock: string }[]
      >`SELECT current_setting('statement_timeout') AS statement, current_setting('lock_timeout') AS lock`;
    await expect(
      prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1 AS ok FROM pg_sleep(2.5)`;
          return read(tx);
        },
        { timeout: 20_000 },
      ),
    ).resolves.toEqual([{ statement: "20s", lock: "20s" }]);
    const after = await Promise.all([read(prisma), read(prisma), read(prisma)]);
    for (const [row] of after) expect(row).toEqual({ statement: "2s", lock: "1s" });
  });
});

describe("#292: who has limits", () => {
  /** A client of its own, as another process would open it. */
  async function settingsOf(
    prepare: (limit: typeof limitDatabaseSessions) => void | Promise<void>,
  ) {
    const kept = globalThis.__prisma;
    globalThis.__prisma = undefined;
    vi.resetModules();
    try {
      const fresh = await import("../../src/database/prisma.js");
      await prepare(fresh.limitDatabaseSessions);
      const [row] = await fresh.prisma.$queryRaw<Record<string, string>[]>`
        SELECT current_setting('statement_timeout') AS statement,
               current_setting('lock_timeout') AS lock,
               current_setting('idle_in_transaction_session_timeout') AS idle`;
      await fresh.prisma.$disconnect();
      return row;
    } finally {
      globalThis.__prisma = kept;
    }
  }

  it("a command, a seed or an upgrade, which asks for none, has none", async () => {
    expect(await settingsOf(() => undefined)).toEqual({ statement: "0", lock: "0", idle: "0" });
  });

  it("the worker may run a statement for as long as it takes, an export's among them", async () => {
    expect(await settingsOf((limit) => limit(sessionLimitsOf("worker", {})))).toEqual({
      statement: "0",
      lock: "10s",
      idle: "1min",
    });
  });
});
