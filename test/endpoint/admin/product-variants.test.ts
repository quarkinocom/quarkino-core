import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asAdminWithout, asOperatorIn } =
  await import("../../helpers/actors.js");
const { expectError, expectFieldValidationError } = await import("../../helpers/contract.js");
const { ensureImplicitUnit, listUnitsForGroup } =
  await import("../../../src/repositories/catalog/product-unit.repository.js");
const { reserveProduct } = await import("../../../src/repositories/cart/reservation.repository.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { MAX_LIVE_VARIANTS } =
  await import("../../../src/services/inventory/variant-admin.service.js");
const { optionSignature } = await import("../../../src/services/inventory/options.js");
const { updateEntry } = await import("../../../src/repositories/content/entry.repository.js");
const { runCommerceOpsAlerts } =
  await import("../../../src/services/commerce/ops-alerts.service.js");
const { STOCK_LOW_ALERT_KEY } =
  await import("../../../src/services/settings/notification-settings.js");

/**
 * A product's variants as an operator makes them (M79 T79.3).
 *
 * The first variant is the product's own unit, promoted: the scenarios hold it
 * to its id and to the rows that already pointed at it. The identity rules are
 * the database's (T79.2); what is asserted here is that each refusal reaches
 * the operator as the status and the words that say which rule it was.
 */

let app: FastifyInstance;
let productTypeId: string;
let seq = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  productTypeId = (
    await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    })
  ).id;
  // Four axes, so a product can be asked to vary by one more than it may.
  const axes: [string, string[]][] = [
    ["size", ["s", "m", "l"]],
    ["colour", ["black", "white"]],
    ["fit", ["slim", "wide"]],
    ["length", ["short", "long"]],
  ];
  for (const [sortOrder, [key, values]] of axes.entries()) {
    const field = await prisma.contentFieldDefinition.create({
      data: {
        key,
        label: key,
        type: "SELECT",
        config: { options: values.map((value) => ({ value })), variantOption: true },
      },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: productTypeId, fieldId: field.id, sortOrder },
    });
  }
});

const operator = () => asAdminWithCapability(app, ["settings:manage"]);

async function product() {
  seq += 1;
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: productTypeId,
      title: `Shirt ${seq}`,
      slug: `shirt-${seq}`,
      locale: "en",
      status: "PUBLISHED",
      data: { availability: "in_stock", price_cents: 1000, reference: `SHIRT-${seq}` },
    },
  });
  return { entryId: entry.id, group: entry.translationGroupId };
}

const create = (entryId: string, payload: Record<string, unknown>, cookie: string) =>
  app.inject({
    method: "POST",
    url: `/admin/inventory/products/${entryId}/units`,
    headers: { cookie },
    payload,
  });
const patch = (unitId: string, payload: Record<string, unknown>, cookie: string) =>
  app.inject({
    method: "PATCH",
    url: `/admin/inventory/units/${unitId}`,
    headers: { cookie },
    payload,
  });
const retire = (unitId: string, cookie: string, reason = "Discontinued by the maker.") =>
  app.inject({
    method: "POST",
    url: `/admin/inventory/units/${unitId}/retire`,
    headers: { cookie },
    payload: { reason },
  });
const audits = (action: string) =>
  prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });

