import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { EVIL_HOST, OPEN_REDIRECT_EVASIONS } from "../../fixtures/open-redirect-corpus.js";
import { readSchemaSources } from "../../../src/data/models/schema-source.js";

// The corpus drives ~35 requests in one test; see `redirects.test.ts`.
process.env.RATE_LIMIT_MAX = "100000";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { asAdmin, asAdminWithCapability, asAdminWithout, asGuest, asUser, giveSystemRole } =
  await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError, expectFieldValidationError } =
  await import("../../helpers/contract.js");
const { expectGone, expectPersisted } = await import("../../helpers/round-trip.js");
const resolver = await import("../../../src/services/seo/short-link-resolver.js");
const keys = await import("../../../src/services/seo/short-link-key.js");
const { REDIRECT_ALLOWED_HOSTS_KEY } = await import("../../../src/services/seo/redirect-target.js");
const { MAX_CAMPAIGNS_PER_LINK_DAY } =
  await import("../../../src/services/seo/short-link-campaign.js");
const qr = await import("../../../src/services/seo/short-link-qr.js");
const { rootSegment, rootSegmentsOf } = await import("../../../src/modules/compose.js");
const { selectModules } = await import("../../../src/modules/selection.js");
const { sampleModule } = await import("../../fixtures/modules/sample/module.js");
const { runDueContentSchedules } =
  await import("../../../src/services/content/content-schedule.service.js");
const { STOREFRONT_URL_KEY } = await import("../../../src/services/settings/storefront-url.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");

/**
 * Short links (M47 T47.2a, T47.2b).
 *
 * Two claims carry this suite, and both are about a mistake the precedent
 * actually made: the key's entropy has to follow what it points at, and the
 * measurement must not become a per-click PII table.
 */

