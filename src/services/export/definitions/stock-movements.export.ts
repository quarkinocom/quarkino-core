import { prisma } from "../../../database/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { getDefaultCurrency } from "../../currency/currency.service.js";
import { defineExporter } from "../define.js";
import type { ExportColumn, ExportRow } from "../types.js";

/**
 * The stock ledger as a file, and the column contract its importer reads back
 * (#758).
 *
 * M67 T67.2 AC 2 asked that a cost could arrive "through the existing import
 * definitions rather than a bespoke path", and it could not: an importer
 * derives its columns from a registered exporter (T42.2a AC 1), and there was
 * no exporter for movements to pair with. This is that exporter.
 *
 * ## A row is a movement, and its id is in the file
 *
 * The price export keeps ids out of the file because an operator editing a
 * price has no use for one. A movement is different in the one way that
 * matters: it is **append-only**, so the only thing that identifies it is the
 * id. Without it, importing the same file twice would record every movement
 * twice and double every balance, and nothing in the rows could tell the
 * second run it had already happened. With it, a re-import is a run of skips —
 * into this instance, or into a fresh one the file was first imported into.
 *
 * ## The cost columns are gated one by one
 *
 * `inventory_cost` is its own resource because what a shop paid for its goods
 * is commercially sensitive in a way the quantity on the shelf is not
 * (`catalog.ts`). An operator who may export the ledger may therefore still
 * not see a cost, and the four cost columns carry `inventory_cost.view` — the
 * verb that "reads a cost on a movement". Without it the default file simply
 * does not have them; asking for one by name is refused (`gate.ts`).
 *
 * The base amount names its currency in a column of its own. A figure in minor
 * units whose currency is "whatever the instance's base was" is #686 in a file:
 * the reader has to know something the file does not say.
 *
 * ## What is not here: who moved it
 *
 * `actorId` is a person (`personal-data.ts` classifies the ledger through it),
 * and an import cannot truthfully write "somebody else did this" — a movement
 * an import records was recorded by whoever ran the import. So the column is
 * left out rather than carried one way only.
 */

/** `inventory_cost.view` — what reads a cost on a movement (`catalog.ts`). */
const COST_PERMISSION = "inventory_cost.view";

