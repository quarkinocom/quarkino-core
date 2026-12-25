import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * Who settles an order, on every path that settles one (#987).
 *
 * ## The defect, and the census that found the rest of it
 *
 * An operator confirming a bank receipt drove the order to paid as
 * `{ kind: "system", reason }`, and `permitted()` returns `null` on that branch
 * before it reads anything — so the workflow's own `allowAdmin` and
 * `requiredCapability` were never put to the person clicking, and the order's
 * event recorded that the system had confirmed it. No `AuditLog` row was
 * written at all.
 *
 * #930 named this shape on `PATCH /admin/orders/{id}/status` and closed it
 * there. #987 named a second path. The `driveOrderToPaid` census found **two
 * more that no issue named**, and one of them is wider than either:
 *
 * | path                                    | actor before          | after      |
 * | --------------------------------------- | --------------------- | ---------- |
 * | Stripe/gateway webhook                  | `system`              | `system` ✅ |
 * | offline receipt confirm/reject (#987)   | `system`              | `operator` |
 * | payment recorded at the desk            | `system`              | `operator` |
 * | bulk `orders:advance`                   | `system` (by DEFAULT) | `admin`    |
 *
 * The bulk one took **both** the id and the target state from the request and
 * passed no actor at all, so `advanceOrderStatus`'s `?? { kind: "system" }`
 * supplied one. An operator could bulk-advance an order to `paid` — driving
 * `settle_payment`, which is `allowAdmin: false` precisely so that no admin
 * route may declare an order paid by hand, with its stock commit and coupon
 * count behind it. The single-order route beside it has refused that since #930.
 *
 * ## 🔴 The control that makes this file mean anything
 *
 * A repair that turned every settlement into an operator would pass every
 * attribution assertion here and be worse than the defect: the webhook has no
 * operator, and naming one would be a lie in the other direction. So the
 * webhook path settles an identical order in the same scenario and is asserted
 * to still be `system`. The two orders differ in nothing but who settled them.
 *
 * ## 🔴 And the refusal has to have something to refuse
 *
 * Wave 2's finding, and the reason `SETTLE_CAPABILITY` is seeded onto the
 * transition below: `settle_payment` carries no `requiredCapability` in the
 * default workflow, so a capability check over the seeded graph alone is a gate
 * with an empty refusal set — it would pass against a `permitted()` that never
 * refuses anything. The workflow is DATA, a shop can gate the settling move,
 * and that is the shop this scenario builds. The pair is asserted both ways:
 * the operator who lacks the capability is refused and the one who holds it
 * settles, so the gate is shown to separate rather than merely to exist.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { asAdminWithCapability } = await import("../helpers/actors.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { createPaymentTransaction, claimPaymentTransaction } =
  await import("../../src/repositories/payments/payment-transaction.repository.js");
const { settlePaymentByProviderRef } =
  await import("../../src/services/payments/payment-settlement.service.js");
const { bustWorkflowCache } = await import("../../src/services/order/workflow/workflow.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/** The capability a shop puts on the settling move when only a supervisor may settle. */
const SETTLE_CAPABILITY = "order_desk:manage";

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
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
});

async function unpaidOrder(number: string) {
  return createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email: "buyer@example.test",
    subtotalCents: 10000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 10000,
    netCents: 8197,
    vatCents: 1803,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ productEntryId: null, title: "Bag", reference: number, unitPriceCents: 10000 }],
  });
}

/**
 * A claimed receipt against an order, the way the customer's submit leaves it.
 *
 * 🔴 `providerRef` is set by a direct write and not through
 * `createPaymentTransaction`, which does not carry the field — the gateway sets
 * it when it answers. The first draft passed it in the input object, where it
 * typechecked as an excess property on a fresh literal it did not reach, and
 * `settlePaymentByProviderRef` then found nothing: a webhook control that
 * silently settles no order proves the opposite of what it claims. Hence the
 * `found`/`changed` assertion at every webhook call site.
 */
async function claimFor(orderId: string, key: string, providerRef?: string) {
  const tx = await createPaymentTransaction({
    organizationId: "org_root",
    providerKey: providerRef ? "stripe" : "offline",
    amountMinor: 10000,
    currencyCode: "EUR",
    relatedType: "order",
    relatedId: orderId,
    idempotencyKey: key,
  });
  if (providerRef) {
    await prisma.paymentTransaction.update({ where: { id: tx.id }, data: { providerRef } });
  }
  const { transaction: claimed } = await claimPaymentTransaction(tx.id, { bankRef: `bank-${key}` });
  expect(claimed.status, "the fixture did not reach CLAIMED").toBe("CLAIMED");
  return tx;
}

