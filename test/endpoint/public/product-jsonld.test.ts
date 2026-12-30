import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  catalogIds,
  publishedCollection,
  publishedProduct,
  type CatalogIds,
} from "./_catalog-fixtures.js";

const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { catalogFixture } = await import("../../fixtures/catalog.js");
const { baseCurrency } = await import("../../../src/services/currency/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { regenerateSitemap } = await import("../../../src/services/seo/sitemap/shards.js");

/**
 * What a search engine is told of a product. Each figure is held to what
 * another surface says of the same product: its address to the sitemap's.
 */
let app: FastifyInstance;
let ids: CatalogIds;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await catalogFixture();
  await syncReference(baseCurrency);
  await bustCurrencyCache();
  ids = await catalogIds();
});

type Node = Record<string, unknown> & { "@type": string };
interface Page {
  seo: { jsonLd: Node[]; metaDescription: string | null };
  price: { amountMinor: number; currency: { code: string } } | null;
}
const get = async (url: string, language = "en") => {
  const res = await app.inject({ method: "GET", url, headers: { "accept-language": language } });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};
const page = (slug: string, query = "", language = "en"): Promise<Page> =>
  get(`/catalog/products/${slug}${query}`, language);
const nodeOf = (body: Page, type: string) =>
  body.seo.jsonLd.find((node) => node["@type"] === type)!;
const trailOf = (body: Page) =>
  nodeOf(body, "BreadcrumbList").itemListElement as { name: string; item: string }[];
const patterned = (id: string, pathPattern: string) =>
  prisma.contentType.update({ where: { id }, data: { config: { pathPattern } } });

/** A lamp on the shelf "Lamps", as an editor saves it. */
async function shelvedLamp() {
  const shelf = await publishedCollection(ids, "lamps", "Lamps");
  const lamp = await publishedProduct(ids, { slug: "lamp", title: "Lamp" });
  await prisma.entry.update({
    where: { id: lamp.id },
    data: { data: { ...(lamp.data as object), collections: [{ collection: shelf.id }] } },
  });
  return { lamp, shelf };
}

describe("GET /catalog/products/{slug} — what its structured data says", () => {
  it("J1 200 — 🔴 every address is the sitemap's: the product's, its offer's and each step's", async () => {
    await patterned(ids.productTypeId, "/product/{slug}");
    await patterned(ids.collectionTypeId, "/shop/{slug}");
    await prisma.contentType.updateMany({
      where: { id: { in: [ids.productTypeId, ids.collectionTypeId] } },
      data: { isRoutable: true },
    });
    await shelvedLamp();

    const body = await page("lamp");
    const product = nodeOf(body, "Product");
    const items = trailOf(body).map((step) => step.item);
    const stated = [product.url as string, items[1]!, items[2]!];
    expect(stated.map((url) => new URL(url).pathname)).toEqual([
      "/product/lamp",
      "/shop/lamps",
      "/product/lamp",
    ]);
    expect((product.offers as { url: string }).url).toBe(product.url);

    await regenerateSitemap();
    const locs = (await get("/seo/sitemap")).urls.map(({ loc }: { loc: string }) => loc);
    expect(locs).toEqual(expect.arrayContaining(stated));
  });

  it("J2 200 — 🔴 a declared address, and one composed of ancestors, are said as they are", async () => {
    const { lamp, shelf } = await shelvedLamp();
    await prisma.entry.update({
      where: { id: lamp.id },
      data: { seo: { canonicalPath: "/Special/" } },
    });
    await prisma.contentType.update({
      where: { id: ids.collectionTypeId },
      data: { config: { hierarchy: { enabled: true, composedUrls: true } } },
    });
    const hall = await publishedCollection(ids, "hall", "Hall");
    await prisma.entry.update({
      where: { id: shelf.id },
      data: { parentId: hall.id, path: `${hall.path}${shelf.id}/` },
    });
    expect(trailOf(await page("lamp")).map((step) => new URL(step.item).pathname)).toEqual([
      "/",
      "/hall/lamps",
      "/special",
    ]);
  });

  it("J3 200 — the trail starts at home, in the reader's language", async () => {
    await publishedProduct(ids, { slug: "lamp" });
    expect(trailOf(await page("lamp"))[0]!.name).toBe("Home");
    expect(trailOf(await page("lamp", "", "fa"))[0]!.name).toBe("خانه");
  });

  it("J4 200 — 🔴 a price in tomans is told in rials, an ISO code, and shown in tomans", async () => {
    const lamp = await publishedProduct(ids, { slug: "lamp" });
    await prisma.currency.create({
      data: { code: "IRT", name: "Toman", symbol: "T", minorUnit: 0, isActive: true },
    });
    await prisma.entryPrice.create({
      data: { entryId: lamp.id, currencyCode: "IRT", amountMinor: 250_000 },
    });
    await bustCurrencyCache();
    const body = await page("lamp", "?currency=IRT");
    expect(body.price).toMatchObject({ amountMinor: 250_000, currency: { code: "IRT" } });
    expect(nodeOf(body, "Product").offers).toMatchObject({
      price: "2500000",
      priceCurrency: "IRR",
    });
  });

  it("J6 200 — 🔴 a list resolves no price, so it states no offer; the product's page does", async () => {
    await publishedProduct(ids, { slug: "lamp" });
    const { entries } = await get("/content/product");
    expect(entries.map((entry: { slug: string }) => entry.slug)).toEqual(["lamp"]);
    const listed = nodeOf(entries[0], "Product");
    expect(listed.url).toBe(nodeOf(await page("lamp"), "Product").url);
    expect(listed).not.toHaveProperty("offers");
    expect(nodeOf(await page("lamp"), "Product")).toHaveProperty("offers");
  });

  it("J5 200 — 🔴 a description is taken from prose, never from a choice's value", async () => {
    await publishedProduct(ids, { slug: "bare" });
    expect((await page("bare")).seo.metaDescription).toBeNull();
    const field = await prisma.contentFieldDefinition.upsert({
      where: { key: "tagline" },
      create: { key: "tagline", label: "Tagline", type: "TEXT" },
      update: {},
    });
    await prisma.contentTypeField.upsert({
      where: { contentTypeId_fieldId: { contentTypeId: ids.productTypeId, fieldId: field.id } },
      create: { contentTypeId: ids.productTypeId, fieldId: field.id, sortOrder: 95 },
      update: {},
    });
    // A stock code is a text, and no description either.
    await publishedProduct(ids, { slug: "coded", data: { tagline: "SKU-0042" } });
    expect((await page("coded")).seo.metaDescription).toBeNull();
    await publishedProduct(ids, { slug: "told", data: { tagline: "A lamp for a hall" } });
    expect((await page("told")).seo.metaDescription).toBe("A lamp for a hall");
  });
});
