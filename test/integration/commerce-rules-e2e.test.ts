import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const mockStripe = vi.hoisted(() => ({
  // Succeeded on creation, because this capstone is about the commerce chain
  // and not about Stripe's state machine — a card that needs confirming would
  // make the flow depend on a webhook, which has its own tests.
  createPaymentIntent: vi.fn().mockResolvedValue({
    id: "pi_capstone",
    clientSecret: "cs_capstone",
    status: "succeeded",
  }),
  retrievePaymentIntent: vi.fn().mockResolvedValue({
    id: "pi_capstone",
    clientSecret: "cs_capstone",
    status: "succeeded",
  }),
  refundPaymentIntent: vi.fn().mockResolvedValue(undefined),
  // The webhook is where a card payment actually settles — and settling it is
  // what releases the wallet hold and stamps `paidAt`, which the invoice needs.
  // Only the signature check is stood in for; the event travels the real route.
  constructWebhookEvent: vi.fn().mockReturnValue({
    id: "evt_capstone",
    type: "payment_intent.succeeded",
    data: { object: { id: "pi_capstone" } },
  }),
  getPublishableKey: vi.fn().mockReturnValue("pk_capstone"),
}));
vi.mock("../../src/lib/stripe/stripe.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/stripe/stripe.js")>()),
  ...mockStripe,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asDeveloper } = await import("../helpers/actors.js");

/**
 * The commerce chain end to end, over HTTP, and the invariant it exists for (#10).
 *
 * M29 T29.20 AC3 asked for one capstone and it was deferred, correctly: every
 * individual behaviour here already has a test. Snapshot invariance is in
 * `order-rules-snapshot.test.ts`, multi-coupon in `cart-coupon.test.ts`,
 * part-wallet checkout in `wallet-checkout.test.ts`, feature hide-and-block in
 * `sale-rule-panels.test.ts`. What none of them has is the **chain**: whether
 * the pieces still fit when a single order carries a currency, a tax behaviour,
 * a price list, a campaign, two coupons, a wallet, a card, a workflow, an
 * invoice and a refund all at once.
 *
 * ## What this file is actually asserting
 *
 * That a placed order is a **snapshot**, not a view. Change the tax rate, the
 * price list, the campaign, the coupon and the exchange rate afterwards, and
 * the order's totals, its invoice and the money its refund returns must be
 * byte-identical. Byte-identical on exact minor-unit integers — never on a
 * formatted string, never on a rounded float, because a money assertion that
 * rounds is a money assertion that cannot fail.
 *
 * The paired case matters as much: a **new** cart priced under the changed
 * rules must differ. Without it, "nothing changed" is equally consistent with
 * the rule changes having silently not applied, and the invariant would be
 * proved by a no-op.
 *
 * ## Everything here goes over HTTP
 *
 * No service calls, no direct Prisma writes for anything the API can do. That
 * is the point of a capstone rather than a unit test: the wiring between the
 * admin surface and the shop surface is what has never been exercised in one
 * flow, and a fixture built with `prisma.create` skips exactly the layer under
 * test. The two Prisma reads at the end are reads, not writes, and they check a
 * column the API does not expose.
 */
