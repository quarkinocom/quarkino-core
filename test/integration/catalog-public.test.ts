import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { catalogFixture } = await import("../fixtures/catalog.js");
const { baseCurrency } = await import("../../src/services/currency/reference-data.js");
const { syncReference } = await import("../helpers/reference.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");

// T2.3 — the public catalog API (e2e via app.inject).

describe("public catalog API", () => {
  let app: FastifyInstance;
  let productTypeId: string;
  let worksId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  async function publishedProduct(slug: string, title: string, data: Prisma.InputJsonObject) {
    return prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title,
        slug,
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data,
      },
    });
  }

  beforeEach(async () => {
    await resetDatabase();
    await catalogFixture();
    // The instance's own currency (M29 T29.9): a price is denominated, not
    // implied, and the JSON-LD Offer states whatever this says.
    await syncReference(baseCurrency);
    // The currency registry is cached in Redis, which is SHARED across test
    // files — bust it after seeding so this file never reads another file's
    // "no currencies configured" state.
    await bustCurrencyCache();
    productTypeId = (await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } })).id;
    const brandType = await prisma.contentType.findUniqueOrThrow({ where: { key: "brand" } });
    const works = await prisma.entry.create({
      data: {
        contentTypeId: brandType.id,
        title: "Example Works",
        slug: "example-works",
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
      },
    });
    worksId = works.id;

    await publishedProduct("birch-30", "Birch 30", {
      brand: worksId,
      price_cents: 1500000,
      compare_at_cents: 1800000,
      availability: "in_stock",
      color: "black",
      product_media: [
        {
          image: { url: "https://cdn.example.com/birch.jpg", alt: "Birch" },
          role: "product",
          sort: 0,
        },
      ],
    });
    await publishedProduct("kite-28", "Kite 28", {
      brand: worksId,
      price_cents: 900000,
      availability: "in_stock",
      color: "brown",
    });
    // A draft piece must never surface publicly.
    await prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: "Secret",
        slug: "secret",
        locale: "en",
        status: "DRAFT",
        data: { brand: worksId, price_cents: 100 },
      },
    });
  });

  const get = (url: string) => app.inject({ method: "GET", url });

  it("lists product cards with brand name, price, sale flag, and image", async () => {
    const res = await get("/catalog/products");
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toContain("max-age");
    expect(res.headers["set-cookie"]).toBeUndefined();

    const body = res.json();
    expect(body.total).toBe(2); // draft excluded
    const birch = body.products.find((p: { slug: string }) => p.slug === "birch-30");
    expect(birch).toMatchObject({
      brand: { id: worksId, name: "Example Works" },
      priceCents: 1500000,
      compareAtCents: 1800000,
      onSale: true,
      availability: "in_stock",
      image: { url: "https://cdn.example.com/birch.jpg", alt: "Birch" },
    });
  });

  it("filters and sorts via query params", async () => {
    const asc = await get("/catalog/products?sort=price_asc");
    expect(asc.json().products.map((p: { slug: string }) => p.slug)).toEqual([
      "kite-28",
      "birch-30",
    ]);
    const black = await get("/catalog/products?attribute=color:black");
    expect(black.json().products.map((p: { slug: string }) => p.slug)).toEqual(["birch-30"]);
  });

  it("returns facets with brand names + counts", async () => {
    const res = await get("/catalog/facets");
    expect(res.statusCode).toBe(200);
    const brands = res.json().brand;
    expect(brands.find((b: { label: string }) => b.label === "Example Works")?.count).toBe(2);
  });

  it("serves a single published product and 404s a draft/unknown", async () => {
    const res = await get("/catalog/products/birch-30");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ type: "product", slug: "birch-30" });
    expect(res.json().fields.price_cents).toBe(1500000);

    // T8.4 — the product carries Product + BreadcrumbList JSON-LD.
    const jsonLd = res.json().seo.jsonLd as Record<string, unknown>[];
    const product = jsonLd.find((n) => n["@type"] === "Product");
    expect(product).toBeTruthy();
    expect((product!.offers as Record<string, unknown>).price).toBe("15000.00");
    expect((product!.offers as Record<string, unknown>).priceCurrency).toBe("EUR");
    const breadcrumb = jsonLd.find((n) => n["@type"] === "BreadcrumbList");
    expect(breadcrumb).toBeTruthy();
    const trail = breadcrumb!.itemListElement as { name: string }[];
    expect(trail[0]?.name).toBe("Home");
    expect(trail.at(-1)!.name).toBeTruthy();

    expect((await get("/catalog/products/secret")).statusCode).toBe(404);
    expect((await get("/catalog/products/nope")).statusCode).toBe(404);
  });

  it("rejects an invalid sort value (400)", async () => {
    expect((await get("/catalog/products?sort=bogus")).statusCode).toBe(400);
  });
});
