import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { SAMPLE_CATALOG, sampleCatalogFixture } = await import("../fixtures/catalog.js");

// T2.6 — the M2 anchor: the whole catalog flow through HTTP, over a sample
// catalogue whose every asserted value is in `test/fixtures/catalog.ts`.

const { brands, collection } = SAMPLE_CATALOG;

describe("catalog — full flow (seed → browse → detail)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    await sampleCatalogFixture();
  });

  const get = (url: string) => app.inject({ method: "GET", url });

  it("browses the seeded catalog: filter, sort, facets, collection, and detail", async () => {
    // Full listing.
    const all = (await get("/catalog/products")).json();
    expect(all.total).toBe(3);

    // Filter by brand.
    const houseBrand = await prisma.entry.findFirstOrThrow({ where: { slug: brands.house } });
    const byBrand = (await get(`/catalog/products?brand=${houseBrand.id}`)).json();
    expect(byBrand.products.map((p: { slug: string }) => p.slug).sort()).toEqual([
      "canvas-tote-black",
      "leather-bag-black",
    ]);

    // Sort by price ascending.
    const asc = (await get("/catalog/products?sort=price_asc")).json();
    expect(asc.products[0].slug).toBe("canvas-tote-black"); // 210000 cheapest

    // Filter by facet (material canvas) + price range.
    const canvas = (
      await get("/catalog/products?attribute=material:canvas&priceMax=250000")
    ).json();
    expect(canvas.products.map((p: { slug: string }) => p.slug).sort()).toEqual([
      "canvas-shopper-white",
      "canvas-tote-black",
    ]);

    // Facets narrow to the current filter set.
    const facets = (await get(`/catalog/facets?brand=${houseBrand.id}`)).json();
    const colors = facets.attributes
      .find((a: { key: string }) => a.key === "color")
      .options.map((c: { value: string }) => c.value)
      .sort();
    expect(colors).toEqual(["black"]); // both house-brand products are black

    // Collection membership + brand page.
    const blackEdit = (await get(`/catalog/collections/${collection}`)).json();
    expect(blackEdit.products).toHaveLength(2);
    const brandPage = (await get(`/catalog/brands/${brands.house}`)).json();
    expect(brandPage.total).toBe(2);

    // Single product detail, references resolved through the M1 read.
    const detail = (await get("/catalog/products/leather-bag-black")).json();
    expect(detail).toMatchObject({
      type: "product",
      slug: "leather-bag-black",
    });
    expect(detail.fields.price_cents).toBe(320000);
    expect(detail.fields.brand).toMatchObject({ type: "brand", slug: brands.house });
  });
});
