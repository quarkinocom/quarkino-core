import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const mockStripe = vi.hoisted(() => ({
  refundPaymentIntent: vi.fn().mockResolvedValue({ id: "re_1" }),
}));
vi.mock("../../src/lib/stripe/stripe.js", () => mockStripe);

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { buildApp } = await import("../../src/app.js");
const { createOrderFromCart } = await import("../../src/services/checkout/checkout.service.js");
const { buildCartView } = await import("../../src/services/cart/cart.service.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { grantDownloadsForOrder, revokeDownloadsForOrder } =
  await import("../../src/services/order/order-downloads.service.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");

/**
 * Digital sales readiness (M29 T29.15).
 *
 * The point of the task is that a shop can start selling files without a
 * re-architecture: the KIND drives shipping, stock and place of supply, and a
 * paid order issues download grants through the workflow's effect registry.
 * These cases are the ones a storefront will actually hit.
 */
describe("digital sales (T29.15)", () => {
  let app: FastifyInstance;
  let typeId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  /** Italy at 22%, so the money below is a real figure and not a placeholder. */
  async function seedItalianVat() {
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "\u20ac", minorUnit: 2, isDefault: true },
    });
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
        name: "IT 22%",
        components: [{ key: "vat", label: "VAT", percent: 22 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    await bustCurrencyCache();
  }

  let seq = 0;

  async function makeEntry(kind: string, over: Record<string, unknown> = {}) {
    seq += 1;
    return prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: `Item ${seq}`,
        slug: `item-${seq}`,
        status: "PUBLISHED",
        data: {
          price_cents: 100000,
          availability: "in_stock",
          product_kind: kind,
          ...over,
        },
      },
    });
  }

  async function makeCart(entryIds: string[], userId: string | null = null) {
    const cart = await prisma.cart.create({
      data: {
        token: `tok-${++seq}`,
        userId,
        lines: {
          create: entryIds.map((id) => ({ productEntryId: id, unitPriceCents: 100000 })),
        },
      },
      include: { lines: true, coupons: true },
    });
    return cart;
  }

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedItalianVat();
    vi.clearAllMocks();
    const type = await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    typeId = type.id;
    // Guest checkout on, so these cases exercise the DIGITAL rules rather than
    // the sign-in wall; AC6 turns its own requirement back on.
    await prisma.setting.create({
      data: {
        key: "checkout_guest_enabled",
        group: "commerce",
        label: "guest",
        type: "BOOLEAN",
        value: true,
      },
    });
    await bustSaleRules();
  });

  const CONSENT = { consentAccepted: true, email: "buyer@x.com" } as const;
  const ADDRESS = {
    address1: "Via Roma 1",
    city: "Milan",
    zip: "20121",
    countryCode: "IT",
  };

  // Guests may buy files in most of these cases; the account requirement is
  // its own test, so it is switched off by default here.
  async function allowGuestDownloads() {
    await prisma.contentType.update({
      where: { key: "product" },
      data: { config: { sale: { enabled: true, values: { require_account: false } } } },
    });
    await bustSaleRules();
  }

  describe("AC1 — an all-digital order needs no address and no courier", () => {
    it("checks out with neither, and charges no shipping", async () => {
      await allowGuestDownloads();
      const file = await makeEntry("DIGITAL");
      const cart = await makeCart([file.id]);

      const order = await createOrderFromCart(cart, { ...CONSENT }, null);

      expect(order.shippingCents).toBe(0);
      expect(order.shipTo).toBeNull();
      expect(order.deliveryType).toBe("DIGITAL");
      expect(order.shippingMethodTitle).toBeNull();
      expect(order.lines[0]?.kind).toBe("DIGITAL");
    });

    it("the cart says so before checkout ever runs", async () => {
      const file = await makeEntry("DIGITAL");
      const cart = await makeCart([file.id]);
      const view = await buildCartView(cart);
      expect(view.requiresShipping).toBe(false);
      expect(view.lines[0]?.kind).toBe("DIGITAL");
    });

    it("a SERVICE line ships no more than a file does", async () => {
      await allowGuestDownloads();
      const consult = await makeEntry("SERVICE");
      const cart = await makeCart([consult.id]);
      const view = await buildCartView(cart);
      expect(view.requiresShipping).toBe(false);

      const order = await createOrderFromCart(cart, { ...CONSENT }, null);
      expect(order.shippingCents).toBe(0);
      expect(order.lines[0]?.kind).toBe("SERVICE");
    });
  });

  describe("AC2 — a MIXED basket still ships, for its physical lines only", () => {
    it("requires a method and charges the fee once", async () => {
      await allowGuestDownloads();
      const bag = await makeEntry("PHYSICAL");
      const file = await makeEntry("DIGITAL");
      const cart = await makeCart([bag.id, file.id]);

      const view = await buildCartView(cart);
      expect(view.requiresShipping).toBe(true);

      // Omitting the method is refused the moment anything physical is present.
      await expect(createOrderFromCart(cart, { ...CONSENT }, null)).rejects.toMatchObject({
        statusCode: 400,
        messageKey: "checkout.shipping_option_invalid",
      });

      const zone = await prisma.shippingZone.create({
        data: { name: "Italy", countryCodes: ["IT"] },
      });
      const method = await prisma.shippingMethod.create({
        data: { title: "Courier", deliveryType: "HOME_DELIVERY" },
      });
      await prisma.shippingRate.create({
        data: { methodId: method.id, zoneId: zone.id, amountMinor: 3000 },
      });

      const order = await createOrderFromCart(
        cart,
        { ...CONSENT, shippingMethodId: method.id, address: ADDRESS },
        null,
      );
      expect(order.shippingCents).toBe(3000);
      expect(order.deliveryType).toBe("HOME_DELIVERY");
      expect(order.lines.map((l) => l.kind).sort()).toEqual(["DIGITAL", "PHYSICAL"]);
    });
  });

  describe("AC6 — require_account keeps files away from guests", () => {
    it("refuses a guest, and lets a signed-in buyer through", async () => {
      // The panel default is `true`, so nothing needs configuring to refuse.
      const file = await makeEntry("DIGITAL");
      const guestCart = await makeCart([file.id]);
      await expect(createOrderFromCart(guestCart, { ...CONSENT }, null)).rejects.toMatchObject({
        statusCode: 400,
        messageKey: "checkout.digital_requires_account",
      });

      const user = await prisma.user.create({ data: { email: "member@x.com" } });
      const memberCart = await makeCart([file.id], user.id);
      const order = await createOrderFromCart(memberCart, { ...CONSENT }, user.id);
      expect(order.userId).toBe(user.id);
    });

    it("lets a guest buy a PHYSICAL piece regardless", async () => {
      const bag = await makeEntry("PHYSICAL");
      const cart = await makeCart([bag.id]);
      const method = await prisma.shippingMethod.create({
        data: { title: "Pickup", deliveryType: "PRIVATE_PICKUP" },
      });
      const order = await createOrderFromCart(
        cart,
        { ...CONSENT, shippingMethodId: method.id },
        null,
      );
      expect(order.lines[0]?.kind).toBe("PHYSICAL");
    });
  });

  describe("AC7 — a file holds no stock", () => {
    it("is buyable while marked sold, and is never marked sold by an order", async () => {
      await allowGuestDownloads();
      // `availability` is meaningless for a file; a stray value must not empty
      // the basket or block the sale.
      const file = await makeEntry("DIGITAL", { availability: "sold" });
      const cart = await makeCart([file.id]);

      const view = await buildCartView(cart);
      expect(view.lines).toHaveLength(1);
      expect(view.removed).toEqual([]);

      const order = await createOrderFromCart(cart, { ...CONSENT }, null);
      await transitionOrder(order.id, "paid", { kind: "system", reason: "test" });

      // The entry's availability is untouched — no reservation, no sale.
      const after = await prisma.entry.findUniqueOrThrow({ where: { id: file.id } });
      expect((after.data as { availability?: string }).availability).toBe("sold");
    });

    it("a physical piece in the same order IS marked sold", async () => {
      await allowGuestDownloads();
      const bag = await makeEntry("PHYSICAL");
      const file = await makeEntry("DIGITAL");
      const cart = await makeCart([bag.id, file.id]);
      const method = await prisma.shippingMethod.create({
        data: { title: "Pickup", deliveryType: "PRIVATE_PICKUP" },
      });
      const order = await createOrderFromCart(
        cart,
        { ...CONSENT, shippingMethodId: method.id },
        null,
      );
      await transitionOrder(order.id, "paid", { kind: "system", reason: "test" });

      const soldBag = await prisma.entry.findUniqueOrThrow({ where: { id: bag.id } });
      expect((soldBag.data as { availability?: string }).availability).toBe("sold");
    });
  });

  describe("AC4/AC5 — grants are issued once and revoked when the sale is undone", () => {
    async function paidDigitalOrder() {
      await allowGuestDownloads();
      const asset = await prisma.asset.create({
        data: {
          kind: "RAW",
          storageKey: `k-${++seq}`,
          checksum: `c-${seq}`,
          mimeType: "application/pdf",
          sizeBytes: 10,
          originalName: "guide.pdf",
        },
      });
      await prisma.contentTypeField.deleteMany({ where: { contentTypeId: typeId } });
      const fieldDef = await prisma.contentFieldDefinition.create({
        data: { key: `files-${seq}`, label: "Files", type: "ALBUM" },
      });
      await prisma.contentTypeField.create({
        data: { contentTypeId: typeId, fieldId: fieldDef.id, sortOrder: 0 },
      });

      const file = await makeEntry("DIGITAL", { [fieldDef.key]: [{ assetId: asset.id }] });
      const cart = await makeCart([file.id]);
      const order = await createOrderFromCart(cart, { ...CONSENT }, null);
      await transitionOrder(order.id, "paid", { kind: "system", reason: "test" });
      return order;
    }

    it("issues exactly one grant per file, however many times it runs (AC4)", async () => {
      const order = await paidDigitalOrder();

      const first = await prisma.downloadGrant.findMany({ where: { orderId: order.id } });
      expect(first).toHaveLength(1);
      expect(first[0]).toMatchObject({ maxUses: 5, usedCount: 0, revokedAt: null });
      // F-186: the grant names the file it was issued for, so a reorder of the album cannot redirect it.
      expect(first[0]!.assetId).toBe((await prisma.asset.findFirstOrThrow()).id);
      // The window comes from the panel default of 720 hours.
      expect(first[0]!.expiresAt.getTime()).toBeGreaterThan(Date.now());

      // A retried webhook re-runs the effect; the unique index absorbs it.
      const again = await grantDownloadsForOrder(order.id);
      expect(again).toEqual([]);
      expect(await prisma.downloadGrant.count({ where: { orderId: order.id } })).toBe(1);
    });

    it("🔒 stores only the token's HASH, never the token", async () => {
      const order = await paidDigitalOrder();
      const grant = await prisma.downloadGrant.findFirstOrThrow({ where: { orderId: order.id } });
      // 64 hex characters = sha256, and nothing that could be replayed.
      expect(grant.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it("revokes outstanding grants when the order is refunded (AC5)", async () => {
      const order = await paidDigitalOrder();
      await prisma.order.update({
        where: { id: order.id },
        data: { paymentStatus: "PAID", paymentIntentId: `pi_${seq}` },
      });

      await transitionOrder(order.id, "refunded", { kind: "system", reason: "test" });

      const grants = await prisma.downloadGrant.findMany({ where: { orderId: order.id } });
      expect(grants).toHaveLength(1);
      expect(grants[0]!.revokedAt).not.toBeNull();
      // The reason is persisted, so an auditor can see WHAT killed the grant.
      expect(grants[0]!.revokeReason).toBe("state:refunded");
    });

    it("keeps the FIRST reason when revoked twice", async () => {
      const order = await paidDigitalOrder();
      await revokeDownloadsForOrder(order.id, "state:cancelled");
      const revoked = await revokeDownloadsForOrder(order.id, "state:refunded");
      expect(revoked).toBe(0);
      const grant = await prisma.downloadGrant.findFirstOrThrow({ where: { orderId: order.id } });
      expect(grant.revokeReason).toBe("state:cancelled");
    });

    it("a digital entry with no album is logged, not fatal", async () => {
      // Misconfiguration must not strand a paid order.
      await allowGuestDownloads();
      const file = await makeEntry("DIGITAL");
      const cart = await makeCart([file.id]);
      const order = await createOrderFromCart(cart, { ...CONSENT }, null);
      await expect(
        transitionOrder(order.id, "paid", { kind: "system", reason: "test" }),
      ).resolves.toMatchObject({ order: { stateKey: "paid" } });
      expect(await prisma.downloadGrant.count({ where: { orderId: order.id } })).toBe(0);
    });

    it("a PHYSICAL order issues no grants at all", async () => {
      const bag = await makeEntry("PHYSICAL");
      const cart = await makeCart([bag.id]);
      const method = await prisma.shippingMethod.create({
        data: { title: "Pickup", deliveryType: "PRIVATE_PICKUP" },
      });
      const order = await createOrderFromCart(
        cart,
        { ...CONSENT, shippingMethodId: method.id },
        null,
      );
      await transitionOrder(order.id, "paid", { kind: "system", reason: "test" });
      expect(await prisma.downloadGrant.count({ where: { orderId: order.id } })).toBe(0);
    });
  });

  describe("AC8/AC9 — what the API says about a digital order", () => {
    it("🔒 never exposes a grant through the order API", async () => {
      await allowGuestDownloads();
      const user = await prisma.user.create({ data: { email: "member2@x.com" } });
      const file = await makeEntry("DIGITAL");
      const cart = await makeCart([file.id], user.id);
      const order = await createOrderFromCart(cart, { ...CONSENT }, user.id);

      const res = await app.inject({
        method: "GET",
        url: `/me/orders/${order.id}`,
        headers: { cookie: `access_token=${app.jwt.sign({ userId: user.id })}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(JSON.stringify(body)).not.toContain("tokenHash");
      expect(JSON.stringify(body)).not.toContain("downloadGrants");
    });

    it("labels the line's kind and shows no courier or tracking (AC9)", async () => {
      await allowGuestDownloads();
      const user = await prisma.user.create({ data: { email: "member3@x.com" } });
      const file = await makeEntry("DIGITAL");
      const cart = await makeCart([file.id], user.id);
      const order = await createOrderFromCart(cart, { ...CONSENT }, user.id);

      const res = await app.inject({
        method: "GET",
        url: `/me/orders/${order.id}`,
        headers: { cookie: `access_token=${app.jwt.sign({ userId: user.id })}` },
      });
      const { order: dto } = res.json();
      expect(dto.lines[0].kind).toBe("DIGITAL");
      // The four things a parcel would have, and a download has not.
      expect(dto.deliveryType).toBe("DIGITAL");
      expect(dto.shippingMethodTitle).toBeNull();
      expect(dto.trackingCode).toBeNull();
      expect(dto.shipTo).toBeNull();
    });
  });
});
