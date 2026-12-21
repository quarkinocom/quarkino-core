import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { giveSystemRole } from "../helpers/actors.js";

/**
 * A content type's `config` is one column written by two endpoints: the config
 * save (every section but `sale`) and the sale-rules save (`sale` alone).
 *
 * F-177 — two saves in the same moment overwrote each other, because each built
 * the whole value from a read made before its write. The test makes the moment
 * exact instead of hoping for it: both requests are held after their read until
 * the other has read too, then released together. On the unfixed code the later
 * write takes the earlier one's section back; now each write starts from what
 * the other left.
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

/** Holds the first read of the type by each of the two writers until both have read. */
const rendezvous = vi.hoisted(() => {
  const state = {
    armedFor: null as { id: string; key: string } | null,
    arrived: new Set<string>(),
    release: null as null | (() => void),
    gate: null as null | Promise<void>,
  };
  return state;
});
vi.mock("../../src/repositories/content/content-type.repository.js", async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import("../../src/repositories/content/content-type.repository.js")
    >();
  const hold = async (who: string) => {
    if (!rendezvous.armedFor || rendezvous.arrived.has(who)) return;
    rendezvous.arrived.add(who);
    if (rendezvous.arrived.size === 2) rendezvous.release?.();
    await rendezvous.gate;
  };
  return {
    ...real,
    findContentTypeById: async (id: string) => {
      const row = await real.findContentTypeById(id);
      if (rendezvous.armedFor?.id === id) await hold("config");
      return row;
    },
    findContentTypeByKey: async (key: string) => {
      const row = await real.findContentTypeByKey(key);
      if (rendezvous.armedFor?.key === key) await hold("sale");
      return row;
    },
  };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

describe("a content type's config sections", () => {
  let app: FastifyInstance;
  let cookie: string;
  let typeId: string;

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
    vi.clearAllMocks();
    rendezvous.armedFor = null;
    rendezvous.arrived.clear();
    const admin = await prisma.user.create({ data: { email: "root@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    typeId = (
      await prisma.contentType.create({
        data: { key: "product", name: "Product", kind: "COLLECTION", isRoutable: true },
      })
    ).id;
  });

  const patchConfig = (config: Record<string, unknown> | null) =>
    app.inject({
      method: "PATCH",
      url: `/admin/content-types/${typeId}`,
      headers: { cookie },
      payload: { config },
    });
  const putSale = (payload: Record<string, unknown>) =>
    app.inject({
      method: "PUT",
      url: "/admin/content-types/product/sale-rules",
      headers: { cookie },
      payload,
    });
  const storedConfig = async () =>
    (await prisma.contentType.findUniqueOrThrow({ where: { id: typeId } })).config as Record<
      string,
      unknown
    > | null;

  it("🔴 F-177 — a config save and a sale-rules save made in the same moment keep both changes", async () => {
    rendezvous.gate = new Promise<void>((resolve) => {
      rendezvous.release = resolve;
    });
    rendezvous.armedFor = { id: typeId, key: "product" };

    const [config, sale] = await Promise.all([
      patchConfig({ layout: { enabled: true } }),
      putSale({ values: { reserve_ttl_hours: 72 } }),
    ]);
    expect(config.statusCode, config.body).toBe(200);
    expect(sale.statusCode, sale.body).toBe(200);
    expect(rendezvous.arrived.size, "both writers must have read before either wrote").toBe(2);

    const stored = await storedConfig();
    expect(stored?.layout, "the sale-rules save took the config save back").toEqual({
      enabled: true,
    });
    expect(
      (stored?.sale as { values?: Record<string, unknown> } | undefined)?.values,
      "the config save took the sale rules back",
    ).toMatchObject({ reserve_ttl_hours: 72 });
  });

  /**
   * The lock itself. Another writer holds the row with its change not yet
   * committed; the save must wait BEFORE it reads the config. Without
   * `FOR UPDATE` it reads the old value, waits at its own write, and then
   * writes the old section back over the change.
   */
  async function saveWhileTheRowIsHeld(
    held: Record<string, unknown>,
    save: () => ReturnType<typeof putSale>,
  ) {
    let pending!: ReturnType<typeof putSale>;
    await prisma.$transaction(
      async (tx) => {
        await tx.contentType.update({ where: { id: typeId }, data: { config: held as never } });
        pending = save();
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
    return storedConfig();
  }

  it("🔴 F-177 — a config save waits for a sale-rules save in flight and keeps it", async () => {
    const sale = { enabled: true, values: { reserve_ttl_hours: 72 } };
    const stored = await saveWhileTheRowIsHeld({ sale }, () =>
      patchConfig({ layout: { enabled: true } }),
    );
    expect(stored).toMatchObject({ sale, layout: { enabled: true } });
  });

  it("🔴 F-177 — a sale-rules save waits for a config save in flight and keeps it", async () => {
    const stored = await saveWhileTheRowIsHeld({ layout: { enabled: true } }, () =>
      putSale({ values: { reserve_ttl_hours: 72 } }),
    );
    expect(stored).toMatchObject({
      layout: { enabled: true },
      sale: { values: { reserve_ttl_hours: 72 } },
    });
  });

  it("F-177 — a stale token is judged against the row, not an earlier read", async () => {
    const stale = (
      await app.inject({
        method: "GET",
        url: "/admin/content-types/product/sale-rules",
        headers: { cookie },
      })
    ).json().updatedAt as string;
    expect((await patchConfig({ layout: { enabled: true } })).statusCode).toBe(200);
    const res = await putSale({ values: { reserve_ttl_hours: 60 }, updatedAt: stale });
    expect(res.statusCode).toBe(409);
    expect((await storedConfig())?.sale).toBeUndefined();
  });
});
