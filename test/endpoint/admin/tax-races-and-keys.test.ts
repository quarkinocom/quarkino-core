import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

/**
 * Holds the look-up of a class or a zone by key until two requests have made it, so both read "free"
 * before either writes: the exact moment the unfixed code lost. A code that no longer looks anything up
 * never arrives here, and the hold ends by itself after half a second.
 */
const rendezvous = vi.hoisted(() => ({
  armed: false,
  arrived: 0,
  release: null as null | (() => void),
  gate: null as null | Promise<void>,
}));
vi.mock("../../../src/repositories/commerce/tax.repository.js", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../../../src/repositories/commerce/tax.repository.js")>();
  const hold = async () => {
    if (!rendezvous.armed) return;
    rendezvous.arrived += 1;
    if (rendezvous.arrived >= 2) rendezvous.release?.();
    await Promise.race([rendezvous.gate, new Promise((resolve) => setTimeout(resolve, 500))]);
  };
  return {
    ...real,
    findTaxClassByKey: async (key: string) => {
      const row = await real.findTaxClassByKey(key);
      await hold();
      return row;
    },
    findTaxZoneByKey: async (key: string) => {
      const row = await real.findTaxZoneByKey(key);
      await hold();
      return row;
    },
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { taxRatePairLockKey, countSuccessorRates } =
  await import("../../../src/repositories/commerce/tax.repository.js");

let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  fakeRedis.store.clear();
  rendezvous.armed = false;
  rendezvous.arrived = 0;
  cookie = (await asAdmin(app)).cookie;
});

const call = (method: "GET" | "POST" | "PATCH", url: string, payload?: Record<string, unknown>) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

function bothRead() {
  rendezvous.armed = true;
  rendezvous.arrived = 0;
  rendezvous.gate = new Promise<void>((resolve) => {
    rendezvous.release = resolve;
  });
}

