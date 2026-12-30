import { prisma } from "../../../database/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { defineExporter } from "../define.js";
import type { ExportColumn, ExportRow } from "../types.js";

/**
 * A catalogue's variants, one row per variant (M79 T79.7).
 *
 * A shop with hundreds of sizes loads them from a file, as it loads prices and
 * stock. This is the file: the product a variant belongs to, the code that
 * names it, the combination it is, and the two things an operator sets on it.
 *
 * ## One `options` column, not one per option
 *
 * The breakdown asked for a column per option of the product type. An exporter
 * declares its columns once, and the data contract, the personal-column gate
 * and the paired importer all read that declaration; a header that depends on
 * which product a row is for is not something any of them can be told. So the
 * combination is one cell, `colour=black; size=m`, keys in byte order: the same
 * for every product type, and read back by the importer as written.
 *
 * ## Only variants
 *
 * A product without variants has one unit of its own, which nobody created and
 * nobody can create from a file. It is not a row here, so every row of an
 * export is something an import can make.
 */

export const UNIT_COLUMNS: ExportColumn[] = [
  {
    key: "reference",
    label: "Product reference",
    labelKey: "commerce_transfer.field.product_reference",
    type: "text",
    source: { model: "Entry", column: "slug" },
  },
  {
    key: "code",
    label: "Unit reference",
    labelKey: "commerce_transfer.field.unit_reference",
    type: "text",
    source: { model: "ProductUnit", column: "code" },
  },
  {
    key: "options",
    label: "Options",
    labelKey: "commerce_transfer.field.options",
    type: "text",
    source: { model: "ProductUnit", column: "optionValues" },
  },
  {
    key: "tracksQuantity",
    label: "Counts its quantity",
    labelKey: "commerce_transfer.field.counts_its_quantity",
    type: "boolean",
    source: { model: "ProductUnit", column: "tracksQuantity" },
  },
  {
    key: "position",
    label: "Position",
    labelKey: "commerce_transfer.field.position",
    type: "integer",
    source: { model: "ProductUnit", column: "position" },
  },
  {
    key: "retired",
    label: "Retired",
    labelKey: "commerce_transfer.field.retired",
    type: "boolean",
    source: { model: "ProductUnit", column: "retiredAt" },
  },
];

/** A combination as one cell: `key=value` pairs, keys in byte order. */
export function optionsCell(optionValues: unknown): string {
  const values = (optionValues ?? {}) as Record<string, unknown>;
  return Object.keys(values)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((key) => `${key}=${String(values[key])}`)
    .join("; ");
}

export const unitsExport = defineExporter({
  key: "catalog.units",
  label: "Product variants",
  labelKey: "commerce_transfer.export.catalog_units.label",
  description:
    "Every variant of every product, one row each: the product, the variant's code, the " +
    "combination of options it is, whether its quantity is counted, and its position. Retired " +
    "variants are included and marked.",
  descriptionKey: "commerce_transfer.export.catalog_units.description",
  permission: "inventory.export",
  fileStem: "product-variants",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      retired: {
        type: "boolean",
        label: "Retired",
        labelKey: "commerce_transfer.filter.retired.label",
        description: "Yes: only retired units. No: only units still in use. Empty: both.",
        descriptionKey: "commerce_transfer.filter.retired.description",
      },
    },
  },
  scope: {
    model: "ProductUnit",
    listPermission: "inventory.list",
    ownerNote:
      "a unit has no author: it is stock of a product, and the organisation's, not of whoever " +
      "created the row.",
  },
  columns: UNIT_COLUMNS,
  cursorField: "id",

  count: (context) =>
    prisma.productUnit.count({ where: unitWhere(context.filters, context.scope.where) }),

  page: async (context, after) => {
    const rows = await prisma.productUnit.findMany({
      where: unitWhere(context.filters, context.scope.where),
      orderBy: { id: "asc" },
      ...(after === null ? {} : { cursor: { id: after }, skip: 1 }),
      take: context.batchSize,
      select: {
        id: true,
        translationGroupId: true,
        code: true,
        optionValues: true,
        tracksQuantity: true,
        position: true,
        retiredAt: true,
      },
    });

    // The product's reference: the slug of its oldest translation, so the same
    // product is named the same way in every export.
    const entries = await prisma.entry.findMany({
      where: {
        translationGroupId: { in: [...new Set(rows.map((row) => row.translationGroupId))] },
        deletedAt: null,
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { translationGroupId: true, slug: true },
    });
    const slugOf = new Map<string, string>();
    for (const entry of entries) {
      if (!slugOf.has(entry.translationGroupId)) slugOf.set(entry.translationGroupId, entry.slug);
    }

    const out: ExportRow[] = rows.map((unit) => ({
      reference: slugOf.get(unit.translationGroupId) ?? "",
      code: unit.code ?? "",
      options: optionsCell(unit.optionValues),
      tracksQuantity: unit.tracksQuantity,
      position: unit.position,
      retired: unit.retiredAt !== null,
    }));

    return {
      rows: out,
      nextCursor: rows.length < context.batchSize ? null : (rows.at(-1)?.id ?? null),
    };
  },
});

function unitWhere(
  filters: Record<string, unknown>,
  scopeWhere: Record<string, unknown>,
): Prisma.ProductUnitWhereInput {
  return {
    ...scopeWhere,
    isImplicit: false,
    ...(filters.retired === true ? { retiredAt: { not: null } } : {}),
    ...(filters.retired === false ? { retiredAt: null } : {}),
  };
}
