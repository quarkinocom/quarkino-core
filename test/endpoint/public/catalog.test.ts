import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  catalogIds,
  draftProduct,
  priceListMember,
  publishedBrand,
  publishedCollection,
  publishedProduct,
  scheduledProduct,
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
const { aPictureIn, pictureAnswer } = await import("../../helpers/assets.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { catalogFixture } = await import("../../fixtures/catalog.js");
const { baseCurrency } = await import("../../../src/services/currency/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { writeEntityTranslation } = await import("../../../src/services/i18n/translation-store.js");

/**
 * The storefront's read path (M30 T30.9, #578).
 *
 * Seven endpoints and the highest-traffic surface in the product. Four things
 * decide whether it is right, and none of them is the happy path:
 *
 *  - an empty result is a 200 with correct pagination, never a 404 and never a
 *    500 out of an empty facet aggregation;
 *  - the facet counts and the list agree — applying a facet value returns
 *    exactly the number the facet claimed, which is the one assertion that
 *    catches a filter and an aggregation drifting apart;
 *  - a price follows the CALLER, resolved from their session and never from
 *    anything they can put in the request;
 *  - nothing unpublished appears anywhere: not in a list, not in a facet count,
 *    not under its brand, and not on its own URL.
 *
 * 🔴 On that last one, read `scheduledProduct` in `_catalog-fixtures.ts` before
 * writing another scheduled-visibility test. The obvious fixture is not the
 * state the product can reach, and it looks like a leak.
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
  // The currency registry is cached in Redis, which is shared across test
  // files — bust it after seeding so this file never reads another file's
  // "no currencies configured" state.
  await bustCurrencyCache();
  ids = await catalogIds();
  vi.clearAllMocks();
});

const get = (url: string, cookie?: string) =>
  app.inject({ method: "GET", url, ...(cookie ? { headers: { cookie } } : {}) });

interface Card {
  slug: string;
  title: string;
  price: {
    amountMinor: number;
    source: string;
    approximate?: boolean;
    /** The rate observation behind a converted price (#980). */
    rateUsedAt?: string;
    transactionCurrency: string;
    currency: { code: string };
  };
  brand: { id: string; name: string } | null;
}
interface Page {
  products: Card[];
  total: number;
  page: number;
  pageSize: number;
}
interface Facet {
  value: string;
  label?: string;
  count: number;
}
interface Facets {
  brand: Facet[];
  availability: Facet[];
  attributes: { key: string; label: string; options: Facet[] }[];
}

/** One facet's options, from the product type's own fields (#1286). */
const attribute = (facets: Facets, key: string) =>
  facets.attributes.find((a) => a.key === key)?.options ?? [];

/** Every facet value, as the query parameter that applies it. */
function facetFilters(facets: Facets): { param: string; count: number }[] {
  return [
    ...(["brand", "availability"] as const).flatMap((key) =>
      facets[key].map((f) => ({ param: `${key}=${encodeURIComponent(f.value)}`, count: f.count })),
    ),
    ...facets.attributes.flatMap((a) =>
      a.options.map((f) => ({
        param: `attribute=${encodeURIComponent(`${a.key}:${f.value}`)}`,
        count: f.count,
      })),
    ),
  ];
}

const page = (res: { json: () => unknown }) => res.json() as Page;
const slugs = (res: { json: () => unknown }) => page(res).products.map((p) => p.slug);

