import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../helpers/contract.js";
import { catalogIds, publishedProduct, type CatalogIds } from "./_catalog-fixtures.js";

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
const { asAdmin, asAdminWithCapability } = await import("../../helpers/actors.js");
const { catalogFixture } = await import("../../fixtures/catalog.js");
const { baseCurrency } = await import("../../../src/services/currency/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { writeEntityTranslation } = await import("../../../src/services/i18n/translation-store.js");
const { bustCatalogFacets } = await import("../../../src/lib/cache/catalog-facets-cache.js");
const { listProductCards } = await import("../../../src/services/catalog/catalog-read.service.js");
const { anAssetIn } = await import("../../helpers/assets.js");
const { ROOT_ORGANIZATION_ID: ROOT } =
  await import("../../../src/services/organization/constants.js");

/**
 * What a storefront reads of a product's variants (M79 T79.6).
 *
 * A shopper chooses from what the read offers, so the read is asserted at what
 * it would let them choose: a retired variant is in no part of the body, a
 * sold-out size says so on its option, and each variant carries the id the
 * cart takes. A product without variants is held to carrying none of it.
 */

let app: FastifyInstance;
let ids: CatalogIds;
let operator: string;
let admin: string;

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
  operator = (await asAdminWithCapability(app, ["settings:manage"])).cookie;
  admin = (await asAdmin(app)).cookie;
  const size = await prisma.contentFieldDefinition.create({
    data: {
      key: "size",
      label: "Size",
      type: "SELECT",
      config: {
        options: [
          { value: "s", label: "Small" },
          { value: "m", label: "Medium" },
          { value: "l", label: "Large" },
        ],
        variantOption: true,
      },
    },
  });
  await prisma.contentTypeField.create({
    data: { contentTypeId: ids.productTypeId, fieldId: size.id, sortOrder: 90 },
  });
});

const get = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, headers });

