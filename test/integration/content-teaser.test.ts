import { beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { activate } = await import("../../src/services/membership/subscription.service.js");
const { getPublishedEntry } = await import("../../src/services/content/content-read.service.js");
const { bustEntitlements } = await import("../../src/lib/cache/entitlement-cache.js");
const { audienceFor, PUBLIC_AUDIENCE, pageKey } =
  await import("../../src/lib/cache/content-page-cache.js");
const { resolveEntitlements } =
  await import("../../src/services/membership/entitlement.service.js");
const { renewalStart, DEFAULT_LAPSE_THRESHOLD_DAYS } =
  await import("../../src/services/membership/term.js");
const { ENTRY_ENTITLEMENT_FIELD, ENTRY_GATE_MODE_FIELD } =
  await import("../../src/services/membership/content-gate.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The non-member experience (M48 T48.2c).
 *
 * A gate that returns nothing is a broken page, so what a non-member sees is a
 * product decision made per gate. Two things carry the design: the teaser is an
 * ALLOW-LIST rather than a redaction, and the page cache key carries the
 * reader's audience — which is a disclosure control, not a performance one.
 */
describe("the non-member experience (M48 T48.2c)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };

  let memberId: string;
  let typeId: string;
  const BODY = "SECRET-RESTRICTED-BODY";
  const BLURB = "A short public description";

  beforeEach(async () => {
    await resetDatabase();
    await bustEntitlements();
    const categoryId = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    const planId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 12,
        entitlements: ["content.read"],
      })
    ).plan.id;

    // Two fields: one marked teaser-safe, one not.
    const blurb = await prisma.contentFieldDefinition.create({
      data: { key: "blurb", label: "Blurb", type: "TEXT", config: { teaserSafe: true } },
    });
    const body = await prisma.contentFieldDefinition.create({
      data: { key: "body", label: "Body", type: "TEXT", config: {} },
    });
    const type = await prisma.contentType.create({
      data: {
        key: "article",
        name: "Article",
        kind: "COLLECTION",
        isRoutable: true,
        fields: {
          create: [
            { fieldId: blurb.id, sortOrder: 0 },
            { fieldId: body.id, sortOrder: 1 },
          ],
        },
      },
    });
    typeId = type.id;

    memberId = (await prisma.user.create({ data: { email: "m@example.com" } })).id;
    await activate({ userId: memberId, planId, source: "PURCHASED" });
  });

  const makeEntry = (slug: string, mode: string | null) =>
    prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: "Gated piece",
        slug,
        urlEncode: slug,
        status: "PUBLISHED",
        publishedAt: new Date("2026-01-01T00:00:00Z"),
        data: {
          blurb: BLURB,
          body: BODY,
          [ENTRY_ENTITLEMENT_FIELD]: "content.read",
          ...(mode ? { [ENTRY_GATE_MODE_FIELD]: mode } : {}),
        },
      },
    });

  // --- AC2: absent is the default -------------------------------------------

  it("404s a gated entry that asks for no teaser", async () => {
    await makeEntry("no-teaser", null);
    await expect(getPublishedEntry("article", "no-teaser", "en")).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("404s a gated entry whose mode is unrecognised — the safe direction", async () => {
    await makeEntry("odd-mode", "sneak-peek");
    await expect(getPublishedEntry("article", "odd-mode", "en")).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  // --- AC1/AC5: the teaser is an allow-list ---------------------------------

  it("returns ONLY the declared teaser-safe fields", async () => {
    await makeEntry("with-teaser", "teaser");
    const teaser = await getPublishedEntry("article", "with-teaser", "en");

    expect(teaser.fields).toEqual({ blurb: BLURB });
    // Asserted against an entry populated with recognisable restricted content,
    // over the WHOLE serialised response rather than one field — a redaction
    // that missed a derived copy would pass a per-field check.
    expect(JSON.stringify(teaser)).not.toContain(BODY);
  });

  it("keeps a field that is not marked teaser-safe out, even when it is added later", async () => {
    // A NEW field on the same type, unmarked. An allow-list excludes it by
    // default; a redaction would have disclosed it until somebody remembered.
    const extra = await prisma.contentFieldDefinition.create({
      data: { key: "notes", label: "Notes", type: "TEXT", config: {} },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: typeId, fieldId: extra.id, sortOrder: 2 },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: "Later field",
        slug: "later-field",
        urlEncode: "later-field",
        status: "PUBLISHED",
        publishedAt: new Date("2026-01-01T00:00:00Z"),
        data: {
          blurb: BLURB,
          body: BODY,
          notes: "PRIVATE-NOTES",
          [ENTRY_ENTITLEMENT_FIELD]: "content.read",
          [ENTRY_GATE_MODE_FIELD]: "teaser",
        },
      },
    });

    const teaser = await getPublishedEntry("article", "later-field", "en");
    expect(Object.keys(teaser.fields)).toEqual(["blurb"]);
    expect(JSON.stringify(teaser)).not.toContain("PRIVATE-NOTES");
  });

  it("carries no blocks — a block is body, and a teaser is not", async () => {
    await makeEntry("with-teaser-2", "teaser");
    const teaser = await getPublishedEntry("article", "with-teaser-2", "en");
    expect(teaser.blocks).toEqual([]);
  });

  // --- AC3: it says what would unlock it, and nothing else ------------------

  it("names the entitlement that would unlock it, without disclosing content", async () => {
    await makeEntry("with-teaser-3", "teaser");
    const teaser = (await getPublishedEntry("article", "with-teaser-3", "en")) as unknown as {
      gated?: { requires: string | null };
    };
    expect(teaser.gated?.requires).toBe("content.read");
  });

  it("gives a MEMBER the full entry rather than the teaser", async () => {
    await makeEntry("with-teaser-4", "teaser");
    const full = await getPublishedEntry("article", "with-teaser-4", "en", "", "", null, memberId);
    expect(full.fields).toMatchObject({ blurb: BLURB, body: BODY });
    expect((full as unknown as { gated?: unknown }).gated).toBeUndefined();
  });

  // --- AC4: the cache can never serve one reader's page to the other --------

  /**
   * 🔴 A cache-poisoning-class disclosure, and the assertion is on the KEY.
   *
   * A shared page cache plus per-member content is the classic way restricted
   * content reaches the wrong person: without the audience in the key, the
   * first member to load a page fills the cache with THEIR rendering and the
   * next anonymous visitor is handed it.
   */
  it("gives a member and a guest DIFFERENT page cache keys", async () => {
    const memberAudience = audienceFor(
      (await resolveEntitlements(memberId, { organizationId: ROOT_ORGANIZATION_ID })).keys,
    );
    const guestAudience = audienceFor((await resolveEntitlements(null)).keys);

    expect(guestAudience).toBe(PUBLIC_AUDIENCE);
    expect(memberAudience).not.toBe(guestAudience);

    const memberKey = pageKey("article", "with-teaser", "en", memberAudience);
    const guestKey = pageKey("article", "with-teaser", "en", guestAudience);
    expect(memberKey, "a member's page and a guest's must never share a cache entry").not.toBe(
      guestKey,
    );
  });

  it("gives two members of the SAME tier one shared key — the cache stays useful", async () => {
    const second = await prisma.user.create({ data: { email: `s-${Date.now()}@x.com` } });
    const category = await prisma.membershipPlanCategory.findFirstOrThrow();
    const other = (
      await createPlan(actor, {
        key: "gold-annual",
        name: "Gold annual",
        categoryId: category.id,
        volumeType: "TIME",
        termUnit: "YEAR",
        termCount: 1,
        entitlements: ["content.read"],
      })
    ).plan.id;
    await activate({ userId: second.id, planId: other, source: "PURCHASED" });

    const org = { organizationId: ROOT_ORGANIZATION_ID };
    const a = audienceFor((await resolveEntitlements(memberId, org)).keys);
    const b = audienceFor((await resolveEntitlements(second.id, org)).keys);
    // Keyed by what they HOLD, not by who they are — otherwise the cache would
    // be one entry per person and worth nothing.
    expect(a).toBe(b);
  });

  // --- AC6-AC9: a renewal extends from the ORIGINAL end (D48.3) -------------

  it("extends from the original end date, not from the renewal date", async () => {
    const originalEnd = new Date("2026-06-01T00:00:00Z");
    // Renewed on day 10 of grace. The member gains no free days.
    const late = new Date("2026-06-11T00:00:00Z");
    expect(renewalStart(originalEnd, late).startsAt.toISOString()).toBe(originalEnd.toISOString());
    expect(renewalStart(originalEnd, late).restarted).toBe(false);
  });

  it("extends from the original end for an EARLY renewal too", async () => {
    const originalEnd = new Date("2026-06-01T00:00:00Z");
    const early = new Date("2026-05-20T00:00:00Z");
    // An early renewal must not shorten the period either.
    expect(renewalStart(originalEnd, early).startsAt.toISOString()).toBe(originalEnd.toISOString());
  });

  it("treats a lapse past the threshold as a NEW membership", async () => {
    const originalEnd = new Date("2026-06-01T00:00:00Z");
    // Selling somebody a period that is already over is not a renewal.
    const veryLate = new Date("2026-09-01T00:00:00Z");
    const window = renewalStart(originalEnd, veryLate);
    expect(window.restarted).toBe(true);
    expect(window.startsAt.toISOString()).toBe(veryLate.toISOString());
  });

  it("tests BOTH sides of the threshold boundary", async () => {
    const originalEnd = new Date("2026-06-01T00:00:00Z");
    const DAY = 86_400_000;
    const onTheDay = new Date(originalEnd.getTime() + DAY * DEFAULT_LAPSE_THRESHOLD_DAYS);
    const oneDayLater = new Date(onTheDay.getTime() + DAY);

    // An off-by-one here is a customer paying for time they cannot use, so the
    // boundary is asserted on both sides rather than near it. Exactly ON the
    // threshold CONTINUES — the direction that favours the customer.
    expect(renewalStart(originalEnd, onTheDay).restarted).toBe(false);
    expect(renewalStart(originalEnd, onTheDay).startsAt.toISOString()).toBe(
      originalEnd.toISOString(),
    );
    expect(renewalStart(originalEnd, oneDayLater).restarted).toBe(true);
  });

  it("honours a configured threshold rather than the default", async () => {
    const originalEnd = new Date("2026-06-01T00:00:00Z");
    const DAY = 86_400_000;
    const fiveDaysLate = new Date(originalEnd.getTime() + 5 * DAY);
    // With a 3-day threshold, five days late is a restart; with the default 30
    // it would not be.
    expect(renewalStart(originalEnd, fiveDaysLate, 3).restarted).toBe(true);
    expect(renewalStart(originalEnd, fiveDaysLate).restarted).toBe(false);
  });
});