describe("GET /catalog/products — the storefront's list", () => {
  it("S1 200 — cards carry the brand, the price and the availability", async () => {
    await publishedProduct(ids, { slug: "birch-30", title: "Birch 30", priceCents: 1_500_000 });
    await publishedProduct(ids, { slug: "kite-28", title: "Kite 28", priceCents: 900_000 });

    const res = await get("/catalog/products");
    expect(res.statusCode).toBe(200);
    const body = page(res);
    expect(body.total).toBe(2);
    expect(body.page).toBe(1);
    expect(body.products[0]).toMatchObject({
      brand: { name: "Example Works" },
      availability: "in_stock",
    });
    expect(body.products.map((p) => p.price.amountMinor).sort((a, b) => a - b)).toEqual([
      900_000, 1_500_000,
    ]);
  });

  it("S2 🔴 a filter matching nothing is 200 with an empty list and honest paging (AC 1)", async () => {
    await publishedProduct(ids, { slug: "birch-30", color: "black" });

    for (const url of [
      "/catalog/products?attribute=color:chartreuse",
      "/catalog/products?priceMin=99999999",
      "/catalog/products?attribute=color:black&priceMin=99999999",
    ]) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(200);
      // Never a 404 — an empty shelf is a real answer to a real question, and a
      // 404 would tell a storefront the filter itself was wrong.
      expect(page(res), url).toEqual({ products: [], total: 0, page: 1, pageSize: 24 });
    }
  });

  it("S3 a page past the end is empty but still reports the true total", async () => {
    await publishedProduct(ids, { slug: "birch-30" });

    const res = await get("/catalog/products?page=99");
    expect(res.statusCode).toBe(200);
    expect(page(res).products).toEqual([]);
    // The total is of the filtered set, not of the page. A client showing "1
    // result" while displaying none is confusing; one showing "0 results" would
    // be wrong.
    expect(page(res).total).toBe(1);
    expect(page(res).page).toBe(99);
  });

  it("S4 400 — an unknown sort, a page below one, an oversized page and an unknown field", async () => {
    const bad: [string, string][] = [
      ["/catalog/products?sort=nonsense", "sort"],
      ["/catalog/products?page=0", "page"],
      ["/catalog/products?pageSize=101", "pageSize"],
      ["/catalog/products?admin=true", "admin"],
    ];
    for (const [url, field] of bad) {
      expectValidationError(await get(url), field);
    }
  });

  it("S5 filters and sorts do what they say", async () => {
    await publishedProduct(ids, { slug: "cheap", priceCents: 100_000, color: "black" });
    await publishedProduct(ids, { slug: "dear", priceCents: 900_000, color: "brown" });

    expect(slugs(await get("/catalog/products?attribute=color:black"))).toEqual(["cheap"]);
    expect(slugs(await get("/catalog/products?sort=price_asc"))).toEqual(["cheap", "dear"]);
    expect(slugs(await get("/catalog/products?sort=price_desc"))).toEqual(["dear", "cheap"]);
    expect(slugs(await get("/catalog/products?priceMin=500000"))).toEqual(["dear"]);
  });

  it("S6 🔴 a draft product is absent from the list, and a published sibling is not (AC 4)", async () => {
    await publishedProduct(ids, { slug: "visible", color: "black" });
    await draftProduct(ids, { slug: "draft-piece", color: "black" });

    const res = await get("/catalog/products");
    expect(slugs(res)).toEqual(["visible"]);
    // Non-vacuous: the published sibling proves the list is capable of
    // returning something, so "the draft is absent" is not satisfied by an
    // empty response.
    expect(page(res).total).toBe(1);
  });

  it("S7 🔴 a product scheduled for a future launch is absent too (AC 4)", async () => {
    await publishedProduct(ids, { slug: "visible", color: "black" });
    await scheduledProduct(
      ids,
      { slug: "launch-piece", color: "black" },
      new Date(Date.now() + 86_400_000),
    );

    // A scheduled entry is a DRAFT carrying `scheduledPublishAt`; the sweep
    // flips its status when the date falls due. See `_catalog-fixtures.ts` for
    // why the obvious fixture for this test is the wrong one.
    expect(slugs(await get("/catalog/products"))).toEqual(["visible"]);
    const scheduled = await prisma.entry.findFirstOrThrow({ where: { slug: "launch-piece" } });
    expect(scheduled.status, "the fixture must really be a scheduled row").toBe("DRAFT");
    expect(scheduled.scheduledPublishAt).not.toBeNull();
  });

  it("S8 🔴 the price follows the caller's group, resolved from the session (AC 3)", async () => {
    const entry = await publishedProduct(ids, { slug: "bag-one", priceCents: 100_000 });
    const me = await asUser(app);
    const { price } = await priceListMember(me.id, entry.id, 90_000);

    const guest = page(await get("/catalog/products")).products[0]!;
    const member = page(await get("/catalog/products", me.cookie)).products[0]!;

    expect(guest.price.amountMinor).toBe(100_000);
    expect(guest.price.source).toBe("base");
    // Asserted against the EntryPrice row rather than against a repeated
    // literal: the number in the response has to be the number in the table.
    expect(member.price.amountMinor).toBe(price.amountMinor);
    expect(member.price.source).toBe("price_list");
  });

  it("S9 🔴 the group cannot be asked for — it comes from the session or not at all", async () => {
    const entry = await publishedProduct(ids, { slug: "bag-one", priceCents: 100_000 });
    const me = await asUser(app);
    const { group, list } = await priceListMember(me.id, entry.id, 90_000);

    // There is no parameter that names a group or a price list, so a caller
    // cannot ask for somebody else's price. The body is closed, which turns the
    // attempt into a 400 rather than a silently ignored parameter.
    for (const attempt of [
      `groupId=${group.id}`,
      `priceListId=${list.id}`,
      "customerGroup=wholesale",
    ]) {
      const res = await get(`/catalog/products?${attempt}`);
      expect(res.statusCode, attempt).toBe(400);
    }
    expect(page(await get("/catalog/products")).products[0]!.price.amountMinor).toBe(100_000);
  });

  it("S10 no credential or internal annotation reaches a public card", async () => {
    await publishedProduct(ids, { slug: "birch-30" });
    const res = await get("/catalog/products");
    expectNoPii(res.json());
    expect(res.body).not.toContain("visibleToRoleIds");
    expect(res.body).not.toContain("scheduledPublishAt");
  });
});

