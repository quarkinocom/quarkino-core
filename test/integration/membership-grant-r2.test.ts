import { beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { grantMembership, revokeMembership } =
  await import("../../src/services/membership/grant.service.js");
const { expireSubscription } =
  await import("../../src/services/membership/subscription.service.js");
const { bustEntitlements } = await import("../../src/lib/cache/entitlement-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { enMembership } = await import("../../src/modules/commerce/messages/en/membership.js");
const { faMembership } = await import("../../src/modules/commerce/messages/fa/membership.js");

await composeFirstParty();

/** Round 2 of the operator's grant and revoke (F-465, F-467, F-468). */
describe("granted memberships (F-465, F-467, F-468)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };
  let planId: string;
  let groupId: string;
  let userId: string;

  beforeEach(async () => {
    await resetDatabase();
    await bustEntitlements();
    const cat = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    groupId = (await prisma.customerGroup.create({ data: { key: "g-r2", name: "G" } })).id;
    planId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId: cat,
        volumeType: "TIME",
        termUnit: "DAY",
        termCount: 30,
        customerGroupId: groupId,
        entitlements: ["content.read"],
      })
    ).plan.id;
    userId = (await prisma.user.create({ data: { email: "a@example.com" } })).id;
  });

  const revokes = () => prisma.auditLog.count({ where: { action: "subscription.revoke" } });

  it("🔴 F-465: revoking an already revoked membership changes nothing", async () => {
    const { subscription } = await grantMembership(actor, { userId, planId, reason: "r" });
    const first = await revokeMembership(actor, subscription.id, "one");
    const before = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    await new Promise((r) => setTimeout(r, 20));
    const again = await revokeMembership(actor, subscription.id, "two");
    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    expect(after.cancelledAt).toEqual(before.cancelledAt);
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(again.subscription.status).toBe("CANCELLED");
    expect(again.subscription.cancelledAt).toEqual(first.subscription.cancelledAt);
    expect(await revokes(), "one audit row, not two").toBe(1);
  });

  it("🔴 F-465: revoking an expired membership does not cancel it", async () => {
    const { subscription } = await grantMembership(actor, { userId, planId, reason: "r" });
    await expireSubscription(subscription.id, userId);
    const answer = await revokeMembership(actor, subscription.id, "late");
    expect(answer.subscription.status).toBe("EXPIRED");
    expect(
      (await prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } })).status,
    ).toBe("EXPIRED");
    expect(await revokes()).toBe(0);
  });

  it("🔴 F-467: a deleted customer is refused with a validation key", async () => {
    await prisma.user.update({ where: { id: userId }, data: { deletedAt: new Date() } });
    await expect(grantMembership(actor, { userId, planId, reason: "r" })).rejects.toMatchObject({
      statusCode: 422,
      fields: { userId: "membership.grant_user_deleted" },
    });
    expect(await prisma.subscription.count({ where: { userId } })).toBe(0);
  });

  it("🔴 F-467: an end in the past is refused with a validation key", async () => {
    await expect(
      grantMembership(actor, { userId, planId, reason: "r", endsAt: new Date(Date.now() - 1000) }),
    ).rejects.toMatchObject({
      statusCode: 422,
      fields: { endsAt: "membership.grant_ends_in_past" },
    });
    expect(await prisma.subscription.count({ where: { userId } })).toBe(0);
  });

  it("F-467: both refusals have a message in English and in Persian", () => {
    for (const key of ["membership.grant_user_deleted", "membership.grant_ends_in_past"]) {
      expect(enMembership[key], key).toBeTruthy();
      expect(faMembership[key], key).toBeTruthy();
    }
  });

  it("🔴 F-468: a grant that meets the group row being written elsewhere is given, not a 500", async () => {
    // Somebody else's write of the same (user, group) row is in flight and uncommitted.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const other = prisma.$transaction(async (tx) => {
      await tx.userCustomerGroup.create({ data: { userId, groupId, source: "MANUAL" } });
      await held;
    });
    await new Promise((r) => setTimeout(r, 200));
    const grant = grantMembership(actor, { userId, planId, reason: "r" }).then(
      (v) => v,
      (error: Error) => error,
    );
    await new Promise((r) => setTimeout(r, 300));
    release();
    await other;
    const result = await grant;
    expect(result, "the grant must be given").not.toBeInstanceOf(Error);
    expect(await prisma.subscription.count({ where: { userId, status: "ACTIVE" } })).toBe(1);
    expect(await prisma.userCustomerGroup.count({ where: { userId, groupId } })).toBe(1);
  });
});
