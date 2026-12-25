import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — POST /webhooks/payment/{providerKey}  (tier 3, machine).
 * Scenarios: docs/endpoints/scenarios/webhooks/POST_webhooks_payment_providerKey.md
 * Depends on: POST /checkout/{orderId}/pay (the transaction this settles).
 *
 * 🔴 THIS ENDPOINT IS THE STRIPE WEBHOOK'S TWIN AND IT IS SAFER THAN ITS TWIN.
 *
 * It settles by `providerRef` through `settlePaymentByProviderRef`, which acts
 * only when `settlePaymentTransaction` reports the row actually CHANGED — a
 * state transition rather than a check-then-act. S7 races three deliveries and
 * gets one settlement, where the same race on `/webhooks/stripe` gets three
 * (#882). The contrast is the point, and it is asserted rather than described.
 */
process.env.PAYMENT_WEBHOOK_SECRET = "paysec_t30_22";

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

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { expectRowCount } = await import("../../helpers/round-trip.js");
const { createPaymentTransaction, attachProviderRef } =
  await import("../../../src/repositories/payments/payment-transaction.repository.js");
const { armEnvSecrets, pendingOrder, postSigned, sign, PAYMENT_SECRET, CARRIER_SECRET } =
  await import("./_fixtures.js");

let app: FastifyInstance;
const URL = "/webhooks/payment/stripe";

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

/** A pending transaction a callback can name, attached to a pending order. */
async function pendingTransaction(): Promise<{ orderId: string; ref: string }> {
  const order = await pendingOrder();
  const ref = `ref_${Math.random().toString(36).slice(2)}`;
  const transaction = await createPaymentTransaction({
    organizationId: "org_root",
    providerKey: "stripe",
    amountMinor: 12000,
    currencyCode: "EUR",
    relatedType: "order",
    relatedId: order.id,
  });
  await attachProviderRef(transaction.id, ref);
  return { orderId: order.id, ref };
}

// A confirmation carries what the gateway took (M81 T81.8): the fixture's own
// amount, so every case below is a confirmation of THIS attempt.
const body = (payload: Record<string, unknown>) =>
  JSON.stringify({ amountMinor: 12000, currencyCode: "EUR", ...payload });
const send = (raw: string, secret = PAYMENT_SECRET) => postSigned(app, URL, raw, sign(raw, secret));

describe("POST /webhooks/payment/{providerKey} — the gateway-agnostic callback", () => {
  it("S1 202 — a verified confirmation settles the transaction and drives the order", async () => {
    const { orderId, ref } = await pendingTransaction();
    const raw = body({ providerRef: ref, status: "confirmed", bankRef: "BANK-1" });

    const res = await send(raw);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ accepted: true });

    const transaction = await prisma.paymentTransaction.findFirstOrThrow({
      where: { providerRef: ref },
    });
    expect(transaction.status).toBe("CONFIRMED");
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.paymentStatus).toBe("PAID");
  });

  it("🔴 F-164: a status that is not text is accepted and ignored, not a 500 the sender repeats", async () => {
    const { ref } = await pendingTransaction();

    for (const status of [1, true, null, { word: "paid" }, ["paid"]]) {
      const res = await send(body({ providerRef: ref, status }));
      expect(
        res.statusCode,
        `status ${JSON.stringify(status)} answered ${res.statusCode}: a signed sender repeats a 5xx for ever`,
      ).toBe(202);
    }
    // A reference that is not text is the same kind of unusable word.
    expect((await send(body({ providerRef: 12, status: "paid" }))).statusCode).toBe(202);
    const transaction = await prisma.paymentTransaction.findFirstOrThrow({
      where: { providerRef: ref },
    });
    expect(transaction.status).toBe("PENDING");
  });

  it("🔴 F-165: a notice with no bankRef leaves the payer's reference where it was", async () => {
    const { ref } = await pendingTransaction();
    await prisma.paymentTransaction.update({
      where: { providerRef: ref },
      data: { bankRef: "PAYER-TYPED-REF" },
    });

    expect((await send(body({ providerRef: ref, status: "confirmed" }))).statusCode).toBe(202);

    const transaction = await prisma.paymentTransaction.findFirstOrThrow({
      where: { providerRef: ref },
    });
    expect(transaction.status).toBe("CONFIRMED");
    expect(
      transaction.bankRef,
      "a notice that named no bankRef wrote null over the reference the payer gave",
    ).toBe("PAYER-TYPED-REF");
  });

  it("🔴 F-165: and a failure notice with no bankRef leaves it too; one that names it replaces it", async () => {
    const first = await pendingTransaction();
    await prisma.paymentTransaction.update({
      where: { providerRef: first.ref },
      data: { bankRef: "PAYER-TYPED-REF" },
    });
    await send(body({ providerRef: first.ref, status: "failed" }));
    expect(
      (await prisma.paymentTransaction.findFirstOrThrow({ where: { providerRef: first.ref } }))
        .bankRef,
    ).toBe("PAYER-TYPED-REF");

    const second = await pendingTransaction();
    await send(body({ providerRef: second.ref, status: "confirmed", bankRef: "BANK-NEW" }));
    expect(
      (await prisma.paymentTransaction.findFirstOrThrow({ where: { providerRef: second.ref } }))
        .bankRef,
    ).toBe("BANK-NEW");
  });

  it("S2 202 — a verified failure is a second, different verified path", async () => {
    const { orderId, ref } = await pendingTransaction();

    const res = await send(body({ providerRef: ref, status: "declined" }));
    expect(res.statusCode).toBe(202);
    const transaction = await prisma.paymentTransaction.findFirstOrThrow({
      where: { providerRef: ref },
    });
    expect(transaction.status).toBe("FAILED");
    // The order is not made unpayable by a declined card (#734).
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.paymentStatus).not.toBe("PAID");
  });

  it("S3 404 — an unknown provider key is refused BEFORE any secret is read", async () => {
    const raw = body({ providerRef: "x", status: "confirmed" });
    const res = await postSigned(
      app,
      "/webhooks/payment/not-a-gateway",
      raw,
      sign(raw, PAYMENT_SECRET),
    );
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "unknown_provider" });

    // Still 404 with no signature at all: the ordering means an unknown key
    // cannot be used to probe whether the surface is armed.
    const bare = await postSigned(app, "/webhooks/payment/not-a-gateway", raw, undefined);
    expect(bare.statusCode).toBe(404);
    expect(bare.body).toBe(res.body);
  });

  it("S4 503 — an unarmed surface says so, distinguishably (bundle AC 2)", async () => {
    const raw = body({ providerRef: "x", status: "confirmed" });
    delete process.env.PAYMENT_WEBHOOK_SECRET;
    const unarmed = await postSigned(app, URL, raw, sign(raw, PAYMENT_SECRET));
    armEnvSecrets();
    const forged = await postSigned(app, URL, raw, sign(raw, "the-wrong-secret"));

    expect(unarmed.statusCode).toBe(503);
    expect(unarmed.json()).toEqual({ error: "webhook_not_configured" });
    expect(forged.statusCode).toBe(401);
    expect(forged.json()).toEqual({ error: "invalid_signature" });
    // Distinguishable is the criterion, so the difference is asserted directly.
    expect(unarmed.statusCode).not.toBe(forged.statusCode);
  });

  it("S5 401 — 🔴 a valid signature over MODIFIED content is refused (bundle AC 1)", async () => {
    const { orderId, ref } = await pendingTransaction();
    const raw = body({ providerRef: ref, status: "declined" });
    const signature = sign(raw, PAYMENT_SECRET);
    const tampered = raw.replace("declined", "confirmed");
    expect(tampered.length).toBe(raw.length + 1);

    const res = await postSigned(app, URL, tampered, signature);
    expect(res.statusCode).toBe(401);
    // Nothing settled, and in particular the order was not paid by a forgery.
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.paymentStatus).toBe("PENDING");
    await expectRowCount("paymentTransaction", { providerRef: ref, status: "CONFIRMED" }, 0);
  });

  it("S6 401 — another surface's secret does not sign this one", async () => {
    const raw = body({ providerRef: "x", status: "confirmed" });
    // Each surface reads its own env var. A shared secret across the three
    // machine endpoints would make any provider's leak everyone's.
    const res = await postSigned(app, URL, raw, sign(raw, CARRIER_SECRET));
    expect(res.statusCode).toBe(401);
    const missing = await postSigned(app, URL, raw, undefined);
    expect(missing.statusCode).toBe(401);
  });

  it("S7 202 — eight concurrent callbacks drive one order to paid exactly once (#884)", async () => {
    // 🔴 STILL ASSERTED OVER REPEATED RACES, NOT OVER ONE.
    //
    // The defect's own measurement could not name a number: how many of three
    // callbacks won varied between two and three, so this counted the total
    // across four races and asserted "more than four". A fix makes the total
    // EXACTLY four, which is a stronger claim than any single race can make —
    // one lucky serialisation inside one race proves nothing, and four races
    // that each settle once is a property.
    //
    // The concurrency is raised from three to eight with the repair: a fixed
    // endpoint gets stronger under more pressure, where the defect had to be
    // measured under less.
    const RACES = 4;
    const CALLBACKS = 8;
    let paidEvents = 0;
    const statuses = new Set<number>();
    for (let race = 0; race < RACES; race += 1) {
      const { orderId, ref } = await pendingTransaction();
      const raw = body({ providerRef: ref, status: "confirmed" });
      const results = await Promise.all(Array.from({ length: CALLBACKS }, () => send(raw)));
      for (const result of results) statuses.add(result.statusCode);
      paidEvents += await prisma.orderEvent.count({ where: { orderId, type: "paid" } });
      await expectRowCount("paymentTransaction", { providerRef: ref, status: "CONFIRMED" }, 1);
    }

    // Every response is still a 202 — the repair must not turn a lost race into
    // a 5xx, because this provider retries on one and the retry re-enters the
    // race. The loser is simply told the truth: accepted, nothing to do.
    expect([...statuses]).toEqual([202]);
    expect(
      paidEvents,
      `${RACES} races of ${CALLBACKS} callbacks each settled ${paidEvents} times. ` +
        "`settlePaymentTransaction` puts its precondition in the WHERE clause now, so `changed` " +
        "is the database's answer and exactly one caller per race can be told it settled.",
    ).toBe(RACES);
  });

  it("S8 202 — a sequential redelivery changes nothing further", async () => {
    const { orderId, ref } = await pendingTransaction();
    const raw = body({ providerRef: ref, status: "confirmed" });
    expect((await send(raw)).statusCode).toBe(202);
    const notifiedOnce = mockNotify.notify.mock.calls.length;
    expect((await send(raw)).statusCode).toBe(202);

    await expectRowCount("orderEvent", { orderId, type: "paid" }, 1);
    expect(mockNotify.notify.mock.calls.length).toBe(notifiedOnce);
  });

  it("S9 202 — a verified event for an unknown reference does nothing (bundle AC 4)", async () => {
    const orders = await prisma.order.count();
    const res = await send(body({ providerRef: "ref_from_another_system", status: "confirmed" }));
    // Another tenant's traffic, or a ref this instance never issued: accepted
    // and ignored, never a 5xx that buys an unending retry.
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ accepted: true });
    expect(await prisma.order.count()).toBe(orders);
    await expectRowCount("paymentTransaction", { providerRef: "ref_from_another_system" }, 0);
  });

  it("S10 202 — an unmapped status word and an unreadable body are both ignored", async () => {
    const { orderId, ref } = await pendingTransaction();

    const unmapped = await send(body({ providerRef: ref, status: "under_review" }));
    expect(unmapped.statusCode).toBe(202);
    const junk = await postSigned(app, URL, "not json", sign("not json", PAYMENT_SECRET));
    expect(junk.statusCode).toBe(202);

    // Neither moved anything: a status this system has no opinion about is not
    // a reason to guess.
    const transaction = await prisma.paymentTransaction.findFirstOrThrow({
      where: { providerRef: ref },
    });
    expect(transaction.status).toBe("PENDING");
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.paymentStatus).toBe("PENDING");
  });

  it("S11 202 — an empty body is accepted, and the surface stays a no-op", async () => {
    const res = await postSigned(app, URL, "", sign("", PAYMENT_SECRET));
    expect(res.statusCode).toBe(202);
    expect(await prisma.order.count()).toBe(0);
  });

  it("S12 — 🔴 the comparison is constant-time, asserted at the source (bundle AC 1)", () => {
    // As in the Stripe document: a timing property is asserted where it is
    // decided, because the noise through `inject` dwarfs the signal.
    const source = readFileSync(
      join(import.meta.dirname, "../../../src/controllers/webhooks/payment-webhook.controller.ts"),
      "utf8",
    );
    const verifier = source.slice(source.indexOf("function verifySignature"));
    expect(verifier).toContain("timingSafeEqual");
    expect(verifier).not.toMatch(/expected\s*===\s*provided|provided\s*===\s*expected/);
  });
});
