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
const { expectError } = await import("../../helpers/contract.js");
const { catalogFixture } = await import("../../fixtures/catalog.js");
const { baseCurrency } = await import("../../../src/services/currency/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { resetEntryRowEstimateForTests } =
  await import("../../../src/repositories/catalog/product-query.repository.js");

/**
 * `GET /catalog/suggest`: the shop's search box while a person types. Its
 * products are the grid's `search`, so each one is the card the person lands
 * on; its collections are matched the same way.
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
const slugsOf = (res: { json: () => { products: { slug: string }[] } }) =>
  res.json().products.map((product) => product.slug);
interface Suggestions {
  collections: { id: string; slug: string; title: string }[];
  brands: { id: string; slug: string; title: string }[];
  products: { slug: string; price: unknown }[];
}
const suggest = async (q: string, extra = "") => {
  const res = await get(`/catalog/suggest?q=${encodeURIComponent(q)}${extra}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Suggestions;
};

describe("GET /catalog/suggest", () => {
  it("S1 200 — collections and products whose title holds the query, folded, products as the grid's cards", async () => {
    const bags = await publishedCollection(ids, "bags", "کیف‌ها");
    await publishedCollection(ids, "lamps", "Lamps");
    await publishedProduct(ids, { slug: "bag", title: "کیف چرمی" });
    await publishedProduct(ids, { slug: "lamp", title: "Desk Lamp" });
    await draftProduct(ids, { slug: "draft-bag", title: "کیف پیش‌نویس" });

    const found = await suggest("كيف");
    expect(found.collections).toEqual([{ id: bags.id, slug: "bags", title: "کیف‌ها" }]);
    expect(found.products.map((p) => p.slug)).toEqual(["bag"]);
    // The same card the grid answers for the same search.
    const grid = (await get(`/catalog/products?search=${encodeURIComponent("كيف")}`)).json() as {
      products: unknown[];
    };
    expect(found.products).toEqual(grid.products);

    // One letter is a real search too.
    expect((await suggest("L")).products.map((p) => p.slug)).toEqual(["lamp"]);
    expect(await suggest("nothing-like-this")).toEqual({
      collections: [],
      brands: [],
      products: [],
    });
  });

  it("S2 200 — limit bounds each list, five when omitted", async () => {
    for (let i = 0; i < 7; i += 1) {
      await publishedProduct(ids, { slug: `lamp-${i}`, title: `Lamp ${i}` });
      await publishedCollection(ids, `lamps-${i}`, `Lamps ${i}`);
    }
    const plain = await suggest("lamp");
    expect(plain.products).toHaveLength(5);
    expect(plain.collections).toHaveLength(5);
    const two = await suggest("lamp", "&limit=2");
    expect(two.products).toHaveLength(2);
    expect(two.collections.map((c) => c.slug)).toEqual(["lamps-0", "lamps-1"]);
  });

  it("S3 🔒 200 — a collection only some may read is never suggested", async () => {
    const members = await publishedCollection(ids, "lamps-members", "Lamps for members");
    await prisma.entry.update({
      where: { id: members.id },
      // The column is generated from the document's own key.
      data: { data: { requires_entitlement: "content.read" } },
    });
    const staff = await publishedCollection(ids, "lamps-staff", "Lamps for staff");
    await prisma.entry.update({ where: { id: staff.id }, data: { visibleToRoleIds: ["role-x"] } });
    const draft = await publishedCollection(ids, "lamps-draft", "Lamps draft");
    await prisma.entry.update({ where: { id: draft.id }, data: { status: "DRAFT" } });
    await publishedCollection(ids, "lamps-open", "Lamps for all");

    expect((await suggest("lamps")).collections.map((c) => c.slug)).toEqual(["lamps-open"]);
  });

  it("S4 400 — no query, an empty one, a limit out of range, an unknown parameter", async () => {
    expectError(await get("/catalog/suggest"), 400);
    expectError(await get("/catalog/suggest?q="), 400);
    expectError(await get("/catalog/suggest?q=lamp&limit=0"), 400);
    expectError(await get("/catalog/suggest?q=lamp&limit=11"), 400);
    expectError(await get("/catalog/suggest?q=lamp&sort=newest"), 400);
  });

  it("S5 400 — a one-letter query on a catalogue past the cap is bounded as the grid's is", async () => {
    await publishedProduct(ids, { slug: "lamp", title: "Desk Lamp" });
    const original = prisma.$queryRaw.bind(prisma);
    const spy = vi
      .spyOn(prisma, "$queryRaw")
      .mockImplementation(((query: { sql?: string }, ...rest: unknown[]) =>
        query?.sql?.includes("pg_class")
          ? Promise.resolve([{ estimate: 60_000 }])
          : (original as (...args: unknown[]) => unknown)(query, ...rest)) as never);
    resetEntryRowEstimateForTests();
    try {
      expectError(await get("/catalog/suggest?q=l"), 400, "BAD_REQUEST");
      expect((await suggest("lam")).products.map((p) => p.slug)).toEqual(["lamp"]);
    } finally {
      spy.mockRestore();
      resetEntryRowEstimateForTests();
    }
  });

  it("S6 a guest's answer carries the list's public directive and varies on the credential", async () => {
    const res = await get("/catalog/suggest?q=lamp");
    expect(res.headers["cache-control"]).toBe("public, max-age=60");
    expect(String(res.headers.vary)).toContain("Cookie");
  });

  it("S8 titles only: a word in a product's tagline is the grid's to find, not a suggestion; folded letters and brands still match", async () => {
    await publishedProduct(ids, {
      slug: "desk-lamp",
      title: "Desk lamp",
      data: { tagline: "walnut" },
    });
    await publishedProduct(ids, { slug: "kif", title: "کیف چرمی" });
    // The grid's search reads the tagline; the box does not.
    expect(slugsOf(await get("/catalog/products?search=walnut"))).toEqual(["desk-lamp"]);
    const walnut = (await get("/catalog/suggest?q=walnut")).json();
    expect(walnut.products).toEqual([]);

    // Arabic kaf and yeh, typed for the Persian ones, and the space folded away.
    const kif = (await get(`/catalog/suggest?q=${encodeURIComponent("كيفچرمي")}`)).json();
    expect(kif.products.map((p: { slug: string }) => p.slug)).toEqual(["kif"]);

    // The fixture's brand is suggested by its name.
    const brand = await prisma.entry.findUniqueOrThrow({ where: { id: ids.brandId } });
    const byBrand = (await get(`/catalog/suggest?q=${encodeURIComponent(brand.title)}`)).json();
    expect(byBrand.brands).toEqual([{ id: brand.id, slug: brand.slug, title: brand.title }]);
  });

  it("S7 a keystroke counts nothing, and tests the search on the collections alone", async () => {
    // Over 2 000 products whose titles all hold the word, each COUNT and each
    // search over the products' text was 70-80 ms; the box shows five cards
    // and no total, and a shop's collections are few.
    await publishedProduct(ids, { slug: "lamp-a", title: "Lamp A" });
    await publishedCollection(ids, "lamps", "Lamps");
    const sql: string[] = [];
    const original = prisma.$queryRaw.bind(prisma) as (...args: unknown[]) => unknown;
    const spy = vi.spyOn(prisma, "$queryRaw").mockImplementation(((
      query: { strings?: readonly string[] },
      ...rest: unknown[]
    ) => {
      sql.push((query.strings ?? []).join("?"));
      return original(query, ...rest);
    }) as never);
    try {
      const res = await get("/catalog/suggest?q=lamp");
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().products).toHaveLength(1);
      expect(res.json().collections).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
    expect(sql.filter((text) => /COUNT\(/i.test(text))).toEqual([]);
    const collections = sql.filter((text) => text.includes("key = 'collection'"));
    expect(collections).toHaveLength(1);
    expect(collections[0]).toMatch(/AS MATERIALIZED/);
    // Each candidate folds its title, not the title, reference and tagline: the
    // expression `entries_title_search_trgm_idx` is built on.
    expect(sql.filter((text) => text.includes("entries_search_text("))).toEqual([]);
    expect(sql.filter((text) => text.includes("text_search_normalise(title)")).length).toBe(3);
  });
});
