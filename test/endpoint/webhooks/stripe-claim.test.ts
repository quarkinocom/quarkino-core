import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The webhook CLAIM, on its own — #882 AC4 (wave 3, W3.4).
 *
 * `stripe.test.ts` next door proves the claim stops the race. This file proves
 * the other half, which is the half that is easy to get wrong in the safe
 * direction: **a claim must not outlive a handler that failed.**
 *
 * Insert-first is the correct idiom, and its failure mode is that the row
 * survives an exception. Stripe then retries the delivery, the retry finds the
 * row, and the endpoint answers "already handled" for an event whose effects
 * never ran. The customer's payment is acknowledged by a system that never
 * settled the order, and nothing is red anywhere: the table says the event was
 * processed, and it was — right up until it threw.
 *
 * This lives in its own file because proving it needs the handler to fail on
 * demand, which means mocking the service — and `stripe.test.ts` drives the
 * real one on purpose.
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

/** The handler, replaced so it can be made to fail. */
const mockService = vi.hoisted(() => ({ handleStripeEvent: vi.fn() }));
// The payments module's handler since M81 T81.8. The rest of the file is kept:
// its source constant is what other modules name the webhook by.
vi.mock("../../../src/services/payments/stripe-webhook.service.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ...mockService,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { postStripe, stripeEvent, stripeSignature, STRIPE_SECRET, armEnvSecrets } =
  await import("./_fixtures.js");

let app: FastifyInstance;
beforeAll(async () => {
  armEnvSecrets();
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  mockService.handleStripeEvent.mockResolvedValue(undefined);
});

const send = (raw: string) => postStripe(app, raw, stripeSignature(raw, STRIPE_SECRET));
const event = (id: string) => stripeEvent(id, "payment_intent.succeeded", { id: `pi_${id}` });

describe("POST /webhooks/stripe — the event claim, and giving it back (#882)", () => {
  it("a handled event leaves its claim behind, so a redelivery is a no-op", async () => {
    const raw = event("evt_claim_ok");

    expect((await send(raw)).statusCode).toBe(200);
    expect((await send(raw)).statusCode).toBe(200);

    expect(mockService.handleStripeEvent).toHaveBeenCalledTimes(1);
    expect(await prisma.webhookEvent.count({ where: { id: "evt_claim_ok" } })).toBe(1);
  });

  it("🔴 a handler that THROWS leaves no claim, so Stripe's retry runs it", async () => {
    const raw = event("evt_claim_fail");
    mockService.handleStripeEvent.mockRejectedValueOnce(new Error("gateway blew up"));

    // The 500 is the point: it is what asks Stripe to deliver again.
    expect((await send(raw)).statusCode).toBe(500);
    expect(
      await prisma.webhookEvent.count({ where: { id: "evt_claim_fail" } }),
      "the claim survived a failed handler. Stripe's retry will now be told this event was " +
        "already processed, and its effects will never run — a payment acknowledged by a system " +
        "that never settled the order, with nothing red anywhere.",
    ).toBe(0);

    // The retry, which is the whole reason the claim was released.
    expect((await send(raw)).statusCode).toBe(200);
    expect(mockService.handleStripeEvent).toHaveBeenCalledTimes(2);
    expect(await prisma.webhookEvent.count({ where: { id: "evt_claim_fail" } })).toBe(1);
  });

  it("the claim is taken BEFORE the handler runs, not after it", async () => {
    // 🔴 The ordering is the entire defect, and it is invisible in any test
    // that only looks at the end state: recording the event after a successful
    // handler leaves exactly the same row. So the assertion is made from
    // INSIDE the handler, where "has the claim been taken yet?" is a question
    // with two different answers.
    let claimedDuringHandler: number | null = null;
    mockService.handleStripeEvent.mockImplementationOnce(async () => {
      claimedDuringHandler = await prisma.webhookEvent.count({ where: { id: "evt_claim_order" } });
    });

    expect((await send(event("evt_claim_order"))).statusCode).toBe(200);
    expect(
      claimedDuringHandler,
      "the handler ran before the event was claimed, which is the check-then-act window #882 " +
        "reported — two deliveries can both be inside the handler at once.",
    ).toBe(1);
  });

  it("an invalid signature never takes a claim", async () => {
    const raw = event("evt_claim_forged");
    const res = await postStripe(app, raw, stripeSignature(raw, "whsec_wrong"));

    expect(res.statusCode).toBe(400);
    expect(await prisma.webhookEvent.count({ where: { id: "evt_claim_forged" } })).toBe(0);
    expect(mockService.handleStripeEvent).not.toHaveBeenCalled();
  });

  it("🔴 F-162: a claim whose handler never finished is retaken once it is stale", async () => {
    const raw = event("evt_claim_stale");
    // The process that took the claim died inside the handler: the row is there,
    // it was never finished, and it is an hour old.
    await prisma.webhookEvent.create({
      data: {
        id: "evt_claim_stale",
        type: "payment_intent.succeeded",
        claimedAt: new Date(Date.now() - 60 * 60 * 1000),
      },
    });

    expect((await send(raw)).statusCode).toBe(200);
    expect(
      mockService.handleStripeEvent,
      "an unfinished claim an hour old was treated as a handled event. The process that took it " +
        "died; Stripe's retry was answered 200 and the payment was never applied.",
    ).toHaveBeenCalledTimes(1);
    const row = await prisma.webhookEvent.findUniqueOrThrow({ where: { id: "evt_claim_stale" } });
    expect(row.handledAt).not.toBeNull();

    // And now it is finished: the next repeat is a no-op.
    expect((await send(raw)).statusCode).toBe(200);
    expect(mockService.handleStripeEvent).toHaveBeenCalledTimes(1);
  });

  it("F-162: a claim still being handled is not taken from its holder", async () => {
    const raw = event("evt_claim_fresh");
    await prisma.webhookEvent.create({
      data: { id: "evt_claim_fresh", type: "payment_intent.succeeded", claimedAt: new Date() },
    });

    expect((await send(raw)).statusCode).toBe(200);
    expect(mockService.handleStripeEvent).not.toHaveBeenCalled();
  });

  it("🔴 F-162: of several repeats arriving together at a stale claim, one handles it", async () => {
    const raw = event("evt_claim_stale_race");
    await prisma.webhookEvent.create({
      data: {
        id: "evt_claim_stale_race",
        type: "payment_intent.succeeded",
        claimedAt: new Date(Date.now() - 60 * 60 * 1000),
      },
    });
    mockService.handleStripeEvent.mockImplementation(
      () => new Promise((resolve) => setTimeout(resolve, 50)),
    );

    const results = await Promise.all(Array.from({ length: 6 }, () => send(raw)));

    expect(results.map((r) => r.statusCode)).toEqual(Array(6).fill(200));
    expect(
      mockService.handleStripeEvent,
      "the retake of a stale claim is not atomic: several repeats took it together and each ran the handler.",
    ).toHaveBeenCalledTimes(1);
  });
});
