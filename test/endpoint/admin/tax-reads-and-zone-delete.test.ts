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

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn, asUser } =
  await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");

/**
 * One tax class, zone and rate by id, and deleting a zone nothing names (#1470 D7).
 *
 * The lists already carry every row; these are the single reads a detail screen opens,
 * in the shape of the list's row, and deleting a zone or a rate (F-213). A class is not
 * deleted: it is named by products, which is a decision of its own.
 */

let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  cookie = (await asAdmin(app)).cookie;
  mockQueues.transactionalEmailQueue.add.mockClear();
});

const GARBAGE = "access_token=not-a-real-token";
const call = (method: "GET" | "DELETE", url: string, c: string | undefined = cookie) =>
  app.inject({ method, url, headers: c ? { cookie: c } : {} });

async function aClass(over: Record<string, unknown> = {}) {
  return prisma.taxClass.create({
    data: { key: "standard", name: "Standard", kind: "STANDARD", sortOrder: 3, ...over } as never,
  });
}
async function aZone(over: Record<string, unknown> = {}) {
  return prisma.taxZone.create({
    data: {
      key: "de",
      name: "Germany",
      countryCodes: ["DE"],
      regionCodes: [],
      postcodePrefixes: [],
      priority: 5,
      ...over,
    } as never,
  });
}
async function aRate(taxClassId: string, taxZoneId: string) {
  return prisma.taxRate.create({
    data: {
      taxClassId,
      taxZoneId,
      name: "German VAT",
      components: [{ key: "vat", label: "VAT", percent: 19 }],
      validFrom: new Date("2026-01-01T00:00:00.000Z"),
      priority: 2,
    } as never,
  });
}

describe("GET /admin/tax/{classes,zones,rates}/{id} — one row, as the list gives it", () => {
  it("S1 a class, a zone and a rate come back exactly as their list rows", async () => {
    const klass = await aClass();
    const zone = await aZone();
    const rate = await aRate(klass.id, zone.id);

    for (const [kind, id, listKey] of [
      ["classes", klass.id, "classes"],
      ["zones", zone.id, "zones"],
      ["rates", rate.id, "rates"],
    ] as const) {
      const one = await call("GET", `/admin/tax/${kind}/${id}`);
      expect(one.statusCode).toBe(200);
      const list = await call("GET", `/admin/tax/${kind}`);
      expect(one.json()).toEqual(list.json()[listKey][0]);
    }
    expect((await call("GET", `/admin/tax/classes/${klass.id}`)).json()).toMatchObject({
      key: "standard",
      kind: "STANDARD",
      sortOrder: 3,
    });
    expect((await call("GET", `/admin/tax/zones/${zone.id}`)).json()).toMatchObject({
      countryCodes: ["DE"],
      priority: 5,
    });
    const oneRate = (await call("GET", `/admin/tax/rates/${rate.id}`)).json();
    expect(oneRate).toMatchObject({
      taxClassKey: "standard",
      taxZoneKey: "de",
      validTo: null,
      isActive: true,
    });
    // The sum of the components, in floating point: 19 to the digits that matter.
    expect(oneRate.effectivePercent).toBeCloseTo(19, 6);
  });

  it("S2 an unknown id is a 404 on each", async () => {
    for (const kind of ["classes", "zones", "rates"]) {
      expectError(await call("GET", `/admin/tax/${kind}/nope`), 404);
    }
  });

  it("S3 is closed to the anonymous, to a bad token, to a customer and to an admin without tax", async () => {
    const klass = await aClass();
    const url = `/admin/tax/classes/${klass.id}`;
    expectError(await call("GET", url, ""), 401);
    expectError(await call("GET", url, GARBAGE), 401);
    expectError(await call("GET", url, (await asUser(app)).cookie), 403);
    const other = await asAdminWithCapability(app, ["media:read"]);
    expectError(await call("GET", url, other.cookie), 403);
  });
});