async function variant(productId: string, size: string, code = `SHIRT-${size.toUpperCase()}`) {
  const res = await app.inject({
    method: "POST",
    url: `/admin/inventory/products/${productId}/units`,
    headers: { cookie: operator },
    payload: { optionValues: { size }, code },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().unit.id as string;
}
const stock = (unitId: string, quantity: number) =>
  app.inject({
    method: "POST",
    url: `/admin/inventory/units/${unitId}/movements`,
    headers: { cookie: operator },
    payload: { quantity, reasonKey: quantity > 0 ? "delivery" : "damaged" },
  });
const priceFor = (productId: string, amountMinor: number, productUnitId?: string) =>
  app.inject({
    method: "PUT",
    url: `/admin/entries/${productId}/prices`,
    headers: { cookie: admin },
    payload: { currencyCode: "EUR", amountMinor, ...(productUnitId ? { productUnitId } : {}) },
  });

/** A shirt in S, M and L: S in stock, M with none, L in stock, and an XL-less list. */
async function shirt(slug = "shirt") {
  const product = await publishedProduct(ids, { slug, title: "Shirt", priceCents: 1000 });
  const code = (size: string) => `${slug.toUpperCase()}-${size.toUpperCase()}`;
  const s = await variant(product.id, "s", code("s"));
  const m = await variant(product.id, "m", code("m"));
  const l = await variant(product.id, "l", code("l"));
  await stock(l, 3);
  return { productId: product.id, s, m, l };
}

interface Body {
  price: { amountMinor: number } | null;
  options?: {
    key: string;
    label: string;
    values: {
      value: string;
      label: string;
      available: boolean;
      images?: { id: string; url: string }[];
    }[];
  }[];
  variants?: {
    id: string;
    code: string | null;
    options: Record<string, string>;
    price: { amountMinor: number; currency: { code: string } } | null;
    availability: string;
  }[];
  seo: { jsonLd: Record<string, unknown>[] };
}

describe("GET /catalog/products/{slug} — a product's options and variants", () => {
  it("V1 200 — the variants on sale, each with its id, code, option and price; a retired one nowhere (AC1)", async () => {
    const { productId, s, m, l } = await shirt();
    await priceFor(productId, 1200, l);
    await app.inject({
      method: "POST",
      url: `/admin/inventory/units/${m}/retire`,
      headers: { cookie: operator },
      payload: { reason: "Discontinued." },
    });

    const res = await get("/catalog/products/shirt");
    expect(res.statusCode).toBe(200);
    const body = res.json() as Body;
    expect(body.variants).toEqual([
      {
        id: s,
        code: "SHIRT-S",
        options: { size: "s" },
        price: expect.objectContaining({ amountMinor: 1000 }),
        availability: "in_stock",
        maxPerOrder: null,
        saleWindow: { open: true },
      },
      {
        id: l,
        code: "SHIRT-L",
        options: { size: "l" },
        price: expect.objectContaining({ amountMinor: 1200 }),
        availability: "in_stock",
        maxPerOrder: null,
        saleWindow: { open: true },
      },
    ]);
    expect(body.options).toEqual([
      {
        key: "size",
        label: "Size",
        values: [
          { value: "s", label: "Small", available: true, images: [] },
          { value: "l", label: "Large", available: true, images: [] },
        ],
      },
    ]);
    // Neither its id nor its code is anywhere in what was served.
    expect(res.body).not.toContain(m);
    expect(res.body).not.toContain("SHIRT-M");
    // The other read of the same product says the same.
    const content = (await get("/content/product/shirt")).json() as { entry?: Body } & Body;
    expect((content.entry ?? content).variants?.map((v) => v.id)).toEqual([s, l]);
  });

  it("V2 200 — a size with nothing in stock is offered as unavailable, and one in stock as available (AC2)", async () => {
    await shirt();
    const body = (await get("/catalog/products/shirt")).json() as Body;
    expect(body.options![0]!.values).toEqual([
      { value: "s", label: "Small", available: true, images: [] },
      { value: "m", label: "Medium", available: false, images: [] },
      { value: "l", label: "Large", available: true, images: [] },
    ]);
    expect(body.variants!.map((v) => [v.options.size, v.availability])).toEqual([
      ["s", "in_stock"],
      ["m", "sold"],
      ["l", "in_stock"],
    ]);
  });

  it("V3 200 — a Persian reader gets Persian labels over the same values (AC3)", async () => {
    await shirt();
    const size = await prisma.contentFieldDefinition.findUniqueOrThrow({ where: { key: "size" } });
    await writeEntityTranslation({
      entityType: "contentField",
      entityId: size.id,
      field: "label",
      locale: "fa",
      value: "اندازه",
    });
    await writeEntityTranslation({
      entityType: "contentField",
      entityId: size.id,
      field: "options",
      locale: "fa",
      value: JSON.stringify({ s: "کوچک", l: "بزرگ" }),
    });
    const body = (await get("/catalog/products/shirt", { "accept-language": "fa" })).json() as Body;
    expect(body.options).toEqual([
      {
        key: "size",
        label: "اندازه",
        values: [
          { value: "s", label: "کوچک", available: true, images: [] },
          // No translation: its own label.
          { value: "m", label: "Medium", available: false, images: [] },
          { value: "l", label: "بزرگ", available: true, images: [] },
        ],
      },
    ]);
    expect(body.variants!.map((v) => v.options.size)).toEqual(["s", "m", "l"]);
  });

  it("V4 200 — a product without variants carries neither key, and its JSON-LD is a Product (AC4)", async () => {
    await publishedProduct(ids, { slug: "lamp", title: "Lamp", priceCents: 5000 });
    const res = await get("/catalog/products/lamp");
    const body = res.json() as Body;
    expect(Object.keys(body)).not.toContain("variants");
    expect(Object.keys(body)).not.toContain("options");
    expect(body.seo.jsonLd.find((node) => node["@type"] === "Product")).toMatchObject({
      offers: expect.objectContaining({ "@type": "Offer" }),
    });
  });

  it("V5 200 — JSON-LD is a ProductGroup whose variants carry their code, option and price (AC6)", async () => {
    const { productId, l } = await shirt();
    await priceFor(productId, 1200, l);
    const body = (await get("/catalog/products/shirt")).json() as Body;
    const group = body.seo.jsonLd.find((node) => node["@type"] === "ProductGroup") as Record<
      string,
      unknown
    >;
    expect(group).toMatchObject({ "@context": "https://schema.org", variesBy: ["Size"] });
    expect(group.productGroupID).toEqual(expect.any(String));
    expect(group.offers).toBeUndefined();
    expect(body.seo.jsonLd.some((node) => node["@type"] === "Product")).toBe(false);
    expect(group.hasVariant).toEqual([
      expect.objectContaining({
        "@type": "Product",
        sku: "SHIRT-S",
        additionalProperty: [{ "@type": "PropertyValue", name: "Size", value: "Small" }],
        offers: expect.objectContaining({
          price: "10.00",
          priceCurrency: "EUR",
          availability: "https://schema.org/InStock",
        }),
      }),
      expect.objectContaining({
        sku: "SHIRT-M",
        offers: expect.objectContaining({ availability: "https://schema.org/OutOfStock" }),
      }),
      expect.objectContaining({
        sku: "SHIRT-L",
        offers: expect.objectContaining({ price: "12.00" }),
      }),
    ]);
  });
});

describe("GET /catalog/products/{slug} — the images of an option's values (#1347)", () => {
  const images = (productId: string, value: string, assetIds: string[]) =>
    app.inject({
      method: "PUT",
      url: `/admin/inventory/products/${productId}/option-images`,
      headers: { cookie: operator },
      payload: { option: "size", value, assetIds },
    });

  it("V8 200 — a value carries its images in the operator's order, on both reads, and every variant with it is pictured by them in JSON-LD", async () => {
    const { productId } = await shirt();
    const [a, b] = [await anAssetIn(ROOT), await anAssetIn(ROOT)];
    expect((await images(productId, "l", [b, a])).statusCode).toBe(200);

    const body = (await get("/catalog/products/shirt")).json() as Body;
    const values = body.options![0]!.values;
    expect(values.map((value) => [value.value, value.images!.map((image) => image.id)])).toEqual([
      ["s", []],
      ["m", []],
      ["l", [b, a]],
    ]);
    const large = values.find((value) => value.value === "l")!.images!;
    expect(large[0]).toMatchObject({ id: b, kind: "IMAGE" });
    expect(large[0]!.url).toContain(`/media/${b}`);

    // The content read of the same product says the same.
    const content = (await get("/content/product/shirt")).json() as { entry?: Body } & Body;
    expect(
      (content.entry ?? content).options![0]!.values.find((value) => value.value === "l")!.images,
    ).toEqual(large);

    const group = body.seo.jsonLd.find((node) => node["@type"] === "ProductGroup") as {
      hasVariant: { sku: string; image?: string[] }[];
    };
    expect(group.hasVariant.map((variant) => [variant.sku, variant.image])).toEqual([
      ["SHIRT-S", undefined],
      ["SHIRT-M", undefined],
      ["SHIRT-L", large.map((image) => image.url)],
    ]);
  });

  it("V9 200 — an image deleted from the library leaves the value, not a dead link", async () => {
    const { productId } = await shirt();
    const [a, b] = [await anAssetIn(ROOT), await anAssetIn(ROOT)];
    await images(productId, "l", [a, b]);
    // Removed the way a forced deletion removes it: the row, and its attachment
    // with it by the key.
    await prisma.asset.delete({ where: { id: a } });

    const body = (await get("/catalog/products/shirt")).json() as Body;
    expect(
      body.options![0]!.values.find((value) => value.value === "l")!.images!.map((i) => i.id),
    ).toEqual([b]);
  });

  it("V10 — the product's page costs the same reads with images on one value as on every value", async () => {
    const { productId } = await shirt();
    const count = async () => {
      const spies = [
        vi.spyOn(prisma, "$queryRaw"),
        vi.spyOn(prisma.productOptionMedia, "findMany"),
        vi.spyOn(prisma.attachment, "findMany"),
        vi.spyOn(prisma.asset, "findMany"),
      ];
      expect((await get("/catalog/products/shirt")).statusCode).toBe(200);
      const calls = spies.map((spy) => spy.mock.calls.length);
      for (const spy of spies) spy.mockRestore();
      return calls;
    };
    await images(productId, "s", [await anAssetIn(ROOT)]);
    await count();
    const one = await count();
    await images(productId, "m", [await anAssetIn(ROOT), await anAssetIn(ROOT)]);
    await images(productId, "l", [await anAssetIn(ROOT)]);
    expect(await count()).toEqual(one);
  });
});

describe("GET /catalog/products — a card's price range", () => {
  interface Card {
    slug: string;
    price: { amountMinor: number } | null;
    priceRange?: { minMinor: number; maxMinor: number };
  }
  const cards = async () =>
    ((await get("/catalog/products")).json() as { products: Card[] }).products;

  it("V6 200 — the range of its variants where they differ, and no key where they do not", async () => {
    const { productId, l } = await shirt();
    await publishedProduct(ids, { slug: "lamp", priceCents: 5000 });
    const same = await shirt("jacket");
    expect(same.productId).not.toBe(productId);

    const before = await cards();
    expect(before.every((card) => !("priceRange" in card))).toBe(true);

    await priceFor(productId, 1200, l);
    const after = await cards();
    expect(after.find((card) => card.slug === "shirt")).toMatchObject({
      price: expect.objectContaining({ amountMinor: 1000 }),
      priceRange: { minMinor: 1000, maxMinor: 1200 },
    });
    expect("priceRange" in after.find((card) => card.slug === "jacket")!).toBe(false);
    expect("priceRange" in after.find((card) => card.slug === "lamp")!).toBe(false);
  });

  it("V14 200 — `priceFrom` is the cheapest variant on sale, and `pricesVary` says whether they differ", async () => {
    const { productId, l } = await shirt();
    await shirt("jacket");
    await publishedProduct(ids, { slug: "lamp", priceCents: 5000 });
    await priceFor(productId, 800, l);

    const all = (await get("/catalog/products")).json() as {
      products: (Card & { priceFrom: { amountMinor: number } | null; pricesVary: boolean })[];
    };
    const card = (slug: string) => all.products.find((one) => one.slug === slug)!;
    // The product's own price stays the card's price; the cheaper size is the "from".
    expect(card("shirt")).toMatchObject({
      price: expect.objectContaining({ amountMinor: 1000 }),
      priceFrom: expect.objectContaining({ amountMinor: 800 }),
      pricesVary: true,
      priceRange: { minMinor: 800, maxMinor: 1000 },
    });
    expect(card("jacket")).toMatchObject({
      priceFrom: expect.objectContaining({ amountMinor: 1000 }),
      pricesVary: false,
    });
    // Without variants, "from" is the price itself.
    expect(card("lamp").priceFrom).toEqual(card("lamp").price);
    expect(card("lamp").pricesVary).toBe(false);

    // The product's own page says both as its card does.
    for (const slug of ["shirt", "jacket", "lamp"]) {
      const page = (await get(`/catalog/products/${slug}`)).json() as ReturnType<typeof card>;
      const { priceFrom, pricesVary } = card(slug);
      expect(page).toMatchObject({ priceFrom, pricesVary });
    }
  });

  it("V12 200 — a card lists the variants its product's page lists, and an empty list where there are none (#248)", async () => {
    const { productId, s: small, m, l } = await shirt();
    await priceFor(productId, 1200, l);
    await app.inject({
      method: "POST",
      url: `/admin/inventory/units/${m}/retire`,
      headers: { cookie: operator },
      payload: { reason: "Discontinued." },
    });
    await publishedProduct(ids, { slug: "lamp", priceCents: 5000 });

    const list = (await get("/catalog/products")).json() as {
      products: (Card & { variants: Body["variants"] })[];
    };
    const card = list.products.find((one) => one.slug === "shirt")!;
    const page = (await get("/catalog/products/shirt")).json() as Body;
    // Key for key what the page says, in the page's order, the retired size nowhere.
    expect(card.variants).toEqual(page.variants);
    expect(card.variants?.map((v) => [v.id, v.price?.amountMinor])).toEqual([
      [small, 1000],
      [l, 1200],
    ]);
    // Always present: a product sold by its own id has none to offer.
    expect(list.products.find((one) => one.slug === "lamp")!.variants).toEqual([]);
  });

  it("V13 201 — a card's variant id is what the cart takes, with no read of the product (#248)", async () => {
    const { productId, l } = await shirt();
    const list = (await get("/catalog/products")).json() as {
      products: (Card & { id: string; variants: { id: string; availability: string }[] })[];
    };
    const card = list.products.find((one) => one.id === productId)!;
    const inStock = card.variants.find((v) => v.availability === "in_stock" && v.id === l)!;

    const added = await app.inject({
      method: "POST",
      url: "/cart/lines",
      payload: { productId: card.id, productUnitId: inStock.id },
    });
    expect(added.statusCode, added.body).toBe(201);
    const row = await prisma.cartLine.findFirstOrThrow({ where: { productEntryId: productId } });
    expect(row.productUnitId).toBe(l);
  });

  it("V7 — a page of products costs the same reads with variants as without (AC5)", async () => {
    for (let i = 0; i < 6; i += 1) await publishedProduct(ids, { slug: `plain-${i}` });
    const count = async () => {
      const raw = vi.spyOn(prisma, "$queryRaw");
      const prices = vi.spyOn(prisma.entryPrice, "findMany");
      const units = vi.spyOn(prisma.productUnit, "findMany");
      const page = await listProductCards({ pageSize: 24 });
      const calls = [raw, prices, units].map((spy) => spy.mock.calls.length);
      for (const spy of [raw, prices, units]) spy.mockRestore();
      return { calls, size: page.products.length };
    };
    // Once before counting: the first read of a process fills its caches.
    await count();
    const without = await count();
    for (let i = 0; i < 6; i += 1) {
      const product = await prisma.entry.findFirstOrThrow({ where: { slug: `plain-${i}` } });
      await variant(product.id, "s", `P${i}-S`);
      await variant(product.id, "l", `P${i}-L`);
    }
    const withVariants = await count();
    expect(withVariants.size).toBe(without.size);
    // One read for the page's variants and one for its prices, whatever it holds.
    expect(withVariants.calls).toEqual(without.calls);

    // And however long it is. A read per product costs the same with variants
    // as without, so the comparison above cannot see it; this one can.
    const countFor = async (pageSize: number) => {
      const raw = vi.spyOn(prisma, "$queryRaw");
      const page = await listProductCards({ pageSize });
      const calls = raw.mock.calls.length;
      raw.mockRestore();
      return { calls, size: page.products.length };
    };
    const one = await countFor(1);
    const many = await countFor(24);
    expect([one.size, many.size]).toEqual([1, 6]);
    expect(many.calls).toBe(one.calls);
  });
});

describe("GET /catalog/products/{slug}/variant — which variant the chosen options are", () => {
  const resolve = (query: string, slug = "shirt") =>
    get(`/catalog/products/${slug}/variant?${query}`);

  it("R1 200 — the variant with exactly the chosen option, as the page lists it, at its own price", async () => {
    const { productId, l } = await shirt();
    await priceFor(productId, 1200, l);
    const page = (await get("/catalog/products/shirt")).json() as Body;

    const res = await resolve("option=size:l");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().variant).toEqual(page.variants!.find((variant) => variant.id === l));
    expect(res.json().variant.price.amountMinor).toBe(1200);
  });

  it("R2 200 — null, and never a substitute: a size nobody sells, a retired one, an unknown option", async () => {
    const { m, l } = await shirt();
    // `xl` is no variant; `m` is retired while `l`, the nearest, is in stock.
    await app.inject({
      method: "POST",
      url: `/admin/inventory/units/${m}/retire`,
      headers: { cookie: operator },
      payload: { reason: "Discontinued." },
    });
    for (const query of ["option=size:xl", "option=size:m", "option=colour:black"]) {
      const res = await resolve(query);
      expect(res.statusCode, `${query}: ${res.body}`).toBe(200);
      expect(res.json(), query).toEqual({ variant: null });
    }
    // The value is matched whole and as written: `L` is not `l`.
    expect((await resolve("option=size:L")).json()).toEqual({ variant: null });
    expect((await resolve("option=size:l")).json().variant.id).toBe(l);
  });

  it("R3 200 — null where the options do not name the whole combination, or name one twice", async () => {
    await shirt();
    // The product varies by one option: two are not its combination.
    expect((await resolve("option=size:l&option=colour:black")).json()).toEqual({ variant: null });
    expect((await resolve("option=size:l&option=size:s")).json()).toEqual({ variant: null });
  });

  it("R4 200 — a product without variants has none to resolve", async () => {
    await publishedProduct(ids, { slug: "plain", title: "Plain", priceCents: 500 });
    expect((await resolve("option=size:l", "plain")).json()).toEqual({ variant: null });
  });

  it("R5 400 — no option, a malformed one, more than three, and an undeclared parameter", async () => {
    await shirt();
    for (const query of [
      "",
      "option=size",
      "option=:l",
      "option=a:1&option=b:2&option=c:3&option=d:4",
      "option=size:l&pick=nearest",
    ]) {
      expectError(await resolve(query), 400, "REQUEST_VALIDATION");
    }
  });

  it("R6 404 — an unknown product, and a draft, as the page answers them", async () => {
    const { productId } = await shirt();
    expectError(await resolve("option=size:l", "no-such-product"), 404);
    await prisma.entry.update({ where: { id: productId }, data: { status: "DRAFT" } });
    expectError(await resolve("option=size:l"), 404);
  });
});

describe("GET /catalog/products and /catalog/facets — a variant option as a facet (IDEA-79.1)", () => {
  interface Facets {
    attributes: { key: string; options: { value: string; count: number }[] }[];
  }

  /** `size` becomes a facet as well as an option, and `colour` is added as both. */
  async function axesAreFacets() {
    const size = await prisma.contentFieldDefinition.findUniqueOrThrow({ where: { key: "size" } });
    await prisma.contentFieldDefinition.update({
      where: { id: size.id },
      data: { config: { ...(size.config as object), facet: true } },
    });
    const colour = await prisma.contentFieldDefinition.create({
      data: {
        key: "colour",
        label: "Colour",
        type: "SELECT",
        config: {
          options: [{ value: "black" }, { value: "red" }],
          variantOption: true,
          facet: true,
        },
      },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: ids.productTypeId, fieldId: colour.id, sortOrder: 91 },
    });
  }

  async function variantOf(productId: string, optionValues: Record<string, string>, code: string) {
    const res = await app.inject({
      method: "POST",
      url: `/admin/inventory/products/${productId}/units`,
      headers: { cookie: operator },
      payload: { optionValues, code },
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().unit.id as string;
  }

  const slugs = async (query: string) => {
    const res = await get(`/catalog/products?${query}`);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { products: { slug: string }[]; total: number };
    expect(body.total).toBe(body.products.length);
    return body.products.map((product) => product.slug).sort();
  };
  const counts = async (key: string, query = "") => {
    await bustCatalogFacets();
    const res = await get(`/catalog/facets${query ? `?${query}` : ""}`);
    expect(res.statusCode, res.body).toBe(200);
    const options = (res.json() as Facets).attributes.find((a) => a.key === key)?.options ?? [];
    return Object.fromEntries(options.map((option) => [option.value, option.count]));
  };

  it("F1 200 — a size is matched on a variant that can be bought: in stock, not sold out, not retired", async () => {
    await axesAreFacets();
    // S in stock (the product's own piece), M with none, L in stock.
    const { l } = await shirt();
    // The card still says the shirt is in stock: only the variant can say M is gone.
    expect((await get("/catalog/products")).json().products[0].availability).toBe("in_stock");

    expect(await slugs("attribute=size:s")).toEqual(["shirt"]);
    expect(await slugs("attribute=size:m")).toEqual([]);
    expect(await slugs("attribute=size:l")).toEqual(["shirt"]);
    // Either of two values of one option, as every facet reads a second tick.
    expect(await slugs("attribute=size:m&attribute=size:l")).toEqual(["shirt"]);

    await app.inject({
      method: "POST",
      url: `/admin/inventory/units/${l}/retire`,
      headers: { cookie: operator },
      payload: { reason: "Discontinued." },
    });
    expect(await slugs("attribute=size:l")).toEqual([]);
  });

  it("🔴 F-458 V11 200 — a size at its stop-sell threshold reads sold, as a sale of it is refused (the card, the page and the filter)", async () => {
    await axesAreFacets();
    const { l, s } = await shirt();
    await stock(s, 2);
    const threshold = (unitId: string, stopSellThreshold: number) =>
      app.inject({
        method: "PATCH",
        url: `/admin/inventory/units/${unitId}/thresholds`,
        headers: { cookie: operator },
        payload: { stopSellThreshold },
      });
    // L holds 3: a threshold of 3 stops its sale, while S (3 held, no threshold) is open.
    expect((await threshold(l, 3)).statusCode).toBe(200);

    const body = (await get("/catalog/products/shirt")).json() as Body;
    expect(body.variants!.map((v) => [v.options.size, v.availability])).toEqual([
      ["s", "in_stock"],
      ["m", "sold"],
      ["l", "sold"],
    ]);
    expect(body.options![0]!.values.map((v) => [v.value, v.available])).toEqual([
      ["s", true],
      ["m", false],
      ["l", false],
    ]);
    expect(await slugs("attribute=size:l")).toEqual([]);
    expect(await slugs("attribute=size:s")).toEqual(["shirt"]);

    // Every variant at its threshold: the card says sold, not in stock.
    expect((await threshold(s, 3)).statusCode).toBe(200);
    expect((await get("/catalog/products")).json().products[0].availability).toBe("sold");
    // Lowering the threshold puts it back on offer.
    expect((await threshold(l, 2)).statusCode).toBe(200);
    expect((await get("/catalog/products")).json().products[0].availability).toBe("in_stock");
  });

  it("F2 200 — two options are one variant's: a black M, not an M in one colour and a black in another size", async () => {
    await axesAreFacets();
    const coat = await publishedProduct(ids, { slug: "coat", title: "Coat", priceCents: 9000 });
    // The first variant is the product's own piece, which is in stock.
    await variantOf(coat.id, { size: "m", colour: "black" }, "COAT-M-BLACK");
    const red = await variantOf(coat.id, { size: "l", colour: "red" }, "COAT-L-RED");
    await stock(red, 2);

    expect(await slugs("attribute=size:m&attribute=colour:black")).toEqual(["coat"]);
    expect(await slugs("attribute=size:l&attribute=colour:red")).toEqual(["coat"]);
    expect(await slugs("attribute=size:m&attribute=colour:red")).toEqual([]);
    expect(await slugs("attribute=size:l&attribute=colour:black")).toEqual([]);
  });

  it("F3 200 — a product without variants is matched on its own document; one with variants never is", async () => {
    await axesAreFacets();
    await publishedProduct(ids, { slug: "one-off", data: { size: "m" } });
    // Its document says M, which an operator left there; its M has no stock.
    const { productId } = await shirt();
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: productId } });
    await prisma.entry.update({
      where: { id: productId },
      data: { data: { ...(row.data as object), size: "m" } },
    });

    expect(await slugs("attribute=size:m")).toEqual(["one-off"]);
    expect(await slugs("attribute=size:s")).toEqual(["shirt"]);
    // And counted as it is matched: the shirt's document adds no M to the count.
    expect(await counts("size")).toEqual({ s: 1, m: 1, l: 1 });
  });

  it("F4 200 — each count is the list's total for that value, with and without another filter", async () => {
    await axesAreFacets();
    await shirt();
    await publishedProduct(ids, { slug: "one-off", data: { size: "m", colour: "red" } });
    const coat = await publishedProduct(ids, { slug: "coat", title: "Coat", priceCents: 9000 });
    await variantOf(coat.id, { size: "m", colour: "black" }, "COAT-M-BLACK");
    const red = await variantOf(coat.id, { size: "l", colour: "red" }, "COAT-L-RED");
    await stock(red, 2);

    const sizes = await counts("size");
    // shirt: s, l · one-off: m · coat: m, l. The shirt's M has no stock.
    expect(sizes).toEqual({ s: 1, m: 2, l: 2 });
    for (const [value, count] of Object.entries(sizes)) {
      expect((await slugs(`attribute=size:${value}`)).length, value).toBe(count);
    }
    expect(await counts("colour")).toEqual({ black: 1, red: 2 });

    // Under a filter the counts are of what the list then holds.
    const underRed = await counts("size", "attribute=colour:red");
    expect(underRed).toEqual({ m: 1, l: 1 });
    expect(await slugs("attribute=colour:red")).toEqual(["coat", "one-off"]);
    for (const [value, count] of Object.entries(underRed)) {
      expect((await slugs(`attribute=colour:red&attribute=size:${value}`)).length, value).toBe(
        count,
      );
    }
    // And of its own option too, as a facet on the document is: under L, only L is left.
    expect(await counts("size", "attribute=size:l")).toEqual({ l: 2 });
  });

  it("F5 200 — a field that is a facet and not an option still reads the document of a product with variants", async () => {
    await axesAreFacets();
    const grape = await prisma.contentFieldDefinition.create({
      data: {
        key: "grape",
        label: "Grape",
        type: "SELECT",
        config: { options: [{ value: "syrah" }, { value: "merlot" }], facet: true },
      },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: ids.productTypeId, fieldId: grape.id, sortOrder: 92 },
    });
    const { productId } = await shirt();
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: productId } });
    await prisma.entry.update({
      where: { id: productId },
      data: { data: { ...(row.data as object), grape: "syrah" } },
    });
    expect(await slugs("attribute=grape:syrah&attribute=size:l")).toEqual(["shirt"]);
    expect(await slugs("attribute=grape:merlot&attribute=size:l")).toEqual([]);
    expect(await counts("grape")).toEqual({ syrah: 1 });
  });
});

