import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.5 — currencies as data.
 *
 * The headline is AC10 of the milestone: adding a currency touches **no file
 * under `src/`** — it is rows, over the API, and everything downstream picks it
 * up. The rest guards the ways a currency can go wrong: deactivating one the
 * money still depends on, changing a minor unit after amounts exist in it, or
 * showing a conversion with no rate behind it.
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
const { baseCurrency } = await import("../../src/services/currency/reference-data.js");
const { syncReference } = await import("../helpers/reference.js");

describe("admin currencies (M29 T29.5)", () => {
  let app: FastifyInstance;
  let cookie: string;
  let editorCookie: string;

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

    const admin = await prisma.user.create({
      data: { email: "root@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    const editor = await prisma.user.create({
      data: { email: "editor@x.com", role: "ADMIN" },
    });
    await giveSystemRole(editor.id, "editor");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    editorCookie = `access_token=${app.jwt.sign({ userId: editor.id })}`;
    await syncReference(baseCurrency);
  });

  const list = (c = cookie) =>
    app.inject({ method: "GET", url: "/admin/currencies/", headers: { cookie: c } });
  const create = (payload: Record<string, unknown>, c = cookie) =>
    app.inject({ method: "POST", url: "/admin/currencies/", headers: { cookie: c }, payload });
  const patch = (code: string, payload: Record<string, unknown>, c = cookie) =>
    app.inject({
      method: "PATCH",
      url: `/admin/currencies/${code}`,
      headers: { cookie: c },
      payload,
    });
  const addRate = (from: string, payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: `/admin/currencies/${from}/rates`,
      headers: { cookie },
      payload,
    });

  describe("managing currencies", () => {
    it("adds a currency with rows alone — no migration, no command", async () => {
      const res = await create({ code: "usd", name: "US dollar", symbol: "$", minorUnit: 2 });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ code: "USD", symbol: "$", minorUnit: 2 });

      expect((await list()).json().currencies.map((c: { code: string }) => c.code)).toEqual([
        "EUR",
        "USD",
      ]);
    });

    it("accepts a 0-decimal currency", async () => {
      expect(
        (await create({ code: "JPY", name: "Japanese yen", symbol: "¥", minorUnit: 0 })).statusCode,
      ).toBe(201);
      const jpy = (await list()).json().currencies.find((c: { code: string }) => c.code === "JPY");
      expect(jpy.minorUnit).toBe(0);
    });

    it("rejects a malformed code or minor unit", async () => {
      expect((await create({ code: "eu", name: "x", symbol: "x" })).statusCode).toBe(400);
      expect(
        (await create({ code: "GBP", name: "Pound", symbol: "£", minorUnit: 99 })).statusCode,
      ).toBe(400);
    });

    it("refuses a duplicate", async () => {
      expect((await create({ code: "EUR", name: "Euro", symbol: "€" })).statusCode).toBe(409);
    });

    it("moves the default without ever leaving the instance with two", async () => {
      await create({ code: "USD", name: "US dollar", symbol: "$" });
      expect((await patch("USD", { isDefault: true })).statusCode).toBe(200);

      const defaults = (await list())
        .json()
        .currencies.filter((c: { isDefault: boolean }) => c.isDefault);
      expect(defaults.map((c: { code: string }) => c.code)).toEqual(["USD"]);
    });

    it("🔴 two made the default at the same moment: one stands, the other is told (#348)", async () => {
      await create({ code: "USD", name: "US dollar", symbol: "$" });
      await create({ code: "GBP", name: "Pound", symbol: "£" });
      // Both reach the demotion of the euro before either may make it: the row
      // is held until two sessions wait for it.
      const answers = await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM currencies WHERE code = 'EUR' FOR UPDATE`;
          const both = [patch("USD", { isDefault: true }), patch("GBP", { isDefault: true })].map(
            (call) => Promise.resolve(call),
          );
          await vi.waitFor(
            async () => {
              const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
                SELECT count(*)::int AS waiting FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'`;
              expect(row!.waiting).toBe(2);
            },
            { timeout: 5000, interval: 20 },
          );
          return { both };
        },
        { timeout: 10_000 },
      );
      const settled = await Promise.all(answers.both);
      const defaults = await prisma.currency.findMany({ where: { isDefault: true } });
      expect(defaults).toHaveLength(1);
      expect(settled.map((res) => res.statusCode).sort()).toEqual([200, 409]);
      const lost = settled.find((res) => res.statusCode === 409)!;
      expect(lost.json().error.key).toBe("currency.default_changed");
      expect(settled.find((res) => res.statusCode === 200)!.json().code).toBe(defaults[0]!.code);
    });

    it("the database refuses a second default whatever wrote it", async () => {
      await expect(
        prisma.currency.create({ data: { code: "USD", name: "D", symbol: "$", isDefault: true } }),
      ).rejects.toMatchObject({ code: "P2002" });
    });

    it("refuses to leave the instance with no default", async () => {
      const res = await patch("EUR", { isDefault: false });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.message).toContain("default currency");
    });

    it("refuses to deactivate a currency the money still depends on", async () => {
      await create({ code: "USD", name: "US dollar", symbol: "$" });
      const type = await prisma.contentType.create({
        data: {
          key: "product",
          name: "Product",
          kind: "COLLECTION",
          config: { sale: { enabled: true, values: { currency_main: "USD" } } },
        },
      });
      expect(type.id).toBeTruthy();

      const res = await patch("USD", { isActive: false });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.details.uses).toEqual([{ use: "contentType", count: 1 }]);
      expect(res.json().error.message).toContain("the sale settings of 1 content type(s)");
    });

    it("refuses to deactivate the default currency", async () => {
      const res = await patch("EUR", { isActive: false });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.message).toContain("default");
    });

    it("locks the minor unit once money exists in that currency", async () => {
      await create({ code: "USD", name: "US dollar", symbol: "$", minorUnit: 2 });
      // Before any money: free to change.
      expect((await patch("USD", { minorUnit: 3 })).statusCode).toBe(200);

      await prisma.order.create({
        data: {
          orderNumber: "ORD-1",
          email: "b@x.com",
          currency: "USD",
          subtotalCents: 1000,
          totalCents: 1000,
          netCents: 820,
          vatCents: 180,
        },
      });
      const res = await patch("USD", { minorUnit: 2 });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.message).toContain("minor unit");
    });

    it("has no delete route at all — a currency is deactivated, never destroyed", async () => {
      const res = await app.inject({
        method: "DELETE",
        url: "/admin/currencies/EUR",
        headers: { cookie },
      });
      expect(res.statusCode).toBe(404);
    });

    it("is guarded by settings:manage and rejects the unauthenticated", async () => {
      expect((await list(editorCookie)).statusCode).toBe(403);
      expect((await app.inject({ method: "GET", url: "/admin/currencies/" })).statusCode).toBe(401);
    });

    it("🔴 F-459: an inactive currency can be neither created nor made the default", async () => {
      const created = await create({
        code: "USD",
        name: "US dollar",
        symbol: "$",
        isDefault: true,
        isActive: false,
      });
      expect(created.statusCode).toBe(422);
      expect(created.json().error.details.fields.isDefault).toContain("must be active");
      expect(await prisma.currency.count({ where: { code: "USD" } })).toBe(0);

      await create({ code: "USD", name: "US dollar", symbol: "$", isActive: false });
      const promoted = await patch("USD", { isDefault: true });
      expect(promoted.statusCode).toBe(422);
      expect(promoted.json().error.details.fields.isDefault).toContain("must be active");
      // Deactivating and promoting in one request is the same refusal.
      await patch("USD", { isActive: true });
      const both = await patch("USD", { isDefault: true, isActive: false });
      expect(both.statusCode).toBe(422);
      expect((await prisma.currency.findUniqueOrThrow({ where: { code: "EUR" } })).isDefault).toBe(
        true,
      );
      // Active, it can be the default.
      expect((await patch("USD", { isDefault: true })).statusCode).toBe(200);
    });

    it("🔴 F-460: two creates of one code answer 201 and 409, and the loser overwrites nothing", async () => {
      const results = await Promise.all(
        ["Dollar A", "Dollar B", "Dollar C", "Dollar D"].map((name) =>
          create({ code: "USD", name, symbol: "$" }),
        ),
      );
      const created = results.filter((r) => r.statusCode === 201);
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409]);
      const stored = await prisma.currency.findUniqueOrThrow({ where: { code: "USD" } });
      expect(stored.name).toBe(created[0]!.json().name);
    });

    it("🔴 F-629: the audit row of an edit records the fields that changed, from and to", async () => {
      await create({ code: "USD", name: "US dollar", symbol: "$" });
      expect(
        (await patch("USD", { symbol: "US$", roundingMode: "HALF_EVEN", minorUnit: 3 })).statusCode,
      ).toBe(200);
      const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "currency.update" } });
      expect(row.metadata).toMatchObject({
        symbol: { from: "$", to: "US$" },
        minorUnit: { from: 2, to: 3 },
        roundingMode: { to: "HALF_EVEN" },
      });
      // A field that did not change is not in the row.
      expect(row.metadata).not.toHaveProperty("name");
    });

    it("audits what changed", async () => {
      await create({ code: "USD", name: "US dollar", symbol: "$" });
      await patch("USD", { isActive: false });

      const actions = (await prisma.auditLog.findMany({ orderBy: { createdAt: "asc" } })).map(
        (a) => a.action,
      );
      expect(actions).toEqual(["currency.create", "currency.update"]);
    });
  });

  describe("exchange rates", () => {
    beforeEach(async () => {
      await create({ code: "USD", name: "US dollar", symbol: "$" });
    });

    it("appends an observation and lists the history newest first", async () => {
      expect(
        (await addRate("EUR", { toCode: "USD", rate: "1.05", effectiveAt: "2026-01-01T00:00:00Z" }))
          .statusCode,
      ).toBe(201);
      expect((await addRate("EUR", { toCode: "USD", rate: "1.0856" })).statusCode).toBe(201);

      const res = await app.inject({
        method: "GET",
        url: "/admin/currencies/EUR/rates?to=USD",
        headers: { cookie },
      });
      expect(res.json().rates.map((r: { rate: string }) => r.rate)).toEqual(["1.0856", "1.05"]);
      // The rate travels as an exact decimal string, never a float.
      expect(typeof res.json().rates[0].rate).toBe("string");
    });

    it("rejects a self-pair, an unknown currency and a non-positive rate", async () => {
      expect((await addRate("EUR", { toCode: "EUR", rate: "1" })).statusCode).toBe(422);
      expect((await addRate("EUR", { toCode: "GBP", rate: "1" })).statusCode).toBe(404);
      expect((await addRate("EUR", { toCode: "USD", rate: "0" })).statusCode).toBe(422);
      expect((await addRate("EUR", { toCode: "USD", rate: "-3" })).statusCode).toBe(422);
    });
  });

  describe("the public money surface", () => {
    it("exposes the active currencies and the default — and nothing internal", async () => {
      await create({ code: "USD", name: "US dollar", symbol: "$" });
      await addRate("EUR", { toCode: "USD", rate: "1.0856" });

      const res = await app.inject({ method: "GET", url: "/config/" });
      expect(res.statusCode).toBe(200);
      const commerce = res.json().commerce;
      expect(commerce.defaultCurrency).toBe("EUR");
      expect(commerce.currencies.map((c: { code: string }) => c.code)).toEqual(["EUR", "USD"]);
      expect(commerce.currencies[0]).toEqual({
        code: "EUR",
        name: "Euro",
        symbol: "€",
        minorUnit: 2,
        symbolPosition: "BEFORE",
      });
      // No rates, no provider config, no activation flags reach the storefront.
      const body = JSON.stringify(res.json());
      expect(body).not.toContain("1.0856");
      expect(body).not.toContain("isDefault");
      expect(body).not.toContain("roundingMode");
    });

    it("omits a deactivated currency", async () => {
      await create({ code: "USD", name: "US dollar", symbol: "$" });
      await patch("USD", { isActive: false });

      const commerce = (await app.inject({ method: "GET", url: "/config/" })).json().commerce;
      expect(commerce.currencies.map((c: { code: string }) => c.code)).toEqual(["EUR"]);
    });

    it("localizes the currency name for the reader", async () => {
      await prisma.setting.create({
        data: {
          key: "i18n_active_locales",
          group: "locales",
          label: "Active locales",
          type: "TEXT",
          value: JSON.stringify(["en", "fa"]),
        },
      });
      await prisma.translation.create({
        data: {
          entityType: "currency",
          entityId: "EUR",
          field: "name",
          locale: "fa",
          value: "یورو",
        },
      });

      const res = await app.inject({ method: "GET", url: "/config/?locale=fa" });
      expect(res.json().commerce.currencies[0].name).toBe("یورو");
      // A per-locale payload must not be served from another locale's ETag.
      const en = await app.inject({ method: "GET", url: "/config/?locale=en" });
      expect(en.headers.etag).not.toBe(res.headers.etag);
    });
  });
});
