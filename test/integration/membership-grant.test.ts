import { beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { grantMembership, listSubscriptionsFor, revokeMembership } =
  await import("../../src/services/membership/grant.service.js");
const { activate, expireSubscription } =
  await import("../../src/services/membership/subscription.service.js");
const { resolveEntitlements } =
  await import("../../src/services/membership/entitlement.service.js");
const { bustEntitlements } = await import("../../src/lib/cache/entitlement-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Operator grant, revoke and the CustomerGroup mapping (M48 T48.1d).
 *
 * The subtle one here is AC3, and the breakdown names it as the kind of bug
 * that surfaces months later as "why did this customer lose their discount":
 * two writers touch `user_customer_groups` — an operator assigning by hand, and
 * a membership conferring a group — and without a provenance marker each undoes
 * the other. The direction that hurts is an expiry deleting a MANUAL row.
 */
describe("membership grants (M48 T48.1d)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };

  let planId: string;
  let groupPlanId: string;
  let groupId: string;
  let userId: string;

  beforeEach(async () => {
    await resetDatabase();
    await bustEntitlements();
    const a = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    const b = (await createPlanCategory(actor, { key: "inner", name: "Inner" })).category.id;
    const group = await prisma.customerGroup.create({
      data: { key: `wholesale-${Date.now()}`, name: "Wholesale" },
    });
    groupId = group.id;

    planId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId: a,
        volumeType: "TIME",
        termUnit: "DAY",
        termCount: 30,
        entitlements: ["content.read"],
      })
    ).plan.id;
    groupPlanId = (
      await createPlan(actor, {
        key: "circle",
        name: "Inner circle",
        categoryId: b,
        volumeType: "TIME",
        termUnit: "DAY",
        termCount: 30,
        visibility: "INVITE_ONLY",
        customerGroupId: groupId,
        entitlements: ["media.download"],
      })
    ).plan.id;
    userId = (await prisma.user.create({ data: { email: "a@example.com" } })).id;
  });

  // --- AC1: the grant is marked, with its reason and its actor -------------

  it("records a grant as granted, with the reason and who gave it", async () => {
    const { subscription } = await grantMembership(actor, {
      userId,
      planId,
      reason: "Launch partner",
    });

    expect(subscription.source).toBe("GRANTED");
    expect(subscription.status).toBe("ACTIVE");
    expect(subscription.orderId).toBeNull();

    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(row.grantReason).toBe("Launch partner");
    expect(row.grantedById).toBe(actor.id);
  });

  it("refuses a grant with no reason", async () => {
    await expect(grantMembership(actor, { userId, planId, reason: "  " })).rejects.toMatchObject({
      statusCode: 422,
    });
    expect(await prisma.subscription.count()).toBe(0);
  });

  it("audits the grant AND the revoke, both with the reason", async () => {
    const { subscription } = await grantMembership(actor, {
      userId,
      planId,
      reason: "Launch partner",
    });
    await revokeMembership(actor, subscription.id, "Partnership ended");

    const entries = await prisma.auditLog.findMany({
      where: { targetId: subscription.id },
      orderBy: { createdAt: "asc" },
    });
    expect(entries.map((e) => e.action)).toEqual(["subscription.grant", "subscription.revoke"]);
    // This is the path with no order behind it: nothing else in the record says
    // why somebody has access they did not pay for, or why it stopped.
    for (const entry of entries) {
      expect(entry.actorId).toBe(actor.id);
      expect(JSON.stringify(entry.metadata)).toContain("reason");
    }
  });

  it("grants an INVITE-ONLY plan, which is what one is for", async () => {
    const { subscription } = await grantMembership(actor, {
      userId,
      planId: groupPlanId,
      reason: "Founding member",
    });
    expect(subscription.status).toBe("ACTIVE");
  });

  // --- AC6: revoking stops the entitlements immediately --------------------

  it("stops the entitlements immediately on revoke", async () => {
    const { subscription } = await grantMembership(actor, {
      userId,
      planId,
      reason: "Launch partner",
    });
    expect(
      (await resolveEntitlements(userId, { organizationId: ROOT_ORGANIZATION_ID })).keys.has(
        "content.read",
      ),
    ).toBe(true);

    await revokeMembership(actor, subscription.id, "Partnership ended");

    expect(
      (await resolveEntitlements(userId, { organizationId: ROOT_ORGANIZATION_ID })).keys.has(
        "content.read",
      ),
      "a revoked membership must stop entitling on the next check",
    ).toBe(false);
    // Cancelled, not deleted: the record of what was given and taken back has
    // to survive, or an operator cannot answer for either act.
    expect(
      (await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } })).status,
    ).toBe("CANCELLED");
  });

  it("refuses a revoke with no reason", async () => {
    const { subscription } = await grantMembership(actor, { userId, planId, reason: "x" });
    await expect(revokeMembership(actor, subscription.id, "")).rejects.toMatchObject({
      statusCode: 422,
    });
  });

  it("answers 404 for another organisation's subscription", async () => {
    const { subscription } = await grantMembership(actor, { userId, planId, reason: "x" });
    const other = await prisma.organization.create({
      data: { key: `other-${Date.now()}`, name: "Other" },
    });
    await expect(
      revokeMembership({ ...actor, organizationId: other.id }, subscription.id, "nope"),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  // --- AC2: the group is conferred on activation and removed on expiry -----

  it("adds the customer to the plan's group on activation, and removes them on expiry", async () => {
    const { subscription } = await grantMembership(actor, {
      userId,
      planId: groupPlanId,
      reason: "Founding member",
    });

    const added = await prisma.userCustomerGroup.findUniqueOrThrow({
      where: { userId_groupId: { userId, groupId } },
    });
    expect(added.source).toBe("MEMBERSHIP");

    await expireSubscription(subscription.id, userId);

    expect(
      await prisma.userCustomerGroup.findUnique({
        where: { userId_groupId: { userId, groupId } },
      }),
    ).toBeNull();
  });

  it("confers the group on a PURCHASED membership too, not only a granted one", async () => {
    await activate({ userId, planId: groupPlanId, source: "PURCHASED" });
    const row = await prisma.userCustomerGroup.findUniqueOrThrow({
      where: { userId_groupId: { userId, groupId } },
    });
    // A mapping that worked for one path and not the other would be the second
    // mechanism T48.1d exists to avoid.
    expect(row.source).toBe("MEMBERSHIP");
  });

  it("removes the group when a revoke cancels the membership", async () => {
    const { subscription } = await grantMembership(actor, {
      userId,
      planId: groupPlanId,
      reason: "Founding member",
    });
    await revokeMembership(actor, subscription.id, "Partnership ended");

    expect(
      await prisma.userCustomerGroup.findUnique({
        where: { userId_groupId: { userId, groupId } },
      }),
    ).toBeNull();
  });

  // --- AC3: THE SUBTLE ONE --------------------------------------------------

  /**
   * A manually assigned group survives a membership expiring.
   *
   * The failure this guards is silent and delayed: the customer keeps buying,
   * their discount quietly stops, and nothing in the record says a membership
   * expiry took it. The provenance marker is what makes the two writers
   * independent.
   */
  it("does NOT remove a manually assigned group when the membership expires", async () => {
    // Assigned by hand FIRST — the operator put them in wholesale for reasons
    // that have nothing to do with any membership.
    await prisma.userCustomerGroup.create({ data: { userId, groupId, source: "MANUAL" } });

    const { subscription } = await grantMembership(actor, {
      userId,
      planId: groupPlanId,
      reason: "Founding member",
    });
    // The activation must NOT have rewritten the manual row to MEMBERSHIP —
    // that would make it deletable by the expiry below, which is the same bug
    // arriving by the back door.
    expect(
      (
        await prisma.userCustomerGroup.findUniqueOrThrow({
          where: { userId_groupId: { userId, groupId } },
        })
      ).source,
    ).toBe("MANUAL");

    await expireSubscription(subscription.id, userId);

    const survived = await prisma.userCustomerGroup.findUnique({
      where: { userId_groupId: { userId, groupId } },
    });
    expect(
      survived,
      "a hand-assigned customer group must survive a membership expiring",
    ).not.toBeNull();
    expect(survived!.source).toBe("MANUAL");
  });

  it("defaults an unmarked row to MANUAL — unknown provenance is never deletable", async () => {
    // Written the way anything before M48 wrote it: no source at all.
    await prisma.$executeRaw`
      INSERT INTO "user_customer_groups" ("user_id", "group_id", "created_at")
      VALUES (${userId}, ${groupId}, NOW())
    `;
    const row = await prisma.userCustomerGroup.findUniqueOrThrow({
      where: { userId_groupId: { userId, groupId } },
    });
    expect(row.source).toBe("MANUAL");

    const { subscription } = await grantMembership(actor, {
      userId,
      planId: groupPlanId,
      reason: "x",
    });
    await expireSubscription(subscription.id, userId);
    expect(
      await prisma.userCustomerGroup.findUnique({
        where: { userId_groupId: { userId, groupId } },
      }),
    ).not.toBeNull();
  });

  // --- AC5: reporting can tell the two apart -------------------------------

  it("lets reporting distinguish granted from purchased", async () => {
    await grantMembership(actor, { userId, planId, reason: "Launch partner" });
    const buyer = await prisma.user.create({ data: { email: `b-${Date.now()}@x.com` } });
    await activate({ userId: buyer.id, planId, source: "PURCHASED" });

    const granted = await listSubscriptionsFor(actor, { source: "GRANTED" });
    const purchased = await listSubscriptionsFor(actor, { source: "PURCHASED" });

    expect(granted.subscriptions).toHaveLength(1);
    expect(purchased.subscriptions).toHaveLength(1);
    // The column exists rather than being inferred from a null order, because a
    // purchased subscription whose order was purged also has none.
    expect(granted.subscriptions[0]!.source).toBe("GRANTED");
    expect(purchased.subscriptions[0]!.source).toBe("PURCHASED");
  });
});