describe("a converted price says how old the arithmetic behind it is (#980)", () => {
  // The instance seed ships EUR alone (one currency, one transaction currency).
  // A second is an admin act — rows, no migration — so these scenarios do it.
  beforeEach(async () => {
    await prisma.currency.create({
      data: { code: "USD", name: "US dollar", symbol: "$", minorUnit: 2, isActive: true },
    });
    await bustCurrencyCache();
  });

  /** An observation of EUR to USD, dated. */
  const rate = (value: string, effectiveAt: string) =>
    prisma.exchangeRate.create({
      data: { fromCode: "EUR", toCode: "USD", rate: value, effectiveAt: new Date(effectiveAt) },
    });

  it("S1 a converted card carries `rateUsedAt` — the observation, not the read time", async () => {
    await publishedProduct(ids, { slug: "birch-30", title: "Birch 30", priceCents: 1_500_000 });
    await rate("1.10", "2020-01-01T00:00:00.000Z");
    await rate("1.20", "2026-06-01T00:00:00.000Z");

    const card = page(await get("/catalog/products?currency=USD")).products[0]!;

    // 🔴 The whole of #980, at the surface an operator can actually read. The
    // resolver has carried `rateUsedAt` since M29; it was dropped at the DTO,
    // so a price converted at a six-year-old rate was indistinguishable from
    // one converted this morning on every response the system serves.
    expect(card.price.source).toBe("converted");
    expect(card.price.approximate).toBe(true);
    expect(card.price.rateUsedAt).toBe("2026-06-01T00:00:00.000Z");
    // Not the read time — the point is the age of the arithmetic, and a field
    // that reported "now" would be a field that always looks fresh.
    expect(card.price.rateUsedAt).not.toBe(new Date().toISOString());
    // And what would actually be charged is unchanged by any of it.
    expect(card.price.transactionCurrency).toBe("EUR");
  });

  it("S2 a six-year-old rate is still used, and still says so", async () => {
    await publishedProduct(ids, { slug: "kite-28", title: "Kite 28", priceCents: 900_000 });
    await rate("1.10", "2020-01-01T00:00:00.000Z");

    const card = page(await get("/catalog/products?currency=USD")).products[0]!;

    // There is no staleness threshold anywhere, deliberately: refusing to show
    // a price is worse than showing an old conversion of one. Reporting the age
    // is therefore the ONLY mitigation available, which is why it is not
    // optional. If this ever 404s or drops the price, a bound was introduced.
    expect(card.price.amountMinor).toBe(990_000);
    expect(card.price.rateUsedAt).toBe("2020-01-01T00:00:00.000Z");
  });

  it("S3 an unconverted price has no `rateUsedAt` at all, rather than a null one", async () => {
    await publishedProduct(ids, { slug: "constance", title: "Constance", priceCents: 500_000 });

    const base = page(await get("/catalog/products?currency=USD")).products[0]!;
    // No rate exists, so the card shows the REAL price in the base currency and
    // says `source: "base"` — the live contract, and since #980 the only one.
    // `convertForDisplay` used to answer this same question with `null`.
    expect(base.price).toMatchObject({ source: "base", amountMinor: 500_000 });
    expect(base.price.currency.code).toBe("EUR");
    expect(base.price.approximate).toBeUndefined();
    expect(base.price.rateUsedAt, "an absent date, not a null one").toBeUndefined();

    const home = page(await get("/catalog/products")).products[0]!;
    expect(home.price.rateUsedAt).toBeUndefined();
  });

  it("S30 🔴 a field no code names filters and counts once the product type marks it (#1286)", async () => {
    // A wine shop's field: nothing in the catalogue knows the word.
    const grape = await prisma.contentFieldDefinition.create({
      data: {
        key: "grape",
        label: "Grape",
        type: "SELECT",
        config: { options: [{ value: "syrah", label: "Syrah" }, { value: "merlot" }], facet: true },
      },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: ids.productTypeId, fieldId: grape.id, sortOrder: 90 },
    });
    await publishedProduct(ids, { slug: "a", data: { grape: "syrah" } });
    await publishedProduct(ids, { slug: "b", data: { grape: "merlot" } });
    await publishedProduct(ids, { slug: "c" });

    expect(slugs(await get("/catalog/products?attribute=grape:syrah"))).toEqual(["a"]);
    expect(
      page(await get("/catalog/products?attribute=grape:syrah&attribute=grape:merlot")).total,
    ).toBe(2);
    const facets = (await get("/catalog/facets")).json() as Facets;
    expect(facets.attributes.find((a) => a.key === "grape")).toEqual({
      key: "grape",
      label: "Grape",
      options: [
        { value: "merlot", label: "merlot", count: 1 },
        { value: "syrah", label: "Syrah", count: 1 },
      ],
    });
  });

  it("S31 400 — a field the catalogue does not offer, the retired parameters, a malformed attribute", async () => {
    // Refused, never ignored: an ignored filter is a shopper told the shelf
    // was narrowed when it was not.
    const unknown = expectError(
      await get("/catalog/products?attribute=condition:new"),
      400,
      "BAD_REQUEST",
    );
    expect(unknown.message).toContain("condition");
    // The names the catalogue carried in code are gone from the contract. The
    // fourth was a former client's, and `neutrality:check` keeps it out of
    // this file too; the schema refuses it as it refuses these.
    for (const name of ["color", "material", "condition"]) {
      expectValidationError(await get(`/catalog/products?${name}=x`), name);
      expectValidationError(await get(`/catalog/facets?${name}=x`), name);
    }
    // Named by position: the refusal says WHICH of the repeated values it was.
    expectValidationError(await get("/catalog/products?attribute=color"), "attribute.0");
  });

  it("S32 🔒 a facet field only a permission may read is neither a filter nor a facet", async () => {
    await prisma.contentTypeField.updateMany({
      where: { contentTypeId: ids.productTypeId, field: { key: "color" } },
      data: { readPermission: "inventory.view" },
    });
    await publishedProduct(ids, { slug: "a", color: "black", material: "wool" });

    // A filter on it would answer, one request at a time, what the card withholds.
    expectError(await get("/catalog/products?attribute=color:black"), 400, "BAD_REQUEST");
    const facets = (await get("/catalog/facets")).json() as Facets;
    expect(facets.attributes.map((a) => a.key)).toEqual(["material"]);
    expect(JSON.stringify(facets)).not.toContain("black");
  });
});

