import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — POST /webhooks/stripe  (tier 3, machine).
 * Scenarios: docs/endpoints/scenarios/webhooks/POST_webhooks_stripe.md
 * Depends on: POST /checkout (the order this settles).
 *
 * 🔴 THE REPLAY SCENARIOS ARE RACED, NOT REPEATED.
 *
 * A sequential redelivery passes against check-then-insert, which is the
 * implementation the bundle's AC 3 is meant to forbid — so S6 and S7 send their
 * deliveries concurrently. `receipts.service.ts` states the rule for the whole
 * codebase: "Check-then-insert is the canonical webhook race and it loses under
 * exactly the concurrency a retrying provider produces." This endpoint DID
 * check-then-insert, and S6 and S7 measured what that cost: one winner, two
 * losers taking an uncaught unique violation and answering 500, and an order
 * settled two or three times.
 *
 * ✅ Fixed in #882 (wave 3, W3.4): the controller CLAIMS the event id — an
 * insert against this table's primary key — before calling the handler, and
 * releases the claim if the handler throws. S6 and S7 are the same races,
 * inverted, and raised from three deliveries to **eight**: a fixed endpoint
 * gets stronger under more concurrency, where the defect's own measurement was
 * "more than one, and the exact number is the machine's".
 */
process.env.STRIPE_WEBHOOK_SECRET = "whsec_t30_22";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  documentRenderQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);
/** Without the note to operations that these bare orders have no figures for an invoice (F-135). */
const mailsOfThePayment = () =>
  mockNotify.notify.mock.calls.filter(([key]) => key !== "order.invoice_not_issued.ops");

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { expectRowCount } = await import("../../helpers/round-trip.js");
const {
  armEnvSecrets,
  pendingOrder,
  postSigned,
  postStripe,
  sign,
  stripeEvent,
  stripeSignature,
  STRIPE_SECRET,
} = await import("./_fixtures.js");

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
  armEnvSecrets();
});

const send = (raw: string, secret = STRIPE_SECRET) =>
  postStripe(app, raw, stripeSignature(raw, secret));

