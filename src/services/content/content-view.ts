import type { ContentFieldType } from "../../generated/prisma/enums.js";
import type { ContentFieldConfig } from "../../models/content/field.types.js";
import type { AssetDto } from "../../models/media/media-view.js";
import type { PublicEntrySummary } from "../../repositories/content/entry.repository.js";
import type { ResolvedSeo } from "./seo/seo-resolve.js";
import type { PublicEngagement } from "./engagement-read.service.js";
import { itemFieldKeysFrom } from "../fields/capabilities/repeatable.js";
import { DEFAULT_ALBUM_ITEM_FIELDS } from "../fields/types/media.types.js";

/**
 * The public (frontend-facing) shape of a content entry. Reference fields are
 * resolved to compact summaries; media fields (IMAGE/VIDEO/GALLERY) to their
 * asset with proxied URLs; blocks are the ordered typed sections with their own
 * resolved fields. This is the contract the storefront consumes.
 */
export interface PublicBlock {
  id: string;
  type: string;
  fields: Record<string, unknown>;
}

/** A compact term the entry is classified under (taxonomy key + term identity). */

export interface PublicEntryTermRef {
  taxonomy: string;
  name: string;
  slug: string;
}

/** One locale this content exists in — the storefront language switcher (M28 D6). */
export interface PublicLocaleRef {
  locale: string;
  slug: string;
  /** The locale's public url-key (the front's fetch key, D5). */
  urlEncode: string;
  /** Text direction, for RTL handling. */
  direction: "ltr" | "rtl";
}

export interface PublicEntry {
  id: string;
  type: string;
  slug: string;
  /** This entry's public url-key (M28 D5). */
  urlEncode: string;
  locale: string;
  title: string;
  fields: Record<string, unknown>;
  blocks: PublicBlock[];
  terms: PublicEntryTermRef[];
  /** The locales this content is published in (D6); empty on list items. */
  availableLocales: PublicLocaleRef[];
  seo: ResolvedSeo;
  publishedAt: string | null;
  /** When the entry's own row was last written, always set. */
  updatedAt: string;
  /**
   * The resolved price (M29 T29.9). Present only for a type that sells;
   * `null` on an article, and on a shop type whose `pricing_enabled` is off.
   */
  price: PublicEntryPrice | null;
  /**
   * The price to show as "from", and whether the variants on sale have more than
   * one, as the product's card says them. Absent where `price` is not resolved
   * or null: an article's page is what it was.
   */
  priceFrom?: PublicEntryPrice;
  pricesVary?: boolean;
  /**
   * The season this piece is on sale in (M55 T55.8 AC5).
   *
   * ABSENT means NOT RESOLVED — a listing does not spend the query, and
   * neither does anything with no price — which is deliberately a different
   * answer from a present `{ open: false }`. A storefront that could not tell
   * the two apart would grey out its buy button on every card.
   *
   * Absent rather than `null` so that every payload which had no window before
   * this existed serves byte-identically; the composed-page contract is what
   * insists on it.
   *
   * A closed window never hides the entry: it stays published, listed and
   * indexed, which is the entire point of having a window instead of
   * unpublishing.
   */
  saleWindow?: PublicSaleWindow;
  /**
   * The options a product varies by and its variants on sale (M79 T79.6).
   * Present together, on a product sold by variant, and absent otherwise.
   */
  options?: PublicVariantOption[];
  variants?: PublicVariant[];
  /**
   * How this piece has been received (M44 T44.1c).
   *
   * Every figure carries BOTH its per-locale and its translation-group value
   * under names that cannot be mistaken for one another — see
   * `engagement-read.service.ts` for why that is not a nicety.
   */
  engagement: PublicEngagement;
}

/** Whether this piece can be bought today, and if not, the date that says why. */
export interface PublicSaleWindow {
  open: boolean;
  /** `not_yet` — the season has not opened; `ended` — it has closed. */
  reason?: "not_yet" | "ended";
  /** The day the season opens, or the last day it was on sale (`YYYY-MM-DD`). */
  on?: string;
}

/** A price on the wire — the amount plus the currency it is denominated in. */
export interface PublicEntryPrice {
  amountMinor: number;
  compareAtMinor: number | null;
  currency: { code: string; minorUnit: number; symbol: string; symbolPosition: string };
  source: string;
  approximate?: boolean;
  transactionCurrency: string;
  /** When the rate behind a converted price was observed (#980). */
  rateUsedAt?: string;
  onSale: boolean;
  displayMode: string;
  priceListId?: string;
  campaign?: {
    key: string;
    badgeLabel: string | null;
    originalMinor: number;
    endsAt: string | null;
  };
}