describe("POST /admin/inventory/products/{entryId}/units", () => {
  it("S1 201 — the first variant is the product's own unit: its id, and what pointed at it (AC1)", async () => {
    const { entryId, group } = await product();
    const own = await ensureImplicitUnit(entryId);
    const hold = await reserveProduct(entryId, null, new Date(Date.now() + 3_600_000));
    const movements = await prisma.stockMovement.count({ where: { productUnitId: own.id } });
    expect(movements).toBe(1);
    const { cookie } = await operator();

    const res = await create(
      entryId,
      { optionValues: { size: "m", colour: "black" }, code: "SHIRT-M-BLK" },
      cookie,
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().unit).toMatchObject({
      id: own.id,
      isImplicit: false,
      code: "SHIRT-M-BLK",
      optionValues: { size: "m", colour: "black" },
      quantity: 1,
      retiredAt: null,
    });
    expect(await prisma.productUnit.count({ where: { translationGroupId: group } })).toBe(1);
    // The hold and the ledger still name it.
    expect(
      (await prisma.reservation.findUniqueOrThrow({ where: { id: hold!.id } })).productUnitId,
    ).toBe(own.id);
    expect(await prisma.stockMovement.count({ where: { productUnitId: own.id } })).toBe(movements);
    expect(
      (await prisma.productUnit.findUniqueOrThrow({ where: { id: own.id } })).optionSignature,
    ).toBe(optionSignature({ colour: "black", size: "m" }));
    const [audit] = await audits("product_unit.create");
    expect(audit).toMatchObject({ targetId: own.id });
    expect(audit!.metadata).toMatchObject({ promoted: true, code: "SHIRT-M-BLK" });
  });

  it("S2 201 — a product nothing has used yet; a second variant is a new unit, with no stock", async () => {
    const { entryId, group } = await product();
    const { cookie } = await operator();
    const first = await create(entryId, { optionValues: { size: "m" } }, cookie);
    expect(first.statusCode).toBe(201);
    // Promoted from the unit minted for it: the product's reference, one piece.
    expect(first.json().unit).toMatchObject({ code: `SHIRT-${seq}`, quantity: 1, position: 0 });

    const second = await create(entryId, { optionValues: { size: "l" }, code: "L" }, cookie);
    expect(second.statusCode).toBe(201);
    expect(second.json().unit).toMatchObject({
      isImplicit: false,
      code: "L",
      optionValues: { size: "l" },
      availability: "sold",
      quantity: 0,
      position: 1,
    });
    expect(second.json().unit.id).not.toBe(first.json().unit.id);
    expect((await listUnitsForGroup(group)).map((unit) => unit.code)).toEqual([
      `SHIRT-${seq}`,
      "L",
    ]);
    expect((await audits("product_unit.create")).map((row) => row.metadata)).toEqual([
      expect.objectContaining({ promoted: true }),
      expect.objectContaining({ promoted: false }),
    ]);

    // Sold by variant: the product is not given a unit of its own again.
    const listed = await app.inject({
      method: "GET",
      url: `/admin/inventory/products/${entryId}/units`,
      headers: { cookie },
    });
    expect(listed.json().units).toHaveLength(2);
    await expect(ensureImplicitUnit(entryId)).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "inventory.variant_required",
    });
  });

  it("S3 422 — the product's options are fixed by its first variant (AC2)", async () => {
    const { entryId } = await product();
    const { cookie } = await operator();
    await create(entryId, { optionValues: { size: "m" } }, cookie);

    const wider = await create(entryId, { optionValues: { size: "l", colour: "black" } }, cookie);
    expectFieldValidationError(wider, "colour");
    expect(wider.json().error.details.fields.colour).toMatch(/first variant/);
    const other = await create(entryId, { optionValues: { colour: "black" } }, cookie);
    expect(other.statusCode).toBe(422);
    expect(Object.keys(other.json().error.details.fields).sort()).toEqual(["colour"]);
  });

  it("S4 422 — a value outside the list, a missing option, an undeclared one, and none (AC3)", async () => {
    const { entryId } = await product();
    const { cookie } = await operator();
    expectFieldValidationError(
      await create(entryId, { optionValues: { size: "xxl" } }, cookie),
      "size",
    );
    expectFieldValidationError(
      await create(entryId, { optionValues: { size: "m", sleeve: "long" } }, cookie),
      "sleeve",
    );
    expectFieldValidationError(await create(entryId, { optionValues: {} }, cookie), "optionValues");

    await create(entryId, { optionValues: { size: "m", colour: "black" } }, cookie);
    // The product now varies by both: one of them alone leaves the other unsaid.
    expectFieldValidationError(
      await create(entryId, { optionValues: { size: "l" } }, cookie),
      "colour",
    );
    expect(await prisma.productUnit.count()).toBe(1);
  });

  it("S5 422 — a fourth option, and the variant after the last one allowed (AC4)", async () => {
    const { entryId, group } = await product();
    const { cookie } = await operator();
    const four = await create(
      entryId,
      { optionValues: { size: "m", colour: "black", fit: "slim", length: "long" } },
      cookie,
    );
    expectFieldValidationError(four, "optionValues");
    expect(four.json().error.details.fields.optionValues).toMatch(/at most 3/);

    const unit = await ensureImplicitUnit(entryId);
    const row = await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } });
    await prisma.productUnit.update({
      where: { id: unit.id },
      data: { isImplicit: false, optionValues: { size: "s" }, optionSignature: "seed-0" },
    });
    await prisma.productUnit.createMany({
      data: Array.from({ length: MAX_LIVE_VARIANTS - 1 }, (_, index) => ({
        organizationId: row.organizationId,
        translationGroupId: group,
        unitOfMeasureId: row.unitOfMeasureId,
        isImplicit: false,
        optionValues: { size: "s" },
        optionSignature: `seed-${index + 1}`,
      })),
    });
    const over = await create(entryId, { optionValues: { size: "m" } }, cookie);
    expectFieldValidationError(over, "optionValues");
    expect(over.json().error.details.fields.optionValues).toMatch(/at most 100/);

    // A retired variant is not one on sale: there is room again.
    await prisma.productUnit.updateMany({
      where: { optionSignature: "seed-7" },
      data: { retiredAt: new Date() },
    });
    expect((await create(entryId, { optionValues: { size: "m" } }, cookie)).statusCode).toBe(201);
  });

  it("S6 409 — a combination the product has, and a code another unit carries", async () => {
    const { entryId } = await product();
    const elsewhere = await product();
    const { cookie } = await operator();
    await create(entryId, { optionValues: { size: "m" }, code: "M-1" }, cookie);

    const again = await create(entryId, { optionValues: { size: "m" }, code: "M-2" }, cookie);
    expectError(again, 409, "CONFLICT");
    expect(again.json().error.message).toMatch(/already has a variant/);
    const code = await create(
      elsewhere.entryId,
      { optionValues: { size: "m" }, code: "M-1" },
      cookie,
    );
    expectError(code, 409, "CONFLICT");
    expect(code.json().error.message).toMatch(/carries that code/);
    // Refused whole: the other product's own unit was not promoted on the way.
    expect(
      await prisma.productUnit.count({
        where: { translationGroupId: elsewhere.group, isImplicit: false },
      }),
    ).toBe(0);
  });

  it("S7 400/404 — a malformed body; an entry that is not a product", async () => {
    const { entryId } = await product();
    const { cookie } = await operator();
    expect((await create(entryId, {}, cookie)).statusCode).toBe(400);
    expect(
      (await create(entryId, { optionValues: { size: "m" }, sku: "x" }, cookie)).statusCode,
    ).toBe(400);
    expect((await create(entryId, { optionValues: { size: 3 } }, cookie)).statusCode).toBe(400);
    expectError(
      await create("no-such-entry", { optionValues: { size: "m" } }, cookie),
      404,
      "NOT_FOUND",
    );
  });

  it("S8 401/403 — a guest, and an admin without the inventory permissions", async () => {
    const { entryId } = await product();
    const guest = await app.inject({
      method: "POST",
      url: `/admin/inventory/products/${entryId}/units`,
      headers: {},
      payload: { optionValues: { size: "m" } },
    });
    expect(guest.statusCode).toBe(401);
    const without = await asAdminWithout(app, "settings:manage");
    expect(
      (await create(entryId, { optionValues: { size: "m" } }, without.cookie)).statusCode,
    ).toBe(403);
  });
});