export const STOCK_MOVEMENT_COLUMNS: ExportColumn[] = [
  {
    key: "id",
    label: "Movement id",
    labelKey: "commerce_transfer.field.movement_id",
    type: "text",
    // The ledger's only identity. See the module note.
    source: { model: "StockMovement", column: "id" },
  },
  {
    key: "occurredAt",
    label: "Occurred at",
    labelKey: "commerce_transfer.field.occurred_at",
    // An instant, not a day: two movements on one day are ordered by it, and
    // the `date` type carries a calendar day only.
    type: "text",
    source: { model: "StockMovement", column: "occurredAt" },
  },
  {
    key: "productUnit",
    label: "Unit reference",
    labelKey: "commerce_transfer.field.unit_reference",
    type: "text",
    // The unit's operator-facing handle, as the price file uses it. A unit
    // with no code cannot be addressed by a file, and the importer says so.
    source: { model: "ProductUnit", column: "code" },
  },
  {
    key: "location",
    label: "Location",
    labelKey: "commerce_transfer.field.location",
    type: "text",
    source: { model: "StockLocation", column: "key" },
  },
  {
    key: "kind",
    label: "Kind",
    labelKey: "commerce_transfer.field.kind",
    type: "text",
    source: { model: "StockMovement", column: "kind" },
  },
  {
    key: "reason",
    label: "Reason",
    labelKey: "commerce_transfer.field.reason",
    type: "text",
    source: { model: "StockReason", column: "key" },
  },
  {
    key: "quantity",
    label: "Quantity",
    labelKey: "commerce_transfer.field.quantity",
    // Signed: in is positive, out is negative. A numeric cell, so it sums.
    type: "integer",
    source: { model: "StockMovement", column: "quantity" },
  },
  {
    key: "serial",
    label: "Serial",
    labelKey: "commerce_transfer.field.serial",
    type: "text",
    // Blank for a counted unit, where "which one" has no answer.
    source: { model: "InventoryItem", column: "serial" },
  },
  {
    key: "documentType",
    label: "Document type",
    labelKey: "commerce_transfer.field.document_type",
    type: "text",
    source: { model: "StockMovement", column: "documentType" },
  },
  {
    key: "documentId",
    label: "Document id",
    labelKey: "commerce_transfer.field.document_id",
    type: "text",
    source: { model: "StockMovement", column: "documentId" },
  },
  {
    key: "unitCost",
    label: "Unit cost (minor units)",
    labelKey: "commerce_transfer.field.unit_cost_minor_units",
    type: "money",
    currencyKey: "costCurrency",
    // As incurred. Blank is UNCOSTED, which is not zero: an uncosted movement
    // is excluded from margin, a zero-cost one is a 100% margin (T67.1 AC 6).
    source: { model: "StockMovement", column: "unitCostMinor" },
    permission: COST_PERMISSION,
  },
  {
    key: "costCurrency",
    label: "Cost currency",
    labelKey: "commerce_transfer.field.cost_currency",
    type: "text",
    source: { model: "StockMovement", column: "costCurrencyCode" },
    permission: COST_PERMISSION,
  },
  {
    key: "costRate",
    label: "Cost rate",
    labelKey: "commerce_transfer.field.cost_rate",
    // Text, never a number: the rate is a decimal string the ledger stores
    // verbatim, and a spreadsheet would round it.
    type: "text",
    source: { model: "StockMovement", column: "costRateApplied" },
    permission: COST_PERMISSION,
  },
  {
    key: "unitCostBase",
    label: "Unit cost in base currency (minor units)",
    labelKey: "commerce_transfer.field.unit_cost_in_base_currency_minor_units",
    type: "money",
    currencyKey: "baseCurrency",
    source: { model: "StockMovement", column: "unitCostBaseMinor" },
    permission: COST_PERMISSION,
  },
  {
    key: "baseCurrency",
    label: "Base currency",
    labelKey: "commerce_transfer.field.base_currency",
    type: "text",
    computed: "the instance's default currency when the file was written",
    permission: COST_PERMISSION,
  },
  {
    key: "note",
    label: "Note",
    labelKey: "commerce_transfer.field.note",
    type: "text",
    source: { model: "StockMovement", column: "note" },
  },
];

/** What a row needs beside the movement itself. Shared with the importer. */
export const MOVEMENT_INCLUDE = {
  productUnit: { select: { code: true } },
  stockLocation: { select: { key: true } },
  reason: { select: { key: true } },
  inventoryItem: { select: { serial: true } },
} as const;

type MovementWithHandles = Prisma.StockMovementGetPayload<{ include: typeof MOVEMENT_INCLUDE }>;

/**
 * One movement as the file carries it.
 *
 * Exported because the importer asks the same question from the other side —
 * "does this row say what the ledger says?" — and a second rendering would be
 * a second opinion about what an unmodified row looks like.
 */
export function movementRow(movement: MovementWithHandles, baseCurrency: string): ExportRow {
  return {
    id: movement.id,
    occurredAt: movement.occurredAt.toISOString(),
    productUnit: movement.productUnit.code ?? "",
    location: movement.stockLocation.key,
    kind: movement.kind,
    reason: movement.reason.key,
    quantity: movement.quantity,
    serial: movement.inventoryItem?.serial ?? "",
    documentType: movement.documentType ?? "",
    documentId: movement.documentId ?? "",
    // Null, not zero, for an uncosted movement — see the column's note.
    unitCost: movement.unitCostMinor,
    costCurrency: movement.costCurrencyCode ?? "",
    costRate: movement.costRateApplied?.toString() ?? "",
    unitCostBase: movement.unitCostBaseMinor,
    // Only beside a cost. A base currency on an uncosted row would read as
    // "cost: blank, in EUR", which is a cost of nothing in something.
    baseCurrency: movement.unitCostBaseMinor === null ? "" : baseCurrency,
    note: movement.note ?? "",
  };
}

