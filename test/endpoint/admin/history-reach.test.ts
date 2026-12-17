import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../../helpers/db.js");
const { asOperatorIn } = await import("../../helpers/actors.js");
const { captureChange } = await import("../../../src/services/history/capture.js");
const { AuditAction } = await import("../../../src/services/audit/audit.service.js");
const { makeMembership } = await import("../account/_membership-fixtures.js");

/**
 * F-037: a claim's and a membership's history belong to the organisation the
 * claim's order and the membership's plan belong to. Both were tracked with no
 * arm in the visibility check, so an operator acting in one organisation read
 * another's by id, and the search listed them.
 */

let app: FastifyInstance;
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

let sequence = 0;
async function organization(label: string) {
  sequence += 1;
  return prisma.organization.create({
    data: { name: label, key: `${label}-${process.pid}-${sequence}` },
  });
}

/** A membership whose plan belongs to `organizationId`, with one recorded change. */
async function subscriptionIn(organizationId: string) {
  const holder = await prisma.user.create({ data: { email: `holder-${++sequence}@x.com` } });
  const { subscription, plan } = await makeMembership(holder.id, { card: false });
  await prisma.membershipPlan.update({ where: { id: plan.id }, data: { organizationId } });
  const after = await prisma.subscription.update({
    where: { id: subscription.id },
    data: { status: "CANCELLED" },
  });
  await captureChange(prisma, "subscription", { before: subscription, after });
  return subscription.id;
}

/** A claim item on an order of `organizationId`, with one recorded change. */
async function claimItemIn(organizationId: string) {
  sequence += 1;
  const order = await prisma.order.create({
    data: {
      orderNumber: `ORD-REACH-${sequence}`,
      email: `reach-${sequence}@example.com`,
      subtotalCents: 100,
      totalCents: 100,
      netCents: 82,
      vatCents: 18,
      stateKey: "delivered",
      organizationId,
    },
  });
  const line = await prisma.orderLine.create({
    data: { orderId: order.id, title: "Mug", unitPriceCents: 100 },
  });
  const claim = await prisma.claim.create({
    data: {
      claimNumber: `CLM-REACH-${sequence}`,
      orderId: order.id,
      email: order.email,
      reasonKey: "withdrawal",
      stateKey: "received",
      raisedAt: new Date(),
    },
  });
  const item = await prisma.claimItem.create({
    data: { claimId: claim.id, orderLineId: line.id, requestedQty: 1 },
  });
  const after = await prisma.claimItem.update({
    where: { id: item.id },
    data: { damaged: true },
  });
  await captureChange(prisma, "claim_item", { before: item, after });
  return item.id;
}

describe("GET /admin/history/{targetType}/{targetId} — 🔴 F-037: another organisation's claims and memberships", () => {
  it("answers 404 for a subscription or a claim item of another organisation, and 200 in its own", async () => {
    const [mine, theirs] = [await organization("mine"), await organization("theirs")];
    const operator = await asOperatorIn(app, mine, ["orders:manage"]);
    const read = (type: string, id: string) =>
      app.inject({
        method: "GET",
        url: `/admin/history/${type}/${id}`,
        headers: operator.headers,
      });

    expect((await read("subscription", await subscriptionIn(theirs.id))).statusCode).toBe(404);
    expect((await read("claim_item", await claimItemIn(theirs.id))).statusCode).toBe(404);
    expect((await read("subscription", await subscriptionIn(mine.id))).statusCode).toBe(200);
    expect((await read("claim_item", await claimItemIn(mine.id))).statusCode).toBe(200);
  });
});

describe("POST /admin/history/search — 🔴 F-037: another organisation's matches are not listed", () => {
  it("a search over another organisation's memberships answers as a search that matched nothing", async () => {
    const [mine, theirs] = [await organization("mine"), await organization("theirs")];
    await subscriptionIn(theirs.id);
    const operator = await asOperatorIn(app, mine, ["orders:manage", "history:search"]);
    const search = (value: string) =>
      app.inject({
        method: "POST",
        url: "/admin/history/search",
        headers: operator.headers,
        payload: { targetType: "subscription", field: "status", value },
      });

    const invisible = await search("CANCELLED");
    const nothing = await search("NEVER_USED");
    expect(invisible.statusCode).toBe(200);
    expect(invisible.json()).toEqual(nothing.json());
    expect(invisible.json().total).toBe(0);
    // Both searches are recorded, the empty one too: the audit row is what a
    // search writes, and it says the same for both.
    const searched = await prisma.auditLog.findMany({
      where: { action: AuditAction.HistorySearched, actorId: operator.id },
    });
    expect(searched).toHaveLength(2);
  });
});
