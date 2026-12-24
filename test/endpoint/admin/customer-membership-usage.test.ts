import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asAdminWithout, asOperatorIn } =
  await import("../../helpers/actors.js");
const { expectError, expectFieldValidationError } = await import("../../helpers/contract.js");
const { createPlan, createPlanCategory } =
  await import("../../../src/services/membership/plan.service.js");
const { bustEntitlements } = await import("../../../src/lib/cache/entitlement-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const notifyModule = await import("../../../src/services/notifications/notify.js");
const { reconcileQuota } = await import("../../../src/services/membership/quota.service.js");

let app: FastifyInstance;
let userId: string;
let subscriptionId: string;
let timePlanId: string;
let notify: MockInstance<typeof notifyModule.notify>;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await bustEntitlements();
  vi.clearAllMocks();
  notify = vi
    .spyOn(notifyModule, "notify")
    .mockResolvedValue({ accepted: 1, duplicates: 0, skipped: [], notEnqueued: 0, failed: 0 });
  const owner = { id: "setup", organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" as const };
  const category = (await createPlanCategory(owner, { key: "tier", name: "Tier" })).category.id;
  const metered = (
    await createPlan(owner, {
      key: "pack",
      name: "Download pack",
      categoryId: category,
      volumeType: "QUOTA",
      quotaAmount: 10,
      quotaUnit: "downloads",
      visibility: "INVITE_ONLY",
      entitlements: ["content.read"],
    })
  ).plan.id;
  const timed = await createPlanCategory(owner, { key: "time", name: "Time" });
  timePlanId = (
    await createPlan(owner, {
      key: "gold",
      name: "Gold",
      categoryId: timed.category.id,
      volumeType: "TIME",
      termUnit: "DAY",
      termCount: 30,
      visibility: "INVITE_ONLY",
      entitlements: ["content.read"],
    })
  ).plan.id;
  userId = (await prisma.user.create({ data: { email: "member@example.com", firstName: "Mina" } }))
    .id;
  const grant = (planId: string) =>
    prisma.subscription.create({
      data: {
        userId,
        planId,
        planCategoryId: category,
        status: "ACTIVE",
        startsAt: new Date(),
        source: "GRANTED",
        grantReason: "test",
        quotaRemaining: 10,
      },
    });
  subscriptionId = (await grant(metered)).id;
});

const operator = () => asAdminWithCapability(app, ["subscriptions:manage"]);
const url = (id = subscriptionId, user = userId) =>
  `/admin/commerce/customers/${user}/memberships/${id}/usage`;
const post = (path: string, cookie: string | undefined, payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: path, headers: cookie ? { cookie } : {}, payload });
const body = (over: Record<string, unknown> = {}) => ({
  amount: 3,
  reason: "Redeemed at the shop counter",
  idempotencyKey: "counter-1",
  ...over,
});
const lowNotices = () => notify.mock.calls.filter((c) => c[0] === "membership.allowance_low");

