import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asAdminWithout, asGuest, asOperatorIn } =
  await import("../../helpers/actors.js");
const { expectError, expectFieldValidationError } = await import("../../helpers/contract.js");
const { createPlan, createPlanCategory } =
  await import("../../../src/services/membership/plan.service.js");
const { resolveEntitlements } =
  await import("../../../src/services/membership/entitlement.service.js");
const { bustEntitlements } = await import("../../../src/lib/cache/entitlement-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * Granting a customer a membership, and taking it back, over HTTP
 * (M48 T48.1d, #1279).
 *
 * The service and its rules are `membership-grant.test.ts`'s. What is here is
 * what the service never had: a route. So each scenario ends where the power
 * does, at what the customer can reach, and at who may exercise it: the grant
 * moves value without money, so an operator who may edit the price list and
 * not grant is refused.
 */

let app: FastifyInstance;
let planId: string;
let userId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await bustEntitlements();
  vi.clearAllMocks();
  const owner = { id: "setup", organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" as const };
  const category = (await createPlanCategory(owner, { key: "tier", name: "Tier" })).category.id;
  planId = (
    await createPlan(owner, {
      key: "gold",
      name: "Gold",
      categoryId: category,
      volumeType: "TIME",
      termUnit: "DAY",
      termCount: 30,
      visibility: "INVITE_ONLY",
      entitlements: ["content.read"],
    })
  ).plan.id;
  userId = (await prisma.user.create({ data: { email: "member@example.com" } })).id;
});

/** The capability the grant and the read expand from. */
const operator = () => asAdminWithCapability(app, ["subscriptions:manage"]);

const base = (id = userId) => `/admin/commerce/customers/${id}/memberships`;
const call = (
  method: "GET" | "POST",
  url: string,
  cookie?: string,
  payload?: Record<string, unknown>,
) =>
  app.inject({
    method,
    url,
    headers: cookie ? { cookie } : {},
    ...(payload ? { payload } : {}),
  });

const reach = async () => {
  await bustEntitlements(userId);
  return [...(await resolveEntitlements(userId)).keys];
};

describe("POST /admin/commerce/customers/{userId}/memberships", () => {
  it("S1 201 — granted, marked as granted, and the customer can reach what it gives", async () => {
    const admin = await operator();
    const res = await call("POST", base(), admin.cookie, { planId, reason: "Launch partner" });
    expect(res.statusCode).toBe(201);
    expect(res.json().subscription).toMatchObject({
      planId,
      planKey: "gold",
      status: "ACTIVE",
      source: "GRANTED",
      orderId: null,
    });
    expect(await reach()).toContain("content.read");

    const row = await prisma.subscription.findUniqueOrThrow({
      where: { id: res.json().subscription.id },
    });
    expect(row).toMatchObject({ grantReason: "Launch partner", grantedById: admin.id });
    expect(
      await prisma.auditLog.count({ where: { action: "subscription.grant", actorId: admin.id } }),
    ).toBe(1);
  });

  it("S2 201 — until a date the operator fixes", async () => {
    const endsAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const res = await call("POST", base(), (await operator()).cookie, {
      planId,
      reason: "A week's trial",
      endsAt,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().subscription.endsAt).toBe(endsAt);
  });

  it("S3 422 — a reason of only spaces", async () => {
    expectFieldValidationError(
      await call("POST", base(), (await operator()).cookie, { planId, reason: "   " }),
      "reason",
    );
    expect(await prisma.subscription.count()).toBe(0);
  });

  it("S4 400 — no reason, or a field nobody declared", async () => {
    const cookie = (await operator()).cookie;
    expect((await call("POST", base(), cookie, { planId })).statusCode).toBe(400);
    expect((await call("POST", base(), cookie, { planId, reason: "x", price: 0 })).statusCode).toBe(
      400,
    );
  });

  it("S5 404 — a plan or a customer that does not exist", async () => {
    const cookie = (await operator()).cookie;
    expectError(
      await call("POST", base(), cookie, { planId: "nope", reason: "x" }),
      404,
      "NOT_FOUND",
    );
    expectError(
      await call("POST", base("nobody"), cookie, { planId, reason: "x" }),
      404,
      "NOT_FOUND",
    );
  });

  it("S8 409 — a second grant in a category the customer already holds is refused (F-630)", async () => {
    const cookie = (await operator()).cookie;
    expect((await call("POST", base(), cookie, { planId, reason: "First" })).statusCode).toBe(201);

    const second = await call("POST", base(), cookie, { planId, reason: "Again" });

    expectError(second, 409, "CONFLICT");
    // One membership, the first: the refusal wrote nothing.
    expect(await prisma.subscription.count({ where: { userId, planId, status: "ACTIVE" } })).toBe(
      1,
    );
    expect(await prisma.auditLog.count({ where: { action: "subscription.grant" } })).toBe(1);
  });

  it("S6 403 🔒 — whoever may edit the plans may not give one away", async () => {
    // `settings:manage` carries the membership price list (`membership_plans.*`).
    const planEditor = await asAdminWithCapability(app, ["settings:manage"]);
    expectError(
      await call("POST", base(), planEditor.cookie, { planId, reason: "Myself" }),
      403,
      "FORBIDDEN",
    );
    expect(await prisma.subscription.count()).toBe(0);
  });

  it("S7 401 — a guest", async () => {
    expectError(
      await call("POST", base(), asGuest().cookie, { planId, reason: "x" }),
      401,
      "UNAUTHORIZED",
    );
  });
});

describe("GET /admin/commerce/customers/{userId}/memberships", () => {
  it("S1 200 — each membership with where it came from", async () => {
    const cookie = (await operator()).cookie;
    await call("POST", base(), cookie, { planId, reason: "Launch partner" });
    const res = await call("GET", base(), cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().subscriptions).toEqual([
      expect.objectContaining({ planKey: "gold", source: "GRANTED", status: "ACTIVE" }),
    ]);
  });

  it("S2 200 — another customer's are not in it", async () => {
    const cookie = (await operator()).cookie;
    await call("POST", base(), cookie, { planId, reason: "x" });
    const other = (await prisma.user.create({ data: { email: "other@example.com" } })).id;
    expect((await call("GET", base(other), cookie)).json()).toEqual({ subscriptions: [] });
  });

  it("S3 401/403 — a guest, and an admin without the capability", async () => {
    expectError(await call("GET", base(), asGuest().cookie), 401, "UNAUTHORIZED");
    expectError(
      await call("GET", base(), (await asAdminWithout(app, "subscriptions:manage")).cookie),
      403,
      "FORBIDDEN",
    );
  });
});

describe("POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/revoke", () => {
  async function granted(cookie: string) {
    return (await call("POST", base(), cookie, { planId, reason: "Launch partner" })).json()
      .subscription.id as string;
  }

  it("S1 200 — cancelled, kept, audited, and the access stops at once", async () => {
    const admin = await operator();
    const id = await granted(admin.cookie);
    expect(await reach()).toContain("content.read");

    const res = await call("POST", `${base()}/${id}/revoke`, admin.cookie, {
      reason: "Partnership ended",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().subscription).toMatchObject({ id, status: "CANCELLED" });
    expect(await reach()).not.toContain("content.read");
    // Kept as the record of what was given and taken back.
    expect(await prisma.subscription.count({ where: { id } })).toBe(1);
    expect(
      await prisma.auditLog.count({ where: { action: "subscription.revoke", targetId: id } }),
    ).toBe(1);
  });

  it("S2 404 🔒 — a membership named under another customer's path", async () => {
    const cookie = (await operator()).cookie;
    const id = await granted(cookie);
    const other = (await prisma.user.create({ data: { email: "other@example.com" } })).id;
    expectError(
      await call("POST", `${base(other)}/${id}/revoke`, cookie, { reason: "x" }),
      404,
      "NOT_FOUND",
    );
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id } })).status).toBe("ACTIVE");
  });

  it("S3 400/422 — no reason, and a blank one", async () => {
    const cookie = (await operator()).cookie;
    const id = await granted(cookie);
    expect((await call("POST", `${base()}/${id}/revoke`, cookie, {})).statusCode).toBe(400);
    expectFieldValidationError(
      await call("POST", `${base()}/${id}/revoke`, cookie, { reason: " " }),
      "reason",
    );
  });

  it("S4 403 — an admin without the capability", async () => {
    const id = await granted((await operator()).cookie);
    expectError(
      await call(
        "POST",
        `${base()}/${id}/revoke`,
        (await asAdminWithout(app, "subscriptions:manage")).cookie,
        { reason: "x" },
      ),
      403,
      "FORBIDDEN",
    );
  });
});

