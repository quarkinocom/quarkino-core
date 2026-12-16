import { beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const {
  createPlan,
  createPlanCategory,
  deletePlanCategory,
  listPlans,
  listPublicPlans,
  updatePlan,
} = await import("../../src/services/membership/plan.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/**
 * Membership plans and the three volume models (M48 T48.1a).
 *
 * The precedent (`subscription_packages`) got the hard part right and two
 * smaller parts wrong, and this suite is organised around exactly that: the
 * volume model is followed closely, while the float allowance and the parallel
 * payment path are asserted AGAINST.
 *
 * ## Why AC1 is asserted per mode rather than once
 *
 * The shortcut this milestone refuses is inferring the volume model from which
 * columns happen to be null. That shortcut passes a single happy-path test
 * easily — a TIME plan really does have a null quota. What it fails is the
 * question asked of a half-configured row, which is why each mode is asserted
 * with the columns it forbids as well as the ones it requires.
 */
describe("membership plans (M48 T48.1a)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };

  let categoryId: string;

  beforeEach(async () => {
    await resetDatabase();
    const { category } = await createPlanCategory(actor, { key: "tier", name: "Membership tier" });
    categoryId = category.id;
  });

  const plan = (overrides: Record<string, unknown> = {}) => ({
    key: "gold",
    name: "Gold",
    categoryId,
    volumeType: "TIME" as const,
    termUnit: "MONTH" as const,
    termCount: 12,
    ...overrides,
  });

  // --- AC1: three volume models, and the mode is explicit --------------------

  it("expresses a TIME plan, and refuses the allowance a TIME plan cannot have", async () => {
    const { plan: created } = await createPlan(actor, plan());

    expect(created.volumeType).toBe("TIME");
    expect(created.termUnit).toBe("MONTH");
    expect(created.termCount).toBe(12);
    expect(created.quotaAmount).toBeNull();

    // The refusal is the half of AC1 that matters. A quota on a TIME plan is a
    // plan whose author believed it would be counted, and silently dropping the
    // column is how they find out otherwise from a customer.
    await expect(
      createPlan(actor, plan({ key: "gold2", quotaAmount: 10, quotaUnit: "downloads" })),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it("expresses a QUOTA plan, and refuses the term a QUOTA plan cannot have", async () => {
    const { plan: created } = await createPlan(
      actor,
      plan({
        key: "pack",
        volumeType: "QUOTA",
        termUnit: null,
        termCount: null,
        quotaAmount: 25,
        quotaUnit: "downloads",
      }),
    );

    expect(created.volumeType).toBe("QUOTA");
    expect(created.quotaAmount).toBe(25);
    expect(created.quotaUnit).toBe("downloads");
    expect(created.termUnit).toBeNull();

    await expect(
      createPlan(
        actor,
        plan({
          key: "pack2",
          volumeType: "QUOTA",
          quotaAmount: 25,
          quotaUnit: "downloads",
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it("expresses a BOTH plan carrying both limits, which is what makes “whichever first” answerable", async () => {
    const { plan: created } = await createPlan(
      actor,
      plan({
        key: "both",
        volumeType: "BOTH",
        quotaAmount: 100,
        quotaUnit: "articles",
      }),
    );

    // AC2: the semantics are RECORDED on the plan — both bounds are present and
    // readable — so T48.3a has something to honour rather than a convention.
    expect(created.volumeType).toBe("BOTH");
    expect(created.termCount).toBe(12);
    expect(created.quotaAmount).toBe(100);
    expect(created.quotaUnit).toBe("articles");
  });

  it("refuses a plan whose mode is missing, rather than guessing it from the columns", async () => {
    await expect(
      createPlan(actor, { key: "x", name: "X", categoryId, termUnit: "MONTH", termCount: 1 }),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  /**
   * The database refuses it too, not only the service.
   *
   * The service produces the good message; the constraint is what makes the
   * rule true for the seed, an import (M42) and a fixture — every writer that
   * does not come through `plan.service.ts`. Asserted by going around the
   * service deliberately, because a rule enforced in one service is a rule the
   * other paths do not have.
   */
  it("refuses a contradictory volume model at the DATABASE, not only in the service", async () => {
    await expect(
      prisma.membershipPlan.create({
        data: {
          organizationId: ROOT_ORGANIZATION_ID,
          key: "raw",
          name: "Raw",
          categoryId,
          volumeType: "TIME",
          termUnit: "MONTH",
          termCount: 12,
          // The contradiction: a TIME plan carrying an allowance.
          quotaAmount: 5,
          quotaUnit: "downloads",
        },
      }),
    ).rejects.toThrow();
  });

  // --- AC4: an integer allowance in a declared unit --------------------------

  it("refuses a fractional allowance — the precedent's float, refused", async () => {
    await expect(
      createPlan(
        actor,
        plan({
          key: "frac",
          volumeType: "QUOTA",
          termUnit: null,
          termCount: null,
          quotaAmount: 2.5,
          quotaUnit: "hours",
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it("refuses an allowance with no declared unit, because “10” alone cannot be read back", async () => {
    await expect(
      createPlan(
        actor,
        plan({
          key: "nounit",
          volumeType: "QUOTA",
          termUnit: null,
          termCount: null,
          quotaAmount: 10,
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it("refuses a zero or negative allowance", async () => {
    for (const quotaAmount of [0, -5]) {
      await expect(
        createPlan(
          actor,
          plan({
            key: `q${quotaAmount}`,
            volumeType: "QUOTA",
            termUnit: null,
            termCount: null,
            quotaAmount,
            quotaUnit: "downloads",
          }),
        ),
      ).rejects.toMatchObject({ statusCode: 422 });
    }
  });

  // --- AC3: a typo cannot invent an entitlement ------------------------------

  it("refuses a plan conferring an entitlement no read path checks, and names the offender", async () => {
    await expect(
      createPlan(actor, plan({ key: "typo", entitlements: ["content.read", "content.raed"] })),
    ).rejects.toMatchObject({
      statusCode: 422,
      // Named, not merely refused: an operator who pasted five keys and
      // mistyped one must not be left comparing five strings by eye.
      messageParams: { keys: "content.raed" },
    });
  });

  it("accepts declared entitlements, stored de-duplicated and sorted", async () => {
    const { plan: created } = await createPlan(
      actor,
      plan({ key: "ent", entitlements: ["media.download", "content.read", "content.read"] }),
    );
    expect(created.entitlements).toEqual(["content.read", "media.download"]);
  });

  it("refuses an unknown entitlement on UPDATE as well as on create", async () => {
    const { plan: created } = await createPlan(actor, plan());
    await expect(
      updatePlan(actor, created.id, { entitlements: ["nope.invented"] }),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  // --- AC5: the price is a reference, never a column -------------------------

  /**
   * The structural assertion behind T48.1c AC3.
   *
   * A column-level test rather than an inspection, so it keeps holding when
   * somebody later adds "just a display price" to save a join — which is
   * exactly how the precedent ended up with its own currency, its own paid-at
   * and its own coupon discount on a subscription order.
   */
  it("has no price, currency or discount column of its own", async () => {
    const columns = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
       WHERE table_name = 'membership_plans'
    `;
    const names = columns.map((c) => c.column_name);

    for (const forbidden of [
      "price",
      "price_minor",
      "amount",
      "currency",
      "currency_id",
      "discount",
    ]) {
      expect(names).not.toContain(forbidden);
    }
    // What it has instead: a pointer at the product the price machinery prices.
    expect(names).toContain("product_entry_id");
  });

  // --- AC6: an invite-only plan exists and is not on the shelf ---------------

  it("keeps an invite-only plan out of the public list while an operator still sees it", async () => {
    await createPlan(actor, plan({ key: "public-tier" }));
    await createPlan(actor, plan({ key: "inner-circle", visibility: "INVITE_ONLY" }));

    const { plans: operatorSees } = await listPlans(actor);
    expect(operatorSees.map((p) => p.key).sort()).toEqual(["inner-circle", "public-tier"]);

    const { plans: publicSees } = await listPublicPlans(ROOT_ORGANIZATION_ID);
    expect(publicSees.map((p) => p.key)).toEqual(["public-tier"]);
  });

  it("keeps an inactive plan off the public list too", async () => {
    await createPlan(actor, plan({ key: "withdrawn", active: false }));
    const { plans } = await listPublicPlans(ROOT_ORGANIZATION_ID);
    expect(plans).toEqual([]);
  });

  // --- the category exists so the T48.1b constraint has a subject ------------

  it("refuses to delete a category that still has plans on it", async () => {
    await createPlan(actor, plan());
    await expect(deletePlanCategory(actor, categoryId)).rejects.toMatchObject({ statusCode: 409 });
  });

  it("refuses a plan pointing at another organisation's category", async () => {
    const other = await prisma.organization.create({
      data: { key: "other", name: "Other" },
    });
    const { category } = await createPlanCategory(
      { ...actor, organizationId: other.id },
      { key: "theirs", name: "Theirs" },
    );

    // A 404 rather than a 403: whether another tenant has a category called
    // `theirs` is not something this operator may learn from the refusal.
    await expect(createPlan(actor, plan({ categoryId: category.id }))).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});
