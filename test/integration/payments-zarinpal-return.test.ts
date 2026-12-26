import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The redirect-gateway return, end to end (M62b T62.4, #2).
 *
 * ## What this file is defending, and it is one sentence
 *
 * **A customer coming back from a bank page proves nothing.** The return URL is
 * reachable by anyone holding an order id, the query string is whatever they
 * typed, and `Status=OK` is a claim rather than a payment. Trusting it is the
 * classic exploit of this integration style, and the endpoint that trusts it
 * looks identical, in every manual test, to the endpoint that does not —
 * because in a manual test the gateway really did say yes.
 *
 * So the load-bearing case here forges a successful-looking return for an order
 * NOBODY paid for and asserts the order stays unpaid. It is the one that fails
 * if the handler ever short-circuits on the query.
 *
 * ## The gateway is stubbed at `fetch`, deliberately
 *
 * Not at the provider. Stubbing the provider would leave the thing under test —
 * "the handler consults the gateway rather than the browser" — asserted by the
 * stub rather than by the code. Stubbing the transport keeps the real provider,
 * the real code table and the real 101-means-success branch in the path, and
 * lets each test say what the gateway answered.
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
const { createPaymentTransaction, attachProviderRef } =
  await import("../../src/repositories/payments/payment-transaction.repository.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");

let gatewayCalls: { url: string; body: Record<string, unknown> }[] = [];

/** Queue the gateway's answers, in order. */
function gatewaySays(...bodies: unknown[]): void {
  let i = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: { body: string }) => {
      gatewayCalls.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
      const body = bodies[Math.min(i++, bodies.length - 1)];
      return Promise.resolve({ json: () => Promise.resolve(body) } as Response);
    }),
  );
}

const ok = (data: Record<string, unknown>) => ({ data, errors: [] });
const refused = (code: number) => ({ data: [], errors: { code, message: "…" } });

