import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { catalogFixture } from "../fixtures/catalog.js";
import {
  getProductFacets,
  searchProducts,
} from "../../src/services/catalog/product-query.service.js";
import {
  attributeDimension,
  facetProducts,
} from "../../src/repositories/catalog/product-query.repository.js";
import { facetsFor } from "../../src/services/content/filters/registry.js";
import { ENTRY_ENTITLEMENT_FIELD } from "../../src/services/membership/content-gate.js";
import { createPlan, createPlanCategory } from "../../src/services/membership/plan.service.js";
import { activate } from "../../src/services/membership/subscription.service.js";
import { bustEntitlements } from "../../src/lib/cache/entitlement-cache.js";
import { bustCatalogFacets } from "../../src/lib/cache/catalog-facets-cache.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

// T2.2 — the product query layer (filter/sort/search/paginate + facets).

let productTypeId: string;
let worksId: string;
let alpineId: string;
let collectionId: string;

async function brand(title: string, slug: string): Promise<string> {
  const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "brand" } });
  const b = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title,
      slug,
      locale: "en",
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: {},
    },
  });
  return b.id;
}

async function product(slug: string, title: string, data: Prisma.InputJsonObject): Promise<string> {
  const p = await prisma.entry.create({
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
  return p.id;
}

beforeEach(async () => {
  await resetDatabase();
  await catalogFixture();
  productTypeId = (await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } })).id;

  worksId = await brand("Example Works", "example-works");
  alpineId = await brand("Alpine Goods", "alpine-goods");
  const collType = await prisma.contentType.findUniqueOrThrow({ where: { key: "collection" } });
  const coll = await prisma.entry.create({
    data: {
      contentTypeId: collType.id,
      title: "Signature",
      slug: "signature",
      locale: "en",
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: {},
    },
  });
  collectionId = coll.id;

  const p1 = await product("birch-30", "Birch 30", {
    brand: worksId,
    price_cents: 1500000,
    compare_at_cents: 1800000,
    color: "black",
    material: "leather",
    // Stored, and not a facet: the fixture does not mark it, so nothing counts it.
    condition: "excellent",
    availability: "in_stock",
    featured: true,
    reference: "REF-1",
  });
  await product("kite-28", "Kite 28", {
    brand: worksId,
    price_cents: 900000,
    color: "brown",
    availability: "in_stock",
    reference: "REF-2",
  });
  await product("classic-flap", "Classic Flap", {
    brand: alpineId,
    price_cents: 700000,
    color: "beige",
    availability: "sold",
    reference: "REF-3",
  });
  await product("boy-bag", "Boy Bag", {
    brand: alpineId,
    price_cents: 1200000,
    color: "black",
    availability: "reserved",
    featured: true,
    reference: "REF-4",
  });

  // Membership edge: Birch belongs to the Signature collection.
  await prisma.entryReference.create({
    data: {
      fromEntryId: p1,
      toEntryId: collectionId,
      fieldKey: "collections.collection",
      sortOrder: 0,
    },
  });
});

/** The colour facet's options, from the product type's own fields (#1286). */
const colour = (facets: Awaited<ReturnType<typeof getProductFacets>>) =>
  facets.attributes.find((a) => a.key === "color")?.options ?? [];

