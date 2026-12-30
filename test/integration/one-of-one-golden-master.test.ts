import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { catalogFixture } = await import("../fixtures/catalog.js");
const { baseCurrency } = await import("../../src/services/currency/reference-data.js");
const { syncReference } = await import("../helpers/reference.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");

/**
 * The one-of-one golden master (M38 D38.4 / T38.1b AC7).
 *
 * M38 puts a `ProductUnit` underneath every product. The milestone's whole
 * safety claim is that a shop selling one-of-one pieces **cannot tell it
 * shipped**, and this file is the proof: it drives the public surfaces a
 * storefront actually reads and compares them byte-for-byte with a fixture
 * captured from `main` BEFORE the first schema change.
 *
 * The ordering is the point, and is why this file is committed on its own ahead
 * of the model. A golden master captured after the change proves only that the
 * change is self-consistent. Captured before it, any diff from here on is a
 * defect in M38 — never an expected consequence of it.
 *
 * ## Why the payloads are normalised rather than compared raw
 *
 * Ids are cuids and timestamps are wall-clock, so a raw comparison would fail
 * on the second run for reasons that have nothing to do with inventory.
 * `stabilise()` replaces each volatile value with a token the FIRST time it is
 * seen, in traversal order — so identity and ORDERING are still asserted (the
 * same entry referenced from two payloads gets the same token, and a reordered
 * list changes the tokens), while the clock is not.
 *
 * Regenerating the fixture is deliberately awkward: `UPDATE_GOLDEN_MASTER=1`.
 * During M38 there is no legitimate reason to run it.
 *
 * ## Re-captured once since, and why it is written down here
 *
 * **2026-09-18, wave 7 W7.12 (#840).** `cart.requiresShipping` was added to the
 * public cart payload. The field had been COMPUTED on every cart read since
 * M29 and stripped by the response schema, so the golden master was faithfully
 * recording a payload that was missing a field its own service had always
 * produced. This master caught the addition, which is what it is for; the
 * addition is deliberate, so the fixture was re-captured.
 *
 * The rule the M38 sentence above was written from still holds and is what
 * makes this note necessary: a regeneration is only ever legitimate when
 * somebody can say, here, WHICH change made the old payload wrong. A fixture
 * refreshed because a test went red is a golden master that has stopped being
 * one.
 *
 * **2026-09-28, M69 T69.3 — renamed, NOT re-captured.** The inputs were a real
 * fashion house and two of its products. They became `Example Works`,
 * `Birch 30` and `Kite 28` — chosen to keep the old alphabetical order — and
 * the fixture was edited by the same mapping, name for name. The master still
 * passes against it, which is the proof that the payloads moved by the names
 * and by nothing else.
 *
 * **2026-09-29, #1286 — `catalog.facets` re-captured, and nothing else.** The
 * facets response named four product fields in code (`color`, `material`,
 * `condition` and one former client's own attribute); it now lists the product
 * type's own facet fields under `attributes`. The change is the breaking one
 * recorded in `docs/api-versioning.md`, and the re-capture was checked to move
 * that one surface: every other surface's section of the fixture is
 * byte-identical.
 *
 * **2026-12-23, #248 — the product cards re-captured: one key each, nothing else.**
 * A product card now carries `variants`, always present, so a list can put a
 * size in the cart. A one-of-one piece has no variants, so every card gains
 * `variants: []` and the re-capture adds exactly that line to each; every other
 * byte is the same.
 *
 * **2026-12-23, #246 — `cart.after_add` re-captured: three keys, nothing else.**
 * A cart line now answers `lineKey`, `quantity` and `lineTotalMinor`, because a
 * line's quantity counts in the cart's money. For a one-of-one piece they say
 * what the payload already meant: the key is the product's own id, the quantity
 * is 1 and the line total is the unit price. The re-capture adds exactly those
 * three lines to the fixture; every other byte is the same.
 *
 * **2026-12-24 — `cart.after_add` re-captured: three keys, nothing else.** A
 * cart now answers its gift packaging: `giftPackagingOptions` (what it is
 * offered), `giftPackagingOption` (the one it gets) and `giftPackagingDropped`
 * (a choice taken off). A shop with no options answers `[]`, `null` and
 * `null`; the re-capture adds exactly those three lines, and every other byte
 * is the same.
 *
 * **A product's page re-captured: `updatedAt`, and the tokens after it.** A
 * public entry now carries `updatedAt`, the row's last write, always present.
 * A required key is serialised first, so it heads each product page, and being
 * an instant it takes a `<ts:n>` token of its own: the `publishedAt` tokens
 * after it are renumbered by one each. No other line moved.
 *
 * **The product cards re-captured: `priceFrom` and `pricesVary`, nothing else.**
 * A card now says the price to show "from" and whether its variants' prices
 * differ. A one-of-one piece has no variants, so its `priceFrom` is its `price`,
 * key for key, and `pricesVary` is false; the re-capture adds exactly those two
 * keys to each card.
 *
 * **The product cards re-captured: `fields`, nothing else.** A card carries the
 * fields its product type names for it; this instance's type names none, so
 * each card gains `fields: {}` and no other line moves.
 *
 * **`catalog.facets` re-captured: `collections` and `total`, nothing else.** The
 * facets now say which collections the matching products are in, and how many
 * products match. This instance's two pieces are in no collection, so the
 * re-capture adds `collections: []` and `total: 2` (the list's own total) to
 * that one surface; every other byte is the same.
 *
 * **The catalogue and content reads re-captured: key order and two tokens,
 * nothing else.** The public reads now mark every key they always send as
 * required (the product card, `Price`, the facets, `PublicEntry`), and a
 * required key is serialised first, in the order the list names it. So keys
 * change places inside those objects, and on a product's page `publishedAt` now
 * comes before `updatedAt`: the two instants are met in the other order and
 * swap their `<ts:n>` tokens. Compared with keys sorted and the tokens
 * normalised, the old and new fixture are equal, and the old tokens map one to
 * one onto the new in every surface. No value moved.
 *
 * **`catalog.facets` re-captured: `categories`, nothing else (#64).** This
 * instance's two pieces are filed under no category, so the re-capture adds
 * `categories: []` to that one surface; every other byte is the same.
 *
 * **A product's page, a cart line and the descriptions re-captured, nothing else.**
 * A page now says `priceFrom` and `pricesVary` as its card does: for a piece
 * without variants, its own price and false. A cart line gains `maxPerOrder`,
 * null for a piece with no cap. And `seo.metaDescription`, which nobody wrote for
 * these pieces, was "black" and "brown", the value of a choice: a description
 * comes from prose alone now, there is none here, and it is null.
 *
 * **`cart.after_add` re-captured: `image` and `path`, nothing else.** A cart line
 * now carries its product's card picture (`url` and `alt`) and its address on
 * the site. The re-capture adds exactly those two keys to the one line; every
 * other byte is the same.
 *
 * **2026-12-30, #364 — the content list re-captured: two `offers` gone, nothing else.**
 * A list read resolves no price, so its structured data offered the raw
 * `price_cents` under a fixed EUR, a false price in any shop that sells in
 * another currency. It now states no offer; the product page resolves its price
 * and keeps its own. The re-capture removes exactly those two blocks.
 */

