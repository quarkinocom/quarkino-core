import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../../src/services/organization/constants.js";

/**
 * The tracker over HTTP, and the surface it replaces (#229, M50 T50.8).
 *
 * 🔴 THE REMOVAL AND THE REPLACEMENT ARE ONE CHANGE, AND ARE TESTED AS ONE.
 *
 * `events` leaving the customer's order response is the point of the issue —
 * shipping the tracker beside the old list is the failure mode #229 exists to
 * prevent. So the pair is asserted in one test: gone from the customer's body,
 * still on the operator's, same order, same moment. Either half alone would
 * pass against a system that ships both.
 *
 * 🔴 AND THE 404 HAS TO BE THE SAME 404.
 *
 * AC 6 asks for no new visibility path. A tracker that refused a stranger with
 * a different status, or a different body, would be an enumeration oracle for
 * order ids — so the two 404s are compared to each other rather than each
 * checked against `404`.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../../helpers/db.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
const { expectNoPii, expectNoInternalAnnotations } = await import("../../helpers/contract.js");

let app: FastifyInstance;
let seq = 0;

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
});

async function adminCookie(): Promise<string> {
  seq += 1;
  const user = await prisma.user.create({
    data: { email: `op-${seq}-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
  });
  const role = await prisma.role.create({
    data: {
      key: `k_${Math.random().toString(36).slice(2)}`,
      name: "Custom",
      level: 40,
      capabilities: { create: [{ capability: "orders:manage" }] },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: user.id, roleId: role.id } });
  await invalidateUser(user.id);
  return `access_token=${app.jwt.sign({ userId: user.id })}`;
}

/** A brand-new order: one customer, one line, and only its `created` event. */
async function freshOrder() {
  seq += 1;
  const customer = await prisma.user.create({
    data: { email: `buyer-${seq}-${Math.random().toString(36).slice(2)}@x.com` },
  });
  const order = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: customer.id,
    email: customer.email!,
    subtotalCents: 10000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 10000,
    netCents: 8197,
    vatCents: 1803,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ productEntryId: null, title: "Bag", reference: `R-${seq}`, unitPriceCents: 10000 }],
  });
  return { order, customer, cookie: `access_token=${app.jwt.sign({ userId: customer.id })}` };
}

/**
 * A return on an order, written directly.
 *
 * `raiseClaim` enforces the withdrawal window and refuses a second claim on the
 * same lines, and neither rule is what S6 is about — S6 is about two claim
 * numbers reaching one tracker. Writing the rows makes the fixture say what it
 * means; the claim service's own rules are tested where they live.
 */
async function claimOn(orderId: string, suffix: string) {
  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  return prisma.claim.create({
    data: {
      claimNumber: `CLM-${seq}-${suffix}`,
      orderId,
      email: order.email,
      reasonKey: "withdrawal",
      stateKey: "received",
      raisedAt: new Date("2026-05-10T00:00:00.000Z"),
      receivedAt: new Date("2026-05-12T00:00:00.000Z"),
    },
  });
}

/** A delivered order belonging to a real customer, plus an internal note. */
async function deliveredOrder() {
  seq += 1;
  const customer = await prisma.user.create({
    data: { email: `buyer-${seq}-${Math.random().toString(36).slice(2)}@x.com` },
  });
  const order = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: customer.id,
    email: customer.email!,
    subtotalCents: 10000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 10000,
    netCents: 8197,
    vatCents: 1803,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ productEntryId: null, title: "Bag", reference: `R-${seq}`, unitPriceCents: 10000 }],
  });
  await prisma.order.update({ where: { id: order.id }, data: { stateKey: "delivered" } });
  await prisma.orderEvent.create({
    data: {
      orderId: order.id,
      type: "delivered",
      message: "Left with the neighbour, customer was rude about it.",
    },
  });
  await prisma.timelineNode.create({
    data: {
      targetType: "order",
      targetId: order.id,
      kind: "note",
      type: "recorded",
      actorId: "admin-1",
      actorKind: "ADMIN",
    },
  });
  return {
    order,
    customer,
    cookie: `access_token=${app.jwt.sign({ userId: customer.id })}`,
  };
}