/** A resolved media field: the asset DTO plus the field's own `alt` override. */
export type ResolvedMedia = AssetDto & { alt: string | null };

interface ViewField {
  key: string;
  type: ContentFieldType;
  config?: ContentFieldConfig | null;
}

const MAX_GROUP_DEPTH = 2;

/** Resolve one media value (`{ assetId, alt? }`, or a legacy `{ url }`) for output. */
function resolveMediaValue(
  value: unknown,
  assets: Map<string, AssetDto>,
): ResolvedMedia | { url: string; alt?: string } | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const v = value as { assetId?: unknown; url?: unknown; alt?: unknown };
    if (typeof v.assetId === "string") {
      const asset = assets.get(v.assetId);
      return asset ? { ...asset, alt: typeof v.alt === "string" ? v.alt : null } : null;
    }
    // Legacy URL-shaped value (pre-T3.7 migration) — pass through untouched.
    if (typeof v.url === "string") return value as { url: string; alt?: string };
  }
  if (typeof value === "string") {
    const asset = assets.get(value);
    if (asset) return { ...asset, alt: null };
    return { url: value }; // legacy bare URL
  }
  return null;
}

/** Collects every media asset id referenced in `data` (incl. GROUP items). */
export function collectMediaAssetIds(
  fields: ViewField[],
  data: Record<string, unknown>,
  out: Set<string>,
  depth = 0,
): void {
  for (const f of fields) {
    const value = data[f.key];
    if (f.type === "IMAGE" || f.type === "VIDEO") {
      addAssetId(value, out);
    } else if ((f.type === "GALLERY" || f.type === "ALBUM") && Array.isArray(value)) {
      for (const item of value) addAssetId(item, out);
    } else if (f.type === "GROUP" && Array.isArray(value) && depth + 1 <= MAX_GROUP_DEPTH) {
      const subs = (f.config?.subFields ?? []) as ViewField[];
      for (const item of value) {
        if (item && typeof item === "object") {
          collectMediaAssetIds(subs, item as Record<string, unknown>, out, depth + 1);
        }
      }
    }
  }
}

/** Collects every REFERENCE target id in `data` (incl. inside GROUP items). */
export function collectReferenceIds(
  fields: ViewField[],
  data: Record<string, unknown>,
  out: Set<string>,
  depth = 0,
): void {
  for (const f of fields) {
    const value = data[f.key];
    if (f.type === "REFERENCE") {
      if (typeof value === "string" && value) out.add(value);
    } else if (f.type === "GROUP" && Array.isArray(value) && depth + 1 <= MAX_GROUP_DEPTH) {
      const subs = (f.config?.subFields ?? []) as ViewField[];
      for (const item of value) {
        if (item && typeof item === "object") {
          collectReferenceIds(subs, item as Record<string, unknown>, out, depth + 1);
        }
      }
    }
  }
}

function addAssetId(value: unknown, out: Set<string>): void {
  if (
    value &&
    typeof value === "object" &&
    typeof (value as { assetId?: unknown }).assetId === "string"
  ) {
    out.add((value as { assetId: string }).assetId);
  } else if (typeof value === "string") {
    out.add(value);
  }
}

/** Context an entry's ALBUM fields need to build their gated download URLs (M18). */
export interface AlbumContext {
  typeKey: string;
  slug: string;
  baseUrl: string;
}

/** One resolved album item. Gated albums omit `assetId`/`previewUrl` entirely. */
interface PublicAlbumItem {
  index: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  downloadUrl: string | null;
  assetId?: string;
  previewUrl?: string | null;
  width?: number | null;
  height?: number | null;
  durationSec?: number | null;
  /** Whatever the album's item field-set declares — `title` and `caption` by default. */
  [field: string]: unknown;
}

/**
 * Resolve an ALBUM field (M18) to `{ access, assetKind, gated, items }`. A gated
 * album (`members`/`lead`) exposes item metadata + the entry-scoped download URL
 * but NEVER the raw `assetId` or a direct `/media` URL — the bytes are reachable
 * only through the access-checked download endpoint.
 */
