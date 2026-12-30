import { prisma } from "../../../database/prisma.js";
import { defineExporter } from "../define.js";
import type { ExportColumn, ExportRow } from "../types.js";

/**
 * The price export, and the column contract the price IMPORT reads back
 * (M42 T42.3c).
 *
 * Half of the one round trip in scope, and the half that decides whether the
 * other half can work. `PRICE_COLUMNS` is exported and is the single
 * definition: T42.3d's importer takes its expected columns from this array
 * rather than from a list of its own, so "the export's columns are exactly the
 * importer's" is true by construction and not by a test that two lists agree.
 *
 * ## Minor units, never a formatted decimal
 *
 * A formatted decimal is friendlier to read and is exactly how the round trip
 * breaks. A spreadsheet reformats `1234.00` on sight — to `1234`, to `1,234.00`
 * or to a date, depending on the locale and the column width — and hands back
 * something the importer must then guess about. An integer count of minor units
 * has one representation, survives every reformat a spreadsheet can apply, and
 * is what the database already stores.
 *
 * That is also why `amountMinor` is a NUMERIC cell rather than text: a guarded
 * text cell would not sum, and an operator repricing a catalogue in a
 * spreadsheet sums the column.
 *
 * ## The match key is a pair, and neither half is an id
 *
 * A price is identified by (product reference, price-list key), not by its own
 * `id`. Ids are ours, they are meaningless in a spreadsheet, and an operator
 * editing a file has no way to keep one correct. The pair is stable, readable,
 * and reproducible from a catalogue the operator already has — which is what
 * makes a corrected file re-uploadable.
 *
 * ## The blank that would mean two things
 *
 * A product with no price in a list, and a product priced at zero, are
 * different facts. An empty cell for the first is indistinguishable from an
 * empty cell somebody deleted, so a product with no row in a list simply does
 * not appear: absence in the file means absence in the list, and every row
 * present carries a real amount (T42.3c AC4).
 */

/**
 * The shared column set. Exported because the importer reads it.
 *
 * Order matters and is part of the contract: an operator opening the file sees
 * what identifies the row before what it costs, and a round trip through a
 * spreadsheet that reordered columns would still import correctly by HEADER —
 * but a human diffing two exports would see noise.
 */
export const PRICE_COLUMNS: ExportColumn[] = [
  {
    key: "reference",
    label: "Product reference",
    labelKey: "commerce_transfer.field.product_reference",
    type: "text",
    // `Entry.slug` is the stable, human-meaningful handle for a product. The
    // `EntryPrice` row's own id is deliberately absent from the file.
    source: { model: "Entry", column: "slug" },
  },
  // The type and the language the reference is unique in (F-194): a slug is
  // unique per (type, language), so the reference alone could name a sister in
  // another language or an entry of another type, and a price could land on it.
  {
    key: "typeKey",
    label: "Content type",
    labelKey: "commerce_transfer.field.content_type",
    type: "text",
    source: { model: "ContentType", column: "key" },
  },
  {
    key: "locale",
    label: "Language",
    labelKey: "commerce_transfer.field.language",
    type: "text",
    source: { model: "Entry", column: "locale" },
  },
  {
    key: "productUnit",
    label: "Unit reference",
    labelKey: "commerce_transfer.field.unit_reference",
    type: "text",
    // Empty means the PRODUCT's price, which is what every row meant before
    // M38 introduced per-unit overrides. `code` is the unit's operator-facing
    // handle; it is nullable, and a unit without one simply cannot be addressed
    // by a spreadsheet, which the importer will say rather than guess at.
    source: { model: "ProductUnit", column: "code" },
  },
  {
    key: "priceList",
    label: "Price list",
    labelKey: "commerce_transfer.field.price_list",
    type: "text",
    // Empty means the entry's BASE authored price for that currency, which is
    // what a null `price_list_id` means in the schema. That is a third state
    // rather than a missing value, and the importer reads it the same way.
    source: { model: "PriceList", column: "key" },
  },
  {
    key: "currency",
    label: "Currency",
    labelKey: "commerce_transfer.field.currency",
    type: "text",
    source: { model: "EntryPrice", column: "currencyCode" },
  },
  {
    key: "amountMinor",
    label: "Amount (minor units)",
    labelKey: "commerce_transfer.field.amount_minor_units",
    type: "money",
    currencyKey: "currency",
    source: { model: "EntryPrice", column: "amountMinor" },
  },
  {
    key: "compareAtMinor",
    label: "Compare-at (minor units)",
    labelKey: "commerce_transfer.field.compare_at_minor_units",
    type: "money",
    currencyKey: "currency",
    source: { model: "EntryPrice", column: "compareAtMinor" },
  },
  {
    key: "validFrom",
    label: "Valid from",
    labelKey: "commerce_transfer.field.valid_from",
    type: "text",
    source: { model: "EntryPrice", column: "validFrom" },
  },
  {
    key: "validTo",
    label: "Valid to",
    labelKey: "commerce_transfer.field.valid_to",
    type: "text",
    source: { model: "EntryPrice", column: "validTo" },
  },
];