describe("POST /webhooks/stripe — the authoritative paid signal", () => {
  it("S1 200 — a verified payment_intent.succeeded settles the order", async () => {
    const order = await pendingOrder();
    const raw = stripeEvent("evt_s1", "payment_intent.succeeded", {
      id: `pi_${order.id}`,
      metadata: { orderId: order.id },
    });

    const res = await send(raw);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ received: true });

    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.paymentStatus).toBe("PAID");
    expect(after.stateKey).toBe("paid");
    await expectRowCount("orderEvent", { orderId: order.id, type: "paid" }, 1);
    await expectRowCount("webhookEvent", { id: "evt_s1" }, 1);
  });

  it("S2 200 — a verified charge.refunded is a second, different verified path", async () => {
    const order = await pendingOrder();
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentStatus: "PAID", stateKey: "paid" },
    });
    const raw = stripeEvent("evt_s2", "charge.refunded", { payment_intent: `pi_${order.id}` });

    const res = await send(raw);
    expect(res.statusCode).toBe(200);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.paymentStatus).toBe("REFUNDED");
  });

  it("S3 400 — 🔴 a valid signature over MODIFIED content is refused (bundle AC 1)", async () => {
    const order = await pendingOrder();
    const raw = stripeEvent("evt_s3", "payment_intent.succeeded", {
      id: `pi_${order.id}`,
      metadata: { orderId: order.id },
    });
    // Sign the honest body, then send a different one. This is the attack the
    // raw-body parser exists for: a signature checked against a re-serialised
    // body would still match, and the tampered payload would settle the order.
    const signature = stripeSignature(raw, STRIPE_SECRET);
    const tampered = raw.replace(`pi_${order.id}`, "pi_somebody_elses_intent");
    expect(tampered).not.toBe(raw);

    const res = await postStripe(app, tampered, signature);
    expect(res.statusCode).toBe(400);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.paymentStatus).toBe("PENDING");
    await expectRowCount("webhookEvent", { id: "evt_s3" }, 0);
  });

  it("S4 400 — a signature from the wrong secret, and no signature at all", async () => {
    const order = await pendingOrder();
    const raw = stripeEvent("evt_s4", "payment_intent.succeeded", {
      id: `pi_${order.id}`,
      metadata: { orderId: order.id },
    });

    expect((await send(raw, "whsec_not_ours")).statusCode).toBe(400);
    expect((await postStripe(app, raw)).statusCode).toBe(400);
    expect((await postStripe(app, raw, "t=1,v1=deadbeef")).statusCode).toBe(400);

    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.paymentStatus).toBe("PENDING");
  });

  it("S5 503 — 🔴 an unarmed deployment says so, where a forged signature does not (#883)", async () => {
    // 🔴 INVERTED. This asserted that the two were indistinguishable and said
    // what to do on the fix. The bundle's AC 2 asks that a missing secret be
    // distinguishable from a bad signature; the three sibling webhooks answer
    // 503 and 401, and this one answered the same 400 to both — so an instance
    // that never set the secret looked exactly like somebody posting rubbish,
    // while no order settled.
    const raw = stripeEvent("evt_s5", "payment_intent.succeeded", { id: "pi_x" });
    const forged = await postStripe(app, raw, "t=1,v1=deadbeef");

    delete process.env.STRIPE_WEBHOOK_SECRET;
    const unarmed = await postStripe(app, raw, stripeSignature(raw, STRIPE_SECRET));
    armEnvSecrets();

    expect(unarmed.statusCode).toBe(503);
    expect(
      forged.statusCode,
      "a signature this endpoint CHECKED and could not verify is Stripe's own 400",
    ).toBe(400);
  });

  it("S5b 400 — a missing signature header is still a bad REQUEST, not an unarmed deployment", async () => {
    // 🔴 The half that must not move. 503 is a disclosure, and it is one an
    // OPERATOR needs: their deployment cannot settle an order. Answering it to
    // a caller who simply omitted the header would tell every scanner on the
    // internet whether this instance is armed, which is the opposite trade.
    const raw = stripeEvent("evt_s5b", "payment_intent.succeeded", { id: "pi_x" });
    expect((await postStripe(app, raw)).statusCode).toBe(400);
  });

  it("S5d 🔴 all FOUR inbound machine surfaces answer 503 when unarmed (#883, bundle AC 2)", async () => {
    // 🔴 The claim is about a SET of surfaces, so it is asserted over the set.
    // The three siblings each pin their own 503 in their own file, which is
    // right and cannot see a fourth drifting away from them — and drifting away
    // is exactly what Stripe had done. Compared here, in one place, so the
    // next surface to be added is measured against the rule rather than
    // described by it.
    const raw = stripeEvent("evt_s5d", "payment_intent.succeeded", { id: "pi_x" });
    const body = JSON.stringify({ providerRef: "x", status: "confirmed" });

    delete process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.PAYMENT_WEBHOOK_SECRET;
    delete process.env.SHIPPING_WEBHOOK_SECRET;
    const unarmed = {
      stripe: (await postStripe(app, raw, stripeSignature(raw, STRIPE_SECRET))).statusCode,
      payment: (await postSigned(app, "/webhooks/payment/stripe", body, sign(body, "x")))
        .statusCode,
      carrier: (await postSigned(app, "/webhooks/carrier/manual", body, sign(body, "x")))
        .statusCode,
      // No channel row exists in this file's fixture, so this surface is
      // unarmed by construction rather than by the environment.
      notifications: (
        await postSigned(app, "/webhooks/notifications/SMS_TWILIO", body, sign(body, "x"))
      ).statusCode,
    };
    armEnvSecrets();

    expect(unarmed).toEqual({ stripe: 503, payment: 503, carrier: 503, notifications: 503 });
  });

  it("S5c 200 — and an armed deployment still settles, so S5 is not a broken route", async () => {
    // The premise under S5: two answers that differ because the endpoint is
    // broken for everything would satisfy it just as well.
    const order = await pendingOrder();
    const raw = stripeEvent("evt_s5c", "payment_intent.succeeded", {
      id: `pi_${order.id}`,
      metadata: { orderId: order.id },
    });
    expect((await send(raw, STRIPE_SECRET)).statusCode).toBe(200);
  });

  it("S6 200 — eight CONCURRENT deliveries of one event settle the order exactly once (#882)", async () => {
    // No snapshot, so no fiscal document is issued for this order. That is
    // deliberate: on an order that HAS one, the invoice's unique constraint
    // used to roll the losing transition back and hide half the damage (S7).
    // Here nothing else is holding, so this measures the claim alone.
    const order = await pendingOrder();
    const raw = stripeEvent("evt_s6", "payment_intent.succeeded", {
      id: `pi_${order.id}`,
      metadata: { orderId: order.id },
    });

    const results = await Promise.all(Array.from({ length: 8 }, () => send(raw)));

    // Every delivery is acknowledged. A 5xx here buys an unending retry, and
    // the retry re-enters the race — which is how the defect fed itself.
    expect(results.map((r) => r.statusCode)).toEqual(Array(8).fill(200));

    // The damage, over the rows rather than the responses. This was
    // `toBeGreaterThan(1)` and measured 3.
    await expectRowCount("orderEvent", { orderId: order.id, type: "paid" }, 1);
    // One transition means one pair of emails — the customer's confirmation and
    // ops'. Tied to the transition count rather than asserted alone, so a change
    // that drops an email fails this and a different interleaving does not.
    expect(mailsOfThePayment()).toHaveLength(2);
    await expectRowCount("webhookEvent", { id: "evt_s6" }, 1);
  });

  it("S7 200 — the same race on an INVOICEABLE order issues exactly one document (#882)", async () => {
    const order = await pendingOrder({ withSnapshot: true });
    const raw = stripeEvent("evt_s7", "payment_intent.succeeded", {
      id: `pi_${order.id}`,
      metadata: { orderId: order.id },
    });

    const results = await Promise.all(Array.from({ length: 8 }, () => send(raw)));
    expect(results.map((r) => r.statusCode)).toEqual(Array(8).fill(200));

    // 🔴 WHY THIS SCENARIO SURVIVES THE FIX, rather than being folded into S6.
    //
    // Before #882 this row looked "safer" than S6 — fewer `paid` events from an
    // identical race — because `LegalDocument`'s unique constraint took the
    // duplicate transition's transaction down with it. It was never a guard. It
    // was a constraint in another subsystem that usually held: this test once
    // asserted exactly one `paid` event and failed in CI with two (pipelines
    // 7161 and 7189, two different branches) while passing 12 runs out of 12
    // locally.
    //
    // So it stays, asserting the thing that is now true FOR A REASON: the
    // invoice effect never fails, because no second transition ever reaches it.
    await expectRowCount("legalDocument", { orderId: order.id }, 1);
    const failedInvoiceEffects = await prisma.orderEffectRun.count({
      where: { orderId: order.id, effectKey: "effect.issue_invoice", outcome: "FAILED" },
    });
    expect(
      failedInvoiceEffects,
      "a duplicate transition reached the invoice effect and was stopped by the document's unique " +
        "constraint. That is the OLD behaviour: the claim in the controller is what should have " +
        "stopped it, one layer earlier and for a reason that does not depend on this order having " +
        "an invoice at all.",
    ).toBe(0);
    await expectRowCount("orderEvent", { orderId: order.id, type: "paid" }, 1);
    expect(mailsOfThePayment()).toHaveLength(2);
  });

  it("S8 200 — a SEQUENTIAL redelivery is a clean no-op", async () => {
    const order = await pendingOrder();
    const raw = stripeEvent("evt_s8", "payment_intent.succeeded", {
      id: `pi_${order.id}`,
      metadata: { orderId: order.id },
    });

    expect((await send(raw)).statusCode).toBe(200);
    expect((await send(raw)).statusCode).toBe(200);

    // This is what the processed-event table does catch, and asserting only
    // this is how the concurrent case above stays invisible.
    await expectRowCount("orderEvent", { orderId: order.id, type: "paid" }, 1);
    await expectRowCount("webhookEvent", { id: "evt_s8" }, 1);
    expect(mailsOfThePayment()).toHaveLength(2);
  });

  it("F-162: an event retaken after a crash that came AFTER its effects moves the order once", async () => {
    // The worst crash is the late one: the order was settled and the process died
    // before the claim was finished. The retake runs the handler again, and the
    // second run must find the work done.
    const order = await pendingOrder();
    const raw = stripeEvent("evt_f162_late", "payment_intent.succeeded", {
      id: `pi_${order.id}`,
      metadata: { orderId: order.id },
    });
    expect((await send(raw)).statusCode).toBe(200);
    await prisma.webhookEvent.update({
      where: { id: "evt_f162_late" },
      data: { handledAt: null, claimedAt: new Date(Date.now() - 60 * 60 * 1000) },
    });

    expect((await send(raw)).statusCode).toBe(200);

    await expectRowCount("orderEvent", { orderId: order.id, type: "paid" }, 1);
    expect(mockNotify.notify.mock.calls.length).toBe(2);
  });

  it("S9 200 — two DISTINCT event ids for one intent are two failures, and both are recorded", async () => {
    const order = await pendingOrder();
    const object = { id: `pi_${order.id}`, metadata: { orderId: order.id } };
    await send(stripeEvent("evt_s9a", "payment_intent.payment_failed", object));
    await send(stripeEvent("evt_s9b", "payment_intent.payment_failed", object));

    // 🔴 THIS ROW CHANGED SIDES. It was filed under #882 asserting a defect —
    // "the failure path duplicates its event" — on the reasoning that
    // `handleStripeEvent`'s docblock claimed every path was idempotent without
    // the processed-event table, and the failure path's guard
    // (`paymentStatus !== "PENDING"`) never closes because #734 deliberately
    // leaves the order payable.
    //
    // The docblock was wrong; the code is not. Stripe event ids are stable per
    // event, so a REPLAY carries the same id and is stopped by the claim (S8
    // proves that). Two DIFFERENT ids are two different declines — a customer
    // whose card was refused, tried again, and was refused again — and an order
    // history that showed one of those would be hiding the other. The
    // docblock's overclaim was repaired in the same commit as this test.
    //
    // What #882 was really about is one event settling an order more than once,
    // which is S6 and S7.
    const events = await prisma.orderEvent.count({
      where: { orderId: order.id, type: "payment_failed" },
    });
    expect(events, "one decline per event; two declines are two rows").toBe(2);
    // And the order stays payable, which is the property #734 asked for: a
    // declined card is a reason to try another card.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe(
      "PENDING",
    );
    // Both events were claimed — the claim is per EVENT, never per intent.
    await expectRowCount("webhookEvent", { id: "evt_s9a" }, 1);
    await expectRowCount("webhookEvent", { id: "evt_s9b" }, 1);
  });

  /** The order's attempt, as the ledger records one that was started through Stripe. */
  const recordedAttempt = (orderId: string) =>
    prisma.paymentTransaction.create({
      data: {
        providerKey: "stripe",
        amountMinor: 12000,
        currencyCode: "EUR",
        providerRef: `pi_${orderId}`,
        relatedType: "order",
        relatedId: orderId,
      },
    });

  it("S14 200 — 🔴 a card declined and then accepted on the SAME intent pays the order: the decline is recorded and the attempt stays open (review P1)", async () => {
    const order = await pendingOrder();
    const attempt = await recordedAttempt(order.id);
    const intent = { id: `pi_${order.id}`, metadata: { orderId: order.id } };

    const declined = await send(
      stripeEvent("evt_s14a", "payment_intent.payment_failed", {
        ...intent,
        last_payment_error: { code: "card_declined", decline_code: "insufficient_funds" },
      }),
    );
    expect(declined.statusCode).toBe(200);

    // 🔒 The attempt is NOT closed: the intent is alive at Stripe and the
    // payer is choosing another card. The decline is in the order's history.
    expect(
      await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: attempt.id } }),
    ).toMatchObject({ status: "PENDING", failedAt: null, opsFlag: null });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      paymentStatus: "PENDING",
      paymentIntentId: `pi_${order.id}`,
    });
    await expectRowCount("orderEvent", { orderId: order.id, type: "payment_failed" }, 1);

    const paid = await send(
      stripeEvent("evt_s14b", "payment_intent.succeeded", {
        ...intent,
        amount_received: 12000,
        currency: "eur",
      }),
    );
    expect(paid.statusCode).toBe(200);

    expect(
      await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: attempt.id } }),
    ).toMatchObject({ status: "CONFIRMED" });
    expect(
      await prisma.order.findUniqueOrThrow({ where: { id: order.id } }),
      "the card was charged and the order is unpaid: the decline closed the attempt",
    ).toMatchObject({ paymentStatus: "PAID", stateKey: "paid" });
    await expectRowCount("orderEvent", { orderId: order.id, type: "paid" }, 1);
  });

  it("S15 200 — Stripe's own cancellation is what closes the attempt: CANCELLED, and the order is released for a new payment (review P1)", async () => {
    const order = await pendingOrder();
    const attempt = await recordedAttempt(order.id);

    const res = await send(
      stripeEvent("evt_s15", "payment_intent.canceled", {
        id: `pi_${order.id}`,
        metadata: { orderId: order.id },
      }),
    );
    expect(res.statusCode).toBe(200);

    const closed = await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: attempt.id } });
    expect(closed.status).toBe("CANCELLED");
    expect(closed.cancelledAt).not.toBeNull();
    // A cancelled intent can never be paid: the order drops it and stays payable.
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      paymentStatus: "PENDING",
      paymentIntentId: null,
      paymentProviderKey: null,
    });
    await expectRowCount("orderEvent", { orderId: order.id, type: "payment_abandoned" }, 1);
  });

  it("S10 200 — a verified event for an unknown reference is accepted and does nothing (AC 4)", async () => {
    const before = await prisma.order.count();
    const raw = stripeEvent("evt_s10", "payment_intent.succeeded", {
      id: "pi_belongs_to_another_system",
      metadata: { orderId: "cmnot0000000000000000000" },
    });

    const res = await send(raw);
    // An unrelated provider's traffic, or an event for an order this instance
    // never had, must not 500 — a 5xx here buys an unending retry.
    expect(res.statusCode).toBe(200);
    expect(await prisma.order.count()).toBe(before);
    await expectRowCount("webhookEvent", { id: "evt_s10" }, 1);
  });

  it("S11 200 — an unknown event TYPE is acknowledged and ignored", async () => {
    const raw = stripeEvent("evt_s11", "invoice.upcoming", { id: "in_1" });
    expect((await send(raw)).statusCode).toBe(200);
    await expectRowCount("webhookEvent", { id: "evt_s11" }, 1);
  });

  it("S12 400 — a stale timestamp is refused even with a correct digest (replay window)", async () => {
    const order = await pendingOrder();
    const raw = stripeEvent("evt_s12", "payment_intent.succeeded", {
      id: `pi_${order.id}`,
      metadata: { orderId: order.id },
    });
    // Six minutes ago, against a five-minute tolerance. The digest is genuine;
    // what is refused is its age, which is what stops a captured request being
    // replayed later.
    const stale = stripeSignature(raw, STRIPE_SECRET, new Date(Date.now() - 6 * 60 * 1000));

    expect((await postStripe(app, raw, stale)).statusCode).toBe(400);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe(
      "PENDING",
    );
  });

  it("S13 — 🔴 the comparison is constant-time, asserted at the source (bundle AC 1)", () => {
    // A timing property cannot be measured through `app.inject` — the noise is
    // orders of magnitude larger than the signal — so it is asserted where it
    // is decided, the way T30.8 asserts the liveness handler touches no
    // dependency. What is forbidden is `===` on the digest.
    const source = readFileSync(
      join(import.meta.dirname, "../../../src/lib/stripe/stripe.ts"),
      "utf8",
    );
    const verifier = source.slice(source.indexOf("export function constructWebhookEvent"));
    expect(verifier).toContain("timingSafeEqual");
    expect(verifier.slice(0, verifier.indexOf("return JSON.parse"))).not.toMatch(
      /expected\s*===|===\s*expected|expected\s*!==|!==\s*expected/,
    );
  });
});
