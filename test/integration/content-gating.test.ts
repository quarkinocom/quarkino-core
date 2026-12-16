import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { activate } = await import("../../src/services/membership/subscription.service.js");
const { getPublishedEntry, listPublishedEntries, getPublishedSingleton } =
  await import("../../src/services/content/content-read.service.js");
const { search } = await import("../../src/services/search/search.service.js");
const { bustEntitlements } = await import("../../src/lib/cache/entitlement-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { sitemapExclusion } = await import("../../src/services/seo/sitemap/exclusion.js");
const { ENTRY_ENTITLEMENT_FIELD, ENTRY_EARLY_ACCESS_FIELD, isVisible, requiredEntitlement } =
  await import("../../src/services/membership/content-gate.js");
const { resolveEntitlements } =
  await import("../../src/services/membership/entitlement.service.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Gates on every read path (M48 T48.2b).
 *
 * The task where the milestone is won or lost, and the reason the assertions
 * are an enumerated SWEEP rather than a spot-check: what leaks is never the
 * path somebody thought about. Search and the sitemap are named explicitly
 * because both are built from a DIFFERENT query than the read path and inherit
 * none of its filtering by accident.
 *
 * `content-gate-coverage.test.ts` is the other half — it asserts that a read
 * path added LATER fails until it composes the predicate. That one is worth
 * more than any assertion here.
 */
describe("gated content is absent from every read path (M48 T48.2b)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };
  const org = { organizationId: ROOT_ORGANIZATION_ID };

  let planId: string;
  let memberId: string;
  let outsiderId: string;
  let typeId: string;
  const MARKER = "SECRET-MEMBERS-ONLY-BODY";

  beforeEach(async () => {
    await resetDatabase();
    await bustEntitlements();
    const categoryId = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    planId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 12,
        entitlements: ["content.read", "content.early_access"],
      })
    ).plan.id;

    const type = await prisma.contentType.create({
      data: {
        key: "article",
        name: "Article",
        kind: "COLLECTION",
        isRoutable: true,
        searchable: true,
      },
    });
    typeId = type.id;

    await prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: "Public piece",
        slug: "public-piece",
        urlEncode: "public-piece",
        status: "PUBLISHED",
        publishedAt: new Date("2026-01-01T00:00:00Z"),
        data: { body: "anyone may read this" },
      },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: "Members piece",
        slug: "members-piece",
        urlEncode: "members-piece",
        status: "PUBLISHED",
        publishedAt: new Date("2026-01-01T00:00:00Z"),
        data: { body: MARKER, [ENTRY_ENTITLEMENT_FIELD]: "content.read" },
      },
    });

    memberId = (await prisma.user.create({ data: { email: "m@example.com" } })).id;
    outsiderId = (await prisma.user.create({ data: { email: "o@example.com" } })).id;
    await activate({ userId: memberId, planId, source: "PURCHASED" });
  });

  // --- AC7: a direct read is a 404, never a 403 ----------------------------

  it("answers 404 for a non-member — never a 403 that confirms it exists", async () => {
    await expect(getPublishedEntry("article", "members-piece", "en")).rejects.toMatchObject({
      statusCode: 404,
    });
    // Byte-identical to a slug that does not exist at all. A 403 would tell an
    // outsider exactly what to go and buy access to.
    await expect(getPublishedEntry("article", "no-such-piece", "en")).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("serves it to a member", async () => {
    const entry = await getPublishedEntry("article", "members-piece", "en", "", "", null, memberId);
    expect(entry.slug).toBe("members-piece");
    expect(JSON.stringify(entry)).toContain(MARKER);
  });

  it("still 404s for a signed-in NON-member", async () => {
    await expect(
      getPublishedEntry("article", "members-piece", "en", "", "", null, outsiderId),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it("gates the by-url address too — one surface, two addresses", async () => {
    const { getPublishedEntryByUrl } =
      await import("../../src/services/content/content-read.service.js");
    await expect(getPublishedEntryByUrl("article", "members-piece", "en")).rejects.toMatchObject({
      statusCode: 404,
    });
    const asMember = await getPublishedEntryByUrl(
      "article",
      "members-piece",
      "en",
      "",
      "",
      null,
      memberId,
    );
    expect(asMember.slug).toBe("members-piece");
  });

  // --- AC1: absent from the LIST, and the total agrees ----------------------

  it("is absent from a public list, and the total does not count it", async () => {
    const guest = await listPublishedEntries("article", {}, "", "", null);
    expect(guest.entries.map((e) => e.slug)).toEqual(["public-piece"]);
    // The total must describe the same set as the page. A total that counted
    // the hidden row would leak its existence and break pagination for a
    // reader who is entitled to plenty.
    expect(guest.total).toBe(1);
    expect(JSON.stringify(guest)).not.toContain(MARKER);

    const member = await listPublishedEntries("article", {}, "", "", memberId);
    expect(member.entries.map((e) => e.slug).sort()).toEqual(["members-piece", "public-piece"]);
    expect(member.total).toBe(2);
  });

  it("is absent from a SINGLETON read", async () => {
    const type = await prisma.contentType.create({
      data: { key: "manifesto", name: "Manifesto", kind: "SINGLETON" },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "The manifesto",
        slug: "manifesto",
        urlEncode: "manifesto",
        status: "PUBLISHED",
        publishedAt: new Date("2026-01-01T00:00:00Z"),
        data: { body: MARKER, [ENTRY_ENTITLEMENT_FIELD]: "content.read" },
      },
    });

    // One entry rather than a list, which is exactly why it is easy to leave
    // out of "every read path".
    await expect(getPublishedSingleton("manifesto")).rejects.toMatchObject({ statusCode: 404 });
    const asMember = await getPublishedSingleton("manifesto", "", "", null, memberId);
    expect(asMember.slug).toBe("manifesto");
  });

  // --- AC2: the two that leak ----------------------------------------------

  it("is absent from SEARCH, and the total does not count it", async () => {
    const guest = await search({ q: "SECRET" });
    expect(guest.results).toEqual([]);
    expect(guest.total).toBe(0);

    const member = await search({ q: "SECRET" }, "", memberId);
    expect(member.results.map((r) => r.slug)).toEqual(["members-piece"]);
    expect(member.total).toBe(1);
  });

  it("is absent from the SITEMAP, for everybody", async () => {
    // A sitemap has no reader — it is generated by a job and served to a
    // crawler — so the only correct answer is the public one.
    const restricted = sitemapExclusion({
      path: "/members-piece",
      published: true,
      entitlementRestricted: true,
    });
    expect(restricted).toEqual({ excluded: true, reason: "entitlement" });

    const open = sitemapExclusion({ path: "/public-piece", published: true });
    expect(open.excluded).toBe(false);
  });

  it("the sitemap contributor MARKS a gated entry as restricted", async () => {
    const { requiredEntitlement: required } =
      await import("../../src/services/membership/content-gate.js");
    const gated = await prisma.entry.findFirstOrThrow({ where: { slug: "members-piece" } });
    const open = await prisma.entry.findFirstOrThrow({ where: { slug: "public-piece" } });
    // The contributor STATES restriction and the predicate decides — this is
    // the value it states.
    expect(required({ data: gated.data })).toBe("content.read");
    expect(required({ data: open.data })).toBeNull();
  });

  // --- AC5: access stops when the subscription ends -------------------------

  it("stops on the next request once the membership expires", async () => {
    const sub = await prisma.subscription.findFirstOrThrow({ where: { userId: memberId } });
    await prisma.subscription.update({ where: { id: sub.id }, data: { status: "EXPIRED" } });
    await bustEntitlements(memberId);

    await expect(
      getPublishedEntry("article", "members-piece", "en", "", "", null, memberId),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  // --- AC4: early access ----------------------------------------------------

  it("hides an entry inside its early-access window from a non-member only", async () => {
    await prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: "Coming soon",
        slug: "coming-soon",
        urlEncode: "coming-soon",
        status: "PUBLISHED",
        publishedAt: new Date("2026-01-01T00:00:00Z"),
        data: { body: "early", [ENTRY_EARLY_ACCESS_FIELD]: "2099-01-01T00:00:00.000Z" },
      },
    });

    await expect(getPublishedEntry("article", "coming-soon", "en")).rejects.toMatchObject({
      statusCode: 404,
    });
    const asMember = await getPublishedEntry(
      "article",
      "coming-soon",
      "en",
      "",
      "",
      null,
      memberId,
    );
    expect(asMember.slug).toBe("coming-soon");
  });

  it("opens an early-access entry to everybody once the window passes", async () => {
    await prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: "Now open",
        slug: "now-open",
        urlEncode: "now-open",
        status: "PUBLISHED",
        publishedAt: new Date("2026-01-01T00:00:00Z"),
        data: { body: "open", [ENTRY_EARLY_ACCESS_FIELD]: "2020-01-01T00:00:00.000Z" },
      },
    });
    const guest = await getPublishedEntry("article", "now-open", "en");
    expect(guest.slug).toBe("now-open");
  });

  // --- AC8/AC9: grace gives REDUCED access (D48.2) --------------------------

  it("keeps content published BEFORE the expiry reachable in grace, and not content after", async () => {
    const sub = await prisma.subscription.findFirstOrThrow({ where: { userId: memberId } });
    const endsAt = new Date("2026-06-01T00:00:00Z");
    await prisma.subscription.update({
      where: { id: sub.id },
      data: {
        // `starts_at` moves too: the check constraint refuses a term that ends
        // before it begins, and the activation above started it today.
        startsAt: new Date("2026-05-01T00:00:00Z"),
        endsAt,
        graceEndsAt: new Date("2026-06-15T00:00:00Z"),
      },
    });
    await bustEntitlements(memberId);

    const inGrace = new Date("2026-06-08T00:00:00Z");
    const entitlements = await resolveEntitlements(memberId, { ...org, at: inGrace });
    expect(entitlements.inGrace).toBe(true);

    // Published in January, before the June expiry: still reachable.
    const before = {
      data: { [ENTRY_ENTITLEMENT_FIELD]: "content.read" },
      publishedAt: new Date("2026-01-01T00:00:00Z"),
    };
    expect(isVisible(before, entitlements, inGrace)).toBe(true);

    // Published in July, after it: not. Enforced from the publication date
    // against the expiry date, with no per-item bookkeeping (AC9).
    const after = {
      data: { [ENTRY_ENTITLEMENT_FIELD]: "content.read" },
      publishedAt: new Date("2026-07-01T00:00:00Z"),
    };
    expect(isVisible(after, entitlements, inGrace)).toBe(false);
  });

  it("does not narrow PUBLIC content during grace", async () => {
    const sub = await prisma.subscription.findFirstOrThrow({ where: { userId: memberId } });
    await prisma.subscription.update({
      where: { id: sub.id },
      data: {
        startsAt: new Date("2026-05-01T00:00:00Z"),
        endsAt: new Date("2026-06-01T00:00:00Z"),
        graceEndsAt: new Date("2026-06-15T00:00:00Z"),
      },
    });
    await bustEntitlements(memberId);
    const inGrace = new Date("2026-06-08T00:00:00Z");
    const entitlements = await resolveEntitlements(memberId, { ...org, at: inGrace });

    // Grace narrows what a MEMBERSHIP reaches. It must not take away content
    // that never needed one — that would be an outage, not a grace period.
    const open = { data: { body: "public" }, publishedAt: new Date("2026-07-01T00:00:00Z") };
    expect(isVisible(open, entitlements, inGrace)).toBe(true);
  });

  // --- the gate is ONE predicate, in two dialects (#1140) -------------------

  it("🔴 reads the gate from the stored column, and both dialects agree about a JSON null", async () => {
    // The two forms disagreed. The ORM readers asked the document —
    // `(data #> ARRAY['requires_entitlement'])::jsonb IS NULL`, true only when
    // the KEY IS ABSENT — while the raw readers asked `data->>…`, which is also
    // true for an explicit `null`. So an entry written `{"requires_entitlement":
    // null}` was public on the search and collection paths and hidden on the
    // list path, and which answer a reader got depended on which branch of one
    // list read their request happened to take.
    await prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: "Explicit null",
        slug: "explicit-null",
        urlEncode: "explicit-null",
        status: "PUBLISHED",
        publishedAt: new Date("2026-01-01T00:00:00Z"),
        data: { body: "DECLAREDNOTHING", [ENTRY_ENTITLEMENT_FIELD]: null },
      },
    });

    // Postgres derives the column from the document, so the two cannot drift.
    const row = await prisma.entry.findFirstOrThrow({
      where: { slug: "explicit-null" },
      select: { requiresEntitlement: true },
    });
    expect(row.requiresEntitlement).toBeNull();

    const listed = await listPublishedEntries("article", { pageSize: 50 });
    expect(listed.entries.map((e) => e.slug)).toContain("explicit-null");
    // …and search, which composes the SQL dialect of the same predicate, says
    // the same. Two paths, one answer.
    const found = await search({ q: "DECLAREDNOTHING" });
    expect(found.results.map((r) => r.slug)).toEqual(["explicit-null"]);
  });

  it("🔴 a page of ten costs what a page of two costs (#1140)", async () => {
    // It did not: every row paid its own reference query, its own asset query
    // and its own content-type lookup, so a page of twenty was ninety queries —
    // 253 ms p95 for the saved search that replays this read.
    for (let i = 0; i < 10; i += 1) {
      await prisma.entry.create({
        data: {
          contentTypeId: typeId,
          title: `Counted ${i}`,
          slug: `counted-${i}`,
          urlEncode: `counted-${i}`,
          status: "PUBLISHED",
          publishedAt: new Date("2026-01-01T00:00:00Z"),
          data: { body: `row ${i}` },
        },
      });
    }

    const count = async (pageSize: number) => {
      const spies = [
        vi.spyOn(prisma.entry, "findMany"),
        vi.spyOn(prisma.asset, "findMany"),
        vi.spyOn(prisma.contentType, "findUnique"),
      ];
      try {
        const listed = await listPublishedEntries("article", { pageSize });
        return { queries: spies.reduce((n, spy) => n + spy.mock.calls.length, 0), listed };
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    };

    const small = await count(2);
    const large = await count(10);
    expect(small.listed.entries).toHaveLength(2);
    expect(large.listed.entries).toHaveLength(10);
    expect(large.queries, "the cost of a page must not follow its length").toBe(small.queries);
  });

  // --- an unknown key fails OPEN, and cannot be satisfied -------------------

  it("treats an undeclared entitlement key as public rather than unreachable", async () => {
    // A typo would otherwise make content permanently invisible with no error
    // anywhere, and an operator could not tell that from a working gate. A plan
    // cannot confer an undeclared key either, so it can never be satisfied by
    // accident.
    expect(requiredEntitlement({ data: { [ENTRY_ENTITLEMENT_FIELD]: "contnet.raed" } })).toBeNull();
  });
});
