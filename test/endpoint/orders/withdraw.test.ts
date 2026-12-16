import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Customer } from "./_fixtures.js";

/**
 * Endpoint QA — POST /me/orders/{id}/withdraw  (tier 2, user).
 * Scenarios: docs/endpoints/scenarios/orders/POST_me_orders_id_withdraw.md
 * Depends on: GET /me/orders/{id} (the same visibility rule).
 *
 * 🔴 THE WINDOW IS MEASURED FROM THE ORDER'S OWN DELIVERY EVENT.
 *
 * `deliveredAt` reads the `delivered` OrderEvent's `createdAt` and nothing
 * else — not `paidAt`, not the order date, not the state. So every scenario
 * here moves that ROW and leaves the real clock alone, which is the bundle's
 * AC 2 in full: the boundary is asserted to the minute, in both directions,
 * without a fake timer anywhere.
 *
 * 🔴 AND THE FOURTEEN DAYS ARE NO LONGER A CONSTANT.
 *
 * M40 T40.1f moved the window onto the `withdrawal` ClaimReason's own
 * `deadlineDays`, so the seed is what makes it fourteen. The scenarios read the
 * seeded row rather than hard-coding 14 twice — a test that repeated the number
 * would keep passing after an owner changed it, and would be asserting the
 * test's opinion rather than the shop's rule.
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

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest, seedClaimWorkflowForTest } =
  await import("../../helpers/db.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { expectPersisted, expectRowCount } = await import("../../helpers/round-trip.js");
const { makeCustomer, makeOrder, deliver, deliverMinutesAgo } = await import("./_fixtures.js");

let app: FastifyInstance;
/** The window the SHOP declares, read once from the seeded reason. */
let windowDays: number;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await seedClaimWorkflowForTest();
  vi.clearAllMocks();
  const reason = await prisma.claimReason.findUniqueOrThrow({ where: { key: "withdrawal" } });
  expect(reason.deadlineDays, "the withdrawal reason must declare a window").not.toBeNull();
  windowDays = reason.deadlineDays!;
});

const withdraw = (customer: Customer, id: string, payload: Record<string, unknown> = {}) =>
  app.inject({
    method: "POST",
    url: `/me/orders/${id}/withdraw`,
    headers: { cookie: customer.cookie },
    payload,
  });