export const pricesExport = defineExporter({
  key: "catalog.prices",
  label: "Prices",
  labelKey: "commerce_transfer.export.catalog_prices.label",
  description:
    "Every authored price, one row per product / unit / price-list / currency combination. " +
    "Amounts are in minor units so a spreadsheet cannot reformat them.",
  descriptionKey: "commerce_transfer.export.catalog_prices.description",
  // Gated where the price ROUTES already are. Prices are "part of the piece,
  // not a separate resource with its own permission", and the export follows
  // the edit rather than inventing a resource for itself.
  permission: "content_types.export",
  fileStem: "prices",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      priceList: {
        type: "string",
        label: "Price list",
        labelKey: "commerce_transfer.filter.price_list.label",
      },
      currency: {
        type: "string",
        label: "Currency",
        labelKey: "commerce_transfer.filter.currency.label",
      },
    },
  },
  scope: {
    model: "EntryPrice",
    listPermission: "content_types.list",
    ownerNote:
      "a price belongs to an ENTRY, and the entry's `author_id` is the editor who wrote the " +
      "product rather than an operator who owns its pricing — narrowing on it would scope the " +
      "price list to whoever happened to draft each product.",
  },
  columns: PRICE_COLUMNS,
  cursorField: "id",

  count: (context) =>
    prisma.entryPrice.count({ where: priceWhere(context.filters, context.scope.where) }),

  page: async (context, after) => {
    const rows = await prisma.entryPrice.findMany({
      where: priceWhere(context.filters, context.scope.where),
      include: {
        entry: { include: { contentType: { select: { key: true } } } },
        priceList: true,
        productUnit: true,
      },
      orderBy: { id: "asc" },
      ...(after === null ? {} : { cursor: { id: after }, skip: 1 }),
      take: context.batchSize,
    });

    const out: ExportRow[] = rows.map((price) => ({
      reference: price.entry.slug,
      typeKey: price.entry.contentType.key,
      locale: price.entry.locale,
      productUnit: price.productUnit?.code ?? "",
      priceList: price.priceList?.key ?? "",
      currency: price.currencyCode,
      // Numbers, not strings. A guarded text cell would not sum, and the
      // operator repricing a catalogue sums this column.
      amountMinor: price.amountMinor,
      compareAtMinor: price.compareAtMinor,
      validFrom: price.validFrom?.toISOString() ?? "",
      validTo: price.validTo?.toISOString() ?? "",
    }));

    return {
      rows: out,
      nextCursor: rows.length < context.batchSize ? null : (rows.at(-1)?.id ?? null),
    };
  },
});

/**
 * The narrowing, from the caller's scope and the request's filters.
 *
 * The entry's organisation is what scopes a price: `EntryPrice` inherits its
 * organisation from `Entry` (see `scoped-tables.ts`), so the fragment applies
 * through the relation rather than to the price row, which has no column of its
 * own to narrow on.
 */
function priceWhere(filters: Record<string, unknown>, scopeWhere: Record<string, unknown>) {
  const { organizationId, ...record } = scopeWhere as { organizationId?: string };
  return {
    ...record,
    ...(organizationId === undefined ? {} : { entry: { organizationId } }),
    ...(typeof filters.currency === "string" ? { currencyCode: filters.currency } : {}),
    ...(typeof filters.priceList === "string" ? { priceList: { key: filters.priceList } } : {}),
  };
}
