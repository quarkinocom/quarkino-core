import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  expectError,
  expectFieldValidationError,
  expectNoInternalAnnotations,
  expectNoPii,
  expectValidationError,
} from "../../helpers/contract.js";
import { expectPersisted } from "../../helpers/round-trip.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { seedShop, setSetting, guestCartWith, ADDRESS } = await import("./_fixtures.js");
type Shop = Awaited<ReturnType<typeof seedShop>>;

/**
 * Creating an order from a cart (M30 T30.20, #589).
 *
 * The single most consequential write in the product: it takes money's word for
 * it, freezes the rules that produced the total, and holds the stock.
 *
 * ## 🔴 A repeated checkout makes a SECOND order — issue #863
 *
 * The cart is never cleared by a successful checkout, and nothing asks whether
 * the cart has already produced an order. So a second `POST /checkout` on the
 * same cart creates a second `pending_payment` order **for the same one-of-one
 * piece**. A double-click is enough; so is a browser Back and resubmit, which is
 * what a customer does when a payment page is slow.
 *
 * 🔴 **"The concurrent case is fine" was wrong, and this is what it was based
 * on** (#1083). It said: *ten consecutive runs of two simultaneous checkouts
 * gave `201/409` and exactly one order, ten out of ten.* Ten out of ten is a
 * measurement of the timing, not of the property — two callers fired together
 * both read the cart's holds before either commits, and the claim holds. Spread
 * them out and it does not: the repair's loop runs over the ids read before the
 * transaction, and a caller that reads them after the winner commits gets an
 * EMPTY list, claims nothing, and its order commits. Staggering eight callers by
 * 0–420 ms produced **four** orders for one piece.
 *
 * The guard is `holdCartForCheckout` treating a piece already held **by this
 * cart** as satisfied and continuing, which is right for resuming a checkout
 * that failed at the payment step and wrong once the first one succeeded — and
 * it is also what lets every concurrent caller past, into the gap. What closes
 * the gap is COVERAGE: every piece the checkout needs must still be held by this
 * cart when it claims. `hold-claim.test.ts` pins it, with the interleaving
 * forced rather than hoped for.
 *
 * 🔴 **Count orders FOR THE CART, not orders in the database.** The bundle's
 * acceptance criterion says so and the phrasing is load-bearing: a global count
 * made a clean concurrent run look like a race here, because a neighbouring test
 * had left an order behind. A global count is not a scoped count, and in a suite
 * where every test seeds rows it is a different question wearing the same shape.
 *
 * ## What the snapshot is for
 *
 * `rulesSnapshot` freezes the tax and sale rules that produced the total, so a
 * shop that changes its VAT rate tomorrow does not change what this customer
 * agreed to pay. That invariant is held by
 * `test/integration/order-rules-snapshot.test.ts`, which moves the rate from 22%
 * to 10% and re-reads the order, its invoice and its refund. It is deliberately
 * not restated here — S8 asserts only that the snapshot EXISTS on the row, which
 * is this endpoint's half of the contract.
 */