describe("PATCH /admin/inventory/units/{id}", () => {
  async function variants() {
    const { entryId, group } = await product();
    const { cookie } = await operator();
    const m = (await create(entryId, { optionValues: { size: "m" }, code: "M" }, cookie)).json()
      .unit;
    const l = (await create(entryId, { optionValues: { size: "l" }, code: "L" }, cookie)).json()
      .unit;
    return { entryId, group, cookie, m, l };
  }

  it("S1 200 — code, position, dimensions, sale window and counting; audited with both sides", async () => {
    const { cookie, l } = await variants();
    const res = await patch(
      l.id,
      {
        code: " L-2 ",
        position: 5,
        tracksQuantity: true,
        weightGrams: 240,
        saleFrom: "2026-11-01",
        saleTo: "2026-11-30",
      },
      cookie,
    );
    expect(res.statusCode).toBe(200);
    expect(res.json().unit).toMatchObject({
      id: l.id,
      code: "L-2",
      position: 5,
      tracksQuantity: true,
      weightGrams: 240,
      saleFrom: "2026-11-01",
      saleTo: "2026-11-30",
      optionValues: { size: "l" },
    });
    const [audit] = await audits("product_unit.write");
    expect(audit!.metadata).toEqual({
      before: {
        code: "L",
        position: 1,
        tracksQuantity: false,
        weightGrams: null,
        saleFrom: null,
        saleTo: null,
      },
      after: {
        code: "L-2",
        position: 5,
        tracksQuantity: true,
        weightGrams: 240,
        saleFrom: "2026-11-01",
        saleTo: "2026-11-30",
      },
    });
    // An empty code clears it.
    expect((await patch(l.id, { code: "" }, cookie)).json().unit.code).toBeNull();

    // A day no calendar has, in words and by key: the key had no message (#349).
    const noSuchDay = await patch(l.id, { saleFrom: "2026-02-30" }, cookie);
    expect(expectError(noSuchDay, 422, "VALIDATION_FAILED").details).toMatchObject({
      fields: { saleFrom: "This value is not valid." },
      fieldKeys: { saleFrom: "field.invalid" },
    });
  });

  it("S2 200/409 — option values change until a line names the variant (AC5)", async () => {
    const { entryId, cookie, l } = await variants();
    const moved = await patch(l.id, { optionValues: { size: "s" } }, cookie);
    expect(moved.statusCode).toBe(200);
    expect(moved.json().unit.optionValues).toEqual({ size: "s" });
    expect(
      (await prisma.productUnit.findUniqueOrThrow({ where: { id: l.id } })).optionSignature,
    ).toBe(optionSignature({ size: "s" }));

    const cart = await prisma.cart.create({ data: {} });
    await prisma.cartLine.create({
      data: { cartId: cart.id, productEntryId: entryId, productUnitId: l.id, unitPriceCents: 1000 },
    });
    const refused = await patch(l.id, { optionValues: { size: "l" } }, cookie);
    expectError(refused, 409, "CONFLICT");
    expect(refused.json().error.message).toMatch(/cart or an order/);
    // What says nothing about which size was bought still changes.
    expect((await patch(l.id, { code: "L-9", position: 3 }, cookie)).statusCode).toBe(200);
  });

  it("S3 409/422 — another variant's combination or code; a wider option set; a product's own unit", async () => {
    const { cookie, m, l } = await variants();
    expectError(await patch(l.id, { optionValues: { size: "m" } }, cookie), 409, "CONFLICT");
    expectError(await patch(l.id, { code: "M" }, cookie), 409, "CONFLICT");
    expectFieldValidationError(
      await patch(l.id, { optionValues: { size: "l", colour: "black" } }, cookie),
      "colour",
    );
    expect(m.code).toBe("M");

    const plain = await product();
    const own = await ensureImplicitUnit(plain.entryId);
    expectFieldValidationError(
      await patch(own.id, { optionValues: { size: "m" } }, cookie),
      "optionValues",
    );
    // Its other properties are an operator's to set.
    expect((await patch(own.id, { weightGrams: 900 }, cookie)).statusCode).toBe(200);
  });

  it("S4 422/400 — an inverted sale window, a day that is not one, an empty or unknown body", async () => {
    const { cookie, l } = await variants();
    expectFieldValidationError(
      await patch(l.id, { saleFrom: "2026-11-30", saleTo: "2026-11-01" }, cookie),
      "saleTo",
    );
    expectFieldValidationError(await patch(l.id, { saleFrom: "2026-02-30" }, cookie), "saleFrom");
    expect((await patch(l.id, {}, cookie)).statusCode).toBe(400);
    expect((await patch(l.id, { quantity: 5 }, cookie)).statusCode).toBe(400);
    expect((await patch(l.id, { position: -1 }, cookie)).statusCode).toBe(400);
  });

  it("S5 404/401/403 — a unit that does not exist; a guest; an admin without the permissions", async () => {
    const { cookie, l } = await variants();
    expectError(await patch("no-such-unit", { position: 1 }, cookie), 404, "NOT_FOUND");
    const guest = await app.inject({
      method: "PATCH",
      url: `/admin/inventory/units/${l.id}`,
      headers: {},
      payload: { position: 1 },
    });
    expect(guest.statusCode).toBe(401);
    const without = await asAdminWithout(app, "settings:manage");
    expect((await patch(l.id, { position: 1 }, without.cookie)).statusCode).toBe(403);
  });
});

