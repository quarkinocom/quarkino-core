import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");

/**
 * Entry templates (M52 T52.8, #458).
 *
 * ## The reason a template is absent from every public surface
 *
 * Not a filter in each read — a CHECK constraint. A template can never hold the
 * status every public surface filters on, so it is absent from the listing,
 * from search, from the sitemap, from the by-url-key read and from a curated
 * rail at once, including from surfaces nobody has written yet.
 *
 * ## Why the per-surface tests below are weaker than they look, and what carries the weight
 *
 * A published template cannot exist, so a per-surface test can only ever put a
 * DRAFT template in front of a public read — and a draft is already absent for
 * being a draft. They are still worth having (a surface that starts rendering
 * drafts for a preview would be caught), but on their own they prove almost
 * nothing about templates.
 *
 * What carries the weight is the pair below them: the constraint refuses the
 * forbidden row when it is written straight to the table, past every service;
 * and with the constraint temporarily REMOVED, the surfaces that compose
 * `whereFor` still omit a published template while the ones that do not
 * compose it show it. That second experiment is the only way to see the two
 * halves separately, and what it reports is the truth about each surface rather
 * than the constraint's answer standing in for all of them.
 */
describe("entry templates", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const uid = () => Math.random().toString(36).slice(2, 10);
  const get = (url: string) => app.inject({ method: "GET", url });

  async function routableType(key = `type-${uid()}`) {
    return prisma.contentType.create({
      data: { key, name: key, kind: "COLLECTION", isRoutable: true, searchable: true },
    });
  }

  async function entry(
    typeId: string,
    opts: { template?: boolean; published?: boolean; title?: string } = {},
  ) {
    const slug = `s-${uid()}`;
    return prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: opts.title ?? `Zebracorn ${uid()}`,
        slug,
        urlEncode: slug,
        status: opts.published === false ? "DRAFT" : "PUBLISHED",
        ...(opts.published === false ? {} : { publishedAt: new Date() }),
        isTemplate: opts.template ?? false,
        data: {},
      },
    });
  }

  // --- AC 3, and the floor under it ----------------------------------------

  describe("AC3 — a template can never be published", () => {
    it("the service refuses it with a sentence, from the ONE function that writes the status", async () => {
      const type = await routableType();
      const template = await entry(type.id, { template: true, published: false });
      const actor = await asAdmin(app);

      const res = await app.inject({
        method: "POST",
        url: `/admin/entries/${template.id}/publish`,
        headers: { cookie: actor.cookie },
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error?: { message?: string } }).error?.message ?? "").toMatch(
        /template/i,
      );
      // …and nothing moved.
      expect((await prisma.entry.findUniqueOrThrow({ where: { id: template.id } })).status).toBe(
        "DRAFT",
      );
    });

    it("🔒 the DATABASE refuses it, past every service", async () => {
      // The assertion the per-surface tests rest on. Written straight to the
      // table: no service, no helper, no read path — the shape a future
      // migration, a fixture or a bulk script would take.
      const type = await routableType();
      const template = await entry(type.id, { template: true, published: false });

      await expect(
        prisma.$executeRaw`
          UPDATE "entries" SET "status" = 'PUBLISHED' WHERE "id" = ${template.id}`,
      ).rejects.toThrow(/entries_template_never_published/);

      const published = await entry(type.id);
      await expect(
        prisma.$executeRaw`
          UPDATE "entries" SET "is_template" = true WHERE "id" = ${published.id}`,
      ).rejects.toThrow(/entries_template_never_published/);
    });

    it("the constraint is actually installed, by name", async () => {
      // A test that only ever watched a write fail could be watching some other
      // error. This names the object.
      const rows = await prisma.$queryRaw<{ conname: string }[]>`
        SELECT c."conname"
          FROM "pg_constraint" c
          JOIN "pg_class" t ON t."oid" = c."conrelid"
         WHERE t."relname" = 'entries' AND c."contype" = 'c'`;
      expect(rows.map((r) => r.conname)).toContain("entries_template_never_published");
    });
  });

  // --- AC 1 -----------------------------------------------------------------

  describe("AC1 — absent from every public surface", () => {
    /** Each public surface, and how to ask it whether it holds an entry. */
    async function surfacesHolding(
      typeKey: string,
      target: { id: string; slug: string; title: string },
    ): Promise<Record<string, boolean>> {
      const [list, byUrl, direct, search, sitemap] = await Promise.all([
        get(`/content/${typeKey}`),
        get(`/content/${typeKey}/by-url/${target.slug}`),
        get(`/content/${typeKey}/${target.slug}`),
        get(`/search?q=${encodeURIComponent(target.title.split(" ")[0]!)}`),
        get(`/seo/sitemap`),
      ]);
      const holds = (res: { body: string }) => res.body.includes(target.slug);
      return {
        "public listing": holds(list),
        "by-url-key read": byUrl.statusCode === 200,
        "by-slug read": direct.statusCode === 200,
        search: holds(search),
        sitemap: holds(sitemap),
      };
    }

    it("a template is on none of them, and a published entry is on all of them", async () => {
      const type = await routableType();
      const template = await entry(type.id, { template: true, published: false });
      const real = await entry(type.id);

      expect(await surfacesHolding(type.key, template)).toEqual({
        "public listing": false,
        "by-url-key read": false,
        "by-slug read": false,
        search: false,
        sitemap: false,
      });
      // The other half, and it is what stops the assertion above passing
      // because the fixture is wrong or the surfaces are all broken.
      expect(await surfacesHolding(type.key, real)).toEqual({
        "public listing": true,
        "by-url-key read": true,
        "by-slug read": true,
        search: true,
        sitemap: true,
      });
    });

    it("a template is not addable to a curated collection either (AC 10)", async () => {
      const type = await routableType();
      const template = await entry(type.id, { template: true, published: false });
      const actor = await asAdmin(app);
      const created = await app.inject({
        method: "POST",
        url: "/admin/collections/",
        headers: { cookie: actor.cookie },
        payload: { key: `rail-${uid()}`, title: "Rail" },
      });

      const res = await app.inject({
        method: "POST",
        url: `/admin/collections/${created.json().collection.id}/items`,
        headers: { cookie: actor.cookie },
        payload: { memberType: "entry", memberId: template.id },
      });
      // The same answer a made-up id gets — an editor browsing entries has no
      // business learning which of them are somebody's templates. 422 since
      // #1041, because `memberId` is a body field (§1 of the contract
      // standards); the property here is SAMENESS, not the status.
      expect(res.statusCode).toBe(422);
      const madeUp = await app.inject({
        method: "POST",
        url: `/admin/collections/${created.json().collection.id}/items`,
        headers: { cookie: actor.cookie },
        payload: { memberType: "entry", memberId: "cmnope00000000000000000" },
      });
      expect(madeUp.statusCode).toBe(422);
      expect(res.json()).toEqual(madeUp.json());
    });

    it("🔒 with the constraint removed, the surfaces split — and this says which", async () => {
      // The only way to see the code-side exclusion separately from the
      // database one. `whereFor(PUBLIC_VIEWER)` carries `isTemplate: false`, so
      // a surface composing it omits a published template even with the
      // constraint gone; a surface relying purely on `status = 'PUBLISHED'`
      // shows it. Both are correct in production — the constraint makes the row
      // impossible — and the difference matters the day somebody proposes
      // dropping the constraint "because the reads filter anyway".
      const type = await routableType();
      await prisma.$executeRawUnsafe(
        `ALTER TABLE "entries" DROP CONSTRAINT "entries_template_never_published"`,
      );
      try {
        const rogue = await entry(type.id, { template: true });
        const held = await surfacesHolding(type.key, rogue);
        expect(held).toEqual({
          // These compose `whereFor(PUBLIC_VIEWER)` and hold the line alone.
          "public listing": false,
          "by-url-key read": false,
          "by-slug read": false,
          // These are raw SQL and a lean projection; both filter on the status
          // and nothing else, so the constraint is what protects them. Asserted
          // as TRUE on purpose: a test that pretended otherwise would be
          // claiming a defence this codebase does not have.
          search: true,
          sitemap: true,
        });
      } finally {
        // The rogue row must go BEFORE the constraint comes back: `ADD
        // CONSTRAINT` validates the existing rows, so leaving it would fail the
        // restore and leave the table unprotected for every test after this
        // one — in a worker whose database is reused.
        await prisma.entry.deleteMany({ where: { isTemplate: true, status: "PUBLISHED" } });
        await prisma.$executeRawUnsafe(
          `ALTER TABLE "entries" ADD CONSTRAINT "entries_template_never_published" ` +
            `CHECK (NOT ("is_template" AND "status" = 'PUBLISHED'))`,
        );
      }
    });
  });

  // --- AC 4, AC 5, AC 9 -----------------------------------------------------

  describe("AC4/AC5 — instantiating from a template", () => {
    it("produces a normal DRAFT carrying the template's content, and never another template", async () => {
      const type = await routableType();
      const template = await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: "Case study template",
          slug: `tpl-${uid()}`,
          status: "DRAFT",
          isTemplate: true,
          data: { headline: "Replace me", tone: "formal" },
          sortOrder: 7,
        },
      });
      const actor = await asAdmin(app);

      const res = await app.inject({
        method: "POST",
        url: `/admin/entries/${template.id}/duplicate`,
        headers: { cookie: actor.cookie },
        payload: { title: "Acme case study" },
      });
      expect(res.statusCode).toBe(201);

      const body = res.json() as { entries: { id: string }[] };
      expect(body.entries).toHaveLength(1);
      const copy = await prisma.entry.findUniqueOrThrow({ where: { id: body.entries[0]!.id } });
      expect(copy.isTemplate).toBe(false);
      expect(copy.status).toBe("DRAFT");
      // The content came across — the point of a template — through the
      // existing copier rather than a second one (AC 9).
      expect(copy.data).toEqual({ headline: "Replace me", tone: "formal" });
      expect(copy.sortOrder).toBe(7);
      // …and the source is still a template.
      expect(
        (await prisma.entry.findUniqueOrThrow({ where: { id: template.id } })).isTemplate,
      ).toBe(true);
    });
  });

  // --- AC 6, AC 7 -----------------------------------------------------------

  describe("AC6 — conversion", () => {
    it("refuses to convert a PUBLISHED entry, rather than unpublishing it silently", async () => {
      const type = await routableType();
      const live = await entry(type.id);
      const actor = await asAdmin(app);

      const res = await app.inject({
        method: "PATCH",
        url: `/admin/entries/${live.id}`,
        headers: { cookie: actor.cookie },
        payload: { isTemplate: true },
      });
      expect(res.statusCode).toBe(400);
      const after = await prisma.entry.findUniqueOrThrow({ where: { id: live.id } });
      // Neither half happened: still published, still not a template. A silent
      // unpublish would have taken a live page off the internet.
      expect([after.status, after.isTemplate]).toEqual(["PUBLISHED", false]);
    });

    it("allows it once the entry is a draft", async () => {
      const type = await routableType();
      const draft = await entry(type.id, { published: false });
      const actor = await asAdmin(app);

      const res = await app.inject({
        method: "PATCH",
        url: `/admin/entries/${draft.id}`,
        headers: { cookie: actor.cookie },
        payload: { isTemplate: true },
      });
      expect(res.statusCode).toBe(200);
      expect((res.json() as { entry: { isTemplate: boolean } }).entry.isTemplate).toBe(true);
    });
  });

  describe("AC7 — the admin list", () => {
    it("filters to templates, excludes them, and shows BOTH by default", async () => {
      const type = await routableType();
      const template = await entry(type.id, { template: true, published: false });
      const real = await entry(type.id);
      const actor = await asAdmin(app);

      const ids = async (query: string) => {
        const res = await app.inject({
          method: "GET",
          url: `/admin/entries?contentTypeId=${type.id}${query}`,
          headers: { cookie: actor.cookie },
        });
        expect(res.statusCode).toBe(200);
        return (res.json() as { entries: { id: string }[] }).entries.map((e) => e.id).sort();
      };

      expect(await ids("&isTemplate=true")).toEqual([template.id]);
      expect(await ids("&isTemplate=false")).toEqual([real.id]);
      // The default is BOTH, and it is a choice: hiding templates unless asked
      // for makes them invisible to an operator who does not know the feature
      // exists, and the first thing that happens then is somebody rebuilding
      // one that is already there.
      expect(await ids("")).toEqual([template.id, real.id].sort());
    });
  });
});
