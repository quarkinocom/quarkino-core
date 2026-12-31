import type { ProductRow } from "../../repositories/catalog/product-query.repository.js";
import type { ResolvedPrice } from "./price-resolver.js";
import type { toPublicPrice } from "./price.service.js";
import type { PictureDto } from "../../models/media/media-view.js";

/**
 * The compact product **card** the storefront listing consumes. Derived from a
 * product entry's `data`; the full product detail comes from the M1 public read.
 */
export interface ProductImage extends Partial<Omit<PictureDto, "url">> {
  url: string;
  alt?: string;
}

/** The picture of a resolved media value, without the rest of its file; null when it holds none. */
export function pictureOf(value: unknown): ProductImage | null {
  if (!value || typeof value !== "object" || typeof (value as ProductImage).url !== "string") {
    return null;
  }
  const { url, alt, width, height, variants } = value as ProductImage;
  return {
    url,
    ...(alt !== undefined ? { alt } : {}),
    ...(variants !== undefined ? { width: width ?? null, height: height ?? null, variants } : {}),
  };
}

/** A price on the wire: the amount, and the currency it is denominated in. */
export interface ProductCardPrice {
  amountMinor: number;
  compareAtMinor: number | null;
  currency: { code: string; minorUnit: number; symbol: string; symbolPosition: string };
  /** `authored` / `price_list` = the shop stated it; `converted` = arithmetic. */
  source: string;
  /** Present only on a converted price — never on one the shop actually set. */
  approximate?: boolean;
  /** What the sale would be CHARGED in, which a converted price does not change. */
  transactionCurrency: string;
  /**
   * When the rate behind a converted price was observed (#980). Absent for an
   * authored, price-list or base price — those are not approximations of
   * anything and have no age. There is no maximum age: the alternative to a
   * stale rate is refusing to show a price at all, so the system shows it and
   * says how old the arithmetic is.
   */
  rateUsedAt?: string;
  /** The buyer group's preference: gross-first, or net + tax separately. */
  displayMode: string;
  /** Set when a customer-group price list produced this price (M29 T29.10). */
  priceListId?: string;
  /** Set when a campaign reduced this price — badge + countdown (M29 T29.11). */
  campaign?: {
    key: string;
    badgeLabel: string | null;
    originalMinor: number;
    endsAt: string | null;
  };
}

export interface ProductCard {
  id: string;
  slug: string;
  title: string;
  brand: { id: string; name: string } | null;
  /**
   * @deprecated since M29 T29.9 — use `price`. Kept so existing clients keep
   * working; it is the resolved amount in MINOR units of `price.currency`,
   * which is only "cents" when that currency has two decimals.
   */
  priceCents: number | null;
  /** @deprecated since M29 T29.9 — use `price.compareAtMinor`. */
  compareAtCents: number | null;
  /** Null when the type does not sell, or nothing is priced. */
  price: ProductCardPrice | null;
  /**
   * The lowest and highest price among the product's variants, in minor units
   * of `price.currency`, where they differ (M79 T79.6). Absent where there is
   * one price: a product without variants, or variants all sold at one.
   */
  priceRange?: { minMinor: number; maxMinor: number };
  /**
   * The price a card says "from": the cheapest of the product's variants on
   * sale, or the product's own price where it has none priced. Null where
   * nothing is priced, as `price` is.
   */
  priceFrom: ProductCardPrice | null;
  /** Whether the variants on sale are sold at more than one price: `priceRange` is present exactly then. */
  pricesVary: boolean;
  /**
   * The fields the product type names for its cards (`config.card.fields`),
   * each under its key, null where the product holds none; a REFERENCE as the
   * published entry's summary. Empty where the type names none.
   */
  fields: Record<string, unknown>;
  /**
   * The product's variants on sale, key for key as its own page lists them
   * (#248): a list can put a size in the cart without opening the product,
   * because `id` is the `productUnitId` the cart takes. Empty for a product
   * without variants, which is added by its own id.
   */
  variants: ProductCardVariant[];
  onSale: boolean;
  availability: string | null;
  image: ProductImage | null;
  featured: boolean;
  bestSeller: boolean;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** First media image, preferring role="product", ordered by the item's `sort`. */
export function firstImage(media: unknown): ProductImage | null {
  if (!Array.isArray(media)) return null;
  const items = media
    .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === "object")
    .sort((a, b) => (num(a.sort) ?? 0) - (num(b.sort) ?? 0));
  const preferred = items.find((m) => m.role === "product") ?? items[0];
  if (!preferred) return null;
  const img = preferred.image;
  return typeof img === "string" ? { url: img } : pictureOf(img);
}

/** The resolved price as the card exposes it. */
export function toCardPrice(price: ResolvedPrice): ProductCardPrice {
  return {
    amountMinor: price.amountMinor,
    compareAtMinor: price.compareAtMinor,
    currency: {
      code: price.currency.code,
      minorUnit: price.currency.minorUnit,
      symbol: price.currency.symbol ?? price.currency.code,
      symbolPosition: price.currency.symbolPosition ?? "BEFORE",
    },
    source: price.source,
    ...(price.approximate ? { approximate: true } : {}),
    transactionCurrency: price.transactionCurrency.code,
    ...(price.rateUsedAt ? { rateUsedAt: price.rateUsedAt.toISOString() } : {}),
    displayMode: price.displayMode,
    ...(price.priceListId ? { priceListId: price.priceListId } : {}),
    ...(price.campaign
      ? {
          campaign: {
            key: price.campaign.campaignKey,
            badgeLabel: price.campaign.badgeLabel,
            originalMinor: price.campaign.originalMinor,
            endsAt: price.campaign.endsAt?.toISOString() ?? null,
          },
        }
      : {}),
  };
}

/** One variant on a card: the same keys as under `variants` on the product's page. */
export interface ProductCardVariant {
  id: string;
  code: string | null;
  options: Record<string, unknown>;
  price: ReturnType<typeof toPublicPrice> | null;
  availability: string;
  maxPerOrder: number | null;
  saleWindow: { open: boolean; reason?: "not_yet" | "ended"; on?: string };
}

export function toProductCard(
  row: ProductRow,
  brandName: string | null,
  featuredImage: ProductImage | null = null,
  price: ResolvedPrice | null = null,
  priceRange: { minMinor: number; maxMinor: number } | null = null,
  variants: ProductCardVariant[] = [],
  priceFrom: ResolvedPrice | null = price,
  fields: Record<string, unknown> = {},
): ProductCard {
  const d = row.data;
  // Without a resolved price (an unpriced type, or `pricing_enabled = false`)
  // the card carries no price at all rather than a misleading zero.
  const priceCents = price ? price.amountMinor : null;
  const compareAtCents = price ? price.compareAtMinor : null;
  const brandId = str(d.brand);
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    brand: brandId ? { id: brandId, name: brandName ?? brandId } : null,
    priceCents,
    compareAtCents,
    price: price ? toCardPrice(price) : null,
    ...(priceRange ? { priceRange } : {}),
    priceFrom: priceFrom ? toCardPrice(priceFrom) : null,
    pricesVary: priceRange !== null,
    fields,
    variants,
    onSale: price?.onSale === true,
    availability: str(d.availability),
    // Prefer the asset-backed featured image (resolved by the caller); fall back
    // to any legacy URL-shaped product_media item.
    image: featuredImage ?? firstImage(d.product_media),
    featured: d.featured === true,
    bestSeller: d.best_seller === true,
  };
}