describe("POST /admin/inventory/units/{id}/retire", () => {
  it("S1 200 — gone from what is on sale, marked for the operator, audited with the reason (AC6)", async () => {
    const { entryId, group } = await product();
    const { cookie } = await operator();
    const m = (await create(entryId, { optionValues: { size: "m" }, code: "M" }, cookie)).json()
      .unit;
    const l = (await create(entryId, { optionValues: { size: "l" }, code: "L" }, cookie)).json()
      .unit;

    const res = await retire(m.id, cookie, "The maker stopped this size.");
    expect(res.statusCode).toBe(200);
    expect(res.json().unit).toMatchObject({ id: m.id, retiredAt: expect.any(String) });
    expect((await listUnitsForGroup(group)).map((unit) => unit.id)).toEqual([l.id]);
    const listed = await app.inject({
      method: "GET",
      url: `/admin/inventory/products/${entryId}/units`,
      headers: { cookie },
    });
    expect(
      listed
        .json()
        .units.map((unit: { id: string; retiredAt: string | null }) => [
          unit.id,
          unit.retiredAt !== null,
        ]),
    ).toEqual([
      [m.id, true],
      [l.id, false],
    ]);
    const [audit] = await audits("product_unit.retire");
    expect(audit).toMatchObject({ targetId: m.id });
    expect(audit!.metadata).toMatchObject({ reason: "The maker stopped this size.", code: "M" });

    // M was the one in stock, and L has none: the product says so.
    const data = (await prisma.entry.findUniqueOrThrow({ where: { id: entryId } })).data;
    expect((data as { availability: string }).availability).toBe("sold");
    // Its combination and its code are free for a new variant.
    const again = await create(entryId, { optionValues: { size: "m" }, code: "M" }, cookie);
    expect(again.statusCode).toBe(201);
    expect(again.json().unit.id).not.toBe(m.id);
  });

  it("S2 409 — already retired, no longer editable, and a product's own unit", async () => {
    const { entryId } = await product();
    const { cookie } = await operator();
    const m = (await create(entryId, { optionValues: { size: "m" } }, cookie)).json().unit;
    await retire(m.id, cookie);
    expectError(await retire(m.id, cookie), 409, "CONFLICT");
    expectError(await patch(m.id, { position: 2 }, cookie), 409, "CONFLICT");

    const plain = await product();
    const own = await ensureImplicitUnit(plain.entryId);
    const refused = await retire(own.id, cookie);
    expectError(refused, 409, "CONFLICT");
    expect(refused.json().error.message).toMatch(/the product itself/);

    // Every variant retired: the product is not handed a piece of its own.
    await expect(ensureImplicitUnit(entryId)).rejects.toMatchObject({ statusCode: 409 });
    const data = (await prisma.entry.findUniqueOrThrow({ where: { id: entryId } })).data;
    expect((data as { availability: string }).availability).toBe("sold");
  });

  it("S3 400/404/401/403 — no reason; no such unit; a guest; an admin without the permissions", async () => {
    const { entryId } = await product();
    const { cookie } = await operator();
    const m = (await create(entryId, { optionValues: { size: "m" } }, cookie)).json().unit;
    expect((await retire(m.id, cookie, "")).statusCode).toBe(400);
    expectError(await retire("no-such-unit", cookie), 404, "NOT_FOUND");
    const guest = await app.inject({
      method: "POST",
      url: `/admin/inventory/units/${m.id}/retire`,
      headers: {},
      payload: { reason: "x" },
    });
    expect(guest.statusCode).toBe(401);
    const without = await asAdminWithout(app, "settings:manage");
    expect((await retire(m.id, without.cookie)).statusCode).toBe(403);
  });
});