function resolveAlbum(
  field: ViewField,
  value: unknown,
  assets: Map<string, AssetDto>,
  ctx: AlbumContext | undefined,
): unknown {
  const access = field.config?.access ?? "public";
  const assetKind = field.config?.assetKind ?? "IMAGE";
  const gated = access !== "public";
  const items: PublicAlbumItem[] = [];
  const fieldKeys = itemFieldKeysFrom(
    field.config as Record<string, unknown> | null,
    "itemFields",
    DEFAULT_ALBUM_ITEM_FIELDS,
  );
  if (Array.isArray(value)) {
    value.forEach((raw, index) => {
      const parsed = parseItem(raw, fieldKeys);
      if (!parsed) return;
      const asset = assets.get(parsed.assetId);
      if (!asset) return;
      const downloadUrl = ctx
        ? `${ctx.baseUrl}/content/${ctx.typeKey}/${ctx.slug}/albums/${field.key}/${index}/download`
        : null;
      const item: PublicAlbumItem = {
        index,
        // Spread where `title`/`caption` were written literally, so a default
        // album's payload keeps the same keys in the same order.
        ...parsed.values,
        filename: asset.originalName,
        mimeType: asset.mimeType,
        sizeBytes: asset.sizeBytes,
        downloadUrl,
      };
      // Public albums expose the asset id + a direct render/preview URL; gated
      // albums expose neither (only the access-checked download link).
      if (!gated) {
        item.assetId = asset.id;
        item.previewUrl = asset.url;
        item.width = asset.width;
        item.height = asset.height;
        item.durationSec = asset.durationSec;
      }
      items.push(item);
    });
  }
  return { access, assetKind, gated, items };
}

/**
 * Parse an album item into its asset id and whatever fields it DECLARES.
 *
 * `title` and `caption` are not named here any more (M35 T35.2b). They are the
 * default item field-set, so an album nobody has configured emits exactly the
 * two keys in exactly the order it always did — and an operator who adds a
 * `photographer` gets it in the payload with no change to this file.
 */
function parseItem(
  raw: unknown,
  fieldKeys: readonly string[],
): { assetId: string; values: Record<string, unknown> } | null {
  const read = (source: Record<string, unknown>): Record<string, unknown> => {
    const values: Record<string, unknown> = {};
    for (const key of fieldKeys) values[key] = source[key] ?? null;
    return values;
  };
  if (typeof raw === "string" && raw.trim()) {
    return { assetId: raw.trim(), values: read({}) };
  }
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    if (typeof r.assetId === "string" && r.assetId.trim()) {
      return { assetId: r.assetId.trim(), values: read(r) };
    }
  }
  return null;
}

/**
 * Returns a copy of `data` with REFERENCE values replaced by a target summary
 * (or null), media fields resolved to their asset (with proxied URLs), ALBUM
 * fields resolved to a gated DTO, and GROUP items recursively resolved.
 * `albumCtx` (entry typeKey/slug/baseUrl) is present only for top-level entry
 * fields — album download URLs are entry-scoped.
 */
export function resolveData(
  fields: ViewField[],
  data: Record<string, unknown>,
  summaries: Map<string, PublicEntrySummary>,
  assets: Map<string, AssetDto>,
  albumCtx?: AlbumContext,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...data };
  for (const f of fields) {
    const value = data[f.key];
    if (f.type === "REFERENCE") {
      out[f.key] = typeof value === "string" ? (summaries.get(value) ?? null) : null;
    } else if (f.type === "IMAGE" || f.type === "VIDEO") {
      out[f.key] = resolveMediaValue(value, assets);
    } else if (f.type === "GALLERY") {
      out[f.key] = Array.isArray(value)
        ? value.map((item) => resolveMediaValue(item, assets)).filter((m) => m !== null)
        : [];
    } else if (f.type === "ALBUM") {
      out[f.key] = resolveAlbum(f, value, assets, albumCtx);
    } else if (f.type === "GROUP" && Array.isArray(value)) {
      const subs = (f.config?.subFields ?? []) as ViewField[];
      out[f.key] = (value as unknown[]).map((item) =>
        item && typeof item === "object"
          ? resolveData(subs, item as Record<string, unknown>, summaries, assets)
          : item,
      );
    }
  }
  return out;
}

/** An option a product varies by (M79 T79.6), with the values its variants on sale have. */
export interface PublicVariantOption {
  key: string;
  label: string;
  /**
   * `images`: the photographs every variant with this value shows (#1347), in
   * order. Filled by the module that sells the entry; content sets none.
   */
  values: { value: string; label: string; available: boolean; images?: AssetDto[] }[];
}

/** One variant on sale: what the cart takes by `id`, with its own price and availability. */
export interface PublicVariant {
  id: string;
  code: string | null;
  options: Record<string, unknown>;
  price: PublicEntryPrice | null;
  availability: string;
  /** The most one order may take of it; null is no cap. */
  maxPerOrder: number | null;
  /** This variant's own season (#266): the product's `saleWindow` is open when any one variant's is. */
  saleWindow: PublicSaleWindow;
}
