import { upsertCoupon } from "../../helpers/coupons.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../../src/services/organization/constants.js";
import type { Capability } from "../../../src/services/authz/capabilities.js";

/**
 * The close/reopen surface and its gate (#278, M50 T50.5a).
 *
 * 🔴 AC 4 IS A CAPABILITY NOBODY MAY HOLD BY ACCIDENT, AND THAT CUTS BOTH WAYS.
 *
 * Reopening restates a period that has already been reported on, so
 * `orders:manage` must not carry it. The trap is testing only that half: a
 * capability no role expands to is refused for everybody, which looks exactly
 * like a working gate until somebody needs to pass it. Both directions are
 * asserted here — refused without the grant, and SUCCEEDS with it — and the
 * operator holding it is BUILT rather than a string checked against a catalog.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
const { seedClaimWorkflowForTest } = await import("../../helpers/db.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");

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

/** An id shaped like a real one that has never been issued. */
const NEVER_ISSUED = "clnever00000000000000000";

/** A token that parses as nothing. */
const GARBAGE = "access_token=not-a-real-token";

/**
 * An admin whose role grants exactly the listed capabilities, and their id.
 *
 * Built rather than asserted about: a test that checks `"orders.reopen.create"`
 * appears in the catalog proves the string exists, not that anybody can pass
 * the gate holding it (`do-milestone` §5).
 */
/**
 * A one-off admin holding exactly these capabilities.
 *
 * 🔴 `Capability`, not `string[]` (#1069). Three files carry a copy of this
 * helper and all three typed it `string[]`, so `orders:view` and
 * `reports:manage` — neither of which exists — were granted here and silently
 * dropped by `resolveCapabilities`, leaving a least-privilege test whose actor
 * held nothing. `test/helpers/actors.ts` has had the right type all along; the
 * copies lost it. With the type back, the next invented capability is a compile
 * error rather than a false pass.
 */
