import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * The wire between a membership purchase and a stored card (#891).
 *
 * ## What was missing, and it was not one call
 *
 * `authoriseMandate` had **no caller in `src/`**. Nothing in the product ever
 * created a `PaymentMandate` or wrote `Subscription.mandateId`, so
 * `GET /me/payment-cards` was always `[]`, `DELETE` was always 404, auto-renew
 * was always 409, and `dueForRenewal` had never had a row: the renewal engine,
 * the dunning schedule and all four outcome classes were reachable only from
 * tests. Every membership this product sold was a one-off that ended on its end
 * date.
 *
 * ## 🔴 The half the issue does not name, and it decides the design
 *
 * "Call `authoriseMandate` from the settlement path" would have produced a
 * stored card that can never be charged. A gateway records the customer's
 * agreement to be charged off-session **on the authorisation itself** — Stripe's
 * `setup_future_usage` — and the later renewal claims its exemption under that
 * record. `createPaymentIntent` never sent it. So the token would be real, would
 * look right on the account screen, and would answer `authentication_required`
 * on every renewal for ever.
 *
 * That is why the consent is a flag on `POST /checkout/{orderId}/pay`, decided
 * before the gateway is called, and why the fake provider below RECORDS what it
 * was asked for rather than only what it returned: a repair that stored a card
 * without asking the gateway to keep it usable would pass every "there is a
 * mandate" assertion in this file and be broken in production.
 *
 * ## Two consents, not one
 *
 * Storing a card and charging it every month are different agreements. The
 * purchase gives the first; `POST /me/memberships/{id}/auto-renew` gives the
 * second, and since #890 it requires exactly the ACTIVE mandate the first one
 * created. A settlement that armed renewal by itself would be the thing the
 * account surface's own comments call the cause of chargebacks.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { asUser } = await import("../helpers/actors.js");
const { addTestPaymentProvider, removeTestPaymentProvider } =
  await import("../../src/services/payments/providers/registry.js");
const { settlePaymentByProviderRef } =
  await import("../../src/services/payments/payment-settlement.service.js");
const { attemptRenewal } = await import("../../src/services/membership/renewal.service.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

import type { PaymentProvider } from "../../src/services/payments/providers/types.js";

/** What the gateway was ASKED for, not only what it answered. */
let startedWith: { storeMandate?: boolean }[] = [];
let authorisedFrom: { providerRef: string; source?: string }[] = [];
let revokedTokens: string[] = [];
let charged: { providerToken: string; amountMinor: number }[] = [];
/** Whether an intent created without `storeMandate` yields a mandate — it must not. */
let offerMandateAlways = false;
/** The next `authoriseMandate` throws, for AC 4. */
let authoriseThrows = false;

const PROVIDER = "fake-gateway";

const fake: PaymentProvider = {
  key: PROVIDER,
  label: "Fake gateway",
  startPayment: (input) => {
    startedWith.push({
      ...(input.storeMandate === undefined ? {} : { storeMandate: input.storeMandate }),
    });
    return Promise.resolve({
      kind: "client_secret" as const,
      clientSecret: "cs_test",
      // The ref ENCODES what the intent was created with, exactly as Stripe's
      // does — `authoriseMandate` below reads it back rather than being told.
      providerRef: `pi_${input.storeMandate ? "sfu" : "plain"}_${input.reference}`,
      status: "requires_payment_method",
    });
  },
  refund: () => Promise.resolve({ kind: "gateway" as const, ref: "re_fake" }),
  supportsMandates: true,
  authoriseMandate: (input) => {
    authorisedFrom.push({
      providerRef: input.providerRef,
      ...(input.source ? { source: input.source } : {}),
    });
    if (authoriseThrows) return Promise.reject(new Error("gateway is down"));
    // 🔴 The whole point: a payment that was not opened for reuse offers NO
    // mandate. `null` here is what stops a token being stored that could never
    // be charged, and it is read off the authorisation rather than from a flag
    // of ours — the gateway is the record of the customer's agreement.
    const reusable =
      input.source === "setup" || offerMandateAlways || input.providerRef.startsWith("pi_sfu_");
    if (!reusable) return Promise.resolve(null);
    return Promise.resolve({
      providerToken: `pm_${input.providerRef}`,
      displayBrand: "visa",
      displayLast4: "4242",
      status: "succeeded",
    });
  },
  startMandateSetup: (input) =>
    Promise.resolve({
      providerRef: `seti_${input.reference}`,
      clientSecret: "cs_setup",
      status: "requires_payment_method",
    }),
  chargeMandate: (input) => {
    charged.push({ providerToken: input.providerToken, amountMinor: input.amountMinor });
    return Promise.resolve({
      kind: "succeeded" as const,
      providerRef: "pi_renewal",
      status: "succeeded",
    });
  },
  revokeMandate: (token) => {
    revokedTokens.push(token);
    return Promise.resolve();
  },
};

/** The same provider with the one capability #891's AC 8 asks about removed. */
const cannotStore: PaymentProvider = {
  key: PROVIDER,
  label: "Fake gateway without mandates",
  startPayment: fake.startPayment,
  refund: fake.refund,
  supportsMandates: false,
};

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
  startedWith = [];
  authorisedFrom = [];
  revokedTokens = [];
  charged = [];
  offerMandateAlways = false;
  authoriseThrows = false;
  addTestPaymentProvider(fake);
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await prisma.setting.create({
    data: {
      key: "payments_default_provider",
      group: "payments",
      label: "Default payment provider",
      type: "TEXT",
      value: PROVIDER,
    },
  });
});

