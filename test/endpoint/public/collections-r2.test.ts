import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { anAssetIn } = await import("../../helpers/assets.js");
const { expectError } = await import("../../helpers/contract.js");

/** Round 2 of the curated collections (#15): F-432, F-433, F-434. */
describe("GET /collections/{key} — round 2 (F-432, F-433, F-434)", () => {
  let app: FastifyInstance;
  let n = 0;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    n += 1;
  });
  const uid = () => Math.random().toString(36).slice(2, 10);
  const ip = () => `10.77.${n % 250}.${Math.floor(Math.random() * 250)}`;
  const read = (key: string, query = "") =>
    app.inject({ method: "GET", url: `/collections/${key}${query}`, remoteAddress: ip() });

  async function type() {
    return prisma.contentType.create({
      data: { key: `ct-${uid()}`, name: "CT", kind: "COLLECTION" },
    });
  }
  async function entry(
    contentTypeId: string,
    extra: Record<string, unknown> = {},
  ): Promise<{ id: string; slug: string }> {
    return prisma.entry.create({
      data: {
        contentTypeId,
        title: `Entry ${uid()}`,
        slug: `e-${uid()}`,
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
        ...extra,
      },
    });
  }
  async function rail(entryIds: string[]) {
    const collection = await prisma.collection.create({
      data: {
        key: `rail-${uid()}`,
        title: "The Rail",
        purpose: "Editor's note: keep it above the fold",
      },
    });
    await prisma.collectionItem.createMany({
      data: entryIds.map((entryId, position) => ({
        collectionId: collection.id,
        position,
        entryId,
      })),
    });
    return collection;
  }

  it("🔴 F-432: a shelf's entry carries its content type, path and image", async () => {
    const ct = await type();
    const asset = await anAssetIn("org_root");
    const e = await entry(ct.id, { seo: { canonicalPath: "/guides/boots", ogImage: asset } });
    const plain = await entry(ct.id);
    const collection = await rail([e.id, plain.id]);

    const body = (await read(collection.key)).json();
    expect(body.items[0].entry).toMatchObject({
      id: e.id,
      typeKey: ct.key,
      path: "/guides/boots",
    });
    expect(body.items[0].entry.image).toMatchObject({ id: asset });
    expect(typeof body.items[0].entry.image.url).toBe("string");
    expect(body.items[1].entry).toMatchObject({
      typeKey: ct.key,
      path: `/${plain.slug}`,
      image: null,
    });
  });

  it("R1, R2 — 🔴 a product shows its card's picture, and every entry the address the sitemap states", async () => {
    const ct = await type();
    await prisma.contentType.update({
      where: { id: ct.id },
      data: { config: { pathPattern: "/shop/{slug}" } },
    });
    const [featured, social, removed] = [
      await anAssetIn("org_root"),
      await anAssetIn("org_root"),
      await anAssetIn("org_root"),
    ];
    await prisma.asset.delete({ where: { id: removed } });
    const both = await entry(ct.id, {
      data: { featured_image: { assetId: featured } },
      seo: { ogImage: social },
    });
    const gone = await entry(ct.id, {
      data: { featured_image: { assetId: removed } },
      seo: { ogImage: social, canonicalPath: "/Special/" },
    });
    const none = await entry(ct.id);
    const collection = await rail([both.id, gone.id, none.id]);

    const items = (await read(collection.key)).json().items as {
      entry: { image: { id: string } | null; path: string };
    }[];
    expect(items.map(({ entry: one }) => [one.image?.id ?? null, one.path])).toEqual([
      [featured, `/shop/${both.slug}`],
      [social, "/special"],
      [null, `/shop/${none.slug}`],
    ]);
  });

  it("R3 — 🔴 a product says what its card says of its price, at one cost however many there are", async () => {
    const { catalogFixture } = await import("../../fixtures/catalog.js");
    const { baseCurrency } = await import("../../../src/services/currency/reference-data.js");
    const { syncReference } = await import("../../helpers/reference.js");
    const { bustCurrencyCache } =
      await import("../../../src/services/currency/currency.service.js");
    const { countQueries } = await import("../../helpers/count-queries.js");
    await catalogFixture();
    await syncReference(baseCurrency);
    await bustCurrencyCache();
    const product = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const sold = (priceCents: number) =>
      entry(product.id, { data: { price_cents: priceCents, availability: "in_stock" } });
    const lamps = [await sold(1000), await sold(2000), await sold(3000)];
    const article = await entry((await type()).id);
    const one = await rail([lamps[0]!.id, article.id]);
    const three = await rail([...lamps.map(({ id }) => id), article.id]);

    const items = (await read(three.key)).json().items as { entry: Record<string, unknown> }[];
    const cards = (
      await app.inject({
        method: "GET",
        url: `/catalog/products?ids=${lamps.map(({ id }) => id).join(",")}`,
        remoteAddress: ip(),
      })
    ).json().products as Record<string, unknown>[];
    expect(cards).toHaveLength(3);
    cards.forEach(({ price, priceFrom, pricesVary, availability }, at) => {
      expect(items[at]!.entry).toMatchObject({ price, priceFrom, pricesVary, availability });
    });
    expect(items[0]!.entry.price).toMatchObject({ amountMinor: 1000 });
    // An entry nobody sells is as it was.
    expect(Object.keys(items[3]!.entry)).not.toContain("price");

    await read(one.key);
    const single = await countQueries(() => read(one.key));
    expect(await countQueries(() => read(three.key))).toBe(single);
  });

  it("🔴 F-433: the editor's note (`purpose`) is not in the public answer", async () => {
    const ct = await type();
    const collection = await rail([(await entry(ct.id)).id]);
    const res = await read(collection.key);
    expect(res.json().collection).toEqual({ key: collection.key, title: "The Rail" });
    expect(res.body).not.toContain("Editor's note");
  });

  describe("F-434 — a member is unique per entry family", () => {
    async function sisters(contentTypeId: string) {
      const en = await entry(contentTypeId, { locale: "en" });
      const group = await prisma.entry.findUniqueOrThrow({
        where: { id: en.id },
        select: { translationGroupId: true },
      });
      const fa = await entry(contentTypeId, {
        locale: "fa",
        translationGroupId: group.translationGroupId,
      });
      return { en, fa };
    }

    it("🔴 F-434: adding the sister of a member already in the rail is a 409", async () => {
      const admin = await asAdmin(app);
      const ct = await type();
      const { en, fa } = await sisters(ct.id);
      const created = await app.inject({
        method: "POST",
        url: "/admin/collections/",
        headers: { cookie: admin.cookie },
        payload: { key: `rail-${uid()}`, title: "Rail" },
      });
      const id = created.json().collection.id as string;
      const add = (memberId: string) =>
        app.inject({
          method: "POST",
          url: `/admin/collections/${id}/items`,
          headers: { cookie: admin.cookie },
          payload: { memberType: "entry", memberId },
        });
      expect((await add(en.id)).statusCode).toBe(201);
      expectError(await add(fa.id), 409, "CONFLICT");
      expect(await prisma.collectionItem.count({ where: { collectionId: id } })).toBe(1);
    });

    it("🔴 F-434: sisters already stored twice show once in the reader's language", async () => {
      const ct = await type();
      const { en, fa } = await sisters(ct.id);
      const collection = await rail([en.id, fa.id]);
      const body = (await read(collection.key, "?locale=fa")).json();
      expect(body.items.map((i: { entry: { id: string } }) => i.entry.id)).toEqual([fa.id]);
      expect(body.total).toBe(1);
      expect(body.items[0].ordinal).toBe(1);
    });
  });
});
