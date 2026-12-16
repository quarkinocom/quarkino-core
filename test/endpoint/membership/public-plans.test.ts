import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * The membership shelf (#1043, M48 T48.1a AC6).
 *
 * `listPublicPlans` had no caller anywhere in `src/`. Its filtering — to
 * `active: true, visibility: "PUBLIC"`, in the QUERY rather than after it — had
 * therefore never run outside a test, and there was no surface on which a
 * regression in it could be noticed. This is that surface.
 *
 * ## 🔴 The assertion that a post-filter would pass, and the one that would not
 *
 * "the invite-only plan is not in the response" is true of a query that fetched
 * it and dropped it afterwards, and that is not the same system: an unlisted
 * plan carried into a response body is a name somebody can learn from a
 * truncated log, an error, or the next developer's `console.log`. The narrowing
 * is asserted where it happens — by counting what the QUERY returns — and the
 * response assertion is the second half, not the whole.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
});

const get = (cookie?: string) =>
  app.inject({
    method: "GET",
    url: "/membership/plans",
    ...(cookie ? { headers: { cookie } } : {}),
  });

async function category(key = "tier") {
  return prisma.membershipPlanCategory.create({
    data: { key, name: "Tier", organizationId: ROOT_ORGANIZATION_ID },
  });
}

async function makePlan(
  categoryId: string,
  over: Record<string, unknown> = {},
  organizationId = ROOT_ORGANIZATION_ID,
) {
  return prisma.membershipPlan.create({
    data: {
      key: `plan-${Math.random().toString(36).slice(2, 8)}`,
      name: "Gold",
      categoryId,
      organizationId,
      volumeType: "TIME",
      termUnit: "MONTH",
      termCount: 1,
      ...over,
    },
  });
}