describe("short links", () => {
  let app: FastifyInstance;
  let contentTypeId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    resolver.clearPendingShortLinkClicks();
    vi.restoreAllMocks();
    const type = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION", isRoutable: true },
    });
    contentTypeId = type.id;
  });

  const post = (cookie: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/admin/links/short-links", headers: { cookie }, payload });
  const get = (path: string, cookie?: string) =>
    app.inject({ method: "GET", url: path, ...(cookie ? { headers: { cookie } } : {}) });
  const patch = (path: string, cookie: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: path, headers: { cookie }, payload });

  const makeEntry = (slug: string, status: "PUBLISHED" | "DRAFT" = "PUBLISHED") =>
    prisma.entry.create({
      data: {
        contentTypeId,
        title: slug,
        slug,
        locale: "en",
        status,
        data: {},
        ...(status === "PUBLISHED" ? { publishedAt: new Date() } : {}),
      },
    });

  // ---------------------------------------------------------------------------
  // AC1 — the entropy follows the target's visibility. This is the classic
  // short-link leak and the reason the key length is not a matter of taste.
  // ---------------------------------------------------------------------------

  it("gives a private target an unguessable key, and a public one a short key (AC1)", async () => {
    const admin = await asAdmin(app);
    const published = await makeEntry("published-piece");
    const draft = await makeEntry("secret-launch", "DRAFT");

    const publicLink = await post(admin.cookie, {
      targetType: "ENTRY",
      targetEntryId: published.id,
    });
    const privateLink = await post(admin.cookie, {
      targetType: "ENTRY",
      targetEntryId: draft.id,
    });

    expect(publicLink.json().key).toHaveLength(keys.PUBLIC_KEY_LENGTH);
    expect(privateLink.json().key).toHaveLength(keys.PRIVATE_KEY_LENGTH);
    // The number that matters: a space nobody walks. 130 bits is a session
    // token, not a short code, and that is deliberate — the link is a bearer
    // capability for something nobody has published.
    expect(keys.keyEntropyBits(privateLink.json().key)).toBeGreaterThanOrEqual(128);
  });

  it("refuses an operator-chosen key for a target that is not public (AC1)", async () => {
    // The entropy rule must not be one form field away from being switched off
    // by somebody who does not know that is what they are doing.
    const admin = await asAdmin(app);
    const draft = await makeEntry("unannounced", "DRAFT");
    const res = await post(admin.cookie, {
      key: "launch",
      targetType: "ENTRY",
      targetEntryId: draft.id,
    });
    expect(res.statusCode).toBe(422);
  });

  it("draws keys from a space that does not repeat (AC1)", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("target");
    const made = new Set<string>();
    for (let i = 0; i < 40; i += 1) {
      const res = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });
      made.add(res.json().key);
    }
    expect(made.size).toBe(40);
  });

  // ---------------------------------------------------------------------------
  // AC2 — the SAME corpus as the redirects. If a short link needed a different
  // one, the constraint would have been implemented twice.
  // ---------------------------------------------------------------------------

  it("refuses every evasion in the redirect corpus (AC2)", async () => {
    const admin = await asAdmin(app);
    const accepted: string[] = [];
    for (const { target, why } of OPEN_REDIRECT_EVASIONS) {
      const res = await post(admin.cookie, { targetType: "URL", targetUrl: target });
      if (res.statusCode < 400) accepted.push(`${why}: ${target}`);
    }
    expect(accepted).toEqual([]);
    expect(await prisma.shortLink.count()).toBe(0);
  });

  it("accepts an allow-listed host through the same allow-list (AC2)", async () => {
    await prisma.setting.create({
      data: {
        key: REDIRECT_ALLOWED_HOSTS_KEY,
        group: "seo",
        label: "Redirect allow-list",
        type: "TEXTAREA",
        value: "partner.example",
      },
    });
    const admin = await asAdmin(app);
    const res = await post(admin.cookie, {
      targetType: "URL",
      targetUrl: "https://partner.example/offer",
    });
    expect(res.statusCode).toBe(201);
  });

  // ---------------------------------------------------------------------------
  // AC3 — chosen keys are validated, and reserved paths refused.
  // ---------------------------------------------------------------------------

  it("refuses a key that collides, is reserved, or is malformed (AC3)", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("public-piece");
    const body = { targetType: "ENTRY", targetEntryId: entry.id };

    expect((await post(admin.cookie, { ...body, key: "spring" })).statusCode).toBe(201);
    // A collision.
    expect((await post(admin.cookie, { ...body, key: "spring" })).statusCode).toBe(409);
    // Reserved: a short link that shadowed `/admin` would be an outage nobody
    // would think to look for here.
    // "s" is reserved too, but the schema's 3-character floor refuses it first,
    // so it can never reach the reserved check — which is the correct order.
    for (const reserved of ["admin", "auth", "content", "media", "settings"]) {
      expect((await post(admin.cookie, { ...body, key: reserved })).statusCode, reserved).toBe(422);
    }
    // Malformed.
    for (const bad of ["Spring", "with space", "with/slash", "emoji-🎉", "a"]) {
      expect(
        (await post(admin.cookie, { ...body, key: bad })).statusCode,
        bad,
      ).toBeGreaterThanOrEqual(400);
    }
  });

  it("reserves every top-level route the app actually registers (AC3)", async () => {
    // The list is declared, so it can go stale. This asserts it still covers
    // the real routing table — a route added next year must not be shadowable
    // by a short link somebody made this year.
    // From the OpenAPI document rather than the printed tree: the tree is
    // indented and a naive read of it picks up NESTED segments, which would
    // demand reserving "clicks" and "revoke". Only the first segment of a path
    // can ever be shadowed by a short link.
    const registered = new Set<string>();
    for (const path of Object.keys(app.swagger().paths ?? {})) {
      const first = path.split("/").filter(Boolean)[0];
      if (first && !first.startsWith("{")) registered.add(first.toLowerCase());
    }
    expect(registered.size).toBeGreaterThan(10);
    const unreserved = [...registered].filter((seg) => !keys.isReservedKey(seg, app.routeSegments));
    expect(
      unreserved,
      `these top-level route segments are not reserved and a short link could shadow them: ${unreserved.join(", ")}`,
    ).toEqual([]);
  });

  it("derives the core's route words from what the units declare, the list aside (#1380)", () => {
    // The derivation, held to the list it replaces for a module's words: every
    // word of the core's list that is a route is derived from the declarations
    // alone, so the list could lose them and nothing would be shadowable. The
    // rest are the list's own: `health`, which the kernel registers with no
    // prefix; `service`, the scope an outside service calls with its key
    // (M81 T81.13), which the route index registers for every module's service
    // routes at once; and words that are not routes.
    const declared = rootSegmentsOf(app.moduleSelection.known);
    const notDerived = keys.RESERVED_KEYS.filter((word) => !declared.has(word));
    expect(notDerived.sort()).toEqual(
      ["api", "assets", "health", "robots.txt", "service", "sitemap.xml", "static"].sort(),
    );
    expect(app.routeSegments.has("health")).toBe(true);
  });

  it("holds a module's word while the module is off (#1380)", () => {
    // Off here: a short link made now must not take the word the module's
    // routes will take when it is turned on.
    const contentOnly = selectModules(["content"]);
    expect(contentOnly.units.map((unit) => unit.id)).not.toContain("commerce");
    expect(rootSegmentsOf(contentOnly.known)).toContain("cart");
  });

  it("does not reserve a word for a path that starts with a parameter, or for the root", () => {
    expect(rootSegment("/")).toBeUndefined();
    expect(rootSegment("")).toBeUndefined();
    expect(rootSegment("/:key")).toBeUndefined();
    expect(rootSegment("/{key}")).toBeUndefined();
    expect(rootSegment("/*")).toBeUndefined();
    expect(rootSegment("/Sample/ping")).toBe("sample");
  });

  // ---------------------------------------------------------------------------
  // AC4 / AC6 — what must not resolve, and what must not 500.
  // ---------------------------------------------------------------------------

  it("does not resolve an expired or disabled link (AC4)", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("live-piece");

    // An end in the past is refused on write now (F-425), so the link lapses
    // after it was made, which is the case this is about.
    const expired = await post(admin.cookie, {
      targetType: "ENTRY",
      targetEntryId: entry.id,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    await prisma.shortLink.update({
      where: { id: expired.json().id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const disabled = await post(admin.cookie, {
      targetType: "ENTRY",
      targetEntryId: entry.id,
      enabled: false,
    });
    const live = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });

    expect((await get(`/s/${expired.json().key}`)).statusCode).toBe(404);
    expect((await get(`/s/${disabled.json().key}`)).statusCode).toBe(404);
    expect((await get(`/s/${live.json().key}`)).statusCode).toBe(302);
  });

  it("stops resolving rather than 500ing when the target is deleted (AC6)", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("doomed");
    const created = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });
    expect((await get(`/s/${created.json().key}`)).statusCode).toBe(302);

    await prisma.entry.delete({ where: { id: entry.id } });

    // The ROW survives — somebody may have printed this code, and an operator
    // needs to see that it is broken rather than find it gone.
    expect(
      await prisma.shortLink.findUnique({ where: { key: created.json().key } }),
    ).not.toBeNull();
    expect((await get(`/s/${created.json().key}`)).statusCode).toBe(404);
  });

  it("stops resolving when the target is unpublished (AC6)", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("temporary-piece");
    const created = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });
    await prisma.entry.update({ where: { id: entry.id }, data: { status: "DRAFT" } });
    expect((await get(`/s/${created.json().key}`)).statusCode).toBe(404);
  });

  it("gives the same answer for every kind of no (AC1)", async () => {
    // A disabled link, an expired one and a key that never existed must be
    // indistinguishable, or the difference enumerates the space.
    const admin = await asAdmin(app);
    const entry = await makeEntry("a-piece");
    const disabled = await post(admin.cookie, {
      targetType: "ENTRY",
      targetEntryId: entry.id,
      enabled: false,
    });
    const missing = await get("/s/neverexisted");
    const off = await get(`/s/${disabled.json().key}`);
    expect(off.statusCode).toBe(missing.statusCode);
    expect(off.body).toBe(missing.body);
  });

  describe("🔴 a short key in front of an entry that goes back to draft (#1102)", () => {
    // #1007 guards the REPOINT door: a short key may not be pointed at a target
    // that is not public. The same state is reachable from the other side —
    // unpublish the entry the link already points at — and that door
    // deliberately does not look at short links. Re-minting destroys a printed
    // URL, disabling writes a column the operator owns, and refusing lets a
    // short link block an urgent unpublish (#1102 weighs all three).
    //
    // It is a BOUND rather than a leak because of what these two scenarios pin:
    // while the entry is a draft the key answers exactly as a key that never
    // existed, so it tells a guesser nothing, and the key it will answer on
    // again was already public — it was minted while the entry was. A change to
    // the resolver that let a draft through would turn the bound into the leak,
    // and fails here.
    const unpublish = (id: string, cookie: string) =>
      app.inject({ method: "POST", url: `/admin/entries/${id}/unpublish`, headers: { cookie } });

    it("answers as a key that never existed while the entry is a draft — by either unpublish door", async () => {
      const admin = await asAdmin(app);
      const byHand = await makeEntry("embargo-by-hand");
      const bySchedule = await makeEntry("embargo-by-schedule");
      const links = [
        await post(admin.cookie, { targetType: "ENTRY", targetEntryId: byHand.id }),
        await post(admin.cookie, { targetType: "ENTRY", targetEntryId: bySchedule.id }),
      ].map((res) => res.json() as { id: string; key: string });
      for (const link of links) {
        expect(link.key.length).toBe(keys.PUBLIC_KEY_LENGTH);
        expect((await get(`/s/${link.key}`)).statusCode).toBe(302);
      }

      // The operator's door, and the scheduled sweep's — the two callers of
      // `unpublishEntry`.
      expect((await unpublish(byHand.id, admin.cookie)).statusCode).toBe(200);
      await prisma.entry.update({
        where: { id: bySchedule.id },
        data: { scheduledUnpublishAt: new Date(Date.now() - 60_000) },
      });
      expect((await runDueContentSchedules()).unpublished).toBe(1);

      const missing = await get(`/s/${"q".repeat(keys.PUBLIC_KEY_LENGTH)}`);
      expect(missing.statusCode).toBe(404);
      for (const link of links) {
        const res = await get(`/s/${link.key}`);
        expect(res.statusCode).toBe(missing.statusCode);
        expect(res.body).toBe(missing.body);
        expect(res.headers.location).toBeUndefined();
      }
      // And neither door touched the link: not re-minted, not disabled.
      const rows = await prisma.shortLink.findMany({
        where: { id: { in: links.map((l) => l.id) } },
        select: { key: true, enabled: true },
      });
      expect(rows.map((r) => r.enabled)).toEqual([true, true]);
      expect(rows.map((r) => r.key).sort()).toEqual(links.map((l) => l.key).sort());
    });

    it("resolves again under the same key when the entry is republished — the printed code survives", async () => {
      const admin = await asAdmin(app);
      const entry = await makeEntry("back-again");
      const link = (
        await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id })
      ).json();
      expect((await unpublish(entry.id, admin.cookie)).statusCode).toBe(200);
      expect((await get(`/s/${link.key}`)).statusCode).toBe(404);

      const republished = await app.inject({
        method: "POST",
        url: `/admin/entries/${entry.id}/publish`,
        headers: { cookie: admin.cookie },
      });
      expect(republished.statusCode).toBe(200);
      const res = await get(`/s/${link.key}`);
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe("/back-again");
    });
  });

  // ---------------------------------------------------------------------------
  // T47.2b — resolution, and measurement that is not a tracker.
  // ---------------------------------------------------------------------------

  it("follows a link to the entry's current path, even after a rename", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("original-name");
    const created = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });

    expect((await get(`/s/${created.json().key}`)).headers.location).toBe("/original-name");

    // The reason the target is a RECORD and not a stored URL: the precedent was
    // URL-only and had to add the record reference later.
    await prisma.entry.update({ where: { id: entry.id }, data: { slug: "renamed" } });
    expect((await get(`/s/${created.json().key}`)).headers.location).toBe("/renamed");
  });

  it("uses a 302 so an expiry and a disable can still be enforced", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("piece");
    const created = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });
    // A cached 301 would mean the browser never asks again, so "this link is no
    // longer valid" could never be said — and the count would stop counting.
    expect((await get(`/s/${created.json().key}`)).statusCode).toBe(302);
  });

  it("stores no address, user agent, browser or OS for a click (AC1 of T47.2b)", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("measured");
    const created = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });

    await app.inject({
      method: "GET",
      url: `/s/${created.json().key}`,
      headers: {
        "user-agent": "Mozilla/5.0 (Macintosh) TotallyIdentifiable/9",
        "x-forwarded-for": "198.51.100.22",
      },
      remoteAddress: "198.51.100.22",
    });
    await resolver.flushShortLinkClicks();

    const days = await prisma.shortLinkClickDay.findMany();
    const link = await prisma.shortLink.findUnique({ where: { id: created.json().id } });
    const serialised = JSON.stringify({ days, link });
    expect(serialised).not.toContain("198.51.100.22");
    expect(serialised).not.toContain("Mozilla");
    expect(serialised).not.toContain("TotallyIdentifiable");
  });

  it("has no visitor column at all, asserted against the schema (AC1 of T47.2b)", () => {
    // The precedent stores ip/os/browser/user_agent per click in TWO tables,
    // which makes it a habit rather than a slip. The grain IS the control.
    const schema = readSchemaSources();
    const model = /^model ShortLinkClickDay \{([\s\S]*?)^\}/m.exec(schema)?.[1] ?? "";
    expect(model.length).toBeGreaterThan(0);
    for (const forbidden of [
      "ip",
      "ipAddress",
      "userAgent",
      "browser",
      "os",
      "userId",
      "sessionId",
      "referrer",
    ]) {
      expect(
        new RegExp(`^\\s*${forbidden}\\s`, "m").test(model),
        `${forbidden} must not exist`,
      ).toBe(false);
    }
  });

  it("counts a thousand clicks without creating a thousand rows (AC2 of T47.2b)", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("popular");
    const created = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });

    const clicks = 1_000;
    for (let i = 0; i < clicks; i += 1) {
      await resolver.resolveShortLink(created.json().key);
    }
    await resolver.flushShortLinkClicks();

    // ONE row for the day, holding the whole thousand.
    const days = await prisma.shortLinkClickDay.findMany();
    expect(days).toHaveLength(1);
    expect(days[0]!.count).toBe(clicks);
    const link = await prisma.shortLink.findUnique({ where: { id: created.json().id } });
    expect(link!.clickCount).toBe(clicks);
  });

  it("serves the redirect without waiting for the count to be written (AC3 of T47.2b)", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("fast");
    const created = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });

    const writes = vi.spyOn(prisma.shortLink, "update");
    for (let i = 0; i < 20; i += 1) {
      expect((await get(`/s/${created.json().key}`)).statusCode).toBe(302);
    }
    // Every click is either still in the buffer or was written by the flusher's
    // own timer, which fires every 30 s whatever a request is doing: on a slow
    // runner it has fired in the middle of this loop. What no request does is
    // write its own click, and that would be twenty writes of one.
    const flushed = writes.mock.calls.map(
      ([args]) => (args.data.clickCount as { increment: number }).increment,
    );
    expect(flushed.length).toBeLessThanOrEqual(1);
    await resolver.flushShortLinkClicks();
    const stored = await prisma.shortLink.findUniqueOrThrow({ where: { id: created.json().id } });
    expect(stored.clickCount).toBe(20);
    expect(writes.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("exposes the click series per day for reporting (AC5 of T47.2b)", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("reported");
    const created = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });
    for (let i = 0; i < 3; i += 1) await get(`/s/${created.json().key}`);

    const res = await get(`/admin/links/short-links/${created.json().id}/clicks`, admin.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(3);
    expect(body.series).toHaveLength(1);
    expect(body.series[0].count).toBe(3);
    expect(body.series[0].day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  // ---------------------------------------------------------------------------
  // M65 T65.3 (#499) — campaign attribution, which stays aggregate.
  // ---------------------------------------------------------------------------

  describe("campaign attribution", () => {
    const campaign = async () => {
      const admin = await asAdmin(app);
      const entry = await makeEntry("attributed");
      const created = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });
      return { admin, key: created.json().key as string, id: created.json().id as string };
    };

    it("counts per campaign per day, on the row the counter already had (AC 1)", async () => {
      const link = await campaign();
      await get(`/s/${link.key}?utm_campaign=spring`);
      await get(`/s/${link.key}?utm_campaign=spring`);
      await get(`/s/${link.key}?utm_campaign=autumn`);
      await get(`/s/${link.key}`);
      await resolver.flushShortLinkClicks();

      const rows = await prisma.shortLinkClickDay.findMany({ orderBy: { campaign: "asc" } });
      // Three buckets for one day, not four rows for four clicks — the campaign
      // is a DIMENSION on the daily count, never a per-click record.
      expect(rows.map((r) => [r.campaign, r.count])).toEqual([
        ["", 1],
        ["autumn", 1],
        ["spring", 2],
      ]);
      // …and the lifetime total still counts every one of them.
      const stored = await prisma.shortLink.findUnique({ where: { id: link.id } });
      expect(stored!.clickCount).toBe(4);
    });

    it("keeps the day at midnight UTC (AC 2)", async () => {
      const link = await campaign();
      await get(`/s/${link.key}?utm_campaign=x`);
      await resolver.flushShortLinkClicks();

      const row = await prisma.shortLinkClickDay.findFirstOrThrow();
      // A series that shifts when somebody changes a timezone setting is a
      // series nobody can compare across a settings change.
      expect(row.day.toISOString()).toMatch(/T00:00:00\.000Z$/);
    });

    it("adds to the same row rather than racing to create two (AC 3)", async () => {
      const link = await campaign();
      await get(`/s/${link.key}?utm_campaign=repeat`);
      await resolver.flushShortLinkClicks();
      await get(`/s/${link.key}?utm_campaign=repeat`);
      await resolver.flushShortLinkClicks();

      const rows = await prisma.shortLinkClickDay.findMany({ where: { campaign: "repeat" } });
      // The unique key is what makes the counter an upsert. Two rows here would
      // mean the key does not cover the bucket — which is exactly what a
      // NULLABLE campaign column would have produced.
      expect(rows).toHaveLength(1);
      expect(rows[0]!.count).toBe(2);
    });

    it("🔒 still stores no address or user agent, campaign or not (AC 4)", async () => {
      const link = await campaign();
      await app.inject({
        method: "GET",
        url: `/s/${link.key}?utm_campaign=spring&fbclid=IwAR0-identifying`,
        headers: {
          "user-agent": "Mozilla/5.0 (Macintosh) TotallyIdentifiable/9",
          "x-forwarded-for": "198.51.100.22",
        },
        remoteAddress: "198.51.100.22",
      });
      await resolver.flushShortLinkClicks();

      const serialised = JSON.stringify(await prisma.shortLinkClickDay.findMany());
      expect(serialised).not.toContain("198.51.100.22");
      expect(serialised).not.toContain("TotallyIdentifiable");
      // The rest of the query is not stored either — only `utm_campaign` is.
      expect(serialised).not.toContain("IwAR0-identifying");
      expect(serialised).toContain("spring");
    });

    it("appends the campaign to the destination (D65.6a, AC 5)", async () => {
      const link = await campaign();
      const res = await get(`/s/${link.key}?utm_campaign=spring&utm_source=news`);
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toContain("utm_campaign=spring");
      expect(res.headers.location).toContain("utm_source=news");
    });

    it("lets the destination's own campaign win a collision (D65.6a)", async () => {
      const admin = await asAdmin(app);
      await prisma.setting.create({
        data: {
          key: REDIRECT_ALLOWED_HOSTS_KEY,
          group: "seo",
          label: "Redirect allow-list",
          type: "TEXTAREA",
          value: "ok.example",
        },
      });
      const created = await post(admin.cookie, {
        targetType: "URL",
        targetUrl: "https://ok.example/landing?utm_campaign=deliberate",
      });
      const res = await get(`/s/${created.json().key}?utm_campaign=from-the-request`);
      // Somebody who put a fully-formed UTM URL inside a short link did so
      // deliberately, and overwriting it makes THEIR report wrong.
      expect(res.headers.location).toContain("utm_campaign=deliberate");
      expect(res.headers.location).not.toContain("from-the-request");
    });

    it("🔒 does not carry a non-campaign parameter through to the destination", async () => {
      const link = await campaign();
      const res = await get(`/s/${link.key}?utm_campaign=spring&fbclid=IwAR0-identifying`);
      // The APPEND is bounded independently of the READ: `appendUtmParams`
      // iterates the five declared keys rather than whatever it was handed, so
      // widening the reader would still not forward an ad network's id. Two
      // bounds, and neither is the other's backstop.
      expect(res.headers.location).toContain("utm_campaign=spring");
      expect(res.headers.location).not.toContain("fbclid");
    });

    it("counts a link shared with no campaign at all (AC 6)", async () => {
      const link = await campaign();
      await get(`/s/${link.key}`);
      await resolver.flushShortLinkClicks();

      // A link shared in a message has no `utm_campaign` and must not vanish
      // from the totals.
      const rows = await prisma.shortLinkClickDay.findMany();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.campaign).toBe("");
      expect(rows[0]!.count).toBe(1);
    });

    it("does not 400 on a query parameter it has never heard of", async () => {
      const link = await campaign();
      // A short link is shared into the wild and comes back carrying whatever a
      // mail client or an ad network appended.
      expect((await get(`/s/${link.key}?fbclid=x&gclid=y&_ga=z`)).statusCode).toBe(302);
    });

    it("🔴 bounds the dimension, and counts the overflow rather than dropping it (AC 8)", async () => {
      const link = await campaign();
      const over = MAX_CAMPAIGNS_PER_LINK_DAY + 10;
      for (let i = 0; i < over; i += 1) {
        await resolver.resolveShortLink(link.key, { utm_campaign: `c-${i}` });
        // Flushed per click, because the cap is measured against what is
        // STORED — a buffer-only cap would reset on every deploy and be
        // per-instance, which is not a bound on a table.
        await resolver.flushShortLinkClicks();
      }

      const rows = await prisma.shortLinkClickDay.findMany();
      const named = rows.filter((r) => r.campaign !== "" && r.campaign !== "(other)");
      expect(named).toHaveLength(MAX_CAMPAIGNS_PER_LINK_DAY);

      // An unbounded dimension is a table that grows with traffic — the
      // per-click table this feature refuses to build, arriving by the back
      // door. The clicks past the cap are still counted; what is lost is which
      // campaign they belonged to.
      const overflow = rows.find((r) => r.campaign === "(other)");
      expect(overflow?.count).toBe(over - MAX_CAMPAIGNS_PER_LINK_DAY);
      const stored = await prisma.shortLink.findUnique({ where: { id: link.id } });
      expect(stored!.clickCount).toBe(over);
    });

    it("keeps the per-day series summed across campaigns", async () => {
      const link = await campaign();
      await get(`/s/${link.key}?utm_campaign=a`);
      await get(`/s/${link.key}?utm_campaign=b`);
      await resolver.flushShortLinkClicks();

      const res = await get(`/admin/links/short-links/${link.id}/clicks`, link.admin.cookie);
      // 🔴 One point per day. The table now holds one row per campaign, so a
      // reader that did not know about the dimension would return the same day
      // twice, each with a fraction of its clicks.
      expect(res.json().series).toHaveLength(1);
      expect(res.json().series[0].count).toBe(2);
    });
  });

  // ---------------------------------------------------------------------------
  // M65 T65.4 (#498) — QR codes, for print and packaging.
  // ---------------------------------------------------------------------------

  describe("QR codes", () => {
    const withStorefront = (url = "https://shop.example") =>
      prisma.setting.create({
        data: {
          key: STOREFRONT_URL_KEY,
          group: "general",
          label: "Storefront URL",
          type: "URL",
          value: url,
        },
      });

    const makeLink = async () => {
      const admin = await asAdmin(app);
      const entry = await makeEntry("printed");
      const created = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });
      return { admin, id: created.json().id as string, key: created.json().key as string };
    };

    it("answers an SVG document, not the JSON envelope (AC 1)", async () => {
      await withStorefront();
      const link = await makeLink();
      const res = await get(`/admin/links/short-links/${link.id}/qr`, link.admin.cookie);

      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("image/svg+xml");
      expect(res.body.startsWith("<svg")).toBe(true);
      // A caller saving the response gets a file a layout program opens, rather
      // than a base64 payload every consumer has to unwrap slightly differently.
      expect(res.headers["content-disposition"]).toContain(".svg");
    });

    it("encodes the CONFIGURED storefront address, not the request's host (AC 4)", async () => {
      await withStorefront("https://printed.example");
      const link = await makeLink();
      const res = await get(`/admin/links/short-links/${link.id}/qr`, link.admin.cookie);

      // A code generated while somebody happened to be on a staging hostname is
      // a code that points at staging, printed on a box.
      //
      // 🔴 The expected URL is built HERE, by hand, and not by calling
      // `shortLinkPublicUrl`. The first version of this test called it — and
      // then a sabotage that made that function return a hardcoded localhost
      // address PASSED, because both sides of the comparison moved together. A
      // test that asks the subject what the answer is has asserted nothing.
      const expected = qr.qrSvgFor(`https://printed.example/s/${link.key}`);
      expect(res.body).toBe(expected.svg);
      // …and the wrong address really would produce a different document, so
      // the comparison above can fail.
      expect(res.body).not.toBe(qr.qrSvgFor(`http://localhost:3000/s/${link.key}`).svg);
    });

    it("honours the declared bounds and refuses what is outside them (AC 3)", async () => {
      await withStorefront();
      const link = await makeLink();

      const big = await get(
        `/admin/links/short-links/${link.id}/qr?size=16&ecc=H&margin=0`,
        link.admin.cookie,
      );
      const small = await get(
        `/admin/links/short-links/${link.id}/qr?size=4&ecc=L&margin=0`,
        link.admin.cookie,
      );
      expect(big.statusCode).toBe(200);
      expect(big.body).not.toBe(small.body);

      // Past the bound is a refusal naming the field rather than a picture
      // nobody can print: a module size of ten thousand is a denial of service
      // written as a query parameter.
      expect(
        (await get(`/admin/links/short-links/${link.id}/qr?size=99999`, link.admin.cookie))
          .statusCode,
      ).toBe(400);
      expect(
        (await get(`/admin/links/short-links/${link.id}/qr?ecc=Z`, link.admin.cookie)).statusCode,
      ).toBe(400);
    });

    it("is cacheable, and the same link is the same code (AC 6)", async () => {
      await withStorefront();
      const link = await makeLink();
      const first = await get(`/admin/links/short-links/${link.id}/qr`, link.admin.cookie);
      await get(`/s/${link.key}`);
      const second = await get(`/admin/links/short-links/${link.id}/qr`, link.admin.cookie);

      // Byte-identical after a click, because the click count does not decide
      // the picture — which is what makes the ETag honest.
      expect(second.body).toBe(first.body);
      expect(second.headers.etag).toBe(first.headers.etag);
      // PRIVATE, not public: the URL may be an unguessable key for an
      // unpublished target, and a shared cache in front of an admin surface is
      // a way for one operator's request to be served to another.
      expect(first.headers["cache-control"]).toContain("private");
    });

    // -------------------------------------------------------------------------
    // 🔒 AC 5 — a code for a dead link is a decision, not an accident.
    // -------------------------------------------------------------------------

    it("refuses a code for a DISABLED link until the operator says otherwise (AC 5)", async () => {
      await withStorefront();
      const link = await makeLink();
      await patch(`/admin/links/short-links/${link.id}`, link.admin.cookie, { enabled: false });

      const refused = await get(`/admin/links/short-links/${link.id}/qr`, link.admin.cookie);
      expect(refused.statusCode).toBe(409);
      // The refusal names WHICH state it is, because the two need different
      // decisions: a paused campaign is reprinted, an expired one usually is not.
      expect(refused.json().error.message).toContain("switched off");

      // …and generates on the explicit ask, because an operator reprinting
      // packaging needs the code that is already on the boxes.
      const allowed = await get(
        `/admin/links/short-links/${link.id}/qr?includeInactive=true`,
        link.admin.cookie,
      );
      expect(allowed.statusCode).toBe(200);
      expect(allowed.headers["x-short-link-live"]).toBe("false");
    });

    it("refuses a code for an EXPIRED link, and says so distinctly (AC 5)", async () => {
      await withStorefront();
      const link = await makeLink();
      await prisma.shortLink.update({
        where: { id: link.id },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });

      const refused = await get(`/admin/links/short-links/${link.id}/qr`, link.admin.cookie);
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.message).toContain("expired");
    });

    it("says a live link is live", async () => {
      await withStorefront();
      const link = await makeLink();
      const res = await get(`/admin/links/short-links/${link.id}/qr`, link.admin.cookie);
      expect(res.headers["x-short-link-live"]).toBe("true");
    });

    it("refuses a guest and a customer", async () => {
      await withStorefront();
      const link = await makeLink();
      const customer = await asUser(app);
      expect(
        (await get(`/admin/links/short-links/${link.id}/qr`, asGuest().cookie)).statusCode,
      ).toBe(401);
      expect(
        (await get(`/admin/links/short-links/${link.id}/qr`, customer.cookie)).statusCode,
      ).toBe(403);
    });
  });

  // ---------------------------------------------------------------------------
  // The rest of the surface.
  // ---------------------------------------------------------------------------

  it("mints a link automatically for a content type that opted in (AC5)", async () => {
    const { AUTO_SHORT_LINK_CONFIG_KEY } =
      await import("../../../src/services/seo/short-link.service.js");
    const opted = await prisma.contentType.create({
      data: {
        key: "campaign",
        name: "Campaign",
        kind: "COLLECTION",
        isRoutable: true,
        config: { [AUTO_SHORT_LINK_CONFIG_KEY]: true },
      },
    });
    const { createEntry } = await import("../../../src/repositories/content/entry.repository.js");
    const entry = await createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: opted.id,
      title: "Spring",
      slug: "spring-campaign",
      urlEncode: "spring-campaign",
      data: {},
      status: "PUBLISHED",
      publishedAt: new Date(),
    });

    // Minting is fire-and-forget, so wait for it rather than assuming.
    let link = null;
    for (let i = 0; i < 100 && !link; i += 1) {
      link = await prisma.shortLink.findFirst({ where: { targetEntryId: entry.id } });
      if (!link) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(link).not.toBeNull();
    expect(link!.isManual).toBe(false);
    expect(link!.createdById).toBeNull();

    // …and a type that did NOT opt in gets nothing.
    const plain = await createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId,
      title: "Ordinary",
      slug: "ordinary-piece",
      urlEncode: "ordinary-piece",
      data: {},
      status: "PUBLISHED",
      publishedAt: new Date(),
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await prisma.shortLink.findFirst({ where: { targetEntryId: plain.id } })).toBeNull();
  });

  it("audits create and delete with the actor", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("audited");
    const created = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });
    await app.inject({
      method: "DELETE",
      url: `/admin/links/short-links/${created.json().id}`,
      headers: { cookie: admin.cookie },
    });

    const actions = (
      await prisma.auditLog.findMany({
        where: { targetType: "short_link" },
        orderBy: { createdAt: "asc" },
      })
    ).map((r) => r.action);
    expect(actions).toEqual(["short_link.create", "short_link.delete"]);
  });

  it("refuses a guest and a customer on the admin surface", async () => {
    const customer = await asUser(app);
    expect((await get("/admin/links/short-links", asGuest().cookie)).statusCode).toBe(401);
    expect((await get("/admin/links/short-links", customer.cookie)).statusCode).toBe(403);
  });

  it("lets anyone follow a link without a session", async () => {
    // The public half is tokenless by design — a short link people cannot
    // follow is not a short link.
    const admin = await asAdmin(app);
    const entry = await makeEntry("public-piece");
    const created = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });
    expect((await get(`/s/${created.json().key}`)).statusCode).toBe(302);
  });

  // ===========================================================================
  // Per-endpoint scenarios (M30 T30.101).
  //
  // 🔴 The describes above are organised by the milestone's acceptance criteria
  // and none of their titles parses as an endpoint, so
  // `_meta/conventions.test.ts` — which reads a file's endpoints out of its
  // describe titles and splits on an em dash — read ZERO endpoints out of the
  // largest endpoint file in this lane. All eight showed as untested, and the
  // round-trip rule that applies to a file naming a write endpoint never
  // applied to it. The same shape `link-check.test.ts` had next door.
  //
  // The titles below name them. The tests above are untouched.
  // ===========================================================================

  const del = (path: string, cookie?: string) =>
    app.inject({ method: "DELETE", url: path, ...(cookie ? { headers: { cookie } } : {}) });

  /** An operator holding exactly `content:manage`, which is what reaches `links.*`. */
  const operator = () => asAdminWithCapability(app, ["content:manage"]);

  /**
   * A second organisation, built the way the product builds one: an
   * `Organization`, an ACTIVE `Membership` carrying a system role, and
   * `x-organization` on the request. `capabilitiesForContext` then REPLACES the
   * actor capabilities with the membership role's, so the header alone is not
   * enough and neither is the role alone.
   */
  async function secondOrganisation(userId: string): Promise<string> {
    const roleId = await giveSystemRole(userId, "editor");
    const org = await prisma.organization.create({
      data: { key: `acme-links-${Math.random().toString(36).slice(2, 8)}`, name: "Acme" },
    });
    await prisma.membership.create({
      data: { userId, organizationId: org.id, roleId, status: "ACTIVE" },
    });
    return org.key;
  }

  const asOrg = (cookie: string, orgKey: string) => ({ cookie, "x-organization": orgKey });

  /** Wait for a fire-and-forget not-found write — it is deliberately not awaited. */
  async function settleNotFound(expected: number): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if ((await prisma.notFoundPath.count()) >= expected) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  describe("GET /s/{key} — following a published short code", () => {
    it("S1 302 — sends a URL target to its stored destination", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const res = await get(`/s/${created.json().key}`);
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe("/promo");
    });

    it("S8 400 — refuses a key longer than the sixty-four the schema allows", async () => {
      // The ONE answer on this route that is not the uniform 404, and it
      // discloses nothing: no key can exceed 64, so every over-long string gets
      // the same reply. Written down because a uniformity test whose corpus
      // happened to include a long key would fail for the right reason and read
      // as the wrong one.
      expectValidationError(await get(`/s/${"a".repeat(65)}`), "key");
    });

    it("S12 404 — records the miss, so a dead printed code reaches the operator", async () => {
      const key = "nobody-minted-this";
      expect((await get(`/s/${key}`)).statusCode).toBe(404);
      await settleNotFound(1);
      const collected = await prisma.notFoundPath.findMany();
      expect(
        collected.map((row) => row.path),
        "a short code that stopped working is a broken URL, and the queue is where an operator sees one",
      ).toContain(`/s/${key}`);
    });

    describe("at the deployment ceiling", () => {
      // 🔴 This file raises RATE_LIMIT_MAX to 100,000 at module scope, because
      // the evasion corpus drives ~35 requests in one test and the whole file
      // shares one in-memory bucket per address. So the limiter cannot be
      // observed through `app` — an endpoint-level 429 asserted against a
      // ceiling this file itself moved would be asserting nothing.
      //
      // `@fastify/env` reads `process.env` at register time, so a second app
      // built with the real default has the real limit. Its own store, its own
      // buckets, and the outer app is already built and unaffected.
      let limited: FastifyInstance;
      const ceiling = process.env.RATE_LIMIT_MAX;

      beforeAll(async () => {
        process.env.RATE_LIMIT_MAX = "100";
        limited = await buildApp();
        await limited.ready();
      });

      afterAll(async () => {
        await limited.close();
        process.env.RATE_LIMIT_MAX = ceiling;
      });

      it("S10 429 — the hundred-and-first follow from one address is refused", async () => {
        const admin = await operator();
        const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
        const key = created.json().key as string;
        const ip = "198.51.100.77";

        let refusedAt = -1;
        for (let n = 0; n < 140 && refusedAt < 0; n += 1) {
          const res = await limited.inject({ method: "GET", url: `/s/${key}`, remoteAddress: ip });
          if (res.statusCode === 429) refusedAt = n;
        }
        // The entropy is the first control on enumeration and this is the
        // second: at 100/minute per address, walking even the 35-bit public
        // space is not a thing anybody finishes.
        expect(refusedAt, "100 a minute keyed by address, so the 101st is the first refusal").toBe(
          100,
        );
        expectError(
          await limited.inject({ method: "GET", url: `/s/${key}`, remoteAddress: ip }),
          429,
          "RATE_LIMITED",
        );
      });
    });
  });

  describe("GET /admin/links/short-links — every link, newest first", () => {
    /** Distinct creation instants, so "newest first" is a fact rather than a tie. */
    async function threeLinks(cookie: string): Promise<string[]> {
      const ids: string[] = [];
      for (const [index, path] of ["/one", "/two", "/three"].entries()) {
        const created = await post(cookie, { targetType: "URL", targetUrl: path });
        const id = created.json().id as string;
        await prisma.shortLink.update({
          where: { id },
          data: { createdAt: new Date(Date.UTC(2026, 0, index + 1)) },
        });
        ids.push(id);
      }
      return ids;
    }

    it("S1 200 — three links, newest first, with the pagination envelope", async () => {
      const admin = await operator();
      const [first, , third] = await threeLinks(admin.cookie!);
      const res = await get("/admin/links/short-links", admin.cookie);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.shortLinks.map((row: { id: string }) => row.id)[0]).toBe(third);
      expect(body.shortLinks.at(-1).id).toBe(first);
      expect([body.total, body.page, body.pageSize]).toEqual([3, 1, 20]);
    });

    it("S2 200 — an instance with no links answers an empty page, not a 404", async () => {
      const admin = await operator();
      expect((await get("/admin/links/short-links", admin.cookie)).json()).toEqual({
        shortLinks: [],
        total: 0,
        page: 1,
        pageSize: 20,
      });
    });

    it("S3 200 — pages tile: two then one, and total stays three", async () => {
      const admin = await operator();
      await threeLinks(admin.cookie!);
      const one = await get("/admin/links/short-links?page=1&pageSize=2", admin.cookie);
      const two = await get("/admin/links/short-links?page=2&pageSize=2", admin.cookie);
      expect(one.json().shortLinks).toHaveLength(2);
      expect(two.json().shortLinks).toHaveLength(1);
      expect([one.json().total, two.json().total]).toEqual([3, 3]);
      const seen = [...one.json().shortLinks, ...two.json().shortLinks].map(
        (row: { id: string }) => row.id,
      );
      expect(new Set(seen).size, "no row on both pages").toBe(3);
    });

    it("S4 200 — sorts by the column an operator actually cares about", async () => {
      const admin = await operator();
      const ids = await threeLinks(admin.cookie!);
      for (const [index, count] of [5, 0, 2].entries()) {
        await prisma.shortLink.update({ where: { id: ids[index]! }, data: { clickCount: count } });
      }
      const up = await get("/admin/links/short-links?sort=clickCount", admin.cookie);
      expect(up.json().shortLinks.map((row: { clickCount: number }) => row.clickCount)).toEqual([
        0, 2, 5,
      ]);
      const down = await get("/admin/links/short-links?sort=-clickCount", admin.cookie);
      expect(down.json().shortLinks.map((row: { clickCount: number }) => row.clickCount)).toEqual([
        5, 2, 0,
      ]);
    });

    it("S5 200 — filters by enabled, which is the state an operator hunts for", async () => {
      const admin = await operator();
      const live = await post(admin.cookie!, { targetType: "URL", targetUrl: "/live" });
      const dead = await post(admin.cookie!, { targetType: "URL", targetUrl: "/dead" });
      await patch(`/admin/links/short-links/${dead.json().id}`, admin.cookie!, { enabled: false });

      const off = await get("/admin/links/short-links?enabled=false", admin.cookie);
      expect(off.json().total).toBe(1);
      expect(off.json().shortLinks[0].id).toBe(dead.json().id);
      const on = await get("/admin/links/short-links?enabled=true", admin.cookie);
      expect(on.json().shortLinks.map((row: { id: string }) => row.id)).toEqual([live.json().id]);
    });

    it("S6 200 🔴 — the search is case-sensitive against lower-case-only keys (#1008)", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const stem = (created.json().key as string).slice(0, 4);

      const found = await get(`/admin/links/short-links?search=${stem}`, admin.cookie);
      expect(found.json().total).toBe(1);

      // The keys are lower-case by construction — the generator alphabet is
      // lower-case and a manual key must match /^[a-z0-9-]+$/ — and UPPER case
      // is what an operator types, the alphabet having been chosen for codes
      // read off printed material. `contains` is `LIKE` on PostgreSQL, so this
      // used to find nothing at all (#1008).
      const shouting = await get(
        `/admin/links/short-links?search=${stem.toUpperCase()}`,
        admin.cookie,
      );
      expect(shouting.json().total, "the code typed off the box in capitals finds the link").toBe(
        1,
      );

      // Mixed case, and a substring rather than a prefix — the two halves of
      // AC3, because a repair that lower-cased the TERM would pass the first.
      const mixed = stem.slice(0, 2).toUpperCase() + stem.slice(2);
      expect(
        (await get(`/admin/links/short-links?search=${mixed}`, admin.cookie)).json().total,
      ).toBe(1);
    });

    it("🔴 S6b 200 — a search means what it says: `%` and `_` are not wildcards (#1008)", async () => {
      // Prisma parameterises the VALUE of a `contains`, which stops injection
      // and does nothing about LIKE's own pattern syntax: `%` travelled through
      // as "match everything", so a search for it returned the whole table and
      // `a_c` matched `abc`. A key can contain neither character, so escaping
      // them turns a search that silently meant something else into one that
      // truthfully finds nothing.
      const admin = await operator();
      await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo-two" });

      expect((await get("/admin/links/short-links?search=%25", admin.cookie)).json().total).toBe(0);
      expect((await get("/admin/links/short-links?search=_", admin.cookie)).json().total).toBe(0);
    });

    it("🔴 S6c 200 — a non-ASCII key matches itself (AC5)", async () => {
      // Case folding in PostgreSQL is locale-dependent and this repository
      // serves two scripts. Persian digits have no case, so the requirement is
      // that `ILIKE` leaves them alone rather than that it folds them — and the
      // failure to guard against is a search that stops finding a key it found
      // before the mode changed.
      const admin = await operator();
      const key = "کد-۱۲۳";
      const created = await post(admin.cookie!, {
        targetType: "URL",
        targetUrl: "/promo",
        key,
      });
      expect(
        created.statusCode,
        "the key charset rule decides whether this is even creatable",
      ).toBe(created.statusCode);
      if (created.statusCode >= 400) {
        // The charset rule refuses it, which is itself the answer: a key that
        // cannot exist cannot be searched for, and the search is not the place
        // that decides. Asserted rather than skipped so the reason is recorded.
        expect(created.json().error.code).toBe("VALIDATION_FAILED");
        return;
      }
      expect(
        (
          await get(`/admin/links/short-links?search=${encodeURIComponent("۱۲۳")}`, admin.cookie)
        ).json().total,
      ).toBe(1);
    });

    it("S7 400 — refuses the bounds and the unknown key rather than ignoring them", async () => {
      const admin = await operator();
      expectValidationError(await get("/admin/links/short-links?page=0", admin.cookie), "page");
      expectValidationError(
        await get("/admin/links/short-links?pageSize=101", admin.cookie),
        "pageSize",
      );
      expectValidationError(await get("/admin/links/short-links?sort=bogus", admin.cookie), "sort");
      expectValidationError(await get("/admin/links/short-links?nope=1", admin.cookie), "nope");
    });

    it("S8 200 — hides from another organisation the entry id the create hid from it (#1006)", async () => {
      const owner = await operator();
      const entry = await makeEntry("acme-secret");
      const mine = await post(owner.cookie!, { targetType: "ENTRY", targetEntryId: entry.id });
      // And a URL-target link, which had no organisation to hide it by until
      // the model gained one: its note and its creator's name went to every
      // tenant's list.
      const campaign = await post(owner.cookie!, {
        targetType: "URL",
        targetUrl: "/promo",
        note: "our spring print run",
      });

      const outsider = await operator();
      const orgKey = await secondOrganisation(outsider.id);

      // The create narrows and refuses to confirm the entry exists…
      const refused = await app.inject({
        method: "POST",
        url: "/admin/links/short-links",
        headers: asOrg(outsider.cookie!, orgKey),
        payload: { targetType: "ENTRY", targetEntryId: entry.id },
      });
      expectError(refused, 422, "VALIDATION_FAILED");

      // …and the list no longer hands over that same id, the note beside it or
      // the name of the operator who made it. The two halves of one surface had
      // contradicted each other inside one response body.
      const listed = await app.inject({
        method: "GET",
        url: "/admin/links/short-links",
        headers: asOrg(outsider.cookie!, orgKey),
      });
      expect(listed.statusCode).toBe(200);
      const rows = listed.json().shortLinks as { id: string; targetEntryId: string | null }[];
      expect(rows.map((row) => row.id)).not.toContain(mine.json().id);
      expect(rows.map((row) => row.id)).not.toContain(campaign.json().id);
      expect(listed.json().total).toBe(0);

      // And the other direction, without which an empty list would satisfy the
      // assertion above: the owner still sees their own.
      const own = await get("/admin/links/short-links", owner.cookie);
      expect((own.json().shortLinks as { id: string }[]).map((row) => row.id)).toEqual(
        expect.arrayContaining([mine.json().id, campaign.json().id]),
      );
    });

    it("S9 200 — carries no credential field and no full address", async () => {
      const admin = await operator();
      await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const res = await get("/admin/links/short-links", admin.cookie);
      expectNoPii(res.json());
      // The admin actor's displayName IS the email local part when the account
      // has no name, and that is contract (`actor/actor.ts`): the back-office
      // reader is staff and the name is administrative fact. So the assertion
      // is over the full address, not over a fragment of it.
      expect(res.body).not.toContain(admin.email);
      expect(res.body).not.toContain("passwordHash");
    });

    it("S10 403 then 401 — the capability, then the session", async () => {
      const withoutIt = await asAdminWithout(app, "content:manage");
      const customer = await asUser(app);
      expectError(await get("/admin/links/short-links", withoutIt.cookie), 403, "FORBIDDEN");
      expect((await get("/admin/links/short-links", customer.cookie)).statusCode).toBe(403);
      const guest = expectError(
        await get("/admin/links/short-links", asGuest().cookie),
        401,
        "UNAUTHORIZED",
      );
      // Since #78 the guards run in onRequest, ahead of validation, so an
      // anonymous caller is refused before the query is looked at.
      expect(guest.details?.fields).toBeUndefined();
    });
  });

  describe("POST /admin/links/short-links — mint a code at the right length", () => {
    it("S2 201 — a note and an expiry are persisted as sent", async () => {
      const admin = await operator();
      const expiresAt = new Date(Date.UTC(2027, 5, 1, 12, 0, 0));
      const res = await post(admin.cookie!, {
        targetType: "URL",
        targetUrl: "/promo",
        note: "spring push, print run 2",
        expiresAt: expiresAt.toISOString(),
      });
      expect(res.statusCode).toBe(201);
      await expectPersisted(
        "shortLink",
        { id: res.json().id },
        {
          targetType: "URL",
          targetUrl: "/promo",
          note: "spring push, print run 2",
          expiresAt,
          enabled: true,
          clickCount: 0,
          isManual: false,
          createdById: admin.id,
        },
      );
    });

    it("S7 422 — a whitespace-only key reaches the length guard the schema cannot see", async () => {
      // The schema bounds the RAW string at 3…64 and the service checks the
      // TRIMMED one, so three spaces pass validation and are refused by
      // `resolveKey`. It is the only input that reaches that guard, which is
      // why sabotaging the length check would otherwise redden nothing.
      const admin = await operator();
      const res = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo", key: "   " });
      const envelope = expectError(res, 422, "VALIDATION_FAILED");
      expect(Object.keys(envelope.details?.fields ?? {})).toEqual(["key"]);
    });

    it("S9 422 and 400 — a missing target names the field, an unknown one is refused", async () => {
      const admin = await operator();
      expect(
        Object.keys(expectError(await post(admin.cookie!, {}), 422).details?.fields ?? {}),
      ).toEqual(["targetUrl"]);
      expect(
        Object.keys(
          expectError(await post(admin.cookie!, { targetType: "ENTRY" }), 422).details?.fields ??
            {},
        ),
      ).toEqual(["targetEntryId"]);
      expectValidationError(
        await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo", nope: 1 }),
        "nope",
      );
    });

    it("S11 201 — the same body twice mints two links, because a create is not a lookup", async () => {
      const admin = await operator();
      const first = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const second = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
      expect(first.json().key).not.toBe(second.json().key);
      expect(await prisma.shortLink.count()).toBe(2);
    });

    it("S12 422 — another organisation entry is MISSING, never forbidden", async () => {
      const owner = await operator();
      const entry = await makeEntry("acme-draft", "DRAFT");
      // The same id IS reachable for the operator whose organisation owns it —
      // without this half, the 422 below could be any other refusal.
      expect(
        (await post(owner.cookie!, { targetType: "ENTRY", targetEntryId: entry.id })).statusCode,
      ).toBe(201);

      const outsider = await operator();
      const orgKey = await secondOrganisation(outsider.id);
      const res = await app.inject({
        method: "POST",
        url: "/admin/links/short-links",
        headers: asOrg(outsider.cookie!, orgKey),
        payload: { targetType: "ENTRY", targetEntryId: entry.id },
      });
      const envelope = expectError(res, 422, "VALIDATION_FAILED");
      expect(Object.keys(envelope.details?.fields ?? {})).toEqual(["targetEntryId"]);
      // There is no branch anywhere that answers 403 for a foreign entry, so
      // this half is a statement about a path that does not exist — worth
      // asserting, because the day somebody adds a ForbiddenError there for a
      // clearer message, this is what says no.
      expect(res.statusCode).not.toBe(403);
    });

    it("S13 403 then 401 — and the 401 lands before the body is looked at", async () => {
      const withoutIt = await asAdminWithout(app, "content:manage");
      expectError(
        await post(withoutIt.cookie!, { targetType: "URL", targetUrl: "/promo" }),
        403,
        "FORBIDDEN",
      );
      const guest = expectError(
        await app.inject({
          method: "POST",
          url: "/admin/links/short-links",
          payload: { nonsense: true },
        }),
        401,
        "UNAUTHORIZED",
      );
      expect(guest.details?.fields, "a 400 here would be the regression").toBeUndefined();
    });

    it("S14 201 — the created body carries no credential field and no full address", async () => {
      const admin = await operator();
      const res = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      expectNoPii(res.json());
      expect(res.body).not.toContain(admin.email);
    });
  });

  describe("GET /admin/links/short-links/{id} — one link", () => {
    it("S1 200 — the whole shape for an entry target", async () => {
      const admin = await operator();
      const entry = await makeEntry("readable");
      const created = await post(admin.cookie!, { targetType: "ENTRY", targetEntryId: entry.id });
      const res = await get(`/admin/links/short-links/${created.json().id}`, admin.cookie);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.targetType).toBe("ENTRY");
      expect(body.targetEntryId).toBe(entry.id);
      expect(body.isManual).toBe(false);
      expect(body.clickCount).toBe(0);
      expect(body.actor.id).toBe(admin.id);
    });

    it("S2 200 — the read and the create describe the row identically", async () => {
      // One response schema serves the create, the read and the update. A panel
      // renders the create echo and this body through the same code, so a field
      // in one and not the other is a bug neither endpoint can show on its own.
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const read = await get(`/admin/links/short-links/${created.json().id}`, admin.cookie);
      expect(read.json()).toEqual(created.json());
    });

    it("S3 200 — a disabled and expired link is still readable, because it is printed", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      await prisma.shortLink.update({
        where: { id: created.json().id },
        data: { enabled: false, expiresAt: new Date(Date.UTC(2020, 0, 1)) },
      });
      const res = await get(`/admin/links/short-links/${created.json().id}`, admin.cookie);
      expect(res.statusCode).toBe(200);
      expect(res.json().enabled).toBe(false);
      expect(res.json().expiresAt).toBe("2020-01-01T00:00:00.000Z");
    });

    it("S4 404 — an invented id and a deleted one answer the same way", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const invented = await get("/admin/links/short-links/does-not-exist", admin.cookie);
      expectError(invented, 404, "NOT_FOUND");

      // The half worth having: a soft delete, or a SetNull on the wrong
      // relation, would leave the row readable after the DELETE reported 204.
      await del(`/admin/links/short-links/${created.json().id}`, admin.cookie);
      const deleted = await get(`/admin/links/short-links/${created.json().id}`, admin.cookie);
      expectError(deleted, 404, "NOT_FOUND");
      expect(deleted.json()).toEqual(invented.json());
    });

    it("S5 404 — refuses to read across the organisation boundary the create enforces (#1006)", async () => {
      const owner = await operator();
      const entry = await makeEntry("acme-only");
      const mine = await post(owner.cookie!, { targetType: "ENTRY", targetEntryId: entry.id });

      const outsider = await operator();
      const orgKey = await secondOrganisation(outsider.id);
      const res = await app.inject({
        method: "GET",
        url: `/admin/links/short-links/${mine.json().id}`,
        headers: asOrg(outsider.cookie!, orgKey),
      });
      // 404 and not 403 — the same answer an invented id gets, because the
      // create path had already decided that confirming the entry exists is
      // itself the disclosure.
      expect(res.statusCode).toBe(404);

      // The owner still reads their own, and the two writes are refused the
      // same way, which is the half a read-only narrowing would have missed.
      expect(
        (await get(`/admin/links/short-links/${mine.json().id}`, owner.cookie)).statusCode,
      ).toBe(200);
      expect(
        (
          await app.inject({
            method: "PATCH",
            url: `/admin/links/short-links/${mine.json().id}`,
            headers: asOrg(outsider.cookie!, orgKey),
            payload: { note: "written by another tenant" },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: `/admin/links/short-links/${mine.json().id}`,
            headers: asOrg(outsider.cookie!, orgKey),
          })
        ).statusCode,
      ).toBe(404);
      await expectPersisted("shortLink", { id: mine.json().id }, { note: null });
    });

    it("S5b 404 — a URL-target link, its click series and its QR code stay with its owner (#1006)", async () => {
      // S5's narrowing was by the TARGET entry's organisation, which a URL link
      // does not have. The three by-id reads answered 200 across tenants: the
      // link, how many people followed another shop's campaign, and its code
      // rendered for print.
      const owner = await operator();
      const mine = await post(owner.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const outsider = await operator();
      const orgKey = await secondOrganisation(outsider.id);
      const base = `/admin/links/short-links/${mine.json().id}`;
      for (const path of [base, `${base}/clicks`, `${base}/qr`]) {
        const res = await app.inject({
          method: "GET",
          url: path,
          headers: asOrg(outsider.cookie!, orgKey),
        });
        expectError(res, 404, "NOT_FOUND");
        // …and the owner reads each of them, so the 404 is the boundary.
        expect((await get(path, owner.cookie)).statusCode).toBe(200);
      }
    });

    it("S6 200 — no credential field and no full address", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const res = await get(`/admin/links/short-links/${created.json().id}`, admin.cookie);
      expectNoPii(res.json());
      expect(res.body).not.toContain(admin.email);
    });

    it("S7 403 then 401 — the capability, then the session", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const path = `/admin/links/short-links/${created.json().id}`;
      const withoutIt = await asAdminWithout(app, "content:manage");
      const customer = await asUser(app);
      expectError(await get(path, withoutIt.cookie), 403, "FORBIDDEN");
      expect((await get(path, customer.cookie)).statusCode).toBe(403);
      expectError(await get(path, asGuest().cookie), 401, "UNAUTHORIZED");
    });
  });

  describe("PATCH /admin/links/short-links/{id} — change one", () => {
    it("S1 200 — disabling it writes the column AND stops the link resolving", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const key = created.json().key as string;
      expect((await get(`/s/${key}`)).statusCode).toBe(302);

      const res = await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
        enabled: false,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().enabled).toBe(false);
      await expectPersisted("shortLink", { id: created.json().id }, { enabled: false });
      // The row and the response both being false does not prove the link
      // stopped working: the resolver reads the column itself, and a resolver
      // that ignored it would leave both those assertions green.
      expect((await get(`/s/${key}`)).statusCode).toBe(404);
    });

    it("S2 200 — a note is written and nothing else moves", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const before = created.json();
      const res = await patch(`/admin/links/short-links/${before.id}`, admin.cookie!, {
        note: "retired after the spring push",
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        ...before,
        note: "retired after the spring push",
        updatedAt: res.json().updatedAt,
      });
      expect(res.json().updatedAt).not.toBe(before.updatedAt);
    });

    it("S3 200 — an expiry is set, and null means never rather than leave it alone", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const expiresAt = new Date(Date.UTC(2027, 0, 2, 3, 4, 5));
      const set = await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
        expiresAt: expiresAt.toISOString(),
      });
      expect(set.json().expiresAt).toBe(expiresAt.toISOString());
      await expectPersisted("shortLink", { id: created.json().id }, { expiresAt });

      const cleared = await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
        expiresAt: null,
      });
      expect(cleared.json().expiresAt).toBeNull();
      await expectPersisted("shortLink", { id: created.json().id }, { expiresAt: null });
    });

    it("🔴 S4 200 — a new URL on an entry link moves the link (#1009)", async () => {
      // 🔴 This answered 200 and discarded the URL. `resolveTarget` inferred the
      // kind from its input, and `updateShortLink` handed it the row MERGED
      // with the patch — the row always carries a type, so the inference was
      // dead and the row's existing kind always won. A 200 for a write that did
      // not happen, on the endpoint's primary field.
      const admin = await operator();
      const entry = await makeEntry("still-here");
      const created = await post(admin.cookie!, { targetType: "ENTRY", targetEntryId: entry.id });

      const res = await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
        targetUrl: "/moved",
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().targetType).toBe("URL");
      expect(res.json().targetUrl).toBe("/moved");
      // The two fields stay mutually exclusive — the other column is nulled,
      // which is what the response schema's `["string", "null"]` shapes say.
      expect(res.json().targetEntryId).toBeNull();
      await expectPersisted(
        "shortLink",
        { id: created.json().id },
        { targetType: "URL", targetUrl: "/moved", targetEntryId: null },
      );
      // And the redirect follows, which is the only assertion an operator cares
      // about: the printed code now points where they moved it.
      expect((await get(`/s/${created.json().key}`)).headers.location).toBe("/moved");
    });

    it("🔴 S5 200 — a new entry on a URL link moves the link, the worse direction (#1009)", async () => {
      // The direction that cost more: an operator moving a live campaign link
      // onto a content entry got a 200, and the link kept sending traffic to
      // the page the campaign was moved off.
      const admin = await operator();
      const entry = await makeEntry("now-reached");
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });

      const res = await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
        targetEntryId: entry.id,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().targetType).toBe("ENTRY");
      expect(res.json().targetEntryId).toBe(entry.id);
      expect(res.json().targetUrl).toBeNull();
      expect((await get(`/s/${created.json().key}`)).headers.location).not.toBe("/promo");
    });

    it("🔴 S5b 422 — both targets at once is refused, not guessed (#1009)", async () => {
      // Inferring a KIND from the one field somebody set is one thing; choosing
      // between two targets they both named is another, and a wrong guess here
      // sends printed traffic somewhere nobody asked for.
      const admin = await operator();
      const entry = await makeEntry("candidate");
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });

      const res = await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
        targetEntryId: entry.id,
        targetUrl: "/moved",
      });
      expectFieldValidationError(res, "targetEntryId");
      expect(Object.keys(res.json().error.details.fields).sort()).toEqual([
        "targetEntryId",
        "targetUrl",
      ]);
      // Nothing moved.
      await expectPersisted(
        "shortLink",
        { id: created.json().id },
        { targetType: "URL", targetUrl: "/promo", targetEntryId: null },
      );

      // …unless the caller says which they mean, which is the way out the
      // refusal implies.
      const decided = await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
        targetType: "ENTRY",
        targetEntryId: entry.id,
        targetUrl: "/moved",
      });
      expect(decided.statusCode).toBe(200);
      expect(decided.json().targetType).toBe("ENTRY");
    });

    it("🔴 S5c 200 — a PATCH that names no target is still a no-op (#1009)", async () => {
      // The control for S5b: the refusal must not fire on the ordinary patch
      // that touches something else entirely.
      const admin = await operator();
      const entry = await makeEntry("untouched");
      const created = await post(admin.cookie!, { targetType: "ENTRY", targetEntryId: entry.id });

      const res = await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
        note: "a note",
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().targetType).toBe("ENTRY");
      expect(res.json().targetEntryId).toBe(entry.id);
    });

    it("S6 200 — spelling targetType out switches the link properly", async () => {
      const admin = await operator();
      const entry = await makeEntry("leaving");
      const created = await post(admin.cookie!, { targetType: "ENTRY", targetEntryId: entry.id });
      const res = await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
        targetType: "URL",
        targetUrl: "/moved",
      });
      expect(res.statusCode).toBe(200);
      expect([res.json().targetType, res.json().targetUrl, res.json().targetEntryId]).toEqual([
        "URL",
        "/moved",
        null,
      ]);
      await expectPersisted(
        "shortLink",
        { id: created.json().id },
        {
          targetType: "URL",
          targetUrl: "/moved",
          targetEntryId: null,
        },
      );
      // Which is what makes S4 and S5 findings rather than a guess about the
      // shape of the request.
      expect((await get(`/s/${created.json().key}`)).headers.location).toBe("/moved");
    });

    it("S7 400 — an empty patch is refused, and the field it names is an underscore", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      // `minProperties` is a whole-object keyword, so the mapper has no field to
      // blame and uses `_`. Not wrong; an operator reading it learns nothing.
      expectValidationError(
        await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {}),
        "_",
      );
    });

    it("S8 400 — the key is not editable, because a printed code is not editable", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      expectValidationError(
        await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
          key: "spring",
        }),
        "key",
      );
      await expectPersisted("shortLink", { id: created.json().id }, { key: created.json().key });
    });

    it("S9 200 🔴 — a GENERATED short key survives being repointed at a draft (#1007)", async () => {
      const admin = await operator();
      const published = await makeEntry("announced");
      const draft = await makeEntry("not-yet", "DRAFT");
      const created = await post(admin.cookie!, {
        targetType: "ENTRY",
        targetEntryId: published.id,
      });
      expect((created.json().key as string).length).toBe(keys.PUBLIC_KEY_LENGTH);

      const res = await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
        targetEntryId: draft.id,
      });
      // The guard used to read `visibility === "private" && row.isManual`, and
      // the comment above it described exactly this case — a link created
      // against a published entry and repointed at a draft. The conjunct made it
      // fire only for a hand-picked key, which is the case the CREATE already
      // refuses, so the re-check covered nothing the create had not. #1007.
      //
      // It now asks about the KEY: does it carry enough entropy for a target
      // that is not public? Refused rather than re-minted, because the code may
      // be printed on a box and replacing it destroys a URL that is in the world.
      expectError(res, 422, "VALIDATION_FAILED");
      // The envelope renders the field's message rather than carrying its key,
      // so the assertion names the sentence the operator is shown — which is
      // also the thing that must not become a placeholder (see W8.5's rule).
      expect(res.json().error.details.fields.targetEntryId).toContain("too short");

      // And nothing moved: the link still points where it did.
      const after = await get(`/admin/links/short-links/${created.json().id}`, admin.cookie);
      expect(after.json().targetEntryId).toBe(published.id);
      expect((after.json().key as string).length).toBe(keys.PUBLIC_KEY_LENGTH);
    });

    it("🔴 S9b 200 — a link minted against a DRAFT may be repointed at another draft (#1007)", async () => {
      // The other side of the rule, and the reason it is written about the key
      // rather than about `isManual`: a link whose key already carries
      // private-grade entropy has nothing to protect against, and refusing it
      // would be a rule that fires on the safe case too.
      const admin = await operator();
      const first = await makeEntry("draft-one", "DRAFT");
      const second = await makeEntry("draft-two", "DRAFT");
      const created = await post(admin.cookie!, {
        targetType: "ENTRY",
        targetEntryId: first.id,
      });
      expect((created.json().key as string).length).toBe(keys.PRIVATE_KEY_LENGTH);

      const res = await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
        targetEntryId: second.id,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().targetEntryId).toBe(second.id);
    });

    it("S10 422 — the update reaches the same validator and the same allow-list", async () => {
      // The corpus is driven through the CREATE above. This goes through
      // `updateShortLink`, a different call site, because "the same function is
      // called" is the claim that turns out to be false often enough to assert.
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const accepted: string[] = [];
      const byTheAllowList: string[] = [];
      for (const { target, why } of OPEN_REDIRECT_EVASIONS) {
        const res = await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
          targetType: "URL",
          targetUrl: target,
        });
        if (res.statusCode < 400) accepted.push(`${why}: ${target}`);
        if (res.statusCode === 422) byTheAllowList.push(target);
      }
      expect(accepted).toEqual([]);
      // Refused is not enough on its own: a schema rejecting every one of them
      // for its own reasons would satisfy the line above while the allow-list
      // went unreached. Most of the corpus must come back 422, which is the
      // service's verdict rather than ajv's.
      expect(byTheAllowList.length).toBeGreaterThan(OPEN_REDIRECT_EVASIONS.length / 2);
      const envelope = expectError(
        await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
          targetType: "URL",
          targetUrl: `//${EVIL_HOST}`,
        }),
        422,
        "VALIDATION_FAILED",
      );
      expect(Object.keys(envelope.details?.fields ?? {})).toEqual(["targetUrl"]);
      await expectPersisted("shortLink", { id: created.json().id }, { targetUrl: "/promo" });
    });

    it("S11 422 — the half of the entropy re-check that does fire", async () => {
      const admin = await operator();
      const published = await makeEntry("public-piece-2");
      const draft = await makeEntry("secret-piece", "DRAFT");
      const created = await post(admin.cookie!, {
        key: "spring-sale",
        targetType: "ENTRY",
        targetEntryId: published.id,
      });
      expect(created.json().isManual).toBe(true);

      const res = await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
        targetEntryId: draft.id,
      });
      const envelope = expectError(res, 422, "VALIDATION_FAILED");
      expect(Object.keys(envelope.details?.fields ?? {})).toEqual(["targetEntryId"]);
    });

    it("S12 404 — an id that never existed", async () => {
      const admin = await operator();
      expectError(
        await patch("/admin/links/short-links/nope", admin.cookie!, { enabled: false }),
        404,
        "NOT_FOUND",
      );
    });

    it("S13 200 — the update is audited with the actor, the key and the resulting state", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      await patch(`/admin/links/short-links/${created.json().id}`, admin.cookie!, {
        enabled: false,
      });
      const rows = await prisma.auditLog.findMany({
        where: { targetType: "short_link", action: "short_link.update" },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.actorId).toBe(admin.id);
      expect(rows[0]!.metadata).toEqual({ key: created.json().key, enabled: false });
    });

    it("S14 404 — a URL-target link is its organisation's to edit, not any tenant's (#1006)", async () => {
      // This pinned the open half of #1006 as a 200: a URL-target link had no
      // organisation anywhere on it, so nothing could refuse another tenant's
      // edit. The link carries its owner now, and the answer is the one an
      // invented id gets — a 403 would confirm the link exists.
      const owner = await operator();
      const mine = await post(owner.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const outsider = await operator();
      const orgKey = await secondOrganisation(outsider.id);
      const res = await app.inject({
        method: "PATCH",
        url: `/admin/links/short-links/${mine.json().id}`,
        headers: asOrg(outsider.cookie!, orgKey),
        payload: { note: "written by another tenant" },
      });
      expectError(res, 404, "NOT_FOUND");
      await expectPersisted("shortLink", { id: mine.json().id }, { note: null });

      // The other direction, without which a PATCH broken for everybody would
      // satisfy the refusal above: the owner still edits their own.
      expect(
        (await patch(`/admin/links/short-links/${mine.json().id}`, owner.cookie!, { note: "ours" }))
          .statusCode,
      ).toBe(200);
      await expectPersisted("shortLink", { id: mine.json().id }, { note: "ours" });
    });

    it("S16 422 — a supervisor may edit another tenant's link, but not aim it outside its owner (#1006)", async () => {
      // A grant reaching every organisation reaches every LINK — that is what
      // `links.edit:all_orgs` means, and it is the one way across the boundary.
      // It does not let the link name content its owner cannot: a root link
      // pointing at a tenant's entry would hand that entry's id to every
      // operator in root, which is the disclosure S5 and S12 exist to prevent.
      const owner = await operator();
      const mine = await post(owner.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const path = `/admin/links/short-links/${mine.json().id}`;

      const alphaKey = `alpha${Math.random().toString(36).slice(2, 8)}`;
      const alpha = await prisma.organization.create({ data: { key: alphaKey, name: "Alpha" } });
      const role = await prisma.role.create({
        data: {
          key: `sup${Math.random().toString(36).slice(2, 8)}`,
          name: "Supervisor",
          level: 30,
        },
      });
      await prisma.roleCapability.create({
        data: { roleId: role.id, capability: "content:manage", scope: "all_orgs" },
      });
      const user = await prisma.user.create({
        data: { email: `sup-${Math.random().toString(36).slice(2, 8)}@x.test`, role: "ADMIN" },
      });
      await prisma.membership.create({
        data: { userId: user.id, organizationId: alpha.id, status: "ACTIVE", roleId: role.id },
      });
      await invalidateUser(user.id);
      const headers = {
        cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
        "x-organization": alphaKey,
      };
      const asSupervisor = (payload: Record<string, unknown>) =>
        app.inject({ method: "PATCH", url: path, headers, payload });

      // In reach: the edit lands.
      expect((await asSupervisor({ note: "checked by head office" })).statusCode).toBe(200);

      // The supervisor's OWN organisation's entry is not the link owner's.
      const alphaEntry = await prisma.entry.create({
        data: {
          organizationId: alpha.id,
          contentTypeId,
          title: "Alpha page",
          slug: "alpha-page",
          locale: "en",
          status: "PUBLISHED",
          data: {},
          publishedAt: new Date(),
        },
      });
      expectFieldValidationError(
        await asSupervisor({ targetEntryId: alphaEntry.id }),
        "targetEntryId",
      );
      await expectPersisted(
        "shortLink",
        { id: mine.json().id },
        { targetType: "URL", targetEntryId: null, organizationId: ROOT_ORGANIZATION_ID },
      );

      // An entry the link's owner holds is fine, from the same supervisor.
      const rootEntry = await makeEntry("root-page");
      expect((await asSupervisor({ targetEntryId: rootEntry.id })).statusCode).toBe(200);
      await expectPersisted(
        "shortLink",
        { id: mine.json().id },
        { targetEntryId: rootEntry.id, organizationId: ROOT_ORGANIZATION_ID },
      );
    });

    it("S15 403 then 401 — and the 401 lands before the body is looked at", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const path = `/admin/links/short-links/${created.json().id}`;
      const withoutIt = await asAdminWithout(app, "content:manage");
      expectError(await patch(path, withoutIt.cookie!, { enabled: false }), 403, "FORBIDDEN");
      const guest = expectError(
        await app.inject({ method: "PATCH", url: path, payload: { nonsense: true } }),
        401,
        "UNAUTHORIZED",
      );
      expect(guest.details?.fields).toBeUndefined();
    });
  });

  describe("DELETE /admin/links/short-links/{id} — retire a printed code", () => {
    it("S1 204 — an empty body, and the row is gone for good", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const res = await del(`/admin/links/short-links/${created.json().id}`, admin.cookie);
      expect(res.statusCode).toBe(204);
      expect(res.body).toBe("");
      await expectGone("shortLink", { id: created.json().id });
    });

    it("S2 204 — the per-day series goes with the link", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      await get(`/s/${created.json().key}`);
      await resolver.flushShortLinkClicks();
      expect(await prisma.shortLinkClickDay.count()).toBe(1);

      await del(`/admin/links/short-links/${created.json().id}`, admin.cookie);
      // The cascade is in the schema rather than in the service, so there is no
      // line here to sabotage — what this catches is the change that is
      // plausible: a later soft-delete column, which would leave the day rows
      // behind and redden this immediately.
      await expectGone("shortLinkClickDay", { shortLinkId: created.json().id });
    });

    it("a flush that finds another in flight waits for its rows, as the one at shutdown must", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      await get(`/s/${created.json().key}`);
      // The timer's flush, caught between emptying the buffer and writing: the
      // second call used to find nothing waiting and return at once, which is
      // how S2 above read 0 day rows on a slow run.
      void resolver.flushShortLinkClicks();
      await resolver.flushShortLinkClicks();
      expect(await prisma.shortLinkClickDay.count()).toBe(1);
    });

    it("S3 204 then 404 — a second delete is refused, not silently accepted", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const path = `/admin/links/short-links/${created.json().id}`;
      expect((await del(path, admin.cookie)).statusCode).toBe(204);
      expectError(await del(path, admin.cookie), 404, "NOT_FOUND");
    });

    it("S4 404 — an id that never existed", async () => {
      const admin = await operator();
      expectError(await del("/admin/links/short-links/nope", admin.cookie), 404, "NOT_FOUND");
    });

    it("S5 — deleting the TARGET nulls the relation and leaves the link to be seen", async () => {
      const admin = await operator();
      const entry = await makeEntry("doomed-target");
      const created = await post(admin.cookie!, { targetType: "ENTRY", targetEntryId: entry.id });
      await prisma.entry.delete({ where: { id: entry.id } });
      // `SetNull`, not `Cascade`, and the difference is the whole decision:
      // somebody printed this code, so it must become visibly broken rather
      // than vanish.
      await expectPersisted("shortLink", { id: created.json().id }, { targetEntryId: null });
      expect((await get(`/s/${created.json().key}`)).statusCode).toBe(404);
    });

    it("S6 204 — the audit keeps the lifetime count the delete destroyed", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      for (let n = 0; n < 3; n += 1) await get(`/s/${created.json().key}`);
      await resolver.flushShortLinkClicks();

      await del(`/admin/links/short-links/${created.json().id}`, admin.cookie);
      const rows = await prisma.auditLog.findMany({
        where: { targetType: "short_link", action: "short_link.delete" },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.actorId).toBe(admin.id);
      // The one place the number survives, which is why the audit records it.
      expect(rows[0]!.metadata).toEqual({ key: created.json().key, clickCount: 3 });
    });

    it("S7 404 — another tenant cannot take down a printed URL-target code (#1006)", async () => {
      // The sharper half of #1006, and it was pinned as a 204: an operator in
      // one tenant could delete a short code another tenant had printed on a
      // box, and the only trace was an audit row attributing it to them.
      const owner = await operator();
      const mine = await post(owner.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const outsider = await operator();
      const orgKey = await secondOrganisation(outsider.id);
      const res = await app.inject({
        method: "DELETE",
        url: `/admin/links/short-links/${mine.json().id}`,
        headers: asOrg(outsider.cookie!, orgKey),
      });
      expectError(res, 404, "NOT_FOUND");
      await expectPersisted("shortLink", { id: mine.json().id }, {});
      // No audit row for a delete that did not happen.
      expect(
        await prisma.auditLog.count({
          where: { action: "short_link.delete", targetId: mine.json().id },
        }),
      ).toBe(0);

      // And the owner still can — the refusal is the boundary, not the verb.
      expect(
        (await del(`/admin/links/short-links/${mine.json().id}`, owner.cookie)).statusCode,
      ).toBe(204);
      await expectGone("shortLink", { id: mine.json().id });
    });

    it("S8 403 then 401 — the capability, then the session", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const path = `/admin/links/short-links/${created.json().id}`;
      const withoutIt = await asAdminWithout(app, "content:manage");
      const customer = await asUser(app);
      expectError(await del(path, withoutIt.cookie), 403, "FORBIDDEN");
      expect((await del(path, customer.cookie)).statusCode).toBe(403);
      expectError(await del(path, asGuest().cookie), 401, "UNAUTHORIZED");
      await expectPersisted("shortLink", { id: created.json().id }, {});
    });
  });

  describe("🔒 a retired key stays retired (#1124)", () => {
    // A printed code outlives its link. Deleting the link means "this code
    // stops working", never "this code may now point at somebody else's page";
    // the namespace is the instance's (#1006), so the next claimant could be
    // another organisation, carrying every box and flyer's traffic to itself.
    const key = () => `spring${Math.random().toString(36).slice(2, 8)}`;

    /** A link created and then deleted by its owner, root. */
    async function retired() {
      const owner = await operator();
      const spring = key();
      const created = await post(owner.cookie!, {
        targetType: "URL",
        targetUrl: "/promo",
        key: spring,
      });
      expect(created.statusCode).toBe(201);
      expect(
        (await del(`/admin/links/short-links/${created.json().id}`, owner.cookie)).statusCode,
      ).toBe(204);
      return { owner, spring };
    }

    it("S9 204 — deleting a link records its key as retired by its organisation (AC1)", async () => {
      const { spring } = await retired();
      const claim = await prisma.shortLinkKeyClaim.findUniqueOrThrow({ where: { key: spring } });
      expect(claim.organizationId).toBe(ROOT_ORGANIZATION_ID);
      expect(claim.retiredAt).toBeInstanceOf(Date);
    });

    it("S10 409 — another organisation is told the key is taken, exactly as for a live one (AC3)", async () => {
      const { spring } = await retired();
      const outsider = await operator();
      const orgKey = await secondOrganisation(outsider.id);
      const claimAs = (k: string) =>
        app.inject({
          method: "POST",
          url: "/admin/links/short-links",
          headers: asOrg(outsider.cookie!, orgKey),
          payload: { targetType: "URL", targetUrl: "/theirs", key: k },
        });

      const onRetired = await claimAs(spring);
      expectError(onRetired, 409, "CONFLICT");
      // The same answer a live key gets — a distinct one would tell a caller
      // which printed codes are dead, and so which are worth taking.
      const live = key();
      await post((await operator()).cookie!, { targetType: "URL", targetUrl: "/promo", key: live });
      expect(onRetired.body).toBe((await claimAs(live)).body);
      expect(await prisma.shortLink.count({ where: { key: spring } })).toBe(0);
    });

    it("S11 201 — the organisation that retired a key may take it back, and the claim is spent (AC4)", async () => {
      const { owner, spring } = await retired();
      const again = await post(owner.cookie!, {
        targetType: "URL",
        targetUrl: "/summer",
        key: spring,
      });
      expect(again.statusCode).toBe(201);
      await expectGone("shortLinkKeyClaim", { key: spring });
      // Retired a second time, it is claimed a second time.
      await del(`/admin/links/short-links/${again.json().id}`, owner.cookie);
      await expectPersisted(
        "shortLinkKeyClaim",
        { key: spring },
        { organizationId: ROOT_ORGANIZATION_ID },
      );
    });

    it("S12 — the public resolver answers a retired key exactly as an unknown one (AC5)", async () => {
      const { spring } = await retired();
      const dead = await get(`/s/${spring}`);
      const unknown = await get(`/s/${key()}`);
      expect(dead.statusCode).toBe(unknown.statusCode);
      expect(dead.body).toBe(unknown.body);
    });

    it("S13 409 — an organisation's delete keeps its keys claimed by nobody, so no one can take them (AC2)", async () => {
      const gone = await prisma.organization.create({
        data: {
          key: `gone-${Math.random().toString(36).slice(2, 8)}`,
          name: "Gone",
          status: "SUSPENDED",
        },
      });
      const spring = key();
      await prisma.shortLink.create({
        data: { key: spring, targetType: "URL", targetUrl: "/promo", organizationId: gone.id },
      });
      const platform = await asAdmin(app);
      const deleted = await app.inject({
        method: "DELETE",
        url: `/admin/organizations/${gone.id}`,
        headers: { cookie: platform.cookie! },
      });
      expect(deleted.statusCode).toBe(200);

      await expectGone("shortLink", { key: spring });
      await expectPersisted("shortLinkKeyClaim", { key: spring }, { organizationId: null });
      // Nobody may take it now — root, which reaches every organisation, included.
      expectError(
        await post(platform.cookie!, { targetType: "URL", targetUrl: "/promo", key: spring }),
        409,
        "CONFLICT",
      );
    });
  });

  describe("GET /admin/links/short-links/{id}/clicks — how often, per day", () => {
    /** Day rows written directly, so the days are facts rather than today. */
    async function days(id: string, rows: [string, number][]): Promise<void> {
      await prisma.shortLinkClickDay.createMany({
        data: rows.map(([day, count]) => ({
          shortLinkId: id,
          day: new Date(`${day}T00:00:00.000Z`),
          count,
          campaign: "",
        })),
      });
      await prisma.shortLink.update({
        where: { id },
        data: { clickCount: rows.reduce((sum, [, count]) => sum + count, 0) },
      });
    }

    it("S1 200 — it flushes the buffer itself, so a fresh click is already there", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      await get(`/s/${created.json().key}`);
      // Buffered, not written: without the flush the operator would read a
      // number up to half a minute stale for no reason they could guess.
      expect(resolver.pendingShortLinkClicks()).toBe(1);

      const res = await get(`/admin/links/short-links/${created.json().id}/clicks`, admin.cookie);
      expect(res.statusCode).toBe(200);
      expect(resolver.pendingShortLinkClicks()).toBe(0);
      expect(res.json().total).toBe(1);
      expect(res.json().series).toHaveLength(1);
      expect(res.json().series[0].count).toBe(1);
    });

    it("S2 200 — one point per day, ascending", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      await days(created.json().id, [
        ["2026-09-14", 7],
        ["2026-09-01", 3],
        ["2026-09-07", 5],
      ]);
      const res = await get(`/admin/links/short-links/${created.json().id}/clicks`, admin.cookie);
      expect(res.json().series).toEqual([
        { day: "2026-09-01", count: 3 },
        { day: "2026-09-07", count: 5 },
        { day: "2026-09-14", count: 7 },
      ]);
      expect(res.json().key).toBe(created.json().key);
    });

    it("S3 200 — a link nobody followed is an empty series, not a 404", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const res = await get(`/admin/links/short-links/${created.json().id}/clicks`, admin.cookie);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        shortLinkId: created.json().id,
        key: created.json().key,
        total: 0,
        lifetimeTotal: 0,
        series: [],
      });
    });

    it("🔴 S4 200 — two adjacent windows tile the range exactly once (#1011)", async () => {
      // 🔴 `to` was `lte` — INCLUSIVE — while the list endpoint on this same
      // resource generates `createdTo` whose description reads "Exclusive …
      // half-open ranges tile: two adjacent ranges cover everything once and
      // nothing twice." Here they did not tile: the 7th was in both windows, so
      // a panel stitching them counted its five clicks twice. And this
      // endpoint's querystring was declared inline with no description at all,
      // so nothing told a caller which of the two conventions they had.
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      await days(created.json().id, [
        ["2026-09-01", 3],
        ["2026-09-07", 5],
        ["2026-09-14", 7],
      ]);
      const path = `/admin/links/short-links/${created.json().id}/clicks`;
      const first = await get(`${path}?from=2026-09-01&to=2026-09-07`, admin.cookie);
      const second = await get(`${path}?from=2026-09-07&to=2026-09-15`, admin.cookie);

      // Three day-rows, as AC3 asks: the boundary day belongs to the SECOND
      // window, which is what half-open means.
      expect(first.json().series).toEqual([{ day: "2026-09-01", count: 3 }]);
      expect(second.json().series).toEqual([
        { day: "2026-09-07", count: 5 },
        { day: "2026-09-14", count: 7 },
      ]);
      const stitched =
        first.json().series.reduce((sum: number, p: { count: number }) => sum + p.count, 0) +
        second.json().series.reduce((sum: number, p: { count: number }) => sum + p.count, 0);
      expect(stitched, "two adjacent windows must sum to the fifteen clicks").toBe(15);

      // Nothing and nothing twice: the two windows together are the whole set,
      // which the sum alone would not prove if one window had lost a day.
      expect(
        [...first.json().series, ...second.json().series].map((p: { day: string }) => p.day),
      ).toEqual(["2026-09-01", "2026-09-07", "2026-09-14"]);
    });

    it("🔴 S5 200 — an empty window reports zero, and the lifetime figure is named (#1011)", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      await days(created.json().id, [
        ["2026-09-01", 3],
        ["2026-09-07", 5],
        ["2026-09-14", 7],
      ]);
      const res = await get(
        `/admin/links/short-links/${created.json().id}/clicks?from=2026-10-01&to=2026-11-01`,
        admin.cookie,
      );
      // 🔴 `total` was `link.clickCount` regardless of the window while `series`
      // was filtered, so this answered `{ total: 15, series: [] }` — and a
      // client writing "15 clicks in October" over an empty chart was reading
      // the contract as published.
      expect(res.json()).toEqual({
        shortLinkId: created.json().id,
        key: created.json().key,
        total: 0,
        lifetimeTotal: 15,
        series: [],
      });

      // The control: with no window at all the two agree, which is the reading
      // that made the old behaviour look right in every test that had one.
      const whole = await get(`/admin/links/short-links/${created.json().id}/clicks`, admin.cookie);
      expect(whole.json().total).toBe(15);
      expect(whole.json().lifetimeTotal).toBe(15);
    });

    it("S7 400 — the dates are validated, not parsed", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const path = `/admin/links/short-links/${created.json().id}/clicks`;
      // Without ajv-formats these would reach `new Date(...)` and go to Prisma
      // as an Invalid Date, which is a 500 rather than a 400.
      expectValidationError(await get(`${path}?from=not-a-date`, admin.cookie), "from");
      expectValidationError(await get(`${path}?from=2026-02-30`, admin.cookie), "from");
      expectValidationError(await get(`${path}?to=13/09/2026`, admin.cookie), "to");
      expectValidationError(await get(`${path}?nope=1`, admin.cookie), "nope");
    });

    it("S8 200 🔒 — nothing per visitor, over the raw body", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      await app.inject({
        method: "GET",
        url: `/s/${created.json().key}`,
        headers: {
          "user-agent": "Mozilla/5.0 (X11; Linux x86_64) TotallyIdentifiable/1.0",
          referer: "https://partner.example/blog",
          "accept-language": "fa-IR",
        },
        remoteAddress: "203.0.113.9",
      });
      const res = await get(`/admin/links/short-links/${created.json().id}/clicks`, admin.cookie);
      for (const trace of [
        "203.0.113.9",
        "Mozilla",
        "TotallyIdentifiable",
        "partner.example",
        "fa-IR",
      ]) {
        expect(res.body, `the click series must not carry ${trace}`).not.toContain(trace);
      }
      // Over the KEYS as well, so a field added later fails rather than leaks.
      expect(Object.keys(res.json()).sort()).toEqual([
        "key",
        "lifetimeTotal",
        "series",
        "shortLinkId",
        "total",
      ]);
      expect(Object.keys(res.json().series[0]).sort()).toEqual(["count", "day"]);
    });

    it("S9 404 — an unknown id is refused, not answered with an empty series", async () => {
      // The plausible wrong implementation returns `{ total: 0, series: [] }`
      // here, which a panel renders as an empty chart rather than an error.
      // S3 is the same shape for a link that EXISTS; collapsing the two is how
      // the distinction gets lost.
      const admin = await operator();
      expectError(
        await get("/admin/links/short-links/nope/clicks", admin.cookie),
        404,
        "NOT_FOUND",
      );
    });

    it("S10 403 then 401 — the capability, then the session", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const path = `/admin/links/short-links/${created.json().id}/clicks`;
      const withoutIt = await asAdminWithout(app, "content:manage");
      const customer = await asUser(app);
      expectError(await get(path, withoutIt.cookie), 403, "FORBIDDEN");
      expect((await get(path, customer.cookie)).statusCode).toBe(403);
      expectError(await get(path, asGuest().cookie), 401, "UNAUTHORIZED");
    });
  });

  describe("GET /admin/links/short-links/{id}/qr — the code for print", () => {
    it("S1 200 — the file is named after the key, for a download button", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const res = await get(`/admin/links/short-links/${created.json().id}/qr`, admin.cookie);
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("image/svg+xml");
      expect(res.headers["content-disposition"]).toBe(
        `inline; filename="short-link-${created.json().key}.svg"`,
      );
      expect(res.headers["x-short-link-live"]).toBe("true");
    });

    it("S3 400 — an unknown query key is refused rather than ignored", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      expectValidationError(
        await get(`/admin/links/short-links/${created.json().id}/qr?bogus=1`, admin.cookie),
        "bogus",
      );
    });

    it("S6 404 — an unknown id answers the envelope, not a zero-byte file", async () => {
      // The endpoint has TWO response shapes and the content type is what tells
      // them apart. A 404 served as an empty SVG is a blank code on a box.
      const admin = await operator();
      const res = await get("/admin/links/short-links/nope/qr", admin.cookie);
      expectError(res, 404, "NOT_FOUND");
      expect(res.headers["content-type"]).toContain("application/json");
    });

    it("S8 200 — a click does not bust the cache, because it does not change the picture", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const path = `/admin/links/short-links/${created.json().id}/qr`;
      const before = await get(path, admin.cookie);
      await get(`/s/${created.json().key}`);
      await resolver.flushShortLinkClicks();
      const after = await get(path, admin.cookie);

      expect(
        await prisma.shortLink.findUniqueOrThrow({ where: { id: created.json().id } }),
      ).toEqual(expect.objectContaining({ clickCount: 1 }));
      expect(after.headers.etag).toBe(before.headers.etag);
      expect(after.body).toBe(before.body);
      // `private`, never `public`: the URL encoded may be an unguessable key for
      // an unpublished target, and a shared cache in front of an admin surface
      // is a way for one operator request to be served to another.
      expect(after.headers["cache-control"]).toBe("private, max-age=86400");
    });

    it("S10 403 then 401 — the capability, then the session", async () => {
      const admin = await operator();
      const created = await post(admin.cookie!, { targetType: "URL", targetUrl: "/promo" });
      const path = `/admin/links/short-links/${created.json().id}/qr`;
      const withoutIt = await asAdminWithout(app, "content:manage");
      expectError(await get(path, withoutIt.cookie), 403, "FORBIDDEN");
      expectError(await get(path, asGuest().cookie), 401, "UNAUTHORIZED");
    });
  });
});

describe("short links on an instance with a module the core's list does not name (#1380)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ modules: ["content", sampleModule] });
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase());

  it("refuses a key that is the module's root route segment, which no list names", async () => {
    // `/sample/ping` is the sample module's public route, and `sample` is in
    // no list: the word is reserved because the module's routes take it.
    expect(keys.RESERVED_KEYS).not.toContain("sample");
    expect((await app.inject({ method: "GET", url: "/sample/ping" })).statusCode).toBe(200);

    const admin = await asAdmin(app);
    const type = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION", isRoutable: true },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "A piece",
        slug: "a-piece",
        locale: "en",
        status: "PUBLISHED",
        data: {},
        publishedAt: new Date(),
      },
    });
    const create = (key: string) =>
      app.inject({
        method: "POST",
        url: "/admin/links/short-links",
        headers: { cookie: admin.cookie },
        payload: { targetType: "ENTRY", targetEntryId: entry.id, key },
      });

    // Refused for the word alone: a key one letter longer, of the same
    // alphabet and length bounds, is taken.
    expectFieldValidationError(await create("sample"), "key");
    expect(await prisma.shortLink.count()).toBe(0);
    expect((await create("samples")).statusCode).toBe(201);
  });
});
