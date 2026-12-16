import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustRedirects } = await import("../../src/lib/cache/redirect-cache.js");
const { declaredCanonicalPathOf, CANONICAL_PATH_SQL } =
  await import("../../src/services/seo/canonical-url.js");
const { resolveRedirect } = await import("../../src/services/seo/redirect-resolver.js");
const { Prisma } = await import("../../src/generated/prisma/client.js");
const { STOREFRONT_URL_KEY } = await import("../../src/services/settings/storefront-url.js");

/**
 * The canonical answer (M65 T65.2, #505).
 *
 * The unit test proves the rule and that there is one implementation of it.
 * This proves the SURFACE — that the backend can be asked, that it answers the
 * same thing for both of an entry's addresses, that a redirect is followed
 * first, and that it discloses nothing the caller could not already read.
 */

describe("GET /seo/canonical", () => {
  let app: FastifyInstance;
  let contentTypeId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    await bustRedirects();
    const type = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION", isRoutable: true },
    });
    contentTypeId = type.id;
    await prisma.setting.create({
      data: {
        key: STOREFRONT_URL_KEY,
        group: "general",
        label: "Storefront URL",
        type: "URL",
        value: "https://shop.example",
      },
    });
  });

  const makeEntry = (
    slug: string,
    over: {
      locale?: string;
      seo?: unknown;
      group?: string;
      urlEncode?: string;
      status?: "PUBLISHED" | "DRAFT";
      visibleToRoleIds?: string[];
      data?: Record<string, unknown>;
    } = {},
  ) =>
    prisma.entry.create({
      data: {
        contentTypeId,
        title: slug,
        slug,
        locale: over.locale ?? "en",
        status: over.status ?? "PUBLISHED",
        publishedAt: new Date(),
        data: (over.data ?? {}) as never,
        urlEncode: over.urlEncode ?? `${slug}-key`,
        ...(over.group ? { translationGroupId: over.group } : {}),
        ...(over.seo ? { seo: over.seo as never } : {}),
        ...(over.visibleToRoleIds ? { visibleToRoleIds: over.visibleToRoleIds } : {}),
      },
    });

  const ask = (query: string) => app.inject({ method: "GET", url: `/seo/canonical?${query}` });

  // ---------------------------------------------------------------------------
  // AC 2 and AC 3 — one answer, whichever address it is asked about.
  // ---------------------------------------------------------------------------

  it("answers with /{slug} when the entry declares no canonical (AC 2)", async () => {
    await makeEntry("hello-world");
    const res = await ask("path=/hello-world");
    expect(res.statusCode).toBe(200);
    expect(res.json().canonical).toMatchObject({
      path: "/hello-world",
      url: "https://shop.example/hello-world",
      locale: "en",
    });
    expect(res.json().redirected).toBe(false);
  });

  it("lets a declared canonicalPath win (AC 2)", async () => {
    await makeEntry("shoes", { seo: { canonicalPath: "/footwear/shoes" } });
    expect((await ask("path=/shoes")).json().canonical.path).toBe("/footwear/shoes");
  });

  it("gives the SAME answer for the slug address and the url-key address (AC 3)", async () => {
    await makeEntry("birch", {
      urlEncode: "works-birch",
      seo: { canonicalPath: "/bags/birch" },
    });

    const bySlug = await ask("typeKey=article&slug=birch");
    const byUrlKey = await ask("typeKey=article&urlKey=works-birch");

    expect(bySlug.statusCode).toBe(200);
    expect(byUrlKey.statusCode).toBe(200);
    // Two addresses, one page — which is duplicate content unless something can
    // be asked which one is canonical. This is that answer.
    expect(bySlug.json().canonical).toEqual(byUrlKey.json().canonical);
    expect(bySlug.json().canonical.path).toBe("/bags/birch");
  });

  it("refuses a question that names nothing, or two things (422)", async () => {
    expect((await ask("")).statusCode).toBe(422);
    expect((await ask("path=/a&typeKey=article&slug=a")).statusCode).toBe(422);
    expect((await ask("typeKey=article")).statusCode).toBe(422);
    expect((await ask("typeKey=article&slug=a&urlKey=b")).statusCode).toBe(422);
  });

  // ---------------------------------------------------------------------------
  // 🔴 AC 7 — a canonical must never name a URL that redirects.
  // ---------------------------------------------------------------------------

  it("follows a redirect and answers with the DESTINATION's canonical (AC 7)", async () => {
    await makeEntry("new-home", { seo: { canonicalPath: "/the-real-home" } });
    await prisma.redirect.create({ data: { sourcePath: "/old-home", target: "/new-home" } });

    const res = await ask("path=/old-home");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      requestedPath: "/old-home",
      redirected: true,
      canonical: { path: "/the-real-home" },
    });

    // The assertion that makes this AC worth its own test: the answer is not
    // merely different from the request, it is a path that does NOT itself
    // redirect. A canonical pointing at a redirecting URL sends a crawler to be
    // redirected again, which is the defect the whole feature exists to avoid.
    expect(await resolveRedirect(res.json().canonical.path)).toBeNull();
  });

  it("says a path did not redirect when it did not", async () => {
    await makeEntry("direct");
    expect((await ask("path=/direct")).json().redirected).toBe(false);
  });

  // ---------------------------------------------------------------------------
  // AC 5 — the alternates are the locale sisters.
  // ---------------------------------------------------------------------------

  it("carries the locale sisters as alternates, never itself (AC 5)", async () => {
    await makeEntry("about-us", { locale: "en", group: "about", urlEncode: "about-en" });
    await makeEntry("darbare-ma", { locale: "fa", group: "about", urlEncode: "about-fa" });

    const res = await ask("path=/about-us");
    expect(res.json().canonical).toMatchObject({ locale: "en", path: "/about-us" });
    expect(res.json().alternates).toEqual([
      { locale: "fa", path: "/darbare-ma", url: "https://shop.example/darbare-ma" },
    ]);
  });

  it("has no alternates for an entry with no sisters", async () => {
    await makeEntry("alone");
    const body = (await ask("path=/alone")).json();
    expect(body.alternates).toEqual([]);
    expect(body.localeAmbiguous).toBe(false);
    // Never absent, so a storefront has one rule rather than a branch: with no
    // sister, the page IS the fallback for an unmatched language.
    expect(body.xDefault).toBe("https://shop.example/alone");
  });

  it("carries x-default, pointing at the DEFAULT locale's sister (§6.8 A)", async () => {
    await makeEntry("about-us", { locale: "en", group: "xd", urlEncode: "xd-en" });
    await makeEntry("darbare-ma", { locale: "fa", group: "xd", urlEncode: "xd-fa" });

    // Asked from the Persian side, so it cannot be "whichever page you asked
    // about" — the answer must be the same from either.
    const fa = (await ask("path=/darbare-ma")).json();
    expect(fa.canonical.locale).toBe("fa");
    expect(fa.xDefault).toBe("https://shop.example/about-us");
    expect((await ask("path=/about-us")).json().xDefault).toBe(fa.xDefault);
  });

  it("🔴 refuses to annotate sisters that share a slug — the second surface of #948", async () => {
    // A canonical path is `/{slug}` and carries no locale; the public read
    // negotiates the language. `createTranslation` defaults a sister's slug to
    // its source's, so this is what every machine-translated sister gets.
    //
    // The two are one URL. Listing the sister as an alternate makes a storefront
    // emit `hreflang="fa"` pointing at the page it is already on — the
    // self-referential tag a crawler is told to discard.
    await makeEntry("shared", { locale: "en", group: "amb", urlEncode: "amb-en" });
    await makeEntry("shared", { locale: "fa", group: "amb", urlEncode: "amb-fa" });

    const body = (await ask("path=/shared")).json();
    expect(body.localeAmbiguous).toBe(true);
    // The whole set, not only the colliding member: a set missing one locale is
    // a reciprocity failure from that locale's side.
    expect(body.alternates).toEqual([]);
    // x-default still names the URL, which is the one annotation that IS true
    // of a page serving several languages by negotiation.
    expect(body.xDefault).toBe("https://shop.example/shared");
  });

  // ---------------------------------------------------------------------------
  // 🔒 AC 4 — asking about something the caller may not see discloses nothing.
  // ---------------------------------------------------------------------------

  it("answers a restricted entry exactly as it answers a path that does not exist (AC 4)", async () => {
    const role = await prisma.role.create({
      data: { key: "insiders", name: "Insiders", isSystem: false },
    });
    await makeEntry("secret-drop", { visibleToRoleIds: [role.id] });

    const restricted = await ask("path=/secret-drop");
    const nonexistent = await ask("path=/no-such-page");

    // Not merely a 404 — the SAME 404. A different status, or a message naming
    // the restriction, would confirm the page exists.
    expect(restricted.statusCode).toBe(404);
    expect(restricted.json()).toEqual(nonexistent.json());
    // …and by the other address too, because a gate on one of two addresses is
    // a gate with a way round it.
    expect((await ask("typeKey=article&slug=secret-drop")).statusCode).toBe(404);
    expect((await ask("typeKey=article&urlKey=secret-drop-key")).statusCode).toBe(404);
  });

  it("does not answer for a draft (AC 4)", async () => {
    await makeEntry("unannounced", { status: "DRAFT" });
    expect((await ask("path=/unannounced")).statusCode).toBe(404);
  });

  it("answers a MEMBERS-ONLY entry as a 404 for a reader with no entitlement (AC 4)", async () => {
    // A different mechanism from the role restriction above, and the one the
    // query cannot express: an entitlement lives in `data` and is decided by
    // `isVisible` against the caller's resolved entitlements, per row.
    await makeEntry("members-only", { data: { requires_entitlement: "content.read" } });
    expect((await ask("path=/members-only")).statusCode).toBe(404);
  });

  it("omits a MEMBERS-ONLY sister rather than listing it (AC 4, AC 5)", async () => {
    // 🔴 This test exists because the role-restricted version below passed with
    // the per-sister gate DELETED: `PUBLISHED` already excludes a role-restricted
    // row in the query, so that test proves the query and not the gate. An
    // entitlement is invisible to the query, so this is the case that can only
    // be caught by asking `isVisible` about each sister.
    await makeEntry("open-page", { locale: "en", group: "trio", urlEncode: "trio-en" });
    await makeEntry("safhe-azaviyan", {
      locale: "fa",
      group: "trio",
      urlEncode: "trio-fa",
      data: { requires_entitlement: "content.read" },
    });

    expect((await ask("path=/open-page")).json().alternates).toEqual([]);
  });

  it("omits a restricted SISTER rather than listing it (AC 4, AC 5)", async () => {
    const role = await prisma.role.create({
      data: { key: "insiders2", name: "Insiders", isSystem: false },
    });
    await makeEntry("public-page", { locale: "en", group: "pair", urlEncode: "pair-en" });
    await makeEntry("safhe-khosusi", {
      locale: "fa",
      group: "pair",
      urlEncode: "pair-fa",
      visibleToRoleIds: [role.id],
    });

    // Listing it would disclose that the translation exists — the alternates
    // are what the CALLER may read, not an inventory of what there is.
    expect((await ask("path=/public-page")).json().alternates).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // AC 6 — short links are out of scope, by construction.
  // ---------------------------------------------------------------------------

  it("has no canonical for a short link, because a short link never serves content (AC 6)", async () => {
    const target = await makeEntry("landing");
    await prisma.shortLink.create({
      data: { key: "abc123", targetType: "ENTRY", targetEntryId: target.id },
    });

    // #505's premise — "duplicate content across composed URLs AND short links"
    // — is half wrong (F2). A short link is always a 302 and never a page, so
    // there is no duplicate content to canonicalise and nothing to answer.
    expect((await ask("path=/s/abc123")).statusCode).toBe(404);
  });

  // ---------------------------------------------------------------------------
  // AC 1's other half — the SQL expression and the TypeScript one are one rule.
  // ---------------------------------------------------------------------------

  it("answers the same in SQL as in TypeScript, over a corpus", async () => {
    const corpus = [
      { slug: "plain", seo: null },
      { slug: "declared", seo: { canonicalPath: "/somewhere/else" } },
      { slug: "empty-seo", seo: {} },
      { slug: "other-seo-keys", seo: { metaTitle: "t" } },
      { slug: "کیف-چرم", seo: null },
    ];
    for (const [index, row] of corpus.entries()) {
      await makeEntry(row.slug, { seo: row.seo ?? undefined, urlEncode: `corpus-${index}` });
    }

    const rows = await prisma.$queryRaw<{ slug: string; path: string }[]>(
      Prisma.sql`SELECT e.slug, ${CANONICAL_PATH_SQL} AS path FROM entries e ORDER BY e.slug`,
    );
    expect(rows).toHaveLength(corpus.length);

    for (const row of rows) {
      const subject = corpus.find((c) => c.slug === row.slug)!;
      // The SQL answers the DECLARED half — see `CANONICAL_PATH_SQL`'s comment
      // for why it does not normalise. That is the half the two can be held to.
      expect(row.path).toBe(declaredCanonicalPathOf({ slug: subject.slug, seo: subject.seo }));
    }
  });
});