describe("POST /admin/inventory/units/{id}/movements (M79 T79.4)", () => {
  const move = (unitId: string, payload: Record<string, unknown>, cookie: string) =>
    app.inject({
      method: "POST",
      url: `/admin/inventory/units/${unitId}/movements`,
      headers: { cookie },
      payload,
    });
  const availability = async (entryId: string) =>
    (
      (await prisma.entry.findUniqueOrThrow({ where: { id: entryId } })).data as {
        availability: string;
      }
    ).availability;
  async function sizes() {
    const { entryId } = await product();
    const admin = await operator();
    const m = (
      await create(entryId, { optionValues: { size: "m" }, code: "M" }, admin.cookie)
    ).json().unit;
    const l = (
      await create(entryId, { optionValues: { size: "l" }, code: "L" }, admin.cookie)
    ).json().unit;
    return { entryId, admin, cookie: admin.cookie, m, l };
  }

  it("🔴 #95 — a repeat with the same Idempotency-Key is answered again and counted once", async () => {
    const { cookie, l } = await sizes();
    const send = (key: string, quantity: number) =>
      app.inject({
        method: "POST",
        url: `/admin/inventory/units/${l.id}/movements`,
        headers: { cookie, "idempotency-key": key },
        payload: { quantity, reasonKey: "delivery" },
      });
    const key = "0d2b7a54-1f0e-4f7e-9a53-5d1f6b1f7c11";

    const first = await send(key, 5);
    const again = await send(key, 5);
    expect([first.statusCode, again.statusCode]).toEqual([201, 201]);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(again.json()).toEqual(first.json());
    const stock = () => prisma.productUnit.findUniqueOrThrow({ where: { id: l.id } });
    expect((await stock()).quantity).toBe(5);
    expect(await prisma.stockMovement.count({ where: { productUnitId: l.id } })).toBe(1);

    // The key is that movement's: another quantity under it is refused, and a
    // second delivery of the same size takes a key of its own.
    expect((await send(key, 6)).statusCode).toBe(422);
    expect((await send("7b1c3f0a-62f4-4f43-8a0e-94a1c5d0e222", 5)).statusCode).toBe(201);
    expect((await stock()).quantity).toBe(10);
  });

  it("S1 201 — a delivery for one size is that size's, puts it on sale, and says who wrote it (AC1)", async () => {
    const { entryId, admin, cookie, m, l } = await sizes();
    expect(l).toMatchObject({ quantity: 0, availability: "sold" });

    const res = await move(
      l.id,
      { quantity: 5, reasonKey: "delivery", note: "Delivery note 4471." },
      cookie,
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().unit).toMatchObject({ id: l.id, quantity: 5, availability: "in_stock" });
    expect(await prisma.productUnit.findUniqueOrThrow({ where: { id: m.id } })).toMatchObject({
      quantity: 1,
      availability: "in_stock",
    });
    const movement = await prisma.stockMovement.findFirstOrThrow({
      where: { productUnitId: l.id },
      include: { reason: true },
    });
    expect(movement).toMatchObject({
      quantity: 5,
      kind: "stock_in",
      actorId: admin.id,
      note: "Delivery note 4471.",
    });
    expect(movement.reason.key).toBe("delivery");
    expect(await availability(entryId)).toBe("in_stock");
  });

  it("S2 201 — a write-off that empties a size takes it off sale, and the product with the last one", async () => {
    const { entryId, cookie, m, l } = await sizes();
    await move(l.id, { quantity: 2, reasonKey: "delivery" }, cookie);

    const partly = await move(l.id, { quantity: -1, reasonKey: "damaged" }, cookie);
    expect(partly.json().unit).toMatchObject({ quantity: 1, availability: "in_stock" });
    const emptied = await move(l.id, { quantity: -1, reasonKey: "lost" }, cookie);
    expect(emptied.json().unit).toMatchObject({ quantity: 0, availability: "sold" });
    // M still has its piece.
    expect(await availability(entryId)).toBe("in_stock");
    await move(m.id, { quantity: -1, reasonKey: "correction" }, cookie);
    expect(await availability(entryId)).toBe("sold");
  });

  it("S3 201 — a held size is left held; a retired one is counted and stays off sale", async () => {
    const { entryId, cookie, m, l } = await sizes();
    await prisma.productUnit.update({ where: { id: m.id }, data: { availability: "reserved" } });
    const held = await move(m.id, { quantity: 3, reasonKey: "delivery" }, cookie);
    expect(held.json().unit).toMatchObject({ quantity: 4, availability: "reserved" });

    await retire(l.id, cookie);
    const retired = await move(l.id, { quantity: 2, reasonKey: "correction" }, cookie);
    expect(retired.statusCode).toBe(201);
    expect(retired.json().unit).toMatchObject({ quantity: 2, availability: "sold" });
    expect(await availability(entryId)).toBe("reserved");
  });

  it("S4 422 — an undeclared or inactive reason, a sale's or a return's, the wrong sign, more than there is", async () => {
    const { cookie, l } = await sizes();
    expectFieldValidationError(
      await move(l.id, { quantity: 1, reasonKey: "no_such" }, cookie),
      "reasonKey",
    );
    await prisma.stockReason.update({ where: { key: "stolen" }, data: { isActive: false } });
    expectFieldValidationError(
      await move(l.id, { quantity: -1, reasonKey: "stolen" }, cookie),
      "reasonKey",
    );
    const sale = await move(l.id, { quantity: -1, reasonKey: "sale" }, cookie);
    expectFieldValidationError(sale, "reasonKey");
    expect(sale.json().error.details.fields.reasonKey).toMatch(/sale or a return/);
    expectFieldValidationError(
      await move(l.id, { quantity: 1, reasonKey: "customer_return" }, cookie),
      "reasonKey",
    );
    expectFieldValidationError(
      await move(l.id, { quantity: -2, reasonKey: "delivery" }, cookie),
      "quantity",
    );
    expectFieldValidationError(
      await move(l.id, { quantity: 0, reasonKey: "correction" }, cookie),
      "quantity",
    );
    // L has none: taking one out is refused, and leaves no movement behind.
    expectFieldValidationError(
      await move(l.id, { quantity: -1, reasonKey: "damaged" }, cookie),
      "quantity",
    );
    expect(await prisma.stockMovement.count({ where: { productUnitId: l.id } })).toBe(0);
    expect((await prisma.productUnit.findUniqueOrThrow({ where: { id: l.id } })).quantity).toBe(0);
  });

  it("S5 400/404/401/403 — a malformed body; no such unit; a guest; an admin without the permissions", async () => {
    const { cookie, l } = await sizes();
    expect((await move(l.id, { quantity: 1 }, cookie)).statusCode).toBe(400);
    expect((await move(l.id, { quantity: 1.5, reasonKey: "delivery" }, cookie)).statusCode).toBe(
      400,
    );
    expect(
      (await move(l.id, { quantity: 1, reasonKey: "delivery", kind: "x" }, cookie)).statusCode,
    ).toBe(400);
    expectError(
      await move("no-such-unit", { quantity: 1, reasonKey: "delivery" }, cookie),
      404,
      "NOT_FOUND",
    );
    const guest = await app.inject({
      method: "POST",
      url: `/admin/inventory/units/${l.id}/movements`,
      headers: {},
      payload: { quantity: 1, reasonKey: "delivery" },
    });
    expect(guest.statusCode).toBe(401);
    const without = await asAdminWithout(app, "settings:manage");
    expect(
      (await move(l.id, { quantity: 1, reasonKey: "delivery" }, without.cookie)).statusCode,
    ).toBe(403);
  });

  it("S6 — the low-stock alert counts each size on its own, and not a retired one (AC5)", async () => {
    const { cookie, m, l } = await sizes();
    await move(l.id, { quantity: 9, reasonKey: "delivery" }, cookie);
    await prisma.productUnit.updateMany({ data: { lowStockThreshold: 2, tracksQuantity: true } });
    await prisma.setting.upsert({
      where: { key: STOCK_LOW_ALERT_KEY },
      update: { value: true },
      create: {
        key: STOCK_LOW_ALERT_KEY,
        group: "notifications",
        label: "Low stock alert",
        type: "BOOLEAN",
        value: true,
      },
    });
    // M holds one, L nine: one of the two is low.
    expect((await runCommerceOpsAlerts()).lowStock).toBe(1);
    await retire(m.id, cookie);
    expect((await runCommerceOpsAlerts()).lowStock).toBe(0);
  });
});