describe("GET /catalog/facets — the counts beside the filters", () => {
  it("S11 🔴 every facet count equals the list it produces (AC 2)", async () => {
    await publishedProduct(ids, { slug: "a", color: "black", material: "leather" });
    await publishedProduct(ids, { slug: "b", color: "black", material: "canvas" });
    await publishedProduct(ids, { slug: "c", color: "brown", material: "leather" });

    const facets = (await get("/catalog/facets")).json() as Facets;

    // The claim and the thing it claims about, compared for EVERY value rather
    // than for one — a filter and an aggregation that disagree usually agree
    // about the common case.
    let checked = 0;
    for (const { param, count } of facetFilters(facets)) {
      const list = page(await get(`/catalog/products?${param}`));
      expect(list.total, param).toBe(count);
      checked += 1;
    }
    // Non-vacuous: an empty facet set would satisfy the loop above trivially,
    // and the four attribute values are the ones #1286 moved.
    expect(checked).toBeGreaterThanOrEqual(4);
    expect(facetFilters(facets).filter((f) => f.param.startsWith("attribute=")).length).toBe(4);
  });

  it("S12 🔴 counts stay true under an applied filter (AC 2)", async () => {
    await publishedProduct(ids, { slug: "a", color: "black", material: "leather" });
    await publishedProduct(ids, { slug: "b", color: "black", material: "canvas" });
    await publishedProduct(ids, { slug: "c", color: "brown", material: "leather" });

    const facets = (await get("/catalog/facets?attribute=color:black")).json() as Facets;
    for (const facet of attribute(facets, "material")) {
      const list = page(
        await get(`/catalog/products?attribute=color:black&attribute=material:${facet.value}`),
      );
      expect(list.total, `material=${facet.value}`).toBe(facet.count);
    }
    expect(attribute(facets, "material").length).toBeGreaterThan(0);
  });

  it("S13 🔴 a filter matching nothing gives empty facets, not a 500 (AC 1)", async () => {
    await publishedProduct(ids, { slug: "a", color: "black" });

    const res = await get("/catalog/facets?attribute=color:chartreuse");
    expect(res.statusCode).toBe(200);
    // Every family present and empty, rather than the families disappearing: a
    // storefront renders the filter panel from this, and a missing key is a
    // panel that loses its controls the moment a search returns nothing.
    const facets = res.json() as Facets;
    expect(facets.brand).toEqual([]);
    expect(facets.availability).toEqual([]);
    expect(facets.attributes).toEqual([
      { key: "color", label: "Color", options: [] },
      { key: "material", label: "Material", options: [] },
    ]);
  });

  it("S14 🔴 a draft is not counted in any facet (AC 4)", async () => {
    await publishedProduct(ids, { slug: "visible", color: "black" });
    await draftProduct(ids, { slug: "draft-piece", color: "black" });

    const facets = (await get("/catalog/facets")).json() as Facets;
    const black = attribute(facets, "color").find((f) => f.value === "black");
    // A facet count is an aggregation, which is a second place the visibility
    // rule has to be applied — and the place it is most often forgotten,
    // because the leak shows as a number rather than as a product.
    expect(black?.count).toBe(1);
  });

  it("S15 400 — the facets endpoint refuses the same bad input as the list", async () => {
    expectValidationError(await get("/catalog/facets?sort=nonsense"), "sort");
    expectValidationError(await get("/catalog/facets?admin=true"), "admin");
  });

  it("S33 a facet field's label and option labels are in the reader's language (#1286)", async () => {
    const color = await prisma.contentFieldDefinition.findUniqueOrThrow({
      where: { key: "color" },
    });
    await writeEntityTranslation({
      entityType: "contentField",
      entityId: color.id,
      field: "label",
      locale: "fa",
      value: "رنگ",
    });
    await writeEntityTranslation({
      entityType: "contentField",
      entityId: color.id,
      field: "options",
      locale: "fa",
      value: JSON.stringify({ black: "مشکی" }),
    });
    await publishedProduct(ids, { slug: "a", color: "black" });
    await publishedProduct(ids, { slug: "b", color: "brown" });

    const persian = (
      await app.inject({
        method: "GET",
        url: "/catalog/facets",
        headers: { "accept-language": "fa" },
      })
    ).json() as Facets;
    // The label is translated; the VALUE is what is stored and filtered on,
    // and an option with no translation keeps its own.
    expect(persian.attributes.find((a) => a.key === "color")).toEqual({
      key: "color",
      label: "رنگ",
      options: [
        { value: "black", label: "مشکی", count: 1 },
        { value: "brown", label: "brown", count: 1 },
      ],
    });
    // A second language is a second cache entry, not the first one's answer.
    const english = (await get("/catalog/facets")).json() as Facets;
    expect(english.attributes.find((a) => a.key === "color")?.label).toBe("Color");
  });
});

describe("GET /catalog/products/{slug} — one piece", () => {
  it("S16 200 — the full detail, with its price resolved", async () => {
    await publishedProduct(ids, { slug: "birch-30", title: "Birch 30", priceCents: 1_500_000 });

    const res = await get("/catalog/products/birch-30");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { slug: string; title: string; price: { amountMinor: number } };
    expect(body).toMatchObject({ slug: "birch-30", title: "Birch 30" });
    expect(body.price.amountMinor).toBe(1_500_000);
  });

  it("S17 🔴 a draft and a scheduled piece are both 404 (AC 4)", async () => {
    await draftProduct(ids, { slug: "draft-piece" });
    await scheduledProduct(ids, { slug: "launch-piece" }, new Date(Date.now() + 86_400_000));

    for (const slug of ["draft-piece", "launch-piece"]) {
      const res = await get(`/catalog/products/${slug}`);
      expect(res.statusCode, slug).toBe(404);
      expect((res.json() as { error: { code: string } }).error.code).toBe("NOT_FOUND");
    }
  });

  it("S18 🔴 an unpublished slug answers exactly as one that never existed", async () => {
    await draftProduct(ids, { slug: "draft-piece" });

    const unpublished = await get("/catalog/products/draft-piece");
    const nonexistent = await get("/catalog/products/no-such-piece-at-all");

    expect(unpublished.statusCode).toBe(nonexistent.statusCode);
    // Byte-identical: a different message would tell a scraper which slugs are
    // real and merely not launched yet, which is the whole value of an embargo.
    expect(unpublished.body).toBe(nonexistent.body);
  });

  it("S19 🔴 the detail price follows the caller too (AC 3)", async () => {
    const entry = await publishedProduct(ids, { slug: "bag-one", priceCents: 100_000 });
    const me = await asUser(app);
    const { price } = await priceListMember(me.id, entry.id, 90_000);

    const guest = (await get("/catalog/products/bag-one")).json() as {
      price: { amountMinor: number; source: string };
    };
    const member = (await get("/catalog/products/bag-one", me.cookie)).json() as {
      price: { amountMinor: number; source: string };
    };

    expect(guest.price).toMatchObject({ amountMinor: 100_000, source: "base" });
    expect(member.price).toMatchObject({ amountMinor: price.amountMinor, source: "price_list" });
  });

  it("S20 no credential or internal annotation reaches the detail", async () => {
    await publishedProduct(ids, { slug: "birch-30" });
    const res = await get("/catalog/products/birch-30");
    expectNoPii(res.json());
    expect(res.body).not.toContain("visibleToRoleIds");
  });
});

describe("GET /catalog/brands — the houses", () => {
  it("S21 200 — published brands, paginated", async () => {
    await publishedBrand(ids, "Alpine Goods");

    const res = await get("/catalog/brands");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { brands: { title: string }[]; total: number; pageSize: number };
    expect(body.total).toBe(2);
    expect(body.brands.map((b) => b.title).sort()).toEqual(["Alpine Goods", "Example Works"]);
  });

  it("S22 200 — an empty page past the end, with the true total", async () => {
    const res = await get("/catalog/brands?page=99");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { brands: unknown[]; total: number };
    expect(body.brands).toEqual([]);
    expect(body.total).toBe(1);
  });
});