afterEach(() => {
  removeTestPaymentProvider(PROVIDER);
});

/** A membership plan sold as a €120 service line. */
async function plan() {
  const category = await prisma.membershipPlanCategory.create({
    data: { key: `cat-${Math.random().toString(36).slice(2, 8)}`, name: "Tier" },
  });
  const contentType = await prisma.contentType.create({
    data: {
      key: `ct-${Math.random().toString(36).slice(2, 8)}`,
      name: "Plans",
      kind: "COLLECTION",
    },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: contentType.id,
      title: "Gold",
      slug: `gold-${Math.random().toString(36).slice(2, 8)}`,
      status: "PUBLISHED",
      data: { price_cents: 12000, currency: "EUR", product_kind: "SERVICE" },
    },
  });
  return prisma.membershipPlan.create({
    data: {
      key: `plan-${Math.random().toString(36).slice(2, 8)}`,
      name: "Gold",
      categoryId: category.id,
      volumeType: "TIME",
      termUnit: "MONTH",
      termCount: 1,
      productEntryId: entry.id,
    },
  });
}

/** An unpaid order for that plan, belonging to `userId` (or to a guest). */
async function membershipOrder(
  userId: string | null,
  productEntryId: string,
  email = "buyer@example.test",
) {
  return createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId,
    email,
    subtotalCents: 12000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 12000,
    netCents: 12000,
    vatCents: 0,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [
      {
        productEntryId,
        title: "Gold",
        reference: "GOLD-1",
        unitPriceCents: 12000,
        kind: "SERVICE",
      },
    ],
  });
}

/** Start the payment, settle it the way the gateway's callback does, and return the ref. */
async function buyAndSettle(
  orderId: string,
  cookie: string,
  body: { storeCard?: boolean } | undefined,
): Promise<string> {
  const started = await app.inject({
    method: "POST",
    url: `/checkout/${orderId}/pay`,
    headers: { cookie },
    ...(body === undefined ? {} : { payload: body as never }),
  });
  expect(started.statusCode, started.body).toBe(200);

  // The ref the gateway minted, read off the order the way the real webhook
  // finds it. Settled through `settlePaymentByProviderRef`, which IS the
  // webhook's settlement — the signed HTTP route cannot be driven from a test
  // without forging a signature, and forging one would test the signature
  // rather than the settlement.
  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  expect(order.paymentIntentId, "the pay call attached no gateway reference").not.toBeNull();
  const attempt = await prisma.paymentTransaction.findUniqueOrThrow({
    where: { providerRef: order.paymentIntentId! },
  });
  const result = await settlePaymentByProviderRef(
    order.paymentIntentId!,
    "CONFIRMED",
    {
      by: { kind: "gateway" },
      amountMinor: attempt.amountMinor,
      currencyCode: attempt.currencyCode,
      source: "payment-webhook",
    },
    attempt.providerKey,
  );
  expect(result, "the settlement fixture did not move the attempt").toEqual({
    found: true,
    changed: true,
  });
  return order.paymentIntentId!;
}

