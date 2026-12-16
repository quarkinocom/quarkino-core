import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectFieldValidationError } from "../../helpers/contract.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { giveSystemRole } = await import("../../helpers/actors.js");
const { seedShop, makeProduct } = await import("../checkout/_fixtures.js");
const { bustWorkflowCache } =
  await import("../../../src/services/order/workflow/workflow.service.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");

/**
 * The order desk sells a product sold by variant (M79 IDEA-79.4, #1350).
 *
 * Until this, the desk resolved a product to its one unit, and a product with
 * variants has none: it answered 409 and was sold through the storefront only.
 * Every scenario has two sizes of one shirt, M and L, and asserts on BOTH: the
 * one acted on, and that the other stood still.
 */

let app: FastifyInstance;
let desk: string;
let customerId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  bustWorkflowCache();
  vi.clearAllMocks();
  await seedShop();
  await bustCurrencyCache();
  const operator = await prisma.user.create({
    data: { email: "desk@example.test", role: "ADMIN" },
  });
  await giveSystemRole(operator.id, "super_admin");
  desk = `access_token=${app.jwt.sign({ userId: operator.id })}`;
  customerId = (await prisma.user.create({ data: { email: "buyer@example.test" } })).id;
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: unknown) =>
  app.inject({
    method,
    url,
    headers: { cookie: desk },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });

/** A mutating desk call carries the version the caller read, as `If-Match`. */
const mutate = async (
  method: "POST" | "DELETE",
  orderId: string,
  path: string,
  payload?: unknown,
) => {
  const { version } = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  return app.inject({
    method,
    url: `/admin/orders/drafts/${orderId}${path}`,
    headers: { cookie: desk, "if-match": String(version) },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
};

/** A shirt with sizes M and L, one piece of each in stock; L costs more. */
async function shirt(slug = "shirt") {
  const product = await makeProduct(slug, 1000);
  const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
  const field = await prisma.contentFieldDefinition.upsert({
    where: { key: "size" },
    update: {},
    create: {
      key: "size",
      label: "Size",
      type: "SELECT",
      config: { options: [{ value: "m" }, { value: "l" }], variantOption: true },
    },
  });
  await prisma.contentTypeField.upsert({
    where: { contentTypeId_fieldId: { contentTypeId: type.id, fieldId: field.id } },
    update: {},
    create: { contentTypeId: type.id, fieldId: field.id },
  });
  const variant = async (size: string) => {
    const res = await call("POST", `/admin/inventory/products/${product.id}/units`, {
      optionValues: { size },
      code: `${slug}-${size}`,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().unit.id as string;
  };
  const m = await variant("m");
  const l = await variant("l");
  const stocked = await call("POST", `/admin/inventory/units/${l}/movements`, {
    quantity: 1,
    reasonKey: "delivery",
  });
  expect(stocked.statusCode, stocked.body).toBe(201);
  const priced = await call("PUT", `/admin/entries/${product.id}/prices`, {
    currencyCode: "EUR",
    amountMinor: 1500,
    productUnitId: l,
  });
  expect(priced.statusCode, priced.body).toBe(200);
  return { productId: product.id, m, l };
}

const availabilityOf = async (...ids: string[]) =>
  (await prisma.productUnit.findMany({ where: { id: { in: ids } } }))
    .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
    .map((unit) => unit.availability);

const linesOf = async (orderId: string) =>
  (await prisma.orderLine.findMany({ where: { orderId }, orderBy: { unitPriceCents: "asc" } })).map(
    (line) => ({
      unit: line.productUnitId,
      price: line.unitPriceCents,
      reference: line.reference,
    }),
  );

const open = (lines: unknown[]) =>
  call("POST", "/admin/orders/drafts", { userId: customerId, lines });

describe("POST /admin/orders/drafts — a product sold by variant", () => {
  it("V1 422 — the product alone is refused, naming the field; nothing is written or held", async () => {
    const { productId, m, l } = await shirt();
    const res = await open([{ productEntryId: productId }]);
    expectFieldValidationError(res, "productUnitId");
    expect(await prisma.order.count()).toBe(0);
    expect(await availabilityOf(m, l)).toEqual(["in_stock", "in_stock"]);
  });

  it("V2 201 — both sizes are two lines, each its own unit, price and code, and both are held", async () => {
    const { productId, m, l } = await shirt();
    const res = await open([
      { productEntryId: productId, productUnitId: m },
      { productEntryId: productId, productUnitId: l },
    ]);
    expect(res.statusCode, res.body).toBe(201);
    const order = res.json().order;
    expect(await linesOf(order.id)).toEqual([
      { unit: m, price: 1000, reference: "shirt-m" },
      { unit: l, price: 1500, reference: "shirt-l" },
    ]);
    expect(order.subtotalCents).toBe(2500);
    expect(await availabilityOf(m, l)).toEqual(["reserved", "reserved"]);
    expect(
      (await prisma.reservation.findMany({ where: { orderId: order.id, status: "ACTIVE" } }))
        .map((hold) => hold.productUnitId)
        .sort(),
    ).toEqual([m, l].sort());
  });

  it("V3 422 — a unit of another product, and a retired one, are refused as not sellable", async () => {
    const { productId, m, l } = await shirt();
    const other = await shirt("coat");
    expectFieldValidationError(
      await open([{ productEntryId: productId, productUnitId: other.m }]),
      "productUnitId",
    );
    const retired = await call("POST", `/admin/inventory/units/${l}/retire`, {
      reason: "discontinued",
    });
    expect(retired.statusCode, retired.body).toBe(200);
    expectFieldValidationError(
      await open([{ productEntryId: productId, productUnitId: l }]),
      "productUnitId",
    );
    expect(await prisma.order.count()).toBe(0);
    expect(await availabilityOf(m)).toEqual(["in_stock"]);
  });

  it("V4 201 — a product without variants is added as before, with or without naming its unit", async () => {
    const plain = await makeProduct("lamp", 700);
    const first = await open([{ productEntryId: plain.id }]);
    expect(first.statusCode, first.body).toBe(201);
    const [line] = await linesOf(first.json().order.id);
    expect(line).toMatchObject({ price: 700, reference: "REF-lamp" });
    expect(line!.unit).toEqual(expect.any(String));
  });
});

describe("POST and DELETE /admin/orders/drafts/{id}/lines — one size at a time", () => {
  it("V5 201/200 — adding L holds L alone; taking the line off puts L back, and M never moved", async () => {
    const { productId, m, l } = await shirt();
    const plain = await makeProduct("lamp", 700);
    const draft = (await open([{ productEntryId: plain.id }])).json().order;

    const refused = await mutate("POST", draft.id, "/lines", { productEntryId: productId });
    expectFieldValidationError(refused, "productUnitId");

    const added = await mutate("POST", draft.id, "/lines", {
      productEntryId: productId,
      productUnitId: l,
    });
    expect(added.statusCode, added.body).toBe(201);
    expect(await availabilityOf(m, l)).toEqual(["in_stock", "reserved"]);
    expect(added.json().order.subtotalCents).toBe(700 + 1500);

    const line = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: draft.id, productUnitId: l },
    });
    const removed = await mutate("DELETE", draft.id, `/lines/${line.id}`);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(await availabilityOf(m, l)).toEqual(["in_stock", "in_stock"]);
  });

  it("V6 200 — a draft is re-priced by the unit each line names, and a size retired since is flagged", async () => {
    const { productId, m, l } = await shirt();
    const draft = (
      await open([
        { productEntryId: productId, productUnitId: m },
        { productEntryId: productId, productUnitId: l },
      ])
    ).json().order;

    // L's own price moves; M reads the product's, which did not.
    const repriced = await call("PUT", `/admin/entries/${productId}/prices`, {
      currencyCode: "EUR",
      amountMinor: 1800,
      productUnitId: l,
    });
    expect(repriced.statusCode, repriced.body).toBe(200);
    const read = await call("GET", `/admin/orders/drafts/${draft.id}`);
    expect(read.statusCode, read.body).toBe(200);
    expect(await linesOf(draft.id)).toEqual([
      { unit: m, price: 1000, reference: "shirt-m" },
      { unit: l, price: 1800, reference: "shirt-l" },
    ]);

    await prisma.productUnit.update({ where: { id: l }, data: { retiredAt: new Date() } });
    const after = (await call("GET", `/admin/orders/drafts/${draft.id}`)).json().order;
    const flagged = Object.fromEntries(
      (await prisma.orderLine.findMany({ where: { orderId: draft.id } })).map((line) => [
        line.productUnitId,
        line.unavailableAt !== null,
      ]),
    );
    expect(flagged).toEqual({ [m]: false, [l]: true });
    expect(after.lines).toHaveLength(2);
  });
});

describe("GET /admin/orders/drafts/lookup/pieces — the variants an operator chooses from", () => {
  it("V7 200 — a product sold by variant lists its variants on sale, each with its price; one without has no key", async () => {
    const { productId, m, l } = await shirt();
    const plain = await makeProduct("shirt-plain", 700);
    const retired = await call("POST", `/admin/inventory/units/${m}/retire`, {
      reason: "discontinued",
    });
    expect(retired.statusCode, retired.body).toBe(200);

    const res = await call("GET", "/admin/orders/drafts/lookup/pieces?q=shirt");
    expect(res.statusCode, res.body).toBe(200);
    const pieces = res.json().pieces as { productEntryId: string; variants?: unknown[] }[];
    const byId = new Map(pieces.map((piece) => [piece.productEntryId, piece]));
    // The retired size is in no list an operator sells from.
    expect(byId.get(productId)!.variants).toEqual([
      {
        productUnitId: l,
        code: "shirt-l",
        options: { size: "l" },
        availability: "in_stock",
        unitPriceCents: 1500,
      },
    ]);
    expect(byId.get(plain.id)).not.toHaveProperty("variants");
  });
});

describe("POST /admin/orders/{id}/lines — a variant on an order already placed", () => {
  const placed = () =>
    createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: null,
      email: "buyer@example.test",
      stateKey: "paid",
      subtotalCents: 4000,
      discountCents: 0,
      shippingCents: 0,
      totalCents: 4000,
      netCents: 4000,
      vatCents: 0,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      lines: [{ title: "Bag", reference: "REF-1", unitPriceCents: 4000 }],
    });
  const add = (orderId: string, body: Record<string, unknown>) =>
    call("POST", `/admin/orders/${orderId}/lines`, {
      title: "Shirt",
      unitPriceCents: 1500,
      kind: "PHYSICAL",
      ...body,
    });

  it("V8 422 — the product alone is refused BEFORE the line or the money is written", async () => {
    // It was refused after: the unit was asked for once the line and the totals
    // were committed, so the order kept both and the operator read 409.
    const { productId, m, l } = await shirt();
    const order = await placed();
    expectFieldValidationError(await add(order.id, { productEntryId: productId }), "productUnitId");
    expect(await prisma.orderLine.count({ where: { orderId: order.id } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).totalCents).toBe(
      4000,
    );
    expect(await availabilityOf(m, l)).toEqual(["in_stock", "in_stock"]);
  });

  it("V9 201 — the size named is the one sold and the one on the line; the other stands", async () => {
    const { productId, m, l } = await shirt();
    const order = await placed();
    const res = await add(order.id, { productEntryId: productId, productUnitId: l });
    expect(res.statusCode, res.body).toBe(201);
    const line = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: order.id, productEntryId: productId },
    });
    expect(line.productUnitId).toBe(l);
    expect(await availabilityOf(m, l)).toEqual(["in_stock", "sold"]);

    // Taken off again, it is that size that goes back.
    const removed = await call("DELETE", `/admin/orders/${order.id}/lines/${line.id}`);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(await availabilityOf(m, l)).toEqual(["in_stock", "in_stock"]);
  });

  it("V10 200 — 🔴 a line taken off a placed order gives its sold piece back; a service line gives back nothing", async () => {
    // A release moves only a HELD piece, and a committed one is sold: the line
    // went and the piece stayed sold. And a service line never took the piece
    // it names, so its removal must not return one another order sold.
    const lamp = await makeProduct("lamp", 700);
    const order = await placed();
    const sold = await add(order.id, { productEntryId: lamp.id, title: "Lamp" });
    expect(sold.statusCode, sold.body).toBe(201);
    const { translationGroupId } = await prisma.entry.findUniqueOrThrow({
      where: { id: lamp.id },
    });
    const unit = await prisma.productUnit.findFirstOrThrow({ where: { translationGroupId } });
    expect(await availabilityOf(unit.id)).toEqual(["sold"]);
    const service = await add(order.id, {
      productEntryId: lamp.id,
      title: "Fitting the lamp",
      kind: "SERVICE",
    });
    expect(service.statusCode, service.body).toBe(201);

    const lines = await prisma.orderLine.findMany({ where: { orderId: order.id } });
    const off = (title: string) =>
      call("DELETE", `/admin/orders/${order.id}/lines/${lines.find((l) => l.title === title)!.id}`);
    expect((await off("Fitting the lamp")).statusCode).toBe(200);
    expect(await availabilityOf(unit.id)).toEqual(["sold"]);
    const movements = () => prisma.stockMovement.count({ where: { productUnitId: unit.id } });
    const before = await movements();
    expect((await off("Lamp")).statusCode).toBe(200);
    expect(await availabilityOf(unit.id)).toEqual(["in_stock"]);
    // Back with its movement, as a cancelled sale's piece is: not an edited row.
    expect(await movements()).toBe(before + 1);
  });
});
