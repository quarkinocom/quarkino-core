import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import {
  resolveFields,
  type ContentTypeWithFields,
} from "../../modules/content/public/content-types.js";
import {
  ENTRY_VARIANTS_READ,
  type EntryVariants,
  type EntryVariantsQuery,
  type PublicVariant,
  type PublicVariantOption,
} from "../../modules/content/public/entry-points.js";
import { defineDecorator } from "../decoration/define.js";
import { optionFieldsOf } from "../inventory/options.js";
import { inReaderLanguage } from "./campaign-badge.js";
import {
  buildPriceContext,
  resolvePricesFor,
  toPublicPrice,
  type PricedEntry,
} from "./price.service.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { resolveField, resolveOptionLabels } from "../../i18n/translatable.js";
import type { AssetDto } from "../../models/media/media-view.js";
import {
  resolveSaleWindow,
  saleWindowToday,
  toPublicSaleWindow,
} from "../inventory/sale-window.js";
import { loadOptionMedia } from "../inventory/option-media.service.js";

/**
 * What a storefront reads of a product's variants (M79 T79.6, D79.6).
 *
 * A shopper can only choose what the product read offers: the options the
 * product varies by, each value with whether anything of it can be bought, and
 * the variants themselves with their own price and availability. The cart
 * takes the id of the one chosen; the server never picks another in its place.
 *
 * Only variants on sale are read. A retired one is in no response, and a
 * product without variants has none, so its read carries no key from here and
 * serves what it always served.
 */

export interface LiveVariant {
  entryId: string;
  id: string;
  organizationId: string;
  translationGroupId: string;
  code: string | null;
  optionValues: Record<string, unknown>;
  availability: string;
  maxPerOrder: number | null;
  saleFrom: Date | null;
  saleTo: Date | null;
}

/** Whether this one variant is in its own sale window today (#266). */
export const variantSaleWindow = (variant: LiveVariant, today: string) =>
  resolveSaleWindow([variant], today);

/**
 * The variants on sale of a page of products, in display order, in ONE query
 * whatever the page holds. Addressed by entry id: stock belongs to the
 * translation group, so every sister of a product reads the same variants.
 */
export async function liveVariantsForEntries(
  entryIds: readonly string[],
): Promise<Map<string, LiveVariant[]>> {
  const out = new Map<string, LiveVariant[]>();
  for (const row of await liveUnitsForEntries(entryIds, false)) {
    const list = out.get(row.entryId) ?? [];
    list.push(row);
    out.set(row.entryId, list);
  }
  return out;
}

/**
 * The units on sale of a set of products: their variants, and with
 * `withOwnUnit` the unit each product is sold as when it has none (its
 * implicit one, which carries the product's own cap). One statement either way.
 */
async function liveUnitsForEntries(
  entryIds: readonly string[],
  withOwnUnit: boolean,
): Promise<(LiveVariant & { isImplicit: boolean })[]> {
  if (entryIds.length === 0) return [];
  return prisma.$queryRaw<(LiveVariant & { isImplicit: boolean })[]>`
    SELECT entry."id" AS "entryId", unit."id", unit."organization_id" AS "organizationId",
           unit."is_implicit" AS "isImplicit",
           unit."translation_group_id" AS "translationGroupId", unit."code",
           unit."option_values" AS "optionValues", unit."max_per_order" AS "maxPerOrder",
           unit."sale_from" AS "saleFrom", unit."sale_to" AS "saleTo",
           CASE WHEN unit."availability" = 'in_stock'
                 AND unit."stop_sell_threshold" IS NOT NULL
                 AND unit."quantity" <= unit."stop_sell_threshold"
                THEN 'sold' ELSE unit."availability" END AS "availability"
      FROM "product_units" AS unit
      JOIN "entries" AS entry ON entry."translation_group_id" = unit."translation_group_id"
     WHERE entry."id" IN (${Prisma.join([...new Set(entryIds)])})
       AND unit."retired_at" IS NULL
       ${withOwnUnit ? Prisma.empty : Prisma.sql`AND NOT unit."is_implicit"`}
     ORDER BY unit."position", unit."id"`;
}

/** The key a variant's price is resolved under, beside its product's. */
export const variantPriceKey = (entryId: string, unitId: string): string => `${entryId}:${unitId}`;

/** A product's variants as things to price: its own data, each under its unit. */
export function variantPricedEntries(
  entry: { id: string; data: Record<string, unknown> },
  variants: readonly LiveVariant[],
  typeKey: string,
): PricedEntry[] {
  return variants.map((variant) => ({
    id: entry.id,
    data: entry.data,
    typeKey,
    productUnitId: variant.id,
    key: variantPriceKey(entry.id, variant.id),
  }));
}

/** One option a product type varies by, in the reader's words. */
export interface OptionAxis {
  key: string;
  label: string;
  /** Every value of the option's list, in its order, to its label. */
  labels: ReadonlyMap<string, string>;
}

/**
 * The options among `used` that the type varies by, in its field order, with
 * their labels and their values' in the reader's language. The one reading of
 * those words: the product's page and the cart both say them through it.
 */
export async function optionAxesOf(
  type: ContentTypeWithFields,
  used: ReadonlySet<string>,
  locale: string,
): Promise<OptionAxis[]> {
  const resolved = resolveFields(type);
  const axes = type.fields
    .map((assignment, index) => ({ assignment, field: resolved[index]! }))
    .filter(({ field }) => optionFieldsOf([field]).length === 1 && used.has(field.key));
  if (axes.length === 0) return [];

  const translations = await loadEntityTranslations(
    "contentField",
    axes.map(({ assignment }) => assignment.field.id),
  );
  const defaultLocale = await getDefaultLocale();

  return axes.map(({ assignment, field }) => {
    const source: Record<string, string> = {};
    for (const option of field.config?.options ?? []) {
      source[option.value] = option.label ?? option.value;
    }
    const own = translations.get(assignment.field.id) ?? {};
    const labels = resolveOptionLabels(source, own, "options", locale, defaultLocale);
    return {
      key: field.key,
      label: resolveField(field.label, own, "label", locale, defaultLocale),
      labels: new Map(Object.keys(source).map((value) => [value, labels[value] ?? value])),
    };
  });
}

