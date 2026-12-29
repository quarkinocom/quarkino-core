import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  catalogIds,
  draftProduct,
  publishedProduct,
  type CatalogIds,
} from "./_catalog-fixtures.js";

const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { catalogFixture } = await import("../../fixtures/catalog.js");
const { baseCurrency } = await import("../../../src/services/currency/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { bustCatalogFacets } = await import("../../../src/lib/cache/catalog-facets-cache.js");
const { bustTaxonomy } = await import("../../../src/lib/cache/taxonomy-cache.js");

/** The catalogue by category (#64): the grid, and the counts its menu shows. */

let app: FastifyInstance;
let ids: CatalogIds;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await catalogFixture();
  await syncReference(baseCurrency);
  await bustCurrencyCache();
  await bustCatalogFacets();
  ids = await catalogIds();
});

const get = (url: string) => app.inject({ method: "GET", url });
const slugs = async (query: string) => {
  const res = await get(`/catalog/products?${query}`);
  expect(res.statusCode, res.body).toBe(200);
  const body = res.json() as { products: { slug: string }[]; total: number };
  expect(body.total).toBe(body.products.length);
  return body.products.map((p) => p.slug).sort();
};
interface Category {
  id: string;
  slug: string;
  name: string;
  parentId: string | null;
  depth: number;
  count: number;
}
const categories = async (query = "") => {
  const res = await get(`/catalog/facets${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { categories: Category[] }).categories;
};
const counts = (list: Category[]) => Object.fromEntries(list.map((c) => [c.slug, c.count]));

async function vocabulary(
  key: string,
  data: { hierarchical?: boolean; isActive?: boolean; contentTypeKeys?: string[] } = {},
) {
  return prisma.taxonomy.create({
    data: { key, name: key, contentTypeKeys: ["product"], ...data },
  });
}
async function term(
  taxonomyId: string,
  slug: string,
  parent: { id: string; path: string; depth: number } | null = null,
  data: { isActive?: boolean; sortOrder?: number } = {},
) {
  return prisma.term.create({
    data: {
      taxonomyId,
      slug,
      name: slug.toUpperCase(),
      parentId: parent?.id ?? null,
      path: parent ? `${parent.path}${parent.id}/` : "/",
      depth: parent ? parent.depth + 1 : 0,
      ...data,
    },
  });
}
const file = (entryId: string, ...termIds: string[]) =>
  prisma.entryTerm.createMany({ data: termIds.map((termId) => ({ entryId, termId })) });

/**
 * bags → totes → canvas, bags → clutches; shoes. `both` is in totes and in
 * clutches, so bags holds it once.
 */
async function shop() {
  const v = await vocabulary("category");
  const bags = await term(v.id, "bags", null, { sortOrder: 1 });
  const totes = await term(v.id, "totes", bags, { sortOrder: 1 });
  const canvas = await term(v.id, "canvas", totes);
  const clutches = await term(v.id, "clutches", bags, { sortOrder: 2 });
  const shoes = await term(v.id, "shoes", null, { sortOrder: 2 });
  const make = (slug: string, color = "black") => publishedProduct(ids, { slug, color });
  await file((await make("p-bag")).id, bags.id);
  await file((await make("p-canvas", "blue")).id, canvas.id);
  await file((await make("p-both")).id, totes.id, clutches.id);
  await file((await make("p-shoe")).id, shoes.id);
  await make("p-unfiled");
  await file((await draftProduct(ids, { slug: "p-draft" })).id, canvas.id);
  return { v, bags, totes, canvas, clutches, shoes };
}

/** A TAXONOMY field of the product type that names a vocabulary, readable by all or not. */
async function fieldNaming(taxonomyKey: string, readPermission: string | null) {
  const field = await prisma.contentFieldDefinition.create({
    data: { key: taxonomyKey, label: taxonomyKey, type: "TAXONOMY", config: { taxonomyKey } },
  });
  await prisma.contentTypeField.create({
    data: { contentTypeId: ids.productTypeId, fieldId: field.id, sortOrder: 900, readPermission },
  });
}

describe("GET /catalog/products — ?category= (#64)", () => {
  it("K1 200: a category holds what is filed under it and under every category below it", async () => {
    await shop();
    expect(await slugs("category=bags")).toEqual(["p-bag", "p-both", "p-canvas"]);
    expect(await slugs("category=totes")).toEqual(["p-both", "p-canvas"]);
    expect(await slugs("category=canvas")).toEqual(["p-canvas"]);
    // Several are any of them, and the other filters still narrow.
    expect(await slugs("category=canvas&category=shoes")).toEqual(["p-canvas", "p-shoe"]);
    expect(await slugs("category=bags&attribute=color:black")).toEqual(["p-bag", "p-both"]);
  });

  it("K2 200: an unknown category is an empty list, and beside a known one adds nothing", async () => {
    await shop();
    expect(await slugs("category=nothing-here")).toEqual([]);
    expect(await slugs("category=nothing-here&category=shoes")).toEqual(["p-shoe"]);
    const facets = await get("/catalog/facets?category=nothing-here");
    expect(facets.json()).toMatchObject({ total: 0, categories: [] });
  });

  it("K3 200: a retired category, and everything below it, is neither matched nor counted", async () => {
    const { totes } = await shop();
    await prisma.term.update({ where: { id: totes.id }, data: { isActive: false } });
    await bustTaxonomy("category");
    expect(await slugs("category=totes")).toEqual([]);
    expect(await slugs("category=canvas")).toEqual([]);
    // `p-both` is in clutches too; `p-canvas` is only under the retired one.
    expect(await slugs("category=bags")).toEqual(["p-bag", "p-both"]);
    expect(counts(await categories())).toEqual({ bags: 2, clutches: 1, shoes: 1 });
  });

  it("K4 200: only an active, hierarchical vocabulary that classifies products has categories", async () => {
    const p = await publishedProduct(ids, { slug: "p" });
    const tags = await vocabulary("tag", { hierarchical: false });
    const off = await vocabulary("old", { isActive: false });
    const blog = await vocabulary("blog", { contentTypeKeys: ["brand"] });
    const any = await vocabulary("any", { contentTypeKeys: [] });
    for (const [v, slug] of [
      [tags, "tagged"],
      [off, "retired"],
      [blog, "blogged"],
      [any, "general"],
    ] as const) {
      await file(p.id, (await term(v.id, slug)).id);
    }
    for (const slug of ["tagged", "retired", "blogged"]) {
      expect(await slugs(`category=${slug}`), slug).toEqual([]);
    }
    expect(await slugs("category=general")).toEqual(["p"]);
    expect(counts(await categories())).toEqual({ general: 1 });
  });

  it("K5 200: a vocabulary only a withheld field names is no category: the filter would tell its value", async () => {
    const p = await publishedProduct(ids, { slug: "p" });
    const v = await vocabulary("margin_band");
    await file(p.id, (await term(v.id, "low")).id);
    expect(await slugs("category=low")).toEqual(["p"]);
    await fieldNaming("margin_band", "entries.price.update");
    await bustCatalogFacets();
    expect(await slugs("category=low")).toEqual([]);
    expect(await categories()).toEqual([]);
  });

  it("K11 200: a vocabulary the product's own field names has categories, whatever types it lists", async () => {
    const p = await publishedProduct(ids, { slug: "p" });
    const v = await vocabulary("department", { contentTypeKeys: ["brand"] });
    await file(p.id, (await term(v.id, "outdoor")).id);
    expect(await slugs("category=outdoor")).toEqual([]);
    await fieldNaming("department", null);
    await bustCatalogFacets();
    expect(await slugs("category=outdoor")).toEqual(["p"]);
    expect(counts(await categories())).toEqual({ outdoor: 1 });
  });

  it("K6 400: more than twenty categories", async () => {
    const many = Array.from({ length: 21 }, (_, i) => `category=c${i}`).join("&");
    expect((await get(`/catalog/products?${many}`)).statusCode).toBe(400);
  });
});

describe("GET /catalog/facets — categories (#64)", () => {
  it("K7 200: a flat tree, parents first; each count is the list's total for that category", async () => {
    const { bags, totes } = await shop();
    const all = await categories();
    expect(all.map((c) => [c.slug, c.depth, c.count])).toEqual([
      ["bags", 0, 3],
      ["totes", 1, 2],
      ["canvas", 2, 1],
      ["clutches", 1, 1],
      ["shoes", 0, 1],
    ]);
    expect(all[2]).toMatchObject({ name: "CANVAS", taxonomyKey: "category", parentId: totes.id });
    expect(all[1]!.parentId).toBe(bags.id);
    for (const query of ["", "attribute=color:black", "attribute=color:blue"]) {
      for (const c of await categories(query ? `?${query}` : "")) {
        expect(c.count, `${query} ${c.slug}`).toBe(
          (await slugs(`${query}&category=${c.slug}`)).length,
        );
      }
    }
    // Narrowed with the grid, and one that holds nothing is not named.
    expect(counts(await categories("?attribute=color:blue"))).toEqual({
      bags: 1,
      totes: 1,
      canvas: 1,
    });
  });

  it("K8 200: disjunctive counts leave the category filter out; the default keeps it", async () => {
    await shop();
    expect(counts(await categories("?category=shoes"))).toEqual({ shoes: 1 });
    expect(counts(await categories("?category=shoes&facetMode=disjunctive"))).toEqual({
      bags: 3,
      totes: 2,
      canvas: 1,
      clutches: 1,
      shoes: 1,
    });
  });

  it("K9 200: a category whose only products a guest may not open is not named to one", async () => {
    const { shoes } = await shop();
    await prisma.entry.updateMany({
      where: { terms: { some: { termId: shoes.id } } },
      data: { data: { requires_entitlement: "members" } },
    });
    expect(await slugs("category=shoes")).toEqual([]);
    expect((await categories()).map((c) => c.slug)).not.toContain("shoes");
  });

  it("K10 200: the name is in the reader's language", async () => {
    const { shoes } = await shop();
    await prisma.translation.create({
      data: { entityType: "term", entityId: shoes.id, field: "name", locale: "fa", value: "کفش" },
    });
    const res = await app.inject({
      method: "GET",
      url: "/catalog/facets",
      headers: { "accept-language": "fa" },
    });
    const list = (res.json() as { categories: Category[] }).categories;
    expect(list.find((c) => c.slug === "shoes")!.name).toBe("کفش");
    expect((await categories()).find((c) => c.slug === "shoes")!.name).toBe("SHOES");
  });
});
