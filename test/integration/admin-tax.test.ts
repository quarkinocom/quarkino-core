import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.6 — tax as data.
 *
 * The invariant everything else rests on: **one moment has exactly one rate**
 * for a (class, zone). An overlapping window would make an order's tax depend on
 * query order, so it is refused at write time rather than discovered at
 * checkout. The second theme is effective dating — a rate change is scheduled,
 * never retro-applied.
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
const { TAX_FIXTURE, taxFixture } = await import("../fixtures/tax.js");
const { taxClasses } = await import("../../src/services/commerce/tax/reference-data.js");
const { syncReference } = await import("../helpers/reference.js");
const { resolveTaxRate } = await import("../../src/services/commerce/tax/tax.service.js");

describe("admin tax (M29 T29.6)", () => {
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
  });

  const post = (path: string, payload: Record<string, unknown>, c = cookie) =>
    app.inject({ method: "POST", url: `/admin/tax${path}`, headers: { cookie: c }, payload });
  const patch = (path: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: `/admin/tax${path}`, headers: { cookie }, payload });
  const get = (path: string, c = cookie) =>
    app.inject({ method: "GET", url: `/admin/tax${path}`, headers: { cookie: c } });

  async function baseSetup() {
    await post("/classes", { key: "standard", name: "Standard", isDefault: true });
    await post("/zones", { key: "world", name: "All destinations", isDefault: true });
  }

  describe("the shipped configuration", () => {
    it("states the default 22% inclusive behaviour as data, idempotently", async () => {
      // The classes are reference data, so a second sync must not add any. The
      // zone and the rate are the fixture's (the old demo seed's rule, value
      // for value); a shop's own are the `shop` recipe's (T71.9).
      await taxFixture();
      await syncReference(taxClasses);

      expect(await prisma.taxClass.count()).toBe(3); // standard + zero + exempt
      expect(await prisma.taxRate.count()).toBe(1);

      const resolution = await resolveTaxRate({ address: { countryCode: "IT" } });
      expect(resolution.classKey).toBe("standard");
      expect(resolution.zoneKey).toBe("world");
      expect(resolution.rate?.components).toEqual([{ key: "vat", label: "VAT", percent: 22 }]);
    });

    it("answers the same for any destination — the client's rule, now stated", async () => {
      await taxFixture();
      for (const country of ["IT", "DE", "US", "JP"]) {
        expect((await resolveTaxRate({ address: { countryCode: country } })).rate?.name).toBe(
          TAX_FIXTURE.rate.name,
        );
      }
    });
  });

  describe("classes and zones", () => {
    it("creates a class and keeps exactly one default", async () => {
      await post("/classes", { key: "standard", name: "Standard", isDefault: true });
      await post("/classes", { key: "reduced", name: "Reduced", kind: "REDUCED", isDefault: true });

      const classes = (await get("/classes")).json().classes;
      expect(
        classes
          .filter((c: { isDefault: boolean }) => c.isDefault)
          .map((c: { key: string }) => c.key),
      ).toEqual(["reduced"]);
    });

    it("refuses a duplicate key, a malformed key and clearing the last default", async () => {
      await post("/classes", { key: "standard", name: "Standard", isDefault: true });
      expect((await post("/classes", { key: "standard", name: "Again" })).statusCode).toBe(409);
      // A malformed key is a domain rule, not a schema one — 422 with the field named.
      expect((await post("/classes", { key: "Bad Key", name: "x" })).statusCode).toBe(422);

      const id = (await get("/classes")).json().classes[0].id;
      expect((await patch(`/classes/${id}`, { isDefault: false })).statusCode).toBe(409);
    });

    it("creates a zone narrowed by country, region or postcode", async () => {
      const res = await post("/zones", {
        key: "livigno",
        name: "Livigno",
        countryCodes: ["IT"],
        postcodePrefixes: ["23030"],
      });
      expect(res.statusCode).toBe(201);
      expect((await get("/zones")).json().zones[0]).toMatchObject({
        key: "livigno",
        countryCodes: ["IT"],
        postcodePrefixes: ["23030"],
      });
    });

    it("is guarded by settings:manage", async () => {
      expect((await get("/classes", editorCookie)).statusCode).toBe(403);
      expect((await post("/classes", { key: "x", name: "x" }, editorCookie)).statusCode).toBe(403);
      expect((await app.inject({ method: "GET", url: "/admin/tax/classes" })).statusCode).toBe(401);
    });
  });

  describe("rates", () => {
    beforeEach(baseSetup);

    const rate = (over: Record<string, unknown> = {}) => ({
      taxClassKey: "standard",
      taxZoneKey: "world",
      name: "VAT",
      components: [{ key: "vat", label: "VAT", percent: 22 }],
      validFrom: "2026-01-01T00:00:00.000Z",
      ...over,
    });

    it("creates a rate and reports its effective percentage", async () => {
      expect((await post("/rates", rate())).statusCode).toBe(201);
      const listed = (await get("/rates")).json().rates[0];
      expect(listed).toMatchObject({ taxClassKey: "standard", taxZoneKey: "world" });
      expect(listed.effectivePercent).toBeCloseTo(22, 6);
    });

    it("computes a compound effective percentage", async () => {
      await post(
        "/rates",
        rate({
          name: "GST + QST",
          components: [
            { key: "gst", percent: 5 },
            { key: "qst", percent: 9.975, compound: true },
          ],
        }),
      );
      expect((await get("/rates")).json().rates[0].effectivePercent).toBeCloseTo(15.47375, 5);
    });

    it("refuses an overlapping window and names the rate it clashes with", async () => {
      await post("/rates", rate({ name: "Old VAT" }));
      const res = await post(
        "/rates",
        rate({ name: "New VAT", validFrom: "2026-06-01T00:00:00.000Z" }),
      );
      expect(res.statusCode).toBe(409);
      expect(res.json().error.message).toContain("Old VAT");
      expect(await prisma.taxRate.count()).toBe(1);
    });

    it("accepts a successor once the previous rate is closed", async () => {
      const first = await post(
        "/rates",
        rate({ name: "Old VAT", validTo: "2026-06-01T00:00:00.000Z" }),
      );
      expect(first.statusCode).toBe(201);
      const second = await post(
        "/rates",
        rate({
          name: "New VAT",
          components: [{ key: "vat", percent: 24 }],
          validFrom: "2026-06-01T00:00:00.000Z",
        }),
      );
      expect(second.statusCode).toBe(201);
    });

    it("lets an inactive rate overlap — it cannot be resolved anyway", async () => {
      await post("/rates", rate({ name: "Live" }));
      expect((await post("/rates", rate({ name: "Draft", isActive: false }))).statusCode).toBe(201);
    });

    it("rejects an inverted window and a bad component list", async () => {
      expect((await post("/rates", rate({ validTo: "2025-01-01T00:00:00.000Z" }))).statusCode).toBe(
        422,
      );
      expect((await post("/rates", rate({ components: [] }))).statusCode).toBe(400);
      expect(
        (
          await post(
            "/rates",
            rate({
              components: [
                { key: "vat", percent: 22 },
                { key: "vat", percent: 5 },
              ],
            }),
          )
        ).statusCode,
      ).toBe(422);
      expect(
        (await post("/rates", rate({ components: [{ key: "vat", percent: 120 }] }))).statusCode,
      ).toBe(400);
    });

    it("404s an unknown class or zone rather than inventing one", async () => {
      expect((await post("/rates", rate({ taxClassKey: "ghost" }))).statusCode).toBe(404);
      expect((await post("/rates", rate({ taxZoneKey: "ghost" }))).statusCode).toBe(404);
    });

    it("audits every write", async () => {
      await post("/rates", rate());
      const actions = (await prisma.auditLog.findMany()).map((a) => a.action);
      expect(actions).toContain("tax_rate.write");
      expect(actions).toContain("tax_class.write");
      expect(actions).toContain("tax_zone.write");
    });
  });

  describe("effective dating", () => {
    beforeEach(baseSetup);

    it("applies the rate in force at a moment, not today's", async () => {
      await post("/rates", {
        taxClassKey: "standard",
        taxZoneKey: "world",
        name: "VAT 22",
        components: [{ key: "vat", percent: 22 }],
        validFrom: "2026-01-01T00:00:00.000Z",
        validTo: "2026-07-01T00:00:00.000Z",
      });
      await post("/rates", {
        taxClassKey: "standard",
        taxZoneKey: "world",
        name: "VAT 24",
        components: [{ key: "vat", percent: 24 }],
        validFrom: "2026-07-01T00:00:00.000Z",
      });

      const before = await resolveTaxRate({
        address: { countryCode: "IT" },
        at: new Date("2026-03-01T00:00:00Z"),
      });
      const after = await resolveTaxRate({
        address: { countryCode: "IT" },
        at: new Date("2026-09-01T00:00:00Z"),
      });
      expect(before.rate?.name).toBe("VAT 22");
      expect(after.rate?.name).toBe("VAT 24");
    });

    it("ignores a staged future rate until its date arrives", async () => {
      await post("/rates", {
        taxClassKey: "standard",
        taxZoneKey: "world",
        name: "Future",
        components: [{ key: "vat", percent: 30 }],
        validFrom: "2099-01-01T00:00:00.000Z",
      });
      expect((await resolveTaxRate({ address: { countryCode: "IT" } })).rate).toBeNull();
    });

    it("treats a destination with no matching zone as no tax, not an error", async () => {
      await prisma.taxZone.updateMany({ data: { isDefault: false, countryCodes: ["IT"] } });
      const resolution = await resolveTaxRate({ address: { countryCode: "JP" } });
      expect(resolution.zoneKey).toBeNull();
      expect(resolution.rate).toBeNull();
    });

    it("explains its answer through /resolve", async () => {
      await post("/rates", {
        taxClassKey: "standard",
        taxZoneKey: "world",
        name: "VAT",
        components: [{ key: "vat", percent: 22 }],
        validFrom: "2026-01-01T00:00:00.000Z",
      });
      const res = await get("/resolve?country=IT");
      expect(res.json()).toMatchObject({
        classKey: "standard",
        zoneKey: "world",
        zoneLevel: "default",
      });
      expect(res.json().rate.components).toEqual([{ key: "vat", percent: 22 }]);
    });
  });

  describe("per-product override", () => {
    it("rejects an unknown tax class at SAVE time, not at checkout", async () => {
      await taxFixture();
      // A product pins its class through a declared content field, like every
      // other piece of product data — the guard checks the VALUE names a class.
      const type = await prisma.contentType.create({
        data: { key: "product", name: "Product", kind: "COLLECTION" },
      });
      const field = await prisma.contentFieldDefinition.create({
        data: { key: "tax_class", label: "Tax class", type: "TEXT" },
      });
      await prisma.contentTypeField.create({
        data: { contentTypeId: type.id, fieldId: field.id },
      });

      const bad = await app.inject({
        method: "POST",
        url: "/admin/entries",
        headers: { cookie },
        payload: {
          contentTypeId: type.id,
          title: "Bag",
          slug: "bag",
          data: { tax_class: "does-not-exist" },
        },
      });
      expect(bad.statusCode).toBe(422);
      expect(bad.json().error.details.fields.tax_class).toContain("not found");

      const good = await app.inject({
        method: "POST",
        url: "/admin/entries",
        headers: { cookie },
        payload: {
          contentTypeId: type.id,
          title: "Bag",
          slug: "bag",
          data: { tax_class: "exempt" },
        },
      });
      expect(good.statusCode).toBe(201);
    });

    it("resolves the pinned class rather than the default", async () => {
      await taxFixture();
      const exemptResolution = await resolveTaxRate({
        classKey: "exempt",
        address: { countryCode: "IT" },
      });
      expect(exemptResolution.classKey).toBe("exempt");
      // The exempt class has no rate configured — correctly, no tax.
      expect(exemptResolution.rate).toBeNull();
    });
  });
});
