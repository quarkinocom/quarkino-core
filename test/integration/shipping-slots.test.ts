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
const { resolveShippingOffers } = await import("../../src/services/shipping/shipping.service.js");
const { deleteShippingMethod, deleteShippingSlot } =
  await import("../../src/services/shipping/shipping-admin.service.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { composeSelection } = await import("../../src/modules/locales-unit.js");
const { selectModules } = await import("../../src/modules/selection.js");

/**
 * Delivery windows, slots & per-method checkout fields (M29 T29.22). The calendar
 * itself is unit-tested against a frozen clock in windows.test.ts; here we prove
 * the booking is atomic, bound to its order, released on cancel, and that a
 * per-method form is enforced and snapshotted.
 */
describe("delivery slots (T29.22)", () => {
  let app: FastifyInstance;
  let typeId: string;
  let seq = 0;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  async function seedVat() {
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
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

  async function makePhysical() {
    seq += 1;
    return prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: `Bag ${seq}`,
        slug: `bag-${seq}`,
        status: "PUBLISHED",
        data: { price_cents: 100000, availability: "in_stock", product_kind: "PHYSICAL" },
      },
    });
  }

  async function makeCart(entryId: string) {
    return prisma.cart.create({
      data: {
        token: `tok-${++seq}`,
        lines: { create: [{ productEntryId: entryId, unitPriceCents: 100000 }] },
      },
      include: { lines: true, coupons: true },
    });
  }

  /** An IT-serving home method that books a delivery slot, with one slot. */
  async function makeSlotMethod(
    opts: { capacity: number; requiresSlot?: boolean } = { capacity: 1 },
  ) {
    const zone = await prisma.shippingZone.create({
      data: { name: "Italy", countryCodes: ["IT"], regionCodes: [], postcodePatterns: [] },
    });
    const method = await prisma.shippingMethod.create({
      data: {
        key: `courier-${++seq}`,
        title: "Booked courier",
        deliveryType: "HOME_DELIVERY",
        requiresAddress: true,
        requiresSlot: opts.requiresSlot ?? true,
        chargesRate: true,
      },
    });
    await prisma.shippingRate.create({
      data: { methodId: method.id, zoneId: zone.id, amountMinor: 1500, currencyCode: "EUR" },
    });
    await prisma.shippingWindowConfig.create({
      data: {
        methodId: method.id,
        leadDays: 0,
        maxAdvanceDays: 14,
        closedWeekdays: [],
        holidays: [],
        timezone: "UTC",
      },
    });
    const slot = await prisma.shippingSlot.create({
      data: {
        methodId: method.id,
        label: "Morning",
        startTime: "09:00",
        endTime: "12:00",
        capacity: opts.capacity,
      },
    });
    return { method, slot };
  }

  const CONSENT = { consentAccepted: true, email: "buyer@x.com" } as const;
  const ADDRESS = { address1: "Via Roma 1", city: "Milan", zip: "20121", countryCode: "IT" };
  // leadDays 0 in UTC ⇒ today is bookable.
  const today = () => new Date().toISOString().slice(0, 10);

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedVat();
    vi.clearAllMocks();
    const type = await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    typeId = type.id;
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

  describe("the offer carries its bookable calendar (AC1/AC6)", () => {
    it("a slot method offers dates + slots + remaining capacity", async () => {
      const { method, slot } = await makeSlotMethod({ capacity: 50 });
      const { offers } = await resolveShippingOffers({ countryCode: "IT" });
      const offer = offers.find((o) => o.methodId === method.id);
      expect(offer?.requiresSlot).toBe(true);
      expect(offer?.window).not.toBeNull();
      expect(offer?.window?.dates.length).toBeGreaterThan(0);
      expect(offer?.window?.slots.map((s) => s.id)).toContain(slot.id);
      // Remaining seats for today == full capacity, nothing booked yet.
      expect(offer?.window?.remaining[today()]?.[slot.id]).toBe(50);
    });

    it("a method with no window config carries no calendar (AC6)", async () => {
      // Same method shape but no ShippingWindowConfig row and requiresSlot off.
      const zone = await prisma.shippingZone.create({
        data: { name: "Italy", countryCodes: ["IT"], regionCodes: [], postcodePatterns: [] },
      });
      const method = await prisma.shippingMethod.create({
        data: { key: `plain-${++seq}`, title: "Plain", requiresSlot: false },
      });
      await prisma.shippingRate.create({
        data: { methodId: method.id, zoneId: zone.id, amountMinor: 1500 },
      });
      const { offers } = await resolveShippingOffers({ countryCode: "IT" });
      const offer = offers.find((o) => o.methodId === method.id);
      expect(offer?.window).toBeNull();

      // And it checks out with no slot and no error.
      const cart = await makeCart((await makePhysical()).id);
      const order = await createOrderFromCart(
        cart,
        { ...CONSENT, address: ADDRESS, shippingMethodId: method.id },
        null,
      );
      expect(order.stateKey).toBe("pending_payment");
      expect(await prisma.slotBooking.count({ where: { orderId: order.id } })).toBe(0);
    });
  });

  describe("booking is atomic and bound to its order (AC3/AC4/AC8)", () => {
    it("books a seat and binds it to the order", async () => {
      const { method, slot } = await makeSlotMethod({ capacity: 1 });
      const cart = await makeCart((await makePhysical()).id);
      const order = await createOrderFromCart(
        cart,
        {
          ...CONSENT,
          address: ADDRESS,
          shippingMethodId: method.id,
          deliverySlotId: slot.id,
          deliveryDate: today(),
        },
        null,
      );
      const booking = await prisma.slotBooking.findUnique({ where: { orderId: order.id } });
      expect(booking).toMatchObject({ slotId: slot.id, slotDate: today(), status: "BOOKED" });
    });

    it("AC3 — a full slot is refused with a conflict, not a 500", async () => {
      const { method, slot } = await makeSlotMethod({ capacity: 1 });
      const cart1 = await makeCart((await makePhysical()).id);
      await createOrderFromCart(
        cart1,
        {
          ...CONSENT,
          address: ADDRESS,
          shippingMethodId: method.id,
          deliverySlotId: slot.id,
          deliveryDate: today(),
        },
        null,
      );
      // A second, independent order for the same seat.
      const cart2 = await makeCart((await makePhysical()).id);
      await expect(
        createOrderFromCart(
          cart2,
          {
            ...CONSENT,
            address: ADDRESS,
            shippingMethodId: method.id,
            deliverySlotId: slot.id,
            deliveryDate: today(),
          },
          null,
        ),
      ).rejects.toMatchObject({ statusCode: 409 });
      // The refused order left no row behind — it rolled back with the booking.
      expect(await prisma.order.count()).toBe(1);
      expect(await prisma.slotBooking.count({ where: { status: "BOOKED" } })).toBe(1);
    });

    it("AC4 — two concurrent checkouts for the last seat: exactly one wins", async () => {
      const { method, slot } = await makeSlotMethod({ capacity: 1 });
      const cartA = await makeCart((await makePhysical()).id);
      const cartB = await makeCart((await makePhysical()).id);
      const book = (cart: typeof cartA) =>
        createOrderFromCart(
          cart,
          {
            ...CONSENT,
            address: ADDRESS,
            shippingMethodId: method.id,
            deliverySlotId: slot.id,
            deliveryDate: today(),
          },
          null,
        );
      const results = await Promise.allSettled([book(cartA), book(cartB)]);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(await prisma.slotBooking.count({ where: { slotId: slot.id, status: "BOOKED" } })).toBe(
        1,
      );
    });
  });

  describe("release on cancel (AC5)", () => {
    it("cancelling an order frees its seat and the slot books again", async () => {
      const { method, slot } = await makeSlotMethod({ capacity: 1 });
      const cart1 = await makeCart((await makePhysical()).id);
      const order = await createOrderFromCart(
        cart1,
        {
          ...CONSENT,
          address: ADDRESS,
          shippingMethodId: method.id,
          deliverySlotId: slot.id,
          deliveryDate: today(),
        },
        null,
      );

      // Full — a second booking is refused.
      const cart2 = await makeCart((await makePhysical()).id);
      await expect(
        createOrderFromCart(
          cart2,
          {
            ...CONSENT,
            address: ADDRESS,
            shippingMethodId: method.id,
            deliverySlotId: slot.id,
            deliveryDate: today(),
          },
          null,
        ),
      ).rejects.toMatchObject({ statusCode: 409 });

      // Cancel the first (customer confirms) — the seat is released as a workflow effect.
      await transitionOrder(order.id, "cancelled", { kind: "customer" }, { confirm: true });
      const released = await prisma.slotBooking.findUnique({ where: { orderId: order.id } });
      expect(released?.status).toBe("RELEASED");

      // Now the freed seat books.
      const cart3 = await makeCart((await makePhysical()).id);
      const order3 = await createOrderFromCart(
        cart3,
        {
          ...CONSENT,
          address: ADDRESS,
          shippingMethodId: method.id,
          deliverySlotId: slot.id,
          deliveryDate: today(),
        },
        null,
      );
      expect(await prisma.slotBooking.findUnique({ where: { orderId: order3.id } })).toMatchObject({
        status: "BOOKED",
      });
    });
  });

  describe("per-method form (AC7)", () => {
    async function attachForm(methodId: string, required: boolean) {
      const field = await prisma.formFieldDefinition.create({
        data: { key: `door_code_${++seq}`, label: "Door code", type: "TEXT" },
      });
      const form = await prisma.form.create({
        data: {
          slug: `delivery-${seq}`,
          title: "Delivery details",
          status: "PUBLISHED",
          fields: { create: [{ fieldId: field.id, required, sortOrder: 0 }] },
        },
      });
      await prisma.shippingMethod.update({ where: { id: methodId }, data: { formId: form.id } });
      return field.key;
    }

    it("a required field is enforced (422) and, when answered, snapshotted onto the order", async () => {
      const { method, slot } = await makeSlotMethod({ capacity: 5 });
      const fieldKey = await attachForm(method.id, true);

      const base = {
        ...CONSENT,
        address: ADDRESS,
        shippingMethodId: method.id,
        deliverySlotId: slot.id,
        deliveryDate: today(),
      };

      // Missing the required answer → 422 naming the field.
      await expect(
        createOrderFromCart(await makeCart((await makePhysical()).id), base, null),
      ).rejects.toMatchObject({ statusCode: 422, fields: { [fieldKey]: expect.any(String) } });

      // Answered → stored as a frozen snapshot.
      const order = await createOrderFromCart(
        await makeCart((await makePhysical()).id),
        { ...base, deliveryFormAnswers: { [fieldKey]: "1234" } },
        null,
      );
      expect(order.deliveryFormAnswers).toEqual([
        { key: fieldKey, label: "Door code", type: "TEXT", value: "1234" },
      ]);
    });

    it("🔴 F-203: the site itself buys a method with a window and a form", async () => {
      const { method, slot } = await makeSlotMethod({ capacity: 5 });
      const fieldKey = await attachForm(method.id, true);

      // The offer says what to ask and where the questions are.
      const offers = await app.inject({ method: "GET", url: "/shipping/offers?country=IT" });
      const offer = offers
        .json()
        .offers.find((o: { methodId: string }) => o.methodId === method.id);
      const form = await app.inject({ method: "GET", url: `/forms/${offer.formSlug}` });
      expect(form.json().fields.map((field: { key: string }) => field.key)).toEqual([fieldKey]);

      const cart = await makeCart((await makePhysical()).id);
      const buy = (payload: Record<string, unknown>) =>
        app.inject({
          method: "POST",
          url: "/checkout/",
          headers: { cookie: `cart_token=${cart.token}` },
          payload: { ...CONSENT, address: ADDRESS, shippingMethodId: method.id, ...payload },
        });
      const missing = await buy({});
      expect(missing.statusCode, missing.body).toBe(422);

      const res = await buy({
        deliverySlotId: offer.window.slots[0].id,
        deliveryDate: offer.window.dates[0],
        deliveryFormAnswers: { [fieldKey]: "1234" },
      });
      expect(res.statusCode, res.body).toBe(201);
      const order = await prisma.order.findFirstOrThrow({ include: { slotBooking: true } });
      expect(order.slotBooking).toMatchObject({ slotId: slot.id });
      expect(order.deliveryFormAnswers).toMatchObject([{ key: fieldKey, value: "1234" }]);
    });

    it("🔴 the form DELETED under a live method refuses the checkout, it does not skip the question (#911)", async () => {
      /*
       * The scenario the issue is about, driven end to end: a method with a
       * required question, an order that proves the 422, the form deleted, and
       * the same order attempted again.
       *
       * It used to SUCCEED — `resolveDeliverySelection` treated a dangling form
       * as "no questions", so the door code was dropped and the order looked
       * complete. Nothing in the response, the order record or the admin DTO
       * said a required question had been skipped.
       *
       * §6.9 takes the sibling branch's answer, four blocks up in the same
       * function, which has always refused the analogous misconfiguration —
       * `requiresSlot` with no window config — on the reasoning that a
       * misconfiguration should fail loudly. A customs declaration is not less
       * load-bearing than a delivery slot.
       */
      const { method, slot } = await makeSlotMethod({ capacity: 5 });
      const fieldKey = await attachForm(method.id, true);
      const base = {
        ...CONSENT,
        address: ADDRESS,
        shippingMethodId: method.id,
        deliverySlotId: slot.id,
        deliveryDate: today(),
      };

      // It asks the question while the form exists.
      await expect(
        createOrderFromCart(await makeCart((await makePhysical()).id), base, null),
      ).rejects.toMatchObject({ statusCode: 422, fields: { [fieldKey]: expect.any(String) } });

      const stored = await prisma.shippingMethod.findUniqueOrThrow({ where: { id: method.id } });
      await prisma.formField.deleteMany({ where: { formId: stored.formId! } });
      await prisma.form.delete({ where: { id: stored.formId! } });

      // And refuses once it cannot. The ANSWERED payload is used deliberately:
      // an order that supplies the door code is the one a silent skip would
      // have accepted while throwing the answer away.
      await expect(
        createOrderFromCart(
          await makeCart((await makePhysical()).id),
          { ...base, deliveryFormAnswers: { [fieldKey]: "1234" } },
          null,
        ),
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(await prisma.order.count(), "an order was written anyway").toBe(0);
    });

    it("with engagement off, a method's stored form answers 503, and no order is written (T76.2)", async () => {
      // The reference is STORED: nobody at the checkout typed it, and the
      // instance cannot read forms with their module off. So it is the
      // instance's 503, never a 4xx (`docs/api-contract-standards.md` §1), as an
      // order line's kind answers with its module off (D76.7); the buyer can
      // choose another method.
      const { method, slot } = await makeSlotMethod({ capacity: 5 });
      const fieldKey = await attachForm(method.id, true);
      const withoutEngagement = composeSelection(selectModules(["content", "commerce"]), undefined);
      const cart = await makeCart((await makePhysical()).id);

      await expect(
        runInComposition(withoutEngagement, () =>
          createOrderFromCart(
            cart,
            {
              ...CONSENT,
              address: ADDRESS,
              shippingMethodId: method.id,
              deliverySlotId: slot.id,
              deliveryDate: today(),
              deliveryFormAnswers: { [fieldKey]: "1234" },
            },
            null,
          ),
        ),
      ).rejects.toMatchObject({
        statusCode: 503,
        code: "SERVICE_UNAVAILABLE",
        messageKey: "organization.form_store_unavailable",
      });
      expect(await prisma.order.count(), "an order was written anyway").toBe(0);
    });

    it("the two misconfigurations answer the same way, and that pairing is the point (#911 AC4)", async () => {
      // `requiresSlot` with no window config has been a loud refusal since
      // T29.22; a dangling `formId` was silent. They are asserted side by side
      // so the pair cannot drift apart again — which is exactly how they came
      // to disagree: two branches of one function, four blocks apart.
      const { method } = await makeSlotMethod({ capacity: 5 });
      await prisma.shippingWindowConfig.deleteMany({ where: { methodId: method.id } });
      await prisma.shippingMethod.update({
        where: { id: method.id },
        data: { formId: "form-that-never-existed" },
      });

      await expect(
        createOrderFromCart(
          await makeCart((await makePhysical()).id),
          { ...CONSENT, address: ADDRESS, shippingMethodId: method.id },
          null,
        ),
      ).rejects.toMatchObject({ statusCode: 400 });
    });

    it("a form belonging to a COMPANY is refused at checkout too (#1093)", async () => {
      // 🔴 The third state of the same reference, and it used to be the silent
      // one: `Form` is organisation-scoped and a shipping method is not, so a
      // method could name another company's form and checkout would read it
      // unscoped, serve that company's questions to this shop's customer, and
      // store their answers on this shop's order.
      //
      // Since #1093 all three surfaces share one predicate, so this behaves
      // exactly like the dangling reference above — which, from the instance's
      // side, is what it is: a form it may not read. Asserted here rather than
      // only at the write, because a row already in this state is the whole
      // reason the read had to move too.
      const other = await prisma.organization.create({
        data: { key: `co-${Math.random().toString(36).slice(2, 8)}`, name: "Another company" },
      });
      const theirForm = await prisma.form.create({
        data: {
          slug: `f-${Math.random().toString(36).slice(2, 8)}`,
          title: "Their questions",
          organizationId: other.id,
        },
      });
      const { method } = await makeSlotMethod({ capacity: 5 });
      await prisma.shippingWindowConfig.deleteMany({ where: { methodId: method.id } });
      await prisma.shippingMethod.update({
        where: { id: method.id },
        data: { formId: theirForm.id, requiresSlot: false },
      });

      await expect(
        createOrderFromCart(
          await makeCart((await makePhysical()).id),
          { ...CONSENT, address: ADDRESS, shippingMethodId: method.id },
          null,
        ),
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(await prisma.order.count(), "an order was written anyway").toBe(0);
    });
  });

  describe("what a code and a category change about the delivery (#12)", () => {
    const collection = async () => {
      const type = await prisma.contentType.create({
        data: { key: `coll-${++seq}`, name: "Collections", kind: "COLLECTION" },
      });
      return prisma.entry.create({
        data: { contentTypeId: type.id, title: "Heavy", slug: `heavy-${seq}`, data: {} },
      });
    };
    const plainMethod = async () => {
      const { method } = await makeSlotMethod({ capacity: 1, requiresSlot: false });
      return method.id;
    };
    const checkout = (cart: Awaited<ReturnType<typeof makeCart>>, shippingMethodId: string) =>
      createOrderFromCart(cart, { ...CONSENT, address: ADDRESS, shippingMethodId }, null);

    it("🔴 F-136: a free delivery code makes the chosen delivery free", async () => {
      const methodId = await plainMethod();
      const { id: cartId } = await makeCart((await makePhysical()).id);
      const coupon = await prisma.coupon.create({
        data: { code: "SHIPFREE", rulebook: { create: { name: "Free delivery" } } },
      });
      const version = await prisma.couponRulebookVersion.create({
        data: {
          rulebookId: coupon.rulebookId,
          version: 1,
          rules: [{ type: "FREE_SHIPPING", config: {} }],
        },
      });
      await prisma.cartCoupon.create({
        data: { cartId, couponId: coupon.id, rulebookVersionId: version.id },
      });
      const cart = await prisma.cart.findUniqueOrThrow({
        where: { id: cartId },
        include: { lines: true, coupons: true },
      });

      const order = await checkout(cart, methodId);
      expect(order).toMatchObject({ shippingCents: 0, totalCents: 100000 });

      const without = await checkout(await makeCart((await makePhysical()).id), methodId);
      expect(without).toMatchObject({ shippingCents: 1500, totalCents: 101500 });
    });

    it("🔴 F-141: a method that refuses a category refuses it at checkout", async () => {
      const methodId = await plainMethod();
      const heavy = await collection();
      await prisma.shippingMethod.update({
        where: { id: methodId },
        data: { rules: [{ type: "category_deny", config: { collections: [heavy.id] } }] },
      });
      const [bag, chest] = [await makePhysical(), await makePhysical()];
      await prisma.entryReference.create({
        data: { fromEntryId: chest.id, toEntryId: heavy.id, fieldKey: "collections" },
      });

      await expect(checkout(await makeCart(chest.id), methodId)).rejects.toMatchObject({
        messageKey: "checkout.shipping_option_unavailable",
      });
      expect(await checkout(await makeCart(bag.id), methodId)).toMatchObject({
        shippingCents: 1500,
      });
    });
  });

  describe("🔴 F-147: a slot an order waits on is not deleted", () => {
    const booked = async (slotDate = today()) => {
      const { method, slot } = await makeSlotMethod({ capacity: 2 });
      const order = await createOrderFromCart(
        await makeCart((await makePhysical()).id),
        {
          ...CONSENT,
          address: ADDRESS,
          shippingMethodId: method.id,
          deliverySlotId: slot.id,
          deliveryDate: today(),
        },
        null,
      );
      await prisma.slotBooking.update({ where: { orderId: order.id }, data: { slotDate } });
      return { method, slot, order };
    };

    it("neither by itself nor with its method", async () => {
      const { method, slot, order } = await booked();
      await expect(deleteShippingSlot(slot.id)).rejects.toMatchObject({
        statusCode: 409,
        messageKey: "shipping.slot_booked",
      });
      await expect(deleteShippingMethod(method.id)).rejects.toMatchObject({
        statusCode: 409,
        messageKey: "shipping.method_booked",
      });
      expect(await prisma.slotBooking.count({ where: { orderId: order.id } })).toBe(1);
    });

    it("and is once the delivery is past", async () => {
      const past = await booked("2020-01-01");
      await deleteShippingSlot(past.slot.id);
      expect(await prisma.shippingSlot.count()).toBe(0);
    });

    it("and is once its seat was given back", async () => {
      const released = await booked();
      await prisma.slotBooking.updateMany({
        where: { orderId: released.order.id },
        data: { status: "RELEASED" },
      });
      await deleteShippingSlot(released.slot.id);
      expect(await prisma.shippingSlot.count()).toBe(0);
    });
  });
});
