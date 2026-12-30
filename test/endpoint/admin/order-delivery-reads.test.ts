import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
const { nameInPersian, plantDivisionTree } = await import("../../helpers/division-tree.js");
const { bustEntityTranslations } = await import("../../../src/lib/cache/translation-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * #348: an operator's reads of an order say when it is due and how it goes, all
 * its codes, and what each line is without and with its tax; and what of its
 * money a person has to give back.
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
  await seedOrderWorkflowForTest();
  cookie = (await asAdminWithCapability(app, ["orders:manage", "order_desk:manage"])).cookie;
});

const DAY = "2027-03-05";
const get = (url: string, as = cookie, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, headers: { cookie: as, ...headers } });

async function makeOrder(organizationId = ROOT_ORGANIZATION_ID) {
  return createOrder({
    organizationId,
    userId: null,
    email: "buyer@example.test",
    subtotalCents: 10000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 10000,
    netCents: 8197,
    vatCents: 1803,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ title: "Bag", reference: "REF-1", unitPriceCents: 10000 }],
  });
}

async function makeSlot(startTime = "09:00") {
  const method = await prisma.shippingMethod.create({
    data: { key: `courier-${startTime}`, title: "Courier", deliveryType: "HOME_DELIVERY" },
  });
  const slot = await prisma.shippingSlot.create({
    data: { methodId: method.id, label: "Band", startTime, endTime: "20:00", capacity: 9 },
  });
  return { method, slot };
}

const book = (slotId: string, orderId: string, slotDate = DAY) =>
  prisma.slotBooking.create({ data: { slotId, orderId, slotDate } });

