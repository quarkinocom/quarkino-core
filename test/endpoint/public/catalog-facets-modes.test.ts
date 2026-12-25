import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  catalogIds,
  draftProduct,
  publishedCollection,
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

/**
 * The facets' collections, their `total`, and the opt-in disjunctive mode.
 *
 * Every count is checked against the list it promises, as the facets' own
 * scenario does: a collection's count is the list's `total` with that
 * collection applied, and `total` is the list's `total`.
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
  await catalogFixture();
  await syncReference(baseCurrency);
  await bustCurrencyCache();
  ids = await catalogIds();
  vi.clearAllMocks();
});

const get = (url: string) => app.inject({ method: "GET", url });

interface Option {
  value: string;
  count: number;
}
interface Facets {
  brand: Option[];
  availability: Option[];
  attributes: { key: string; options: Option[] }[];
  collections: { id: string; slug: string; title: string; count: number }[];
  total: number;
}
const facets = async (query = "") => {
  const res = await get(`/catalog/facets${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Facets;
};
const listTotal = async (query: string) =>
  ((await get(`/catalog/products?${query}`)).json() as { total: number }).total;
const counts = (options: Option[]) =>
  Object.fromEntries(options.map((option) => [option.value, option.count]));
const colours = (f: Facets) => counts(f.attributes.find((a) => a.key === "color")!.options);

async function inCollection(productId: string, collectionId: string) {
  await prisma.entryReference.create({
    data: { fromEntryId: productId, toEntryId: collectionId, fieldKey: "collections.collection" },
  });
}

/** Three black, two blue; two in the spring edit, one in the winter one, one in both. */
async function shelf() {
  const spring = await publishedCollection(ids, "spring", "Spring");
  const winter = await publishedCollection(ids, "winter", "Winter");
  const b1 = await publishedProduct(ids, { slug: "b1", color: "black" });
  const b2 = await publishedProduct(ids, { slug: "b2", color: "black" });
  await publishedProduct(ids, { slug: "b3", color: "black", availability: "sold" });
  const u1 = await publishedProduct(ids, { slug: "u1", color: "blue" });
  await publishedProduct(ids, { slug: "u2", color: "blue" });
  await inCollection(b1.id, spring.id);
  await inCollection(u1.id, spring.id);
  await inCollection(b2.id, winter.id);
  await inCollection(b1.id, winter.id);
  return { spring, winter };
}

describe("GET /catalog/facets — collections and total, counted as the list is", () => {
  it("F1 200 — each collection with how many matching products it holds; total is the list's", async () => {
    const { spring, winter } = await shelf();
    // A draft in a collection is not counted, and a draft collection is not named.
    const draft = await draftProduct(ids, { slug: "draft", color: "black" });
    await inCollection(draft.id, spring.id);
    const hidden = await publishedCollection(ids, "hidden", "Hidden");
    await prisma.entry.update({ where: { id: hidden.id }, data: { status: "DRAFT" } });
    const u2 = await prisma.entry.findFirstOrThrow({ where: { slug: "u2" } });
    await inCollection(u2.id, hidden.id);

    for (const query of ["", "attribute=color:black", "availability=in_stock"]) {
      const f = await facets(query ? `?${query}` : "");
      expect(f.total, query).toBe(await listTotal(query));
      expect(f.collections.map((c) => c.slug)).not.toContain("hidden");
      for (const c of f.collections) {
        expect(c.count, `${query} ${c.slug}`).toBe(
          await listTotal(`${query}${query ? "&" : ""}collectionId=${c.id}`),
        );
      }
    }
    const plain = await facets();
    expect(plain.total).toBe(5);
    // Equal counts in id order, which is not the test's to fix: sorted by slug here.
    expect([...plain.collections].sort((a, b) => a.slug.localeCompare(b.slug))).toEqual([
      { id: spring.id, slug: "spring", title: "Spring", count: 2 },
      { id: winter.id, slug: "winter", title: "Winter", count: 2 },
    ]);
    expect((await facets("?attribute=color:blue")).collections).toEqual([
      { id: spring.id, slug: "spring", title: "Spring", count: 1 },
    ]);
  });

  it("F2 200 — nothing matching: total 0 and no collections, the families still present", async () => {
    await shelf();
    const f = await facets("?search=nothing-matches-this");
    expect(f).toMatchObject({ total: 0, collections: [], brand: [], availability: [] });
  });
});

describe("GET /catalog/facets?facetMode=disjunctive — each group ignores its own filter", () => {
  it("F3 200 — the default keeps today's counts; disjunctive counts each group without its own filter", async () => {
    const { spring } = await shelf();

    // Default: every count is over the products all the filters match.
    const narrowed = await facets("?attribute=color:black");
    expect(colours(narrowed)).toEqual({ black: 3 });
    expect(narrowed).toEqual(await facets("?attribute=color:black&facetMode=default"));

    // Disjunctive: the colour counts ignore the colour filter, and the other
    // groups keep it.
    const either = await facets("?attribute=color:black&facetMode=disjunctive");
    expect(colours(either)).toEqual({ black: 3, blue: 2 });
    expect(counts(either.availability)).toEqual(counts(narrowed.availability));
    expect(either.total).toBe(3);
    expect(either.total).toBe(await listTotal("attribute=color:black"));

    // A count in disjunctive mode is what ticking that value as well would add:
    // the list for that value, with every other group's filter.
    const two = await facets(
      `?attribute=color:black&availability=in_stock&collectionId=${spring.id}&facetMode=disjunctive`,
    );
    expect(colours(two)).toEqual({
      black: await listTotal(
        `attribute=color:black&availability=in_stock&collectionId=${spring.id}`,
      ),
      blue: await listTotal(`attribute=color:blue&availability=in_stock&collectionId=${spring.id}`),
    });
    expect(counts(two.availability)).toEqual({
      in_stock: await listTotal(
        `attribute=color:black&availability=in_stock&collectionId=${spring.id}`,
      ),
    });
    for (const c of two.collections) {
      expect(c.count, c.slug).toBe(
        await listTotal(`attribute=color:black&availability=in_stock&collectionId=${c.id}`),
      );
    }
    expect(two.collections.map((c) => c.slug).sort()).toEqual(["spring", "winter"]);
  });

  it("F4 200 — the two modes are cached apart: a disjunctive answer is never served for a default request", async () => {
    await shelf();
    const disjunctive = await facets("?attribute=color:black&facetMode=disjunctive");
    const plain = await facets("?attribute=color:black");
    expect(colours(disjunctive)).toEqual({ black: 3, blue: 2 });
    expect(colours(plain)).toEqual({ black: 3 });
  });

  it("F6 200 — availability ticked: disjunctive counts what is sold too, the colours keep the filter", async () => {
    await shelf();
    const plain = await facets("?availability=in_stock");
    expect(counts(plain.availability)).toEqual({ in_stock: 4 });
    const either = await facets("?availability=in_stock&facetMode=disjunctive");
    expect(counts(either.availability)).toEqual({
      in_stock: await listTotal("availability=in_stock"),
      sold: await listTotal("availability=sold"),
    });
    expect(counts(either.availability).sold).toBe(1);
    // The other groups keep the availability filter: the sold black one is not counted.
    expect(colours(either)).toEqual({ black: 2, blue: 2 });
    expect(either.total).toBe(4);
  });

  it("F5 400 — an unknown mode, and a mode on the product list", async () => {
    expect((await get("/catalog/facets?facetMode=or")).statusCode).toBe(400);
    expect((await get("/catalog/products?facetMode=disjunctive")).statusCode).toBe(400);
  });
});