describe("GET /catalog/products?search= — the letters and digits people type for one another", () => {
  it("S3a 200 — Arabic and Persian letters, their digits, ZWNJ and spaces fold on both sides", async () => {
    await publishedProduct(ids, { slug: "bag", title: "کیف چرمی ۵۰۰ گرمی" });
    await publishedProduct(ids, {
      slug: "lamp",
      title: "Desk Lamp",
      data: { reference: "LMP-42" },
    });

    for (const search of ["كيف", "کیف‌چرمی", "کیفچرمی", "500", "٥٠٠", "چرمی 500"]) {
      expect(
        slugs(await get(`/catalog/products?search=${encodeURIComponent(search)}`)),
        search,
      ).toEqual(["bag"]);
    }
    for (const search of ["lmp42", "LMP 42", "desk-lamp"]) {
      expect(
        slugs(await get(`/catalog/products?search=${encodeURIComponent(search)}`)),
        search,
      ).toEqual(["lamp"]);
    }
  });

  it("S3b 200 — `%` and `_` are characters, not wildcards; nothing but punctuation matches nothing", async () => {
    await publishedProduct(ids, { slug: "half", title: "50% off", data: { tagline: "a_b" } });
    await publishedProduct(ids, { slug: "fifty", title: "Fifty" });

    expect(slugs(await get(`/catalog/products?search=${encodeURIComponent("50%")}`))).toEqual([
      "half",
    ]);
    expect(slugs(await get(`/catalog/products?search=${encodeURIComponent("%")}`))).toEqual([]);
    expect(slugs(await get(`/catalog/products?search=${encodeURIComponent("_")}`))).toEqual([]);
    const res = await get(`/catalog/products?search=${encodeURIComponent("%%")}`);
    expect(res.statusCode).toBe(200);
    expect(page(res).total).toBe(0);
  });

  it("S3c 200 — a query under three letters is a real search, folded like a long one", async () => {
    await publishedProduct(ids, { slug: "bag", title: "کیف چرمی" });
    await publishedProduct(ids, { slug: "lamp", title: "Desk Lamp" });

    expect(slugs(await get(`/catalog/products?search=${encodeURIComponent("كي")}`))).toEqual([
      "bag",
    ]);
    expect(slugs(await get(`/catalog/products?search=${encodeURIComponent("L")}`))).toEqual([
      "lamp",
    ]);
    expect(slugs(await get(`/catalog/products?search=${encodeURIComponent("%")}`))).toEqual([]);
  });

  it("S3d 400 — on a catalogue larger than its cap, a one-letter query is bounded, and a longer one is not", async () => {
    const { resetEntryRowEstimateForTests } =
      await import("../../../src/repositories/catalog/product-query.repository.js");
    await publishedProduct(ids, { slug: "lamp", title: "Desk Lamp" });
    // The planner's estimate of the table, as `pg_class` would give it for a
    // catalogue of sixty thousand entries.
    const original = prisma.$queryRaw.bind(prisma);
    const spy = vi
      .spyOn(prisma, "$queryRaw")
      .mockImplementation(((query: { sql?: string }, ...rest: unknown[]) =>
        query?.sql?.includes("pg_class")
          ? Promise.resolve([{ estimate: 60_000 }])
          : (original as (...args: unknown[]) => unknown)(query, ...rest)) as never);
    resetEntryRowEstimateForTests();
    try {
      const short = await get(`/catalog/products?search=l`);
      expectError(short, 400, "BAD_REQUEST");
      expect(short.json().error.message).toContain("50000");
      expect(slugs(await get(`/catalog/products?search=lam`))).toEqual(["lamp"]);
    } finally {
      spy.mockRestore();
      resetEntryRowEstimateForTests();
    }
  });
});

describe("GET /catalog/products?ids= — these products, in the order given", () => {
  it("S3e 200 — the published ones, in the caller's order, each once; the rest absent and uncounted", async () => {
    const a = await publishedProduct(ids, { slug: "a" });
    const b = await publishedProduct(ids, { slug: "b" });
    const c = await publishedProduct(ids, { slug: "c" });
    const draft = await draftProduct(ids, { slug: "draft" });

    const res = await get(
      `/catalog/products?ids=${[c.id, a.id, draft.id, "no-such-id", c.id, b.id].join(",")}`,
    );
    expect(res.statusCode).toBe(200);
    expect(slugs(res)).toEqual(["c", "a", "b"]);
    expect(page(res).total).toBe(3);
    // Another order is another answer: the ids decide it, not the newest first.
    expect(slugs(await get(`/catalog/products?ids=${[a.id, b.id, c.id].join(",")}`))).toEqual([
      "a",
      "b",
      "c",
    ]);
    // The other filters still narrow, and the page still pages.
    expect(slugs(await get(`/catalog/products?ids=${[c.id, a.id].join(",")}&search=a`))).toEqual([
      "a",
    ]);
    const second = await get(
      `/catalog/products?ids=${[c.id, a.id, b.id].join(",")}&pageSize=2&page=2`,
    );
    expect(slugs(second)).toEqual(["b"]);
    expect(page(second).total).toBe(3);
  });

  it("S3f 400 — a sort beside the ids, an empty set, and more than a page", async () => {
    const a = await publishedProduct(ids, { slug: "a" });
    const sorted = await get(`/catalog/products?ids=${a.id}&sort=newest`);
    expectError(sorted, 400, "BAD_REQUEST");
    expect(sorted.json().error.message).toContain("sort");
    expectError(await get(`/catalog/products?ids=,`), 400, "BAD_REQUEST");
    const many = Array.from({ length: 101 }, (_, i) => `id${i}`).join(",");
    expectError(await get(`/catalog/products?ids=${many}`), 400, "BAD_REQUEST");
    // The facets count a filter set, not a row of chosen cards.
    expect((await get(`/catalog/facets?ids=${a.id}`)).statusCode).toBe(400);
  });
});