describe("DELETE /admin/tax/zones/{id}", () => {
  it("S4 deletes a zone no rate names, answers 204 and writes one audit row", async () => {
    const zone = await aZone();
    const res = await call("DELETE", `/admin/tax/zones/${zone.id}`);
    expect(res.statusCode).toBe(204);
    expect(await prisma.taxZone.findUnique({ where: { id: zone.id } })).toBeNull();
    expectError(await call("GET", `/admin/tax/zones/${zone.id}`), 404);
    const rows = await prisma.auditLog.findMany({ where: { action: "tax_zone.delete" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetType: "tax_zone", targetId: "de" });
  });

  it("S5 a zone a rate names is a 409, kept, and writes no audit row", async () => {
    const klass = await aClass();
    const zone = await aZone();
    await aRate(klass.id, zone.id);
    const res = await call("DELETE", `/admin/tax/zones/${zone.id}`);
    expect(expectError(res, 409).key).toBe("tax.still_referenced");
    expect(await prisma.taxZone.findUnique({ where: { id: zone.id } })).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "tax_zone.delete" } })).toBe(0);
  });

  it("S6 the default zone is a 409 and stays", async () => {
    const zone = await aZone({ isDefault: true });
    const res = await call("DELETE", `/admin/tax/zones/${zone.id}`);
    expect(expectError(res, 409).key).toBe("tax.default_zone_required");
    expect(await prisma.taxZone.findUnique({ where: { id: zone.id } })).not.toBeNull();
  });

  it("🔴 #97 (2): creating and changing a zone are the instance's too — a company's operator is refused", async () => {
    const zone = await aZone();
    const org = await prisma.organization.create({ data: { key: "org-y", name: "Y" } });
    const outsider = await asOperatorIn(app, org, ["settings:manage"]);
    const post = await app.inject({
      method: "POST",
      url: "/admin/tax/zones",
      headers: outsider.headers,
      payload: { key: "fr", name: "France", countryCodes: ["FR"] },
    });
    expect(expectError(post, 403).key).toBe("tax.zones_are_the_instances");
    expect(await prisma.taxZone.findUnique({ where: { key: "fr" } })).toBeNull();
    const patch = await app.inject({
      method: "PATCH",
      url: `/admin/tax/zones/${zone.id}`,
      headers: outsider.headers,
      payload: { name: "Renamed" },
    });
    expect(expectError(patch, 403).key).toBe("tax.zones_are_the_instances");
    expect((await prisma.taxZone.findUniqueOrThrow({ where: { id: zone.id } })).name).toBe(
      "Germany",
    );
  });

  it("S6b an operator acting in another organisation is refused, and the zone stays", async () => {
    const zone = await aZone();
    const org = await prisma.organization.create({ data: { key: "org-x", name: "X" } });
    const outsider = await asOperatorIn(app, org, ["settings:manage"]);
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/tax/zones/${zone.id}`,
      headers: outsider.headers,
    });
    expect(expectError(res, 403).key).toBe("tax.zones_are_the_instances");
    expect(await prisma.taxZone.findUnique({ where: { id: zone.id } })).not.toBeNull();
  });

  it("S7 an unknown id is a 404, and twice is a 404 the second time", async () => {
    const zone = await aZone();
    expect((await call("DELETE", `/admin/tax/zones/${zone.id}`)).statusCode).toBe(204);
    expectError(await call("DELETE", `/admin/tax/zones/${zone.id}`), 404);
    expectError(await call("DELETE", "/admin/tax/zones/nope"), 404);
  });

  it("S8 is closed to the anonymous, to a customer and to an admin without tax, and deletes nothing", async () => {
    const zone = await aZone();
    const url = `/admin/tax/zones/${zone.id}`;
    expectError(await call("DELETE", url, ""), 401);
    expectError(await call("DELETE", url, GARBAGE), 401);
    expectError(await call("DELETE", url, (await asUser(app)).cookie), 403);
    const other = await asAdminWithCapability(app, ["media:read"]);
    expectError(await call("DELETE", url, other.cookie), 403);
    expect(await prisma.taxZone.findUnique({ where: { id: zone.id } })).not.toBeNull();
  });
});

describe("DELETE /admin/tax/rates/{id}", () => {
  it("🔴 F-213: S1 deletes a rate, audits it, and its zone can then go", async () => {
    const klass = await aClass();
    const zone = await aZone();
    const rate = await aRate(klass.id, zone.id);
    expectError(await call("DELETE", `/admin/tax/zones/${zone.id}`), 409);

    const res = await call("DELETE", `/admin/tax/rates/${rate.id}`);
    expect(res.statusCode, res.body).toBe(204);
    expectError(await call("GET", `/admin/tax/rates/${rate.id}`), 404);
    const rows = await prisma.auditLog.findMany({ where: { action: "tax_rate.delete" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      targetType: "tax_rate",
      targetId: rate.id,
      metadata: { name: "German VAT", taxClassKey: "standard", taxZoneKey: "de" },
    });
    expect((await call("DELETE", `/admin/tax/zones/${zone.id}`)).statusCode).toBe(204);
  });

  it("S2 an unknown id, and the same id twice, is a 404", async () => {
    const rate = await aRate((await aClass()).id, (await aZone()).id);
    expectError(await call("DELETE", "/admin/tax/rates/nope"), 404);
    expect((await call("DELETE", `/admin/tax/rates/${rate.id}`)).statusCode).toBe(204);
    expectError(await call("DELETE", `/admin/tax/rates/${rate.id}`), 404);
  });

  it("S3 is closed to whoever may not edit tax, and to another organisation", async () => {
    const rate = await aRate((await aClass()).id, (await aZone()).id);
    const url = `/admin/tax/rates/${rate.id}`;
    expectError(await call("DELETE", url, ""), 401);
    expectError(await call("DELETE", url, GARBAGE), 401);
    expectError(await call("DELETE", url, (await asUser(app)).cookie), 403);
    expectError(
      await call("DELETE", url, (await asAdminWithCapability(app, ["media:read"])).cookie),
      403,
    );
    const org = await prisma.organization.create({ data: { key: "org-y", name: "Y" } });
    const outsider = await asOperatorIn(app, org, ["settings:manage"]);
    const res = await app.inject({ method: "DELETE", url, headers: outsider.headers });
    expect(expectError(res, 403).key).toBe("tax.rates_are_the_instances");
    expect(await prisma.taxRate.count()).toBe(1);
  });
});

describe("PATCH /admin/tax/classes/{id} — what a class's kind promises", () => {
  it("🔴 F-212: a zero-rated or exempt class holds no rate that charges", async () => {
    const klass = await aClass();
    const zone = await aZone();
    const rate = await aRate(klass.id, zone.id);
    const send = (method: "POST" | "PATCH", url: string, payload: Record<string, unknown>) =>
      app.inject({ method, url, headers: { cookie }, payload });

    // Not while a rate of it still charges.
    const refused = await send("PATCH", `/admin/tax/classes/${klass.id}`, { kind: "EXEMPT" });
    expect(expectError(refused, 409).key).toBe("tax.class_still_charges");
    await send("PATCH", `/admin/tax/rates/${rate.id}`, { isActive: false });
    expect(
      (await send("PATCH", `/admin/tax/classes/${klass.id}`, { kind: "EXEMPT" })).statusCode,
    ).toBe(200);

    const charging = [{ key: "vat", label: "VAT", percent: 22 }];
    const free = [{ key: "vat", label: "VAT", percent: 0 }];
    const make = (components: unknown) =>
      send("POST", "/admin/tax/rates", {
        taxClassKey: "standard",
        taxZoneKey: "de",
        name: "A rate",
        components,
      });
    expect(expectError(await make(charging), 422).details?.fields).toHaveProperty("components");
    const made = await make(free);
    expect(made.statusCode, made.body).toBe(201);
    expectError(
      await send("PATCH", `/admin/tax/rates/${made.json().id}`, { components: charging }),
      422,
    );
    // Nor can the old one be switched back on.
    expectError(await send("PATCH", `/admin/tax/rates/${rate.id}`, { isActive: true }), 422);
  });
});

describe("PATCH /admin/tax/zones/{id} — the default is moved, not taken off (#269, F-501)", () => {
  const patch = (id: string, payload: object) =>
    app.inject({ method: "PATCH", url: `/admin/tax/zones/${id}`, headers: { cookie }, payload });

  it("🔴 `isDefault: false` on the default zone is a 409, and nothing of the body is written", async () => {
    const zone = await aZone({ isDefault: true });
    const res = await patch(zone.id, { isDefault: false, name: "Renamed" });
    expect(expectError(res, 409).key).toBe("tax.default_zone_required");
    expect(await prisma.taxZone.findUniqueOrThrow({ where: { id: zone.id } })).toMatchObject({
      isDefault: true,
      name: "Germany",
    });
  });

  it("making another the default demotes it, and `isDefault: false` on one that is not is no refusal", async () => {
    const zone = await aZone({ isDefault: true });
    const other = await aZone({ key: "at", name: "Austria", countryCodes: ["AT"] });
    expect((await patch(other.id, { isDefault: false, name: "Oesterreich" })).statusCode).toBe(200);
    expect((await patch(other.id, { isDefault: true })).statusCode).toBe(200);
    expect((await patch(zone.id, { isDefault: false })).statusCode).toBe(200);
    expect(
      await prisma.taxZone.findMany({ where: { isDefault: true }, select: { name: true } }),
    ).toEqual([{ name: "Oesterreich" }]);
  });
});