describe("POST /me/orders/{id}/withdraw — the 14-day right of withdrawal", () => {
  it("S1 200 — a delivered order inside the window raises a real claim", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    await deliver(order.id, 3);

    const res = await withdraw(customer, order.id, { reason: "No longer suits me" });
    expect(res.statusCode).toBe(200);
    expect(res.json().withdrawal.notes.length).toBeGreaterThan(0);
    expect(res.json().withdrawal.deadline).toBeTruthy();

    // The response is the contract the storefront reads; the CLAIM is what
    // makes "where has my return got to" answerable at all (M40 T40.1f).
    const claim = await expectPersisted<{ note: string | null; deadlineAt: Date | null }>(
      "claim",
      { orderId: order.id },
      { reasonKey: "withdrawal" },
    );
    expect(claim.note).toBe("No longer suits me");
    expect(claim.deadlineAt).not.toBeNull();
  });

  it("S2 200 — a withdrawal with no reason is accepted, and covers every line", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    await deliver(order.id, 1);

    const res = await withdraw(customer, order.id);
    expect(res.statusCode).toBe(200);
    // The legacy endpoint had no line selection, so it means the whole order —
    // one claim item per line, asserted against the order's own line count.
    const lines = await prisma.orderLine.count({ where: { orderId: order.id } });
    await expectRowCount("claimItem", { claim: { orderId: order.id } }, lines);
  });

  it("S3 200/409 — 🔴 the boundary, to the minute, in both directions (bundle AC 2)", async () => {
    const customer = await makeCustomer(app);
    const minutes = windowDays * 24 * 60;

    const inside = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    await deliverMinutesAgo(inside.id, minutes - 1);
    const accepted = await withdraw(customer, inside.id);

    const outside = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    await deliverMinutesAgo(outside.id, minutes + 1);
    const refused = await withdraw(customer, outside.id);

    // One minute apart, on either side of the same edge. "Thirteen days works
    // and twenty does not" would also pass against a window of any length
    // between them — this pins the edge itself.
    expect(accepted.statusCode).toBe(200);
    expectError(refused, 409, "CONFLICT");
    expect(refused.json().error.message).toMatch(new RegExp(String(windowDays)));
    // And the refusal wrote nothing.
    await expectRowCount("claim", { orderId: outside.id }, 0);
  });

  it("S4 200 — the deadline returned is delivery + the shop's window, not today + the window", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    const deliveredDaysAgo = 5;
    await deliver(order.id, deliveredDaysAgo);

    const res = await withdraw(customer, order.id);
    const deadline = new Date(res.json().withdrawal.deadline).getTime();
    const expected = Date.now() + (windowDays - deliveredDaysAgo) * 24 * 60 * 60 * 1000;
    // Within a minute of "delivery plus the window", which is a different date
    // from "now plus the window" by five days — the mistake this catches.
    expect(Math.abs(deadline - expected)).toBeLessThan(60_000);
  });

  it("S5 409 — an order that was never delivered has no window at all", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });

    const res = await withdraw(customer, order.id);
    expectError(res, 409, "CONFLICT");
    // Deliberately not "a window measured from the order date": a legal figure
    // measured from a date nobody recorded is wrong in a dispute, which is
    // exactly when it is read.
    expect(res.json().error.message).toMatch(/delivered/i);
    await expectRowCount("claim", { orderId: order.id }, 0);
  });

  it("S6 409 — 🔴 a state change alone does not open the window; the EVENT does", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({
      userId: customer.id,
      email: customer.email,
      paid: true,
      stateKey: "delivered",
    });
    // `delivered` on the row, with no `delivered` event behind it. If the
    // service ever measured from the state, this would be accepted with a
    // window starting now — a fixture that only set the state would have made
    // every scenario above pass without reaching the window check.
    expectError(await withdraw(customer, order.id), 409, "CONFLICT");
  });

  it("S7 409 — withdrawing twice is refused, and leaves the first claim alone", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    await deliver(order.id, 2);

    expect((await withdraw(customer, order.id)).statusCode).toBe(200);
    const second = await withdraw(customer, order.id);
    expectError(second, 409, "CONFLICT");
    // Still one claim: a second would silently double a refund.
    await expectRowCount("claim", { orderId: order.id }, 1);
  });

  it("S8 200 — 🔴 exactly one record of the intent, not a claim AND a legacy event", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    await deliver(order.id, 2);

    await withdraw(customer, order.id);

    // Asserted over the ROWS. `events` left the customer's response shape in
    // M50, so an assertion against the response would have been vacuous — and
    // would have stayed green for as long as anybody looked at it.
    await expectRowCount("orderEvent", { orderId: order.id, type: "withdrawal_requested" }, 0);
    await expectRowCount("claim", { orderId: order.id }, 1);
  });

  it("S9 404 — a stranger's order and an unknown id are the same refusal", async () => {
    const mine = await makeCustomer(app);
    const theirs = await makeCustomer(app);
    const foreign = await makeOrder({ userId: theirs.id, email: theirs.email, paid: true });
    await deliver(foreign.id, 1);

    const cross = await withdraw(mine, foreign.id);
    const nowhere = await withdraw(mine, "cmnot0000000000000000000");
    expectError(cross, 404, "NOT_FOUND");
    expect(cross.body).toBe(nowhere.body);
    // A 404 that raised the claim anyway would be a return against somebody
    // else's order.
    await expectRowCount("claim", { orderId: foreign.id }, 0);
  });

  it("S10 404 — a DRAFT cannot be withdrawn from", async () => {
    const customer = await makeCustomer(app);
    const draft = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "draft",
      paid: true,
    });
    expectError(await withdraw(customer, draft.id), 404, "NOT_FOUND");
  });

  it("S11 401/400 — unauthenticated, and an unknown body field", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    await deliver(order.id, 1);

    expectError(
      await app.inject({ method: "POST", url: `/me/orders/${order.id}/withdraw`, payload: {} }),
      401,
    );
    expectError(
      await app.inject({
        method: "POST",
        url: `/me/orders/${order.id}/withdraw`,
        headers: { cookie: "access_token=not-a-jwt" },
        payload: {},
      }),
      401,
    );
    expectValidationError(await withdraw(customer, order.id, { lines: ["all"] }), "lines");
    await expectRowCount("claim", { orderId: order.id }, 0);
  });

  it("S12 200 — the response carries no credential material and no internal claim state", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    await deliver(order.id, 1);

    const res = await withdraw(customer, order.id);
    expectNoPii(res.json());
    // The customer is told their deadline and their obligations. The claim's
    // own workflow state is the operator's business.
    expect(res.json().order).not.toHaveProperty("events");
    expect(Object.keys(res.json().withdrawal).sort()).toEqual(["deadline", "notes"]);
  });
});