describe("GET /catalog/products?inStockFirst=true — what can be bought, first", () => {
  it("S3g 200 — in stock before the rest, each part in the sort's order; off, the sort alone", async () => {
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    // Newest first: sold-new, stock-mid, none-older, stock-old.
    const make = async (
      slug: string,
      minutes: number,
      availability: string | null,
      priceCents: number,
    ) => {
      const row = await publishedProduct(ids, {
        slug,
        priceCents,
        ...(availability ? { availability } : {}),
      });
      await prisma.entry.update({
        where: { id: row.id },
        data: {
          publishedAt: at(minutes),
          // No availability at all: the key is there and null.
          ...(availability
            ? {}
            : { data: { ...(row.data as Record<string, string | number>), availability: null } }),
        },
      });
    };
    await make("sold-new", 1, "sold", 300);
    await make("stock-mid", 2, "in_stock", 200);
    await make("none-older", 3, null, 100);
    await make("stock-old", 4, "in_stock", 400);

    expect(slugs(await get(`/catalog/products`))).toEqual([
      "sold-new",
      "stock-mid",
      "none-older",
      "stock-old",
    ]);
    expect(slugs(await get(`/catalog/products?inStockFirst=true`))).toEqual([
      "stock-mid",
      "stock-old",
      "sold-new",
      "none-older",
    ]);
    expect(slugs(await get(`/catalog/products?inStockFirst=true&sort=price_asc`))).toEqual([
      "stock-mid",
      "stock-old",
      "none-older",
      "sold-new",
    ]);
    expect(slugs(await get(`/catalog/products?inStockFirst=false`))).toEqual([
      "sold-new",
      "stock-mid",
      "none-older",
      "stock-old",
    ]);
  });

  it("S3h 400 — beside ids, which set the order; not a facets parameter", async () => {
    const a = await publishedProduct(ids, { slug: "a" });
    const res = await get(`/catalog/products?ids=${a.id}&inStockFirst=true`);
    expectError(res, 400, "BAD_REQUEST");
    expect(res.json().error.message).toContain("inStockFirst");
    expect((await get(`/catalog/facets?inStockFirst=true`)).statusCode).toBe(400);
  });
});

describe("a card carries the fields its product type names for it", () => {
  async function cardField(key: string, type: string, config: Record<string, unknown> = {}) {
    const field = await prisma.contentFieldDefinition.create({
      data: { key, label: key, type: type as "TEXT", config: config as object },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: ids.productTypeId, fieldId: field.id, sortOrder: 50 },
    });
  }
  async function nameOnCard(fields: string[]) {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { id: ids.productTypeId } });
    const config = (type.config ?? {}) as Record<string, unknown>;
    await prisma.contentType.update({
      where: { id: ids.productTypeId },
      data: { config: { ...config, card: { fields } } as object },
    });
  }

  it("S2a 200 — the named fields, a reference as its published entry, null where empty; none by default", async () => {
    await cardField("selling_unit", "TEXT");
    await cardField("edit", "REFERENCE", { refContentTypeKey: "collection" });
    const edit = await publishedCollection(ids, "spring-edit", "The Spring Edit");
    await publishedProduct(ids, {
      slug: "birch-30",
      data: { selling_unit: "500 g", edit: edit.id },
    });
    await publishedProduct(ids, { slug: "kite-28" });

    type Fielded = Card & { fields: Record<string, unknown> };
    const before = (await get("/catalog/products")).json() as { products: Fielded[] };
    expect(before.products.map((p) => p.fields)).toEqual([{}, {}]);

    await nameOnCard(["selling_unit", "edit"]);
    const after = (await get("/catalog/products")).json() as { products: Fielded[] };
    const by = (slug: string) => after.products.find((p) => p.slug === slug)!.fields;
    expect(by("birch-30")).toEqual({
      selling_unit: "500 g",
      edit: { id: edit.id, type: "collection", slug: "spring-edit", title: "The Spring Edit" },
    });
    expect(by("kite-28")).toEqual({ selling_unit: null, edit: null });

    // A reference to an entry that is no longer published reads as nothing.
    await prisma.entry.update({ where: { id: edit.id }, data: { status: "DRAFT" } });
    const hidden = (await get("/catalog/products")).json() as { products: Fielded[] };
    expect(hidden.products.find((p) => p.slug === "birch-30")!.fields.edit).toBeNull();
  });

  it("S2b 🔒 a field with a read permission or a members-only gate never reaches a card", async () => {
    await cardField("cost_note", "TEXT");
    await cardField("members_note", "TEXT", { requiresEntitlement: "vip" });
    await prisma.contentTypeField.updateMany({
      where: { contentTypeId: ids.productTypeId, field: { key: "cost_note" } },
      data: { readPermission: "content.edit" },
    });
    await publishedProduct(ids, {
      slug: "birch-30",
      data: { cost_note: "SECRET-COST", members_note: "SECRET-MEMBERS" },
    });
    await nameOnCard(["cost_note", "members_note"]);

    const res = await get("/catalog/products");
    expect((res.json() as { products: { fields: object }[] }).products[0]!.fields).toEqual({});
    expect(res.body).not.toContain("SECRET-");
  });
});

describe("a collection's and a brand's card carry the id the product list filters by", () => {
  it("S21a 200 — a brand card's `id` is what `?brand=` takes", async () => {
    const other = await publishedBrand(ids, "Alpine Goods");
    await publishedProduct(ids, { slug: "birch-30" });
    await publishedProduct(ids, { slug: "flap", brandId: other.id });

    const brands = (await get("/catalog/brands")).json() as {
      brands: { id: string; slug: string }[];
    };
    const card = brands.brands.find((b) => b.slug === other.slug);
    expect(card?.id).toBe(other.id);
    expect(slugs(await get(`/catalog/products?brand=${card!.id}`))).toEqual(["flap"]);
  });

  it("S27a 200 — a collection card's `id` is what `?collectionId=` takes", async () => {
    const edit = await publishedCollection(ids, "spring-edit", "The Spring Edit");
    const member = await publishedProduct(ids, { slug: "birch-30" });
    await publishedProduct(ids, { slug: "kite-28" });
    await prisma.entryReference.create({
      data: {
        fromEntryId: member.id,
        toEntryId: edit.id,
        fieldKey: "collections.collection",
        sortOrder: 0,
      },
    });

    const list = (await get("/catalog/collections")).json() as {
      collections: { id: string; slug: string }[];
    };
    expect(list.collections).toEqual([
      expect.objectContaining({ id: edit.id, slug: "spring-edit" }),
    ]);
    expect(slugs(await get(`/catalog/products?collectionId=${list.collections[0]!.id}`))).toEqual([
      "birch-30",
    ]);
  });
});

