import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A checkout address that names its place without typing its city.
 *
 * Checkout reads `city` and `province` from the place when the address leaves
 * them out, and never refuses an order for its place: a saved address may name
 * a place retired since. The rules themselves are in
 * `test/integration/address-division-rules.test.ts`; this file holds the
 * wiring, end to end.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { seedShop, setSetting, cartCookie, makeProduct } = await import("./_fixtures.js");
const { bustWorkflowCache } =
  await import("../../../src/services/order/workflow/workflow.service.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { expectError, expectFieldValidationError } = await import("../../helpers/contract.js");

let app: FastifyInstance;
let shop: Awaited<ReturnType<typeof seedShop>>;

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
  shop = await seedShop();
  await setSetting("checkout_guest_enabled", true);
  await bustCurrencyCache();
});

/** Italy → Lazio (IT-62) → Rome, written straight to the tree. */
async function rome() {
  const italy = await prisma.division.create({
    data: { name: "Italy", level: "COUNTRY", countryCode: "IT", path: "/", depth: 0 },
  });
  const lazio = await prisma.division.create({
    data: {
      name: "Lazio",
      level: "PROVINCE",
      isoCode: "IT-62",
      parentId: italy.id,
      path: `/${italy.id}/`,
      depth: 1,
    },
  });
  return prisma.division.create({
    data: {
      name: "Rome",
      level: "CITY",
      parentId: lazio.id,
      path: `/${italy.id}/${lazio.id}/`,
      depth: 2,
    },
  });
}

async function checkout(address: Record<string, unknown>) {
  const product = await makeProduct("mug", 1000);
  const cookie = cartCookie(await app.inject({ method: "GET", url: "/cart" }));
  const added = await app.inject({
    method: "POST",
    url: "/cart/lines",
    headers: { cookie },
    payload: { productId: product.id },
  });
  expect(added.statusCode, added.body).toBe(201);
  return app.inject({
    method: "POST",
    url: "/checkout",
    headers: { cookie },
    payload: {
      shippingMethodId: shop.homeMethodId,
      address,
      email: "buyer@example.com",
      consentAccepted: true,
    },
  });
}

const STREET = { address1: "Via Roma 1", zip: "00100", countryCode: "IT" };

describe("POST /checkout — an address that names its place", () => {
  it("S1 201 — 🔴 no `city`: the order's address carries the place's city and province", async () => {
    const city = await rome();
    const res = await checkout({ ...STREET, divisionId: city.id });
    expect(res.statusCode, res.body).toBe(201);
    const order = await prisma.order.findFirstOrThrow({ select: { shipTo: true } });
    expect(order.shipTo).toMatchObject({ city: "Rome", province: "IT-62", divisionId: city.id });
  });

  it("S2 201 — a place retired since does not stop the checkout", async () => {
    const city = await rome();
    await prisma.division.update({ where: { id: city.id }, data: { isActive: false } });
    const res = await checkout({ ...STREET, city: "Roma", divisionId: city.id });
    expect(res.statusCode, res.body).toBe(201);
  });

  it("S3 400 — no `city` and a place that names none is an incomplete address", async () => {
    const res = await checkout({ ...STREET, divisionId: "no-such-place" });
    expect(expectError(res, 400).key).toBe("checkout.shipping_address_required");
  });

  it("S4 201 — address_division_required false (A, the default): an address with only text checks out", async () => {
    await rome();
    const res = await checkout({ ...STREET, city: "Roma" });
    expect(res.statusCode, res.body).toBe(201);
  });

  it("S5 422 — 🔴 required (B): an address typed with no place, where the tree has cities, names `divisionId`", async () => {
    await rome();
    await setSetting("address_division_required", true);
    const res = await checkout({ ...STREET, city: "Roma" });
    const envelope = expectFieldValidationError(res, "divisionId");
    expect(envelope.key).toBe("geo.division_required");
    expect(await prisma.order.count()).toBe(0);
  });

  it("S6 201 — required (B), in a country with no tree: no dead end", async () => {
    await setSetting("address_division_required", true);
    const res = await checkout({ ...STREET, city: "Roma" });
    expect(res.statusCode, res.body).toBe(201);
  });
});