export const stockMovementsExport = defineExporter({
  key: "inventory.stock_movements",
  label: "Stock movements",
  labelKey: "commerce_transfer.export.inventory_stock_movements.label",
  description:
    "The stock ledger, one row per movement, with its cost where one was recorded. Quantities " +
    "are signed and costs are in minor units so a spreadsheet cannot reformat them.",
  descriptionKey: "commerce_transfer.export.inventory_stock_movements.description",
  permission: "inventory.export",
  fileStem: "stock-movements",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      kind: {
        type: "string",
        label: "Movement kind",
        labelKey: "commerce_transfer.filter.movement_kind.label",
        // The kinds' own names (`GET /admin/inventory/kinds`).
        options: [
          {
            value: "stock_in",
            label: "Received",
            labelKey: "inventory.movement_kind.stock_in.label",
          },
          { value: "sold_out", label: "Sold", labelKey: "inventory.movement_kind.sold_out.label" },
          {
            value: "returned_in",
            label: "Returned by a customer",
            labelKey: "inventory.movement_kind.returned_in.label",
          },
          {
            value: "returned_to_supplier",
            label: "Returned to the supplier",
            labelKey: "inventory.movement_kind.returned_to_supplier.label",
          },
          {
            value: "written_off",
            label: "Written off",
            labelKey: "inventory.movement_kind.written_off.label",
          },
          {
            value: "adjustment",
            label: "Correction",
            labelKey: "inventory.movement_kind.adjustment.label",
          },
        ],
      },
      location: {
        type: "string",
        label: "Stock location",
        labelKey: "commerce_transfer.filter.location.label",
      },
      productUnit: {
        type: "string",
        label: "Product unit",
        labelKey: "commerce_transfer.filter.product_unit.label",
        description: "Only this unit, by its code.",
        descriptionKey: "commerce_transfer.filter.product_unit.description",
      },
    },
  },
  scope: {
    model: "StockMovement",
    listPermission: "inventory.list",
    ownerNote:
      "a movement's `actor_id` is the operator who RECORDED it, not somebody who owns the stock " +
      "— narrowing on it would give each operator the movements they happened to type in, which " +
      "is not a ledger and does not balance.",
  },
  columns: STOCK_MOVEMENT_COLUMNS,
  cursorField: "id",

  count: (context) =>
    prisma.stockMovement.count({ where: movementWhere(context.filters, context.scope.where) }),

  page: async (context, after) => {
    const rows = await prisma.stockMovement.findMany({
      where: movementWhere(context.filters, context.scope.where),
      include: MOVEMENT_INCLUDE,
      // The order the ledger happened in, so a human reads it as a journal. The
      // id breaks ties and is the unique column the cursor needs.
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
      ...(after === null ? {} : { cursor: { id: after }, skip: 1 }),
      take: context.batchSize,
    });

    // Read once per page and only when the column is being written: an
    // operator without the cost permission never causes the lookup.
    const baseCurrency = context.columns.some((column) => column.key === "baseCurrency")
      ? (await getDefaultCurrency()).code
      : "";

    const out = rows.map((movement) => movementRow(movement, baseCurrency));

    return {
      rows: out,
      nextCursor: rows.length < context.batchSize ? null : (rows.at(-1)?.id ?? null),
    };
  },
});

/**
 * The narrowing, from the caller's scope and the request's filters.
 *
 * A movement has no organisation of its own: it belongs to its unit's, by
 * construction (D38.3, `scoped-tables.ts`), so the fragment applies through
 * the unit.
 */
function movementWhere(
  filters: Record<string, unknown>,
  scopeWhere: Record<string, unknown>,
): Prisma.StockMovementWhereInput {
  const { organizationId, ...record } = scopeWhere as { organizationId?: string };
  const unit: Prisma.ProductUnitWhereInput = {
    ...(organizationId === undefined ? {} : { organizationId }),
    ...(typeof filters.productUnit === "string" ? { code: filters.productUnit } : {}),
  };
  return {
    ...record,
    ...(Object.keys(unit).length === 0 ? {} : { productUnit: unit }),
    ...(typeof filters.kind === "string" ? { kind: filters.kind } : {}),
    ...(typeof filters.location === "string" ? { stockLocation: { key: filters.location } } : {}),
  };
}