describe("GET /catalog/brands/{slug} — a house and its pieces", () => {
  it("S23 200 — the brand and its published products", async () => {
    await publishedProduct(ids, { slug: "birch-30" });

    const res = await get("/catalog/brands/example-works");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { brand: { slug: string }; products: Card[]; total: number };
    expect(body.brand.slug).toBe("example-works");
    expect(body.products.map((p) => p.slug)).toEqual(["birch-30"]);
    expect(body.total).toBe(1);
  });

  it("S24 🔴 a draft product is absent from its brand's page too (AC 4)", async () => {
    await publishedProduct(ids, { slug: "visible" });
    await draftProduct(ids, { slug: "draft-piece" });

    const body = (await get("/catalog/brands/example-works")).json() as {
      products: Card[];
      total: number;
    };
    // A third place the same rule has to hold. A membership list is where a
    // visibility filter is most often written once and forgotten.
    expect(body.products.map((p) => p.slug)).toEqual(["visible"]);
    expect(body.total).toBe(1);
  });

  it("S25 404 — an unknown brand, in the standard envelope", async () => {
    const res = await get("/catalog/brands/no-such-house");
    expect(res.statusCode).toBe(404);
    expect((res.json() as { error: { code: string } }).error.code).toBe("NOT_FOUND");
  });

  it("S26 200 — a brand with no products is an empty list, not a 404", async () => {
    const empty = await publishedBrand(ids, "Empty House");
    const res = await get(`/catalog/brands/${empty.slug}`);
    expect(res.statusCode).toBe(200);
    expect((res.json() as { products: unknown[]; total: number }).total).toBe(0);
  });
});

describe("GET /catalog/collections — the edits", () => {
  it("S27 200 — published collections, and an empty catalogue is still a 200", async () => {
    const empty = await get("/catalog/collections");
    expect(empty.statusCode).toBe(200);
    expect(empty.json() as { collections: unknown[]; total: number }).toMatchObject({
      collections: [],
      total: 0,
    });

    await publishedCollection(ids, "spring-edit", "The Spring Edit");
    const res = await get("/catalog/collections");
    expect(
      (res.json() as { collections: { slug: string }[] }).collections.map((c) => c.slug),
    ).toEqual(["spring-edit"]);
  });
});

describe("GET /catalog/collections and /catalog/brands — the picture", () => {
  it("200 — a cover and a logo come in every size, and null where there is none", async () => {
    const [cover, logo] = [
      await aPictureIn(ROOT_ORGANIZATION_ID),
      await aPictureIn(ROOT_ORGANIZATION_ID),
    ];
    for (const [contentTypeId, key] of [
      [ids.collectionTypeId, "cover"],
      [ids.brandTypeId, "logo"],
    ] as const) {
      const field = await prisma.contentTypeField.findFirst({
        where: { contentTypeId, field: { key } },
      });
      expect(field, `the ${key} field of the shipped type`).not.toBeNull();
    }
    const edit = await publishedCollection(ids, "spring-edit");
    await publishedCollection(ids, "bare");
    await prisma.entry.update({
      where: { id: edit.id },
      data: { data: { cover: { assetId: cover } } },
    });
    await prisma.entry.update({
      where: { id: ids.brandId },
      data: { data: { logo: { assetId: logo } } },
    });
    const { collections } = (await get("/catalog/collections")).json() as {
      collections: { slug: string; cover: unknown }[];
    };
    const covers = Object.fromEntries(collections.map((one) => [one.slug, one.cover]));
    expect(covers["spring-edit"]).toMatchObject(pictureAnswer(cover));
    expect(covers.bare).toBeNull();
    const { brands } = (await get("/catalog/brands")).json() as {
      brands: { id: string; logo: unknown }[];
    };
    expect(brands.find((one) => one.id === ids.brandId)!.logo).toMatchObject(pictureAnswer(logo));
  });
});

describe("GET /catalog/collections — the tree", () => {
  it("S27b 200 — `parentId` is the collection it is filed under, null at the root and under a draft", async () => {
    const root = await publishedCollection(ids, "nuts");
    const child = await publishedCollection(ids, "almonds");
    const hidden = await publishedCollection(ids, "seasonal");
    const orphan = await publishedCollection(ids, "summer");
    for (const [id, parentId] of [
      [child.id, root.id],
      [orphan.id, hidden.id],
    ] as const) {
      await prisma.entry.update({ where: { id }, data: { parentId } });
    }
    await prisma.entry.update({ where: { id: hidden.id }, data: { status: "DRAFT" } });
    const { collections } = (await get("/catalog/collections")).json() as {
      collections: { slug: string; parentId: string | null }[];
    };
    const parents = Object.fromEntries(collections.map((one) => [one.slug, one.parentId]));
    expect(parents).toMatchObject({ nuts: null, almonds: root.id, summer: null });
  });
});

describe("GET /catalog/collections/{slug} — one edit and its pieces", () => {
  it("S28 200 — the collection, with paging metadata", async () => {
    await publishedCollection(ids, "spring-edit", "The Spring Edit");

    const res = await get("/catalog/collections/spring-edit");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { collection: { slug: string }; total: number; page: number };
    expect(body.collection.slug).toBe("spring-edit");
    expect(body.page).toBe(1);
  });

  it("S29 404 — an unknown collection answers as one that never existed", async () => {
    const res = await get("/catalog/collections/no-such-edit");
    expect(res.statusCode).toBe(404);
    expect((res.json() as { error: { code: string } }).error.code).toBe("NOT_FOUND");
  });
});

describe("a signed-in buyer's catalogue answer is never cached for the next one (F-057)", () => {
  it("🔒 a guest's answer is public; a member's is private, no-store; both vary on the credential", async () => {
    await publishedProduct(ids, { slug: "birch-30", title: "Birch 30", priceCents: 1_500_000 });
    const me = await asUser(app);
    for (const url of ["/catalog/products", "/catalog/products/birch-30", "/catalog/facets"]) {
      const guest = await get(url);
      const member = await get(url, me.cookie);
      expect(guest.statusCode, url).toBe(200);
      expect(member.statusCode, url).toBe(200);
      expect(guest.headers["cache-control"], url).toBe("public, max-age=60");
      expect(member.headers["cache-control"], url).toBe("private, max-age=0, no-store");
      for (const res of [guest, member]) {
        expect(String(res.headers.vary), url).toMatch(/Cookie/);
        expect(String(res.headers.vary), url).toMatch(/Authorization/);
      }
    }
  });
});

