import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * F-278 / F-279 — the default of the address book.
 *   PATCH /me/addresses/{id}          → docs/endpoints/scenarios/profile/PATCH_me_addresses_id.md
 *   POST  /me/addresses/{id}/default  → docs/endpoints/scenarios/profile/POST_me_addresses_id_default.md
 */
vi.mock("../../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await prisma.country.createMany({
    data: [{ code: "IT", name: "Italy", isEu: true }],
    skipDuplicates: true,
  });
});

const row = (i: number) => ({
  address1: `Via Roma ${i}`,
  city: "Milano",
  countryCode: "IT",
  zip: "20121",
});
const defaultsOf = (userId: string) => prisma.address.count({ where: { userId, isDefault: true } });

describe("PATCH /me/addresses/{id} — F-278: switching the default off", () => {
  it("🔴 F-278: switching the default off hands it to the most recent other address", async () => {
    const user = await asUser(app);
    const a = await prisma.address.create({
      data: { userId: user.id, ...row(1), isDefault: true, updatedAt: new Date("2026-01-01") },
    });
    const b = await prisma.address.create({
      data: { userId: user.id, ...row(2), updatedAt: new Date("2026-02-01") },
    });
    const c = await prisma.address.create({
      data: { userId: user.id, ...row(3), updatedAt: new Date("2026-03-01") },
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/me/addresses/${a.id}`,
      headers: { cookie: user.cookie },
      payload: { isDefault: false },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await defaultsOf(user.id), "the book was left without a default").toBe(1);
    expect((await prisma.address.findUniqueOrThrow({ where: { id: c.id } })).isDefault).toBe(true);
    expect((await prisma.address.findUniqueOrThrow({ where: { id: b.id } })).isDefault).toBe(false);
    expect((await prisma.address.findUniqueOrThrow({ where: { id: a.id } })).isDefault).toBe(false);
  });

  it("F-278: the only address of a book stays the default", async () => {
    const user = await asUser(app);
    const a = await prisma.address.create({
      data: { userId: user.id, ...row(1), isDefault: true },
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/me/addresses/${a.id}`,
      headers: { cookie: user.cookie },
      payload: { isDefault: false },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().address.isDefault).toBe(true);
    expect(await defaultsOf(user.id)).toBe(1);
  });
});

describe("POST /me/addresses/{id}/default — F-279: one default under concurrency", () => {
  it("🔴 F-279: making an address the default waits for whoever holds the person's address book", async () => {
    const user = await asUser(app);
    const a = await prisma.address.create({
      data: { userId: user.id, ...row(1), isDefault: true },
    });
    const b = await prisma.address.create({ data: { userId: user.id, ...row(2) } });
    let pending!: Promise<Awaited<ReturnType<typeof app.inject>>>;
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id} FOR NO KEY UPDATE`;
        pending = app.inject({
          method: "POST",
          url: `/me/addresses/${b.id}/default`,
          headers: { cookie: user.cookie },
        });
        void pending.then(() => undefined);
        await vi.waitFor(
          async () => {
            const waiting = await prisma.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            expect(waiting[0]?.n, "the write never waited for the address book").toBe(1);
          },
          { timeout: 5000, interval: 20 },
        );
      },
      { timeout: 10_000 },
    );
    expect((await pending).statusCode).toBe(200);
    expect(await defaultsOf(user.id)).toBe(1);
    expect((await prisma.address.findUniqueOrThrow({ where: { id: b.id } })).isDefault).toBe(true);
    expect((await prisma.address.findUniqueOrThrow({ where: { id: a.id } })).isDefault).toBe(false);
  });

  it("🔴 F-279: the database refuses a second default for one person", async () => {
    const user = await asUser(app);
    await prisma.address.create({ data: { userId: user.id, ...row(1), isDefault: true } });
    await expect(
      prisma.address.create({ data: { userId: user.id, ...row(2), isDefault: true } }),
    ).rejects.toThrow(/addresses_one_default_per_user|Unique constraint/);
  });

  it("F-279: two makeDefault calls at once leave exactly one default", async () => {
    const user = await asUser(app);
    await prisma.address.create({ data: { userId: user.id, ...row(1), isDefault: true } });
    const b = await prisma.address.create({ data: { userId: user.id, ...row(2) } });
    const c = await prisma.address.create({ data: { userId: user.id, ...row(3) } });
    const both = await Promise.all(
      [b.id, c.id].map((id) =>
        app.inject({
          method: "POST",
          url: `/me/addresses/${id}/default`,
          headers: { cookie: user.cookie },
        }),
      ),
    );
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(await defaultsOf(user.id)).toBe(1);
  });
});