/**
 * The options a product varies by, from its variants on sale: each axis the
 * variants use, in the type's field order, and each value at least one of them
 * has, in the option list's order. A value is `available` while a variant that
 * has it is in stock and in its season, and its images are the ones an operator gave the value
 * (#1347). Labels are the reader's; values are what the cart takes.
 */
async function variantOptions(
  type: ContentTypeWithFields,
  variants: readonly LiveVariant[],
  locale: string,
  today: string,
  imagesOf: (option: string, value: string) => AssetDto[],
): Promise<PublicVariantOption[]> {
  const used = new Set(variants.flatMap((variant) => Object.keys(variant.optionValues)));
  return (await optionAxesOf(type, used, locale)).map(({ key, label, labels }) => {
    const having = (value: string) =>
      variants.filter((variant) => variant.optionValues[key] === value);
    return {
      key,
      label,
      values: [...labels]
        .filter(([value]) => having(value).length > 0)
        .map(([value, valueLabel]) => ({
          value,
          label: valueLabel,
          available: having(value).some(
            (variant) =>
              variant.availability === "in_stock" && variantSaleWindow(variant, today).open,
          ),
          images: imagesOf(key, value),
        })),
    };
  });
}

/**
 * One product's options and variants, for its own page; `null` for a product
 * without variants. Each variant is priced through the resolver, for this
 * reader's currency and group, as the product itself was.
 */
export async function readProductVariants(
  input: EntryVariantsQuery,
): Promise<EntryVariants | null> {
  // The variants and the product's own unit in one read: a product without
  // variants is sold as its own unit, whose cap is the product's.
  const units = await liveUnitsForEntries([input.entry.id], true);
  const variants = units.filter((unit) => !unit.isImplicit);
  if (variants.length === 0) {
    // No other key, so an uncapped one serves as it did.
    const own = units.find((unit) => unit.isImplicit);
    return own?.maxPerOrder != null
      ? { options: [], variants: [], maxPerOrder: own.maxPerOrder }
      : null;
  }

  const ctx = await buildPriceContext({
    typeKey: input.type.key,
    ...(input.currency ? { currency: input.currency } : {}),
    ...(input.userId ? { userId: input.userId } : {}),
  });
  const prices = await inReaderLanguage(
    await resolvePricesFor(variantPricedEntries(input.entry, variants, input.type.key), ctx),
    input.locale,
  );
  // The images of each value (#1347), for the product's own organisation and
  // group: the same few queries however many variants and values it has.
  const media = await loadOptionMedia(variants[0]!, input.baseUrl ?? "");
  const imagesOf = (option: string, value: string) =>
    media.find((entry) => entry.option === option && entry.value === value)?.images ?? [];
  const today = await saleWindowToday();
  return {
    options: await variantOptions(input.type, variants, input.locale, today, imagesOf),
    variants: variants.map((variant) => {
      const price = prices.get(variantPriceKey(input.entry.id, variant.id));
      return {
        id: variant.id,
        code: variant.code,
        options: variant.optionValues,
        price: price ? toPublicPrice(price) : null,
        availability: variant.availability,
        maxPerOrder: variant.maxPerOrder,
        saleWindow: toPublicSaleWindow(variantSaleWindow(variant, today)),
      };
    }),
  };
}

/**
 * A product's page carries its variants: content asks for them where it reads
 * the page, and knows of none itself.
 */
export const variantsOnTheProductPage = defineDecorator(ENTRY_VARIANTS_READ, {
  key: "commerce.product-variants",
  order: 100,
  decorate: (inner) => async (query) => (await inner(query)) ?? readProductVariants(query),
});

/**
 * The lowest and highest price among a product's variants, where they differ
 * (Q79.1): what a card says in place of one price that would be true of one
 * size only. `null` where there is one price, or none.
 */
export function priceRangeOf(
  amounts: readonly number[],
): { minMinor: number; maxMinor: number } | null {
  if (amounts.length === 0) return null;
  const minMinor = Math.min(...amounts);
  const maxMinor = Math.max(...amounts);
  return minMinor === maxMinor ? null : { minMinor, maxMinor };
}

/**
 * Which of a product's variants a set of chosen options is (M79 IDEA-79.3),
 * for a storefront that cannot resolve it from the list. The variant on sale
 * whose combination is exactly `chosen`, or `null`: where an option is left
 * out, named twice, unknown, or no variant on sale has the combination.
 * Never a near match, so a shopper is not sold a size they did not choose.
 */
export function resolveVariant(
  page: { options?: readonly PublicVariantOption[]; variants?: readonly PublicVariant[] },
  chosen: readonly string[],
): PublicVariant | null {
  const axes = (page.options ?? []).map((option) => option.key);
  if (axes.length === 0 || chosen.length !== axes.length) return null;
  const wanted = new Map<string, string>();
  for (const pair of chosen) {
    const at = pair.indexOf(":");
    const key = pair.slice(0, at);
    if (wanted.has(key) || !axes.includes(key)) return null;
    wanted.set(key, pair.slice(at + 1));
  }
  return (
    (page.variants ?? []).find((variant) =>
      axes.every((key) => String(variant.options[key]) === wanted.get(key)),
    ) ?? null
  );
}
