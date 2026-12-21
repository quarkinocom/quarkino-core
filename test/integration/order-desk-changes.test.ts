import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { giveSystemRole } from "../helpers/actors.js";
import { makeCoupon } from "../helpers/coupons.js";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");

/**
 * A change of a draft lands whole, with its money and the version, or not at
 * all; and what the desk decides on the way is said (#10: F-116 to F-122,
 * F-125, F-204).
 */
describe("changing and finalising a draft (#10)", () => {
  let app: FastifyInstance;
  let cookie: string;
  let customerId: string;
  let methodId: string;
  let slugs = 0;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  async function sale(values: Record<string, unknown> = {}) {
    await prisma.contentType.update({
      where: { key: "product" },
      data: {
        config: { sale: { enabled: true, values: { tax_behavior: "INCLUSIVE", ...values } } },
      },
    });
    await bustSaleRules();
  }

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    await prisma.country.create({ data: { code: "IT", name: "Italy" } });
    const zone = await prisma.shippingZone.create({
      data: { name: "Italy", countryCodes: ["IT"] },
    });
    const method = await prisma.shippingMethod.create({
      data: {
        key: "courier",
        title: "Courier",
        deliveryType: "HOME_DELIVERY",
        enabled: true,
        requiresAddress: true,
      },
    });
    methodId = method.id;
    await prisma.shippingRate.create({
      data: { zoneId: zone.id, methodId, amountMinor: 1500, currencyCode: "EUR" },
    });
    await bustCurrencyCache();
    await sale();
    const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    customerId = (await prisma.user.create({ data: { email: "buyer@x.com" } })).id;
  });

  const read = (id: string) =>
    prisma.order.findUniqueOrThrow({
      where: { id },
      include: { lines: { orderBy: { unitPriceCents: "asc" } }, coupons: true },
    });

  async function send(method: string, id: string, path: string, payload?: object) {
    return app.inject({
      method: method as "GET",
      url: `/admin/orders/drafts/${id}${path}`,
      headers: { cookie, "if-match": String((await read(id)).version) },
      ...(payload ? { payload } : {}),
    });
  }
  const ok = (res: { statusCode: number; body: string }, status = 200) =>
    expect([res.statusCode, res.body]).toEqual([status, res.body]);
  const refusal = (res: { statusCode: number; json: () => { error?: { key?: string } } }) => [
    res.statusCode,
    res.json().error?.key,
  ];

  async function piece(priceCents: number, kind = "SERVICE"): Promise<string> {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `piece-${(slugs += 1)}`;
    const data = { price_cents: priceCents, availability: "in_stock", product_kind: kind };
    return (
      await prisma.entry.create({
        data: { contentTypeId: type.id, title: slug, slug, status: "PUBLISHED", data },
      })
    ).id;
  }

  async function open(ids: string[]): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: { cookie },
      payload: { userId: customerId, lines: ids.map((productEntryId) => ({ productEntryId })) },
    });
    ok(res, 201);
    return res.json().order.id as string;
  }
  const finalise = (id: string) =>
    send("POST", id, "/finalise", { consent: { channel: "phone", docVersion: "1.0" } });
  const ADDRESS = { address1: "Via Roma 1", city: "Rome", zip: "00100", countryCode: "IT" };

  it("🔴 F-119: a refused change leaves the version the caller holds good", async () => {
    const id = await open([await piece(10000, "PHYSICAL")]);
    const before = (await read(id)).version;
    const refused = [
      await send("PUT", id, "/adjustment", { amountCents: 100, reason: "   " }),
      await send("POST", id, "/coupons", { code: "NOSUCH" }),
      await send("DELETE", id, "/lines/nosuchline"),
      await send("PUT", id, "/provenance", { referrerUserId: "nobody" }),
      await send("PUT", id, "/shipping", { shippingMethodId: "nosuchmethod" }),
    ];
    for (const res of refused) expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect((await read(id)).version).toBe(before);
    ok(await send("PUT", id, "/adjustment", { amountCents: 100, reason: "Goodwill." }));
    expect((await read(id)).version).toBe(before + 1);
  });

  it("🔴 F-122: a change whose money cannot be computed writes nothing at all", async () => {
    const id = await open([await piece(10000, "PHYSICAL")]);
    ok(await send("PUT", id, "/address", { address: ADDRESS }));
    ok(await send("PUT", id, "/shipping", { shippingMethodId: methodId }));
    const extra = await piece(5000, "PHYSICAL");
    // The courier is switched off while the operator is on the phone.
    await prisma.shippingMethod.update({ where: { id: methodId }, data: { enabled: false } });
    const before = await read(id);

    expect((await send("POST", id, "/lines", { productEntryId: extra })).statusCode).toBe(400);
    const after = await read(id);
    expect(after.lines).toHaveLength(1);
    expect([after.totalCents, after.version]).toEqual([before.totalCents, before.version]);
    expect(await prisma.reservation.count({ where: { productEntryId: extra } })).toBe(0);
  });

  it("🔴 F-120: a discount is a percentage or an amount, never both and never neither", async () => {
    const id = await open([await piece(10000)]);
    for (const body of [{ percent: 10, amountCents: 500 }, {}]) {
      const res = await send("PUT", id, "/adjustment", { ...body, reason: "Goodwill." });
      expect(refusal(res)).toEqual([422, "order_desk.adjustment_one_of"]);
    }
    expect((await read(id)).discountCents).toBe(0);
  });

  it("🔴 F-121: a discount larger than the goods comes back when the goods do", async () => {
    const id = await open([await piece(3000), await piece(10000)]);
    ok(await send("PUT", id, "/adjustment", { amountCents: 5000, reason: "Agreed." }));
    const [small, big] = (await read(id)).lines;
    ok(await send("DELETE", id, `/lines/${big!.id}`));
    expect((await read(id)).manualDiscountCents).toBe(3000);
    expect(small!.unitPriceCents).toBe(3000);

    ok(await send("POST", id, "/lines", { productEntryId: await piece(10000) }), 201);
    const after = await read(id);
    expect([after.manualDiscountCents, after.totalCents]).toEqual([5000, 8000]);
    // And taken off, it is gone, asked value included.
    ok(await send("DELETE", id, "/adjustment"));
    ok(await send("POST", id, "/lines", { productEntryId: await piece(1000) }), 201);
    expect((await read(id)).discountCents).toBe(0);
  });

  async function withCode(): Promise<string> {
    const id = await open([await piece(10000)]);
    await makeCoupon({
      data: {
        code: "TEN",
        isActive: true,
        rules: [{ type: "PERCENTAGE", config: { percent: 10 } }],
      },
    });
    ok(await send("POST", id, "/coupons", { code: "TEN" }));
    await prisma.coupon.updateMany({ data: { isActive: false } });
    return id;
  }

  it("🔴 F-117: a code the desk takes off is named, with the reason", async () => {
    const id = await withCode();
    const res = await send("GET", id, "");
    ok(res);
    expect(res.json().order.totalCents).toBe(10000);
    expect(res.json().couponsDropped).toEqual([{ code: "TEN", reason: expect.any(String) }]);
    expect(res.json().couponsDropped[0].reason).not.toMatch(/^coupon\./);
    // Said once: it is off the draft now.
    expect((await send("GET", id, "")).json().couponsDropped).toEqual([]);
  });

  it("🔴 F-117: a draft that lost its code is not finalised at the higher total", async () => {
    const id = await withCode();
    const res = await finalise(id);
    expect(refusal(res)).toEqual([409, "order_desk.coupon_lost"]);
    expect(await read(id)).toMatchObject({ stateKey: "draft", totalCents: 9000 });
    // Read again, so the operator has seen the new total, it goes through.
    ok(await send("GET", id, ""));
    ok(await finalise(id));
  });

  it("🔴 F-116: a finalised line carries the price it was charged at", async () => {
    const entryId = await piece(10000);
    const id = await open([entryId]);
    await prisma.entry.update({
      where: { id: entryId },
      data: { data: { price_cents: 12000, availability: "in_stock", product_kind: "SERVICE" } },
    });
    ok(await finalise(id));
    const order = await read(id);
    expect(order.totalCents).toBe(12000);
    expect(order.lines[0]!.unitPriceCents).toBe(12000);
  });

  it("🔴 F-118: a status move does not make a draft an order, and may give it up", async () => {
    const id = await open([await piece(10000)]);
    const move = (status: string) =>
      app.inject({
        method: "PATCH",
        url: `/admin/orders/${id}/status`,
        headers: { cookie },
        payload: { status },
      });
    expect(refusal(await move("pending_payment"))).toEqual([409, "order_desk.finalise_required"]);
    expect((await read(id)).stateKey).toBe("draft");
    ok(await move("cancelled"));
  });

  it("🔴 F-125: required customer fields are asked at finalising, not at opening", async () => {
    await sale({ customer_required_fields: ["phone"] });
    const id = await open([await piece(10000)]);
    const res = await finalise(id);
    expect(res.statusCode).toBe(422);
    expect(res.body).toContain('"phone"');
    ok(await send("PUT", id, "/address", { address: { ...ADDRESS, phone: "+390612345678" } }));
    ok(await finalise(id));
  });

  it("🔴 F-204: a courier that asks a question is chosen, kept through a change and finalised", async () => {
    const field = await prisma.formFieldDefinition.create({
      data: { key: "door_code", label: "Door code", type: "TEXT" },
    });
    const form = await prisma.form.create({
      data: {
        slug: "delivery",
        title: "Delivery details",
        status: "PUBLISHED",
        fields: { create: [{ fieldId: field.id, required: true, sortOrder: 0 }] },
      },
    });
    await prisma.shippingMethod.update({ where: { id: methodId }, data: { formId: form.id } });
    const id = await open([await piece(10000, "PHYSICAL")]);
    ok(await send("PUT", id, "/address", { address: ADDRESS }));

    expect((await send("PUT", id, "/shipping", { shippingMethodId: methodId })).statusCode).toBe(
      422,
    );
    ok(
      await send("PUT", id, "/shipping", {
        shippingMethodId: methodId,
        deliveryFormAnswers: { door_code: "1234" },
      }),
    );
    ok(await send("POST", id, "/lines", { productEntryId: await piece(500, "PHYSICAL") }), 201);
    ok(await finalise(id));
    expect(JSON.stringify((await read(id)).deliveryFormAnswers)).toContain("1234");
  });

  it("two finalisations at once make one order", async () => {
    const id = await open([await piece(10000)]);
    const results = await Promise.all([finalise(id), finalise(id)]);
    expect(results.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    expect(await prisma.orderEvent.count({ where: { orderId: id, type: "pending_payment" } })).toBe(
      1,
    );
  });
});
