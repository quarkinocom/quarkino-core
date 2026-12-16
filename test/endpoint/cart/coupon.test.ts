import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../helpers/contract.js";
import { expectGone, expectPersisted } from "../../helpers/round-trip.js";
import { makeCoupon, makeCoupons } from "../../helpers/coupons.js";
import type { CartBody } from "./_fixtures.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { seedShop, setSaleRule, setFeature, makeProduct, openGuestCart, addLine, readCart } =
  await import("./_fixtures.js");

/**
 * Codes on a basket (M30 T30.12, #581).
 *
 * ## Three endpoints, and two of them share a handler
 *
 * `DELETE /cart/coupon` and `DELETE /cart/coupon/{code}` are the same
 * controller function, told apart only by whether `params.code` is present.
 * That is a compact design and a dangerous one: the failure mode is a path
 * parameter that goes missing and turns "remove this code" into "remove them
 * all", silently, for a customer who typed one code wrong. So the removal
 * scenarios assert what SURVIVES, never only what went — S12 and S14 would both
 * pass on a handler that emptied the basket if they checked the response status
 * alone.
 *
 * ## A refusal must attach nothing
 *
 * Every 422 here is also an assertion that `cart_coupons` is unchanged. A code
 * that is rejected but still recorded would discount the basket on the next
 * read, which is the version of this bug that reaches an invoice.
 *
 * ## Codes compound in application order
 *
 * `resolveCartDiscounts` evaluates each code against the cart as the codes
 * before it leave it, ordered by `appliedAt`. The arithmetic of that is held by
 * `test/integration/cart-api.test.ts` (two 50% codes leave a quarter standing),
 * and is deliberately not restated here — two tests of one rule disagree the
 * day the rule changes. What these scenarios own is the ENDPOINT contract: which
 * codes remain attached after each call, and whether the totals follow.
 *
 * ## The `coupons` feature reaches this surface — in two places (#839)
 *
 * 🔴 Turning "Coupons & discounts" off used to remove the admin screens and
 * nothing else: `POST /cart/coupon` was gated on `cart`, not on `coupons`, and
 * `resolveCartDiscounts` never asked. Every code already in the database kept
 * discounting baskets on an instance whose operator had switched discounts off.
 *
 * Both halves are asserted, because they fail independently and only one of
 * them is about money. S9 is the door — a 404, since a disabled feature behaves
 * as if it were never installed. S9b is the room: a cart that already carries
 * codes never comes back through the route, so the read path is where the
 * discount had to stop. S9c is the control that says the engine was switched
 * off rather than the catalogue destroyed.
 */