describe("🔒 a plan is granted only from its own organisation", () => {
  it("S1 404 — an operator of another organisation cannot give this one's plan away", async () => {
    const other = await prisma.organization.create({
      data: { key: "other-tenant", name: "Another tenant" },
    });
    const outsider = await asOperatorIn(app, other, ["subscriptions:manage"]);
    const res = await app.inject({
      method: "POST",
      url: base(),
      headers: outsider.headers,
      payload: { planId, reason: "Not ours to give" },
    });
    expectError(res, 404, "NOT_FOUND");
    expect(await prisma.subscription.count()).toBe(0);
  });

  it("S2 404 — nor list or revoke what this one granted", async () => {
    const granted = (
      await call("POST", base(), (await operator()).cookie, { planId, reason: "Launch partner" })
    ).json().subscription.id as string;
    const other = await prisma.organization.create({
      data: { key: "other-tenant", name: "Another tenant" },
    });
    const outsider = await asOperatorIn(app, other, ["subscriptions:manage"]);
    // The person did nothing there, so there is nobody to list for (#222).
    const listed = await app.inject({ method: "GET", url: base(), headers: outsider.headers });
    expect(expectError(listed, 404, "NOT_FOUND").key).toBe("user.not_found");
    const revoked = await app.inject({
      method: "POST",
      url: `${base()}/${granted}/revoke`,
      headers: outsider.headers,
      payload: { reason: "Not ours" },
    });
    expectError(revoked, 404, "NOT_FOUND");
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: granted } })).status).toBe(
      "ACTIVE",
    );
  });
});