describe("GET /me/orders/{id}/tracker — the customer's own story of their order", () => {
  it("S1 200 — an allow-listed story, oldest first, with the operator's note absent", async () => {
    const { order, cookie } = await deliveredOrder();

    const response = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/tracker`,
      headers: { cookie },
    });

    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    expect(body.orderNumber).toBe(order.orderNumber);
    expect(body.entries.map((entry: { type: string }) => entry.type)).toEqual([
      "created",
      "delivered",
    ]);
    // The operator's note is on the same timeline and is not here; nor is the
    // sentence they typed about the customer.
    expect(response.body).not.toContain("rude");
    expect(response.body).not.toContain("note");
  });

  it("S2 🔴 an event kind nobody declared does not reach the wire", async () => {
    const { order, cookie } = await deliveredOrder();
    // A state an owner could add through the panel tomorrow. The workflow graph
    // is DATA since M29 T29.13, so a filter keyed on the bare event type would
    // let a state nobody reviewed surface the moment somebody named it.
    await prisma.orderEvent.create({
      data: {
        orderId: order.id,
        type: "flagged_for_fraud_review",
        message: "Card looks stolen, holding the parcel.",
      },
    });

    const response = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/tracker`,
      headers: { cookie },
    });

    expect(response.statusCode, response.body).toBe(200);
    const types = response.json().entries.map((entry: { type: string }) => entry.type);
    // This is the only assertion in the file a DENYLIST would fail. Every other
    // case here passes against a projection built the wrong way round.
    expect(
      types,
      "an undeclared kind reached the customer — the projection is filtering by exclusion, not by allow-list",
    ).not.toContain("flagged_for_fraud_review");
    // And the declared entries beside it are still there, so the assertion is
    // not passing because the tracker rendered nothing at all.
    expect(types).toEqual(["created", "delivered"]);
    expect(response.body).not.toContain("stolen");
  });

  it("S3 🔴 the entry shape has no field an operator's words could travel in", async () => {
    const { order, cookie } = await deliveredOrder();

    const response = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/tracker`,
      headers: { cookie },
    });

    expect(response.body).not.toContain("rude");
    // Stronger than "the sentence is absent": no entry carries ANY key beyond
    // the five the response schema declares, so there is nowhere for a stored
    // message to appear even if the projection started emitting one.
    const declared = ["kind", "type", "label", "occurredAt", "reference"].sort();
    for (const entry of response.json().entries as Record<string, unknown>[]) {
      expect(Object.keys(entry).sort()).toEqual(declared);
    }
  });

  it("S4 🔴 an internal note is absent while the fulfilment step beside it is present", async () => {
    const { order, cookie } = await deliveredOrder();
    // Both are rows in `timeline_nodes`, written the same way, differing only
    // in `kind`. A filter that fired on the SOURCE rather than the kind would
    // hide both — and would look correct in a test that only checked the note
    // was gone.
    await prisma.timelineNode.create({
      data: {
        targetType: "order",
        targetId: order.id,
        kind: "fulfilment",
        type: "packed",
        actorId: "admin-1",
        actorKind: "ADMIN",
      },
    });

    const response = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/tracker`,
      headers: { cookie },
    });

    const kinds = response.json().entries.map((entry: { kind: string }) => entry.kind);
    expect(
      kinds,
      "the fulfilment node vanished with the note — the filter is keyed on the table, not on the kind",
    ).toContain("fulfilment");
    expect(response.json().entries.some((e: { type: string }) => e.type === "recorded")).toBe(
      false,
    );
  });

  it("S5 🔴 entries are oldest-first whatever order they were written in", async () => {
    const { order, cookie } = await deliveredOrder();
    // Written newest-first, on purpose. The admin timeline IS newest-first, so
    // a projection that inherited its ordering would look right in a fixture
    // that happened to be inserted in sequence.
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "shipped", createdAt: new Date("2026-05-03T00:00:00.000Z") },
    });
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "paid", createdAt: new Date("2026-05-01T00:00:00.000Z") },
    });

    const response = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/tracker`,
      headers: { cookie },
    });

    const times = response.json().entries.map((entry: { occurredAt: string }) => entry.occurredAt);
    expect(
      [...times].sort(),
      "a tracker read newest-first tells the story backwards: a delivered order looks as if it has just been placed",
    ).toEqual(times);
    const types = response.json().entries.map((entry: { type: string }) => entry.type);
    expect(types.indexOf("paid")).toBeLessThan(types.indexOf("shipped"));
  });

  it("S6 🔴 two returns on one order each carry their own claim number", async () => {
    const { order, cookie } = await deliveredOrder();
    const first = await claimOn(order.id, "ONE");
    const second = await claimOn(order.id, "TWO");

    const response = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/tracker`,
      headers: { cookie },
    });

    const claims = (response.json().entries as { kind: string; reference: string | null }[]).filter(
      (entry) => entry.kind === "claim",
    );
    expect(claims.length).toBeGreaterThanOrEqual(2);
    // Two claims, two numbers. A single-claim fixture cannot tell this apart
    // from an implementation that stamps the first claim's number on every
    // entry — "Return received" twice with nothing to tell them apart is worse
    // than not showing it at all.
    expect(new Set(claims.map((entry) => entry.reference))).toEqual(
      new Set([first.claimNumber, second.claimNumber]),
    );
  });

  it("S7 an order with nothing but its creation event renders one entry", async () => {
    const { order, cookie } = await freshOrder();

    const response = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/tracker`,
      headers: { cookie },
    });

    expect(response.statusCode, response.body).toBe(200);
    // Not an error, and not an empty envelope. A customer who has just paid
    // opens this first, and it is the moment it is most likely to be looked at.
    expect(response.json().orderNumber).toBe(order.orderNumber);
    expect(response.json().entries.map((entry: { type: string }) => entry.type)).toEqual([
      "created",
    ]);
  });

  it("S15 no credential or internal annotation is in the body", async () => {
    const { order, cookie } = await deliveredOrder();
    await prisma.user.update({
      where: { id: (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).userId! },
      data: { passwordHash: "argon2-not-a-real-hash" },
    });

    const response = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/tracker`,
      headers: { cookie },
    });

    expectNoPii(response.json());
    expectNoInternalAnnotations(response.json());
  });

  it("S8 🔴 `events` is gone from the customer's order and still on the operator's", async () => {
    const { order, cookie } = await deliveredOrder();
    const operator = await adminCookie();

    const mine = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}`,
      headers: { cookie },
    });
    const theirs = await app.inject({
      method: "GET",
      url: `/admin/orders/${order.id}`,
      headers: { cookie: operator },
    });

    expect(mine.statusCode, mine.body).toBe(200);
    expect(theirs.statusCode, theirs.body).toBe(200);
    // One change, two halves. Asserted together because either alone passes
    // against a system that ships the tracker AND the old list.
    //
    // 🔴 What this does NOT prove, established by sabotage in T30.132: the
    // enforcing layer is `customerOrderSchema`, not `toCustomerOrderDTO`.
    // Removing the mapper's `const { events: _events, ... }` leaves all fifteen
    // tests in this file green, because Fastify strips a field the response
    // schema does not declare. Every consumer of the DTO is behind a schema
    // today, so there is no leak — but to prove an omission in this codebase you
    // must break the SCHEMA. A mapper-level sabotage reddens nothing.
    expect(mine.json().order).not.toHaveProperty("events");
    expect(theirs.json().order.events.length).toBeGreaterThan(0);
    // The free text was reaching the customer through `events`. It no longer
    // has a route.
    expect(mine.body).not.toContain("rude");
  });

  it("S9 the customer's LIST has lost it too", async () => {
    const { cookie } = await deliveredOrder();

    const list = await app.inject({ method: "GET", url: "/me/orders", headers: { cookie } });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().orders[0]).not.toHaveProperty("events");
    expect(list.body).not.toContain("rude");
  });

  it("S10 🔴 a stranger's 404 is byte-identical to one for an id that never existed", async () => {
    const { order } = await deliveredOrder();
    const stranger = await deliveredOrder();

    const notMine = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/tracker`,
      headers: { cookie: stranger.cookie },
    });
    const noSuchOrder = await app.inject({
      method: "GET",
      url: "/me/orders/does-not-exist/tracker",
      headers: { cookie: stranger.cookie },
    });

    expect(notMine.statusCode).toBe(404);
    // Byte-identical, not merely both 404: a different message would say
    // whether the id exists, which is the oracle AC 6 refuses.
    expect(notMine.body).toBe(noSuchOrder.body);
  });

  it("S14 401 — no cookie, and a garbage token", async () => {
    const { order } = await deliveredOrder();
    const anonymous = await app.inject({ method: "GET", url: `/me/orders/${order.id}/tracker` });
    expect(anonymous.statusCode).toBe(401);
    const garbage = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/tracker`,
      headers: { cookie: "access_token=garbage-not-a-token" },
    });
    expect(garbage.statusCode).toBe(401);
    expect(garbage.body).toBe(anonymous.body);
  });

  it("S12 a guest's lookup carries the tracker, and still no free text", async () => {
    const { order, customer } = await deliveredOrder();

    const response = await app.inject({
      method: "POST",
      url: "/orders/lookup",
      payload: { orderNumber: order.orderNumber, email: customer.email },
    });

    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    // A guest has no session to hang a second request on, and the lookup is a
    // POST precisely so an email never travels in a URL — so without this the
    // removal of `events` would have left a guest with nothing at all.
    expect(body.order).not.toHaveProperty("events");
    expect(body.tracker.entries.map((entry: { type: string }) => entry.type)).toEqual([
      "created",
      "delivered",
    ]);
    expect(response.body).not.toContain("rude");
  });

  it("S11 🔴 the guest lookup gives a mismatched email the same 404 as an unknown number", async () => {
    const { order } = await deliveredOrder();

    const wrongEmail = await app.inject({
      method: "POST",
      url: "/orders/lookup",
      payload: { orderNumber: order.orderNumber, email: "somebody.else@example.test" },
    });
    const unknownNumber = await app.inject({
      method: "POST",
      url: "/orders/lookup",
      payload: { orderNumber: "ORD-NO-SUCH-ORDER", email: "somebody.else@example.test" },
    });

    expect(wrongEmail.statusCode).toBe(404);
    // The other door. A real order number with the wrong email must not be
    // distinguishable from a number that was never issued, or the lookup
    // becomes an oracle for which orders exist.
    expect(wrongEmail.body).toBe(unknownNumber.body);
    expect(wrongEmail.body).not.toContain("rude");
  });

  it("S13 the label is in the caller's locale, in both catalogues", async () => {
    const { order, cookie } = await deliveredOrder();

    const response = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/tracker?locale=fa`,
      headers: { cookie },
    });
    expect(response.statusCode, response.body).toBe(200);
    const delivered = response
      .json()
      .entries.find((entry: { type: string }) => entry.type === "delivered");
    expect(delivered.label).toBe("تحویل داده شد");

    const english = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/tracker`,
      headers: { cookie },
    });
    const deliveredEn = english
      .json()
      .entries.find((entry: { type: string }) => entry.type === "delivered");
    // Both catalogues, not one. A key present in fa and missing in en would
    // surface as the raw key on an English customer's screen, and a test that
    // only checked the translated side would never see it.
    expect(deliveredEn.label).not.toBe(deliveredEn.type);
    expect(deliveredEn.label).not.toBe("تحویل داده شد");
    expect(deliveredEn.label.length).toBeGreaterThan(0);
  });
});
