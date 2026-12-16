import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { updateEntry } = await import("../../src/repositories/content/entry.repository.js");
const { recordPathMoves } = await import("../../src/services/seo/entry-redirect.service.js");
const { bustRedirects } = await import("../../src/lib/cache/redirect-cache.js");

/**
 * Automatic redirects when content moves (M47 T47.1c).
 *
 * #108 calls this the highest-value part of the milestone and the precedent
 * never built it, so there is nothing to copy and the failure is silent: a slug
 * changes, every existing link 404s, and nothing anywhere says so.
 *
 * The assertions are grouped by what could go wrong rather than by AC number,
 * because the interesting ones — a chain, a slug changed BACK, an unpublished
 * draft — are all about a second change rather than a first.
 */

describe("automatic redirects on a slug change", () => {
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
  });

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

  const redirectFrom = (sourcePath: string) =>
    prisma.redirect.findUnique({ where: { sourcePath } });

  // ---------------------------------------------------------------------------
  // AC1 — the basic promise.
  // ---------------------------------------------------------------------------

  it("creates a redirect from the old path, marked automatic (AC1)", async () => {
    const entry = await makeEntry("old-title");
    await updateEntry(entry.id, { slug: "new-title" });

    const redirect = await redirectFrom("/old-title");
    expect(redirect).not.toBeNull();
    expect(redirect!.target).toBe("/new-title");
    expect(redirect!.provenance).toBe("AUTOMATIC");
    // 301: the page moved permanently, which is what passes the accumulated
    // ranking to the new URL.
    expect(redirect!.statusCode).toBe(301);
    expect(redirect!.createdById).toBeNull();
  });

  it("serves the old URL through the resolver, end to end (AC1)", async () => {
    const entry = await makeEntry("moved-article");
    await updateEntry(entry.id, { slug: "renamed-article" });

    const res = await app.inject({ method: "GET", url: "/moved-article" });
    expect(res.statusCode).toBe(301);
    expect(res.headers.location).toBe("/renamed-article");
  });

  it("writes nothing when the slug did not change", async () => {
    const entry = await makeEntry("stable");
    await updateEntry(entry.id, { title: "A new title, same slug" });
    expect(await prisma.redirect.count()).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // AC2 — the chain is collapsed, not walked. This is the one that decides
  // whether the oldest printed URL still works after a year of edits.
  // ---------------------------------------------------------------------------

  it("keeps the OLDEST path resolving to the NEWEST, in one hop (AC2)", async () => {
    const entry = await makeEntry("v1");
    await updateEntry(entry.id, { slug: "v2" });
    await updateEntry(entry.id, { slug: "v3" });

    const oldest = await redirectFrom("/v1");
    expect(oldest).not.toBeNull();
    // Collapsed: `/v1` points straight at `/v3`, not at `/v2`. A two-hop chain
    // would work today and break the moment it grew past the depth cap.
    expect(oldest!.target).toBe("/v3");
    expect((await redirectFrom("/v2"))!.target).toBe("/v3");

    const res = await app.inject({ method: "GET", url: "/v1" });
    expect(res.headers.location).toBe("/v3");
  });

  it("collapses a long history rather than growing a chain (AC2)", async () => {
    const entry = await makeEntry("s0");
    for (let i = 1; i <= 6; i += 1) await updateEntry(entry.id, { slug: `s${i}` });

    // Every historical path resolves to the current one directly, so none of
    // them depends on the resolution depth cap.
    for (let i = 0; i < 6; i += 1) {
      expect((await redirectFrom(`/s${i}`))!.target, `/s${i}`).toBe("/s6");
    }
    expect((await app.inject({ method: "GET", url: "/s0" })).headers.location).toBe("/s6");
  });

  // ---------------------------------------------------------------------------
  // AC4 — nothing is created for a path that was never public.
  // ---------------------------------------------------------------------------

  it("creates no redirect for an entry that was never published (AC4)", async () => {
    const draft = await makeEntry("draft-slug", "DRAFT");
    await updateEntry(draft.id, { slug: "another-draft-slug" });

    expect(await prisma.redirect.count()).toBe(0);
  });

  it("starts creating redirects once the entry has been published (AC4)", async () => {
    const draft = await makeEntry("will-publish", "DRAFT");
    await updateEntry(draft.id, { status: "PUBLISHED", publishedAt: new Date() });
    await updateEntry(draft.id, { slug: "published-and-renamed" });

    expect(await redirectFrom("/will-publish")).not.toBeNull();
  });

  // ---------------------------------------------------------------------------
  // AC5 — a slug changed BACK. This is the case that produces an infinite loop
  // in production and is trivial to test, so it is tested directly.
  // ---------------------------------------------------------------------------

  it("leaves no loop when a slug is changed back to a previous value (AC5)", async () => {
    const entry = await makeEntry("original");
    await updateEntry(entry.id, { slug: "temporary" });
    await updateEntry(entry.id, { slug: "original" });

    // The rule pointing AWAY from `/original` is gone — the entry lives there
    // again, and a redirect off it would send every visitor past the page.
    expect(await redirectFrom("/original")).toBeNull();
    // No row anywhere points at its own source.
    const all = await prisma.redirect.findMany();
    expect(all.filter((r) => r.sourcePath === r.target)).toEqual([]);

    // And the page itself is reachable: the resolver does not redirect it.
    const res = await app.inject({ method: "GET", url: "/original" });
    expect(res.statusCode).toBe(404); // no route, but crucially NOT a redirect
    expect(res.headers.location).toBeUndefined();
  });

  it("survives a slug ping-ponging between two values (AC5)", async () => {
    const entry = await makeEntry("a-slug");
    for (let i = 0; i < 6; i += 1) {
      await updateEntry(entry.id, { slug: i % 2 === 0 ? "b-slug" : "a-slug" });
    }
    const all = await prisma.redirect.findMany();
    expect(all.filter((r) => r.sourcePath === r.target)).toEqual([]);
    // Whichever it ended on, that path must not redirect away from itself.
    const current = await prisma.entry.findUnique({ where: { id: entry.id } });
    expect(await redirectFrom(`/${current!.slug}`)).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // AC6 — every path that can change a slug creates a redirect. Asserted as a
  // PROPERTY of the write, not per caller: a per-caller list rots the moment
  // somebody adds a seventh path.
  // ---------------------------------------------------------------------------

  it("creates the redirect at the single place a slug is written (AC6)", async () => {
    // `updateEntry` is that place. Every service path — the admin editor, a
    // bulk edit, a translation write, a restore — reaches it, so none of them
    // can forget, and a path added next year inherits the behaviour.
    const source = await import("node:fs").then((fs) =>
      fs.readFileSync("src/repositories/content/entry.repository.ts", "utf8"),
    );
    const writesSlug = [...source.matchAll(/tx\.entry\.update\(|prisma\.entry\.update\(/g)].length;
    expect(writesSlug).toBeGreaterThan(0);
    expect(source).toContain("mirrorEntryPathChange");

    // And the behaviour itself, through the ordinary write.
    const entry = await makeEntry("via-repository");
    await updateEntry(entry.id, { slug: "moved-via-repository" });
    expect(await redirectFrom("/via-repository")).not.toBeNull();
  });

  it("respects a canonical path over the slug, as the sitemap does", async () => {
    // The redirect and the sitemap must agree about what an entry's public path
    // IS, or a redirect gets created for a URL that was never published.
    const entry = await prisma.entry.create({
      data: {
        contentTypeId,
        title: "Canonical",
        slug: "raw-slug",
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
        seo: { canonicalPath: "/pretty/path" },
      },
    });
    await updateEntry(entry.id, { seo: { canonicalPath: "/prettier/path" } });

    expect(await redirectFrom("/pretty/path")).not.toBeNull();
    expect(await redirectFrom("/raw-slug")).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // AC7 / AC8 — the BULK mechanism M44 will hand its descendants to.
  //
  // Composed URLs (M44 T44.5b) do not exist on this base, so no descendant's
  // URL can actually change when a parent moves — D47.3 settles that this lands
  // FIRST and M44 gains the entry criterion. What M47 owes M44 is the
  // mechanism, and it is driven here directly.
  // ---------------------------------------------------------------------------

  it("writes many moves in one operation, as a parent move will need (AC7)", async () => {
    const moves = Array.from({ length: 50 }, (_, i) => ({
      from: `/old-parent/child-${i}`,
      to: `/new-parent/child-${i}`,
    }));
    const written = await prisma.$transaction((tx) => recordPathMoves(tx, moves));

    expect(written).toBe(50);
    expect(await prisma.redirect.count()).toBe(50);
    expect((await redirectFrom("/old-parent/child-7"))!.target).toBe("/new-parent/child-7");
    // All AUTOMATIC, all unattributed — a bulk move is the system's act.
    const rows = await prisma.redirect.findMany();
    expect(rows.every((r) => r.provenance === "AUTOMATIC" && r.createdById === null)).toBe(true);
  });

  it("subjects a generated redirect to the same loop and chain rules (AC8)", async () => {
    // A generated redirect is not a privileged kind. Driving a descendant move
    // twice must collapse exactly as a single entry's does, and must leave no
    // self-pointing row when a path returns to where it started.
    await prisma.$transaction((tx) => recordPathMoves(tx, [{ from: "/x/1", to: "/y/1" }]));
    await prisma.$transaction((tx) => recordPathMoves(tx, [{ from: "/y/1", to: "/z/1" }]));
    expect((await redirectFrom("/x/1"))!.target).toBe("/z/1");

    await prisma.$transaction((tx) => recordPathMoves(tx, [{ from: "/z/1", to: "/x/1" }]));
    const all = await prisma.redirect.findMany();
    expect(all.filter((r) => r.sourcePath === r.target)).toEqual([]);
    expect(await redirectFrom("/x/1")).toBeNull();
  });

  it("clears a rule that would send visitors away from where content just moved (AC5)", async () => {
    // An operator pointed /landing somewhere else while nothing lived there.
    // Content moving IN has to win: a redirect off /landing would send every
    // visitor past the page they came for, and an unreachable page is worse
    // than a lost rule. This is the one place an operator's rule is discarded.
    await prisma.redirect.create({
      data: { sourcePath: "/landing", target: "/elsewhere", provenance: "MANUAL" },
    });
    await prisma.$transaction((tx) => recordPathMoves(tx, [{ from: "/was-here", to: "/landing" }]));

    expect(await redirectFrom("/landing")).toBeNull();
    expect((await redirectFrom("/was-here"))!.target).toBe("/landing");
  });

  it("never overwrites an operator's own rule with a generated one (AC8)", async () => {
    // An operator decided where `/hand-made` goes. A later automatic move must
    // not silently argue with them.
    await prisma.redirect.create({
      data: { sourcePath: "/hand-made", target: "/operator-choice", provenance: "MANUAL" },
    });
    await prisma.$transaction((tx) =>
      recordPathMoves(tx, [{ from: "/hand-made", to: "/system-choice" }]),
    );

    const row = await redirectFrom("/hand-made");
    expect(row!.target).toBe("/operator-choice");
    expect(row!.provenance).toBe("MANUAL");
  });

  // ---------------------------------------------------------------------------
  // An automatic redirect is an ordinary row an operator can manage.
  // ---------------------------------------------------------------------------

  it("leaves an automatic redirect editable and deletable", async () => {
    const { asAdmin } = await import("../helpers/actors.js");
    const admin = await asAdmin(app);
    const entry = await makeEntry("editable-old");
    await updateEntry(entry.id, { slug: "editable-new" });
    const row = await redirectFrom("/editable-old");

    const edited = await app.inject({
      method: "PATCH",
      url: `/admin/links/redirects/${row!.id}`,
      headers: { cookie: admin.cookie },
      payload: { target: "/somewhere-else", statusCode: 302 },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().target).toBe("/somewhere-else");

    const removed = await app.inject({
      method: "DELETE",
      url: `/admin/links/redirects/${row!.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(removed.statusCode).toBe(204);
    expect(await redirectFrom("/editable-old")).toBeNull();
  });
});
