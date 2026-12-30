import type { ResolvedSeo } from "./seo-resolve.js";
import { canonicalUrlOf } from "../../seo/canonical-url.js";
import { inIsoCurrency } from "../../../lib/money/toman.js";

/**
 * Per-entry schema.org JSON-LD, built from the entry's *already-resolved* public
 * fields so every figure (price, availability, brand, image) matches what the
 * storefront shows — a single source of truth. Registered by content-type key;
 * a type with no builder contributes nothing. An address is the one the entry's
 * canonical and the sitemap state (`paths`); when `webUrl` is empty they are
 * omitted rather than emitted relative. A price is under its ISO 4217 code,
 * which a toman does not have: it is told in rials.
 */

export interface EntryJsonLdContext {
  typeKey: string;
  id: string;
  slug: string;
  title: string;
  fields: Record<string, unknown>;
  seo: ResolvedSeo;
  publishedAt: string | null;
  /** Storefront origin; "" when unknown (URL fields are then omitted). */
  webUrl: string;
  /**
   * Where the entry and the ones it points at live on the site, by id
   * (`entryPathsOf`). An entry it does not name is at `/{slug}`.
   */
  paths: ReadonlyMap<string, string>;
  /** What the first step of the trail is called, in the reader's language: asked only where one is drawn. */
  homeLabel: () => string;
  /** Site/brand name for Article author/publisher (from SEO defaults). */
  siteName: string | null;
  /**
   * The RESOLVED price (M29 T29.9). When present it wins over the raw
   * `price_cents` field, and its currency is what the Offer states — the
   * hardcoded "EUR" here was the last place a price's currency was assumed.
   */
  price?: {
    amountMinor: number;
    currency: { code: string; minorUnit: number };
  };
  /**
   * The product's variants on sale and the options they vary by (M79 T79.6).
   * With them the product is described as a `ProductGroup`, each variant a
   * `Product` with its own offer: one offer for the group would state one
   * size's price and stock as every size's.
   */
  variants?: readonly {
    id: string;
    code: string | null;
    options: Record<string, unknown>;
    price: { amountMinor: number; currency: { code: string; minorUnit: number } } | null;
    availability: string;
  }[];
  variesBy?: readonly {
    key: string;
    label: string;
    /** `images`: the value's own photographs (#1347), which its variants show. */
    values: readonly { value: string; label: string; images?: readonly { url: string | null }[] }[];
  }[];
}

type JsonLd = Record<string, unknown>;
type Builder = (ctx: EntryJsonLdContext) => JsonLd[];

const SCHEMA = "https://schema.org";

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * The absolute storefront URL for this entry (canonicalPath wins), or null.
 *
 * `canonicalUrlOf` since M65 T65.2 — the fourth of five places that stated this
 * rule, and the one where getting it wrong is loudest: a `url` in JSON-LD is
 * what a search engine indexes the page AS. It now normalises, so an entry
 * whose declared path is `/Shoes/` is announced as `/shoes` rather than as a
 * URL that redirects.
 */
function leafUrl(ctx: EntryJsonLdContext): string | null {
  return urlOf(ctx, ctx);
}

/** The absolute address of the entry, or of one it points at. */
function urlOf(ctx: EntryJsonLdContext, entry: { id: string; slug: string }): string | null {
  return canonicalUrlOf(
    { slug: entry.slug, seo: null, composedPath: ctx.paths.get(entry.id) ?? null },
    ctx.webUrl,
  );
}

/** What an offer says of a price: the amount and its currency, as schema.org takes them. */
function offerPrice(price: { amountMinor: number; currency: { code: string; minorUnit: number } }) {
  const { amountMinor, currency } = inIsoCurrency(price);
  return {
    price: decimalOf(amountMinor, currency.minorUnit),
    priceCurrency: currency.code,
  };
}

/** OG image if resolved, else the first resolved media field's URL. */
function imageOf(ctx: EntryJsonLdContext): string | null {
  if (ctx.seo.ogImageUrl) return ctx.seo.ogImageUrl;
  for (const value of Object.values(ctx.fields)) {
    if (value && typeof value === "object" && "url" in value) {
      const url = (value as { url?: unknown }).url;
      if (typeof url === "string" && url) return url;
    }
  }
  return null;
}

/**
 * A minor-unit amount as schema.org wants it: a decimal string with exactly the
 * currency's own number of places (¥1800 is "1800", never "18.00").
 */
function decimalOf(amountMinor: number, minorUnit: number): string {
  if (minorUnit <= 0) return String(amountMinor);
  const divisor = 10 ** minorUnit;
  return (amountMinor / divisor).toFixed(minorUnit);
}

/**
 * No resolved price supplied (an older caller, or a preview): fall back to the
 * raw field in the instance's own currency, which is what M8 always did.
 */
function fallbackPrice(
  d: Record<string, unknown>,
): { amountMinor: number; currency: { code: string; minorUnit: number } } | null {
  const amountMinor = num(d.price_cents);
  if (amountMinor === null) return null;
  return { amountMinor, currency: { code: "EUR", minorUnit: 2 } };
}

function availabilityUrl(v: unknown): string {
  const s = typeof v === "string" ? v.toLowerCase() : "";
  if (s.includes("sold")) return `${SCHEMA}/OutOfStock`;
  if (s.includes("reserved")) return `${SCHEMA}/LimitedAvailability`;
  return `${SCHEMA}/InStock`;
}