describe("product query layer", () => {
  it("filters by brand", async () => {
    const res = await searchProducts({ brand: worksId });
    expect(res.total).toBe(2);
    expect(res.rows.every((r) => r.data.brand === worksId)).toBe(true);
  });

  it("filters by price range on the selling price", async () => {
    const res = await searchProducts({ priceMin: 1000000, priceMax: 1600000 });
    expect(res.rows.map((r) => r.slug).sort()).toEqual(["birch-30", "boy-bag"]);
  });

  it("filters onSale (compare_at > price)", async () => {
    const res = await searchProducts({ onSale: true });
    expect(res.rows.map((r) => r.slug)).toEqual(["birch-30"]);
  });

  it("filters by a facet (color) and availability", async () => {
    expect((await searchProducts({ attribute: "color:black" })).total).toBe(2);
    expect((await searchProducts({ availability: "sold" })).rows.map((r) => r.slug)).toEqual([
      "classic-flap",
    ]);
  });

  it("filters by collection membership", async () => {
    const res = await searchProducts({ collectionId });
    expect(res.rows.map((r) => r.slug)).toEqual(["birch-30"]);
  });

  it("sorts by price ascending and descending", async () => {
    const asc = await searchProducts({ sort: "price_asc" });
    expect(asc.rows.map((r) => r.data.price_cents)).toEqual([700000, 900000, 1200000, 1500000]);
    const desc = await searchProducts({ sort: "price_desc" });
    expect(desc.rows.map((r) => r.data.price_cents)).toEqual([1500000, 1200000, 900000, 700000]);
  });

  it("searches by title and reference (case-insensitive)", async () => {
    expect((await searchProducts({ search: "birch" })).rows.map((r) => r.slug)).toEqual([
      "birch-30",
    ]);
    expect((await searchProducts({ search: "ref-3" })).rows.map((r) => r.slug)).toEqual([
      "classic-flap",
    ]);
  });

  it("paginates deterministically", async () => {
    const page1 = await searchProducts({ sort: "price_asc", page: 1, pageSize: 2 });
    const page2 = await searchProducts({ sort: "price_asc", page: 2, pageSize: 2 });
    expect(page1.total).toBe(4);
    expect(page1.rows.map((r) => r.slug)).toEqual(["classic-flap", "kite-28"]);
    expect(page2.rows.map((r) => r.slug)).toEqual(["boy-bag", "birch-30"]);
    expect(page1.pageSize).toBe(2);
  });

  it("is injection-safe: a malicious filter value matches nothing and never errors", async () => {
    const res = await searchProducts({ brand: "' OR 1=1 --" });
    expect(res.total).toBe(0);
  });

  it("never returns draft/soft-deleted products", async () => {
    await product("draft-piece", "Draft piece", { brand: worksId, price_cents: 100 }).then((id) =>
      prisma.entry.update({ where: { id }, data: { status: "DRAFT", publishedAt: null } }),
    );
    const res = await searchProducts({});
    expect(res.rows.map((r) => r.slug)).not.toContain("draft-piece");
    expect(res.total).toBe(4);
  });

  it("computes facets with brand names + dimension counts", async () => {
    const facets = await getProductFacets({});
    const brands = Object.fromEntries(facets.brand.map((b) => [b.label, b.count]));
    expect(brands).toMatchObject({ "Example Works": 2, "Alpine Goods": 2 });
    const avail = Object.fromEntries(facets.availability.map((a) => [a.value, a.count]));
    expect(avail).toMatchObject({ in_stock: 2, sold: 1, reserved: 1 });
    const colors = Object.fromEntries(colour(facets).map((c) => [c.value, c.count]));
    expect(colors.black).toBe(2);
  });

  it("facets reflect the current filter set", async () => {
    const facets = await getProductFacets({ brand: worksId });
    const colors = colour(facets)
      .map((c) => c.value)
      .sort();
    expect(colors).toEqual(["black", "brown"]); // only Example Works colors
  });

  /** The fixture's facet fields (`facet: true` in `test/fixtures/catalog.ts`). */
  const ATTRIBUTE_KEYS = ["color", "material"] as const;

  /**
   * The counts, recomputed from the rows themselves: every published, live,
   * ungated product, grouped by each dimension's JSON key. An oracle that does
   * not share a line of SQL with the code under test.
   */
  async function countedByHand(narrow: (data: Record<string, unknown>) => boolean) {
    const rows = await prisma.entry.findMany({
      where: { contentTypeId: productTypeId, status: "PUBLISHED", deletedAt: null },
      select: { data: true },
    });
    const docs = rows
      .map((r) => r.data as Record<string, unknown>)
      .filter((d) => d.requires_entitlement == null && narrow(d));
    const expected: Record<string, { value: string; count: number }[]> = {};
    for (const { key, jsonKey } of [
      ...facetsFor({ surface: "catalog_list", contentTypeKey: "product" }),
      ...ATTRIBUTE_KEYS.map((field) => ({ key: attributeDimension(field), jsonKey: field })),
    ]) {
      const counts = new Map<string, number>();
      for (const doc of docs) {
        const value = doc[jsonKey!];
        if (value == null) continue;
        counts.set(String(value), (counts.get(String(value)) ?? 0) + 1);
      }
      expected[key] = [...counts]
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
    }
    return expected;
  }

  it("🔴 counts every dimension exactly as the rows do, filtered or not (#1138)", async () => {
    // The six GROUP BYs became one scan. The answer must not move: compared
    // to an oracle computed in JavaScript, without a filter and with one.
    expect(await facetProducts({}, ATTRIBUTE_KEYS)).toEqual(await countedByHand(() => true));
    expect(await facetProducts({ brand: worksId }, ATTRIBUTE_KEYS)).toEqual(
      await countedByHand((d) => d.brand === worksId),
    );
  });

  it("🔴 counts every dimension in ONE query, however many there are (#1138)", async () => {
    // It was one query per dimension, one after another, each reading every
    // product document again: 578 ms p95 at #1134's volume.
    const dimensions = facetsFor({ surface: "catalog_list", contentTypeKey: "product" });
    expect([...dimensions.map((d) => d.key), ...ATTRIBUTE_KEYS].sort()).toEqual([
      "availability",
      "brand",
      "color",
      "material",
    ]);
    expect(dimensions.every((d) => d.jsonKey)).toBe(true);
    const spy = vi.spyOn(prisma, "$queryRaw");
    try {
      await facetProducts({}, ATTRIBUTE_KEYS);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("🔒 counts a gated piece for the member, and for nobody else (#1138)", async () => {
    // What the cache key is FOR, asserted where the key is built rather than
    // where it is formatted. `catalog-facets-cache.test.ts` proves that two
    // different inputs are two different entries — which stays true when the
    // caller stops putting the reader INTO the input, and that is the whole
    // defect: the anonymous sidebar is computed first here, so a key that
    // forgot the reader would serve it to the member, and the same key would
    // serve the member's counts to the next anonymous visitor — telling them
    // how many members-only pieces exist and under which brand.
    await product("members-only-kite", "Members-only Kite", {
      brand: worksId,
      price_cents: 2000000,
      color: "gold",
      availability: "in_stock",
      reference: "REF-5",
      [ENTRY_ENTITLEMENT_FIELD]: "content.read",
    });

    const actor = {
      id: "admin_1",
      organizationId: ROOT_ORGANIZATION_ID,
      orgScope: "own_org" as const,
    };
    const categoryId = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    const planId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 12,
        entitlements: ["content.read"],
      })
    ).plan.id;
    const memberId = (await prisma.user.create({ data: { email: "facets@example.com" } })).id;
    await activate({ userId: memberId, planId, source: "PURCHASED" });
    await bustEntitlements(memberId);

    const colours = (facets: Awaited<ReturnType<typeof getProductFacets>>) =>
      Object.fromEntries(colour(facets).map((c) => [c.value, c.count]));

    const anonymous = colours(await getProductFacets({}));
    const member = colours(await getProductFacets({}, memberId));

    expect(anonymous.gold, "the gated piece is not in an anonymous sidebar").toBeUndefined();
    expect(member.gold, "it is in the member's").toBe(1);
    // The pieces both may see are counted the same for both, so an answer that
    // differs only by being EMPTY cannot pass this.
    expect(member.black).toBe(anonymous.black);
  });
});