describe("returning from a redirect gateway (T62.4)", () => {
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
    gatewayCalls = [];
    vi.clearAllMocks();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.country.create({ data: { code: "IT", name: "Italy", isEu: true } });
    pickupMethodId = (await shippingFixture()).methods.pickup;
    // The gateway is configured exactly as an operator would from the panel:
    // the merchant id encrypted in `credentials`, the non-secret bits in
    // `settings`. No environment variable exists for any of it.
    await prisma.paymentMethod.create({
      data: {
        key: "zarinpal",
        title: "ZarinPal",
        providerKey: "zarinpal",
        credentials: { merchant_id: encryptSecret("00000000-0000-0000-0000-000000000000") },
        settings: { callback_url: "https://shop.example/checkout/return/zarinpal", sandbox: true },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A PENDING order with a PENDING zarinpal attempt holding `authority`. */
  async function orderAwaitingReturn(authority: string, email = "buyer@x.com") {
    const user = await prisma.user.create({ data: { email } });
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const product = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: email,
        slug: `p-${Math.random().toString(36).slice(2)}`,
        status: "PUBLISHED",
        data: { price_cents: 50000, availability: "in_stock", reference: `R-${email}` },
      },
    });
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: product.id },
    });
    const checkout = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { shippingMethodId: pickupMethodId, consentAccepted: true },
    });
    const order = checkout.json().order as { id: string; totalCents: number };
    const txn = await createPaymentTransaction({
      organizationId: "org_root",
      providerKey: "zarinpal",
      amountMinor: order.totalCents,
      currencyCode: "EUR",
      relatedType: "order",
      relatedId: order.id,
      idempotencyKey: `zp:${order.id}`,
    });
    await attachProviderRef(txn.id, authority);
    return { order, txn, cookie };
  }

  const ret = (query: string) =>
    app.inject({ method: "GET", url: `/checkout/return/zarinpal?${query}` });

  it("🔒 a forged successful return does NOT pay an unpaid order (AC 2)", async () => {
    const { order, txn } = await orderAwaitingReturn("S_forged_ok");
    // The attacker's browser says the payment succeeded. The gateway, asked,
    // says the session was never paid.
    gatewaySays(refused(-51));

    const res = await ret("Authority=S_forged_ok&Status=OK");

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "cancelled" });
    // The two assertions that matter, and they are about the ROWS rather than
    // about the response: nothing was settled and nobody was told it was.
    expect(
      (await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: txn.id } })).status,
    ).toBe("CANCELLED");
    // NOT `PAID`, which is the whole assertion — and `PENDING` rather than
    // `FAILED` since #734. A cancelled attempt is terminal for the ATTEMPT and
    // releases the ORDER, so the customer who thought better of it at the bank
    // page can come back and pay. The attempt above is the record that they
    // went and did not; the order's own status answers "has this been paid
    // for", which is still no.
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.paymentStatus).toBe("PENDING");
    // And the dead authority is gone, or the next start would resume it.
    expect(after.paymentIntentId).toBeNull();
    // And the server really did go and ask, rather than believing the query.
    expect(gatewayCalls).toHaveLength(1);
    expect(gatewayCalls[0]!.url).toContain("/pg/v4/payment/verify.json");
  });

  it("a verified return settles the attempt and pays the order", async () => {
    const { order, txn } = await orderAwaitingReturn("S_good", "good@x.com");
    gatewaySays(ok({ code: 100, ref_id: 55512345 }));

    const res = await ret("Authority=S_good&Status=OK");

    expect(res.json()).toEqual({ status: "confirmed" });
    const settled = await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: txn.id } });
    expect(settled.status).toBe("CONFIRMED");
    // `ref_id` → `bankRef`, the mapping that already existed. `card_pan` and
    // `card_hash` are dropped and there is no column that could hold them.
    expect(settled.bankRef).toBe("55512345");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe(
      "PAID",
    );
  });

  it("a duplicated return is idempotent — 101 is success, not an error (AC 3)", async () => {
    const { order } = await orderAwaitingReturn("S_twice", "twice@x.com");
    // What the gateway really does: 100 once, 101 for ever after.
    gatewaySays(ok({ code: 100, ref_id: 7 }), ok({ code: 101, ref_id: 7 }));

    const first = await ret("Authority=S_twice&Status=OK");
    const second = await ret("Authority=S_twice&Status=OK");

    expect(first.json()).toEqual({ status: "confirmed" });
    // The second answer is identical. Reading 101 as an error would make a
    // double-click look like a failed payment to a customer who has paid.
    expect(second.json()).toEqual({ status: "confirmed" });
    expect(
      await prisma.paymentTransaction.count({
        where: { relatedId: order.id, status: "CONFIRMED" },
      }),
      "one payment, not two",
    ).toBe(1);
  });

  it("#338: a gateway that does not answer is a 502 here, and settles nothing", async () => {
    const { txn } = await orderAwaitingReturn("S_silent", "silent@x.com");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("timed out")));
    const res = await ret("Authority=S_silent&Status=OK");
    expect([res.statusCode, res.json().error.key]).toEqual([
      502,
      "payment_gateway.gateway_unavailable",
    ]);
    const row = await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: txn.id } });
    expect(row.status).toBe("PENDING");
  });

  it("🔒 an authority nobody holds is indistinguishable from a cancelled payment", async () => {
    await orderAwaitingReturn("S_real", "real@x.com");
    gatewaySays(refused(-51));

    const unknown = await ret("Authority=S_does_not_exist&Status=OK");
    const cancelled = await ret("Authority=S_real&Status=NOK");

    // Same status, same body. Telling a caller that an authority EXISTS would
    // make this an oracle over other people's payments.
    expect(unknown.statusCode).toBe(cancelled.statusCode);
    expect(unknown.json()).toEqual(cancelled.json());
  });

  it("🔒 an unknown authority causes no outbound call at all", async () => {
    gatewaySays(ok({ code: 100 }));
    await ret("Authority=S_nothing&Status=OK");
    expect(gatewayCalls, "an attacker must not be able to make us call the gateway").toEqual([]);
  });

  it("a provider that does not do returns is a 404, like an unknown one", async () => {
    const unknown = await app.inject({ method: "GET", url: "/checkout/return/nosuchgateway" });
    // `stripe` is registered and real, and does NOT support returns — so it
    // must answer exactly what a gateway nobody has heard of answers.
    const stripe = await app.inject({ method: "GET", url: "/checkout/return/stripe" });
    expect(unknown.statusCode).toBe(404);
    expect(stripe.statusCode).toBe(404);
  });

  it("🔒 an order in a currency the gateway cannot settle never reaches it (AC 8)", async () => {
    // `supportsCurrency` has been on the port since M29 and nothing consulted
    // it, which is why this test exists at the CHECKOUT rather than on the
    // provider: the provider's own guard was already asserted in the unit
    // file, and removing the checkout check left every one of those green.
    await prisma.setting.create({
      data: {
        key: "payments_default_provider",
        group: "payments",
        label: "Default payment provider",
        type: "TEXT",
        value: "zarinpal",
      },
    });
    const { order, cookie } = await orderAwaitingReturn("S_currency", "currency@x.com");
    // The attempt row that `orderAwaitingReturn` wrote is what makes the order
    // resume rather than start; clear it so this exercises the start path.
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentIntentId: null, paymentProviderKey: null },
    });
    gatewaySays(ok({ code: 100, authority: "S_should_never_be_asked" }));

    const res = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/pay`,
      headers: { cookie },
    });

    // Refused, and — the assertion that matters — refused BEFORE the gateway
    // was told about a euro payment it cannot take.
    expect(res.statusCode).toBe(409);
    expect(gatewayCalls, "an unsupported currency must not reach the gateway").toEqual([]);
  });

  it("carries the public-unauthenticated tier, not the webhook one", async () => {
    const spec = app.swagger() as unknown as {
      paths: Record<string, Record<string, Record<string, unknown>>>;
    };
    const op = spec.paths["/checkout/return/{providerKey}"]?.["get"];
    expect(op?.["x-rate-limit-tier"]).toBe("public-unauthenticated");
  });

  // --- #734: abandon, come back, pay ----------------------------------------

  it("AC1/AC4 — a customer who abandons the bank page can start again and pay", async () => {
    // The loop the issue asks for, driven end to end rather than against the
    // settlement function: start → abandon → return → start again → pay. Every
    // step is an HTTP call, because the two halves that were broken lived in
    // different services and only the whole path shows they now agree.
    // ZarinPal takes rials and nothing else, and `supportsCurrency` is asked
    // before the attempt row is written — so a EUR order 409s on the way in and
    // the loop would never reach the part under test.
    await prisma.currency.update({ where: { code: "EUR" }, data: { isDefault: false } });
    await prisma.currency.create({
      data: { code: "IRR", name: "Rial", symbol: "\ufdfc", minorUnit: 0, isDefault: true },
    });

    const { order, cookie, txn } = await orderAwaitingReturn("S_first", "retry@x.com");
    // The fixture pre-makes an attempt so the RETURN tests have one to settle.
    // This test starts its own through the endpoint, so that stand-in would be
    // a third attempt nobody made — remove it and let the loop create both.
    await prisma.paymentTransaction.delete({ where: { id: txn.id } });
    // The redirect gateway is what this loop is about, so it is the default.
    await prisma.setting.create({
      data: {
        key: "payments_default_provider",
        group: "commerce",
        label: "Default payment provider",
        type: "TEXT",
        value: "zarinpal",
        isPublic: false,
      },
    });

    // Attempt one: the gateway mints an authority and we redirect.
    gatewaySays(ok({ code: 100, authority: "S_first" }));
    const first = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/pay`,
      headers: { cookie },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().redirectUrl).toContain("S_first");

    // The customer thinks better of it and comes back with Status=NOK.
    gatewaySays(refused(-51));
    expect((await ret("Authority=S_first&Status=NOK")).json()).toEqual({ status: "cancelled" });

    const released = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(released.paymentStatus, "the order was failed by an abandonment").toBe("PENDING");
    expect(released.paymentIntentId).toBeNull();

    // Attempt two. This is the call that used to be impossible twice over: the
    // order refused it, and the ledger would have handed back attempt one's row.
    gatewaySays(ok({ code: 100, authority: "S_second" }));
    const second = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/pay`,
      headers: { cookie },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().redirectUrl, "the retry reused the dead authority").toContain("S_second");

    // Two attempts on the ledger, not one reused row — which is what makes
    // "how many times did they go to a gateway" answerable (the owner's ask).
    const attempts = await prisma.paymentTransaction.findMany({
      where: { relatedType: "order", relatedId: order.id, direction: "IN" },
      orderBy: { createdAt: "asc" },
    });
    expect(attempts).toHaveLength(2);
    expect(attempts.map((a) => a.status)).toEqual(["CANCELLED", "PENDING"]);

    // And this time they pay.
    gatewaySays(ok({ code: 100, ref_id: 99988 }));
    expect((await ret("Authority=S_second&Status=OK")).json()).toEqual({ status: "confirmed" });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe(
      "PAID",
    );
  });

  it("AC3 — the order's history distinguishes a change of mind from a decline", async () => {
    // Both release the order, so the ORDER's status can no longer tell them
    // apart — and an operator chasing a lost sale needs to. The event does.
    const abandoned = await orderAwaitingReturn("S_gone", "gone@x.com");
    gatewaySays(refused(-51));
    await ret("Authority=S_gone&Status=NOK");

    const events = await prisma.orderEvent.findMany({
      where: { orderId: abandoned.order.id },
      select: { type: true },
    });
    expect(events.map((e) => e.type)).toContain("payment_abandoned");
    expect(events.map((e) => e.type)).not.toContain("payment_failed");
  });
});

/**
 * 🔒 The seam's own health (AC 7).
 *
 * A second implementation that forced the first to bend has found a real defect
 * worth reporting rather than absorbing, so what Stripe declares is asserted
 * here — not as a snapshot of a file, but as the capabilities the port carries
 * for it. A change to any of these would mean the redirect gateway had reached
 * back into the provider that was already working.
 */
describe("adding a second gateway did not change the first (AC 7)", () => {
  it("stripe still declares exactly what it declared", async () => {
    const { getPaymentProvider } =
      await import("../../src/services/payments/providers/registry.js");
    const stripe = getPaymentProvider("stripe");
    expect(stripe?.supportsMandates).toBe(true);
    expect(typeof stripe?.authoriseMandate).toBe("function");
    expect(typeof stripe?.chargeMandate).toBe("function");
    expect(typeof stripe?.revokeMandate).toBe("function");
    expect(typeof stripe?.resume).toBe("function");
    expect(typeof stripe?.publicConfig).toBe("function");
    // It answers on a client secret, so it neither has nor needs the return
    // capability the port grew for redirect gateways.
    expect(stripe?.supportsReturn).toBeUndefined();
    expect(stripe?.completeReturn).toBeUndefined();
    // And it declares no currency restriction, so the new check in
    // `payment.service.ts` cannot narrow what it already accepted.
    expect(stripe?.supportsCurrency).toBeUndefined();
  });

  it("the offline provider is untouched too", async () => {
    const { getPaymentProvider } =
      await import("../../src/services/payments/providers/registry.js");
    const offline = getPaymentProvider("offline");
    expect(offline?.supportsMandates).toBe(false);
    expect(offline?.supportsReturn).toBeUndefined();
  });
});