describe("editing a product's availability in the content editor (M79 T79.4)", () => {
  const availabilityOf = async (entryId: string) =>
    (
      (await prisma.entry.findUniqueOrThrow({ where: { id: entryId } })).data as {
        availability: string;
      }
    ).availability;

  it("AC2 — with variants, no unit changes, and the product reads the best of its units", async () => {
    const { entryId } = await product();
    const { cookie } = await operator();
    const m = (await create(entryId, { optionValues: { size: "m" } }, cookie)).json().unit;
    const l = (await create(entryId, { optionValues: { size: "l" } }, cookie)).json().unit;

    await updateEntry(entryId, { data: { availability: "sold", price_cents: 1000 } });
    const units = await prisma.productUnit.findMany({ orderBy: { position: "asc" } });
    expect(units.map((unit) => [unit.id, unit.availability])).toEqual([
      [m.id, "in_stock"],
      [l.id, "sold"],
    ]);
    expect(await availabilityOf(entryId)).toBe("in_stock");
  });

  it("AC3 — without variants, the edit is the unit's, as before", async () => {
    const { entryId } = await product();
    const own = await ensureImplicitUnit(entryId);
    await updateEntry(entryId, { data: { availability: "sold", price_cents: 1000 } });
    expect(
      (await prisma.productUnit.findUniqueOrThrow({ where: { id: own.id } })).availability,
    ).toBe("sold");
    expect(await availabilityOf(entryId)).toBe("sold");
  });
});