const FIXTURE = fileURLToPath(
  new URL("../fixtures/one-of-one-golden-master.json", import.meta.url),
);

/** ISO-8601 instants, cuids, and the guest cart cookie — everything wall-clock or random. */
const CUID = /^c[a-z0-9]{20,}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/**
 * Replaces volatile scalars with stable tokens, numbering each KIND in the
 * order it is first met. Object keys are visited in insertion order, which is
 * the order Fastify serialised them — so a payload whose fields were reordered
 * is a diff, exactly as a byte comparison would have been.
 */
function stabilise(value: unknown, seen: Map<string, string>): unknown {
  if (Array.isArray(value)) return value.map((v) => stabilise(v, seen));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = stabilise(v, seen);
    }
    return out;
  }
  if (typeof value !== "string") return value;

  const kind = CUID.test(value) ? "id" : ISO.test(value) ? "ts" : null;
  if (!kind) return value;
  const existing = seen.get(value);
  if (existing) return existing;
  const token = `<${kind}:${[...seen.values()].filter((t) => t.startsWith(`<${kind}:`)).length}>`;
  seen.set(value, token);
  return token;
}

describe("one-of-one golden master (M38 D38.4)", () => {
  let app: FastifyInstance;
  let brandId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await catalogFixture();
    await syncReference(baseCurrency);
    await bustCurrencyCache();
    await bustSaleRules();

    const productType = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const brandType = await prisma.contentType.findUniqueOrThrow({ where: { key: "brand" } });

    const brand = await prisma.entry.create({
      data: {
        contentTypeId: brandType.id,
        title: "Example Works",
        slug: "example-works",
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date("2026-01-01T00:00:00.000Z"),
        data: {},
      },
    });
    brandId = brand.id;

    // Two one-of-one pieces, one in stock and one already sold, so the fixture
    // pins BOTH availability states the state machine can serve publicly.
    await prisma.entry.create({
      data: {
        contentTypeId: productType.id,
        title: "Birch 30",
        slug: "birch-30",
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date("2026-01-02T00:00:00.000Z"),
        data: {
          brand: brandId,
          reference: "HRM-BRK30",
          price_cents: 1500000,
          compare_at_cents: 1800000,
          availability: "in_stock",
          color: "black",
          product_media: [
            {
              image: { url: "https://cdn.example.test/birch.jpg", alt: "Birch" },
              role: "product",
              sort: 0,
            },
          ],
        },
      },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: productType.id,
        title: "Kite 28",
        slug: "kite-28",
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date("2026-01-03T00:00:00.000Z"),
        data: {
          brand: brandId,
          reference: "HRM-KLY28",
          price_cents: 900000,
          availability: "sold",
          color: "brown",
        },
      },
    });
  });

  /**
   * The surfaces a storefront reads for a product. Between them they carry
   * every field M38 moves onto the unit — the code, the availability, the
   * price basis and the JSON-LD Offer derived from all three.
   */
  const SURFACES: readonly { name: string; url: string }[] = [
    { name: "catalog.products", url: "/catalog/products" },
    { name: "catalog.products.sorted", url: "/catalog/products?sort=price_asc" },
    { name: "catalog.products.filtered", url: "/catalog/products?availability=in_stock" },
    { name: "catalog.facets", url: "/catalog/facets" },
    { name: "catalog.product.in_stock", url: "/catalog/products/birch-30" },
    { name: "catalog.product.sold", url: "/catalog/products/kite-28" },
    { name: "content.product.in_stock", url: "/content/product/birch-30" },
    { name: "content.product.sold", url: "/content/product/kite-28" },
    { name: "content.product.list", url: "/content/product" },
  ];

  it("serves the pre-M38 payload for every public product surface", async () => {
    const seen = new Map<string, string>();
    const captured: Record<string, unknown> = {};

    for (const surface of SURFACES) {
      const res = await app.inject({ method: "GET", url: surface.url });
      captured[surface.name] = {
        status: res.statusCode,
        body: stabilise(res.json(), seen),
      };
    }

    // The cart is the fourth surface a one-of-one shop exposes, and the one
    // T38.1d rewires: a line resolves through the product entry today and
    // through its unit afterwards. The customer-visible shape must not move.
    const empty = await app.inject({ method: "GET", url: "/cart" });
    const cookie = empty.cookies.find((c) => c.name === "cart_token");
    const headers = cookie ? { cookie: `cart_token=${cookie.value}` } : {};
    const birch = await prisma.entry.findFirstOrThrow({ where: { slug: "birch-30" } });
    const added = await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers,
      payload: { productId: birch.id },
    });
    captured["cart.after_add"] = { status: added.statusCode, body: stabilise(added.json(), seen) };

    if (process.env.UPDATE_GOLDEN_MASTER === "1") {
      writeFileSync(FIXTURE, `${JSON.stringify(captured, null, 2)}\n`);
    }

    const expected = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, unknown>;
    // Compared as parsed objects rather than strings so the failure names the
    // surface and the field, instead of a character offset in a 900-line blob.
    for (const name of Object.keys(expected)) {
      expect(captured[name], `public payload changed: ${name}`).toEqual(expected[name]);
    }
    expect(Object.keys(captured)).toEqual(Object.keys(expected));
  });
});
