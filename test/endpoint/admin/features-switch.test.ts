import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { giveSystemRole } from "../../helpers/actors.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");
const { getFeatureStates } =
  await import("../../../src/services/features/feature-flags.service.js");

let app: FastifyInstance;
let cookie: string;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
// Feature rows and their cache outlive a file: the next one of this worker would read them.
afterAll(async () => {
  await resetDatabase();
  await bustFeatureStatesCache();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  await bustFeatureStatesCache();
  vi.clearAllMocks();
  const user = await prisma.user.create({
    data: { email: `sa-${Math.random().toString(36).slice(2)}@x.co`, role: "ADMIN" },
  });
  await giveSystemRole(user.id, "super_admin");
  cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
});

const patch = (key: string, enabled: boolean) =>
  app.inject({
    method: "PATCH",
    url: `/admin/features/${key}`,
    headers: { cookie },
    payload: { enabled },
  });

describe("PUT /admin/features/ — F-317: a refused row carries its reason", () => {
  it("🔴 F-317: a bulk disable of a feature with dependents names the key and the dependents", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/admin/features/",
      headers: { cookie },
      payload: { features: { forms: false } },
    });
    expect(res.statusCode).toBe(200);
    const row = res.json().results[0];
    expect(row).toMatchObject({ key: "forms", ok: false });
    expect(row.errorKey, "the row has no registered key").toBe("feature.has_active_dependents");
    expect(row.details).toMatchObject({ key: "forms" });
    expect(row.details.dependents).toContain("cases");
    expect(row.error).toContain("cases");
    expect(row.error).not.toBe("The request conflicts with the current state.");
  });

  it("a row for an unknown key carries feature.unknown", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/admin/features/",
      headers: { cookie },
      payload: { features: { nope: true } },
    });
    expect(res.json().results[0]).toMatchObject({
      ok: false,
      errorKey: "feature.unknown",
      details: { key: "nope" },
    });
  });
});

describe("PATCH /admin/features/{key} — F-318: switches are serialised and read fresh", () => {
  it("🔴 F-318: the dependency check reads the stored rows, not a cache up to 30 s old", async () => {
    // The cache holds `cases` OFF; another process then turned it ON without
    // busting this one's copy. Disabling `forms` must see the row.
    await prisma.featureFlag.create({ data: { key: "cases", enabled: false } });
    await bustFeatureStatesCache();
    expect((await getFeatureStates()).cases).toBe(false); // warms the cache
    await prisma.featureFlag.update({ where: { key: "cases" }, data: { enabled: true } });

    const res = await patch("forms", false);
    expect(res.statusCode, "forms was disabled under an enabled dependent").toBe(409);
    expect(res.json().error.key).toBe("feature.has_active_dependents");
    expect(await prisma.featureFlag.findUnique({ where: { key: "forms" } })).toBeNull();
  });

  it("🔴 F-318: a switch waits for the lock every other switch holds", async () => {
    let pending!: ReturnType<typeof patch>;
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('features:toggle'))`;
        pending = patch("newsletter", false);
        void pending.then(() => undefined);
        await vi.waitFor(
          async () => {
            const waiting = await prisma.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            expect(waiting[0]?.n, "the switch never came to wait for the lock").toBe(1);
          },
          { timeout: 5000, interval: 20 },
        );
        expect(await prisma.featureFlag.count()).toBe(0);
      },
      { timeout: 10_000 },
    );
    const res = await pending;
    expect(res.statusCode, res.body).toBe(200);
    expect((await prisma.featureFlag.findUnique({ where: { key: "newsletter" } }))?.enabled).toBe(
      false,
    );
  });
});