describe("the facets and the brand and collection pages are read as the grid is (F-455, F-456)", () => {
  /** A member of a plan that confers `content.read`, signed in. */
  async function memberOf() {
    const { createPlan, createPlanCategory } =
      await import("../../../src/services/membership/plan.service.js");
    const { activate } = await import("../../../src/services/membership/subscription.service.js");
    const { bustEntitlements } = await import("../../../src/lib/cache/entitlement-cache.js");
    await bustEntitlements();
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
    const me = await asUser(app);
    await activate({ userId: me.id, planId, source: "PURCHASED" });
    return me;
  }

  it("🔴 F-455 S34 — a member-only product is counted in a member's facets, and in nobody else's", async () => {
    await publishedProduct(ids, { slug: "open-one", color: "red" });
    await publishedProduct(ids, {
      slug: "members-one",
      color: "red",
      data: { requires_entitlement: "content.read" },
    });
    const me = await memberOf();
    const total = (facets: Facets) => facets.availability.reduce((sum, f) => sum + f.count, 0);

    const guest = (await get("/catalog/facets")).json() as Facets;
    const member = (await get("/catalog/facets", me.cookie)).json() as Facets;
    const grid = page(await get("/catalog/products", me.cookie));

    expect(grid.total).toBe(2);
    expect(total(guest)).toBe(1);
    expect(total(member), "the member's facets count what the member's grid shows").toBe(2);
  });

  it("🔴 F-456 S35 — a member pays on the brand page and on the collection page what the grid shows", async () => {
    const entry = await publishedProduct(ids, { slug: "bag-one", priceCents: 100_000 });
    const me = await asUser(app);
    await priceListMember(me.id, entry.id, 90_000);
    const collection = await publishedCollection(ids, "edit", "The edit");
    await prisma.entryReference.create({
      data: {
        fromEntryId: entry.id,
        toEntryId: collection.id,
        fieldKey: "collections.collection",
        sortOrder: 0,
      },
    });

    const grid = page(await get("/catalog/products", me.cookie)).products[0]!;
    expect(grid.price.source).toBe("price_list");
    for (const url of ["/catalog/brands/example-works", `/catalog/collections/edit`]) {
      const res = await get(url, me.cookie);
      expect(res.statusCode, url).toBe(200);
      const card = (res.json() as { products: Card[] }).products[0];
      expect(card, url).toBeDefined();
      expect(card!.price.amountMinor, url).toBe(grid.price.amountMinor);
      expect(card!.price.source, url).toBe("price_list");
      // A page that now depends on the reader is never stored for the next one.
      expect(res.headers["cache-control"], url).toBe("private, max-age=0, no-store");
      expect((await get(url)).headers["cache-control"], url).toBe("public, max-age=60");
    }
  });

  it("F-456 S36 — the brand page takes the grid's `currency`, so the card is priced in it", async () => {
    await publishedProduct(ids, { slug: "bag-one", priceCents: 100_000 });
    await prisma.currency.create({
      data: { code: "USD", name: "US dollar", symbol: "$", minorUnit: 2, isActive: true },
    });
    await prisma.exchangeRate.create({
      data: { fromCode: "EUR", toCode: "USD", rate: "1.20", effectiveAt: new Date("2026-06-01") },
    });
    await bustCurrencyCache();
    const grid = page(await get("/catalog/products?currency=USD")).products[0]!;
    expect(grid.price.source).toBe("converted");
    const res = await get("/catalog/brands/example-works?currency=USD");
    expect(res.statusCode).toBe(200);
    const card = (res.json() as { products: Card[] }).products[0]!;
    expect(card.price.source).toBe("converted");
    expect(card.price.amountMinor).toBe(grid.price.amountMinor);
  });
});

describe("#356: a product with translations is one card, and every card opens", () => {
  /** A row's Persian translation: a row of its own, with the same group and its own slug. */
  async function translate(id: string, slug: string, title: string) {
    const { contentTypeId, data, translationGroupId } = await prisma.entry.findUniqueOrThrow({
      where: { id },
    });
    return prisma.entry.create({
      data: {
        contentTypeId,
        data: data as object,
        translationGroupId,
        title,
        slug,
        locale: "fa",
        status: "PUBLISHED",
        publishedAt: new Date(),
      },
    });
  }

  it("S37 the grid, its counts, the brands, the collections and the search box each name it once", async () => {
    const product = await publishedProduct(ids, { slug: "bag", title: "Bag 77", color: "black" });
    const persian = await translate(product.id, "kif", "Kif 77");
    await translate(ids.brandId, "namuneh", "Namuneh Works");
    const collection = await prisma.entry.create({
      data: {
        contentTypeId: ids.collectionTypeId,
        title: "Summer Works",
        slug: "summer",
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
      },
    });
    await translate(collection.id, "tabestan", "Tabestan Works");

    const list = (await get("/catalog/products")).json() as {
      products: { slug: string }[];
      total: number;
    };
    expect(list).toMatchObject({ products: [{ slug: "bag" }], total: 1 });
    for (const { slug } of list.products) {
      expect((await get(`/catalog/products/${slug}`)).statusCode).toBe(200);
    }
    expect((await get("/catalog/facets")).json()).toMatchObject({
      total: 1,
      brand: [{ value: ids.brandId, count: 1 }],
    });
    expect((await get("/catalog/brands")).json()).toMatchObject({
      brands: [{ slug: "example-works" }],
      total: 1,
    });
    expect((await get("/catalog/collections")).json()).toMatchObject({
      collections: [{ slug: "summer" }],
      total: 1,
    });
    expect((await get("/catalog/suggest?q=77")).json()).toMatchObject({
      products: [{ slug: "bag" }],
    });
    expect((await get("/catalog/suggest?q=works")).json()).toMatchObject({
      brands: [{ slug: "example-works" }],
      collections: [{ slug: "summer" }],
    });

    // A list of ids names the rows themselves, whatever their language.
    const picked = (await get(`/catalog/products?ids=${persian.id}`)).json();
    expect(picked).toMatchObject({ products: [{ slug: "kif" }], total: 1 });
  });
});
