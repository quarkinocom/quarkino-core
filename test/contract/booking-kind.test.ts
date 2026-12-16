import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A kind of line added from outside the core, sold through the public API
 * (M76 T76.5 AC2): the fixture's booking is carted, quoted, taxed, ordered and
 * paid for, and delivered by its own module, with nothing to ship and nothing
 * taken off a shelf. And with its module off, the order still reads and the
 * product can no longer be carted (AC3).
 */

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { giveSystemRole } = await import("../helpers/actors.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { ADDRESS, cartCookie, seedShop, setSetting } =
  await import("../endpoint/checkout/_fixtures.js");
const { bookingModule, bookedSlots } = await import("../fixtures/modules/booking/module.js");

const FIRST_PARTY = ["content", "commerce", "engagement"] as const;

const WITH = { app: undefined as unknown as FastifyInstance };
const WITHOUT = { app: undefined as unknown as FastifyInstance };

beforeAll(async () => {
  WITH.app = await buildApp({ modules: [...FIRST_PARTY, bookingModule] });
  WITHOUT.app = await buildApp({ modules: [...FIRST_PARTY] });
  await Promise.all([WITH.app.ready(), WITHOUT.app.ready()]);
});
afterAll(async () => {
  await WITH.app?.close();
  await WITHOUT.app?.close();
  await resetDatabase();
});

let adminCookie: string;
let slotId: string;

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
  bookedSlots.clear();
  await seedShop();
  await setSetting("checkout_guest_enabled", true);
  // A rate, so "taxed" is a figure and not a zero.
  const standard = await prisma.taxClass.create({
    data: { key: "standard", name: "Standard", isDefault: true },
  });
  const world = await prisma.taxZone.create({
    data: { key: "world", name: "Everywhere", isDefault: true },
  });
  await prisma.taxRate.create({
    data: {
      taxClassId: standard.id,
      taxZoneId: world.id,
      name: "22%",
      components: [{ key: "vat", label: "VAT", percent: 22 }],
      validFrom: new Date("2020-01-01T00:00:00.000Z"),
    },
  });
  await bustCurrencyCache();
  const admin = await prisma.user.create({ data: { email: "desk@example.com", role: "ADMIN" } });
  await giveSystemRole(admin.id, "super_admin");
  adminCookie = `access_token=${WITH.app.jwt.sign({ userId: admin.id })}`;
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  slotId = (
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Tuesday, 10:00",
        slug: "tuesday-10",
        status: "PUBLISHED",
        data: { price_cents: 12200, product_kind: "booking" },
      },
    })
  ).id;
});

/** A guest cart holding the slot, on `app`. */
async function cartWithSlot(app: FastifyInstance) {
  const cookie = cartCookie(await app.inject({ method: "GET", url: "/cart" }));
  const added = await app.inject({
    method: "POST",
    url: "/cart/lines",
    headers: { cookie },
    payload: { productId: slotId },
  });
  return { cookie, added };
}

interface OrderLineBody {
  id: string;
  kind: string;
  kindAvailable: boolean;
  unitPriceCents: number;
}

describe("a booking, sold through the public API (AC2)", () => {
  it("is carted with nothing to ship, and ordered and taxed as a service", async () => {
    const { cookie, added } = await cartWithSlot(WITH.app);
    expect([added.statusCode, added.body]).toEqual([201, added.body]);
    const cart = await WITH.app.inject({ method: "GET", url: "/cart", headers: { cookie } });
    // Quoted as it will be charged: 12 200 gross at 22%, tax included.
    expect(cart.json()).toMatchObject({
      cart: { requiresShipping: false, money: { subtotalMinor: 12200, netMinor: 10000 } },
    });

    // No courier is chosen: the basket needs none.
    const res = await WITH.app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { address: ADDRESS, email: "guest@example.com", consentAccepted: true },
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    const order = (res.json() as { order: { id: string; lines: OrderLineBody[] } }).order;
    expect(order.lines.map((line) => [line.kind, line.kindAvailable])).toEqual([["BOOKING", true]]);

    const stored = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { lines: true },
    });
    expect(stored.shippingCents).toBe(0);
    expect(stored.shipTo).toBeNull();
    // 12 200 gross at 22%, tax included: 10 000 net and 2 200 tax.
    expect(stored.lines.map((line) => [line.netCents, line.taxCents])).toEqual([[10000, 2200]]);
    // …under the rule its kind names (#1322): a service supplied in person, at
    // the supplier's establishment, which no evidence of the customer moves.
    expect(stored.taxSnapshot).toMatchObject({
      supplyKind: "SERVICE_IN_PERSON",
      place: { basisUsed: "origin", reason: "service_supplier_establishment" },
    });
    expect(await prisma.reservation.count()).toBe(0);
  });

  it("is booked by its module once paid, and nothing is taken off a shelf or shipped", async () => {
    const { cookie } = await cartWithSlot(WITH.app);
    const placed = await WITH.app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { address: ADDRESS, email: "guest@example.com", consentAccepted: true },
    });
    const order = (placed.json() as { order: { id: string; lines: OrderLineBody[] } }).order;

    const paid = await WITH.app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/payments`,
      headers: { cookie: adminCookie },
      payload: { amountCents: 12200, method: "bank_transfer", bankRef: "TRN-1" },
    });
    expect([paid.statusCode, paid.body]).toEqual([201, paid.body]);
    expect(paid.json()).toMatchObject({ status: "PAID" });

    expect([...bookedSlots.values()]).toEqual([
      { orderId: order.id, lineId: order.lines[0]!.id, productEntryId: slotId, quantity: 1 },
    ]);
    const slot = await prisma.entry.findUniqueOrThrow({ where: { id: slotId } });
    expect((slot.data as { availability?: string }).availability).toBeUndefined();
    expect(await prisma.shipment.count()).toBe(0);
  });
});

describe("a booking with its module off (AC3)", () => {
  it("reads as sold, and says its kind is unavailable; the slot can no longer be carted", async () => {
    const { cookie } = await cartWithSlot(WITH.app);
    const placed = await WITH.app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { address: ADDRESS, email: "guest@example.com", consentAccepted: true },
    });
    const orderId = (placed.json() as { order: { id: string } }).order.id;

    const read = await WITHOUT.app.inject({
      method: "GET",
      url: `/admin/orders/${orderId}`,
      headers: { cookie: adminCookie },
    });
    expect([read.statusCode, read.body]).toEqual([200, read.body]);
    const lines = (read.json() as { order: { lines: OrderLineBody[] } }).order.lines;
    expect(lines.map((line) => [line.kind, line.kindAvailable, line.unitPriceCents])).toEqual([
      ["BOOKING", false, 12200],
    ]);

    const { added } = await cartWithSlot(WITHOUT.app);
    expect(added.statusCode).toBe(503);
    expect(added.json()).toMatchObject({ error: { code: "SERVICE_UNAVAILABLE" } });

    // And paying for it waits for the module: the order stays where it was.
    const paid = await WITHOUT.app.inject({
      method: "POST",
      url: `/admin/orders/${orderId}/payments`,
      headers: { cookie: adminCookie },
      payload: { amountCents: 12200, method: "bank_transfer", bankRef: "TRN-2" },
    });
    expect(paid.statusCode).toBe(503);
    expect(bookedSlots.size).toBe(0);
  });
});