async function actorGranting(
  capabilities: readonly Capability[],
): Promise<{ cookie: string; id: string }> {
  seq += 1;
  const user = await prisma.user.create({
    data: { email: `gate-${seq}-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
  });
  const role = await prisma.role.create({
    data: {
      key: `k_${Math.random().toString(36).slice(2)}`,
      name: "Custom",
      level: 40,
      capabilities: { create: capabilities.map((capability) => ({ capability })) },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: user.id, roleId: role.id } });
  await invalidateUser(user.id);
  return { cookie: `access_token=${app.jwt.sign({ userId: user.id })}`, id: user.id };
}

async function deliveredOrder() {
  seq += 1;
  const order = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email: "buyer@example.com",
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
  return prisma.order.update({
    where: { id: order.id },
    data: { stateKey: "delivered", paymentStatus: "PAID", paidAt: new Date(), paidCents: 10000 },
  });
}

describe("POST /admin/orders/{id}/close — closing and reopening over HTTP (#278)", () => {
  it("lets an orders:manage holder close, and refuses them the reopen", async () => {
    const { cookie } = await actorGranting(["orders:manage"]);
    const order = await deliveredOrder();

    const close = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/close`,
      headers: { cookie },
    });
    expect(close.statusCode, close.body).toBe(200);
    expect(close.json().order.closedAt).toBeTruthy();

    // AC 4 / AC 11. Closing is the ordinary end of the job; reversing it is a
    // supervisor's call, and `orders:manage` is exactly the grant a fulfilment
    // role holds.
    const reopen = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/reopen`,
      headers: { cookie },
      payload: { reason: "changed my mind" },
    });
    expect(reopen.statusCode).toBe(403);
    // Refused at the GATE, so nothing happened.
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.closedAt).not.toBeNull();
    expect(await prisma.orderReopen.count({ where: { orderId: order.id } })).toBe(0);
  });

  it("lets a holder of orders.reopen.create actually reopen — the other half", async () => {
    // AC 12. Without this the assertion above is satisfied by a capability that
    // does not work for anybody.
    const closer = await actorGranting(["orders:manage"]);
    const supervisor = await actorGranting(["orders:manage", "order_reopen:manage"]);
    const order = await deliveredOrder();

    await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/close`,
      headers: { cookie: closer.cookie },
    });
    const reopen = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/reopen`,
      headers: { cookie: supervisor.cookie },
      payload: { reason: "VAT correction" },
    });

    expect(reopen.statusCode).toBe(200);
    expect(reopen.json().order.closedAt).toBeNull();
    const rows = await prisma.orderReopen.findMany({ where: { orderId: order.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: supervisor.id, reason: "VAT correction" });
  });

  it("refuses a reopen with no usable reason — at the schema, and then at the service", async () => {
    const { cookie } = await actorGranting(["orders:manage", "order_reopen:manage"]);
    const order = await deliveredOrder();
    await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/close`,
      headers: { cookie },
    });

    // Two layers, and they are not interchangeable. The SCHEMA catches the
    // shape — absent, or empty — and answers 400 with field details, which is
    // what every other endpoint here does for a malformed body. The SERVICE
    // catches the semantics: `"   "` is a string of length three and a reason
    // of length zero, so it satisfies `minLength` and has to be refused a layer
    // later, as a 422. Asserting one number for both would mean either the
    // schema stopped validating or the service stopped trimming, and the test
    // could not tell which.
    for (const payload of [{}, { reason: "" }]) {
      const res = await app.inject({
        method: "POST",
        url: `/admin/orders/${order.id}/reopen`,
        headers: { cookie },
        payload,
      });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json().error.details.fields).toBeTruthy();
    }

    const blank = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/reopen`,
      headers: { cookie },
      payload: { reason: "   " },
    });
    expect(blank.statusCode).toBe(422);
    expect(blank.json().error.details.fields).toHaveProperty("reason");

    // Nothing written by any of the three, and the order is still closed.
    expect(await prisma.orderReopen.count({ where: { orderId: order.id } })).toBe(0);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.closedAt).not.toBeNull();
  });

  it("returns the history paginated, with the operator resolved beside their id", async () => {
    // `orders.view` used to be the third member — a permission in a capability
    // column, dropped at resolve time and already covered by `orders:manage`
    // (#1069). Found by the type, not by a failing assertion.
    const { cookie, id } = await actorGranting(["orders:manage", "order_reopen:manage"]);
    const order = await deliveredOrder();
    for (const n of [1, 2]) {
      await app.inject({
        method: "POST",
        url: `/admin/orders/${order.id}/close`,
        headers: { cookie },
      });
      await app.inject({
        method: "POST",
        url: `/admin/orders/${order.id}/reopen`,
        headers: { cookie },
        payload: { reason: `correction ${n}` },
      });
    }

    const res = await app.inject({
      method: "GET",
      url: `/admin/orders/${order.id}/reopens?page=1&pageSize=1`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    // Oldest first: this is a sequence, not a queue.
    expect(body.reopens).toHaveLength(1);
    expect(body.reopens[0].reason).toBe("correction 1");
    // Beside the id, never instead of it (#545).
    expect(body.reopens[0].actorId).toBe(id);
    expect(body.reopens[0].actor).toMatchObject({ id, deleted: false });
  });

  it("refuses an admin holding neither grant every one of the three routes", async () => {
    const { cookie } = await actorGranting(["media:manage"]);
    const order = await deliveredOrder();
    for (const [method, url] of [
      ["POST", `/admin/orders/${order.id}/close`],
      ["POST", `/admin/orders/${order.id}/reopen`],
      ["GET", `/admin/orders/${order.id}/reopens`],
    ] as const) {
      const res = await app.inject({
        method,
        url,
        headers: { cookie },
        ...(method === "POST" ? { payload: { reason: "x" } } : {}),
      });
      expect(res.statusCode, url).toBe(403);
    }
  });

  // --- #284 AC 6: releasing a coupon redemption is its own grant ------------

  async function paidOrderWithCoupon(code: string) {
    seq += 1;
    await upsertCoupon({
      where: { code },
      update: { timesUsed: 1 },
      create: { code, isActive: true, timesUsed: 1, rules: [] },
    });
    const order = await createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: null,
      email: "buyer@example.com",
      subtotalCents: 10000,
      discountCents: 1000,
      shippingCents: 0,
      totalCents: 9000,
      netCents: 7377,
      vatCents: 1623,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      lines: [{ productEntryId: null, title: "Bag", reference: `G-${seq}`, unitPriceCents: 10000 }],
    });
    return prisma.order.update({
      where: { id: order.id },
      data: {
        couponCode: code,
        stateKey: "paid",
        paymentStatus: "PAID",
        paidAt: new Date(),
        paidCents: 9000,
      },
    });
  }

  it("refuses a coupons:manage holder the release, and lets the grant holder through", async () => {
    // Both halves, and the negative one is the point: editing the code list
    // decides what is on offer from now on, while releasing reaches into a
    // settled order and raises what a customer owes.
    const marketer = await actorGranting(["coupons:manage", "orders:manage"]);
    const supervisor = await actorGranting([
      "coupons:manage",
      "orders:manage",
      "coupon_release:manage",
    ]);

    const refused = await paidOrderWithCoupon("GATE1");
    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/${refused.id}/coupons/GATE1/release`,
      headers: { cookie: marketer.cookie },
      payload: { reason: "cancelled by phone" },
    });
    expect(res.statusCode).toBe(403);
    // Refused at the gate, so the money did not move.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: refused.id } })).totalCents).toBe(
      9000,
    );

    const allowed = await paidOrderWithCoupon("GATE2");
    const ok = await app.inject({
      method: "POST",
      url: `/admin/orders/${allowed.id}/coupons/GATE2/release`,
      headers: { cookie: supervisor.cookie },
      payload: { reason: "cancelled by phone" },
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ restoredCents: 1000 });
    expect(ok.json().order.totalCents).toBe(10000);
  });

  it("records the release with the actor, the code and the reason", async () => {
    // #284 AC 7. The reason is the point of the record: the question asked of a
    // released redemption later is "why does this campaign show one fewer use
    // than orders sold", and a capability check cannot answer it.
    const supervisor = await actorGranting(["orders:manage", "coupon_release:manage"]);
    const order = await paidOrderWithCoupon("AUDIT1");

    await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/coupons/AUDIT1/release`,
      headers: { cookie: supervisor.cookie },
      payload: { reason: "  order amended after the sale  " },
    });

    const [entry, ...rest] = await prisma.auditLog.findMany({
      where: { targetId: order.id, action: "coupon.released" },
    });
    expect(rest).toHaveLength(0);
    expect(entry).toMatchObject({
      actorId: supervisor.id,
      metadata: { code: "AUDIT1", reason: "order amended after the sale", restoredCents: 1000 },
    });
  });

  it("refuses a release with no reason at the schema", async () => {
    const supervisor = await actorGranting(["orders:manage", "coupon_release:manage"]);
    const order = await paidOrderWithCoupon("NOREASON");

    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/coupons/NOREASON/release`,
      headers: { cookie: supervisor.cookie },
      payload: {},
    });
    expect(res.statusCode).toBe(400);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).couponCode).toBe(
      "NOREASON",
    );
  });
});