describe("the commerce chain, and the order that survives its rules (#10)", () => {
  let app: FastifyInstance;
  let admin: { id: string; cookie: string };

  const ADDRESS = {
    firstName: "Giulia",
    lastName: "Rossi",
    address1: "Via Roma 1",
    city: "Milano",
    zip: "20100",
    countryCode: "IT",
  };

  beforeAll(async () => {
    // The webhook controller refuses outright without a configured secret —
    // before it ever reaches the signature check — so the stand-in for
    // `constructWebhookEvent` is not enough on its own.
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_capstone";
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  /**
   * Every admin write goes through here so a failure names its step (AC8).
   *
   * A capstone that fails with `expected 201 to be 200` and nothing else is a
   * capstone somebody re-runs locally to find out what broke, which is most of
   * the cost of having one. The step label and the response body are what make
   * a red diagnosable from CI output alone.
   */
  async function call(
    step: string,
    method: "POST" | "PUT" | "PATCH" | "GET" | "DELETE",
    url: string,
    payload?: object,
    cookie: string = admin.cookie,
  ): Promise<Record<string, unknown>> {
    const res = await app.inject({ method, url, headers: { cookie }, payload });
    expect(
      res.statusCode < 400,
      `${step} — ${method} ${url} returned ${res.statusCode}: ${res.body.slice(0, 400)}`,
    ).toBe(true);
    return res.body ? (JSON.parse(res.body) as Record<string, unknown>) : {};
  }

  /**
   * The single object a create returns, whatever it is wrapped in.
   *
   * Every write surface here answers with a named envelope — `{ contentType }`,
   * `{ entry }`, `{ zone }`, `{ method }`, `{ priceList }` — which is the house
   * response contract and not a quirk. Unwrapping by "the one object-valued key"
   * keeps the flow readable without hardcoding six names, and it throws rather
   * than returning `undefined` when a response is not that shape, because an
   * `id` read off `undefined` surfaces four steps later as a 404 that names the
   * wrong thing. That is how the first draft of this file failed.
   */
  function created(body: Record<string, unknown>, step: string): Record<string, unknown> {
    // Most creates wrap; a few answer with the row itself. Both are the house
    // contract — the envelope names the resource when there is one to name —
    // and the point of this helper is to read an id without the flow below
    // caring which shape a particular surface chose.
    if (typeof body.id === "string") return body;
    const wrapped = Object.values(body).filter(
      (value): value is Record<string, unknown> =>
        typeof value === "object" && value !== null && !Array.isArray(value),
    );
    expect(
      wrapped,
      `${step} did not answer with a single wrapped object: ${JSON.stringify(body).slice(0, 200)}`,
    ).toHaveLength(1);
    return wrapped[0]!;
  }

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    // The install tier, because this flow touches feature flags and the order
    // workflow as well as the shop — a capstone that had to name twenty
    // capabilities would be a test of the capability list, which has its own.
    admin = await asDeveloper(app);
  });

  /** Currency, tax, the shop's type and its EXCLUSIVE tax behaviour. */
  async function buildShop(): Promise<{ typeId: string; typeKey: string; taxRateId: string }> {
    await call("currency EUR", "POST", "/admin/currencies/", {
      code: "EUR",
      name: "Euro",
      symbol: "€",
      minorUnit: 2,
      isDefault: true,
    });
    await call("currency USD", "POST", "/admin/currencies/", {
      code: "USD",
      name: "US dollar",
      symbol: "$",
      minorUnit: 2,
    });
    await call("EUR→USD rate", "POST", "/admin/currencies/EUR/rates", {
      toCode: "USD",
      // A string, because a rate is a decimal and JSON numbers are binary
      // floats. The API refuses a number here on purpose.
      rate: "1.1",
    });

    await call("tax zone", "POST", "/admin/tax/zones", {
      key: "it",
      name: "Italy",
      countryCodes: ["IT"],
      isDefault: true,
    });
    await call("tax class", "POST", "/admin/tax/classes", {
      key: "standard",
      name: "Standard",
      isDefault: true,
    });
    const rateBody = await call("tax rate 22%", "POST", "/admin/tax/rates", {
      taxClassKey: "standard",
      taxZoneKey: "it",
      name: "IVA 22%",
      components: [{ key: "iva", label: "IVA", percent: 22 }],
    });
    const rate = created(rateBody, "tax rate 22%");

    const type = created(
      await call("product content type", "POST", "/admin/content-types/", {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
      }),
      "product content type",
    );
    await call("EXCLUSIVE tax behaviour", "PUT", "/admin/content-types/product/sale-rules", {
      enabled: true,
      // `coupons_max` defaults to 1, so a second code is refused with "You can
      // use up to 1 code(s) on one basket". AC1 wants two, and raising the
      // limit through the same sale-rules surface that sets the tax behaviour
      // is the honest way to get it — the cap is a shop rule, not a fixture.
      values: { tax_behavior: "EXCLUSIVE", coupons_max_per_cart: 2 },
    });
    // The three fields the shop surface reads off an entry, declared rather
    // than assumed. Enabling `sale` on a type does NOT attach them — the type
    // comes back with an empty field list — so an entry carrying them is
    // refused with `Unknown field`, which reads like a schema bug and is really
    // a missing declaration. Every other test in the suite writes these through
    // Prisma and never meets the validator.
    const fields = [
      { key: "price_cents", label: "Price (minor units)", type: "NUMBER" },
      { key: "availability", label: "Availability", type: "TEXT" },
      { key: "reference", label: "Reference", type: "TEXT" },
    ];
    for (const field of fields) {
      const made = created(
        await call(`field ${field.key}`, "POST", "/admin/content-fields/", field),
        `field ${field.key}`,
      );
      await call(`attach ${field.key}`, "POST", `/admin/content-types/${String(type.id)}/fields`, {
        fieldId: String(made.id),
      });
    }

    return { typeId: String(type.id), typeKey: "product", taxRateId: String(rate.id) };
  }

  /** The discount machinery: a price list, a campaign, and two stackable coupons. */
  async function buildRules(): Promise<{
    priceListId: string;
    campaignId: string;
    couponOneId: string;
  }> {
    const list = created(
      await call("price list", "POST", "/admin/commerce/price-lists", {
        key: "capstone",
        name: "Capstone list",
        currencyCode: "EUR",
        isActive: true,
        priority: 10,
      }),
      "price list",
    );
    const campaign = created(
      await call("campaign", "POST", "/admin/campaigns/", {
        key: "capstone-campaign",
        name: "Capstone campaign",
        discountKind: "PERCENT",
        // Whole percent as an integer. The campaign surface takes an integer and
        // the coupon surface takes a rule object — two shapes for one idea, which
        // is worth noticing rather than smoothing over in a helper.
        value: 10,
        isActive: true,
        priority: 5,
        scope: "ALL",
      }),
      "campaign",
    );
    const couponOne = created(
      await call("coupon one", "POST", "/admin/coupons/", {
        code: "CAP5",
        isActive: true,
        rules: [{ type: "PERCENTAGE", config: { percent: 5 } }],
      }),
      "coupon one",
    );
    await call("coupon two", "POST", "/admin/coupons/", {
      code: "CAP3",
      isActive: true,
      rules: [{ type: "PERCENTAGE", config: { percent: 3 } }],
    });
    return {
      priceListId: String(list.id),
      campaignId: String(campaign.id),
      couponOneId: String(couponOne.id),
    };
  }

  /**
   * The order workflow, seeded through the admin surface rather than the seed
   * helper — AC1 says "admin-seeded order state", and a workflow written by
   * `prisma.create` would skip the surface this capstone exists to exercise.
   *
   * Four states rather than the default seven: this flow needs somewhere to
   * start, a paid state, a delivered one and a refunded one. The intermediate
   * shipping states are the default workflow's business and have their own tests.
   */
  async function buildWorkflow(): Promise<void> {
    // Each state is created together with the transition that reaches it, and
    // that ordering is forced rather than stylistic: the workflow validates the
    // WHOLE graph on every transition write and refuses one that leaves a state
    // unreachable — `No route leads to "delivered" — an order could never get
    // there`. Writing the four states and then the three transitions fails on
    // the first transition. The guard is right and it is worth meeting here,
    // because an admin building a workflow in the panel meets it too.
    await call("workflow state pending_payment", "PUT", "/admin/order-workflow/states", {
      key: "pending_payment",
      name: "Pending payment",
      category: "PENDING",
      isInitial: true,
      isEntry: true,
    });

    const chain = [
      {
        state: {
          key: "paid",
          name: "Paid",
          category: "PROCESSING",
          paid: true,
          stockCommitted: true,
        },
        transition: {
          key: "settle_payment",
          label: "Settle payment",
          fromKey: "pending_payment",
          toKey: "paid",
          // Without this the transition is structurally valid and semantically
          // empty: the order reaches `paid` and `paidAt` is never stamped, so
          // the invoice — which guards on `paidAt`, not on the state — refuses
          // an order the panel shows as paid. A workflow built through the API
          // gets the states it asks for and the effects it asks for, and the
          // second half is easy to leave out.
          effectKeys: ["effect.mark_paid", "effect.issue_invoice"],
        },
      },
      {
        state: {
          key: "delivered",
          name: "Delivered",
          category: "COMPLETED",
          paid: true,
          fulfilled: true,
          isTerminal: true,
        },
        transition: { key: "deliver", label: "Deliver", fromKey: "paid", toKey: "delivered" },
      },
      {
        state: { key: "refunded", name: "Refunded", category: "REFUNDED", isTerminal: true },
        transition: {
          key: "refund",
          label: "Refund",
          fromKey: "delivered",
          toKey: "refunded",
          // Both halves, and the second is the one an admin building this in
          // the panel would leave out: `effect.mark_refunded` records that the
          // money went back, `pre.refund_payment` is what sends it. With only
          // the first, the order reads REFUNDED, the invoice reports
          // `refundedCents: 0`, and no refund attempt is written — the books
          // say a refund happened and the ledger says nothing left.
          //
          // Two lists rather than one, and they are not interchangeable: a
          // `pre.*` key put in `effectKeys` is rejected as "Unknown workflow
          // effect", because each list is checked against its own kind. The
          // pre-effects run before the transaction, which is where a gateway
          // call belongs — nothing that talks to the outside world may hold a
          // database transaction open.
          preEffectKeys: ["pre.refund_payment"],
          effectKeys: ["effect.mark_refunded"],
        },
      },
    ];

    for (const { state, transition } of chain) {
      await call(`workflow state ${state.key}`, "PUT", "/admin/order-workflow/states", state);
      await call(
        `workflow transition ${transition.key}`,
        "PUT",
        "/admin/order-workflow/transitions",
        { ...transition, allowAdmin: true },
      );
    }
  }

  /**
   * One published piece at a known price.
   *
   * Separate from the shipping half below because a piece is one-of-one: the
   * checkout marks it `sold`, and the cart refuses it from then on. AC3 needs a
   * cart priced under the changed rules, so it needs a second piece — and the
   * shipping zone, method and rate are shop-wide and must not be created twice.
   */
  async function publishProduct(
    typeId: string,
    priceListId: string,
    slug: string,
  ): Promise<string> {
    const entry = created(
      await call(`product entry ${slug}`, "POST", "/admin/entries/", {
        contentTypeId: typeId,
        title: `Capstone ${slug}`,
        slug,
        // `availability` is what the cart reads to decide the piece can be
        // bought at all; `price_cents` is the entry's own base price, which the
        // authored price below overrides for the price list. An entry with an
        // empty `data` is refused by the cart as "no longer available", which
        // reads like a stock problem and is really a missing field.
        data: {
          price_cents: 100000,
          availability: "in_stock",
          reference: `REF-${slug.toUpperCase()}`,
        },
      }),
      `product entry ${slug}`,
    );
    const id = String(entry.id);
    await call(`base price ${slug}`, "PUT", `/admin/entries/${id}/prices`, {
      currencyCode: "EUR",
      amountMinor: 100000,
    });
    await call(`price-list price ${slug}`, "PUT", `/admin/entries/${id}/prices`, {
      currencyCode: "EUR",
      amountMinor: 90000,
      priceListId,
    });
    await call(`publish ${slug}`, "POST", `/admin/entries/${id}/publish`);
    return id;
  }

  /** The piece the order is placed on, plus the shipping method that reaches it. */
  async function buildCatalogue(
    typeId: string,
    priceListId: string,
  ): Promise<{ id: string; shippingMethodId: string }> {
    const id = await publishProduct(typeId, priceListId, "capstone-coat");

    const zone = created(
      await call("shipping zone", "POST", "/admin/shipping/zones", {
        name: "Italy",
        countryCodes: ["IT"],
      }),
      "shipping zone",
    );
    const method = created(
      await call("shipping method", "POST", "/admin/shipping/methods", {
        key: "standard",
        title: "Standard",
        enabled: true,
        requiresAddress: true,
        taxClassKey: "standard",
      }),
      "shipping method",
    );
    await call("shipping rate", "POST", "/admin/shipping/rates", {
      methodId: String(method.id),
      zoneId: String(zone.id),
      amountMinor: 1000,
      currencyCode: "EUR",
    });
    return { id, shippingMethodId: String(method.id) };
  }

  /**
   * A signed-in customer with a part-funded wallet.
   *
   * The account is created through the admin customer surface; only the session
   * cookie is minted directly. Signing in is the OTP flow's business and has its
   * own tests — driving it here would make this capstone fail for reasons that
   * have nothing to do with commerce, which is the failure mode that gets a
   * capstone deleted rather than fixed.
   */
  async function buildCustomer(balanceMinor: number, email = "capstone.buyer@example.test") {
    // The wallet surface is feature-gated and its routes 404 while the feature
    // is off — which is the `requireFeature` guard doing its job, not a missing
    // route, and it is worth turning on explicitly rather than assuming the
    // registry's default. AC4 exercises the same switch in the other direction.
    await call("enable the wallet feature", "PATCH", "/admin/features/wallet", { enabled: true });
    const customer = created(
      await call("customer", "POST", "/admin/orders/drafts/customers", {
        email,
        firstName: "Giulia",
        lastName: "Rossi",
      }),
      "customer",
    );
    // `userId`, not `id`: this surface answers with the customer's identity as
    // seen from an order, not with a row.
    const userId = String(customer.userId);
    const wallet = created(
      await call("wallet", "POST", "/admin/wallets/", {
        ownerUserId: userId,
        currencyCode: "EUR",
        title: "Capstone wallet",
        isDefault: true,
      }),
      "wallet",
    );
    // An adjustment of zero is refused, correctly — "credit nothing" is not a
    // movement. A buyer who never pays from a wallet simply has an empty one.
    if (balanceMinor > 0) {
      await call("wallet top-up", "POST", `/admin/wallets/${String(wallet.id)}/adjust`, {
        direction: "CREDIT",
        amountMinor: balanceMinor,
        reason: "capstone fixture",
      });
    }
    return {
      userId,
      walletId: String(wallet.id),
      cookie: `access_token=${app.jwt.sign({ userId })}`,
    };
  }

  /** A cart holding the product, with both coupons applied. */
  async function buildCart(
    cookie: string,
    productId: string,
    codes: string[] = ["CAP5", "CAP3"],
  ): Promise<string> {
    const added = await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId },
    });
    expect(
      added.statusCode < 400,
      `cart line — ${added.statusCode}: ${added.body.slice(0, 300)}`,
    ).toBe(true);
    // A signed-in buyer's cart hangs off the account, so no `cart_token` comes
    // back — the guest flow is where that cookie appears. Carrying it when it
    // exists keeps this helper honest for both, rather than asserting a cookie
    // that correctly is not there.
    const token = added.cookies.find((c) => c.name === "cart_token");
    const both = token ? `${cookie}; cart_token=${token.value}` : cookie;

    for (const code of codes) {
      await call(`coupon ${code}`, "POST", "/cart/coupon", { code }, both);
    }
    return both;
  }

  it("builds the shop and its rules over HTTP", async () => {
    const shop = await buildShop();
    const rules = await buildRules();
    await buildWorkflow();
    expect(shop.typeId).toBeTruthy();
    expect(rules.priceListId).toBeTruthy();

    const product = await buildCatalogue(shop.typeId, rules.priceListId);
    expect(product.id).toBeTruthy();

    const buyer = await buildCustomer(30000);
    expect(buyer.walletId).toBeTruthy();

    const cartCookie = await buildCart(buyer.cookie, product.id);
    const cartBody = await call("read the cart", "GET", "/cart/", undefined, cartCookie);
    const cart = cartBody.cart as { coupons: unknown[]; money: Record<string, number> };
    expect(
      cart.coupons.length,
      "both coupons must be on the cart — one coupon would not exercise stacking",
    ).toBe(2);

    const workflow = await call("read the workflow back", "GET", "/admin/order-workflow/");
    expect(
      (workflow.states as { key: string }[]).map((state) => state.key).sort(),
      "the workflow was not written through the admin surface",
    ).toEqual(["delivered", "paid", "pending_payment", "refunded"]);

    // ---- checkout: part wallet, part card -------------------------------
    const placed = await call(
      "checkout",
      "POST",
      "/checkout/",
      {
        consentAccepted: true,
        email: "capstone.buyer@example.test",
        address: ADDRESS,
        shippingMethodId: product.shippingMethodId,
        useWallet: true,
        walletId: buyer.walletId,
      },
      cartCookie,
    );
    const order = placed.order as Record<string, number | string>;
    const orderId = String(order.id);

    // The wallet was funded with less than the order costs, so this is the
    // part-wallet-part-card case rather than a wallet-only one. Asserted, not
    // assumed: if the wallet covered everything, no card would be charged and
    // the rest of this test would be exercising a simpler flow than it claims.
    expect(
      Number(order.walletAppliedCents),
      "the wallet paid nothing — this is no longer a part-wallet checkout",
    ).toBeGreaterThan(0);
    expect(
      Number(order.walletAppliedCents),
      "the wallet covered the whole order — no card is involved and AC1 wants both",
    ).toBeLessThan(Number(order.totalCents));

    await call("pay the balance by card", "POST", `/checkout/${orderId}/pay`, {}, cartCookie);
    expect(mockStripe.createPaymentIntent, "no card intent was created").toHaveBeenCalled();

    // The card settles through the webhook, which is the only path that
    // releases the wallet hold AND stamps `paidAt`. Recording an admin payment
    // for the card leg instead looked equivalent and was not: the order reached
    // `paid` with `paidAt` still null, and the invoice — which guards on
    // `paidAt`, not on the workflow state — kept refusing. Two fields that
    // usually move together, and a capstone is exactly where they come apart.
    // The event says what Stripe received, and the settlement compares it with
    // the attempt (M81 T81.8): what the card was asked for, read from the ledger.
    const cardAttempt = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { providerRef: "pi_capstone" },
    });
    mockStripe.constructWebhookEvent.mockReturnValue({
      id: "evt_capstone",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_capstone",
          amount_received: cardAttempt.amountMinor,
          currency: cardAttempt.currencyCode.toLowerCase(),
        },
      },
    });
    const settled = await app.inject({
      method: "POST",
      url: "/webhooks/stripe",
      headers: { "stripe-signature": "capstone", "content-type": "application/json" },
      // A raw STRING: the route parses its own body so the bytes can be
      // signature-checked, and the controller refuses anything else.
      payload: JSON.stringify({ id: "evt_capstone", type: "payment_intent.succeeded" }),
    });
    expect(
      settled.statusCode < 400,
      `stripe webhook — ${settled.statusCode}: ${settled.body.slice(0, 300)}`,
    ).toBe(true);

    // ---- workflow to delivered ------------------------------------------
    // Recording the payment already moved the order to `paid` — the payment is
    // an effect on the workflow, not a field beside it — so only the delivery
    // step is driven by hand here. Asked for `paid` again the workflow refuses,
    // and says where the order can actually go, which is how this was found.
    const afterPayment = await call("order after payment", "GET", `/admin/orders/${orderId}`);
    expect(
      (afterPayment.order as { status: string }).status,
      "recording the payment did not settle the order — the delivery step below would be testing a different order",
    ).toBe("paid");
    await call("deliver", "PATCH", `/admin/orders/${orderId}/status`, { status: "delivered" });

    // ---- invoice and refund ---------------------------------------------
    const readInvoice = async (step: string) =>
      (await call(step, "GET", `/me/orders/${orderId}/invoice`, undefined, buyer.cookie))
        .invoice as Record<string, unknown>;
    const issued = await readInvoice("invoice");
    expect(issued.invoiceNumber, "no invoice number was issued").toBeTruthy();

    await call("refund", "POST", `/admin/orders/${orderId}/refund`);

    // ---- the snapshot, on exact minor-unit integers (AC5) ----------------
    const moneyOf = (o: Record<string, unknown>) => ({
      subtotalCents: o.subtotalCents,
      discountCents: o.discountCents,
      vatCents: o.vatCents,
      shippingCents: o.shippingCents,
      totalCents: o.totalCents,
      walletAppliedCents: o.walletAppliedCents,
      paidCents: o.paidCents,
    });
    const orderBefore = (await call("order before", "GET", `/admin/orders/${orderId}`))
      .order as Record<string, unknown>;
    // Re-read AFTER the refund: the refund is part of the state whose
    // invariance is being asserted, and the invoice issued before it reports
    // `refundedCents: 0` by simple chronology.
    const invoiceBefore = await readInvoice("invoice after the refund");
    expect(
      invoiceBefore.invoiceNumber,
      "the refund re-issued the invoice under a different number",
    ).toBe(issued.invoiceNumber);

    // Every figure is an integer. A money assertion on a formatted string or a
    // rounded float is a money assertion that cannot fail, and this is the file
    // where that would go unnoticed longest.
    for (const [name, value] of Object.entries(moneyOf(orderBefore))) {
      expect(Number.isInteger(value), `${name} is not an integer: ${String(value)}`).toBe(true);
    }
    expect(
      Number(orderBefore.totalCents),
      "the order totals nothing — every comparison below would hold vacuously",
    ).toBeGreaterThan(0);

    // ---- AC6: the money that left and the record of it agree --------------
    // The refund attempt is the ledger row; `Order.refundedCents` is the running
    // total the invoice reports. There is no read endpoint for the attempt, so
    // it is read from the row — the criterion is that the two agree, and only
    // one of them has an HTTP surface.
    const attempts = await prisma.orderRefundAttempt.findMany({ where: { orderId } });
    expect(
      attempts.length,
      "no refund attempt was written. The order says REFUNDED and nothing records money leaving.",
    ).toBe(1);
    const attempt = attempts[0]!;
    expect(
      Number(invoiceBefore.refundedCents),
      "the invoice reports a refund of nothing on an order that was refunded",
    ).toBeGreaterThan(0);
    expect(
      Number(invoiceBefore.refundedCents),
      "the invoice and the refund ledger disagree about how much went back",
    ).toBe(attempt.amountMinor + attempt.refundedBeforeMinor);
    expect(attempt.currencyCode, "the refund left in a currency the order was not in").toBe(
      orderBefore.currency,
    );
    // The card leg only. The wallet portion goes back through
    // `effect.refund_to_wallet`, and asking the gateway for it would exceed
    // what it ever captured.
    expect(
      attempt.amountMinor,
      "the gateway was asked for more than the card ever captured",
    ).toBeLessThanOrEqual(Number(orderBefore.totalCents) - Number(orderBefore.walletAppliedCents));

    // An OPEN cart on a second piece, priced under the rules as they stand.
    // It is read again after the changes, and it is what makes the invariance
    // above mean something: without it, every assertion below is equally
    // consistent with none of the rule changes having applied at all, and AC2
    // would be proved by a no-op.
    const twin = await publishProduct(shop.typeId, rules.priceListId, "capstone-scarf");
    const onlooker = await buildCustomer(0, "capstone.onlooker@example.test");
    const openCart = await buildCart(onlooker.cookie, twin, ["CAP3"]);
    const readCart = async (step: string) =>
      (
        (await call(step, "GET", "/cart/", undefined, openCart)).cart as {
          money: Record<string, number>;
        }
      ).money;
    const cartBefore = await readCart("the open cart, under the old rules");

    // ---- now change every rule that produced the order --------------------
    await call("tax drops to 10%", "PATCH", `/admin/tax/rates/${shop.taxRateId}`, {
      components: [{ key: "iva", label: "IVA", percent: 10 }],
    });
    await call("the price list moves", "PUT", `/admin/entries/${product.id}/prices`, {
      currencyCode: "EUR",
      amountMinor: 50000,
      priceListId: rules.priceListId,
    });
    await call("the campaign doubles", "PATCH", `/admin/campaigns/${rules.campaignId}`, {
      value: 40,
    });
    await call("a coupon is withdrawn", "PATCH", `/admin/coupons/${rules.couponOneId}`, {
      isActive: false,
    });
    await call("the exchange rate moves", "POST", "/admin/currencies/EUR/rates", {
      toCode: "USD",
      rate: "2.5",
    });

    // ---- AC2: the placed order is a snapshot, not a view -----------------
    const orderAfter = (await call("order after", "GET", `/admin/orders/${orderId}`))
      .order as Record<string, unknown>;
    expect(
      moneyOf(orderAfter),
      "a rule change reached a placed order. Everything about it — what the customer agreed to, " +
        "what the invoice says, what a refund returns — has to be the numbers at the moment it " +
        "was placed, not the numbers the shop happens to have now.",
    ).toEqual(moneyOf(orderBefore));

    const invoiceAfter = (
      await call("invoice after", "GET", `/me/orders/${orderId}/invoice`, undefined, buyer.cookie)
    ).invoice as Record<string, unknown>;
    expect(invoiceAfter.totals, "the invoice re-priced itself").toEqual(invoiceBefore.totals);
    expect(invoiceAfter.taxBreakdown, "the invoice re-taxed itself").toEqual(
      invoiceBefore.taxBreakdown,
    );
    expect(invoiceAfter.refundedCents, "the refund changed value").toEqual(
      invoiceBefore.refundedCents,
    );

    // ---- AC4: a disabled feature is hidden AND refused --------------------
    // Two facts, asserted separately and deliberately not one. Hiding a feature
    // from the read is presentation; refusing it on write is enforcement, and a
    // shop that only does the first is a shop where the wallet still works for
    // anyone who kept the URL. The read is checked before AND after, because
    // "not in the list" is only evidence of hiding if it was in the list.
    // `/config/` answers with the payload itself rather than wrapping it — it
    // is the storefront's bootstrap and is ETag-cached whole.
    const publicFeatures = async (step: string) =>
      (await call(step, "GET", "/config/")).features as string[];
    expect(
      await publicFeatures("public config, wallet on"),
      "the wallet feature was never advertised, so its disappearance below proves nothing",
    ).toContain("wallet");

    // The same call, made twice, with only the switch changed between them. It
    // has to succeed first: a probe that is refused for its own reasons proves
    // nothing about the feature that was turned off underneath it. A wallet
    // ADJUSTMENT rather than a deposit, because a deposit opens a payment at
    // the gateway and would be testing the payment provider double.
    const topUp = () =>
      app.inject({
        method: "POST",
        url: `/admin/wallets/${buyer.walletId}/adjust`,
        headers: { cookie: admin.cookie },
        payload: { direction: "CREDIT", amountMinor: 100, reason: "feature probe" },
      });
    const probe = await topUp();
    expect(
      probe.statusCode,
      `the wallet write probe fails while the feature is ON: ${probe.body.slice(0, 300)}`,
    ).toBeLessThan(400);

    await call("disable the wallet", "PATCH", "/admin/features/wallet", { enabled: false });

    expect(
      await publicFeatures("public config, wallet off"),
      "a disabled feature is still advertised to the storefront",
    ).not.toContain("wallet");

    expect(
      (await topUp()).statusCode,
      "the wallet feature is off and a wallet write was still accepted — the switch hides the panel " +
        "and guards nothing.",
      // 404 exactly, and not merely "an error". The first version of this
      // assertion took any 4xx, and the probe it used carried one body field
      // too many — a 400 whether the feature was on or off. It passed with the
      // feature gate deleted from its route group, which is the one thing it
      // exists to catch. `featureGated` answers 404: a module that is off does
      // not exist, rather than existing and refusing.
    ).toBe(404);

    await call("re-enable the wallet", "PATCH", "/admin/features/wallet", { enabled: true });

    // ---- AC3: and the changes DID take effect -----------------------------
    const cartAfter = await readCart("the open cart, under the new rules");
    expect(
      cartAfter,
      "the same open cart priced identically before and after the tax rate, the list price, the " +
        "campaign, a coupon and the exchange rate all changed. Nothing was re-priced, so the " +
        "invariance asserted above is the invariance of a shop where nothing happened.",
    ).not.toEqual(cartBefore);
    // The whole shop is built over HTTP in one case: about ten seconds on the dev
    // machine and past the default fifteen on a loaded runner (pipeline 8044).
  }, 60_000);
});