// --- Product ---------------------------------------------------------------

const productJsonLd: Builder = (ctx) => {
  const d = ctx.fields;
  const node: JsonLd = {
    "@context": SCHEMA,
    "@type": "Product",
    name: ctx.seo.metaTitle || ctx.title,
  };

  const image = imageOf(ctx);
  if (image) node.image = image;
  const sku = str(d.reference);
  if (sku) node.sku = sku;
  const brand = d.brand as { title?: unknown } | null;
  const brandName = brand && typeof brand === "object" ? str(brand.title) : null;
  if (brandName) node.brand = { "@type": "Brand", name: brandName };
  const url = leafUrl(ctx);
  if (url) node.url = url;

  if (ctx.variants && ctx.variants.length > 0) {
    const axes = ctx.variesBy ?? [];
    const labelOf = (key: string, value: unknown) =>
      axes.find((axis) => axis.key === key)?.values.find((option) => option.value === value)
        ?.label ?? String(value);
    node["@type"] = "ProductGroup";
    node.productGroupID = sku ?? ctx.slug;
    node.variesBy = axes.map((axis) => axis.label);
    node.hasVariant = ctx.variants.map((variant) => {
      const chosen = axes
        .filter((axis) => axis.key in variant.options)
        .map((axis) => ({ name: axis.label, value: labelOf(axis.key, variant.options[axis.key]) }));
      // The images of the first of its values that has any (#1347): the red
      // shirt in size M is pictured by red's photographs, which size has none.
      const images =
        axes
          .map(
            (axis) =>
              axis.values.find((option) => option.value === variant.options[axis.key])?.images ??
              [],
          )
          .find((list) => list.length > 0) ?? [];
      return {
        "@type": "Product",
        name: [node.name, ...chosen.map((option) => option.value)].join(" · "),
        ...(variant.code ? { sku: variant.code } : {}),
        // A private image has no address to publish (#178).
        ...(images.some((image) => image.url !== null)
          ? { image: images.flatMap((image) => (image.url === null ? [] : [image.url])) }
          : {}),
        additionalProperty: chosen.map((option) => ({ "@type": "PropertyValue", ...option })),
        ...(variant.price
          ? {
              offers: {
                "@type": "Offer",
                ...offerPrice(variant.price),
                availability: availabilityUrl(variant.availability),
                ...(url ? { url } : {}),
              },
            }
          : {}),
      };
    });
    return [node];
  }

  const resolved = ctx.price ?? fallbackPrice(d);
  if (resolved) {
    node.offers = {
      "@type": "Offer",
      ...offerPrice(resolved),
      availability: availabilityUrl(d.availability),
      ...(url ? { url } : {}),
    };
  }
  return [node];
};

// --- Article (blog-post) ---------------------------------------------------

const articleJsonLd: Builder = (ctx) => {
  const node: JsonLd = {
    "@context": SCHEMA,
    "@type": "Article",
    headline: ctx.seo.metaTitle || ctx.title,
  };
  const image = imageOf(ctx);
  if (image) node.image = image;
  if (ctx.publishedAt) node.datePublished = ctx.publishedAt;
  if (ctx.siteName) {
    node.author = { "@type": "Organization", name: ctx.siteName };
    node.publisher = { "@type": "Organization", name: ctx.siteName };
  }
  const url = leafUrl(ctx);
  if (url) node.mainEntityOfPage = url;
  return [node];
};

// --- BreadcrumbList --------------------------------------------------------

/** The first collection a product belongs to (for the breadcrumb trail). */
function firstCollection(
  fields: Record<string, unknown>,
): { id: string; slug: string; title: string } | null {
  const collections = fields.collections;
  if (!Array.isArray(collections)) return null;
  for (const row of collections) {
    const col =
      row && typeof row === "object" ? (row as { collection?: unknown }).collection : null;
    if (col && typeof col === "object") {
      const slug = str((col as { slug?: unknown }).slug);
      const title = str((col as { title?: unknown }).title);
      const id = str((col as { id?: unknown }).id);
      if (id && slug && title) return { id, slug, title };
    }
  }
  return null;
}

const breadcrumbJsonLd: Builder = (ctx) => {
  if (!ctx.webUrl) return []; // breadcrumbs need absolute item URLs
  const items: JsonLd[] = [
    { "@type": "ListItem", position: 1, name: ctx.homeLabel(), item: ctx.webUrl },
  ];
  let position = 2;
  const col = firstCollection(ctx.fields);
  if (col) {
    items.push({
      "@type": "ListItem",
      position: position++,
      name: col.title,
      item: urlOf(ctx, col),
    });
  }
  items.push({
    "@type": "ListItem",
    position,
    name: ctx.title,
    item: leafUrl(ctx),
  });
  return [{ "@context": SCHEMA, "@type": "BreadcrumbList", itemListElement: items }];
};

const BUILDERS: Record<string, Builder[]> = {
  product: [productJsonLd, breadcrumbJsonLd],
  "blog-post": [articleJsonLd, breadcrumbJsonLd],
};

/** Whether an entry of this type is described at all. */
export const hasEntryJsonLd = (typeKey: string): boolean => typeKey in BUILDERS;

/** Assembles the JSON-LD nodes for an entry (empty for an unregistered type). */
export function buildEntryJsonLd(ctx: EntryJsonLdContext): JsonLd[] {
  return (BUILDERS[ctx.typeKey] ?? []).flatMap((build) => build(ctx));
}