/**
 * The accounting boundary, endpoint by endpoint (M50 T50.5a, T30.130).
 *
 * The describe above covers the GATE — both directions of `orders.reopen.create`
 * — and the reason's two validation layers, and those are credited from the
 * scenario documents rather than rewritten here.
 *
 * What follows is the boundary itself: that it is shut to editing and open to
 * money, that the refusal NAMES the closure rather than the terminality it
 * coincides with, which orders may be closed at all, and that the history is
 * append-only in the sense that matters — the earlier row does not move.
 *
 * 🔴 And that none of the three endpoints is bounded by the acting organisation
 * (#1052), while the list beside them is.
 */
describe("the boundary itself (T30.130)", () => {
  /** An operator who may close, reopen and read. */
  const operator = () => actorGranting(["orders:manage", "order_reopen:manage"]);

  function call(
    cookie: string | undefined,
    method: "GET" | "POST" | "PUT" | "DELETE",
    url: string,
    payload?: Record<string, unknown>,
  ) {
    return app.inject({
      method,
      url,
      ...(cookie ? { headers: { cookie } } : {}),
      ...(payload === undefined ? {} : { payload }),
    });
  }

  /** A delivered order in a second organisation. */
  async function orderElsewhere() {
    const organization = await prisma.organization.create({
      data: { key: `beta-${Math.random().toString(36).slice(2, 8)}`, name: "Beta" },
    });
    const order = await deliveredOrder();
    await prisma.order.update({
      where: { id: order.id },
      data: { organizationId: organization.id },
    });
    return { organization, order };
  }

  // --- POST /admin/orders/{id}/close ----------------------------------------

  it("#1052 — refuses to close an order the operator's own list will not show them", async () => {
    const { cookie } = await operator();
    const theirs = await orderElsewhere();

    const list = await call(cookie, "GET", "/admin/orders/");
    const closed = await call(cookie, "POST", `/admin/orders/${theirs.order.id}/close`);

    // The contrast WAS the finding: the surface that enumerates was bounded and
    // the surface that acts by id was not. Both halves are asserted, because
    // asserting the 404 alone would still pass if the list had silently started
    // returning everything.
    expect((list.json().orders as { id: string }[]).map((o) => o.id)).not.toContain(
      theirs.order.id,
    );
    expect(closed.statusCode).toBe(404);
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: theirs.order.id } })).closedAt,
    ).toBeNull();
  });

  it("stamps the closure with the moment and the operator who declared it", async () => {
    const { cookie, id } = await operator();
    const order = await deliveredOrder();

    const res = await call(cookie, "POST", `/admin/orders/${order.id}/close`);

    expect(res.statusCode).toBe(200);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    // An accounting boundary needs all four: declared, attributed, dated,
    // reversible. Two of them are these columns.
    expect(row.closedAt).not.toBeNull();
    expect(row.closedByAdminId).toBe(id);
  });

  it("🔴 names the CLOSURE when a line is removed, and not the terminality it coincides with", async () => {
    const { cookie } = await operator();
    const order = await deliveredOrder();
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id } });

    const whileOpen = await call(cookie, "DELETE", `/admin/orders/${order.id}/lines/${line.id}`);
    await call(cookie, "POST", `/admin/orders/${order.id}/close`);
    const whileClosed = await call(cookie, "DELETE", `/admin/orders/${order.id}/lines/${line.id}`);

    // A closed order is ALWAYS terminal, so a test that only asserted 409 on a
    // closed order would pass against an implementation with no closure check
    // at all — terminality already refuses it. The two messages differing is
    // the only thing that distinguishes them (AC1).
    expectError(whileOpen, 409, "CONFLICT");
    expectError(whileClosed, 409, "CONFLICT");
    expect(String(whileOpen.json().error.message)).not.toBe(
      String(whileClosed.json().error.message),
    );
    expect(String(whileClosed.json().error.message)).toContain("closed");
    expect(String(whileClosed.json().error.message)).toContain("reopened");
  });

  it("🔴 names the closure on the address route too, so the chokepoint claim is checked twice", async () => {
    const { cookie } = await operator();
    const order = await deliveredOrder();
    const address = {
      address: {
        firstName: "Giulia",
        lastName: "Rossi",
        address1: "Corso Buenos Aires 33",
        zip: "20124",
        city: "Milano",
        countryCode: "IT",
      },
    };

    const whileOpen = await call(cookie, "PUT", `/admin/orders/${order.id}/address`, address);
    await call(cookie, "POST", `/admin/orders/${order.id}/close`);
    const whileClosed = await call(cookie, "PUT", `/admin/orders/${order.id}/address`, address);

    // The claim is that every edit route reaches ONE chokepoint. One route
    // reaching it is consistent with the other three having their own copy.
    expectError(whileOpen, 409, "CONFLICT");
    expectError(whileClosed, 409, "CONFLICT");
    expect(String(whileClosed.json().error.message)).toContain("settled period");
    expect(String(whileOpen.json().error.message)).not.toBe(
      String(whileClosed.json().error.message),
    );
  });

  it("says so on the edit policy, which is the surface a panel greys buttons out from", async () => {
    const { cookie } = await operator();
    const order = await deliveredOrder();
    await call(cookie, "POST", `/admin/orders/${order.id}/close`);

    const res = await call(cookie, "GET", `/admin/orders/${order.id}/edit-policy`);

    expect(res.statusCode).toBe(200);
    expect(res.json().policy).toMatchObject({
      mayEditLines: false,
      mayEditAddress: false,
      refusedBecause: "order_close.edit_closed",
      amountChangesRefusedBecause: "order_close.edit_closed",
    });
  });

  it("🔴 answers a refund identically whether or not the order is closed", async () => {
    const { cookie } = await operator();
    const order = await deliveredOrder();

    const whileOpen = await call(cookie, "POST", `/admin/orders/${order.id}/refund`);
    await call(cookie, "POST", `/admin/orders/${order.id}/close`);
    const whileClosed = await call(cookie, "POST", `/admin/orders/${order.id}/refund`);

    // AC2 asks that a closed order still accepts a refund. It cannot be shown
    // through this route: the only `refunded` edge in the graph is
    // `paid → refunded`, and `paid` is not terminal, so an order that can be
    // refunded here can never be closed. What IS shown is that the closure is
    // not what refuses it — byte for byte the same answer, neither mentioning
    // it. The money path a closed order's money actually moves through is
    // `refundOrderPayment`, which never consults the edit policy.
    expect(whileClosed.body).toBe(whileOpen.body);
    expect(whileClosed.body).not.toContain("settled period");
  });

  it("🔴 lets a customer raise a claim against a closed order", async () => {
    const { cookie } = await operator();
    const customer = await prisma.user.create({
      data: { email: `buyer-${Math.random().toString(36).slice(2, 8)}@x.com`, role: "CUSTOMER" },
    });
    const order = await deliveredOrder();
    await prisma.order.update({
      where: { id: order.id },
      data: { userId: customer.id, email: customer.email! },
    });
    await prisma.orderEvent.create({ data: { orderId: order.id, type: "delivered" } });
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id } });
    await call(cookie, "POST", `/admin/orders/${order.id}/close`);

    const raised = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/claims`,
      headers: { cookie: `access_token=${app.jwt.sign({ userId: customer.id })}` },
      payload: {
        reasonKey: "withdrawal",
        items: [{ orderLineId: line.id, quantity: 1 }],
      },
    });

    // The whole distinction the feature turns on: the editing boundary is shut
    // and the money boundary is not. A closed order still owes its customer
    // whatever it owes them (AC2).
    expect(raised.statusCode, raised.body.slice(0, 200)).toBe(201);
    expect(await prisma.claim.count({ where: { orderId: order.id } })).toBe(1);
  });

  it("🔴 refuses a non-terminal order and NAMES its state", async () => {
    const { cookie } = await operator();
    const order = await deliveredOrder();
    await prisma.order.update({ where: { id: order.id }, data: { stateKey: "paid" } });

    const res = await call(cookie, "POST", `/admin/orders/${order.id}/close`);

    // Naming the state, not merely refusing: an order that still has somewhere
    // to go would be frozen into a period it has not finished, and an operator
    // needs to know which state is in the way (AC6).
    expectError(res, 409, "CONFLICT");
    expect(String(res.json().error.message)).toContain("paid");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).closedAt).toBeNull();
  });

  it("closes a cancelled order and a refunded one — finished is finished whatever finished it", async () => {
    const { cookie } = await operator();
    const cancelled = await deliveredOrder();
    const refunded = await deliveredOrder();
    await prisma.order.update({ where: { id: cancelled.id }, data: { stateKey: "cancelled" } });
    await prisma.order.update({ where: { id: refunded.id }, data: { stateKey: "refunded" } });

    // Two different terminal states rather than one, because "terminal" is the
    // rule and `delivered` is only its most familiar instance (AC6).
    expect((await call(cookie, "POST", `/admin/orders/${cancelled.id}/close`)).statusCode).toBe(
      200,
    );
    expect((await call(cookie, "POST", `/admin/orders/${refunded.id}/close`)).statusCode).toBe(200);
  });

  it("refuses a second close and does not restamp the first", async () => {
    const { cookie } = await operator();
    const order = await deliveredOrder();
    await call(cookie, "POST", `/admin/orders/${order.id}/close`);
    const first = (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).closedAt;

    const again = await call(cookie, "POST", `/admin/orders/${order.id}/close`);

    expectError(again, 409, "CONFLICT");
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).closedAt?.toISOString(),
    ).toBe(first?.toISOString());
  });

  it("answers 404 for an id that was never issued", async () => {
    const { cookie } = await operator();

    expectError(
      await call(cookie, "POST", `/admin/orders/${NEVER_ISSUED}/close`),
      404,
      "NOT_FOUND",
    );
  });

  it("answers 401 with no session and with a garbage token, and the order is not closed", async () => {
    const order = await deliveredOrder();

    expectError(await call(undefined, "POST", `/admin/orders/${order.id}/close`), 401);
    expectError(await call(GARBAGE, "POST", `/admin/orders/${order.id}/close`), 401);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).closedAt).toBeNull();
  });

  it("🔴 leaves a closed order's figures exactly where they were, and proves the instrument moves", async () => {
    // 🔴 Two of the four were fiction (#1069). `reports:manage` does not exist
    // anywhere in `src/`, and `orders.view` is a PERMISSION in a capability
    // column — `resolveCapabilities` drops both, so the actor never held them.
    // The report read below is bought by `orders:manage`, which expands to
    // `orders.report`, the permission `commerce.revenue_over_time` declares. A
    // grant list where one member is imaginary is a false map of the permission
    // model even when the test passes for the right reason.
    const { cookie } = await actorGranting(["orders:manage", "order_reopen:manage"]);
    const order = await deliveredOrder();
    await call(cookie, "POST", `/admin/orders/${order.id}/close`);
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id } });
    // 🔴 `refresh=hard`, without exception. `resetDatabase()` does not clear
    // Redis and a fixture written with Prisma bumps no report epoch, so the
    // ordinary read is served from cache — measured here rather than assumed:
    // two soft reads with the order's total rewritten to 99999 in between come
    // back IDENTICAL, `cached: true`, same `cachedAt`. An AC7 test without this
    // parameter is green for an order whose figures did move.
    const url =
      "/admin/reports/commerce.revenue_over_time" +
      "?from=2020-01-01&to=2030-01-01&granularity=year&refresh=hard";

    const before = await call(cookie, "GET", url);
    const refused = await call(cookie, "DELETE", `/admin/orders/${order.id}/lines/${line.id}`);
    const after = await call(cookie, "GET", url);

    expect(before.statusCode).toBe(200);
    expectError(refused, 409, "CONFLICT");
    // Every key except `cache`, whose `cachedAt` is the clock rather than a
    // figure — comparing the whole body would fail for a reason that has
    // nothing to do with the order.
    const [a, b] = [before.json(), after.json()] as Record<string, unknown>[];
    for (const key of Object.keys(a!)) {
      if (key === "cache") continue;
      expect(JSON.stringify(b![key]), `${key} moved`).toBe(JSON.stringify(a![key]));
    }

    // And the instrument is not stuck: a change the endpoint never refused DOES
    // move the same figures under the same read. Without this half, "identical"
    // is satisfied by a report that always returns the same thing.
    await prisma.order.update({
      where: { id: order.id },
      data: { totalCents: 99_999, netCents: 99_999 },
    });
    const moved = await call(cookie, "GET", url);
    expect(JSON.stringify(moved.json().rows)).not.toBe(JSON.stringify(a!.rows));
  });

  // --- POST /admin/orders/{id}/reopen ---------------------------------------

  it("#1052 — refuses to reopen another organisation's order, and writes no history row", async () => {
    const { cookie } = await operator();
    const theirs = await orderElsewhere();
    // Closed by THEIR side, through the database, because the close route now
    // refuses this operator too — seeding it through the reach under test would
    // make the fixture depend on the defect.
    await prisma.order.update({
      where: { id: theirs.order.id },
      data: { closedAt: new Date() },
    });

    const res = await call(cookie, "POST", `/admin/orders/${theirs.order.id}/reopen`, {
      reason: "reopened from another organisation",
    });

    expect(res.statusCode).toBe(404);
    // The row was the part that lasted: their period's history would carry an
    // operator who is not theirs, and a reason they did not write.
    expect(await prisma.orderReopen.findMany({ where: { orderId: theirs.order.id } })).toHaveLength(
      0,
    );
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: theirs.order.id } })).closedAt,
    ).not.toBeNull();
  });

  it("clears both closure columns and records the closure it reverses", async () => {
    const { cookie, id } = await operator();
    const order = await deliveredOrder();
    await call(cookie, "POST", `/admin/orders/${order.id}/close`);
    const closedAt = (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).closedAt;

    const res = await call(cookie, "POST", `/admin/orders/${order.id}/reopen`, {
      reason: "VAT correction",
    });

    expect(res.statusCode).toBe(200);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.closedAt).toBeNull();
    expect(row.closedByAdminId).toBeNull();
    const [history] = await prisma.orderReopen.findMany({ where: { orderId: order.id } });
    // Copied rather than joined: the order's `closedAt` is overwritten by the
    // next closure, and a row pointing at it would describe a closure that
    // never happened.
    expect(history).toMatchObject({ actorId: id, reason: "VAT correction" });
    expect(history!.closedAt.toISOString()).toBe(closedAt!.toISOString());
  });

  it("🔴 leaves the earlier row untouched when the order is reopened a second time", async () => {
    const { cookie } = await operator();
    const order = await deliveredOrder();
    await call(cookie, "POST", `/admin/orders/${order.id}/close`);
    await call(cookie, "POST", `/admin/orders/${order.id}/reopen`, { reason: "first" });
    const before = await prisma.orderReopen.findFirstOrThrow({ where: { orderId: order.id } });

    await call(cookie, "POST", `/admin/orders/${order.id}/close`);
    await call(cookie, "POST", `/admin/orders/${order.id}/reopen`, { reason: "second" });

    const rows = await prisma.orderReopen.findMany({
      where: { orderId: order.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    // Scoped to THIS order's rows, and compared field by field rather than
    // counted: a count of two is satisfied by an implementation that rewrote
    // the first row's reason and inserted a fresh one, which is exactly what a
    // `reopenedAt` column would have done (AC5).
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(before);
    expect(rows[1]!.reason).toBe("second");
    // Each row carries its OWN closure, so the two are different moments.
    expect(rows[1]!.closedAt.toISOString()).not.toBe(rows[0]!.closedAt.toISOString());
  });

  it("refuses a reopen on an order that was never closed, writing nothing", async () => {
    const { cookie } = await operator();
    const order = await deliveredOrder();

    const res = await call(cookie, "POST", `/admin/orders/${order.id}/reopen`, {
      reason: "there is nothing to reverse",
    });

    expectError(res, 409, "CONFLICT");
    expect(await prisma.orderReopen.count({ where: { orderId: order.id } })).toBe(0);
  });

  it("answers 404 for an id that was never issued", async () => {
    const { cookie } = await operator();

    expectError(
      await call(cookie, "POST", `/admin/orders/${NEVER_ISSUED}/reopen`, { reason: "x" }),
      404,
      "NOT_FOUND",
    );
  });

  it("answers 401 with no session and with a garbage token, and writes no row", async () => {
    const { cookie } = await operator();
    const order = await deliveredOrder();
    await call(cookie, "POST", `/admin/orders/${order.id}/close`);
    const body = { reason: "x" };

    expectError(await call(undefined, "POST", `/admin/orders/${order.id}/reopen`, body), 401);
    expectError(await call(GARBAGE, "POST", `/admin/orders/${order.id}/reopen`, body), 401);
    expect(await prisma.orderReopen.count()).toBe(0);
  });

  // --- GET /admin/orders/{id}/reopens ---------------------------------------

  it("#1052 — serves no rows of another organisation's history, though the rows exist", async () => {
    const { cookie, id } = await operator();
    const theirs = await orderElsewhere();
    // Seeded directly, so the row genuinely EXISTS and the empty answer is the
    // narrowing rather than an absent fixture. A test where nothing was written
    // cannot tell "scoped out" from "never happened".
    await prisma.order.update({
      where: { id: theirs.order.id },
      data: { closedAt: new Date() },
    });
    await prisma.orderReopen.create({
      data: {
        orderId: theirs.order.id,
        actorId: id,
        reason: "their period",
        closedAt: new Date(),
      },
    });

    const res = await call(cookie, "GET", `/admin/orders/${theirs.order.id}/reopens`);

    expect(res.statusCode).toBe(200);
    expect(res.json().reopens).toHaveLength(0);
    expect(res.json().total).toBe(0);
    expect(res.body).not.toContain("their period");
    // And the row is still there, read without the narrowing.
    expect(await prisma.orderReopen.count({ where: { orderId: theirs.order.id } })).toBe(1);
  });

  it("🔴 answers an order with no reopens with an empty page, while another order has rows", async () => {
    const { cookie } = await operator();
    const order = await deliveredOrder();
    // A SECOND order that does have a history, because "this order has no
    // rows" is satisfied by a query that returns nothing at all. A sabotage
    // that dropped `where: { orderId }` reddened nothing until this fixture
    // existed.
    const noisy = await deliveredOrder();
    await call(cookie, "POST", `/admin/orders/${noisy.id}/close`);
    await call(cookie, "POST", `/admin/orders/${noisy.id}/reopen`, { reason: "somebody else's" });

    const res = await call(cookie, "GET", `/admin/orders/${order.id}/reopens`);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ reopens: [], total: 0, page: 1, pageSize: 20 });
    expect(await prisma.orderReopen.count()).toBe(1);
  });

  it("🔴 applies the sort, date bound and id set its querystring declares", async () => {
    // The querystring spreads `orderReopenListContract.queryProperties`, so the
    // document advertises `sort`, `createdFrom`/`createdTo` and `ids`. They
    // were accepted and dropped: the service read `page` and `pageSize` only,
    // and every answer below came back unfiltered, oldest first.
    const { cookie, id } = await operator();
    const order = await deliveredOrder();
    await prisma.order.update({ where: { id: order.id }, data: { closedAt: new Date() } });
    // Written directly with their dates a month apart, so a bound between them
    // is unambiguous — two reopens made in one test share a millisecond.
    const [january, february] = await Promise.all(
      ["2026-01-10T12:00:00Z", "2026-02-10T12:00:00Z"].map((at, n) =>
        prisma.orderReopen.create({
          data: {
            orderId: order.id,
            actorId: id,
            reason: `correction ${n + 1}`,
            closedAt: new Date(at),
            createdAt: new Date(at),
          },
        }),
      ),
    );

    const reasons = async (query: string) => {
      const res = await call(cookie, "GET", `/admin/orders/${order.id}/reopens?${query}`);
      expect(res.statusCode, query).toBe(200);
      const body = res.json() as { reopens: { reason: string }[]; total: number };
      expect(body.total, `${query}: the total counts the filtered set`).toBe(body.reopens.length);
      return body.reopens.map((row) => row.reason);
    };

    expect(await reasons("")).toEqual(["correction 1", "correction 2"]);
    expect(await reasons("sort=-createdAt")).toEqual(["correction 2", "correction 1"]);
    expect(await reasons("createdFrom=2026-02-01")).toEqual(["correction 2"]);
    expect(await reasons("createdTo=2026-02-01")).toEqual(["correction 1"]);
    expect(await reasons(`ids=${january!.id}`)).toEqual(["correction 1"]);
    expect(await reasons(`notIds=${january!.id}`)).toEqual(["correction 2"]);
    expect(february).toBeDefined();
  });

  it("🔴 answers an id that was never issued with the same empty page", async () => {
    const { cookie } = await operator();
    const order = await deliveredOrder();

    const missing = await call(cookie, "GET", `/admin/orders/${NEVER_ISSUED}/reopens`);
    const empty = await call(cookie, "GET", `/admin/orders/${order.id}/reopens`);

    // The handler never resolves the order, so "no rows for this id" and "no
    // such order" are one answer. Pinned as the behaviour it is: on a history
    // endpoint the 200 is defensible — an empty set is a legitimate answer —
    // and the same shape is recorded as a defect elsewhere (#866), so the next
    // reader should know it was considered rather than missed.
    expect(missing.statusCode).toBe(200);
    expect(missing.body).toBe(empty.body);
  });

  it("carries no credential material in the history body", async () => {
    const { cookie } = await operator();
    const order = await deliveredOrder();
    await call(cookie, "POST", `/admin/orders/${order.id}/close`);
    await call(cookie, "POST", `/admin/orders/${order.id}/reopen`, { reason: "VAT correction" });

    expectNoPii((await call(cookie, "GET", `/admin/orders/${order.id}/reopens`)).json());
  });

  it("answers 401 with no session and with a garbage token", async () => {
    const order = await deliveredOrder();

    expectError(await call(undefined, "GET", `/admin/orders/${order.id}/reopens`), 401);
    expectError(await call(GARBAGE, "GET", `/admin/orders/${order.id}/reopens`), 401);
  });
});