const eventsOf = (orderId: string) =>
  prisma.orderEvent.findMany({ where: { orderId }, select: { type: true, metadata: true } });

/** The actor recorded on the event that moved the order, or null if it never moved. */
async function settlingActor(orderId: string) {
  const moved = (await eventsOf(orderId)).find(
    (e) => (e.metadata as { transition?: string } | null)?.transition === "settle_payment",
  );
  return (moved?.metadata ?? null) as { actor?: string; adminUserId?: string } | null;
}

/**
 * Put a capability on the settling transition, the way a shop that wants only a
 * supervisor to settle receipts would, and assert the write landed — a red
 * refusal assertion below is then the gate refusing, never the seed missing.
 */
async function gateTheSettlingMove() {
  const updated = await prisma.orderTransition.update({
    where: { key: "settle_payment" },
    data: { requiredCapability: SETTLE_CAPABILITY },
  });
  expect(updated.requiredCapability, "the gate was not written").toBe(SETTLE_CAPABILITY);
  bustWorkflowCache();
}

const confirm = (id: string, cookie: string) =>
  app.inject({
    method: "POST",
    url: `/admin/payments/transactions/${id}/confirm`,
    headers: { cookie },
  });

describe("who settled it — the four paths through the settlement (#987)", () => {
  it("🔴 AC4 — the operator's confirm is an OPERATOR and the webhook is still the SYSTEM", async () => {
    // Two orders, identical but for who settles them. The control is the point:
    // a repair that named an operator everywhere would satisfy every other
    // assertion in this file and would be a lie about the gateway, which has
    // nobody present. This is the one scenario that can tell those apart.
    const { cookie, user } = await asAdminWithCapability(app, ["orders:manage"]);

    const byOperator = await unpaidOrder("A-1");
    const tx = await claimFor(byOperator.id, "a1");
    expect((await confirm(tx.id, cookie)).statusCode).toBe(200);

    const byGateway = await unpaidOrder("A-2");
    await claimFor(byGateway.id, "a2", "pi_gateway_a2");
    const settled = await settlePaymentByProviderRef(
      "pi_gateway_a2",
      "CONFIRMED",
      {
        by: { kind: "gateway" },
        amountMinor: 10000,
        currencyCode: "EUR",
        source: "payment-webhook",
      },
      "stripe",
    );
    expect(settled, "the webhook fixture did not settle").toEqual({ found: true, changed: true });

    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: byOperator.id } })).paymentStatus,
    ).toBe("PAID");
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: byGateway.id } })).paymentStatus,
    ).toBe("PAID");

    expect(await settlingActor(byOperator.id)).toMatchObject({
      actor: "operator",
      adminUserId: user.id,
    });
    const gateway = await settlingActor(byGateway.id);
    expect(gateway?.actor, "the gateway has no operator and must not be given one").toBe("system");
    expect(gateway?.adminUserId, "and no name to record").toBeUndefined();
  });

  it("🔴 AC5 — a gated settling move REFUSES an operator who lacks the capability", async () => {
    await gateTheSettlingMove();
    // Holds `orders:manage`, which is what the ROUTE asks for — so this actor
    // reaches the handler and is refused by the workflow, which is the only
    // arrangement that tests the workflow's gate at all. An actor refused at
    // the door would have produced the same 403 against a `permitted()` that
    // never looks.
    const { cookie } = await asAdminWithCapability(app, ["orders:manage"]);
    const order = await unpaidOrder("B-1");
    const tx = await claimFor(order.id, "b1");

    const res = await confirm(tx.id, cookie);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");

    // 🔴 And the refusal is ATOMIC. The confirm settles the LEDGER first and
    // drives the order second, so a refusal raised inside `transitionOrder`
    // would leave a CONFIRMED receipt against an unpaid order — and the
    // idempotent `if (status === "CONFIRMED") return current` branch means the
    // retry never reaches the drive to repair it. The order would be stranded
    // BY the fix. Hence the pre-flight, and hence this assertion.
    expect(
      (await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: tx.id } })).status,
      "the receipt was settled by a call that was then refused",
    ).toBe("CLAIMED");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe(
      "PENDING",
    );
    expect(await settlingActor(order.id)).toBeNull();
  });

  it("🔴 AC6 — and ADMITS the operator who holds it, on the same gated move", async () => {
    // The other half of AC5. Without it "refused" is consistent with a handler
    // that refuses everybody, which is the failure wave 2 catalogued: a gate
    // whose refusal set and whose admission set are never both exercised
    // proves only that something threw.
    await gateTheSettlingMove();
    const { cookie, user } = await asAdminWithCapability(app, ["orders:manage", SETTLE_CAPABILITY]);
    const order = await unpaidOrder("B-2");
    const tx = await claimFor(order.id, "b2");

    expect((await confirm(tx.id, cookie)).statusCode).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe(
      "PAID",
    );
    expect(await settlingActor(order.id)).toMatchObject({
      actor: "operator",
      adminUserId: user.id,
    });
  });

  it("🔴 the gateway is NOT gated by an operator capability it cannot hold", async () => {
    // The same gated workflow, settled by the webhook. `operator` checks the
    // capability and `system` does not, and that asymmetry is deliberate: a
    // shop gating the settling move is saying which of its PEOPLE may settle,
    // and a rule that also stopped the gateway would take the shop's card
    // payments offline the moment somebody tightened a capability.
    await gateTheSettlingMove();
    const order = await unpaidOrder("B-3");
    await claimFor(order.id, "b3", "pi_gateway_b3");

    const settled = await settlePaymentByProviderRef(
      "pi_gateway_b3",
      "CONFIRMED",
      {
        by: { kind: "gateway" },
        amountMinor: 10000,
        currencyCode: "EUR",
        source: "payment-webhook",
      },
      "stripe",
    );
    expect(settled, "the webhook fixture did not settle").toEqual({ found: true, changed: true });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe(
      "PAID",
    );
    expect((await settlingActor(order.id))?.actor).toBe("system");
  });
});