describe("#266: a variant's own sale window", () => {
  const day = (offset: number) =>
    new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

  /** Small is on sale now, large not until `opens`; both are in stock. */
  async function seasonal() {
    const made = await shirt();
    await stock(made.s, 2);
    // Two days away, so that no time zone makes it today.
    const opens = day(2);
    await prisma.productUnit.update({
      where: { id: made.l },
      data: { saleFrom: new Date(`${opens}T00:00:00.000Z`) },
    });
    return { ...made, opens };
  }

  it("🔴 the product is open and the size that is not says so, with its day, wherever variants are listed", async () => {
    const { s, l, opens } = await seasonal();
    const closed = { open: false, reason: "not_yet", on: opens };

    const page = (await get("/catalog/products/shirt")).json() as {
      saleWindow: { open: boolean };
      options: { values: { value: string; available: boolean }[] }[];
      variants: { id: string; saleWindow: object }[];
    };
    expect(page.saleWindow).toEqual({ open: true });
    const windowOf = (variants: { id: string; saleWindow: object }[], id: string) =>
      variants.find((v) => v.id === id)!.saleWindow;
    expect(windowOf(page.variants, s)).toEqual({ open: true });
    expect(windowOf(page.variants, l)).toEqual(closed);
    // In stock and out of season: it cannot be bought now.
    expect(Object.fromEntries(page.options[0]!.values.map((v) => [v.value, v.available]))).toEqual({
      s: true,
      m: false,
      l: false,
    });

    const chosen = await get("/catalog/products/shirt/variant?option=size:l");
    expect(chosen.json().variant.saleWindow).toEqual(closed);

    const list = (await get("/catalog/products")).json() as {
      products: { slug: string; variants: { id: string; saleWindow: object }[] }[];
    };
    const card = list.products.find((product) => product.slug === "shirt")!;
    expect(windowOf(card.variants, l)).toEqual(closed);
  });

  it("🔴 and the basket refuses that size, and drops one whose season ended while it lay there", async () => {
    const { productId, s, l, opens } = await seasonal();
    const add = (productUnitId: string, cookie?: string) =>
      app.inject({
        method: "POST",
        url: "/cart/lines",
        ...(cookie ? { headers: { cookie } } : {}),
        payload: { productId, productUnitId },
      });
    const refused = await add(l);
    expect(expectError(refused, 409).key).toBe("cart.sale_not_started");
    expect(refused.json().error.message).toContain(opens);

    const taken = await add(s);
    expect(taken.statusCode, taken.body).toBeLessThan(300);
    const cookie = taken.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    await prisma.productUnit.updateMany({ where: { id: l }, data: { saleFrom: null } });
    await prisma.productUnit.update({
      where: { id: s },
      data: { saleTo: new Date(`${day(-2)}T00:00:00.000Z`) },
    });
    const read = await get("/cart", { cookie });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json().lines ?? read.json().cart?.lines).toEqual([]);
    expect(read.body).toContain("out_of_season");
  });
});