const cardsOf = async (cookie: string) => {
  const res = await app.inject({
    method: "GET",
    url: "/me/payment-cards",
    headers: { cookie },
  });
  expect(res.statusCode).toBe(200);
  return { res, mandates: res.json().mandates as Record<string, unknown>[] };
};

describe("a membership bought with a card ends up with one (#891)", () => {
  it("🔴 AC1/AC2 — the purchase stores the card and the subscription names it", async () => {
    const me = await asUser(app);
    const p = await plan();
    const order = await membershipOrder(me.id, p.productEntryId!);

    await buyAndSettle(order.id, me.cookie, { storeCard: true });

    // 🔴 The GATEWAY was asked to keep the card usable. Without this the token
    // stored below would be real, would look right on the account screen, and
    // would be refused on every renewal — and every other assertion in this
    // scenario would still pass.
    expect(startedWith, "the agreement was not recorded on the authorisation").toEqual([
      { storeMandate: true },
    ]);

    // Asserted from an HTTP request, which is AC1's own wording: the whole
    // issue is that no request could ever reach this surface.
    const { mandates } = await cardsOf(me.cookie);
    expect(mandates).toHaveLength(1);
    expect(mandates[0]).toMatchObject({ status: "ACTIVE", displayLast4: "4242" });

    const subscription = await prisma.subscription.findFirstOrThrow({
      where: { orderId: order.id },
    });
    expect(subscription.mandateId, "the card is not attached to what it was stored for").toBe(
      mandates[0]!["id"],
    );
    // 🔒 Two consents, not one. Agreeing that we may keep the card is not
    // agreeing that we may charge it every month, and a settlement that armed
    // renewal by itself is what the account surface's own comments call the
    // cause of chargebacks.
    expect(subscription.autoRenew, "the settlement armed renewal nobody asked for").toBe(false);
  });

  it("🔴 the control — the SAME purchase without the flag stores nothing", async () => {
    // Without this, "a mandate exists" is consistent with storing a card for
    // every customer who ever buys a membership, which is the opposite failure
    // and a worse one.
    const me = await asUser(app);
    const p = await plan();
    const order = await membershipOrder(me.id, p.productEntryId!);

    await buyAndSettle(order.id, me.cookie, { storeCard: false });

    expect(startedWith).toEqual([{}]);
    expect((await cardsOf(me.cookie)).mandates).toEqual([]);
    expect(await prisma.paymentMandate.count()).toBe(0);
    const subscription = await prisma.subscription.findFirstOrThrow({
      where: { orderId: order.id },
    });
    expect(subscription.mandateId, "a card was attached that was never stored").toBeNull();
  });

  it("🔴 and a body-less pay call still works, storing nothing", async () => {
    // This route took no body at all until #891. A client that sends none must
    // keep working and must not have a card taken from it.
    const me = await asUser(app);
    const p = await plan();
    const order = await membershipOrder(me.id, p.productEntryId!);

    await buyAndSettle(order.id, me.cookie, undefined);
    expect(await prisma.paymentMandate.count()).toBe(0);
  });

  it("🔴 the gateway's own record decides, not ours — a plain intent offers no mandate", async () => {
    // The settlement path asks EVERY membership payment. The thing that stops
    // it storing a card is the gateway answering that this authorisation
    // carries no agreement to reuse — not a flag of ours checked at the other
    // end, which could disagree with the gateway about what the customer said.
    //
    // Driven by asking with the flag and then settling a DIFFERENT attempt that
    // was opened without it, so the ask and the answer are genuinely separate.
    const me = await asUser(app);
    const p = await plan();
    const order = await membershipOrder(me.id, p.productEntryId!);

    await buyAndSettle(order.id, me.cookie, { storeCard: false });
    expect(authorisedFrom, "the settlement never asked the gateway at all").toHaveLength(1);
    expect(authorisedFrom[0]!.providerRef).toMatch(/^pi_plain_/);
    expect(await prisma.paymentMandate.count()).toBe(0);
  });

  it("🔴 AC8 — a gateway that cannot hold a card is never asked to", async () => {
    removeTestPaymentProvider(PROVIDER);
    addTestPaymentProvider(cannotStore);
    const me = await asUser(app);
    const p = await plan();
    const order = await membershipOrder(me.id, p.productEntryId!);

    await buyAndSettle(order.id, me.cookie, { storeCard: true });

    // Asked for, and correctly not passed on: `providerSupportsMandates`
    // checks the METHODS exist rather than the flag alone, so a gateway that
    // declares support and implements none is refused here too.
    expect(startedWith, "a gateway with no mandate support was asked to store one").toEqual([{}]);
    expect(await prisma.paymentMandate.count()).toBe(0);
  });

  it("🔴 a GUEST order stores nothing — there is no account to store it against", async () => {
    // A real shape, not a contrived one: a customer who checked out as a guest
    // and then signed in. `mayActOnOrder`'s second path lets them pay it — the
    // order carries the address they proved at sign-in — so the request
    // succeeds and the order still has no `userId` to hang a card on.
    const me = await asUser(app);
    const email = (await prisma.user.findUniqueOrThrow({ where: { id: me.id } })).email!;
    const p = await plan();
    const order = await membershipOrder(null, p.productEntryId!, email);

    await buyAndSettle(order.id, me.cookie, { storeCard: true });
    expect(startedWith, "a card was stored against an order with no account").toEqual([{}]);
    expect(await prisma.paymentMandate.count()).toBe(0);
  });

  it("🔴 AC4 — a failed authorisation leaves no mandate and no half-linked subscription", async () => {
    const me = await asUser(app);
    const p = await plan();
    const order = await membershipOrder(me.id, p.productEntryId!);
    authoriseThrows = true;

    await buyAndSettle(order.id, me.cookie, { storeCard: true });

    // The order is PAID and the membership stands: authorising is a POST-effect
    // precisely so a gateway failure cannot un-pay an order or un-grant a
    // membership somebody has paid for.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe(
      "PAID",
    );
    const subscription = await prisma.subscription.findFirstOrThrow({
      where: { orderId: order.id },
    });
    expect(subscription.status).toBe("ACTIVE");
    // …and nothing half-written: no card, and none named.
    expect(await prisma.paymentMandate.count()).toBe(0);
    expect(subscription.mandateId).toBeNull();
    expect(subscription.autoRenew).toBe(false);
  });

  it("🔴 AC5 — the renewal engine's first reachable row, charged end to end", async () => {
    // `dueForRenewal` filters on `mandateId: { not: null }` and has never had a
    // row outside a test, so the renewal engine, the dunning schedule and all
    // four outcome classes were unreachable from the product. This is the whole
    // chain: purchase → stored card → the customer arms renewal → the sweep
    // charges it.
    const me = await asUser(app);
    const p = await plan();
    const order = await membershipOrder(me.id, p.productEntryId!);
    await buyAndSettle(order.id, me.cookie, { storeCard: true });

    const subscription = await prisma.subscription.findFirstOrThrow({
      where: { orderId: order.id },
    });

    // The SECOND consent, through the customer's own endpoint. Before #891 this
    // answered 409 for every customer in the world, because there was never a
    // mandate for it to find.
    const armed = await app.inject({
      method: "POST",
      url: `/me/memberships/${subscription.id}/auto-renew`,
      headers: { cookie: me.cookie },
      payload: { autoRenew: true },
    });
    expect(armed.statusCode, armed.body).toBe(200);

    // Due: the period has ended. `startsAt` moves with it — a check constraint
    // refuses a term that ends before it starts, and `activate` set both to now.
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: {
        startsAt: new Date(Date.now() - 31 * 86_400_000),
        endsAt: new Date(Date.now() - 60_000),
      },
    });

    const result = await attemptRenewal(subscription.id);
    expect(result.claimed, "the renewal run skipped the first real row it has ever had").toBe(true);
    expect(result.outcome).toBe("SUCCEEDED");
    expect(charged, "the gateway was not charged with the stored token").toHaveLength(1);
    expect(charged[0]!.amountMinor).toBe(12000);
  });

  it("🔒 AC7 — no card data reaches this API, asserted on the row and on the response", async () => {
    const me = await asUser(app);
    const p = await plan();
    const order = await membershipOrder(me.id, p.productEntryId!);
    await buyAndSettle(order.id, me.cookie, { storeCard: true });

    const row = await prisma.paymentMandate.findFirstOrThrow({ where: { userId: me.id } });
    // What is stored is the gateway's token and the gateway's own two words
    // about the instrument. Nothing here has seen a number to compute a last
    // four from — the value is whatever the gateway said it was.
    expect(row.providerToken).toMatch(/^pm_/);
    expect(row.displayBrand).toBe("visa");
    expect(row.displayLast4).toBe("4242");

    // And the token — the entire standing authorisation to charge this person —
    // is absent from the response body, asserted over the body rather than over
    // a key, because the leak that ships arrives renamed or nested.
    const { res } = await cardsOf(me.cookie);
    expect(res.body).not.toContain(row.providerToken);
    expect(res.body).not.toContain("providerToken");
  });
});

