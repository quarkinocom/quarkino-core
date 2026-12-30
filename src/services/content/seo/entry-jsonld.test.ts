import { describe, expect, it } from "vitest";
import { buildEntryJsonLd, type EntryJsonLdContext } from "./entry-jsonld.js";
import type { ResolvedSeo } from "./seo-resolve.js";

function seo(over: Partial<ResolvedSeo> = {}): ResolvedSeo {
  return {
    metaTitle: "Meta",
    metaDescription: null,
    ogImage: null,
    ogImageUrl: null,
    ogType: null,
    canonicalPath: null,
    keywords: [],
    noindex: false,
    twitterCard: null,
    twitterHandle: null,
    jsonLd: [],
    ...over,
  };
}

function ctx(over: Partial<EntryJsonLdContext> = {}): EntryJsonLdContext {
  return {
    typeKey: "product",
    id: "e1",
    slug: "birch-30",
    title: "Birch 30",
    fields: {},
    seo: seo(),
    publishedAt: null,
    webUrl: "https://shop.test",
    siteName: "Quarkino Demo",
    paths: new Map(),
    homeLabel: () => "Home",
    ...over,
  };
}

const euros = (amountMinor: number) => ({
  amountMinor,
  currency: { code: "EUR", minorUnit: 2 },
});

describe("buildEntryJsonLd", () => {
  it("builds Product with offers (price, currency, availability) + brand + sku", () => {
    const nodes = buildEntryJsonLd(
      ctx({
        seo: seo({ ogImageUrl: "https://cdn.test/og.webp" }),
        fields: {
          availability: "in_stock",
          reference: "SKU-1",
          brand: { title: "Example Works" },
        },
        price: euros(1_500_000),
      }),
    );
    const product = nodes.find((n) => n["@type"] === "Product")!;
    expect(product).toMatchObject({
      "@context": "https://schema.org",
      name: "Meta",
      sku: "SKU-1",
      image: "https://cdn.test/og.webp",
      brand: { "@type": "Brand", name: "Example Works" },
      url: "https://shop.test/birch-30",
    });
    expect(product.offers).toMatchObject({
      price: "15000.00",
      priceCurrency: "EUR",
      availability: "https://schema.org/InStock",
    });
  });

  it("pictures each variant by the images of the first of its values that has any (#1347)", () => {
    const variant = (id: string, size: string, colour: string) => ({
      id,
      code: id,
      options: { size, colour },
      price: null,
      availability: "in_stock",
    });
    const [group] = buildEntryJsonLd(
      ctx({
        fields: { price_cents: 100 },
        variants: [
          variant("S-RED", "s", "red"),
          variant("M-RED", "m", "red"),
          variant("M-BLUE", "m", "blue"),
        ],
        variesBy: [
          {
            key: "size",
            label: "Size",
            values: [
              { value: "s", label: "S", images: [] },
              { value: "m", label: "M", images: [{ url: "https://cdn.test/m.webp" }] },
            ],
          },
          {
            key: "colour",
            label: "Colour",
            values: [
              {
                value: "red",
                label: "Red",
                images: [
                  { url: "https://cdn.test/red-1.webp" },
                  { url: "https://cdn.test/red-2.webp" },
                ],
              },
              { value: "blue", label: "Blue" },
            ],
          },
        ],
      }),
    );
    expect(
      (group!.hasVariant as { sku: string; image?: string[] }[]).map((v) => [v.sku, v.image]),
    ).toEqual([
      // Its size has none, so its colour's.
      ["S-RED", ["https://cdn.test/red-1.webp", "https://cdn.test/red-2.webp"]],
      // Its size comes first in the type's order and has one.
      ["M-RED", ["https://cdn.test/m.webp"]],
      ["M-BLUE", ["https://cdn.test/m.webp"]],
    ]);
  });

  it("maps availability tokens to schema.org URLs", () => {
    const avail = (v: string) =>
      (
        buildEntryJsonLd(ctx({ fields: { availability: v }, price: euros(100) })).find(
          (n) => n["@type"] === "Product",
        )!.offers as { availability: string }
      ).availability;
    expect(avail("sold")).toBe("https://schema.org/OutOfStock");
    expect(avail("reserved")).toBe("https://schema.org/LimitedAvailability");
    expect(avail("in_stock")).toBe("https://schema.org/InStock");
  });

  it("🔴 omits offers when no price was resolved, whatever the raw field holds (#364)", () => {
    for (const fields of [{}, { price_cents: 100 }]) {
      const product = buildEntryJsonLd(ctx({ fields })).find((n) => n["@type"] === "Product")!;
      expect(product).not.toHaveProperty("offers");
    }
  });

  it("builds a BreadcrumbList with the collection trail for a product", () => {
    const nodes = buildEntryJsonLd(
      ctx({
        fields: {
          collections: [
            { collection: { id: "c1", slug: "example-works", title: "Example Works" } },
          ],
        },
      }),
    );
    const crumb = nodes.find((n) => n["@type"] === "BreadcrumbList")!;
    const trail = crumb.itemListElement as { name: string; item: string; position: number }[];
    expect(trail.map((t) => t.name)).toEqual(["Home", "Example Works", "Birch 30"]);
    expect(trail[1]!.item).toBe("https://shop.test/example-works");
    expect(trail[2]!.item).toBe("https://shop.test/birch-30");
  });

  it("omits breadcrumb item URLs when webUrl is empty", () => {
    const nodes = buildEntryJsonLd(ctx({ webUrl: "" }));
    expect(nodes.find((n) => n["@type"] === "BreadcrumbList")).toBeUndefined();
  });

  it("builds Article JSON-LD for a blog-post with datePublished + publisher", () => {
    const nodes = buildEntryJsonLd(
      ctx({
        typeKey: "blog-post",
        slug: "on-provenance",
        title: "On Provenance",
        publishedAt: "2026-08-01T00:00:00.000Z",
        fields: { cover: { url: "https://cdn.test/cover.webp" } },
      }),
    );
    const article = nodes.find((n) => n["@type"] === "Article")!;
    expect(article).toMatchObject({
      headline: "Meta",
      image: "https://cdn.test/cover.webp",
      datePublished: "2026-08-01T00:00:00.000Z",
      author: { "@type": "Organization", name: "Quarkino Demo" },
    });
  });

  it("returns nothing for a type with no builder", () => {
    expect(buildEntryJsonLd(ctx({ typeKey: "landing" }))).toEqual([]);
  });

  it("states the address the entry is given", () => {
    const product = buildEntryJsonLd(
      ctx({ paths: new Map([["e1", "/products/birch"]]), price: euros(100) }),
    ).find((n) => n["@type"] === "Product")!;
    expect(product.url).toBe("https://shop.test/products/birch");
  });
});