describe("PUT /admin/entries/{id}/prices, for one unit (AC7)", () => {
  const put = (entryId: string, payload: Record<string, unknown>, cookie: string) =>
    app.inject({
      method: "PUT",
      url: `/admin/entries/${entryId}/prices`,
      headers: { cookie },
      payload,
    });

  it("S20 200/404 — the unit's override beside the product's own price; another product's unit is refused", async () => {
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
    });
    await bustCurrencyCache();
    const { entryId } = await product();
    const elsewhere = await product();
    const foreign = await ensureImplicitUnit(elsewhere.entryId);
    const { cookie } = await asAdmin(app);
    const m = (
      await create(entryId, { optionValues: { size: "m" } }, (await operator()).cookie)
    ).json().unit;

    const own = await put(entryId, { currencyCode: "EUR", amountMinor: 5000 }, cookie);
    expect(own.statusCode).toBe(200);
    expect(own.json().price.productUnitId).toBeNull();
    const override = await put(
      entryId,
      { currencyCode: "EUR", amountMinor: 5500, productUnitId: m.id },
      cookie,
    );
    expect(override.statusCode).toBe(200);
    expect(override.json().price).toMatchObject({ amountMinor: 5500, productUnitId: m.id });
    // Written again, it is the same row, and the product's own is untouched.
    await put(entryId, { currencyCode: "EUR", amountMinor: 5600, productUnitId: m.id }, cookie);
    expect(
      (
        await prisma.entryPrice.findMany({ where: { entryId }, orderBy: { amountMinor: "asc" } })
      ).map((row) => [row.productUnitId, row.amountMinor]),
    ).toEqual([
      [null, 5000],
      [m.id, 5600],
    ]);

    expectError(
      await put(
        entryId,
        { currencyCode: "EUR", amountMinor: 1, productUnitId: foreign.id },
        cookie,
      ),
      404,
      "NOT_FOUND",
    );
    expectError(
      await put(
        entryId,
        { currencyCode: "EUR", amountMinor: 1, productUnitId: "no-such-unit" },
        cookie,
      ),
      404,
      "NOT_FOUND",
    );
    expect(await prisma.entryPrice.count()).toBe(2);
  });
});

