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

// T2.4 — collections & brands API (e2e via app.inject).

describe("catalog collections & brands", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  async function entry(typeKey: string, slug: string, title: string, data: Prisma.InputJsonObject) {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: typeKey } });
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title,
        slug,
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data,
      },
    });
  }

  let collectionId: string;
  let worksId: string;

  beforeEach(async () => {
    await resetDatabase();
    await catalogFixture();

    const works = await entry("brand", "example-works", "Example Works", {});
    worksId = works.id;
    await entry("brand", "alpine-goods", "Alpine Goods", {});
    const coll = await entry("collection", "signature", "Signature", {
      cover: { url: "https://cdn.example.com/signature.jpg" },
      excerpt: "The signature edit.",
    });
    collectionId = coll.id;

    const p1 = await entry("product", "birch-30", "Birch 30", {
      brand: worksId,
      price_cents: 1500000,
      availability: "in_stock",
      featured: true,
    });
    const p2 = await entry("product", "kite-28", "Kite 28", {
      brand: worksId,
      price_cents: 900000,
      availability: "in_stock",
    });
    await entry("product", "classic-flap", "Classic Flap", {
      brand: (await prisma.entry.findFirstOrThrow({ where: { slug: "alpine-goods" } })).id,
      price_cents: 700000,
      availability: "in_stock",
    });

    // Membership edges: p1 + p2 belong to Signature.
    for (const from of [p1.id, p2.id]) {
      await prisma.entryReference.create({
        data: {
          fromEntryId: from,
          toEntryId: collectionId,
          fieldKey: "collections.collection",
          sortOrder: 0,
        },
      });
    }
  });

  const get = (url: string) => app.inject({ method: "GET", url });

  it("lists collections and brands", async () => {
    const collections = (await get("/catalog/collections")).json().collections;
    expect(collections.map((c: { slug: string }) => c.slug)).toEqual(["signature"]);
    expect(collections[0]).toMatchObject({
      title: "Signature",
      cover: { url: expect.any(String) },
    });

    const brands = (await get("/catalog/brands")).json().brands;
    expect(brands.map((b: { slug: string }) => b.slug).sort()).toEqual([
      "alpine-goods",
      "example-works",
    ]);
  });

  it("returns a collection with only its member products", async () => {
    const res = await get("/catalog/collections/signature");
    expect(res.statusCode).toBe(200);
    expect(res.json().collection).toMatchObject({ type: "collection", slug: "signature" });
    expect(
      res
        .json()
        .products.map((p: { slug: string }) => p.slug)
        .sort(),
    ).toEqual(["birch-30", "kite-28"]);
    expect(res.json().total).toBe(2);
  });

  it("returns a brand with its products", async () => {
    const res = await get("/catalog/brands/example-works");
    expect(res.statusCode).toBe(200);
    expect(res.json().brand).toMatchObject({ type: "brand", slug: "example-works" });
    expect(
      res
        .json()
        .products.map((p: { slug: string }) => p.slug)
        .sort(),
    ).toEqual(["birch-30", "kite-28"]);
  });

  it("404s an unknown collection or brand", async () => {
    expect((await get("/catalog/collections/nope")).statusCode).toBe(404);
    expect((await get("/catalog/brands/nope")).statusCode).toBe(404);
  });

  it("exposes featured products via the products filter", async () => {
    const res = await get("/catalog/products?featured=true");
    expect(res.json().products.map((p: { slug: string }) => p.slug)).toEqual(["birch-30"]);
  });
});
