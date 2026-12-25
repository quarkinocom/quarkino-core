import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Customer } from "./_fixtures.js";

/**
 * Endpoint QA — POST /me/orders/{id}/cancel  (tier 2, user).
 * Scenarios: docs/endpoints/scenarios/orders/POST_me_orders_id_cancel.md
 * Depends on: GET /me/orders/{id} (the same visibility rule).
 *
 * 🔴 EVERY REFUSAL ASSERTS THE ORDER DID NOT MOVE.
 *
 * The bundle's AC 1 asks for "no state change" on a refusal, and a 409 is not
 * evidence of one: the transition executor runs guards BEFORE its transaction
 * but pre-effects (a Stripe refund) before it too. A refusal that had already
 * refunded, or had moved the state and then failed, answers 409 just the same.
 * So each refusal re-reads the row.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  documentRenderQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);
const mockStripe = vi.hoisted(() => ({ refundPaymentIntent: vi.fn() }));
vi.mock("../../../src/lib/stripe/stripe.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/stripe/stripe.js")>()),
  ...mockStripe,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectPersisted, expectRowCount } = await import("../../helpers/round-trip.js");
const { makeCustomer, makeOrder } = await import("./_fixtures.js");
const { asAdmin } = await import("../../helpers/actors.js");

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
  mockStripe.refundPaymentIntent.mockResolvedValue({ id: "re_test", status: "succeeded" });
});

const cancel = (customer: Customer, id: string, payload: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: `/me/orders/${id}/cancel`,
    headers: { cookie: customer.cookie },
    payload,
  });

const list = (customer: Customer) =>
  app.inject({ method: "GET", url: "/me/orders/", headers: { cookie: customer.cookie } });

describe("POST /me/orders/{id}/cancel — the customer stops their own order", () => {
  it("S1 200 — cancels an unpaid order, and the row says so", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });

    const res = await cancel(customer, order.id, { confirm: true, reason: "Changed my mind" });
    expect(res.statusCode).toBe(200);
    expect(res.json().order.status).toBe("cancelled");

    // The 200 is not the proof; the row is (M30 exit criterion 3).
    const row = await expectPersisted<{ cancelledAt: Date | null }>(
      "order",
      { id: order.id },
      { stateKey: "cancelled" },
    );
    expect(row.cancelledAt).not.toBeNull();
    expect(mockStripe.refundPaymentIntent).not.toHaveBeenCalled();
  });

  it("S2 200 — 🔴 the cancellation round-trips an OrderEvent (bundle AC 1)", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    const before = await prisma.orderEvent.count({
      where: { orderId: order.id, type: "cancelled" },
    });
    expect(before).toBe(0);

    await cancel(customer, order.id, { confirm: true });

    // Exactly one, and of the right type. `events` left the customer's response
    // shape in M50 T50.8, so this can only be asserted over the rows — and a
    // response assertion would have passed against a field that no longer
    // exists for as long as anybody cared to look.
    await expectRowCount("orderEvent", { orderId: order.id, type: "cancelled" }, 1);
  });

  it("S3 200 — cancels a PAID, pre-dispatch order and refunds it once", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "paid",
      paid: true,
    });
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentIntentId: `pi_${order.id}` },
    });

    const res = await cancel(customer, order.id, { confirm: true });
    expect(res.statusCode).toBe(200);
    expect(res.json().order.status).toBe("cancelled");
    // The second happy path is a DIFFERENT transition (`cancel_paid`), with a
    // refund and a different guard set — not the same case with a flag moved.
    expect(mockStripe.refundPaymentIntent).toHaveBeenCalledTimes(1);
    await expectPersisted("order", { id: order.id }, { stateKey: "cancelled" });
  });

  it("S4 422 — `confirm: false` is refused by the guard, and nothing moves", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });

    const res = await cancel(customer, order.id, { confirm: false });
    // 422, not 400: the schema accepted the body and the workflow's own
    // `guard.customer_confirmed` refused it. The two are different layers and
    // report differently, which S5 is the other half of.
    expectError(res, 422, "VALIDATION_FAILED");
    await expectPersisted("order", { id: order.id }, { stateKey: "pending_payment" });
    await expectRowCount("orderEvent", { orderId: order.id, type: "cancelled" }, 0);
  });

  it("S5 400 — an omitted `confirm` names the field, and an unknown one is refused", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });

    expectValidationError(await cancel(customer, order.id, {}), "confirm");
    expectValidationError(
      await cancel(customer, order.id, { confirm: true, force: true }),
      "force",
    );
    // Neither reached the service, so the order is untouched by both.
    await expectPersisted("order", { id: order.id }, { stateKey: "pending_payment" });
  });

  it("S6 409 — 🔴 a dispatched order is refused, with no refund and no state change", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "handed_to_courier",
      paid: true,
    });
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentIntentId: `pi_${order.id}` },
    });

    const res = await cancel(customer, order.id, { confirm: true });
    expectError(res, 409, "CONFLICT");
    expect(res.json().error.message).toMatch(/returns/i);
    // The three things a refusal must not have done (bundle AC 1).
    await expectPersisted("order", { id: order.id }, { stateKey: "handed_to_courier" });
    await expectRowCount("orderEvent", { orderId: order.id, type: "cancelled" }, 0);
    expect(mockStripe.refundPaymentIntent).not.toHaveBeenCalled();
  });

  it("S7 409 — a delivered order is refused too, and stays delivered", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "delivered",
      paid: true,
    });
    expectError(await cancel(customer, order.id, { confirm: true }), 409, "CONFLICT");
    await expectPersisted("order", { id: order.id }, { stateKey: "delivered" });
  });

  it("S8 409 ✅ — cancelling twice says the order is CANCELLED, not dispatched (#873)", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });

    expect((await cancel(customer, order.id, { confirm: true })).statusCode).toBe(200);
    const second = await cancel(customer, order.id, { confirm: true });

    // The status was always right and the SENTENCE was wrong. `cancelMyOrder`
    // derives its refusal from "no customer transition reaches a CANCELLED
    // state", and rendered every such case as `order.already_dispatched` — so a
    // customer who double-clicked Cancel was told their cancelled order was on
    // its way and pointed at the returns flow for goods that were never sent.
    expectError(second, 409, "CONFLICT");
    expect(second.json().error.message).toMatch(/cancelled/i);
    expect(second.json().error.message).not.toMatch(/dispatched|returns/i);

    // Idempotent in the data, as it always was: still one cancellation.
    await expectRowCount("orderEvent", { orderId: order.id, type: "cancelled" }, 1);
  });

  it("S8b 409 ✅ — every state that refuses a cancel gives its OWN reason (#873)", async () => {
    // Enumerated from the STATE MACHINE, not from a list of keys: a shop invents
    // states, so a hand-written table would be right for the seed and silent for
    // every instance that used the feature. The service derives its answer from
    // `category` and `fulfilled`, which every state declares — invented ones
    // included — and this walks the same two columns.
    //
    // The property is not "each message is right" — a test cannot know that —
    // but that **no two different reasons share one sentence**, which is the
    // defect: one message stood for five situations and was false in four.
    const customer = await makeCustomer(app);
    const states = await prisma.orderState.findMany({ orderBy: { key: "asc" } });
    expect(states.length, "the workflow seeded no states").toBeGreaterThan(4);

    const seen = new Map<string, string[]>();
    for (const state of states) {
      if (!state.customerVisible) continue;
      const order = await makeOrder({
        userId: customer.id,
        email: customer.email,
        stateKey: state.key,
        paid: state.paid,
      });
      const res = await cancel(customer, order.id, { confirm: true });
      if (res.statusCode !== 409) continue;
      const message = res.json().error.message as string;
      // No brace ever reaches a reader — the rendered half of #974, asserted
      // here as well because this is the one place that renders every state.
      expect(message, `${state.key} rendered an unbound placeholder`).not.toMatch(/\{\w+\}/);
      const bucket =
        state.category === "CANCELLED"
          ? "cancelled"
          : state.fulfilled
            ? "fulfilled"
            : state.category;
      (seen.get(message) ?? seen.set(message, []).get(message)!).push(`${state.key}:${bucket}`);
    }
    expect(seen.size, "no state refused a cancel at all").toBeGreaterThan(1);
    for (const [message, sources] of seen) {
      const buckets = new Set(sources.map((s) => s.split(":")[1]));
      expect(
        [...buckets],
        `one sentence stands for ${[...buckets].join(" and ")} — that is #873: "${message}"`,
      ).toHaveLength(1);
    }
  });

  it("S9 404 — a stranger's order and an unknown id are the same refusal", async () => {
    const mine = await makeCustomer(app);
    const theirs = await makeCustomer(app);
    const foreign = await makeOrder({ userId: theirs.id, email: theirs.email });

    const cross = await cancel(mine, foreign.id, { confirm: true });
    const nowhere = await cancel(mine, "cmnot0000000000000000000", { confirm: true });
    expectError(cross, 404, "NOT_FOUND");
    expect(cross.body).toBe(nowhere.body);
    // A 404 that cancelled it anyway would be the worst of both.
    await expectPersisted("order", { id: foreign.id }, { stateKey: "pending_payment" });
  });

  it("S10 404 — a DRAFT cannot be cancelled through the customer's door", async () => {
    const customer = await makeCustomer(app);
    const draft = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "draft",
    });
    expectError(await cancel(customer, draft.id, { confirm: true }), 404, "NOT_FOUND");
    await expectPersisted("order", { id: draft.id }, { stateKey: "draft" });
  });

  it("S11 401 — no cookie and a garbage token are both refused, and nothing moves", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });

    expectError(
      await app.inject({
        method: "POST",
        url: `/me/orders/${order.id}/cancel`,
        payload: { confirm: true },
      }),
      401,
    );
    expectError(
      await app.inject({
        method: "POST",
        url: `/me/orders/${order.id}/cancel`,
        headers: { cookie: "access_token=not-a-jwt" },
        payload: { confirm: true },
      }),
      401,
    );
    await expectPersisted("order", { id: order.id }, { stateKey: "pending_payment" });
  });

  it("S12 200 — the reason the customer gave is recorded on the event", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });

    await cancel(customer, order.id, { confirm: true, reason: "Ordered the wrong size" });

    // Recorded somewhere readable, not merely accepted: a reason the system
    // takes and drops is worse than a field that was never offered.
    const events = await prisma.orderEvent.findMany({ where: { orderId: order.id } });
    const written = JSON.stringify(events);
    const order2 = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(
      written.includes("Ordered the wrong size") ||
        JSON.stringify(order2).includes("Ordered the wrong size"),
      "the cancellation reason reached neither the order row nor its events",
    ).toBe(true);
  });
});

describe("the customer's order says who cancelled it and why, in a ready reason", () => {
  const read = (customer: Customer, id: string, locale = "en") =>
    app.inject({
      method: "GET",
      url: `/me/orders/${id}`,
      headers: { cookie: customer.cookie, "accept-language": locale },
    });
  const adminCancel = async (id: string, body: Record<string, unknown>) => {
    const { cookie } = await asAdmin(app, ["orders:manage"]);
    return app.inject({
      method: "PATCH",
      url: `/admin/orders/${id}/status`,
      headers: { cookie },
      payload: { status: "cancelled", ...body },
    });
  };
  const NOTE = "Internal: the buyer sounded odd on the phone, ask Bob";

  it("S10 200 — not cancelled: `cancellation` is null", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    expect((await read(customer, order.id)).json().order.cancellation).toBeNull();
  });

  it("S11 200 — the customer's own cancel: by customer, customer_request, and their words are not echoed as the reason", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    const res = await cancel(customer, order.id, { confirm: true, reason: "Changed my mind" });
    expect(res.statusCode, res.body).toBe(200);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(res.json().order.cancellation).toEqual({
      by: "customer",
      at: row.cancelledAt!.toISOString(),
      reasonKey: "customer_request",
      reason: "You cancelled the order",
    });
    const fa = (await read(customer, order.id, "fa")).json().order.cancellation;
    expect(fa.reasonKey).toBe("customer_request");
    expect(fa.reason).not.toBe("You cancelled the order");
  });

  it("S12 200 — 🔒 the shop cancels with a ready reason and a note: the customer reads the reason, never the note", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    const res = await adminCancel(order.id, {
      reason: NOTE,
      cancellationReasonKey: "out_of_stock",
    });
    expect(res.statusCode, res.body).toBe(200);

    for (const view of [await read(customer, order.id), await list(customer)]) {
      expect(view.body).not.toContain("ask Bob");
    }
    expect((await read(customer, order.id)).json().order.cancellation).toMatchObject({
      by: "shop",
      reasonKey: "out_of_stock",
      reason: "An item is no longer available",
    });
  });

  it("S13 200 — the shop cancels naming no reason: shop_decision; an unknown key is a 400", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    expectValidationError(
      await adminCancel(order.id, { reason: NOTE, cancellationReasonKey: "the_buyer_is_rude" }),
      "cancellationReasonKey",
    );
    expect((await adminCancel(order.id, { reason: NOTE })).statusCode).toBe(200);
    expect((await read(customer, order.id)).json().order.cancellation).toMatchObject({
      by: "shop",
      reasonKey: "shop_decision",
    });
  });
});
