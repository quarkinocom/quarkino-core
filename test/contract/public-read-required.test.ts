import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * `required` in the public catalogue's and content's answers is a promise a
 * client is generated from: a field marked required is always there, null
 * where its type allows null. This file takes REAL answers of every public
 * catalogue and content read, over a catalogue with rich and sparse rows, and
 * walks each against its documented schema, `$ref`s resolved, objects and
 * arrays to the bottom, naming every required field an answer lacks.
 *
 * Not vacuous: an array with no item, or a nullable object that was null,
 * checks nothing inside, so the walk also records every array it saw holding
 * an item and every object it saw filled, and the ones this proof rests on
 * must each be among them.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin, asAdminWithCapability, asUser } = await import("../helpers/actors.js");
const { syncReference } = await import("../helpers/reference.js");
const { baseCurrency } = await import("../../src/services/currency/reference-data.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { contentPageResponseSchema } = await import("../../src/models/content/layout.schemas.js");
const { sampleCatalogFixture, SAMPLE_CATALOG } = await import("../fixtures/catalog.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const catalogSchemas = await import("../../src/models/catalog/catalog-public.schemas.js");
const collectionSchemas = await import("../../src/models/catalog/catalog-collections.schemas.js");
const { suggestResponseSchema } =
  await import("../../src/models/catalog/catalog-suggest.schemas.js");
const { publicEntrySchema, publicEntryListSchema } =
  await import("../../src/models/content/content-public.schemas.js");

type Schema = Record<string, unknown>;

let app: FastifyInstance;
let components: Record<string, Schema>;
let cookie: string;

/** A `$ref` such as `PublicEntry#`, resolved against the app's shared schemas. */
function resolve(node: Schema): Schema {
  let current = node;
  while (typeof current.$ref === "string") {
    const id = current.$ref.replace(/#.*$/, "");
    const target = components[id];
    if (!target) throw new Error(`unknown $ref ${current.$ref}`);
    current = target;
  }
  return current;
}

const allowsNull = (node: Schema): boolean =>
  node.type === "null" || (Array.isArray(node.type) && node.type.includes("null"));

/**
 * Walk `value` against `node`: every required key present, every present key
 * walked, every array item walked. `filled` collects each array path seen with
 * an item; `problems` each required field missing, by its path.
 */
function walk(
  node: Schema,
  value: unknown,
  path: string,
  problems: string[],
  filled: Set<string>,
): void {
  const schema = resolve(node);
  if (value === null) {
    if (!allowsNull(schema) && schema.type !== undefined) problems.push(`${path} is null`);
    return;
  }
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = schema[key] as Schema[] | undefined;
    if (branches) {
      // Passes when one branch holds; the narrowest reading of a union.
      const results = branches.map((branch) => {
        const found: string[] = [];
        walk(branch, value, path, found, filled);
        return found;
      });
      if (!results.some((found) => found.length === 0)) problems.push(...results[0]!);
      return;
    }
  }
  if (Array.isArray(value)) {
    const items = schema.items as Schema | undefined;
    if (!items) return;
    if (value.length > 0) filled.add(`${path}[]`);
    value.forEach((item) => walk(items, item, `${path}[]`, problems, filled));
    return;
  }
  if (typeof value !== "object") return;
  filled.add(path);
  const record = value as Record<string, unknown>;
  for (const key of (schema.required as string[] | undefined) ?? []) {
    if (!(key in record)) problems.push(`${path}.${key}`);
  }
  const properties = (schema.properties as Record<string, Schema> | undefined) ?? {};
  for (const [key, child] of Object.entries(properties)) {
    if (key in record) walk(child, record[key], `${path}.${key}`, problems, filled);
  }
}

const filled = new Set<string>();

let lastError = "";

async function answer(url: string, signedIn = false) {
  lastError = "";
  const res = await app.inject({
    method: "GET",
    url,
    ...(signedIn ? { headers: { cookie } } : {}),
  });
  expect(res.statusCode, `${url}: ${lastError || res.body}`).toBe(200);
  return res.json() as unknown;
}

async function check(url: string, schema: Schema, label: string, signedIn = false) {
  const problems: string[] = [];
  walk(schema, await answer(url, signedIn), label, problems, filled);
  return problems;
}

async function published(
  typeKey: string,
  slug: string,
  data: Record<string, unknown>,
  extra: { locale?: string; translationGroupId?: string } = {},
) {
  const type = await prisma.contentType.findUniqueOrThrow({ where: { key: typeKey } });
  return prisma.entry.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: type.id,
      slug,
      urlEncode: slug,
      title: slug,
      locale: extra.locale ?? "en",
      ...(extra.translationGroupId ? { translationGroupId: extra.translationGroupId } : {}),
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: data as never,
    },
  });
}