describe("the product type's own fields, as filters (#1286)", () => {
  const slugsOf = (res: { rows: { slug: string }[] }) => res.rows.map((r) => r.slug).sort();

  it("two values of one key widen, and a second key narrows", async () => {
    expect(slugsOf(await searchProducts({ attribute: ["color:black", "color:brown"] }))).toEqual([
      "birch-30",
      "boy-bag",
      "kite-28",
    ]);
    expect(
      slugsOf(
        await searchProducts({ attribute: ["color:black", "color:brown", "material:leather"] }),
      ),
    ).toEqual(["birch-30"]);
    // A value no product holds matches nothing, rather than being refused: the
    // key is one the catalogue offers.
    expect((await searchProducts({ attribute: "color:chartreuse" })).total).toBe(0);
  });

  it("refuses a field the type does not mark, rather than ignoring it", async () => {
    // `condition` is stored on a product and is a choice nowhere in this
    // fixture; an ignored filter would return all four.
    await expect(searchProducts({ attribute: "condition:excellent" })).rejects.toMatchObject({
      messageKey: "content.filter_unknown_field",
    });
    await expect(searchProducts({ attribute: "color" })).rejects.toMatchObject({
      messageKey: "content.filter_attribute_malformed",
    });
  });

  it("🔒 a facet field with a read permission is neither a filter nor a facet", async () => {
    await prisma.contentTypeField.updateMany({
      where: { contentTypeId: productTypeId, field: { key: "color" } },
      data: { readPermission: "content.config" },
    });
    await bustCatalogFacets();
    await expect(searchProducts({ attribute: "color:black" })).rejects.toMatchObject({
      messageKey: "content.filter_unknown_field",
    });
    const keys = (await getProductFacets({})).attributes.map((a) => a.key);
    expect(keys).toEqual(["material"]);
  });

  it("a retired definition is not a facet, and an unmarked one never was", async () => {
    await prisma.contentFieldDefinition.update({
      where: { key: "material" },
      data: { isActive: false },
    });
    await bustCatalogFacets();
    expect((await getProductFacets({})).attributes.map((a) => a.key)).toEqual(["color"]);
  });
});