describe("POST /cart/coupon — put a code on the basket", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await setFeature("cart", true);
    await setFeature("coupons", true);
    await seedShop();
  });

  const body = (res: { json: () => unknown }) => res.json() as CartBody;
  const apply = (cookie: string, code: string) =>
    app.inject({ method: "POST", url: "/cart/coupon", headers: { cookie }, payload: { code } });

  /** A basket of one piece at `price`, plus the named codes. */
  async function basket(price = 100_000) {
    const product = await makeProduct(`p-${Math.random().toString(36).slice(2, 8)}`, price);
    const cookie = await openGuestCart(app);
    await addLine(app, cookie, product.id);
    return cookie;
  }

  it("S1 — a percentage code discounts the basket and is attached to the row", async () => {
    const cookie = await basket();
    await makeCoupon({
      data: { code: "TEN", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
    });

    const res = await apply(cookie, "TEN");
    expect(res.statusCode).toBe(200);
    const { cart } = body(res);
    expect(cart.coupons).toMatchObject([{ code: "TEN", discountMinor: 10_000 }]);
    expect(cart.money).toMatchObject({ discountMinor: 10_000, totalMinor: 90_000 });

    // Round-trip: the code is attached to the cart, not merely reported.
    await expectPersisted("cartCoupon", { cartId: cart.id });
    expect(body(await readCart(app, cookie)).cart.coupons).toHaveLength(1);
  });

  it("S2 — a second, different input: a fixed-amount code off a different basket", async () => {
    const cookie = await basket(80_000);
    await makeCoupon({
      data: { code: "FIVER", rules: [{ type: "FIXED", config: { cents: 5_000 } }] },
    });

    const res = await apply(cookie, "FIVER");
    expect(res.statusCode).toBe(200);
    expect(body(res).cart.money).toMatchObject({ discountMinor: 5_000, totalMinor: 75_000 });
  });

  it("S3 — the code is matched case-insensitively, as a customer types it", async () => {
    const cookie = await basket();
    await makeCoupon({
      data: { code: "SUMMER", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
    });

    const res = await apply(cookie, "summer");
    expect(res.statusCode).toBe(200);
    expect(body(res).cart.coupons.map((c) => c.code)).toEqual(["SUMMER"]);
  });

  it("S4 — an unknown code is a 422 and attaches nothing", async () => {
    const cookie = await basket();
    expectError(await apply(cookie, "NOPE"), 422);
    expect(await prisma.cartCoupon.count()).toBe(0);
    expect(body(await readCart(app, cookie)).cart.money.totalMinor).toBe(100_000);
  });

  it("S5 — an inactive code is refused exactly like an unknown one", async () => {
    const cookie = await basket();
    await makeCoupon({
      data: {
        code: "EXPIRED",
        isActive: false,
        rules: [{ type: "PERCENTAGE", config: { percent: 50 } }],
      },
    });

    // Same status and no hint that the code exists — a shop must not turn its
    // coupon endpoint into an oracle for which codes are real.
    expectError(await apply(cookie, "EXPIRED"), 422);
    expect(await prisma.cartCoupon.count()).toBe(0);
  });

  it("🔒 S5b — another organisation's code is refused exactly like an unknown one (#1076)", async () => {
    // Codes are unique across the instance and every storefront basket is
    // root's today — a public request carries no organisation. Beta minting a
    // code must not make it redeemable on a basket that is not beta's, and the
    // refusal must not say the code exists: a distinct answer is how one shop's
    // private promotion is enumerated from another's storefront.
    const beta = await prisma.organization.create({ data: { key: "beta-1076", name: "Beta" } });
    await makeCoupon({
      data: {
        code: "BETAONLY",
        organizationId: beta.id,
        rules: [
          { type: "PERCENTAGE", config: { percent: 30 }, conditions: { minSubtotalCents: 1 } },
        ],
      },
    });
    const cookie = await basket();

    const foreign = await apply(cookie, "BETAONLY");
    const unknown = await apply(cookie, "NOSUCHCODE");
    expectError(foreign, 422);
    expect(foreign.body).toBe(unknown.body);
    expect(await prisma.cartCoupon.count()).toBe(0);
    expect(body(await readCart(app, cookie)).cart.money.totalMinor).toBe(100_000);

    // The positive control: the basket's own organisation's code applies.
    await makeCoupon({
      data: { code: "ROOTOWN", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
    });
    expect((await apply(cookie, "ROOTOWN")).statusCode).toBe(200);
  });

  it("S6 — the same code twice is refused, and the first stays attached", async () => {
    const cookie = await basket();
    await makeCoupon({
      data: { code: "ONCE", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
    });
    expect((await apply(cookie, "ONCE")).statusCode).toBe(200);

    expectError(await apply(cookie, "once"), 422);
    expect(await prisma.cartCoupon.count()).toBe(1);
    expect(body(await readCart(app, cookie)).cart.money.discountMinor).toBe(10_000);
  });

  it("S7 — over the per-cart limit is refused and the basket is left alone", async () => {
    const cookie = await basket();
    await makeCoupons({
      data: [
        { code: "AAA", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
        { code: "BBB", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
      ],
    });
    await setSaleRule({ coupons_max_per_cart: 1 });

    expect((await apply(cookie, "AAA")).statusCode).toBe(200);
    const over = expectError(await apply(cookie, "BBB"), 422);
    // The refusal names the limit, or a customer cannot tell it from a bad code.
    expect(over.message).toContain("1");
    expect(await prisma.cartCoupon.count()).toBe(1);
  });

  it("S8 — a body with no code, an over-long code and a stray property are 400", async () => {
    const cookie = await basket();
    const post = (payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url: "/cart/coupon", headers: { cookie }, payload });

    expectValidationError(await post({}), "code");
    expectValidationError(await post({ code: "" }), "code");
    expectValidationError(await post({ code: "x".repeat(65) }), "code");
    expectValidationError(await post({ code: "OK", stack: true }));
    expect(await prisma.cartCoupon.count()).toBe(0);
  });

  it("S9 404 — the door closes with the coupons feature (#839)", async () => {
    // 🔴 INVERTED. `POST /cart/coupon` was gated on the `cart` feature and
    // `coupons` gated only the admin screens, so an instance that had turned
    // discounts off kept honouring every code in its database — with no panel
    // left to find them in, and no lever but `coupons_max_per_cart: 0`, a sale
    // rule nobody would connect with the feature they had just switched off.
    const cookie = await basket();
    await makeCoupon({
      data: { code: "STILL", rules: [{ type: "PERCENTAGE", config: { percent: 25 } }] },
    });
    await setFeature("coupons", false);

    const res = await apply(cookie, "STILL");

    // 404, not 403: a disabled feature behaves as if it were never installed
    // (M23 D3), so the route does not disclose that a coupon engine exists.
    expect(res.statusCode).toBe(404);
    expect(await prisma.cartCoupon.count()).toBe(0);
    // Nothing moved, which is the half that makes it money rather than a status.
    expect(body(await readCart(app, cookie)).cart.money.totalMinor).toBe(100_000);
  });

  it("S9b — a code ALREADY on the cart stops discounting when the feature goes off (#839)", async () => {
    // The half a route gate alone would miss, and the one the issue is really
    // about: a cart carrying codes never comes back through `POST /cart/coupon`.
    // Every read re-resolves, so that is where the money had to stop.
    const cookie = await basket();
    await makeCoupon({
      data: { code: "ALREADY", rules: [{ type: "PERCENTAGE", config: { percent: 25 } }] },
    });
    expect((await apply(cookie, "ALREADY")).statusCode).toBe(200);
    expect(body(await readCart(app, cookie)).cart.money.totalMinor).toBe(75_000);

    await setFeature("coupons", false);

    const after = body(await readCart(app, cookie));
    expect(after.cart.money.discountMinor, "a switched-off engine kept discounting").toBe(0);
    expect(after.cart.money.totalMinor).toBe(100_000);
    // Dropped through the mechanism a no-longer-eligible code already uses, and
    // DETACHED — a cart still listing a code worth nothing is the confusing
    // half of the same bug.
    expect(after.cart.couponsDropped).toEqual([
      { code: null, reason: "This code is no longer available." },
    ]);
    await expectGone("cartCoupon", {});
  });

  it("S9c — and it comes back when the feature does (#839)", async () => {
    // The control. The engine is switched off, not the codes deleted: an
    // operator who turns discounts back on must find their catalogue intact,
    // and a guard that achieved S9b by destroying coupons would pass it.
    const cookie = await basket();
    await makeCoupon({
      data: { code: "RETURNS", rules: [{ type: "PERCENTAGE", config: { percent: 25 } }] },
    });
    await setFeature("coupons", false);
    expect((await apply(cookie, "RETURNS")).statusCode).toBe(404);

    await setFeature("coupons", true);

    expect((await apply(cookie, "RETURNS")).statusCode).toBe(200);
    expect(body(await readCart(app, cookie)).cart.money.totalMinor).toBe(75_000);
  });

  it("🔴 S10 — a code that stops being eligible is dropped on read, in the caller's locale", async () => {
    const cookie = await basket();
    await makeCoupon({
      data: { code: "LAPSED", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
    });
    expect((await apply(cookie, "LAPSED")).statusCode).toBe(200);

    // The shop deactivates it while the basket sits open.
    await prisma.coupon.updateMany({ data: { isActive: false } });

    const en = body(await readCart(app, cookie));
    expect(en.cart.couponsDropped).toEqual([
      { code: "LAPSED", reason: "This code is not active." },
    ]);
    expect(en.cart.money.discountMinor, "a dropped code kept discounting").toBe(0);
    // Detached, not merely hidden — the next read has nothing left to drop.
    await expectGone("cartCoupon", {});

    // The reason is localized from a key, never a hardcoded English string.
    const cookie2 = await basket();
    await prisma.coupon.updateMany({ data: { isActive: true } });
    await apply(cookie2, "LAPSED");
    await prisma.coupon.updateMany({ data: { isActive: false } });
    const fa = body(await readCart(app, cookie2, "?locale=fa"));
    expect(fa.cart.couponsDropped[0]?.reason).toBe("این کد فعال نیست.");
  });

  it("🔴 S11 — with the cart feature off, applying denies the endpoint exists", async () => {
    const cookie = await basket();
    await makeCoupon({
      data: { code: "GATED", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
    });
    await setFeature("cart", false);
    expectError(await apply(cookie, "GATED"), 404);
    expect(await prisma.cartCoupon.count()).toBe(0);
  });
});

describe("DELETE /cart/coupon — clear every code", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await setFeature("cart", true);
    await seedShop();
  });

  const body = (res: { json: () => unknown }) => res.json() as CartBody;
  const clear = (cookie: string) =>
    app.inject({ method: "DELETE", url: "/cart/coupon", headers: { cookie } });

  /** The two codes, minted once — a code is unique, so two baskets share them. */
  async function mintCodes() {
    await makeCoupons({
      data: [
        { code: "HALF", rules: [{ type: "PERCENTAGE", config: { percent: 50 } }] },
        { code: "TENTH", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
      ],
    });
    await setSaleRule({ coupons_max_per_cart: 2 });
  }

  async function basketWithTwoCodes() {
    const product = await makeProduct(`two-${Math.random().toString(36).slice(2, 8)}`, 100_000);
    const cookie = await openGuestCart(app);
    await addLine(app, cookie, product.id);
    for (const code of ["HALF", "TENTH"]) {
      await app.inject({
        method: "POST",
        url: "/cart/coupon",
        headers: { cookie },
        payload: { code },
      });
    }
    return cookie;
  }

  it("S1 — every code comes off and the total returns to the undiscounted one", async () => {
    await mintCodes();
    const cookie = await basketWithTwoCodes();
    expect(await prisma.cartCoupon.count()).toBe(2);

    const res = await clear(cookie);
    expect(res.statusCode).toBe(200);
    expect(body(res).cart.coupons).toEqual([]);
    expect(body(res).cart.money).toMatchObject({ discountMinor: 0, totalMinor: 100_000 });
    await expectGone("cartCoupon", {});
  });

  it("S2 — a second, different input: clearing a basket that carries one code", async () => {
    const product = await makeProduct("single", 60_000);
    const cookie = await openGuestCart(app);
    await addLine(app, cookie, product.id);
    await makeCoupon({
      data: { code: "SOLO", rules: [{ type: "PERCENTAGE", config: { percent: 50 } }] },
    });
    await app.inject({
      method: "POST",
      url: "/cart/coupon",
      headers: { cookie },
      payload: { code: "SOLO" },
    });

    const res = await clear(cookie);
    expect(body(res).cart.coupons).toEqual([]);
    expect(body(res).cart.money.totalMinor).toBe(60_000);
    await expectGone("cartCoupon", {});
  });

  it("S3 — clearing a basket that carries no codes is a 200, not a 404", async () => {
    const product = await makeProduct("bare", 10_000);
    const cookie = await openGuestCart(app);
    await addLine(app, cookie, product.id);

    const res = await clear(cookie);
    // Idempotent: the customer's intent is "no codes on this basket", and that
    // is already true.
    expect(res.statusCode).toBe(200);
    expect(body(res).cart.coupons).toEqual([]);
  });

  it("🔴 S4 — clearing one basket leaves the neighbour's codes attached", async () => {
    await mintCodes();
    const mine = await basketWithTwoCodes();
    const theirs = await basketWithTwoCodes();
    expect(await prisma.cartCoupon.count()).toBe(4);

    await clear(mine);

    // 🔴 `removeCartCoupons` is scoped by cart id. Scoped by coupon id it would
    // strip every basket in the shop that carried the same code.
    expect(body(await readCart(app, mine)).cart.coupons).toEqual([]);
    expect(body(await readCart(app, theirs)).cart.coupons).toHaveLength(2);
    expect(await prisma.cartCoupon.count()).toBe(2);
  });

  it("🔴 S5 — with the cart feature off, clearing denies the endpoint exists", async () => {
    await mintCodes();
    const cookie = await basketWithTwoCodes();
    await setFeature("cart", false);
    expectError(await clear(cookie), 404);
    // The refusal removed nothing.
    expect(await prisma.cartCoupon.count()).toBe(2);
  });
});

describe("DELETE /cart/coupon/{code} — take one code off", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await setFeature("cart", true);
    await seedShop();
  });

  const body = (res: { json: () => unknown }) => res.json() as CartBody;
  const removeOne = (cookie: string, code: string) =>
    app.inject({ method: "DELETE", url: `/cart/coupon/${code}`, headers: { cookie } });

  /** The two codes, minted once — a code is unique, so two baskets share them. */
  async function mintCodes() {
    await makeCoupons({
      data: [
        { code: "HALF", rules: [{ type: "PERCENTAGE", config: { percent: 50 } }] },
        { code: "TENTH", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
      ],
    });
    await setSaleRule({ coupons_max_per_cart: 2 });
  }

  async function basketWithTwoCodes() {
    const product = await makeProduct(`pair-${Math.random().toString(36).slice(2, 8)}`, 100_000);
    const cookie = await openGuestCart(app);
    await addLine(app, cookie, product.id);
    for (const code of ["HALF", "TENTH"]) {
      await app.inject({
        method: "POST",
        url: "/cart/coupon",
        headers: { cookie },
        payload: { code },
      });
    }
    return cookie;
  }

  it("🔴 S1 — the named code goes and the OTHER one is still applied", async () => {
    await mintCodes();
    const cookie = await basketWithTwoCodes();

    const res = await removeOne(cookie, "HALF");
    expect(res.statusCode).toBe(200);

    // 🔴 What survives is the assertion. Both DELETE routes share one handler,
    // so a lost path parameter would empty the basket and still answer 200.
    const { cart } = body(res);
    expect(cart.coupons.map((c) => c.code)).toEqual(["TENTH"]);
    // The survivor's discount is recomputed against the FULL basket now that
    // the 50% code is gone — 10% of 100000, not 10% of what was left after it.
    expect(cart.coupons[0]?.discountMinor).toBe(10_000);
    expect(cart.money).toMatchObject({ discountMinor: 10_000, totalMinor: 90_000 });
    expect(await prisma.cartCoupon.count()).toBe(1);
  });

  it("S2 — a second, different input: removing the other one of the pair", async () => {
    await mintCodes();
    const cookie = await basketWithTwoCodes();

    const res = await removeOne(cookie, "TENTH");
    expect(res.statusCode).toBe(200);
    expect(body(res).cart.coupons.map((c) => c.code)).toEqual(["HALF"]);
    expect(body(res).cart.money).toMatchObject({ discountMinor: 50_000, totalMinor: 50_000 });
  });

  it("S3 — the code is matched case-insensitively here too", async () => {
    await mintCodes();
    const cookie = await basketWithTwoCodes();
    expect((await removeOne(cookie, "half")).statusCode).toBe(200);
    expect(body(await readCart(app, cookie)).cart.coupons.map((c) => c.code)).toEqual(["TENTH"]);
  });

  it("🔴 S4 — a code the basket is not carrying is a 404, never a 'remove them all'", async () => {
    await mintCodes();
    const cookie = await basketWithTwoCodes();
    await makeCoupon({
      data: { code: "OTHER", rules: [{ type: "PERCENTAGE", config: { percent: 5 } }] },
    });

    expectError(await removeOne(cookie, "OTHER"), 404);
    // 🔴 The refusal is the point: a typo in the path must not empty a
    // customer's codes. Both are still attached.
    expect(body(await readCart(app, cookie)).cart.coupons).toHaveLength(2);
    expect(await prisma.cartCoupon.count()).toBe(2);
  });

  it("S5 — a code that does not exist at all is the same 404", async () => {
    await mintCodes();
    const cookie = await basketWithTwoCodes();
    expectError(await removeOne(cookie, "NEVER-MINTED"), 404);
    expect(await prisma.cartCoupon.count()).toBe(2);
  });

  it("S6 — removing the same code twice is a 200 then a 404", async () => {
    await mintCodes();
    const cookie = await basketWithTwoCodes();
    expect((await removeOne(cookie, "HALF")).statusCode).toBe(200);
    expectError(await removeOne(cookie, "HALF"), 404);
    expect(body(await readCart(app, cookie)).cart.coupons.map((c) => c.code)).toEqual(["TENTH"]);
  });

  it("🔴 S7 — one basket's removal cannot detach the neighbour's copy of the code", async () => {
    await mintCodes();
    const mine = await basketWithTwoCodes();
    const theirs = await basketWithTwoCodes();

    await removeOne(mine, "HALF");

    expect(body(await readCart(app, mine)).cart.coupons.map((c) => c.code)).toEqual(["TENTH"]);
    expect(body(await readCart(app, theirs)).cart.coupons.map((c) => c.code)).toEqual([
      "HALF",
      "TENTH",
    ]);
  });

  it("🔴 S8 — with the cart feature off, the removal denies the endpoint exists", async () => {
    await mintCodes();
    const cookie = await basketWithTwoCodes();
    await setFeature("cart", false);
    expectError(await removeOne(cookie, "HALF"), 404);
    expect(await prisma.cartCoupon.count()).toBe(2);
  });
});