describe("POST /admin/tax/classes — F-500: two creates of one key", () => {
  it("🔴 one is created and the other is told the key is taken; the winner's row is not rewritten", async () => {
    bothRead();
    const [a, b] = await Promise.all([
      call("POST", "/admin/tax/classes", { key: "std", name: "First", kind: "STANDARD" }),
      call("POST", "/admin/tax/classes", { key: "std", name: "Second", kind: "STANDARD" }),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    expect(await prisma.taxClass.count({ where: { key: "std" } })).toBe(1);
    const winner = [a, b].find((r) => r.statusCode === 201)!.json();
    expect((await prisma.taxClass.findUniqueOrThrow({ where: { key: "std" } })).name).toBe(
      winner.name,
    );
  });
});

describe("POST /admin/tax/zones — F-502: two creates of one key", () => {
  it("🔴 one is created and the other answers 409, never 500", async () => {
    bothRead();
    const body = { key: "de", name: "Germany", countryCodes: ["DE"] };
    const [a, b] = await Promise.all([
      call("POST", "/admin/tax/zones", body),
      call("POST", "/admin/tax/zones", body),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    expect(await prisma.taxZone.count({ where: { key: "de" } })).toBe(1);
  });
});

describe("POST and PATCH /admin/tax/zones — F-501: one default zone", () => {
  it("🔴 making a second zone the default demotes the first, on create and on edit", async () => {
    const first = await call("POST", "/admin/tax/zones", {
      key: "world",
      name: "World",
      isDefault: true,
    });
    expect(first.statusCode, first.body.slice(0, 200)).toBe(201);
    const second = await call("POST", "/admin/tax/zones", {
      key: "eu",
      name: "EU",
      isDefault: true,
    });
    expect(second.statusCode, second.body.slice(0, 200)).toBe(201);
    const defaults = async () =>
      (await prisma.taxZone.findMany({ where: { isDefault: true } })).map((z) => z.key);
    expect(await defaults()).toEqual(["eu"]);

    const world = await prisma.taxZone.findUniqueOrThrow({ where: { key: "world" } });
    expect(
      (await call("PATCH", `/admin/tax/zones/${world.id}`, { isDefault: true })).statusCode,
    ).toBe(200);
    expect(await defaults()).toEqual(["world"]);
  });

  it("the database refuses a second default whatever wrote it", async () => {
    await prisma.taxZone.create({ data: { key: "a", name: "A", isDefault: true } as never });
    await expect(
      prisma.taxZone.create({ data: { key: "b", name: "B", isDefault: true } as never }),
    ).rejects.toMatchObject({ code: "P2002" });
  });
});

describe("POST /admin/tax/rates — F-505: two creates of overlapping rates", () => {
  it("🔴 a create waits for the pair's lock and then sees the rate that was written meanwhile", async () => {
    const klass = await prisma.taxClass.create({ data: { key: "std", name: "Std" } as never });
    const zone = await prisma.taxZone.create({
      data: { key: "de", name: "DE", countryCodes: ["DE"] } as never,
    });
    const body = {
      taxClassKey: "std",
      taxZoneKey: "de",
      name: "Second",
      components: [{ key: "vat", label: "VAT", percent: 19 }],
      validFrom: "2026-01-01T00:00:00.000Z",
    };
    let pending!: ReturnType<typeof call>;
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${taxRatePairLockKey(klass.id, zone.id)}))`;
        pending = call("POST", "/admin/tax/rates", body);
        void pending.then(() => undefined);
        await vi.waitFor(
          async () => {
            const waiting = await prisma.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            expect(waiting[0]?.n, "the create never came to wait for the pair").toBe(1);
          },
          { timeout: 5000, interval: 20 },
        );
        await tx.taxRate.create({
          data: {
            taxClassId: klass.id,
            taxZoneId: zone.id,
            name: "First",
            components: [{ key: "vat", label: "VAT", percent: 19 }],
            validFrom: new Date("2026-01-01T00:00:00.000Z"),
          },
        });
      },
      { timeout: 10_000 },
    );
    expectError(await pending, 409);
    expect(await prisma.taxRate.count()).toBe(1);
  });
});

describe("countSuccessorRates — F-503: only a rate that takes over when this one ends", () => {
  it("🔴 a rate that starts a year later is not a successor; one that starts at the end is", async () => {
    const klass = await prisma.taxClass.create({ data: { key: "std", name: "Std" } as never });
    const zone = await prisma.taxZone.create({
      data: { key: "de", name: "DE", countryCodes: ["DE"] } as never,
    });
    const end = new Date("2026-06-30T00:00:00.000Z");
    const make = (name: string, validFrom: Date, validTo: Date | null) =>
      prisma.taxRate.create({
        data: {
          taxClassId: klass.id,
          taxZoneId: zone.id,
          name,
          components: [{ key: "vat", label: "VAT", percent: 19 }],
          validFrom,
          validTo,
        },
      });
    await make("expiring", new Date("2026-01-01T00:00:00.000Z"), end);
    await make("a year later", new Date("2027-06-30T00:00:00.000Z"), null);
    expect(await countSuccessorRates(klass.id, zone.id, end), "a gap was called continuity").toBe(
      0,
    );
    await make("takes over", end, null);
    expect(await countSuccessorRates(klass.id, zone.id, end)).toBe(1);
  });
});

describe("GET /admin/tax/rates — F-504: a key that names nothing", () => {
  it("🔴 is 422 naming the field, not everything answered", async () => {
    expectError(await call("GET", "/admin/tax/rates?classKey=nope"), 422);
    expectError(await call("GET", "/admin/tax/rates?zoneKey=nope"), 422);
  });
});

describe("GET /admin/tax/resolve — F-506, F-507: a date and a customer that are not there", () => {
  it("🔴 F-506 400 — a date that is not a date", async () => {
    const res = await call("GET", "/admin/tax/resolve?country=DE&at=garbage");
    expectError(res, 400);
  });

  it("🔴 F-507 404 — a customer that does not exist is not answered as a private one", async () => {
    const res = await call("GET", "/admin/tax/resolve?country=DE&userId=clzz00000000000000000000");
    expectError(res, 404);
  });
});
