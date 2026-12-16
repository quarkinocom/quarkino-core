import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createContentType, attachField } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");

// T1.8 — public read API (e2e via app.inject).

describe("public content read API", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let landingId: string;
  let heroId: string;
  let headerId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  async function attach(typeId: string, fieldId: string, sortOrder: number, required = false) {
    await attachField(typeId, { fieldId, sortOrder, required, labelOverride: null, group: null });
  }

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({ data: { email: "admin@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    const landing = await createContentType({
      key: "landing",
      name: "Landing",
      kind: "COLLECTION",
    });
    landingId = landing.id;
    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    const related = await createContentField({
      key: "related",
      label: "Related",
      type: "REFERENCE",
      config: { refContentTypeKey: "landing" },
    });
    await attach(landing.id, headline.id, 0, true);
    await attach(landing.id, related.id, 1);

    const hero = await createContentType({ key: "hero", name: "Hero", kind: "BLOCK" });
    heroId = hero.id;
    const heroHeadline = await createContentField({
      key: "heading",
      label: "Heading",
      type: "TEXT",
    });
    await attach(hero.id, heroHeadline.id, 0, true);

    const header = await createContentType({ key: "header", name: "Header", kind: "SINGLETON" });
    headerId = header.id;
    const brand = await createContentField({ key: "brand", label: "Brand", type: "TEXT" });
    await attach(header.id, brand.id, 0, true);
  });

  const H = () => ({ cookie: adminCookie });
  const adminCreate = (payload: Record<string, unknown>) =>
    app
      .inject({ method: "POST", url: "/admin/entries", headers: H(), payload })
      .then((r) => r.json().entry);
  const publish = (id: string) =>
    app.inject({ method: "POST", url: `/admin/entries/${id}/publish`, headers: H() });
  const pubGet = (url: string) => app.inject({ method: "GET", url });

  it("serves a published entry with resolved references and ordered blocks", async () => {
    const target = await adminCreate({
      contentTypeId: landingId,
      title: "Target",
      slug: "target",
      data: { headline: "T" },
    });
    await publish(target.id);

    const home = await adminCreate({
      contentTypeId: landingId,
      title: "Home",
      slug: "home",
      data: { headline: "Home", related: target.id },
    });
    await app.inject({
      method: "POST",
      url: `/admin/entries/${home.id}/blocks`,
      headers: H(),
      payload: { blockTypeId: heroId, data: { heading: "Hero one" } },
    });
    await publish(home.id);

    const res = await pubGet("/content/landing/home");
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toContain("max-age");
    expect(res.headers["set-cookie"]).toBeUndefined();

    const body = res.json();
    expect(body).toMatchObject({ type: "landing", slug: "home", title: "Home" });
    expect(body.fields.headline).toBe("Home");
    expect(body.fields.related).toMatchObject({
      id: target.id,
      type: "landing",
      slug: "target",
      title: "Target",
    });
    expect(body.blocks).toHaveLength(1);
    expect(body.blocks[0]).toMatchObject({ type: "hero", fields: { heading: "Hero one" } });
  });

  it("resolves SEO: falls back to the title with no seo, and returns explicit seo", async () => {
    const plain = await adminCreate({
      contentTypeId: landingId,
      title: "Plain Home",
      slug: "plain",
      data: { headline: "A headline that becomes the description" },
    });
    await publish(plain.id);
    const plainSeo = (await pubGet("/content/landing/plain")).json().seo;
    expect(plainSeo).toMatchObject({
      metaTitle: "Plain Home", // ← title fallback
      metaDescription: "A headline that becomes the description", // ← first text field
      noindex: false,
      keywords: [],
    });

    const tuned = await adminCreate({
      contentTypeId: landingId,
      title: "Tuned",
      slug: "tuned",
      data: { headline: "h" },
      seo: { metaTitle: "Tuned · Demo Site", noindex: true, keywords: ["silk", "scarf"] },
    });
    await publish(tuned.id);
    const tunedSeo = (await pubGet("/content/landing/tuned")).json().seo;
    expect(tunedSeo).toMatchObject({
      metaTitle: "Tuned · Demo Site",
      noindex: true,
      keywords: ["silk", "scarf"],
    });
  });

  it("resolves a reference to a since-unpublished target as null", async () => {
    // Publish the target so the referrer can pass the publish guard, then pull
    // the target back to DRAFT — the public read must not leak it.
    const target = await adminCreate({
      contentTypeId: landingId,
      title: "U",
      slug: "u",
      data: { headline: "U" },
    });
    await publish(target.id);
    const referrer = await adminCreate({
      contentTypeId: landingId,
      title: "R",
      slug: "r",
      data: { headline: "R", related: target.id },
    });
    await publish(referrer.id);
    await app.inject({
      method: "POST",
      url: `/admin/entries/${target.id}/unpublish`,
      headers: H(),
    });

    const body = (await pubGet("/content/landing/r")).json();
    expect(body.fields.related).toBeNull();
  });

  it("404s for a draft, an unknown slug, and an unknown type", async () => {
    const draft = await adminCreate({
      contentTypeId: landingId,
      title: "D",
      slug: "draft",
      data: { headline: "D" },
    });
    expect((await pubGet(`/content/landing/draft`)).statusCode).toBe(404);
    expect(draft.status).toBe("DRAFT");
    expect((await pubGet("/content/landing/missing")).statusCode).toBe(404);
    expect((await pubGet("/content/nosuchtype/x")).statusCode).toBe(404);
  });

  it("serves a singleton, and 404s a non-singleton via the singleton route", async () => {
    const entry = await adminCreate({
      contentTypeId: headerId,
      title: "Site header",
      slug: "header",
      data: { brand: "Demo Site" },
    });
    await publish(entry.id);

    const res = await pubGet("/content/singletons/header");
    expect(res.statusCode).toBe(200);
    expect(res.json().fields.brand).toBe("Demo Site");

    expect((await pubGet("/content/singletons/landing")).statusCode).toBe(404);
  });

  it("lists only published entries, paginated", async () => {
    for (let i = 0; i < 3; i++) {
      const e = await adminCreate({
        contentTypeId: landingId,
        title: `P${i}`,
        slug: `p${i}`,
        data: { headline: `h${i}` },
        sortOrder: i,
      });
      if (i < 2) await publish(e.id); // p0, p1 published; p2 stays draft
    }

    const all = await pubGet("/content/landing");
    expect(all.json().total).toBe(2);
    expect(all.json().entries.map((e: { slug: string }) => e.slug)).toEqual(["p0", "p1"]);

    const page = await pubGet("/content/landing?page=1&pageSize=1");
    expect(page.json().entries).toHaveLength(1);
    expect(page.json().pageSize).toBe(1);
  });
});