describe("POST /checkout/ — turn a cart into an order", () => {
  let app: FastifyInstance;
  let shop: Shop;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    shop = await seedShop();
  });

  // 🔴 `remoteAddress` is a parameter, not a detail. `/checkout` allows 20 per
  // minute per IP and the limiter's counter is NOT reset between tests, so a
  // scenario that fires eight requests spends a budget the whole FILE shares —
  // and the test that goes over the edge is whichever runs next, not the one
  // that spent it. S4b did exactly that to S9 and S10 before this existed.
  let addressCounter = 0;
  const anIp = () => `198.51.100.${++addressCounter}`;
  const checkout = (
    cookie: string,
    payload: Record<string, unknown>,
    remoteAddress = "198.51.100.200",
  ) =>
    app.inject({ method: "POST", url: "/checkout", headers: { cookie }, remoteAddress, payload });

  const guestPayload = (over: Record<string, unknown> = {}) => ({
    shippingMethodId: shop.homeMethodId,
    address: ADDRESS,
    email: "guest@example.com",
    consentAccepted: true,
    ...over,
  });

  /** Orders whose lines contain `productId` — the scoped count AC 2 asks for. */
  async function ordersForProduct(productId: string): Promise<number> {
    return prisma.order.count({ where: { lines: { some: { productEntryId: productId } } } });
  }

  it("S1 — guest checkout is refused by default, and allowed once the shop enables it", async () => {
    const { cookie, productId } = await guestCartWith(app, "gated");

    // 403 rather than 404: the endpoint exists and the shop has chosen not to
    // sell to people without an account. That is a different thing from a
    // feature that is not installed.
    expectError(await checkout(cookie, guestPayload()), 403);
    expect(await ordersForProduct(productId), "the refusal created an order").toBe(0);

    await setSetting("checkout_guest_enabled", true);
    const ok = await checkout(cookie, guestPayload());
    expect(ok.statusCode).toBe(201);
    expect(await ordersForProduct(productId)).toBe(1);
  });

  it("S2 — a guest order is created with its email, state and lines on the row", async () => {
    await setSetting("checkout_guest_enabled", true);
    const { cookie, productId } = await guestCartWith(app, "created", 120_000);

    const res = await checkout(cookie, guestPayload({ email: "buyer@example.com" }));
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    const { order } = res.json() as { order: { id: string; email: string; status: string } };
    expect(order).toMatchObject({ email: "buyer@example.com", status: "pending_payment" });

    // Round-trip: the order, its line and its snapshot are on the rows.
    const row = await expectPersisted<{ id: string; rulesSnapshot: unknown }>(
      "order",
      { id: order.id },
      { email: "buyer@example.com", stateKey: "pending_payment" },
    );
    await expectPersisted("orderLine", { orderId: row.id, productEntryId: productId });
  });

  it("S3 — a second, different input: private pickup needs no address", async () => {
    await setSetting("checkout_guest_enabled", true);
    const { cookie, productId } = await guestCartWith(app, "pickup");

    const res = await checkout(
      cookie,
      guestPayload({ shippingMethodId: shop.pickupMethodId, address: undefined }),
    );
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    expect(await ordersForProduct(productId)).toBe(1);
  });

  it("S4 — a repeated checkout on the same cart replaces the first order (#863, #275)", async () => {
    await setSetting("checkout_guest_enabled", true);
    const { cookie, productId } = await guestCartWith(app, "double");

    const first = await checkout(cookie, guestPayload());
    expect(first.statusCode).toBe(201);
    const second = await checkout(cookie, guestPayload());

    // 201, and still one live order for the one piece. The cart's hold had
    // moved to the first order, which refused the buyer on their own piece
    // (409); now the first is cancelled as superseded and gives the piece back
    // before the second claims it. `supersede.test.ts` holds the rest.
    expect(second.statusCode, second.body.slice(0, 200)).toBe(201);
    expect(
      await prisma.order.count({
        where: { stateKey: "pending_payment", lines: { some: { productEntryId: productId } } },
      }),
      "one one-of-one piece, one live order — this was 2",
    ).toBe(1);
    const firstId = (first.json() as { order: { id: string } }).order.id;
    expect(await prisma.order.findUniqueOrThrow({ where: { id: firstId } })).toMatchObject({
      stateKey: "cancelled",
      cancelReason: "superseded",
    });

    // The mechanism, pinned. The cart keeps its line (deliberately: it is left
    // intact until payment), and the piece is still held exactly once — by the
    // ORDER now, the second one, not by the cart.
    const cart = await prisma.cart.findFirstOrThrow({ include: { lines: true } });
    expect(cart.lines).toHaveLength(1);
    const holds = await prisma.reservation.findMany({ where: { status: "ACTIVE" } });
    expect(holds).toHaveLength(1);
    expect(holds[0]!.cartId, "the hold left the cart").toBeNull();
    expect(holds[0]!.orderId, "and belongs to the order that won it").not.toBeNull();
  });

  it("S4b — eight simultaneous checkouts of one cart leave exactly one live order (#863, #275)", async () => {
    // 🔴 The reported shape is SEQUENTIAL and the sequential case was never the
    // hard one: before the repair it produced two orders every time. This is
    // the case a claim is for, and the one a check-then-act would still lose.
    await setSetting("checkout_guest_enabled", true);
    const { cookie, productId } = await guestCartWith(app, "concurrent");

    const from = anIp();
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => checkout(cookie, guestPayload(), from)),
    );
    const placed = answers.filter((res) => res.statusCode === 201);
    expect(placed.length).toBeGreaterThan(0);
    for (const loser of answers.filter((res) => res.statusCode !== 201)) {
      expect(loser.statusCode, loser.body.slice(0, 200)).toBe(409);
    }
    // One that arrives after the winner has committed is a new checkout of the
    // basket, and replaces the unpaid order (#275): it is answered 201 as well.
    // Whatever the timing, one order stands and one hold is its.
    const orders = await prisma.order.findMany({
      where: { lines: { some: { productEntryId: productId } } },
      select: { id: true, stateKey: true, cancelReason: true },
    });
    expect(orders).toHaveLength(placed.length);
    const standing = orders.filter((order) => order.stateKey !== "cancelled");
    expect(standing).toHaveLength(1);
    for (const order of orders.filter((o) => o.id !== standing[0]!.id)) {
      expect(order.cancelReason).toBe("superseded");
    }
    const holds = await prisma.reservation.findMany({ where: { status: "ACTIVE" } });
    expect(holds.map((hold) => hold.orderId)).toEqual([standing[0]!.id]);
  });

  it("S5 — an empty cart is refused and creates nothing", async () => {
    await setSetting("checkout_guest_enabled", true);
    const start = await app.inject({ method: "GET", url: "/cart" });
    const cookie = `cart_token=${start.cookies.find((c) => c.name === "cart_token")?.value ?? ""}`;

    expectError(await checkout(cookie, guestPayload()), 400);
    expect(await prisma.order.count()).toBe(0);
  });

  it("S6 — consent is required, and so is an address for home delivery", async () => {
    await setSetting("checkout_guest_enabled", true);
    const { cookie, productId } = await guestCartWith(app, "consent");

    const noConsent = await checkout(cookie, guestPayload({ consentAccepted: false }));
    expect([400, 403, 422]).toContain(noConsent.statusCode);

    const noAddress = await checkout(cookie, guestPayload({ address: undefined }));
    expect([400, 422]).toContain(noAddress.statusCode);

    // Neither refusal created an order, and neither held the piece.
    expect(await ordersForProduct(productId)).toBe(0);
  });

  it("S7 — a missing shipping method and a stray property are 400", async () => {
    await setSetting("checkout_guest_enabled", true);
    const { cookie, productId } = await guestCartWith(app, "badbody");

    // 🔴 `shippingMethodId` is deliberately NOT in the schema's `required` list
    // (M29 T29.15): a basket of files has no courier to choose, and whether one
    // is needed depends on the cart, which only the server can see. So a
    // physical basket that omits it is refused by the SERVICE — a 400
    // `BAD_REQUEST` with no `details.fields`, not a 400 `REQUEST_VALIDATION`.
    // Asserted as the documented decision it is, so a future move of the check
    // into the schema fails here and gets read rather than assumed.
    expectError(
      await checkout(cookie, { address: ADDRESS, email: "x@y.com", consentAccepted: true }),
      400,
      "BAD_REQUEST",
    );

    // An undeclared property IS a schema refusal — `additionalProperties: false`.
    // It matters here more than it reads: a client that could name `totalMinor`
    // could name the price of the order.
    expectValidationError(await checkout(cookie, guestPayload({ totalMinor: 1 })));
    expect(await ordersForProduct(productId)).toBe(0);
  });

  it("🔴 S8 — the order freezes the rules that produced its total", async () => {
    await setSetting("checkout_guest_enabled", true);
    const { cookie } = await guestCartWith(app, "snapshot");

    const res = await checkout(cookie, guestPayload());
    const { order } = res.json() as { order: { id: string } };

    // This endpoint's half of M29 T29.14: the snapshot EXISTS on the row. That
    // it SURVIVES a later rule change is held by
    // test/integration/order-rules-snapshot.test.ts, which moves the shop from
    // 22% to 10% and re-reads the order, its invoice and its refund.
    const row = await expectPersisted<{ rulesSnapshot: unknown }>("order", { id: order.id });
    expect(row.rulesSnapshot, "the order carries no frozen rules").toBeTruthy();

    // 🔒 And the snapshot is never on the wire — it describes how the shop is
    // configured, which is not the customer's business.
    expect(res.body).not.toContain("rulesSnapshot");
  });

  it("🔴 S9 — a piece already held by ANOTHER cart is refused, and no order is made", async () => {
    await setSetting("checkout_guest_enabled", true);
    const { cookie: mine, productId } = await guestCartWith(app, "contested");

    // A rival cart takes the piece and reserves it first.
    const rivalStart = await app.inject({ method: "GET", url: "/cart" });
    const rival = `cart_token=${rivalStart.cookies.find((c) => c.name === "cart_token")?.value ?? ""}`;
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie: rival },
      payload: { productId },
    });
    expect(
      (await app.inject({ method: "POST", url: "/cart/reserve", headers: { cookie: rival } }))
        .statusCode,
    ).toBe(200);

    expectError(await checkout(mine, guestPayload()), 409);
    // 🔴 The refusal made no order. A one-of-one piece cannot be sold twice, and
    // a 409 that still wrote an order would be exactly that.
    expect(await ordersForProduct(productId)).toBe(0);
  });

  it("🔴 201 — an order with nothing to pay is paid as it is placed, and its piece is sold", async () => {
    await setSetting("checkout_guest_enabled", true);
    const { cookie, productId } = await guestCartWith(app, "gift", 0);
    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      remoteAddress: anIp(),
      payload: {
        shippingMethodId: shop.pickupMethodId,
        email: "gift@example.com",
        consentAccepted: true,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect((res.json() as { order: unknown }).order).toMatchObject({
      totalCents: 0,
      paymentStatus: "PAID",
    });
    const entry = await prisma.entry.findUniqueOrThrow({ where: { id: productId } });
    expect((entry.data as { availability: string }).availability).toBe("sold");
  });

  describe("a download is taxed where the customer is (#1324)", () => {
    // An Italian shop selling a file; France is taxed at 20%, everywhere else at 22%.
    async function downloadCart(values: Record<string, unknown> = {}) {
      await setSetting("checkout_guest_enabled", true);
      await prisma.country.create({ data: { code: "FR", name: "France", isEu: true } });
      const type = await prisma.contentType.create({
        data: {
          key: "product",
          name: "Product",
          kind: "COLLECTION",
          config: {
            sale: {
              enabled: true,
              values: { tax_origin_country: "IT", require_account: false, ...values },
            },
          },
        },
      });
      const standard = await prisma.taxClass.create({
        data: { key: "standard", name: "Standard", isDefault: true },
      });
      const world = await prisma.taxZone.create({
        data: { key: "world", name: "Everywhere", isDefault: true },
      });
      const france = await prisma.taxZone.create({
        data: { key: "fr", name: "France", countryCodes: ["FR"] },
      });
      const validFrom = new Date("2020-01-01T00:00:00.000Z");
      await prisma.taxRate.createMany({
        data: [
          {
            taxClassId: standard.id,
            taxZoneId: world.id,
            name: "VAT 22%",
            components: [{ key: "vat", label: "VAT", percent: 22 }],
            validFrom,
          },
          {
            taxClassId: standard.id,
            taxZoneId: france.id,
            name: "TVA 20%",
            components: [{ key: "vat", label: "TVA", percent: 20 }],
            validFrom,
          },
        ],
      });
      const { bustSaleRules } =
        await import("../../../src/services/commerce/sale-rules/resolve.js");
      await bustSaleRules();
      const file = await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: "guide",
          slug: "guide",
          status: "PUBLISHED",
          data: { price_cents: 12_000, availability: "in_stock", product_kind: "DIGITAL" },
        },
      });
      const start = await app.inject({ method: "GET", url: "/cart" });
      const cookie = `cart_token=${start.cookies.find((c) => c.name === "cart_token")!.value}`;
      const added = await app.inject({
        method: "POST",
        url: "/cart/lines",
        headers: { cookie },
        payload: { productId: file.id },
      });
      expect(added.statusCode, added.body).toBeLessThan(300);
      return { cookie, productId: file.id };
    }
    const payload = (over: Record<string, unknown> = {}) => ({
      email: "guest@example.com",
      consentAccepted: true,
      ...over,
    });
    const vatOf = async (productId: string) =>
      (
        await prisma.order.findFirstOrThrow({
          where: { lines: { some: { productEntryId: productId } } },
        })
      ).vatCents;

    it("S11 422 — told nothing about where the customer is, it asks, and makes no order", async () => {
      const { cookie, productId } = await downloadCart();
      const res = await checkout(cookie, payload(), anIp());
      expectFieldValidationError(res, "billingCountry");
      expect(await ordersForProduct(productId)).toBe(0);
    });

    it("S12 201 — the billing country puts the sale in the customer's state, at its rate", async () => {
      const { cookie, productId } = await downloadCart();
      const res = await checkout(cookie, payload({ billingCountry: "fr" }), anIp());
      expect(res.statusCode, res.body).toBe(201);
      // €120.00 including the French 20%; the Italian 22% would be €21.64.
      expect(await vatOf(productId)).toBe(2000);

      // …and the order says what it was taxed as, and on what evidence (#1316):
      // until then every order's snapshot was the goods', whatever it sold.
      const order = await prisma.order.findFirstOrThrow({
        where: { lines: { some: { productEntryId: productId } } },
      });
      for (const snapshot of [order.taxSnapshot, (order.rulesSnapshot as { tax: unknown }).tax] as {
        supplyKind: string;
        place: Record<string, unknown>;
        evidence: { items: unknown[] };
      }[]) {
        expect(snapshot.supplyKind).toBe("DIGITAL");
        expect(snapshot.place).toMatchObject({ countryCode: "FR" });
        expect(snapshot.evidence.items).toEqual([{ source: "billingCountry", countryCode: "FR" }]);
      }
    });

    it("🔴 a guest with only a phone cannot buy a file, which is sent by email alone (#68)", async () => {
      const { cookie, productId } = await downloadCart();
      await setSetting("checkout_guest_contact", "either");
      const buy = (contact: Record<string, unknown>) =>
        app.inject({
          method: "POST",
          url: "/checkout",
          headers: { cookie },
          remoteAddress: anIp(),
          payload: { consentAccepted: true, billingCountry: "FR", ...contact },
        });
      const refused = await buy({ phone: "+15550100001" });
      expect(refused.statusCode, refused.body).toBe(422);
      expect(refused.json().error.details.fieldKeys).toEqual({
        email: "checkout.email_required_for_download",
      });
      expect(await ordersForProduct(productId)).toBe(0);

      const res = await buy({ phone: "+15550100001", email: "guest@example.com" });
      expect(res.statusCode, res.body).toBe(201);
    });

    it("S13 201 — the country the shop's edge reports is evidence; a header it did not name is not", async () => {
      const { cookie, productId } = await downloadCart({ tax_ip_country_header: "CF-IPCountry" });
      const spoofed = await app.inject({
        method: "POST",
        url: "/checkout",
        headers: { cookie, "x-country": "FR" },
        remoteAddress: anIp(),
        payload: payload(),
      });
      expectFieldValidationError(spoofed, "billingCountry");

      const res = await app.inject({
        method: "POST",
        url: "/checkout",
        headers: { cookie, "cf-ipcountry": "FR" },
        remoteAddress: anIp(),
        payload: payload(),
      });
      expect(res.statusCode, res.body).toBe(201);
      expect(await vatOf(productId)).toBe(2000);
    });

    it("S14 201 — a shop that has not said where it sells from asks nothing more than before", async () => {
      const { cookie } = await downloadCart({ tax_origin_country: "" });
      expect((await checkout(cookie, payload(), anIp())).statusCode).toBe(201);
    });

    it("S15 400 — a billing country that is not two letters", async () => {
      const { cookie } = await downloadCart();
      expectError(await checkout(cookie, payload({ billingCountry: "France" }), anIp()), 400);
    });
  });

  it("S10 — the response carries no credential material and no shop configuration", async () => {
    await setSetting("checkout_guest_enabled", true);
    const { cookie } = await guestCartWith(app, "clean");
    const res = await checkout(cookie, guestPayload());

    expect(res.headers["cache-control"]).toContain("no-store");
    expectNoPii(res.json());
    expectNoInternalAnnotations(res.json());

    // How the shop is configured is not the customer's business. Note
    // `taxClassKey` on a LINE is legitimate — it says which class taxed that
    // item — so the substrings here are the whole-word configuration handles,
    // not a bare "taxClass" that would also match it. Written the coarse way
    // first, and it failed on `taxClassKey`: a leak assertion that is too broad
    // gets loosened by the next person rather than understood.
    for (const internal of ["rulesSnapshot", "priceListId", "zoneKey", "taxZone"]) {
      expect(res.body, `"${internal}" leaked into the order body`).not.toContain(internal);
    }
  });
});