describe("GET /admin/orders/{id} — when it is due, and what is on it (#348)", () => {
  it("🔴 the seat it holds, the choice, the form's answers, every code, net and tax", async () => {
    const order = await makeOrder();
    const { method, slot } = await makeSlot();
    await book(slot.id, order.id);
    await prisma.order.update({
      where: { id: order.id },
      data: {
        shippingMethodId: method.id,
        shippingMethodKey: "express",
        deliverySlotId: slot.id,
        deliveryDate: DAY,
        deliveryFormAnswers: [
          { key: "floor", label: "Floor", type: "NUMBER", value: 3 },
          { key: "bell", label: "Bell", type: "TEXT", value: "Rossi" },
        ],
      },
    });
    await prisma.orderLine.updateMany({
      where: { orderId: order.id },
      data: { netCents: 8197, taxCents: 1803 },
    });

    const read = (await get(`/admin/orders/${order.id}`)).json().order;
    expect(read).toMatchObject({
      deliverySlot: { date: DAY, startTime: "09:00", endTime: "20:00" },
      shippingMethodId: method.id,
      shippingMethodKey: "express",
      deliverySlotId: slot.id,
      deliveryDate: DAY,
      deliveryFormAnswers: [
        { key: "floor", label: "Floor", type: "NUMBER", value: 3 },
        { key: "bell", label: "Bell", type: "TEXT", value: "Rossi" },
      ],
      couponCodes: [],
      lines: [{ netCents: 8197, taxCents: 1803 }],
    });

    // The list says when; what the customer answered is one order's detail.
    const listed = await get("/admin/orders/");
    expect(listed.json().orders[0]).toMatchObject({
      deliverySlot: { date: DAY, startTime: "09:00", endTime: "20:00" },
      couponCodes: [],
    });
    expect(listed.body).not.toContain("Rossi");
  });

  it("🔴 a draft opened again gives back what was chosen, and an answer without its question", async () => {
    const order = await makeOrder();
    const { slot } = await makeSlot();
    await prisma.order.update({
      where: { id: order.id },
      data: {
        stateKey: "draft",
        deliverySlotId: slot.id,
        shippingMethodKey: "express",
        deliveryDate: DAY,
        deliveryFormAnswers: { floor: "3" },
      },
    });
    const res = await get(`/admin/orders/drafts/${order.id}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().order).toMatchObject({
      shippingMethodKey: "express",
      deliveryDate: DAY,
      // The one chosen: no seat is booked before it is finalised (#358).
      deliverySlot: { date: DAY, startTime: "09:00", endTime: "20:00" },
      couponCodes: [],
      deliveryFormAnswers: [{ key: "floor", label: null, type: null, value: "3" }],
    });
  });

  it("🔴 every code of an order, in the order they were claimed; one released is gone", async () => {
    const order = await makeOrder();
    const rulebook = await prisma.couponRulebook.create({
      data: { name: "Rules", organizationId: ROOT_ORGANIZATION_ID },
    });
    for (const [index, code] of ["SPRING", "VIP", "OLD"].entries()) {
      const coupon = await prisma.coupon.create({
        data: { code, rulebookId: rulebook.id, organizationId: ROOT_ORGANIZATION_ID },
      });
      await prisma.couponRedemption.create({
        data: {
          couponId: coupon.id,
          rulebookId: rulebook.id,
          orderId: order.id,
          status: code === "OLD" ? "RELEASED" : "CONFIRMED",
          heldAt: new Date(Date.UTC(2027, 0, index + 1)),
        },
      });
    }
    await prisma.order.update({ where: { id: order.id }, data: { couponCode: "SPRING" } });
    const read = (await get(`/admin/orders/${order.id}`)).json().order;
    expect(read).toMatchObject({ couponCode: "SPRING", couponCodes: ["SPRING", "VIP"] });
  });
});

describe("GET /admin/orders/{id} — the money a person has to give back (#348)", () => {
  const read = async (id: string) => (await get(`/admin/orders/${id}`)).json().order.moneyByHand;

  it("🔴 what is held by hand; and once the order is cancelled, that it is due", async () => {
    const order = await makeOrder();
    expect(await read(order.id)).toEqual({ heldCents: 0, dueCents: 0 });
    await prisma.paymentTransaction.create({
      data: {
        providerKey: "cash",
        amountMinor: 10000,
        currencyCode: "EUR",
        status: "CONFIRMED",
        direction: "IN",
        relatedType: "order",
        relatedId: order.id,
      },
    });
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "paid", paymentStatus: "PAID", paidCents: 10000 },
    });
    expect(await read(order.id)).toEqual({ heldCents: 10000, dueCents: 0 });

    await prisma.order.update({ where: { id: order.id }, data: { stateKey: "cancelled" } });
    expect(await read(order.id)).toEqual({ heldCents: 10000, dueCents: 10000 });
  });

  it("🔴 of an order still standing, what its accepted return owes, less what went back since", async () => {
    const order = await makeOrder();
    const moved = (direction: "IN" | "OUT", amountMinor: number) =>
      prisma.paymentTransaction.create({
        data: {
          providerKey: "cash",
          amountMinor,
          currencyCode: "EUR",
          status: "CONFIRMED",
          direction,
          relatedType: "order",
          relatedId: order.id,
        },
      });
    const say = (type: string, amountMinor: number, day: number) =>
      prisma.orderEvent.create({
        data: {
          orderId: order.id,
          type,
          metadata: { amountMinor },
          createdAt: new Date(Date.UTC(2027, 1, day)),
        },
      });
    await moved("IN", 10000);
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "delivered", paymentStatus: "PAID", paidCents: 10000 },
    });
    // A return by hand before anything was due does not count against what is.
    await moved("OUT", 1000);
    await say("payment_returned", 1000, 1);
    await say("refund_due", 6000, 2);
    expect(await read(order.id)).toEqual({ heldCents: 9000, dueCents: 6000 });
    await moved("OUT", 2000);
    await say("payment_returned", 2000, 3);
    expect(await read(order.id)).toEqual({ heldCents: 7000, dueCents: 4000 });
  });

  it("a deposit on an order cancelled before it was settled is owed back too", async () => {
    const order = await makeOrder();
    await prisma.paymentTransaction.create({
      data: {
        providerKey: "cash",
        amountMinor: 3000,
        currencyCode: "EUR",
        status: "CONFIRMED",
        direction: "IN",
        relatedType: "order",
        relatedId: order.id,
      },
    });
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "cancelled", paymentStatus: "PARTIALLY_PAID", paidCents: 3000 },
    });
    expect(await read(order.id)).toEqual({ heldCents: 3000, dueCents: 3000 });
  });
});

describe("GET /admin/orders/deliveries — the seats booked in a range of days (#348)", () => {
  const list = (query: string, as = cookie, headers: Record<string, string> = {}) =>
    get(`/admin/orders/deliveries?${query}`, as, headers);

  it("🔴 by day and hour, on any day, and of the operator's own organisation", async () => {
    const tree = await plantDivisionTree();
    await nameInPersian(tree.tehran.id, "تهران");
    await bustEntityTranslations("division", tree.tehran.id);
    const morning = await makeSlot("09:00");
    const evening = await makeSlot("18:00");
    const late = await makeOrder();
    const early = await makeOrder();
    const next = await makeOrder();
    const gone = await makeOrder();
    await prisma.order.update({
      where: { id: early.id },
      data: {
        shipTo: {
          firstName: "Mina",
          lastName: "Rossi",
          address1: "12 Rose St",
          address2: "Floor 3",
          city: "Tehran",
          zip: "1",
          countryCode: "IR",
          phone: "+989120000000",
          secondPhone: "+982188776655",
          latitude: 35.699739,
          longitude: 51.338097,
          divisionId: tree.tajrish.id,
        },
      },
    });
    await book(evening.slot.id, late.id);
    await book(morning.slot.id, early.id);
    await book(morning.slot.id, next.id, "2027-03-06");
    const released = await book(morning.slot.id, gone.id);
    await prisma.slotBooking.update({ where: { id: released.id }, data: { status: "RELEASED" } });
    const other = await prisma.organization.create({ data: { key: "other", name: "Other" } });
    const theirs = await makeOrder(other.id);
    await book(morning.slot.id, theirs.id);

    const day = await list(`from=${DAY}&to=${DAY}`, cookie, { "accept-language": "fa" });
    expect(day.statusCode, day.body).toBe(200);
    expect(day.json()).toMatchObject({ total: 2, page: 1 });
    expect(day.json().deliveries).toEqual([
      {
        date: DAY,
        startTime: "09:00",
        endTime: "20:00",
        slotId: morning.slot.id,
        slotLabel: "Band",
        methodId: morning.method.id,
        methodTitle: "Courier",
        recipient: "Mina Rossi",
        phone: "+989120000000",
        city: "Tehran",
        address: "12 Rose St, Floor 3",
        secondPhone: "+982188776655",
        latitude: 35.699739,
        longitude: 51.338097,
        divisionId: tree.tajrish.id,
        cityName: "تهران",
        provinceName: "Tehran",
        order: {
          id: early.id,
          orderNumber: early.orderNumber,
          status: "pending_payment",
          paymentStatus: "PENDING",
        },
      },
      expect.objectContaining({
        startTime: "18:00",
        recipient: null,
        phone: null,
        city: null,
        address: null,
        secondPhone: null,
        latitude: null,
        longitude: null,
        divisionId: null,
        cityName: null,
        provinceName: null,
        order: expect.objectContaining({ id: late.id }),
      }),
    ]);

    const narrowed = await list(`from=${DAY}&to=2027-03-06&methodId=${morning.method.id}`);
    expect(
      narrowed.json().deliveries.map((row: { order: { id: string } }) => row.order.id),
    ).toEqual([early.id, next.id]);
    const paged = await list(`from=${DAY}&to=2027-03-06&pageSize=1&page=3`);
    expect(paged.json()).toMatchObject({ total: 3, deliveries: [{ order: { id: next.id } }] });

    const operator = await asOperatorIn(app, other, ["orders:manage"]);
    const own = await app.inject({
      method: "GET",
      url: `/admin/orders/deliveries?from=${DAY}&to=${DAY}`,
      headers: operator.headers,
    });
    expect(own.json().deliveries.map((row: { order: { id: string } }) => row.order.id)).toEqual([
      theirs.id,
    ]);
  });

  it("refuses a day that is none, a range backwards or over 92 days, and who may not list orders", async () => {
    expectError(await list("from=2027-03-05"), 400);
    expectError(await list("from=5-3-2027&to=2027-03-06"), 400);
    for (const range of [
      "from=2027-02-30&to=2027-03-06",
      "from=2027-03-06&to=2027-03-05",
      "from=2027-01-01&to=2027-06-01",
    ]) {
      expect(expectError(await list(range), 422).key).toBe("order.deliveries_range_invalid");
    }
    const stranger = await asAdminWithCapability(app, ["media:manage"] as never);
    expectError(await list(`from=${DAY}&to=${DAY}`, stranger.cookie), 403);
    expectError(
      await app.inject({ method: "GET", url: `/admin/orders/deliveries?from=${DAY}&to=${DAY}` }),
      401,
    );
  });
});
