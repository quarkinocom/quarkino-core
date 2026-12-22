import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { giveSystemRole } from "../helpers/actors.js";

/**
 * PATCH /admin/shipping/carriers/{id} — F-484: two saves of a carrier's secrets.
 *
 * The save merges the new secrets into the stored ones. It read the stored value, then wrote the
 * merge, so a save made while another was in flight started from the old value and wrote the other's
 * secret away. The row is locked now: the test holds it in another transaction and the save must wait
 * for it before it reads.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { encryptSecret, decryptSecret } = await import("../../src/lib/crypto/secret-box.js");

describe("PATCH /admin/shipping/carriers/{id} — F-484: two saves of a carrier's secrets", () => {
  let app: FastifyInstance;
  let cookie: string;
  let carrierId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    const admin = await prisma.user.create({ data: { email: "root@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    carrierId = (
      await prisma.shippingCarrier.create({
        data: { key: "post", name: "Post", providerKey: "manual" },
      })
    ).id;
  });

  it("🔴 F-484 — a save waits for a save in flight and keeps its secret", async () => {
    let pending!: Promise<{ statusCode: number; body: string; json: () => unknown }>;
    await prisma.$transaction(
      async (tx) => {
        await tx.shippingCarrier.update({
          where: { id: carrierId },
          data: { credentials: { account: encryptSecret("acct-1") } },
        });
        pending = app.inject({
          method: "PATCH",
          url: `/admin/shipping/carriers/${carrierId}`,
          headers: { cookie },
          payload: { credentials: { token: "tok-2" } },
        });
        void pending.then(() => undefined);
        await vi.waitFor(
          async () => {
            const waiting = await prisma.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            expect(waiting[0]?.n, "the save never came to wait for the row").toBe(1);
          },
          { timeout: 5000, interval: 20 },
        );
      },
      { timeout: 10_000 },
    );
    const res = await pending;
    expect(res.statusCode, res.body).toBe(200);
    const stored = (await prisma.shippingCarrier.findUniqueOrThrow({ where: { id: carrierId } }))
      .credentials as Record<string, string>;
    expect(Object.keys(stored).sort(), "the other save's secret was written away").toEqual([
      "account",
      "token",
    ]);
    expect(decryptSecret(stored.account!)).toBe("acct-1");
    expect(decryptSecret(stored.token!)).toBe("tok-2");
  });
});
