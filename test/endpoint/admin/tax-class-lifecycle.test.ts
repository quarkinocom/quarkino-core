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
const { asAdmin, asOperatorIn } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");

/**
 * A tax class can be retired and removed (#20, 1470 D7).
 *
 * `isActive: false` keeps the class on every product that already names it and
 * refuses it to a product that does not. Deleting a class is refused with 409
 * while a rate, a shipping method or a product names it, and says which.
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
});

const call = (method: "GET" | "PATCH" | "DELETE" | "POST", url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

const aClass = (key: string, over: Record<string, unknown> = {}) =>
  prisma.taxClass.create({ data: { key, name: key, kind: "STANDARD", ...over } as never });

async function aProductType() {
  const type = await prisma.contentType.create({
    data: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  const field = await prisma.contentFieldDefinition.create({
    data: { key: "tax_class", label: "Tax class", type: "TEXT" },
  });
  await prisma.contentTypeField.create({ data: { contentTypeId: type.id, fieldId: field.id } });
  return type;
}
const makeEntry = (typeId: string, slug: string, taxClass: string) =>
  call("POST", "/admin/entries", {
    contentTypeId: typeId,
    title: slug,
    slug,
    data: { tax_class: taxClass },
  });

describe("PATCH /admin/tax/classes/{id} — isActive", () => {
  it("🔴 a class is active by default, and the list and the read say so", async () => {
    const klass = await aClass("standard");
    const one = await call("GET", `/admin/tax/classes/${klass.id}`);
    expect(one.json().isActive, "the class has no isActive").toBe(true);
    expect((await call("GET", "/admin/tax/classes")).json().classes[0].isActive).toBe(true);
  });

  it("🔴 a class is retired by PATCH, and brought back", async () => {
    const klass = await aClass("old");
    const off = await call("PATCH", `/admin/tax/classes/${klass.id}`, { isActive: false });
    expect(off.statusCode, off.body).toBe(200);
    expect((await call("GET", `/admin/tax/classes/${klass.id}`)).json().isActive).toBe(false);
    await call("PATCH", `/admin/tax/classes/${klass.id}`, { isActive: true });
    expect((await call("GET", `/admin/tax/classes/${klass.id}`)).json().isActive).toBe(true);
  });

  it("🔴 the default class cannot be retired", async () => {
    const klass = await aClass("standard", { isDefault: true });
    const res = await call("PATCH", `/admin/tax/classes/${klass.id}`, { isActive: false });
    expect(expectError(res, 409).key).toBe("tax.default_class_required");
  });

  it("🔴 a retired class is refused to a new product and stays on one that has it", async () => {
    const type = await aProductType();
    const klass = await aClass("old");
    const first = await makeEntry(type.id, "kept", "old");
    expect(first.statusCode, first.body).toBe(201);
    await call("PATCH", `/admin/tax/classes/${klass.id}`, { isActive: false });

    const refused = await makeEntry(type.id, "fresh", "old");
    expect(refused.statusCode, "an inactive class was chosen for a new product").toBe(422);
    expect(refused.json().error.details.fields.tax_class).toBeDefined();

    // The product that already names it is saved again without trouble.
    const kept = await call("PATCH", `/admin/entries/${first.json().entry.id}`, {
      data: { tax_class: "old" },
    });
    expect(kept.statusCode, kept.body).toBe(200);
    // Choosing another class for it is allowed; choosing the retired one on another is not.
    await aClass("new");
    const moved = await call("PATCH", `/admin/entries/${first.json().entry.id}`, {
      data: { tax_class: "new" },
    });
    expect(moved.statusCode, moved.body).toBe(200);
    const back = await call("PATCH", `/admin/entries/${first.json().entry.id}`, {
      data: { tax_class: "old" },
    });
    expect(back.statusCode).toBe(422);
  });
});

describe("DELETE /admin/tax/classes/{id}", () => {
  it("🔴 deletes a class nothing names: 204, gone, one audit row", async () => {
    const klass = await aClass("spare");
    const res = await call("DELETE", `/admin/tax/classes/${klass.id}`);
    expect(res.statusCode, res.body).toBe(204);
    expect(await prisma.taxClass.findUnique({ where: { id: klass.id } })).toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "tax_class.delete" } })).toBe(1);
  });

  it("🔴 is 409 while a rate, a shipping method or a product names the class, and says which", async () => {
    const type = await aProductType();
    const klass = await aClass("busy");
    const zone = await prisma.taxZone.create({
      data: { key: "z", name: "Z", countryCodes: [], regionCodes: [], postcodePrefixes: [] },
    });
    await prisma.taxRate.create({
      data: {
        taxClassId: klass.id,
        taxZoneId: zone.id,
        name: "r",
        components: [{ key: "vat", percent: 10 }],
        validFrom: new Date("2026-01-01T00:00:00.000Z"),
      } as never,
    });
    const first = await makeEntry(type.id, "p1", "busy");
    expect(first.statusCode, first.body).toBe(201);
    await prisma.shippingMethod.create({
      data: { key: "m", title: "M", taxClassKey: "busy" } as never,
    });

    const res = await call("DELETE", `/admin/tax/classes/${klass.id}`);
    const err = expectError(res, 409);
    expect(err.key).toBe("tax.class_in_use");
    expect(res.json().error.message).toBe(
      "Tax class “busy” is still in use: 1 tax rate(s), 1 shipping method(s), and 1 product(s). " +
        "Give those another class first.",
    );
    // 🔴 #362: what the panel links to, without reading the sentence.
    expect(res.json().error.details).toEqual({
      uses: { rates: 1, shippingMethods: 1, products: 1, trashedProducts: 0, contentTypes: 0 },
    });
    expect(await prisma.taxClass.findUnique({ where: { id: klass.id } })).not.toBeNull();
  });

  it("🔴 is 409 while a product in the trash names it, which can be restored (#356)", async () => {
    const type = await aProductType();
    const klass = await aClass("trashed");
    const made = await makeEntry(type.id, "p2", "trashed");
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json().entry.id as string;
    expect((await call("DELETE", `/admin/entries/${id}`)).statusCode).toBeLessThan(300);

    const res = await call("DELETE", `/admin/tax/classes/${klass.id}`);
    expect(expectError(res, 409).key).toBe("tax.class_in_use");
    expect(res.json().error.message).toContain("1 product(s) in the trash");
    expect(res.json().error.details.uses).toMatchObject({ products: 0, trashedProducts: 1 });

    // Gone from the trash for good, nothing names it any more.
    await prisma.entry.delete({ where: { id } });
    expect((await call("DELETE", `/admin/tax/classes/${klass.id}`)).statusCode).toBe(204);
  });

  it("🔴 the default class is refused, an unknown id is 404", async () => {
    const klass = await aClass("standard", { isDefault: true });
    expect(expectError(await call("DELETE", `/admin/tax/classes/${klass.id}`), 409).key).toBe(
      "tax.default_class_required",
    );
    expectError(await call("DELETE", "/admin/tax/classes/nope"), 404);
  });

  it("🔴 a company's own operator may not delete a class every organisation shares", async () => {
    const klass = await aClass("shared");
    const org = await prisma.organization.create({ data: { key: "org-t", name: "T" } });
    const outsider = await asOperatorIn(app, org, ["settings:manage"]);
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/tax/classes/${klass.id}`,
      headers: outsider.headers,
    });
    expect(expectError(res, 403).key).toBe("tax.classes_are_the_instances");
    expect(await prisma.taxClass.findUnique({ where: { id: klass.id } })).not.toBeNull();
  });
});
