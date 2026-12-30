import { makeCoupon } from "../helpers/coupons.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

/**
 * M29 T29.17c — pay with store credit at checkout, and the four wallet workflow
 * effects. Proves the money-safety the owner insisted on: the card is charged
 * only for what the wallet did not cover (AC4); a fully covered order settles
 * with no PaymentIntent at all (AC5); two concurrent checkouts on one balance
 * cannot both win (AC2); refunds return the store-credit portion (AC6); cashback
 * is paid once, on the NEW money only, never on the wallet-paid portion (AC7); a
 * wrong-currency wallet is refused (AC8); and the whole thing is inert when the
 * feature is off (AC9). No money is ever created and nothing is charged twice.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockStripe = vi.hoisted(() => ({
  createPaymentIntent: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  getPublishableKey: vi.fn(() => "pk_test_123"),
  refundPaymentIntent: vi.fn(),
  constructWebhookEvent: vi.fn(),
}));
vi.mock("../../src/lib/stripe/stripe.js", () => mockStripe);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { shippingFixture } = await import("../fixtures/shipping.js");
const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { createOrderFromCart } = await import("../../src/services/checkout/checkout.service.js");
const { findCartByToken, findCartByUserId } =
  await import("../../src/repositories/cart/cart.repository.js");
const { handleStripeEvent } = await import("../../src/services/payments/stripe-webhook.service.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { takeOrderOutOfCart } = await import("../../src/repositories/cart/cart.repository.js");
const walletRepo = await import("../../src/repositories/wallet/wallet.repository.js");
const { walletApi } = await import("../../src/modules/wallet/public/api.js");
const { sweepExpiredHolds } = await import("../../src/services/wallet/hold-sweep.service.js");

describe("wallet at checkout (T29.17c)", () => {
  let app: FastifyInstance;
  let pickupMethodId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    fakeRedis.store.clear();
    vi.clearAllMocks();
    mockStripe.createPaymentIntent.mockResolvedValue({
      id: "pi_1",
      clientSecret: "cs_secret_1",
      status: "requires_payment_method",
    });
    mockStripe.refundPaymentIntent.mockResolvedValue({ id: "re_1", status: "succeeded" });
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.country.create({ data: { code: "IT", name: "Italy", isEu: true } });
    pickupMethodId = (await shippingFixture()).methods.pickup;
    await enableWallet();
  });

  async function enableWallet() {
    await prisma.featureFlag.upsert({
      where: { key: "wallet" },
      update: { enabled: true },
      create: { key: "wallet", enabled: true },
    });
    await bustFeatureStatesCache();
  }

  /**
   * Set the shop's wallet sale rules on the product type's `config.sale.values`.
   *
   * `Prisma.InputJsonObject` rather than `Record<string, unknown>`: a Json column
   * will not accept `undefined` as a property value, and the looser type claims
   * it will.
   */
  async function setSaleValues(values: Prisma.InputJsonObject) {
    await prisma.contentType.upsert({
      where: { key: "product" },
      update: { config: { sale: { enabled: true, values } } },
      create: {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
        config: { sale: { enabled: true, values } },
      },
    });
    await bustSaleRules("product");
  }

  async function makeProduct(slug: string, priceCents: number) {
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        status: "PUBLISHED",
        data: { price_cents: priceCents, availability: "in_stock", reference: `REF-${slug}` },
      },
    });
  }

  /** A customer with a default EUR wallet already carrying `balanceMinor`. */
  async function makeCustomerWithBalance(balanceMinor: number, email = "buyer@x.com") {
    const user = await prisma.user.create({ data: { email } });
    const wallet = await walletRepo.ensureWallet({
      ownerUserId: user.id,
      currencyCode: "EUR",
      code: "main-eur",
      title: "Store credit",
      isDefault: true,
    });
    if (balanceMinor > 0) {
      await walletRepo.appendEntry({
        walletId: wallet.id,
        direction: "CREDIT",
        amountMinor: balanceMinor,
        kind: "ADMIN_ADJUST",
        reason: "seed",
      });
    }
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    return { user, wallet, cookie };
  }

  async function cartWith(cookie: string, productId: string): Promise<string> {
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId },
    });
    const cart = await app.inject({ method: "GET", url: "/cart", headers: { cookie } });
    const token = cart.cookies.find((c) => c.name === "cart_token")?.value;
    return token ?? "";
  }

  const availableOf = async (walletId: string) =>
    (await walletRepo.getWalletSummary(walletId))?.availableMinor ?? -1;

  it("full coverage settles with no PaymentIntent, straight to paid (AC5)", async () => {
    const { wallet, cookie } = await makeCustomerWithBalance(60000);
    const product = await makeProduct("bag", 50000);
    await cartWith(cookie, product.id);

    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { shippingMethodId: pickupMethodId, consentAccepted: true, useWallet: true },
    });
    expect(res.statusCode).toBe(201);
    const order = res.json().order;
    expect(order.paymentStatus).toBe("PAID");
    expect(order.status).toBe("paid");
    expect(order.walletAppliedCents).toBe(50000);

    // No card was charged, and the wallet is down by exactly the total.
    expect(mockStripe.createPaymentIntent).not.toHaveBeenCalled();
    const dbOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(dbOrder.paymentIntentId).toBeNull();
    expect(await availableOf(wallet.id)).toBe(10000);
    const hold = await prisma.walletHold.findFirstOrThrow({ where: { orderId: null } });
    expect(hold.status).toBe("SETTLED");
    expect(
      await prisma.walletLedgerEntry.count({
        where: { walletId: wallet.id, kind: "ORDER_PAYMENT", direction: "DEBIT" },
      }),
    ).toBe(1);
  });

  /**
   * M80 T80.3. The hold's key is the cart's, so a retried checkout is handed
   * the hold it placed. When the order could not be created that hold is
   * released, and the retry was handed it back, released: an order holding
   * nothing, which could never be paid.
   */
  it("a checkout retried after its order could not be created pays from a new hold", async () => {
    const { wallet, cookie } = await makeCustomerWithBalance(60000);
    const product = await makeProduct("bag", 50000);
    await cartWith(cookie, product.id);
    const cart = await prisma.cart.findFirstOrThrow();

    // What the failed attempt left: its hold, released.
    const { hold: first } = await walletRepo.placeHold({
      walletId: wallet.id,
      amountMinor: 50000,
      kind: "ORDER_PAYMENT",
      idempotencyKey: `wallet-hold:cart:${cart.id}`,
    });
    await walletRepo.releaseHold(first.id);

    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { shippingMethodId: pickupMethodId, consentAccepted: true, useWallet: true },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    expect(res.json().order).toMatchObject({ paymentStatus: "PAID", walletAppliedCents: 50000 });
    expect(await availableOf(wallet.id)).toBe(10000);
    // 🔴 F-130: paid, so the basket no longer offers to buy it again.
    expect(await prisma.cartLine.count()).toBe(0);
    const holds = await prisma.walletHold.findMany({ orderBy: { createdAt: "asc" } });
    expect(holds.map((hold) => hold.status)).toEqual(["RELEASED", "SETTLED"]);
    expect(holds[1]!.idempotencyKey).toBe(`wallet-hold:cart:${cart.id}:after:${first.id}`);
  });

  /**
   * A customer's cart is one row for every purchase, and each leaves a resolved
   * hold behind. The key was looked for past eight of them at most, so the
   * ninth purchase was refused, and each one after it, for good.
   */
  describe("🔴 a cart that has paid with store credit before", () => {
    // The service, not the route: the route allows fewer presses a minute than this makes.
    const pay = async (userId: string) =>
      createOrderFromCart(
        (await findCartByUserId(userId, ROOT_ORGANIZATION_ID))!,
        { shippingMethodId: pickupMethodId, consentAccepted: true, useWallet: true },
        userId,
      );
    afterEach(() => {
      vi.restoreAllMocks();
    });
    /** `count` resolved holds as rc.5 leaves them: chained, and noted nowhere. */
    async function chainOf(cartId: string, walletId: string, count: number): Promise<string> {
      let key = `wallet-hold:cart:${cartId}`;
      for (let i = 0; i < count; i += 1) {
        const { hold } = await walletRepo.placeHold({
          walletId,
          amountMinor: 1000,
          kind: "ORDER_PAYMENT",
          idempotencyKey: key,
        });
        await walletRepo.releaseHold(hold.id);
        key = `wallet-hold:cart:${cartId}:after:${hold.id}`;
      }
      return key;
    }

    it("pays for the ninth purchase and the ones after it, each at the cost of the second", async () => {
      const { user, wallet, cookie } = await makeCustomerWithBalance(100000);
      const lookups = vi.spyOn(walletApi, "findHold");
      const asked: number[] = [];
      for (let n = 1; n <= 11; n += 1) {
        await cartWith(cookie, (await makeProduct(`piece-${n}`, 1000)).id);
        lookups.mockClear();
        await expect(pay(user.id), `purchase ${n}`).resolves.toBeDefined();
        asked.push(lookups.mock.calls.length);
      }
      expect(await prisma.cart.count()).toBe(1);
      expect(await prisma.order.count({ where: { paymentStatus: "PAID" } })).toBe(11);
      expect(await availableOf(wallet.id)).toBe(89000);
      expect(asked).toEqual([1, ...Array<number>(10).fill(2)]);
    });

    it("goes on from a chain made before the cart noted its key, longer than the old limit", async () => {
      const { user, wallet, cookie } = await makeCustomerWithBalance(60000);
      await cartWith(cookie, (await makeProduct("bag", 50000)).id);
      const cart = await prisma.cart.findFirstOrThrow();
      const next = await chainOf(cart.id, wallet.id, 12);
      await pay(user.id);
      const hold = await prisma.walletHold.findUniqueOrThrow({ where: { idempotencyKey: next } });
      expect(hold.status).toBe("SETTLED");
      const after = await prisma.cart.findUniqueOrThrow({ where: { id: cart.id } });
      expect(after.walletHoldKey).toBe(next);
    });

    it("a noted key the chain has passed (a release before this one ran meanwhile) is walked on from", async () => {
      const { user, wallet, cookie } = await makeCustomerWithBalance(60000);
      await cartWith(cookie, (await makeProduct("bag", 50000)).id);
      const cart = await prisma.cart.findFirstOrThrow();
      const next = await chainOf(cart.id, wallet.id, 3);
      await prisma.cart.update({
        where: { id: cart.id },
        data: { walletHoldKey: `wallet-hold:cart:${cart.id}` },
      });
      await pay(user.id);
      expect(
        await prisma.walletHold.findUniqueOrThrow({ where: { idempotencyKey: next } }),
      ).toMatchObject({ status: "SETTLED" });
    });

    it("two presses at once, past the old limit, place one hold between them", async () => {
      const { user, wallet, cookie } = await makeCustomerWithBalance(200000);
      await cartWith(cookie, (await makeProduct("bag", 50000)).id);
      const cart = await prisma.cart.findFirstOrThrow();
      const next = await chainOf(cart.id, wallet.id, 9);
      // Both have read the key before either places its hold.
      const real = walletApi.hold;
      let arrived = 0;
      let open!: () => void;
      let atItsHold!: () => void;
      const both = new Promise<void>((resolve) => (open = resolve));
      const firstArrived = new Promise<void>((resolve) => (atItsHold = resolve));
      const hold = vi.spyOn(walletApi, "hold").mockImplementation(async (...args) => {
        arrived += 1;
        if (arrived === 1) atItsHold();
        if (arrived === 2) open();
        await both;
        return real(...args);
      });
      // The second is pressed once the first has its piece: pressed at the very same moment, one of
      // them may be refused the piece, never come to a hold, and leave the other waiting for it.
      const first = pay(user.id);
      await Promise.race([firstArrived, first]);
      const answers = await Promise.allSettled([first, pay(user.id)]);
      expect(hold.mock.calls.map(([input]) => input.idempotencyKey)).toEqual([next, next]);
      expect(answers.some((answer) => answer.status === "fulfilled")).toBe(true);
      expect(await prisma.walletHold.count()).toBe(10);
      expect(await availableOf(wallet.id)).toBe(150000);
    });
  });

  it("🔴 F-130: a paid order takes its pieces and its code out of the basket", async () => {
    const { user, cookie } = await makeCustomerWithBalance(60000);
    await cartWith(cookie, (await makeProduct("bag", 50000)).id);
    const [used, spare] = [
      await makeCoupon({
        data: {
          code: "TEN",
          isActive: true,
          rules: [{ type: "PERCENTAGE", config: { percent: 10 } }],
        },
      }),
      await makeCoupon({ data: { code: "SPARE", isActive: true, rules: [] } }),
    ];
    const applied = await app.inject({
      method: "POST",
      url: "/cart/coupon",
      headers: { cookie },
      payload: { code: used.code },
    });
    expect(applied.statusCode, applied.body).toBe(200);

    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { shippingMethodId: pickupMethodId, consentAccepted: true, useWallet: true },
    });
    expect(res.json().order).toMatchObject({ paymentStatus: "PAID", totalCents: 45000 });
    const basket = await prisma.cart.findFirstOrThrow({
      where: { userId: user.id },
      include: { lines: true, coupons: true },
    });
    expect(basket).toMatchObject({ lines: [], coupons: [] });

    // A code the order did not use is the basket's still.
    await prisma.cartCoupon.create({ data: { cartId: basket.id, couponId: spare.id } });
    const { id } = await prisma.order.findFirstOrThrow();
    await prisma.$transaction((tx) => takeOrderOutOfCart(basket.id, { id, lines: [] }, tx));
    expect(await prisma.cartCoupon.count({ where: { cartId: basket.id } })).toBe(1);
  });

  it("🔴 F-131: a checkout that fails leaves the store credit another run of it holds", async () => {
    const { wallet, cookie } = await makeCustomerWithBalance(120000);
    await cartWith(cookie, (await makeProduct("bag", 50000)).id);
    const cart = await prisma.cart.findFirstOrThrow();
    const checkout = () =>
      app.inject({
        method: "POST",
        url: "/checkout",
        headers: { cookie },
        payload: { shippingMethodId: pickupMethodId, consentAccepted: true, useWallet: true },
      });
    // The other checkout of this basket placed the hold the two share.
    const { hold } = await walletRepo.placeHold({
      walletId: wallet.id,
      amountMinor: 50000,
      kind: "ORDER_PAYMENT",
      idempotencyKey: `wallet-hold:cart:${cart.id}`,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const statusOf = async (id: string) =>
      (await prisma.walletHold.findUniqueOrThrow({ where: { id } })).status;

    // This one cannot write its order.
    await prisma.$executeRawUnsafe(
      `ALTER TABLE orders ADD CONSTRAINT f131 CHECK (email <> 'buyer@x.com')`,
    );
    try {
      expect((await checkout()).statusCode).toBeGreaterThanOrEqual(400);
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE orders DROP CONSTRAINT f131`);
    }
    expect(await statusOf(hold.id)).toBe("ACTIVE");

    // Nor may the one that placed it give it back once an order rests on it.
    await prisma.$transaction((tx) => walletRepo.keepHoldInTx(tx, hold.id));
    await walletApi.releaseUnlessKept(hold.id);
    expect(await statusOf(hold.id)).toBe("ACTIVE");
  });

  /**
   * #1378. The hold is placed before the order exists. A process that died
   * between the two left it active for good, because it was placed with no
   * expiry: the customer's balance stayed reduced until somebody released it
   * by hand. It now carries the wallet's expiry until the order is written,
   * and the order takes it onto its own clock in the same transaction.
   */
  it("the hold carries an expiry until its order exists, and none once it does", async () => {
    const { wallet, cookie } = await makeCustomerWithBalance(20000);
    const product = await makeProduct("bag", 50000);
    await cartWith(cookie, product.id);
    const placed = vi.spyOn(walletApi, "hold");

    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { shippingMethodId: pickupMethodId, consentAccepted: true, useWallet: true },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    expect(res.json().order.paymentStatus).not.toBe("PAID");

    // As it was placed: good for a while, and no longer.
    const { hold: asPlaced } = (await placed.mock.results[0]!.value) as {
      hold: { id: string; expiresAt: Date | null };
    };
    expect(asPlaced.expiresAt, "the hold was placed with no expiry").toBeInstanceOf(Date);
    expect(asPlaced.expiresAt!.getTime()).toBeGreaterThan(Date.now());

    // As the order holds it: active, on the order's clock, and the sweep
    // passes it by however long the customer takes to pay.
    const held = await prisma.walletHold.findUniqueOrThrow({ where: { id: asPlaced.id } });
    expect([held.status, held.expiresAt]).toEqual(["ACTIVE", null]);
    const yearLater = new Date(Date.now() + 365 * 24 * 3600_000);
    expect(await sweepExpiredHolds(yearLater)).toEqual({ released: 0, resolvedMeanwhile: 0 });
    expect(await availableOf(wallet.id)).toBe(0);
    placed.mockRestore();
  });

  it("a hold left by a checkout that died is given back by the sweep, and the next checkout pays from a new one", async () => {
    const { wallet, cookie } = await makeCustomerWithBalance(60000);
    const product = await makeProduct("bag", 50000);
    await cartWith(cookie, product.id);
    const cart = await prisma.cart.findFirstOrThrow();

    // What a checkout places, and then no order: the process is gone.
    const { hold: orphan } = await walletApi.hold({
      owner: { userId: wallet.ownerUserId!, walletId: wallet.id },
      currencyCode: "EUR",
      amountMinor: 50000,
      kind: "order_payment",
      reference: { type: "cart", id: cart.id },
      reason: "checkout",
      idempotencyKey: `wallet-hold:cart:${cart.id}`,
    });
    expect(await availableOf(wallet.id)).toBe(10000);

    const afterItsTime = new Date(orphan.expiresAt!.getTime() + 1);
    expect(await sweepExpiredHolds(afterItsTime)).toEqual({ released: 1, resolvedMeanwhile: 0 });
    expect(await sweepExpiredHolds(afterItsTime), "a second run released it again").toEqual({
      released: 0,
      resolvedMeanwhile: 0,
    });
    expect(await availableOf(wallet.id)).toBe(60000);

    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { shippingMethodId: pickupMethodId, consentAccepted: true, useWallet: true },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    expect(res.json().order).toMatchObject({ paymentStatus: "PAID", walletAppliedCents: 50000 });
    expect(await availableOf(wallet.id)).toBe(10000);
  });

  it("an order is not written on a hold that was given back first", async () => {
    const { wallet } = await makeCustomerWithBalance(60000);
    const { hold } = await walletRepo.placeHold({
      walletId: wallet.id,
      amountMinor: 50000,
      kind: "ORDER_PAYMENT",
      expiresAt: new Date(Date.now() - 1000),
    });
    await sweepExpiredHolds();

    await expect(
      prisma.$transaction((tx) => walletApi.keepOpenInTx(tx, hold.id)),
    ).rejects.toMatchObject({ statusCode: 409, messageKey: "wallet.hold_not_active" });
    const after = await prisma.walletHold.findUniqueOrThrow({ where: { id: hold.id } });
    expect(after.status).toBe("RELEASED");
    expect(after.expiresAt).not.toBeNull();
  });

  it("a checkout whose cart has a hold for another amount still running is refused, not handed that hold", async () => {
    const { wallet, cookie } = await makeCustomerWithBalance(100000);
    const product = await makeProduct("bag", 50000);
    await cartWith(cookie, product.id);
    const cart = await prisma.cart.findFirstOrThrow();

    // Another request for this cart, mid-flight, when the basket came to less.
    // It may be about to create its order, so it is not released from here;
    // and its hold is not this checkout's, which asks for 500.00.
    const { hold: running } = await walletRepo.placeHold({
      walletId: wallet.id,
      amountMinor: 30000,
      kind: "ORDER_PAYMENT",
      idempotencyKey: `wallet-hold:cart:${cart.id}`,
    });

    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { shippingMethodId: pickupMethodId, consentAccepted: true, useWallet: true },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(409);
    expect(res.json().error.key).toBe("wallet.idempotency_mismatch");
    expect(await prisma.order.count()).toBe(0);
    const holds = await prisma.walletHold.findMany();
    expect(holds.map((hold) => [hold.id, hold.status])).toEqual([[running.id, "ACTIVE"]]);
  });

  it("partial coverage charges the card for the remainder and records both tenders (AC4)", async () => {
    const { wallet, cookie } = await makeCustomerWithBalance(20000);
    const product = await makeProduct("ring", 50000);
    await cartWith(cookie, product.id);

    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { shippingMethodId: pickupMethodId, consentAccepted: true, useWallet: true },
    });
    expect(res.statusCode).toBe(201);
    const order = res.json().order;
    expect(order.paymentStatus).toBe("PENDING");
    expect(order.walletAppliedCents).toBe(20000);

    // The balance is held (blocked) but not yet spent.
    expect(await availableOf(wallet.id)).toBe(0);
    let hold = await prisma.walletHold.findFirstOrThrow();
    expect(hold.status).toBe("ACTIVE");

    // The card is charged only for the €300 remainder.
    const pay = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/pay`,
      headers: { cookie },
    });
    expect(pay.statusCode).toBe(200);
    expect(mockStripe.createPaymentIntent).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 30000 }),
    );

    // The Stripe success webhook settles the order: the hold becomes a debit.
    await handleStripeEvent({
      id: "evt_1",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_1",
          // What Stripe says it received, the remainder the card was asked
          // for: the settlement compares it (M81 T81.8).
          amount_received: 30000,
          currency: "eur",
          metadata: { orderId: order.id },
        },
      },
    });
    const settled = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(settled.paymentStatus).toBe("PAID");
    hold = await prisma.walletHold.findFirstOrThrow();
    expect(hold.status).toBe("SETTLED");
    const summary = await walletRepo.getWalletSummary(wallet.id);
    expect(summary?.settledMinor).toBe(0); // 20000 credited − 20000 spent
  });

  it("two concurrent checkouts on one balance: exactly one wins, no overdraw (AC2)", async () => {
    const { user, wallet } = await makeCustomerWithBalance(50000);
    const productA = await makeProduct("a", 50000);
    const productB = await makeProduct("b", 50000);
    // Two independent (guest) baskets, both paid by the SAME wallet.
    const makeGuestCart = async (productId: string): Promise<string> => {
      const start = await app.inject({ method: "GET", url: "/cart" });
      const token = start.cookies.find((c) => c.name === "cart_token")!.value;
      await app.inject({
        method: "POST",
        url: "/cart/lines",
        headers: { cookie: `cart_token=${token}` },
        payload: { productId },
      });
      return token;
    };
    const cartA = await findCartByToken(await makeGuestCart(productA.id), ROOT_ORGANIZATION_ID);
    const cartB = await findCartByToken(await makeGuestCart(productB.id), ROOT_ORGANIZATION_ID);

    const body = { shippingMethodId: pickupMethodId, consentAccepted: true, useWallet: true };
    const results = await Promise.allSettled([
      createOrderFromCart(cartA!, body, user.id),
      createOrderFromCart(cartB!, body, user.id),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    // The balance is spent exactly once and never went negative.
    const summary = await walletRepo.getWalletSummary(wallet.id);
    expect(summary?.settledMinor).toBe(0);
    expect(summary!.settledMinor).toBeGreaterThanOrEqual(0);
    expect(
      await prisma.walletLedgerEntry.count({
        where: { direction: "DEBIT", kind: "ORDER_PAYMENT" },
      }),
    ).toBe(1);
  });

  it("a second checkout after the balance is already held is refused, not silently carded (AC2)", async () => {
    // The concurrent test above only exercises the defective path when the loser
    // happens to read the balance AFTER the winner's hold commits — which is why
    // BUG-WALLET-02 presented as an intermittent failure and why a green run of
    // it proved nothing. This states the same rule deterministically.
    //
    // Before the fix the second checkout read availableMinor = 0, skipped the
    // wallet block entirely and completed as an ordinary card order: two winners,
    // and a customer who asked to pay from their balance charged to their card
    // instead without being told.
    const { user, wallet } = await makeCustomerWithBalance(50000);
    const productA = await makeProduct("seq-a", 50000);
    const productB = await makeProduct("seq-b", 50000);
    const guestCart = async (productId: string): Promise<string> => {
      const start = await app.inject({ method: "GET", url: "/cart" });
      const token = start.cookies.find((c) => c.name === "cart_token")!.value;
      await app.inject({
        method: "POST",
        url: "/cart/lines",
        headers: { cookie: `cart_token=${token}` },
        payload: { productId },
      });
      return token;
    };
    const cartA = await findCartByToken(await guestCart(productA.id), ROOT_ORGANIZATION_ID);
    const cartB = await findCartByToken(await guestCart(productB.id), ROOT_ORGANIZATION_ID);
    const body = { shippingMethodId: pickupMethodId, consentAccepted: true, useWallet: true };

    await createOrderFromCart(cartA!, body, user.id);
    await expect(createOrderFromCart(cartB!, body, user.id)).rejects.toMatchObject({
      statusCode: 409,
    });

    // And the balance really is spent once, by the winner only.
    const summary = await walletRepo.getWalletSummary(wallet.id);
    expect(summary?.availableMinor).toBe(0);
    expect(
      await prisma.walletLedgerEntry.count({ where: { direction: "DEBIT" } }),
    ).toBeLessThanOrEqual(1);
  });

  it("a wrong-currency wallet is refused (AC8), and the feature off ignores wallet input (AC9)", async () => {
    // AC8 — an explicit USD wallet against a EUR order.
    const { user, cookie } = await makeCustomerWithBalance(10000, "usd@x.com");
    await prisma.currency.create({
      data: { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2 },
    });
    const usdWallet = await walletRepo.ensureWallet({
      ownerUserId: user.id,
      currencyCode: "USD",
      code: "main-usd",
      title: "USD credit",
    });
    const product = await makeProduct("watch", 40000);
    await cartWith(cookie, product.id);
    const mismatch = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: {
        shippingMethodId: pickupMethodId,
        consentAccepted: true,
        useWallet: true,
        walletId: usdWallet.id,
      },
    });
    expect(mismatch.statusCode).toBe(422);

    // AC9 — with the feature off, useWallet is ignored: a normal PENDING order,
    // nothing applied and nothing held.
    await prisma.featureFlag.update({ where: { key: "wallet" }, data: { enabled: false } });
    await bustFeatureStatesCache();
    const off = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { shippingMethodId: pickupMethodId, consentAccepted: true, useWallet: true },
    });
    expect(off.statusCode).toBe(201);
    expect(off.json().order.walletAppliedCents).toBe(0);
    expect(off.json().order.paymentStatus).toBe("PENDING");
    expect(await prisma.walletHold.count()).toBe(0);
  });

  it("refund returns the store-credit portion to the wallet, once (AC6)", async () => {
    const { user, wallet } = await makeCustomerWithBalance(0, "refund@x.com");
    // A paid order that spent €30 of store credit (the hold already settled).
    await walletRepo.appendEntry({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 3000,
      kind: "ADMIN_ADJUST",
      reason: "seed",
    });
    await walletRepo.appendEntry({
      walletId: wallet.id,
      direction: "DEBIT",
      amountMinor: 3000,
      kind: "ORDER_PAYMENT",
      reason: "paid",
    });
    const order = await createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: user.id,
      email: "refund@x.com",
      stateKey: "paid",
      subtotalCents: 10000,
      discountCents: 0,
      shippingCents: 0,
      totalCents: 10000,
      netCents: 8197,
      vatCents: 1803,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "PRIVATE_PICKUP",
      walletId: wallet.id,
      walletAppliedCents: 3000,
      lines: [{ title: "Item", unitPriceCents: 10000 }],
    });
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentStatus: "PAID", paymentIntentId: "pi_refund" },
    });

    await transitionOrder(order.id, "refunded", { kind: "system", reason: "test" });

    // The card portion (€70) went back through Stripe; the wallet portion (€30)
    // came back as store credit, exactly once. Since #573 the refund claim's own
    // idempotency key travels with the card call, and it is derived from the
    // CARD amount — the wallet portion was never captured by Stripe.
    expect(mockStripe.refundPaymentIntent).toHaveBeenCalledWith(
      "pi_refund",
      7000,
      `refund:order:${order.id}:0:7000`,
    );
    const credit = await prisma.walletLedgerEntry.findMany({
      where: { walletId: wallet.id, kind: "ORDER_REFUND", direction: "CREDIT" },
    });
    expect(credit).toHaveLength(1);
    expect(credit[0]?.amountMinor).toBe(3000);
    expect(credit[0]?.orderId).toBe(order.id);
    expect((await walletRepo.getWalletSummary(wallet.id))?.settledMinor).toBe(3000);
  });

  it("cashback pays once, on the NET (non-wallet) paid amount only (AC7)", async () => {
    await setSaleValues({
      wallet_cashback_enabled: true,
      wallet_cashback_percent: 5,
      wallet_cashback_state: "delivered",
    });
    const { user, wallet } = await makeCustomerWithBalance(0, "cash@x.com");
    // €100 order, €40 of it paid from the wallet → cashback is 5% of the €60 of
    // NEW money = €3, never 5% of €100.
    const order = await createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: user.id,
      email: "cash@x.com",
      stateKey: "out_for_delivery",
      subtotalCents: 10000,
      discountCents: 0,
      shippingCents: 0,
      totalCents: 10000,
      netCents: 8197,
      vatCents: 1803,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "PRIVATE_PICKUP",
      walletId: wallet.id,
      walletAppliedCents: 4000,
      lines: [{ title: "Item", unitPriceCents: 10000 }],
    });

    // An overpayment given back was no sale, and takes nothing off it (#79).
    await prisma.order.update({ where: { id: order.id }, data: { refundedCents: 1000 } });
    await prisma.orderRefundAttempt.create({
      data: {
        orderId: order.id,
        outcome: "SUCCEEDED",
        amountMinor: 1000,
        pastTotalMinor: 1000,
        currencyCode: "EUR",
        refundedBeforeMinor: 0,
        providerKey: "cash",
        providerRef: "by-hand:test",
        idempotencyKey: `refund:test:${order.id}`,
      },
    });

    await transitionOrder(order.id, "delivered", { kind: "system", reason: "test" });

    const cashback = await prisma.walletLedgerEntry.findMany({
      where: { walletId: wallet.id, kind: "CASHBACK", direction: "CREDIT" },
    });
    expect(cashback).toHaveLength(1);
    expect(cashback[0]?.amountMinor).toBe(300); // 5% of the €60 net paid
  });
});
