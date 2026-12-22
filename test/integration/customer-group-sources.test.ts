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
const {
  createCustomerGroupForAdmin,
  deleteCustomerGroupForAdmin,
  setUserGroupMembership,
  updateCustomerGroupForAdmin,
} = await import("../../src/services/commerce/customer-group-admin.service.js");

await composeFirstParty();

/**
 * Round 2 of the groups: who holds a person in a group, and what a create or a
 * delete of a group may do (F-461 to F-464, F-466).
 */
describe("customer group sources and writes (F-461..F-466)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };
  let groupId: string;
  let groupKey: string;
  let userId: string;
  let planA: string;
  let planB: string;

  const row = () =>
    prisma.userCustomerGroup.findUnique({ where: { userId_groupId: { userId, groupId } } });

  beforeEach(async () => {
    await resetDatabase();
    await bustEntitlements();
    const a = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    const b = (await createPlanCategory(actor, { key: "inner", name: "Inner" })).category.id;
    groupKey = "wholesale";
    groupId = (await prisma.customerGroup.create({ data: { key: groupKey, name: "Wholesale" } }))
      .id;
    const plan = (key: string, categoryId: string) =>
      createPlan(actor, {
        key,
        name: key,
        categoryId,
        volumeType: "TIME",
        termUnit: "DAY",
        termCount: 30,
        visibility: "INVITE_ONLY",
        customerGroupId: groupId,
        entitlements: ["media.download"],
      }).then((r) => r.plan.id);
    planA = await plan("circle-a", a);
    planB = await plan("circle-b", b);
    userId = (await prisma.user.create({ data: { email: "a@example.com" } })).id;
  });

  it("🔴 F-461: a hand-add of a person a membership put there keeps the row when the membership ends", async () => {
    const { subscription } = await grantMembership(actor, { userId, planId: planA, reason: "r" });
    expect((await row())?.source).toBe("MEMBERSHIP");
    await setUserGroupMembership(userId, groupKey, true);
    await expireSubscription(subscription.id, userId);
    expect(await row(), "the operator's own add must outlive the membership").not.toBeNull();
  });

  it("🔴 F-462: unticking while an active membership gives the group keeps the person; after it ends they go", async () => {
    const { subscription } = await grantMembership(actor, { userId, planId: planA, reason: "r" });
    await setUserGroupMembership(userId, groupKey, true);
    const after = await setUserGroupMembership(userId, groupKey, false);
    expect(
      after.groups.map((g) => g.key),
      "the membership still gives it",
    ).toEqual([groupKey]);
    await expireSubscription(subscription.id, userId);
    expect(await row()).toBeNull();
  });

  it("an untick with no membership removes the row, as before", async () => {
    await setUserGroupMembership(userId, groupKey, true);
    await setUserGroupMembership(userId, groupKey, false);
    expect(await row()).toBeNull();
  });

  it("🔴 F-466: revoking one of two active memberships that give the group keeps the group", async () => {
    const first = await grantMembership(actor, { userId, planId: planA, reason: "r" });
    const second = await grantMembership(actor, { userId, planId: planB, reason: "r" });
    await revokeMembership(actor, first.subscription.id, "gone");
    expect(await row(), "the other membership still gives it").not.toBeNull();
    await expireSubscription(second.subscription.id, userId);
    expect(await row()).toBeNull();
  });

  it("🔴 F-466: an expiry keeps the group while another active membership gives it", async () => {
    const first = await grantMembership(actor, { userId, planId: planA, reason: "r" });
    await grantMembership(actor, { userId, planId: planB, reason: "r" });
    await expireSubscription(first.subscription.id, userId);
    expect(await row()).not.toBeNull();
  });

  it("🔴 F-463: a create of a key that exists is a 409 and the first row is untouched", async () => {
    await expect(
      createCustomerGroupForAdmin({ key: groupKey, name: "Other", taxExempt: true }),
    ).rejects.toMatchObject({ statusCode: 409, messageKey: "customer_group.exists" });
    const kept = await prisma.customerGroup.findUniqueOrThrow({ where: { id: groupId } });
    expect(kept.name).toBe("Wholesale");
  });

  it("🔴 F-463: of two creates of one key at the same moment the loser is a 409, not an overwrite", async () => {
    // The winner's row is in flight (uncommitted) while the second create runs.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const winner = prisma.$transaction(async (tx) => {
      await tx.customerGroup.create({ data: { key: "racing", name: "Winner" } });
      await held;
    });
    await new Promise((r) => setTimeout(r, 200));
    const loser = createCustomerGroupForAdmin({ key: "racing", name: "Loser" }).then(
      () => "created",
      (error: { statusCode?: number }) => error.statusCode,
    );
    await new Promise((r) => setTimeout(r, 300));
    release();
    await winner;
    expect(await loser).toBe(409);
    expect((await prisma.customerGroup.findUniqueOrThrow({ where: { key: "racing" } })).name).toBe(
      "Winner",
    );
  });

  it("🔴 F-463: two defaults at the same moment cannot both stand: the database holds one", async () => {
    await prisma.customerGroup.create({
      data: { key: "first-default", name: "A", isDefault: true },
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const winner = prisma.$transaction(async (tx) => {
      await tx.customerGroup.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
      await tx.customerGroup.create({
        data: { key: "second-default", name: "B", isDefault: true },
      });
      await held;
    });
    await new Promise((r) => setTimeout(r, 200));
    const loser = createCustomerGroupForAdmin({
      key: "third-default",
      name: "C",
      isDefault: true,
    }).then(
      () => "created",
      (error: { statusCode?: number }) => error.statusCode,
    );
    await new Promise((r) => setTimeout(r, 300));
    release();
    await winner;
    expect(await loser).toBe(409);
    expect(await prisma.customerGroup.count({ where: { isDefault: true } })).toBe(1);
  });

  it("an edit that makes a group the default still moves the default", async () => {
    const a = await createCustomerGroupForAdmin({ key: "da", name: "A", isDefault: true });
    const b = await createCustomerGroupForAdmin({ key: "db", name: "B" });
    await updateCustomerGroupForAdmin(b.id, { isDefault: true });
    const defaults = await prisma.customerGroup.findMany({ where: { isDefault: true } });
    expect(defaults.map((g) => g.key)).toEqual(["db"]);
    expect(a.key).toBe("da");
  });

  it("🔴 F-464: a group a membership plan gives is not deleted, and the refusal names the plans", async () => {
    await expect(deleteCustomerGroupForAdmin(groupId)).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "customer_group.in_use",
      messageParams: { members: 0, priceLists: 0, plans: 2 },
    });
    expect(await prisma.customerGroup.findUnique({ where: { id: groupId } })).not.toBeNull();
    expect(
      (await prisma.membershipPlan.findUniqueOrThrow({ where: { id: planA } })).customerGroupId,
    ).toBe(groupId);
  });
});