describe("GET /membership/plans — the shelf", () => {
  it("S1 200 — lists an active, publicly visible plan", async () => {
    const cat = await category();
    const plan = await makePlan(cat.id, {
      key: "gold",
      name: "Gold",
      description: "Everything, monthly",
      graceDays: 7,
      trialOffered: true,
    });

    const res = await get();
    expect(res.statusCode).toBe(200);
    const plans = res.json().plans as Record<string, unknown>[];
    expect(plans).toHaveLength(1);
    expect(plans[0]).toEqual({
      id: plan.id,
      key: "gold",
      name: "Gold",
      description: "Everything, monthly",
      categoryKey: "tier",
      volumeType: "TIME",
      termUnit: "MONTH",
      termCount: 1,
      quotaAmount: null,
      quotaUnit: null,
      productEntryId: null,
      graceDays: 7,
      trialOffered: true,
    });
  });

  it("S2 🔴 AC2 — an invite-only plan is absent from the shelf and still exists", async () => {
    const cat = await category();
    await makePlan(cat.id, { key: "public-tier" });
    await makePlan(cat.id, { key: "inner-circle", visibility: "INVITE_ONLY" });

    const res = await get();
    expect((res.json().plans as { key: string }[]).map((p) => p.key)).toEqual(["public-tier"]);
    expect(res.body, "the unlisted plan's key reached the response body").not.toContain(
      "inner-circle",
    );
    // The distinction is that it EXISTS and is not on the shelf, not that it is
    // hidden from everybody: the operator's catalogue still has both.
    expect(await prisma.membershipPlan.count()).toBe(2);
  });

  it("S2b 🔴 AC4 — the narrowing is in the QUERY: the unlisted row is never fetched", async () => {
    // 🔴 THE FIRST VERSION OF THIS ASSERTION COULD NOT FAIL.
    //
    // It counted `membershipPlan.count({ where: { active, visibility } })` and
    // compared it to the response's length — which is the PREDICATE written out
    // a second time, not an observation of the call. Replacing the service's
    // `where` with a `.filter()` after the query left all eight scenarios
    // green, including that one: of course it did, because the two computed the
    // same number from the same rows by different routes.
    //
    // What the comment on `listPublicPlans` actually claims is that an unlisted
    // plan "is never carried into a response somebody could learn its name
    // from" — a claim about the boundary between the database and this process.
    // So the boundary is where it is measured: the rows the query HANDED BACK.
    const cat = await category();
    await makePlan(cat.id, { key: "public-tier" });
    await makePlan(cat.id, { key: "inner-circle", visibility: "INVITE_ONLY" });

    const findMany = vi.spyOn(prisma.membershipPlan, "findMany");
    try {
      await get();
      expect(findMany, "the shelf did not read the plans table at all").toHaveBeenCalled();
      const fetched = (await findMany.mock.results[0]!.value) as { key: string }[];
      expect(
        fetched.map((row) => row.key),
        "the invite-only plan was fetched and dropped afterwards — its name was in this process",
      ).toEqual(["public-tier"]);
    } finally {
      findMany.mockRestore();
    }
  });

  it("S3 🔴 AC3 — an inactive plan is absent, whatever its visibility", async () => {
    const cat = await category();
    await makePlan(cat.id, { key: "withdrawn", active: false });
    await makePlan(cat.id, { key: "withdrawn-invite", active: false, visibility: "INVITE_ONLY" });

    const res = await get();
    expect(res.json().plans).toEqual([]);
    expect(await prisma.membershipPlan.count(), "the rows still exist").toBe(2);
  });

  it("S4 🔒 the operator's own vocabulary is not on the shelf", async () => {
    // `listPublicPlans` returned the OPERATOR's view, and while nothing called
    // it that was invisible. A route pointed at it would have published the
    // shop's internal permission strings and its customer segmentation.
    const cat = await category();
    const group = await prisma.customerGroup.create({
      data: { key: "vip", name: "VIP" },
    });
    await makePlan(cat.id, {
      key: "gold",
      entitlements: ["content.read", "downloads.unlimited"],
      customerGroupId: group.id,
    });

    const res = await get();
    for (const leaked of [
      "entitlements",
      "content.read",
      "downloads.unlimited",
      "customerGroupId",
      group.id,
      "visibility",
      "categoryId",
      cat.id,
    ]) {
      expect(res.body, `the operator's ${leaked} reached the shelf`).not.toContain(leaked);
    }
    // The category's KEY is served — a shopper needs to know which shelf a plan
    // is on — and its id is not.
    expect(res.json().plans[0].categoryKey).toBe("tier");
  });

  it("S5 — a plan nobody can buy is still listed, and says so", async () => {
    // A PUBLIC plan with no product exists to be GRANTED. Filtering it out
    // would change what `listPublicPlans` has always meant by public; the null
    // is what tells a storefront there is nothing to add to a basket.
    const cat = await category();
    await makePlan(cat.id, { key: "comped" });

    expect((await get()).json().plans[0].productEntryId).toBeNull();
  });

  it("S6 — another organisation's plan is not on this shelf", async () => {
    const other = await prisma.organization.create({ data: { key: "other", name: "Other" } });
    const mine = await category("mine");
    const theirs = await prisma.membershipPlanCategory.create({
      data: { key: "theirs", name: "Theirs", organizationId: other.id },
    });
    await makePlan(mine.id, { key: "ours" });
    await makePlan(theirs.id, { key: "theirs-plan" }, other.id);

    const res = await get();
    expect((res.json().plans as { key: string }[]).map((p) => p.key)).toEqual(["ours"]);
    expect(res.body).not.toContain("theirs-plan");
  });

  it("S7 — anonymous and signed-in get the same answer, and it is publicly cacheable", async () => {
    // The route declares no auth hook, deliberately: the response cannot vary
    // by viewer, which is what lets it carry `Cache-Control: public`. If the
    // two ever diverge, that header becomes a cache-poisoning bug — so the
    // equality and the header are asserted together, in one scenario.
    const cat = await category();
    await makePlan(cat.id, { key: "gold" });
    const me = await asUser(app);

    const anonymous = await get();
    const signedIn = await get(me.cookie);
    expect(anonymous.statusCode).toBe(200);
    expect(signedIn.statusCode).toBe(200);
    expect(signedIn.body).toEqual(anonymous.body);
    expect(anonymous.headers["cache-control"]).toContain("public");
  });

  it("S8 — an empty shelf is an empty list, not a 404", async () => {
    expect((await get()).json()).toEqual({ plans: [] });
  });
});