describe("🔒 a product's variants are reached only from its own organisation (AC8)", () => {
  it("S9 404 — an operator of another organisation, on every route, and nothing is written", async () => {
    const { entryId } = await product();
    const { cookie } = await operator();
    const m = (await create(entryId, { optionValues: { size: "m" }, code: "M" }, cookie)).json()
      .unit;
    const other = await prisma.organization.create({
      data: { key: `other-${seq}`, name: "Another tenant" },
    });
    const outsider = await asOperatorIn(app, other, ["settings:manage"]);
    const as = (method: "POST" | "PATCH", url: string, payload: Record<string, unknown>) =>
      app.inject({ method, url, headers: outsider.headers, payload });

    expectError(
      await as("POST", `/admin/inventory/products/${entryId}/units`, {
        optionValues: { size: "l" },
      }),
      404,
      "NOT_FOUND",
    );
    expectError(
      await as("PATCH", `/admin/inventory/units/${m.id}`, { code: "X" }),
      404,
      "NOT_FOUND",
    );
    expectError(
      await as("POST", `/admin/inventory/units/${m.id}/retire`, { reason: "x" }),
      404,
      "NOT_FOUND",
    );
    expectError(
      await as("POST", `/admin/inventory/units/${m.id}/movements`, {
        quantity: 4,
        reasonKey: "delivery",
      }),
      404,
      "NOT_FOUND",
    );
    expect(await prisma.stockMovement.count({ where: { quantity: 4 } })).toBe(0);
    expect(await prisma.productUnit.findMany()).toEqual([
      expect.objectContaining({ id: m.id, code: "M", retiredAt: null }),
    ]);
  });
});

describe("GET /admin/inventory/units/{id}/movements (#93)", () => {
  const read = (unitId: string, cookie?: string, query = "") =>
    app.inject({
      method: "GET",
      url: `/admin/inventory/units/${unitId}/movements${query}`,
      ...(cookie ? { headers: { cookie } } : {}),
    });
  async function movedUnit() {
    const { entryId } = await product();
    const admin = await operator();
    const { unit } = (
      await create(entryId, { optionValues: { size: "m" }, code: "M" }, admin.cookie)
    ).json();
    const move = (quantity: number, reasonKey: string, note?: string) =>
      app.inject({
        method: "POST",
        url: `/admin/inventory/units/${unit.id}/movements`,
        headers: { cookie: admin.cookie },
        payload: { quantity, reasonKey, ...(note ? { note } : {}) },
      });
    expect((await move(5, "delivery", "Delivery note 4471.")).statusCode).toBe(201);
    expect((await move(3, "delivery")).statusCode).toBe(201);
    return { admin, unitId: unit.id as string };
  }

  it("🔴 says why the figure is what it is: newest first, by whom, and what they add up to", async () => {
    const { admin, unitId } = await movedUnit();
    const res = await read(unitId, admin.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ balance: 9, total: 3, page: 1 });
    expect(body.movements.map((m: { quantity: number }) => m.quantity)).toEqual([3, 5, 1]);
    expect(body.movements[1]).toMatchObject({
      kind: "stock_in",
      reason: { key: "delivery" },
      note: "Delivery note 4471.",
      actor: { id: admin.id },
      documentType: null,
      inventoryItemId: null,
    });
    // Where each one came in or left.
    const place = await prisma.stockLocation.findFirstOrThrow({
      where: { isDefault: true },
      select: { id: true, key: true, name: true },
    });
    for (const movement of body.movements) expect(movement.location).toEqual(place);
    // The piece the product had before it had sizes: nobody typed that one in.
    expect(body.movements[2].actor).toBeNull();
    // What the shop paid is not on this list.
    expect(JSON.stringify(body)).not.toMatch(/cost/i);
  });

  it("the balance is the unit's own whatever the page or the filter, and equals the unit's figure", async () => {
    const { admin, unitId } = await movedUnit();
    const page = (await read(unitId, admin.cookie, "?pageSize=1")).json();
    expect([page.movements.length, page.total, page.balance]).toEqual([1, 3, 9]);
    const none = (await read(unitId, admin.cookie, "?reasonKey=nothing_filed_here")).json();
    expect([none.movements.length, none.total, none.balance]).toEqual([0, 0, 9]);
    expect((await prisma.productUnit.findUniqueOrThrow({ where: { id: unitId } })).quantity).toBe(
      9,
    );
    expect((await read(unitId, admin.cookie, "?nope=1")).statusCode).toBe(400);
  });

  it("🔒 401, 403, and 404 for a unit of another organisation and for one nobody has", async () => {
    const { admin, unitId } = await movedUnit();
    expect((await read(unitId)).statusCode).toBe(401);
    const without = await asAdminWithout(app, "settings:manage");
    expect((await read(unitId, without.cookie)).statusCode).toBe(403);
    expectError(await read("clzz00000000000000000000", admin.cookie), 404, "NOT_FOUND");
    const other = await prisma.organization.create({
      data: { key: `other-${seq}`, name: "Another tenant" },
    });
    const outsider = await asOperatorIn(app, other, ["settings:manage"]);
    const res = await app.inject({
      method: "GET",
      url: `/admin/inventory/units/${unitId}/movements`,
      headers: outsider.headers,
    });
    expectError(res, 404, "NOT_FOUND");
  });
});
