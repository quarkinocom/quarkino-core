import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createPlan, createPlanCategory, updatePlan } =
  await import("../../src/services/membership/plan.service.js");
const { activate, transition } =
  await import("../../src/services/membership/subscription.service.js");
const { hasEntitlement, resolveEntitlements, resolveEntitlementsForList } =
  await import("../../src/services/membership/entitlement.service.js");
const { bustEntitlements } = await import("../../src/lib/cache/entitlement-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * "Is this person entitled to this?" — asked once (M48 T48.2a).
 *
 * #114's argument is that a gate checked in four places is a gate with four
 * bugs, so the value of this suite is less in any single assertion than in the
 * fact that every gate in T48.2b composes THIS answer rather than reimplementing
 * it. Three properties carry the design and each has a test that fails without
 * it:
 *
 *   - a revoked entitlement stops resolving on the NEXT call, not on the next
 *     cache expiry (AC3) — a cached authorisation that outlives a cancellation
 *     is access granted after it was taken away;
 *   - resolution is BATCHED, so gating a listing is one lookup and not one per
 *     row (AC4), asserted by query count rather than by timing;
 *   - a capability grants no entitlement and an entitlement grants no
 *     capability (AC5).
 */
const DAY = 86_400_000;

describe("entitlement resolution (M48 T48.2a)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };

  let planId: string;
  let otherPlanId: string;
  let userId: string;

  beforeEach(async () => {
    await resetDatabase();
    await bustEntitlements();
    const categoryId = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    const addonId = (await createPlanCategory(actor, { key: "addon", name: "Add-on" })).category.id;
    planId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 12,
        entitlements: ["content.read", "media.download"],
      })
    ).plan.id;
    otherPlanId = (
      await createPlan(actor, {
        key: "archive",
        name: "Archive",
        categoryId: addonId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 12,
        entitlements: ["album.download"],
      })
    ).plan.id;
    userId = (await prisma.user.create({ data: { email: "a@example.com" } })).id;
  });

  // --- AC2: what the plan confers, and nothing else -------------------------

  it("resolves exactly what an active subscription's plan confers", async () => {
    await activate({ userId, planId, source: "PURCHASED" });
    const resolved = await resolveEntitlements(userId);

    expect([...resolved.keys].sort()).toEqual(["content.read", "media.download"]);
    // …and no others. The negative is the half that matters: a resolver that
    // returned every declared key would pass the positive assertion.
    expect(resolved.keys.has("album.download")).toBe(false);
    expect(resolved.keys.has("catalog.view")).toBe(false);
  });

  it("unions the entitlements of several active subscriptions", async () => {
    await activate({ userId, planId, source: "PURCHASED" });
    await activate({ userId, planId: otherPlanId, source: "PURCHASED" });
    const resolved = await resolveEntitlements(userId);
    expect([...resolved.keys].sort()).toEqual(["album.download", "content.read", "media.download"]);
  });

  it("gives a guest nothing, without touching the database", async () => {
    const spy = vi.spyOn(prisma.subscription, "findMany");
    try {
      const resolved = await resolveEntitlements(null);
      expect(resolved.keys.size).toBe(0);
      // The storefront's commonest reader is anonymous, and a round trip per
      // gated block would be the whole cost of gating.
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("ignores an entitlement key the registry no longer declares", async () => {
    // A plan written before a key was retired must not keep conferring
    // something no read path checks — that is a promise the server silently
    // stopped keeping. Written around the service, because the service refuses
    // an unknown key at save.
    await prisma.membershipPlan.update({
      where: { id: planId },
      data: { entitlements: ["content.read", "retired.key"] },
    });
    await activate({ userId, planId, source: "PURCHASED" });

    const resolved = await resolveEntitlements(userId);
    expect([...resolved.keys]).toEqual(["content.read"]);
  });

  // --- AC3: the cache invalidates on every state change ---------------------

  it.each(["EXPIRED", "CANCELLED", "SUSPENDED"] as const)(
    "stops resolving on the next call once the subscription is %s",
    async (status) => {
      const { subscription } = await activate({ userId, planId, source: "PURCHASED" });
      expect(await hasEntitlement(userId, "content.read")).toBe(true);

      await transition(subscription.id, status);

      // The NEXT call, not the next TTL. A cached authorisation decision that
      // outlives a revocation is access granted after it was taken away.
      expect(await hasEntitlement(userId, "content.read")).toBe(false);
    },
  );

  it("reflects a plan's entitlements being edited, for everybody already holding it", async () => {
    await activate({ userId, planId, source: "PURCHASED" });
    expect(await hasEntitlement(userId, "media.download")).toBe(true);

    await updatePlan(actor, planId, { entitlements: ["content.read"] });

    expect(await hasEntitlement(userId, "media.download")).toBe(false);
    expect(await hasEntitlement(userId, "content.read")).toBe(true);
  });

  it("grants access on the next call when a membership is bought", async () => {
    // The bust on the GRANTING change matters as much as on the revoking one:
    // a customer who just paid must not be told for a minute that they have not.
    expect(await hasEntitlement(userId, "content.read")).toBe(false);
    await activate({ userId, planId, source: "PURCHASED" });
    expect(await hasEntitlement(userId, "content.read")).toBe(true);
  });

  // --- the DATE decides, not the status column ------------------------------

  it("stops at the end DATE, before any sweep has moved the row", async () => {
    const startsAt = new Date("2026-01-01T00:00:00Z");
    await activate({ userId, planId, source: "PURCHASED", startsAt });

    // Still ACTIVE in the row — the sweep has not run. Access must stop at the
    // date rather than at the moment a worker happens to fire (AC5 of T48.2b).
    const row = await prisma.subscription.findFirstOrThrow({ where: { userId } });
    expect(row.status).toBe("ACTIVE");

    const insideTerm = new Date("2026-06-01T00:00:00Z");
    const pastTerm = new Date("2027-06-01T00:00:00Z");
    expect((await resolveEntitlements(userId, { at: insideTerm })).keys.has("content.read")).toBe(
      true,
    );
    expect((await resolveEntitlements(userId, { at: pastTerm })).keys.has("content.read")).toBe(
      false,
    );
  });

  it("does not entitle before the start date", async () => {
    const startsAt = new Date("2026-06-01T00:00:00Z");
    await activate({ userId, planId, source: "PURCHASED", startsAt });
    expect(
      (await resolveEntitlements(userId, { at: new Date("2026-05-01T00:00:00Z") })).keys.size,
    ).toBe(0);
  });

  // --- F-524: the grace is derived when the sweep has not written it ---------

  it("🔴 F-524: just past the end, before any sweep, the member is still in grace", async () => {
    const { subscription } = await activate({ userId, planId, source: "PURCHASED" });
    const endsAt = new Date("2027-01-01T00:00:00Z");
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: { startsAt: new Date("2026-01-01T00:00:00Z"), endsAt, graceEndsAt: null },
    });
    await bustEntitlements(userId);

    const hourPast = await resolveEntitlements(userId, {
      at: new Date(endsAt.getTime() + 3_600_000),
    });
    expect(hourPast.keys.has("content.read"), "an hour of no access at every renewal").toBe(true);
    expect(hourPast.inGrace).toBe(true);
    expect(hourPast.graceBoundary?.toISOString()).toBe(endsAt.toISOString());

    // The default grace is 14 days: the day after it ends the access ends too.
    const after = await resolveEntitlements(userId, {
      at: new Date(endsAt.getTime() + 14 * 86_400_000 + 3_600_000),
    });
    expect(after.keys.size).toBe(0);
  });

  it("F-524: the plan's own grace wins over the default", async () => {
    const { subscription } = await activate({ userId, planId, source: "PURCHASED" });
    const endsAt = new Date("2027-01-01T00:00:00Z");
    await prisma.membershipPlan.update({ where: { id: planId }, data: { graceDays: 2 } });
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: { startsAt: new Date("2026-01-01T00:00:00Z"), endsAt, graceEndsAt: null },
    });
    await bustEntitlements(userId);
    expect(
      (await resolveEntitlements(userId, { at: new Date(endsAt.getTime() + DAY) })).keys.size,
    ).toBe(2);
    expect(
      (await resolveEntitlements(userId, { at: new Date(endsAt.getTime() + 3 * DAY) })).keys.size,
    ).toBe(0);
  });

  it("F-524: no grace at all when the plan says zero", async () => {
    const { subscription } = await activate({ userId, planId, source: "PURCHASED" });
    const endsAt = new Date("2027-01-01T00:00:00Z");
    await prisma.membershipPlan.update({ where: { id: planId }, data: { graceDays: 0 } });
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: { startsAt: new Date("2026-01-01T00:00:00Z"), endsAt, graceEndsAt: null },
    });
    await bustEntitlements(userId);
    expect(
      (await resolveEntitlements(userId, { at: new Date(endsAt.getTime() + 1000) })).keys.size,
    ).toBe(0);
  });

  // --- AC6: grace resolves TRUE, with a boundary ----------------------------

  it("keeps entitlements resolving during grace, and reports the boundary", async () => {
    const startsAt = new Date("2026-01-01T00:00:00Z");
    const { subscription } = await activate({ userId, planId, source: "PURCHASED", startsAt });
    const endsAt = new Date("2027-01-01T00:00:00Z");
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: { graceEndsAt: new Date("2027-01-15T00:00:00Z") },
    });
    await bustEntitlements(userId);

    const inGrace = await resolveEntitlements(userId, { at: new Date("2027-01-08T00:00:00Z") });
    // TRUE during grace — resolving false would make grace an outage. What
    // narrows is WHICH content it reaches, decided at the gate from this date.
    expect(inGrace.keys.has("content.read")).toBe(true);
    expect(inGrace.inGrace).toBe(true);
    expect(inGrace.graceBoundary?.toISOString()).toBe(endsAt.toISOString());

    const pastGrace = await resolveEntitlements(userId, { at: new Date("2027-02-01T00:00:00Z") });
    expect(pastGrace.keys.size).toBe(0);
  });

  it("does not narrow a member who ALSO holds a current membership", async () => {
    const startsAt = new Date("2026-01-01T00:00:00Z");
    const lapsing = await activate({ userId, planId, source: "PURCHASED", startsAt });
    await prisma.subscription.update({
      where: { id: lapsing.subscription.id },
      data: { graceEndsAt: new Date("2027-01-15T00:00:00Z") },
    });
    // A second membership in another category that is STILL CURRENT at the
    // moment under test — bought later, so its term has not ended.
    await activate({
      userId,
      planId: otherPlanId,
      source: "PURCHASED",
      startsAt: new Date("2026-12-01T00:00:00Z"),
    });
    await bustEntitlements(userId);

    const resolved = await resolveEntitlements(userId, { at: new Date("2027-01-08T00:00:00Z") });
    // Not lapsing at all — narrowing them because an OLDER membership is in
    // grace would take away access they are paying for right now.
    expect(resolved.inGrace).toBe(false);
    expect(resolved.graceBoundary).toBeNull();
  });

  // --- the cross-organisation leak ------------------------------------------

  /**
   * A membership bought from organisation B must not open organisation A's
   * gates.
   *
   * The shape is an INSTANCE-scoped parent (`User` — an account belongs to the
   * instance) with an ORGANISATION-scoped child (`Subscription`, through its
   * plan). Aggregating the child by the parent silently crosses the boundary,
   * and the result looks entirely ordinary from outside: one customer, one
   * active subscription, access granted. There is no error and no empty result
   * to notice.
   *
   * What makes it easy to walk into is that "an account belongs to the
   * instance" is TRUE, and it is exactly the sentence that stops you thinking
   * about organisations right before you aggregate something that is not the
   * instance's.
   */
  it("does not let a membership bought from another organisation open this one's gates", async () => {
    const other = await prisma.organization.create({
      data: { key: `other-${Date.now()}`, name: "Other" },
    });
    const otherActor = { ...actor, organizationId: other.id };
    const otherCategoryId = (await createPlanCategory(otherActor, { key: "tier", name: "Tier" }))
      .category.id;
    const otherOrgPlanId = (
      await createPlan(otherActor, {
        key: "gold",
        name: "Gold elsewhere",
        categoryId: otherCategoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 12,
        entitlements: ["content.read"],
      })
    ).plan.id;

    // The customer holds a membership from the OTHER organisation and none here.
    await activate({ userId, planId: otherOrgPlanId, source: "PURCHASED" });

    const here = await resolveEntitlements(userId, { organizationId: ROOT_ORGANIZATION_ID });
    expect(
      here.keys.has("content.read"),
      "a membership bought from another organisation must not unlock this one's content",
    ).toBe(false);

    // …and it DOES entitle them in the organisation that sold it, or the
    // narrowing would be refusing everybody rather than the right people.
    const there = await resolveEntitlements(userId, { organizationId: other.id });
    expect(there.keys.has("content.read")).toBe(true);

    // The account surface, which legitimately shows a person everything they
    // hold, still sees it — that read is their own data rather than a tenant's
    // content.
    const everywhere = await resolveEntitlements(userId);
    expect(everywhere.keys.has("content.read")).toBe(true);
  });

  // --- AC4: batched, asserted by query count --------------------------------

  it("resolves once for a whole list rather than once per row", async () => {
    await activate({ userId, planId, source: "PURCHASED" });
    await bustEntitlements(userId);

    const spy = vi.spyOn(prisma.subscription, "findMany");
    try {
      const resolved = await resolveEntitlementsForList(userId);
      const first = spy.mock.calls.length;

      // Fifty rows, tested against the already-resolved set. This is the shape
      // T48.2b's gates use, and it is why the resolver returns a SET rather
      // than hiding behind a per-key async call.
      const entries = Array.from({ length: 50 }, (_, i) => ({ id: i, requires: "content.read" }));
      const visible = entries.filter((e) => resolved.keys.has(e.requires));

      expect(visible).toHaveLength(50);
      // The exact count is the assertion. Any growth here is an N+1, and a
      // timing assertion would pass on a fast machine and prove nothing.
      expect(spy.mock.calls.length, "gating 50 rows must cost no extra query").toBe(first);
    } finally {
      spy.mockRestore();
    }
  });

  it("costs one query on a cache miss and none on a hit", async () => {
    await activate({ userId, planId, source: "PURCHASED" });
    await bustEntitlements(userId);

    const spy = vi.spyOn(prisma.subscription, "findMany");
    try {
      await resolveEntitlements(userId);
      const afterMiss = spy.mock.calls.length;
      expect(afterMiss).toBe(1);

      await resolveEntitlements(userId);
      // Zero on a hit: what the cache saves is the QUERY. Everything
      // time-dependent — usability, the grace boundary — is recomputed live
      // from the cached rows, which is why a second call at a different moment
      // gives a different answer without going back to the database.
      expect(spy.mock.calls.length).toBe(afterMiss);
    } finally {
      spy.mockRestore();
    }
  });

  // --- AC5: entitlement and capability are different questions ---------------

  it("reads no capability — an operator's power grants no entitlement", async () => {
    const admin = await prisma.user.create({
      data: { email: `admin-${Date.now()}@x.com`, role: "ADMIN" },
    });
    // The most powerful account in the system, holding no membership.
    const resolved = await resolveEntitlements(admin.id);
    expect(resolved.keys.size, "a capability is not an entitlement").toBe(0);
  });

  it("never imports the capability layer — the seam is structural, not conventional", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(
      new URL("../../src/services/membership/entitlement.service.ts", import.meta.url),
      "utf8",
    );
    // A grep rather than a behaviour test, deliberately: the behaviour above
    // could be made to pass by an implementation that reads capabilities and
    // happens to find none. This fails if the seam is ever crossed at all.
    for (const forbidden of ["authz/capabilities", "authz/scope", "capabilitiesForContext"]) {
      expect(
        source.includes(forbidden),
        `entitlement resolution must not read \`${forbidden}\` — a permission is what an operator may do, an entitlement is what a customer bought (AC5)`,
      ).toBe(false);
    }
  });
});