beforeAll(async () => {
  app = await buildApp();
  // The serializer refuses an answer that lacks a required field before this
  // walk sees it: keep its words, which name the field, for the failure.
  app.addHook("onError", async (_request, _reply, error) => {
    lastError = error.message;
  });
  await app.ready();
  components = app.getSchemas() as Record<string, Schema>;
  await resetDatabase();
  await sampleCatalogFixture();

  // Sparse rows beside the sample's rich ones: a product with no brand, no
  // price, no image and out of stock; a brand with a logo and a collection
  // with a cover and an excerpt; a brand with a term and a sister in another
  // language, so the entry's arrays hold something.
  await published("product", "bare-thing", { availability: "out_of_stock" });
  const imaged = await published("product", "imaged-thing", {
    availability: "in_stock",
    price_cents: 99000,
    product_media: [{ role: "product", image: { url: "https://cdn.example/p.jpg", alt: "P" } }],
    featured: true,
    best_seller: true,
  });
  const logoBrand = await published("brand", "logo-brand", {
    logo: { url: "https://cdn.example/logo.png" },
  });
  await published("collection", "covered-edit", {
    cover: { url: "https://cdn.example/cover.jpg", alt: "Cover" },
    excerpt: "An edit with a cover.",
  });
  await published(
    "brand",
    "logo-brand-fa",
    {},
    {
      locale: "fa",
      translationGroupId: logoBrand.translationGroupId,
    },
  );
  const taxonomy = await prisma.taxonomy.create({
    data: { key: "brand_tag", name: "Brand tag", contentTypeKeys: ["brand"] },
  });
  const term = await prisma.term.create({
    data: { taxonomyId: taxonomy.id, slug: "heritage", name: "Heritage" },
  });
  await prisma.entryTerm.create({ data: { entryId: logoBrand.id, termId: term.id } });

  // A campaign on that one product, with no badge and no end: its price
  // carries a `campaign` whose nullable keys are null, and the others none.
  const onSale = await prisma.taxonomy.create({
    data: { key: "sale_tag", name: "Sale tag", contentTypeKeys: ["product"] },
  });
  const saleTerm = await prisma.term.create({
    data: { taxonomyId: onSale.id, slug: "on-sale", name: "On sale" },
  });
  await prisma.entryTerm.create({ data: { entryId: imaged.id, termId: saleTerm.id } });
  await prisma.campaign.create({
    data: {
      key: "quiet",
      name: "Quiet sale",
      discountKind: "PERCENT",
      value: 1000,
      scope: "TERM",
      targets: [saleTerm.id],
    },
  });

  // A shirt in two sizes, each priced through the price list, one in stock:
  // the card's and the page's variants, and the variant read, carry a Price.
  await syncReference(baseCurrency);
  await bustCurrencyCache();
  const product = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
  const size = await prisma.contentFieldDefinition.create({
    data: {
      key: "size",
      label: "Size",
      type: "SELECT",
      config: {
        options: [
          { value: "s", label: "Small" },
          { value: "m", label: "Medium" },
        ],
        variantOption: true,
      },
    },
  });
  await prisma.contentTypeField.create({
    data: { contentTypeId: product.id, fieldId: size.id, sortOrder: 90 },
  });
  const operator = (await asAdminWithCapability(app, ["settings:manage"])).cookie;
  const admin = (await asAdmin(app)).cookie;
  const shirt = await published("product", "shirt", {
    availability: "in_stock",
    price_cents: 1000,
  });
  for (const value of ["s", "m"]) {
    const unit = await app.inject({
      method: "POST",
      url: `/admin/inventory/products/${shirt.id}/units`,
      headers: { cookie: operator },
      payload: { optionValues: { size: value }, code: `SHIRT-${value.toUpperCase()}` },
    });
    expect(unit.statusCode, unit.body).toBe(201);
    const unitId = unit.json().unit.id as string;
    const priced = await app.inject({
      method: "PUT",
      url: `/admin/entries/${shirt.id}/prices`,
      headers: { cookie: admin },
      payload: {
        currencyCode: "EUR",
        amountMinor: value === "s" ? 1100 : 1200,
        productUnitId: unitId,
      },
    });
    expect(priced.statusCode, priced.body).toBeLessThan(300);
    if (value === "s") {
      await app.inject({
        method: "POST",
        url: `/admin/inventory/units/${unitId}/movements`,
        headers: { cookie: operator },
        payload: { quantity: 3, reasonKey: "delivery" },
      });
    }
  }

  cookie = (await asUser(app)).cookie;
});
afterAll(async () => app.close());