describe("POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/usage — F-151: an operator records use of an allowance", () => {
  it("S1 🔴 200 — the allowance goes down, with a ledger row naming who and why, and an audit entry", async () => {
    const admin = await operator();
    const res = await post(url(), admin.cookie, body());
    expect(res.statusCode).toBe(200);
    expect(res.json().balance).toMatchObject({ allowance: 10, remaining: 7, depleted: false });

    const rows = await prisma.membershipUsage.findMany({ where: { subscriptionId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      amount: -3,
      kind: "CONSUME",
      reason: "Redeemed at the shop counter",
      actorId: admin.id,
      idempotencyKey: "counter-1",
    });
    expect(
      await prisma.auditLog.count({
        where: { action: "subscription.usage", targetId: subscriptionId, actorId: admin.id },
      }),
    ).toBe(1);
    expect((await reconcileQuota()).drift).toEqual([]);
  });

  it("S2 🔴 200 — a replay with the same key takes nothing twice and audits once", async () => {
    const admin = await operator();
    await post(url(), admin.cookie, body());
    const again = await post(url(), admin.cookie, body());
    expect(again.statusCode).toBe(200);
    expect(again.json().balance.remaining).toBe(7);
    expect(await prisma.membershipUsage.count({ where: { subscriptionId } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "subscription.usage" } })).toBe(1);
  });

  it("S3 409 — more than is left, and a plan with no allowance", async () => {
    const cookie = (await operator()).cookie;
    expectError(
      await post(url(), cookie, body({ amount: 11, idempotencyKey: "k-big" })),
      409,
      "CONFLICT",
    );
    const timed = await prisma.subscription.create({
      data: {
        userId,
        planId: timePlanId,
        planCategoryId: (
          await prisma.membershipPlan.findUniqueOrThrow({ where: { id: timePlanId } })
        ).categoryId,
        status: "ACTIVE",
        startsAt: new Date(),
        endsAt: new Date(Date.now() + 86_400_000 * 30),
        source: "GRANTED",
        grantReason: "test",
      },
    });
    expectError(
      await post(url(timed.id), cookie, body({ idempotencyKey: "k-time" })),
      409,
      "CONFLICT",
    );
    expect(await prisma.membershipUsage.count()).toBe(0);
  });

  it("S4 400/422 — no key, no amount, a non-positive amount, a blank reason, an unknown field", async () => {
    const cookie = (await operator()).cookie;
    expect((await post(url(), cookie, { amount: 1, reason: "x" })).statusCode).toBe(400);
    expect((await post(url(), cookie, { reason: "x", idempotencyKey: "a" })).statusCode).toBe(400);
    expect((await post(url(), cookie, body({ amount: 0 }))).statusCode).toBe(400);
    expect((await post(url(), cookie, body({ amount: -2 }))).statusCode).toBe(400);
    expect((await post(url(), cookie, body({ extra: true }))).statusCode).toBe(400);
    expectFieldValidationError(await post(url(), cookie, body({ reason: "  " })), "reason");
    expect(await prisma.membershipUsage.count()).toBe(0);
  });

  it("S5 404 🔒 — a membership named under another customer's path, and one that does not exist", async () => {
    const cookie = (await operator()).cookie;
    const other = (await prisma.user.create({ data: { email: "other@example.com" } })).id;
    expectError(await post(url(subscriptionId, other), cookie, body()), 404, "NOT_FOUND");
    expectError(await post(url("nope"), cookie, body()), 404, "NOT_FOUND");
    expect(await prisma.membershipUsage.count()).toBe(0);
  });

  it("S6 404 🔒 — an operator of another organisation", async () => {
    const other = await prisma.organization.create({
      data: { key: "other-tenant", name: "Another tenant" },
    });
    const outsider = await asOperatorIn(app, other, ["subscriptions:manage"]);
    const res = await app.inject({
      method: "POST",
      url: url(),
      headers: outsider.headers,
      payload: body(),
    });
    expectError(res, 404, "NOT_FOUND");
    expect(await prisma.membershipUsage.count()).toBe(0);
  });

  it("S7 401/403 — a guest, and an admin without the capability", async () => {
    expect((await post(url(), undefined, body())).statusCode).toBe(401);
    expectError(
      await post(url(), (await asAdminWithout(app, "subscriptions:manage")).cookie, body()),
      403,
      "FORBIDDEN",
    );
    expect(await prisma.membershipUsage.count()).toBe(0);
  });

  it("S8 🔴 crossing the low-allowance threshold tells the member once for the period", async () => {
    const cookie = (await operator()).cookie;
    await post(url(), cookie, body({ amount: 7, idempotencyKey: "a" }));
    expect(lowNotices(), "3 of 10 is not yet low").toHaveLength(0);
    await post(url(), cookie, body({ amount: 1, idempotencyKey: "b" }));
    expect(lowNotices(), "2 of 10 crosses the default 20%").toHaveLength(1);
    expect(lowNotices()[0]![1]).toMatchObject({
      firstName: "Mina",
      planName: "Download pack",
      remaining: "2",
      unit: "downloads",
    });
    await post(url(), cookie, body({ amount: 1, idempotencyKey: "c" }));
    expect(lowNotices(), "already below: nothing more this period").toHaveLength(1);
    // A replay of the crossing one does not tell them again either.
    await post(url(), cookie, body({ amount: 1, idempotencyKey: "b" }));
    expect(lowNotices()).toHaveLength(1);
  });

  it("S9 the threshold is a setting", async () => {
    await prisma.setting.create({
      data: {
        key: "membership_allowance_low_percent",
        value: 50,
        type: "NUMBER",
        group: "commerce",
        label: "Low allowance threshold",
      },
    });
    const cookie = (await operator()).cookie;
    await post(url(), cookie, body({ amount: 5, idempotencyKey: "a" }));
    expect(lowNotices()).toHaveLength(1);
  });
});
