import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectFieldValidationError } from "../../helpers/contract.js";
import { makeCoupon } from "../../helpers/coupons.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { seedShop, guestCartWith, setSetting, ADDRESS } = await import("../checkout/_fixtures.js");
const { setFeature, setSaleRule } = await import("./_fixtures.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { aPictureIn, pictureAnswer } = await import("../../helpers/assets.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { lockPlacedOrder, rewriteOrderMoney } =
  await import("../../../src/services/order/order-recompose.js");
const { findOrderById } = await import("../../../src/repositories/order/order.repository.js");
const { issueInvoiceForOrder } = await import("../../../src/services/invoice/invoice.service.js");
const { issueCreditNote } = await import("../../../src/services/invoice/credit-note.service.js");
const { seedSellerIdentity } = await import("../../helpers/fiscal.js");

interface CartAnswer {
  giftPackaging: boolean;
  giftPackagingOptions: { key: string; name: string; image: unknown; priceMinor: number }[];
  giftPackagingOption: { key: string; name: string; priceMinor: number } | null;
  giftPackagingDropped: { reason: string } | null;
  money: {
    subtotalMinor: number;
    chargesMinor: number;
    discountMinor: number;
    totalMinor: number;
    tax: { totalMinor: number } | null;
  };
}

/**
 * Gift packaging chosen by option, priced per currency, and charged the same
 * on the basket, in the preview and on the order. The order holds it as a line
 * of its own (`origin: gift_packaging`), so the invoice, a refund and an
 * operator's recomposition read it as they read any line.
 */
describe("POST /cart/gift — gift packaging options, from the basket to the order", () => {
  let app: FastifyInstance;
  let expressId: string;
  let ip = 0;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    expressId = (await seedShop()).homeMethodId;
    await setFeature("coupons", true);
    await setSetting("checkout_guest_enabled", true);
    await prisma.currency.create({
      data: { code: "USD", name: "Dollar", symbol: "$", minorUnit: 2 },
    });
    // A box priced in euros, and a bag priced only in dollars: a euro basket
    // is offered the box alone.
    await prisma.giftPackagingOption.create({
      data: {
        key: "box",
        name: "Gift box",
        position: 1,
        prices: { create: [{ currencyCode: "EUR", amountMinor: 450 }] },
      },
    });
    await prisma.giftPackagingOption.create({
      data: {
        key: "bag",
        name: "Gift bag",
        position: 0,
        prices: { create: [{ currencyCode: "USD", amountMinor: 300 }] },
      },
    });
  });

  const read = async (cookie: string): Promise<CartAnswer> => {
    const res = await app.inject({ method: "GET", url: "/cart", headers: { cookie } });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    return (res.json() as { cart: CartAnswer }).cart;
  };
  const gift = (cookie: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/cart/gift", headers: { cookie }, payload });
  const body = {
    shippingMethodId: "",
    address: ADDRESS,
    email: "buyer@example.com",
  };

  it("S1 200 — 🔴 a euro basket is offered the option priced in euros, and no other", async () => {
    const { cookie } = await guestCartWith(app, "vase", 10_000);
    const cart = await read(cookie);
    expect(cart.giftPackagingOptions).toEqual([
      { key: "box", name: "Gift box", image: null, priceMinor: 450 },
    ]);
    expect(cart.giftPackagingOption).toBeNull();
    expect(cart.money.chargesMinor).toBe(0);

    const imageAssetId = await aPictureIn(ROOT_ORGANIZATION_ID);
    await prisma.giftPackagingOption.updateMany({
      where: { key: "box" },
      data: { imageAssetId },
    });
    expect((await read(cookie)).giftPackagingOptions[0]!.image).toEqual(
      pictureAnswer(imageAssetId),
    );
    const shown = (await read(cookie)).giftPackagingOptions[0]!.image as { url: string };
    expect(shown.url, "an address of its own, as a line's picture is").toMatch(/^https?:/);
  });

  it("S2 200 / 422 — 🔴 choosing the box charges it; one not offered in euros is refused; null takes it off", async () => {
    const { cookie } = await guestCartWith(app, "vase", 10_000);
    const chosen = await gift(cookie, { giftPackagingKey: "box" });
    expect(chosen.statusCode, chosen.body.slice(0, 300)).toBe(200);
    const cart = (chosen.json() as { cart: CartAnswer }).cart;
    expect(cart).toMatchObject({
      giftPackaging: true,
      giftPackagingOption: { key: "box", name: "Gift box", priceMinor: 450 },
    });
    expect(cart.money.chargesMinor).toBe(450);
    expect(cart.money.totalMinor).toBe(cart.money.subtotalMinor + 450);
    const row = await prisma.cartGiftPackaging.findFirstOrThrow({ include: { option: true } });
    expect(row.option.key).toBe("box");

    expectFieldValidationError(await gift(cookie, { giftPackagingKey: "bag" }), "giftPackagingKey");
    // The refusal left the choice as it was.
    expect((await read(cookie)).giftPackagingOption?.key).toBe("box");

    const off = await gift(cookie, { giftPackagingKey: null });
    expect(off.statusCode).toBe(200);
    expect((off.json() as { cart: CartAnswer }).cart).toMatchObject({
      giftPackaging: false,
      giftPackagingOption: null,
      money: { chargesMinor: 0 },
    });
    expect(await prisma.cartGiftPackaging.count()).toBe(0);
  });

  it("S3 201 — 🔴 the preview and the order charge what the basket charged, with a code and tax on top", async () => {
    await setSaleRule({ tax_behavior: "EXCLUSIVE", tax_origin_country: "IT" });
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
        name: "VAT 22%",
        components: [{ key: "vat", label: "VAT", percent: 22 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    await makeCoupon({
      data: { code: "TEN", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
    });
    const { cookie } = await guestCartWith(app, "vase", 10_000);
    expect((await gift(cookie, { giftPackagingKey: "box" })).statusCode).toBe(200);
    const coupon = await app.inject({
      method: "POST",
      url: "/cart/coupon",
      headers: { cookie },
      payload: { code: "TEN" },
    });
    expect(coupon.statusCode, coupon.body.slice(0, 300)).toBe(200);
    const cart = await read(cookie);
    expect(cart.money.chargesMinor).toBe(450);

    const preview = await app.inject({
      method: "POST",
      url: "/checkout/preview",
      headers: { cookie },
      remoteAddress: `198.51.100.${++ip}`,
      payload: { ...body, shippingMethodId: expressId },
    });
    expect(preview.statusCode, preview.body.slice(0, 300)).toBe(200);
    const priced = preview.json() as {
      money: {
        subtotalMinor: number;
        giftPackagingMinor: number;
        shippingMinor: number;
        taxMinor: number;
        totalMinor: number;
      };
      expectedTotalMinor: number;
    };
    // The packaging is a line of the order: inside its subtotal, and said apart.
    expect(priced.money.giftPackagingMinor).toBe(450);
    expect(priced.money.subtotalMinor).toBe(cart.money.subtotalMinor + 450);
    // Delivery to Italy is free here, so the basket's sum is the order's: the
    // box is taxed in the basket as it is on the order, and discounted alike.
    expect(priced.money.shippingMinor).toBe(0);
    expect(cart.money.tax?.totalMinor).toBe(priced.money.taxMinor);
    expect(cart.money.totalMinor).toBe(priced.money.totalMinor);

    const placed = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      remoteAddress: `198.51.100.${++ip}`,
      payload: {
        ...body,
        shippingMethodId: expressId,
        consentAccepted: true,
        expectedTotalMinor: priced.expectedTotalMinor,
      },
    });
    expect(placed.statusCode, placed.body.slice(0, 300)).toBe(201);
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: placed.json().order.id },
      include: { lines: true },
    });
    expect(order.totalCents).toBe(priced.money.totalMinor);
    expect(order.subtotalCents).toBe(priced.money.subtotalMinor);
    const wrap = order.lines.find((line) => line.origin === "gift_packaging");
    expect(wrap).toMatchObject({
      title: "Gift box",
      reference: "box",
      unitPriceCents: 450,
      quantity: 1,
      productEntryId: null,
      // Its own kind, which the desk and an edit read: never weighed or shipped.
      kind: "GIFT_PACKAGING",
    });
    // Unpaid, the order leaves the basket as it was, choice included: it is
    // taken out on payment (`test/integration/basket-lines.test.ts`, F-130).
    expect(await prisma.cartGiftPackaging.count()).toBe(1);
    // Taxed as the goods are, and the lines still sum to the order.
    expect(wrap!.taxCents).toBeGreaterThan(0);
    const linesGross = order.lines.reduce(
      (sum, line) => sum + (line.netCents ?? 0) + (line.taxCents ?? 0),
      0,
    );
    expect(linesGross).toBeLessThanOrEqual(order.totalCents);
  });

  it("S4 200 — 🔴 a chosen option the shop switched off is taken off on the next read, and said", async () => {
    const { cookie } = await guestCartWith(app, "vase", 10_000);
    expect((await gift(cookie, { giftPackagingKey: "box" })).statusCode).toBe(200);
    await prisma.giftPackagingOption.updateMany({
      where: { key: "box" },
      data: { isActive: false },
    });

    const cart = await read(cookie);
    expect(cart.giftPackagingDropped?.reason).toBeTruthy();
    expect(cart).toMatchObject({
      giftPackaging: false,
      giftPackagingOption: null,
      giftPackagingOptions: [],
      money: { chargesMinor: 0 },
    });
    expect(await prisma.cartGiftPackaging.count()).toBe(0);
    // Told once: the next read has nothing to drop.
    expect((await read(cookie)).giftPackagingDropped).toBeNull();
  });

  it("S5 200 — `giftPackaging: true` alone takes the first option offered; with none offered it is free, as before", async () => {
    const { cookie } = await guestCartWith(app, "vase", 10_000);
    const on = await gift(cookie, { giftPackaging: true });
    expect((on.json() as { cart: CartAnswer }).cart).toMatchObject({
      giftPackaging: true,
      giftPackagingOption: { key: "box", priceMinor: 450 },
      money: { chargesMinor: 450 },
    });

    await prisma.giftPackagingOption.deleteMany({});
    expect(await read(cookie)).toMatchObject({
      giftPackaging: true,
      giftPackagingOption: null,
      giftPackagingDropped: null,
      money: { chargesMinor: 0 },
    });
  });

  it("S6 200 — 🔴 the shop deletes the chosen box: the basket is not charged for the other option", async () => {
    await prisma.giftPackagingOption.create({
      data: {
        key: "ribbon",
        name: "Ribbon",
        position: 2,
        prices: { create: [{ currencyCode: "EUR", amountMinor: 200 }] },
      },
    });
    const { cookie } = await guestCartWith(app, "vase", 10_000);
    expect((await gift(cookie, { giftPackagingKey: "box" })).statusCode).toBe(200);
    const operator = await asAdmin(app, ["shipping:manage"]);
    const box = await prisma.giftPackagingOption.findFirstOrThrow({ where: { key: "box" } });
    const removed = await app.inject({
      method: "DELETE",
      url: `/admin/gift-packaging/${box.id}`,
      headers: { cookie: operator.cookie },
    });
    expect(removed.statusCode, removed.body.slice(0, 300)).toBe(200);

    // Not the ribbon, which `giftPackaging: true` with no choice would take.
    expect(await read(cookie)).toMatchObject({
      giftPackaging: false,
      giftPackagingOption: null,
      money: { chargesMinor: 0 },
    });
  });

  it("S7 200 — the box neither ships nor counts toward free delivery: the quote and the order agree", async () => {
    await prisma.shippingMethod.update({
      where: { id: expressId },
      data: {
        rules: [
          { type: "per_item", config: { amountMinor: 500 } },
          { type: "free_over_threshold", config: { thresholdMinor: 20_000 } },
        ],
      },
    });
    // 198.00 of goods and a 4.50 box: over 200.00 only if the box counted.
    const { cookie } = await guestCartWith(app, "vase", 19_800);
    expect((await gift(cookie, { giftPackagingKey: "box" })).statusCode).toBe(200);
    const quote = await app.inject({
      method: "GET",
      url: "/cart/shipping-quote?country=IT",
      headers: { cookie },
    });
    expect(quote.statusCode, quote.body.slice(0, 300)).toBe(200);
    const offer = (
      quote.json() as {
        offers: {
          methodId: string;
          amountMinor: number;
          freeShipping?: { remainingMinor: number };
        }[];
      }
    ).offers.find((o) => o.methodId === expressId)!;
    // One piece at 5.00, and 2.00 short of the threshold: the box is neither.
    expect(offer).toMatchObject({ amountMinor: 500, freeShipping: { remainingMinor: 200 } });

    const placed = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      remoteAddress: `198.51.100.${++ip}`,
      payload: { ...body, shippingMethodId: expressId, consentAccepted: true },
    });
    expect(placed.statusCode, placed.body.slice(0, 300)).toBe(201);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: placed.json().order.id } });
    expect(order.shippingCents).toBe(500);
  });

  it("S8 200 — a guest's choice comes along on sign-in when the account had none", async () => {
    const { cookie: guest } = await guestCartWith(app, "vase", 10_000);
    expect((await gift(guest, { giftPackagingKey: "box" })).statusCode).toBe(200);
    const user = await prisma.user.create({ data: { email: "wrapped@example.test" } });
    const auth = `access_token=${app.jwt.sign({ userId: user.id })}`;

    const merged = await read(`${auth}; ${guest}`);
    expect(merged).toMatchObject({
      giftPackaging: true,
      giftPackagingOption: { key: "box", priceMinor: 450 },
    });
    const accountCart = await prisma.cart.findFirstOrThrow({
      where: { userId: user.id },
      include: { giftPackagingChoice: true },
    });
    expect(accountCart.giftPackagingChoice).toHaveLength(1);
  });

  it("S9 201 — 🔴 a free wrapping is a line at 0 on the order, and the invoice, a refund and a recomposition take it", async () => {
    await prisma.giftPackagingOption.create({
      data: {
        key: "ribbon",
        name: "Ribbon",
        position: 2,
        prices: { create: [{ currencyCode: "EUR", amountMinor: 0 }] },
      },
    });
    // Tax and a code, so every step below has a figure to spread over the lines.
    await setSaleRule({ tax_behavior: "EXCLUSIVE", tax_origin_country: "IT" });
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
        name: "VAT 22%",
        components: [{ key: "vat", label: "VAT", percent: 22 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    await makeCoupon({
      data: { code: "TEN", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
    });
    const { cookie } = await guestCartWith(app, "vase", 10_000);
    expect((await gift(cookie, { giftPackagingKey: "ribbon" })).statusCode).toBe(200);
    const coupon = await app.inject({
      method: "POST",
      url: "/cart/coupon",
      headers: { cookie },
      payload: { code: "TEN" },
    });
    expect(coupon.statusCode, coupon.body.slice(0, 300)).toBe(200);
    const placed = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      remoteAddress: `198.51.100.${++ip}`,
      payload: { ...body, shippingMethodId: expressId, consentAccepted: true },
    });
    expect(placed.statusCode, placed.body.slice(0, 300)).toBe(201);
    const orderId = (placed.json() as { order: { id: string } }).order.id;
    const lines = await prisma.orderLine.findMany({ where: { orderId } });
    // Which wrapping the customer chose, though it cost nothing: the shop wraps by it.
    expect(lines.find((line) => line.origin === "gift_packaging")).toMatchObject({
      title: "Ribbon",
      reference: "ribbon",
      unitPriceCents: 0,
      quantity: 1,
      netCents: 0,
      taxCents: 0,
      kind: "GIFT_PACKAGING",
    });
    const before = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    // The code and the tax fell on the vase alone.
    expect(before.discountCents).toBeGreaterThan(0);
    expect(before.vatCents).toBeGreaterThan(0);

    // The desk's recomposition reads the line and moves no figure.
    await prisma.$transaction(async (tx) => {
      const locked = await lockPlacedOrder(tx, orderId);
      await rewriteOrderMoney(tx, locked!);
    });
    const recomposed = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { lines: true },
    });
    expect(recomposed.totalCents).toBe(before.totalCents);
    expect(recomposed.subtotalCents).toBe(before.subtotalCents);
    expect(recomposed.discountCents).toBe(before.discountCents);
    expect(recomposed.vatCents).toBe(before.vatCents);
    expect(recomposed.lines.find((line) => line.origin === "gift_packaging")).toMatchObject({
      netCents: 0,
      taxCents: 0,
    });

    // Paid, the invoice prints the line at 0, and a refund of everything credits the order's total.
    await prisma.order.update({
      where: { id: orderId },
      data: { paymentStatus: "PAID", paidAt: new Date(), paymentIntentId: "pi_ribbon" },
    });
    await seedSellerIdentity();
    const paid = await findOrderById(orderId);
    const invoice = (await prisma.$transaction((tx) => issueInvoiceForOrder(tx, paid!)))!;
    const printed = await prisma.legalDocumentLine.findMany({
      where: { documentId: invoice.id },
      orderBy: { sortOrder: "asc" },
    });
    expect(printed).toHaveLength(2);
    expect(printed.find((line) => line.reference === "ribbon")).toMatchObject({
      title: "Ribbon",
      unitPriceMinor: 0,
      grossMinor: 0,
    });
    const credit = (
      selection: Parameters<typeof issueCreditNote>[1]["selection"],
      refundReference: string,
    ) =>
      prisma.$transaction((tx) =>
        issueCreditNote(tx, { invoiceId: invoice.id, selection, refundReference }),
      );
    // A credit of the wrapping alone has nothing to take back: refused, nothing issued.
    await expect(
      credit(
        { by: "lines", lines: [{ lineId: printed.find((l) => l.reference === "ribbon")!.id }] },
        "r0",
      ),
    ).rejects.toMatchObject({ messageKey: "invoice.nothing_left_to_credit" });
    // A part, then the rest: spread over the lines, the two sum to the order's total.
    const part = await credit({ by: "amount", grossMinor: 3_000 }, "r1");
    const rest = await credit({ by: "remainder" }, "r2");
    expect(part.grossMinor).toBe(3_000);
    expect(part.grossMinor + rest.grossMinor).toBe(before.totalCents);
    const credited = await prisma.legalDocumentLine.findMany({
      where: { document: { kind: "CREDIT_NOTE", reversesDocumentId: invoice.id } },
    });
    expect(credited.every((line) => line.reference !== "ribbon")).toBe(true);
  });
});