describe("the two paths no issue named (#987 census)", () => {
  it("🔴 payment recorded at the desk names the operator, not the system", async () => {
    // Third path through `driveOrderToPaid`. Its reason string said
    // "operator-recorded-payment" while the actor it passed said `system`.
    // `order_payments:manage` and not `order_desk:manage`: recording money is
    // its own grant on purpose (M39 D39.5) — "the person who composes an order
    // must not also be the person whose word marks it paid".
    const { cookie, user } = await asAdminWithCapability(app, [
      "orders:manage",
      "order_payments:manage",
    ]);
    const order = await unpaidOrder("D-1");

    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/payments`,
      headers: { cookie },
      payload: { amountCents: 10000, method: "cash" },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().status).toBe("PAID");

    expect(await settlingActor(order.id)).toMatchObject({
      actor: "operator",
      adminUserId: user.id,
    });
  });

  it("🔴 a bulk advance to paid is REFUSED — it hand-picks the state, so allowAdmin binds", async () => {
    // The widest of the four, and the one no issue reported. `orders:advance`
    // took the id AND the target state from the request and passed no actor, so
    // the default `{ kind: "system" }` carried it through `permitted()` — which
    // grants the system every transition, `allowAdmin: false` included.
    //
    // `admin` is the right kind here and `operator` is not: a bulk advance
    // picks its destination off the workflow's own list of states, which is
    // exactly the act `allowAdmin` answers. So `settle_payment` refuses it, as
    // `PATCH /admin/orders/{id}/status` has since #930 — the effects behind
    // that move (the stock commit, the coupon count, the customer's receipt)
    // must not run because somebody ticked a row in a grid.
    const { cookie } = await asAdminWithCapability(app, ["orders:manage"]);
    const order = await unpaidOrder("E-1");

    const res = await app.inject({
      method: "POST",
      url: "/admin/bulk/orders",
      headers: { cookie },
      payload: { action: "advance", ids: [order.id], params: { status: "paid" } },
    });

    // The runner isolates per-record failures, so the batch answers 200 and the
    // RESULT carries the refusal — which is why this reads the row and not the
    // status code.
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().succeeded).toBe(0);
    expect(res.json().failed).toBe(1);

    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.paymentStatus, "an order became paid because somebody ticked a box").toBe(
      "PENDING",
    );
    expect(after.stateKey).toBe("pending_payment");
    expect(await settlingActor(order.id)).toBeNull();
  });

  it("a bulk advance to a state the workflow DOES let an admin pick still works", async () => {
    // The control for the scenario above: naming the actor must refuse the
    // `allowAdmin: false` move and nothing else. Without this, "the bulk action
    // refused" is consistent with having broken bulk advance outright.
    const { cookie } = await asAdminWithCapability(app, ["orders:manage"]);
    const order = await unpaidOrder("E-2");
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "paid", paymentStatus: "PAID" },
    });

    // `hand_to_courier` is `allowAdmin` (by default) and gated on
    // `orders:manage`, which this actor holds — so BOTH halves of the named
    // actor's check are exercised by the pair: the same actor is refused the
    // move it may not hand-pick and granted the one it may.
    const res = await app.inject({
      method: "POST",
      url: "/admin/bulk/orders",
      headers: { cookie },
      payload: { action: "advance", ids: [order.id], params: { status: "handed_to_courier" } },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().succeeded, JSON.stringify(res.json().results)).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).stateKey).toBe(
      "handed_to_courier",
    );
  });
});