describe("every field a public catalogue or content read marks required is in its real answers", () => {
  it("the product list, a guest's and a signed-in reader's", async () => {
    const schema = catalogSchemas.productListResponseSchema as Schema;
    expect(await check("/catalog/products?pageSize=100", schema, "products")).toEqual([]);
    expect(await check("/catalog/products?pageSize=100", schema, "products", true)).toEqual([]);
  });

  it("a product's page, rich and sparse, and the variant its options choose", async () => {
    for (const slug of [SAMPLE_CATALOG.products[0].slug, "bare-thing", "imaged-thing", "shirt"]) {
      expect(
        await check(`/catalog/products/${slug}`, publicEntrySchema as Schema, `product(${slug})`),
      ).toEqual([]);
    }
    const variant = catalogSchemas.productVariantResponseSchema as Schema;
    expect(
      await check("/catalog/products/shirt/variant?option=size:s", variant, "variant(s)"),
    ).toEqual([]);
    expect(
      await check("/catalog/products/shirt/variant?option=size:xl", variant, "variant(xl)"),
    ).toEqual([]);
  });

  it("the facets", async () => {
    expect(
      await check("/catalog/facets", catalogSchemas.facetsResponseSchema as Schema, "facets"),
    ).toEqual([]);
  });

  it("the collections and the brands, their lists and their pages", async () => {
    expect(
      await check(
        "/catalog/collections",
        collectionSchemas.collectionsListResponseSchema as Schema,
        "collections",
      ),
    ).toEqual([]);
    expect(
      await check(
        "/catalog/brands",
        collectionSchemas.brandsListResponseSchema as Schema,
        "brands",
      ),
    ).toEqual([]);
    for (const slug of [SAMPLE_CATALOG.collection, "covered-edit"]) {
      expect(
        await check(
          `/catalog/collections/${slug}`,
          collectionSchemas.collectionDetailResponseSchema as Schema,
          `collection(${slug})`,
        ),
      ).toEqual([]);
    }
    for (const slug of [SAMPLE_CATALOG.brands.house, "logo-brand"]) {
      expect(
        await check(
          `/catalog/brands/${slug}`,
          collectionSchemas.brandDetailResponseSchema as Schema,
          `brand(${slug})`,
        ),
      ).toEqual([]);
    }
  });

  it("the search box's suggestions", async () => {
    for (const q of ["edit", "brand", "thing", "zzz-nothing"]) {
      expect(
        await check(`/catalog/suggest?q=${q}`, suggestResponseSchema as Schema, `suggest(${q})`),
      ).toEqual([]);
    }
  });

  it("the public entries and their list, a guest's and a signed-in reader's", async () => {
    const list = publicEntryListSchema as Schema;
    expect(await check("/content/brand", list, "entries")).toEqual([]);
    expect(await check("/content/brand", list, "entries", true)).toEqual([]);
    expect(await check("/content/brand/logo-brand", publicEntrySchema as Schema, "entry")).toEqual(
      [],
    );
    expect(
      await check("/content/brand/logo-brand", publicEntrySchema as Schema, "entry", true),
    ).toEqual([]);
    expect(
      await check("/content/brand/by-url/logo-brand", publicEntrySchema as Schema, "by-url"),
    ).toEqual([]);
    expect(
      await check("/content/brand/logo-brand/page", contentPageResponseSchema as Schema, "page"),
    ).toEqual([]);
    // The signed-in reads were a recognised reader's, not a guest's.
    const mine = (await answer("/content/brand/logo-brand", true)) as {
      engagement: { reactions: { mine: number | null } };
    };
    expect(mine.engagement.reactions.mine).toBe(0);
  });

  it("is not vacuous: every array it rests on held an item, every object was filled", () => {
    for (const path of [
      "products.products[]",
      "facets.brand[]",
      "facets.availability[]",
      "facets.attributes[]",
      "facets.attributes[].options[]",
      "facets.collections[]",
      "collections.collections[]",
      "brands.brands[]",
      `collection(${SAMPLE_CATALOG.collection}).products[]`,
      `brand(${SAMPLE_CATALOG.brands.house}).products[]`,
      "suggest(edit).collections[]",
      "suggest(brand).brands[]",
      "suggest(thing).products[]",
      "entries.entries[]",
      "entry.terms[]",
      "entry.availableLocales[]",
      "products.products[].variants[]",
      "product(shirt).variants[]",
      "product(shirt).options[]",
      // Objects the walk met filled, not null: the nullable ones were checked
      // inside as well as for being there.
      "products.products[].price",
      "products.products[].priceFrom",
      "products.products[].price.currency",
      "products.products[].brand",
      "products.products[].image",
      "products.products[].variants[].price",
      "products.products[].price.campaign",
      "product(imaged-thing).price.campaign",
      "product(shirt).price",
      "variant(s).variant",
      "variant(s).variant.price",
      "collections.collections[].cover",
      "brands.brands[].logo",
      "entry.engagement.reactions.up",
      "page.entry",
    ]) {
      expect(filled, path).toContain(path);
    }
  });
});