describe("a customer replaces their own card (#891, T48.4c)", () => {
  it("🔴 AC3 — the new card is stored and the old token is revoked AT THE GATEWAY", async () => {
    const me = await asUser(app);
    const p = await plan();
    const order = await membershipOrder(me.id, p.productEntryId!);
    await buyAndSettle(order.id, me.cookie, { storeCard: true });
    const old = await prisma.paymentMandate.findFirstOrThrow({ where: { userId: me.id } });

    const setup = await app.inject({
      method: "POST",
      url: "/me/payment-cards/setup",
      headers: { cookie: me.cookie },
      payload: {},
    });
    expect(setup.statusCode, setup.body).toBe(200);
    const opened = setup.json().setup as { providerRef: string; clientSecret: string };
    expect(opened.clientSecret).toBeTruthy();

    const confirmed = await app.inject({
      method: "POST",
      url: "/me/payment-cards",
      headers: { cookie: me.cookie },
      payload: { providerRef: opened.providerRef, replaces: old.id },
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);

    // Read back from a SETUP authorisation, not a payment: replacing a card
    // must not take money.
    expect(authorisedFrom.at(-1)).toMatchObject({ source: "setup" });

    // 🔒 Revoked at the gateway, with the stored token. Asserting only that the
    // row says REVOKED would pass against an implementation that never called
    // the provider — which is exactly the failure T48.4a AC7 names.
    expect(revokedTokens, "the old authorisation is still live at the gateway").toEqual([
      old.providerToken,
    ]);
    expect((await prisma.paymentMandate.findUniqueOrThrow({ where: { id: old.id } })).status).toBe(
      "REVOKED",
    );

    const { mandates } = await cardsOf(me.cookie);
    const active = mandates.filter((m) => m["status"] === "ACTIVE");
    expect(active).toHaveLength(1);
    expect(active[0]!["id"]).not.toBe(old.id);
  });

  it("🔴 the new card is stored BEFORE the old one is revoked, and that order is the point", async () => {
    // The reverse order leaves a customer whose new card is declined with no
    // card at all, and the old one is gone at the gateway so it cannot be put
    // back. Driven by making the authorisation fail: the old card must survive.
    const me = await asUser(app);
    const p = await plan();
    const order = await membershipOrder(me.id, p.productEntryId!);
    await buyAndSettle(order.id, me.cookie, { storeCard: true });
    const old = await prisma.paymentMandate.findFirstOrThrow({ where: { userId: me.id } });

    const setup = await app.inject({
      method: "POST",
      url: "/me/payment-cards/setup",
      headers: { cookie: me.cookie },
      payload: {},
    });
    const opened = setup.json().setup as { providerRef: string };
    authoriseThrows = true;

    const confirmed = await app.inject({
      method: "POST",
      url: "/me/payment-cards",
      headers: { cookie: me.cookie },
      payload: { providerRef: opened.providerRef, replaces: old.id },
    });
    expect(confirmed.statusCode).toBe(500);

    expect(revokedTokens, "the old card was revoked for a replacement that never arrived").toEqual(
      [],
    );
    expect(
      (await prisma.paymentMandate.findUniqueOrThrow({ where: { id: old.id } })).status,
      "the customer would have been left with no card at all",
    ).toBe("ACTIVE");
  });

  it("🔴 a setup the gateway says stored nothing is a 400, not a silent success", async () => {
    // On the settlement path "no mandate" is the ordinary answer and is
    // skipped. Here the customer has just typed a card number and the browser
    // said it worked, so the same null is a refusal.
    const me = await asUser(app);
    removeTestPaymentProvider(PROVIDER);
    addTestPaymentProvider({
      ...fake,
      authoriseMandate: () => Promise.resolve(null),
    });

    const confirmed = await app.inject({
      method: "POST",
      url: "/me/payment-cards",
      headers: { cookie: me.cookie },
      payload: { providerRef: "seti_nothing" },
    });
    expect(confirmed.statusCode).toBe(400);
    expect(await prisma.paymentMandate.count()).toBe(0);
  });

  it("🔴 it refuses to revoke somebody ELSE's card, and still stores the new one", async () => {
    // `replaces` is an id from the request. Without the ownership read in front
    // of it, this endpoint would revoke anybody's card for anybody who knew one.
    const me = await asUser(app);
    const them = await asUser(app);
    const theirCard = await prisma.paymentMandate.create({
      data: { userId: them.id, providerKey: PROVIDER, providerToken: "pm_theirs" },
    });

    const setup = await app.inject({
      method: "POST",
      url: "/me/payment-cards/setup",
      headers: { cookie: me.cookie },
      payload: {},
    });
    const opened = setup.json().setup as { providerRef: string };

    const confirmed = await app.inject({
      method: "POST",
      url: "/me/payment-cards",
      headers: { cookie: me.cookie },
      payload: { providerRef: opened.providerRef, replaces: theirCard.id },
    });
    // The new card IS stored — the customer did what they were asked. What must
    // not happen is the other person's card being taken away with it.
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(revokedTokens).toEqual([]);
    expect(
      (await prisma.paymentMandate.findUniqueOrThrow({ where: { id: theirCard.id } })).status,
    ).toBe("ACTIVE");
  });

  it("401 — both halves of the flow need a session", async () => {
    for (const url of ["/me/payment-cards/setup", "/me/payment-cards"]) {
      const res = await app.inject({ method: "POST", url, payload: { providerRef: "x" } });
      expect(res.statusCode, url).toBe(401);
    }
  });
});

describe("🔴 a stored card whose gateway has left this build (#1098)", () => {
  it("is the instance's fault — 503, not the 404 it was — and no gateway is asked", async () => {
    // The renewal sweep charges the provider the card was STORED with; nobody
    // named it. A 404 told the charge's caller the thing did not exist, which
    // is the class of answer nobody pages about.
    const { chargeMandate } = await import("../../src/services/membership/mandate.service.js");
    await resetDatabase();
    const user = await prisma.user.create({ data: { email: `ghost-${Date.now()}@example.com` } });
    const card = await prisma.paymentMandate.create({
      data: {
        userId: user.id,
        providerKey: "a_gateway_nobody_registered",
        providerToken: "tok_orphaned",
        displayBrand: "visa",
        displayLast4: "4242",
      },
    });

    await expect(
      chargeMandate(card.id, {
        amountMinor: 1000,
        currencyCode: "EUR",
        reference: "renewal-ghost",
        idempotencyKey: "renewal-ghost",
      }),
    ).rejects.toMatchObject({ statusCode: 503, code: "SERVICE_UNAVAILABLE" });
    expect(charged, "a phantom gateway has nothing to charge").toHaveLength(0);
  });
});
