import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase, seedOrderWorkflowForTest } from "../helpers/db.js";
import {
  appendOrderEvent,
  createOrder,
  findOrderByNumber,
  findOrderByPaymentIntentId,
  hasPaidOrderForUser,
  listOrdersForUserPage,
  updateOrder,
  type CreateOrderInput,
} from "../../src/repositories/order/order.repository.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

// T6.3 — order persistence: snapshot immutability, numbering, finders, history.

function orderInput(over: Partial<CreateOrderInput> = {}): CreateOrderInput {
  return {
    organizationId: ROOT_ORGANIZATION_ID,
    email: over.email ?? "buyer@x.com",
    subtotalCents: 120000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 120000,
    netCents: 98361,
    vatCents: 21639,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ title: "House Bag", reference: "DEMO-001", unitPriceCents: 120000 }],
    ...over,
  };
}

describe("order repository (T6.3)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
  });

  it("creates an order with lines + a creation event and a snapshot", async () => {
    const order = await createOrder(orderInput());
    // The prefix is the `order_number_prefix` setting, not a literal (#121); an
    // unseeded database falls back to the neutral default.
    // #875 — the ordinal is followed by five random characters, so the whole
    // number cannot be derived from a neighbour's.
    expect(order.orderNumber).toMatch(/^ORD-\d{4}-000001-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$/);
    expect(order.stateKey).toBe("pending_payment");
    expect(order.paymentStatus).toBe("PENDING");
    expect(order.netCents + order.vatCents).toBe(order.totalCents);
    expect(order.lines).toHaveLength(1);
    expect(order.lines[0]).toMatchObject({ reference: "DEMO-001", unitPriceCents: 120000 });
    expect(order.events.map((e) => e.type)).toEqual(["created"]);
  });

  it("numbers orders sequentially and keeps orderNumber unique", async () => {
    const a = await createOrder(orderInput());
    const b = await createOrder(orderInput());
    // The ORDINAL is still a sequence — operators read these numbers as one —
    // and it is no longer the whole number (#875).
    expect(a.orderNumber).toMatch(/-000001-[A-Z2-9]{5}$/);
    expect(b.orderNumber).toMatch(/-000002-[A-Z2-9]{5}$/);
    expect(a.orderNumber.split("-").at(-1)).not.toBe(b.orderNumber.split("-").at(-1));

    // The unique constraint rejects a hand-crafted duplicate.
    await expect(
      prisma.order.create({
        data: {
          orderNumber: a.orderNumber,
          email: "x@x.com",
          subtotalCents: 1,
          totalCents: 1,
          netCents: 1,
          vatCents: 0,
        },
      }),
    ).rejects.toMatchObject({ code: "P2002" });
  });

  it("the line snapshot is immutable when the source product changes", async () => {
    const type = await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const product = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Original",
        slug: "orig",
        status: "PUBLISHED",
        data: { price_cents: 100000 },
      },
    });
    const order = await createOrder(
      orderInput({
        lines: [{ productEntryId: product.id, title: "Original", unitPriceCents: 100000 }],
      }),
    );

    // Rename + reprice the product; the order line is untouched.
    await prisma.entry.update({
      where: { id: product.id },
      data: { title: "Renamed", data: { price_cents: 999999 } },
    });
    const reread = await findOrderByNumber(order.orderNumber);
    expect(reread?.lines[0]?.title).toBe("Original");
    expect(reread?.lines[0]?.unitPriceCents).toBe(100000);
  });

  it("finds by payment intent id after it's set, and appends events", async () => {
    const order = await createOrder(orderInput());
    await updateOrder(order.id, { paymentIntentId: "pi_123" });
    expect((await findOrderByPaymentIntentId("pi_123"))?.id).toBe(order.id);

    await appendOrderEvent(order.id, {
      type: "paid",
      messageKey: "order.event.payment_received",
      note: "  checked with the bank  ",
    });
    const reread = await findOrderByNumber(order.orderNumber);
    expect(reread?.events.map((e) => e.type)).toEqual(["created", "paid"]);
    // Kept as a key and its values, never as a sentence (#312); the note trimmed.
    expect(
      reread?.events.map(({ message, messageKey, params, note }) => ({
        message,
        messageKey,
        params,
        note,
      })),
    ).toEqual([
      {
        message: null,
        messageKey: "order.event.created",
        params: { orderNumber: order.orderNumber },
        note: null,
      },
      {
        message: null,
        messageKey: "order.event.payment_received",
        params: null,
        note: "checked with the bank",
      },
    ]);
  });

  it("order-history helpers reflect paid orders per user", async () => {
    const user = await prisma.user.create({ data: { email: "u@x.com" } });
    expect(await hasPaidOrderForUser(user.id)).toBe(false);

    const order = await createOrder(orderInput({ userId: user.id }));
    expect(await hasPaidOrderForUser(user.id)).toBe(false); // still pending
    await updateOrder(order.id, { paymentStatus: "PAID", stateKey: "paid" });
    expect(await hasPaidOrderForUser(user.id)).toBe(true);
    // Edited until it owes again (#79): still a purchase. A deposit is not one.
    await updateOrder(order.id, { paymentStatus: "PARTIALLY_PAID" });
    expect(await hasPaidOrderForUser(user.id), "a deposit").toBe(false);
    await updateOrder(order.id, { paidAt: new Date() });
    expect(await hasPaidOrderForUser(user.id), "paid once, and owes").toBe(true);
    // Cancelled while its cash waits to be returned: the status stays as it was.
    await updateOrder(order.id, { stateKey: "cancelled", cancelledAt: new Date() });
    expect(await hasPaidOrderForUser(user.id), "cancelled").toBe(false);
    await updateOrder(order.id, { paymentStatus: "PAID" });
    expect(await hasPaidOrderForUser(user.id), "cancelled, cash held").toBe(false);

    const page = await listOrdersForUserPage(user.id, { skip: 0, take: 20 });
    expect(page.rows).toHaveLength(1);
    expect(page.total).toBe(1);
  });

  it("stores a shipping address snapshot for home delivery (null for pickup)", async () => {
    const home = await createOrder(
      orderInput({ shipTo: { city: "Rome", countryCode: "IT" }, shippingMethodTitle: "Express" }),
    );
    expect(home.shipTo).toMatchObject({ city: "Rome", countryCode: "IT" });

    const pickup = await createOrder(orderInput({ deliveryType: "PRIVATE_PICKUP" }));
    expect(pickup.shipTo).toBeNull();
  });
});
