import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T13.5 — TAXONOMY field type + EntryTerm reconciler + direct assign.

describe("TAXONOMY field type + reconciler (T13.5)", () => {
  let app: FastifyInstance;
  let cookie: string;
  let typeId: string;
  let news: string;
  let guides: string;
  let otherTerm: string; // in a different taxonomy

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    // taxonomy + terms
    const cat = await prisma.taxonomy.create({
      data: { key: "blog_category", name: "Cat", contentTypeKeys: ["blog-post"] },
    });
    news = (
      await prisma.term.create({
        data: { taxonomyId: cat.id, name: "News", slug: "news", path: "/", depth: 0 },
      })
    ).id;
    guides = (
      await prisma.term.create({
        data: { taxonomyId: cat.id, name: "Guides", slug: "guides", path: "/", depth: 0 },
      })
    ).id;
    // contentTypeKeys names a DIFFERENT type, so it does not apply to blog-post
    const other = await prisma.taxonomy.create({
      data: { key: "other", name: "Other", contentTypeKeys: ["product"] },
    });
    otherTerm = (
      await prisma.term.create({
        data: { taxonomyId: other.id, name: "X", slug: "x", path: "/", depth: 0 },
      })
    ).id;

    // a content type with a TAXONOMY field
    const field = await prisma.contentFieldDefinition.create({
      data: {
        key: "categories",
        label: "Categories",
        type: "TAXONOMY",
        config: { taxonomyKey: "blog_category", multiple: true },
      },
    });
    const ct = await prisma.contentType.create({
      data: { key: "blog-post", name: "Blog post", kind: "COLLECTION" },
    });
    typeId = ct.id;
    await prisma.contentTypeField.create({
      data: { contentTypeId: ct.id, fieldId: field.id, sortOrder: 0, required: false },
    });
  });

  const H = () => ({ cookie });
  const createEntry = (data: object) =>
    app.inject({
      method: "POST",
      url: "/admin/entries",
      headers: H(),
      payload: { contentTypeId: typeId, title: "Post", slug: "post", data },
    });

  it("reconciles EntryTerm from the entry's TAXONOMY field on create + update", async () => {
    const res = await createEntry({ categories: [news, guides] });
    expect(res.statusCode).toBe(201);
    const entryId = res.json().entry.id;
    expect(await prisma.entryTerm.count({ where: { entryId } })).toBe(2);

    // re-save with a smaller set → removed
    const patch = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entryId}`,
      headers: H(),
      payload: { data: { categories: [news] } },
    });
    expect(patch.statusCode).toBe(200);
    const rows = await prisma.entryTerm.findMany({ where: { entryId } });
    expect(rows.map((r) => r.termId)).toEqual([news]);
  });

  it("rejects a term from another taxonomy (422) and an unknown term (422)", async () => {
    expect((await createEntry({ categories: [otherTerm] })).statusCode).toBe(422);
    expect((await createEntry({ categories: ["ghost"] })).statusCode).toBe(422);
  });

  it("the direct endpoint sets assignments; a non-applicable taxonomy → 400", async () => {
    const entryId = (await createEntry({ categories: [] })).json().entry.id;

    const ok = await app.inject({
      method: "PUT",
      url: `/admin/entries/${entryId}/terms`,
      headers: H(),
      payload: { termIds: [news, guides] },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().termIds.sort()).toEqual([news, guides].sort());
    expect(await prisma.entryTerm.count({ where: { entryId } })).toBe(2);

    // "other" taxonomy doesn't list blog-post in contentTypeKeys → 400
    const bad = await app.inject({
      method: "PUT",
      url: `/admin/entries/${entryId}/terms`,
      headers: H(),
      payload: { termIds: [otherTerm] },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("🔴 F-180: a DETACHED taxonomy field leaves its assignments, which are now set by hand", async () => {
    /*
     * The row half of #871's second instance. The CACHE half cannot be asserted
     * in this file: it stubs `createRedisConnection` to null, so `bustTaxonomy`
     * is a no-op here and a term-page assertion would pass whatever the code
     * did. It is asserted in `entry-prices-specs-terms-translations.test.ts`
     * (S11d), where Redis is real — which is the only place a claim about a
     * bust means anything.
     *
     * F-180 reversed the rule: a save used to unassign every term no field
     * named, so a term set by hand vanished with the next edit. A field owns
     * its taxonomy and nothing else, and once the field is detached nothing
     * can tell what it held from what a person set — so they stay, and the
     * direct setter (`PUT /admin/entries/{id}/terms`) is how they go.
     */
    const entryId = (await createEntry({ categories: [news, guides] })).json().entry.id;
    expect(await prisma.entryTerm.count({ where: { entryId } })).toBe(2);

    await prisma.contentTypeField.deleteMany({ where: { contentTypeId: typeId } });
    const patch = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entryId}`,
      headers: H(),
      payload: { data: {} },
    });
    expect(patch.statusCode).toBe(200);

    expect(await prisma.entryTerm.count({ where: { entryId } })).toBe(2);
  });

  it("deleting a term removes its EntryTerm rows (entry no longer classified)", async () => {
    const entryId = (await createEntry({ categories: [news, guides] })).json().entry.id;
    await prisma.term.delete({ where: { id: guides } });
    const rows = await prisma.entryTerm.findMany({ where: { entryId } });
    expect(rows.map((r) => r.termId)).toEqual([news]);
  });
});
