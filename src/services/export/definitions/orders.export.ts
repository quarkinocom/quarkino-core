import { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../../database/prisma.js";
import { defineExporter } from "../define.js";
import { sqlForOrg } from "../../authz/scope.js";
import type { ExportColumn, ExportRow, ExportScope } from "../types.js";

/**
 * The order exports (M42 T42.3b) — the finance reconciliation tool, in two
 * shapes because the two questions are different.
 *
 * **Header**: one row per order, for "what did we take in March". **Lines**:
 * one row per line, for "which pieces did that". They share a column
 * vocabulary — `orderNumber`, `currency`, `netMinor`, `taxMinor`, `grossMinor`
 * mean the same thing in both — so a reconciliation can join them without a
 * mapping table, and T42.3b AC2 asserts the line figures sum to the header's to
 * the cent.
 *
 * ## Deliberately impersonal, and the boot guard held me to it
 *
 * Neither variant carries a column `personal-data.ts` classifies as a person's
 * — no address, no contact details, no account link. So neither declares a
 * `personalColumnPermission`, and `defineExporter` REFUSED the first version
 * that did: a permission nothing checks is a gate that looks like a control.
 *
 * That is the right shape for a reconciliation tool. An accountant adding up
 * VAT should not need the right to read customer addresses, and `Order`'s
 * entry in `personal-data.ts` now says which columns are which so the money can
 * leave without the people.
 *
 * ## Every figure is the order's FROZEN snapshot, never recomputed
 *
 * The order already holds `netCents`, `vatCents`, `totalCents` and
 * `taxBreakdown` as they were when it was placed. Recomputing from today's tax
 * rules would produce a file that disagrees with the invoice the customer
 * holds, and it would do so silently and only for the periods where a rate has
 * changed since — the periods somebody is most likely to be checking.
 *
 * ## Reconciliation means the SAME predicate, not a similar one
 *
 * AC1 asks that the totals agree with the tax report for the same period. The
 * tax report reads `paidAt` between the bounds (`loadPaidOrdersForReport`), so
 * this reads `paidAt` between the bounds. A `createdAt` window would be a
 * defensible filter and would disagree with the report for every order paid in
 * a different month from the one it was placed in — which is exactly the
 * discrepancy nobody can explain afterwards.
 *
 * ## The tax components are DYNAMIC columns, and that is AC4
 *
 * `tax_breakdown` is `[{ key, label, percent, amountMinor }]`, and which
 * components exist is a property of the instance's tax configuration and of the
 * period. So the columns are resolved from the components actually present in
 * the filtered orders — one column per component, headed with its own label,
 * carrying its own amount. A single compound cell would satisfy the words of
 * AC4 and be useless in the spreadsheet somebody is reconciling in.
 */

/** The vocabulary both variants share. Same key, same meaning, same units. */
const SHARED: ExportColumn[] = [
  {
    key: "orderNumber",
    label: "Order number",
    labelKey: "commerce_transfer.field.order_number",
    type: "text",
    source: { model: "Order", column: "orderNumber" },
  },
  {
    key: "paidAt",
    label: "Paid at",
    labelKey: "commerce_transfer.field.paid_at",
    type: "text",
    source: { model: "Order", column: "paidAt" },
  },
  {
    key: "currency",
    label: "Currency",
    labelKey: "commerce_transfer.field.currency",
    type: "text",
    source: { model: "Order", column: "currency" },
  },
];

const HEADER_COLUMNS: ExportColumn[] = [
  ...SHARED,
  {
    key: "state",
    label: "State",
    labelKey: "commerce_transfer.field.state",
    type: "text",
    source: { model: "Order", column: "stateKey" },
  },
  {
    key: "paymentStatus",
    label: "Payment status",
    labelKey: "commerce_transfer.field.payment_status",
    type: "text",
    source: { model: "Order", column: "paymentStatus" },
  },
  {
    key: "netMinor",
    label: "Net (minor units)",
    labelKey: "commerce_transfer.field.net_minor_units",
    type: "money",
    currencyKey: "currency",
    source: { model: "Order", column: "netCents" },
  },
  {
    key: "taxMinor",
    label: "Tax (minor units)",
    labelKey: "commerce_transfer.field.tax_minor_units",
    type: "money",
    currencyKey: "currency",
    source: { model: "Order", column: "vatCents" },
  },
  {
    key: "grossMinor",
    label: "Gross (minor units)",
    labelKey: "commerce_transfer.field.gross_minor_units",
    type: "money",
    currencyKey: "currency",
    source: { model: "Order", column: "totalCents" },
  },
  {
    key: "shippingMinor",
    label: "Shipping (minor units)",
    labelKey: "commerce_transfer.field.shipping_minor_units",
    type: "money",
    currencyKey: "currency",
    source: { model: "Order", column: "shippingCents" },
  },
  {
    key: "discountMinor",
    label: "Discount (minor units)",
    labelKey: "commerce_transfer.field.discount_minor_units",
    type: "money",
    currencyKey: "currency",
    source: { model: "Order", column: "discountCents" },
  },
  {
    key: "refundedMinor",
    label: "Refunded (minor units)",
    labelKey: "commerce_transfer.field.refunded_minor_units",
    type: "money",
    currencyKey: "currency",
    source: { model: "Order", column: "refundedCents" },
  },
  {
    key: "paymentReference",
    label: "Payment reference",
    labelKey: "commerce_transfer.field.payment_reference",
    type: "text",
    source: { model: "Order", column: "paymentIntentId" },
  },
];

const LINE_COLUMNS: ExportColumn[] = [
  ...SHARED,
  {
    key: "lineTitle",
    label: "Line",
    labelKey: "commerce_transfer.field.line",
    type: "text",
    source: { model: "OrderLine", column: "title" },
  },
  {
    key: "lineReference",
    label: "Reference",
    labelKey: "commerce_transfer.field.reference",
    type: "text",
    source: { model: "OrderLine", column: "reference" },
  },
  {
    key: "quantity",
    label: "Quantity",
    labelKey: "commerce_transfer.field.quantity",
    type: "integer",
    source: { model: "OrderLine", column: "quantity" },
  },
  {
    key: "netMinor",
    label: "Net (minor units)",
    labelKey: "commerce_transfer.field.net_minor_units",
    type: "money",
    currencyKey: "currency",
    source: { model: "OrderLine", column: "netCents" },
  },
  {
    key: "taxMinor",
    label: "Tax (minor units)",
    labelKey: "commerce_transfer.field.tax_minor_units",
    type: "money",
    currencyKey: "currency",
    source: { model: "OrderLine", column: "taxCents" },
  },
  {
    key: "taxClass",
    label: "Tax class",
    labelKey: "commerce_transfer.field.tax_class",
    type: "text",
    source: { model: "OrderLine", column: "taxClassKey" },
  },
  {
    key: "kind",
    label: "Kind",
    labelKey: "commerce_transfer.field.kind",
    type: "text",
    source: { model: "OrderLine", column: "kind" },
  },
];

/** The period both variants read, and the one the tax report reads. */
const PERIOD_FILTERS = {
  type: "object" as const,
  additionalProperties: false,
  properties: {
    paidFrom: {
      type: "string" as const,
      label: "Paid from",
      labelKey: "commerce_transfer.filter.paid_from.label",
    },
    paidTo: {
      type: "string" as const,
      label: "Paid until",
      labelKey: "commerce_transfer.filter.paid_to.label",
    },
  },
};

/** One tax component present in the filtered period. */
interface Component {
  key: string;
  label: string;
}

/**
 * The tax components actually present, as columns (AC4).
 *
 * ONE query, over the same period and scope the export runs with, unnesting
 * the JSON breakdown. Bounded by the instance's tax configuration — a handful
 * of components, not a column per order — and resolved from the data rather
 * than from the tax tables so a period predating a rate change still shows the
 * components that period actually used.
 */
async function taxComponentColumns(
  filters: Record<string, unknown>,
  scope: ExportScope,
): Promise<ExportColumn[]> {
  const rows = await prisma.$queryRaw<Component[]>`
    SELECT DISTINCT
      component ->> 'key'   AS key,
      component ->> 'label' AS label
    FROM "orders",
         LATERAL jsonb_array_elements("tax_breakdown") AS component
    WHERE ${periodSql(filters)}
      AND ${sqlForOrg(scope.orgScope, scope.organizationId)}
      AND "tax_breakdown" IS NOT NULL
    ORDER BY 1`;

  return rows
    .filter((row) => row.key)
    .map((row) => ({
      key: `tax:${row.key}`,
      // The component's OWN label, which is what an accountant is looking for
      // — "VAT 22%", not a key nobody outside the codebase has seen.
      label: row.label || row.key,
      type: "money" as const,
      currencyKey: "currency",
      source: { model: "Order", column: "taxBreakdown" },
    }));
}

/** `paid_at` between the bounds — the tax report's own predicate, in SQL. */
function periodSql(filters: Record<string, unknown>): Prisma.Sql {
  const from = typeof filters.paidFrom === "string" && filters.paidFrom ? filters.paidFrom : null;
  const to = typeof filters.paidTo === "string" && filters.paidTo ? filters.paidTo : null;
  return Prisma.sql`
    ${from === null ? Prisma.sql`TRUE` : Prisma.sql`"paid_at" >= ${new Date(from)}`}
    AND ${to === null ? Prisma.sql`TRUE` : Prisma.sql`"paid_at" <= ${new Date(to)}`}`;
}

/**
 * The `where` both variants narrow with.
 *
 * `paidAt: { not: null }` is not decoration: the tax report reads PAID orders,
 * and an export that also carried the unpaid ones would reconcile against a
 * different set and be wrong by exactly the baskets nobody has paid for.
 */
function orderWhere(
  filters: Record<string, unknown>,
  scopeWhere: Record<string, unknown>,
): Prisma.OrderWhereInput {
  const bounds: { gte?: Date; lte?: Date } = {};
  if (typeof filters.paidFrom === "string" && filters.paidFrom) {
    bounds.gte = new Date(filters.paidFrom);
  }
  if (typeof filters.paidTo === "string" && filters.paidTo) bounds.lte = new Date(filters.paidTo);
  return {
    ...scopeWhere,
    paidAt: Object.keys(bounds).length > 0 ? bounds : { not: null },
  };
}

/** The breakdown's components, keyed, so a row can fill its own columns. */
function componentAmounts(breakdown: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (!Array.isArray(breakdown)) return out;
  for (const entry of breakdown) {
    if (typeof entry !== "object" || entry === null) continue;
    const { key, amountMinor } = entry as { key?: unknown; amountMinor?: unknown };
    if (typeof key === "string" && typeof amountMinor === "number") out.set(key, amountMinor);
  }
  return out;
}

export const ordersExport = defineExporter({
  key: "commerce.orders",
  label: "Orders",
  labelKey: "commerce_transfer.export.commerce_orders.label",
  description:
    "One row per PAID order, with the frozen totals and the tax split by component. The period " +
    "is the date of payment, which is what the tax report reads, so the two reconcile.",
  descriptionKey: "commerce_transfer.export.commerce_orders.description",
  permission: "orders.export",
  fileStem: "orders",
  // The grid this exporter is the file version of (T57.8): a saved view may
  // drive an export only of the screen it was saved on.
  savedViewResource: "orders",
  filterSchema: PERIOD_FILTERS,
  scope: {
    model: "Order",
    listPermission: "orders.list",
    ownerNote:
      "an order's `user_id` is its CUSTOMER, not the operator who may read it — pointing the " +
      "scope at it would narrow the order desk to whoever happened to buy something.",
  },
  columns: HEADER_COLUMNS,
  dynamicColumns: (filters, scope) => taxComponentColumns(filters, scope),
  cursorField: "id",

  count: (context) =>
    prisma.order.count({ where: orderWhere(context.filters, context.scope.where) }),

  page: async (context, after) => {
    const rows = await prisma.order.findMany({
      where: orderWhere(context.filters, context.scope.where),
      orderBy: { id: "asc" },
      ...(after === null ? {} : { cursor: { id: after }, skip: 1 }),
      take: context.batchSize,
    });

    const out: ExportRow[] = rows.map((order) => {
      const components = componentAmounts(order.taxBreakdown);
      const row: ExportRow = {
        orderNumber: order.orderNumber,
        paidAt: order.paidAt?.toISOString() ?? "",
        currency: order.currency,
        state: order.stateKey,
        paymentStatus: order.paymentStatus,
        netMinor: order.netCents,
        taxMinor: order.vatCents,
        grossMinor: order.totalCents,
        shippingMinor: order.shippingCents,
        discountMinor: order.discountCents,
        refundedMinor: order.refundedCents,
        paymentReference: order.paymentIntentId ?? "",
      };
      for (const column of context.columns) {
        if (!column.key.startsWith("tax:")) continue;
        const amount = components.get(column.key.slice("tax:".length));
        // Absent means this order carried no such component — a real zero, not
        // a missing figure, so it is written as one and the column sums.
        row[column.key] = amount ?? 0;
      }
      return row;
    });

    return {
      rows: out,
      nextCursor: rows.length < context.batchSize ? null : (rows.at(-1)?.id ?? null),
    };
  },
});

export const orderLinesExport = defineExporter({
  key: "commerce.order_lines",
  label: "Order lines",
  labelKey: "commerce_transfer.export.commerce_order_lines.label",
  description:
    "One row per line of a PAID order, sharing the order export's column vocabulary so the two " +
    "reconcile against each other.",
  descriptionKey: "commerce_transfer.export.commerce_order_lines.description",
  permission: "orders.export",
  fileStem: "order-lines",
  // The grid this exporter is the file version of (T57.8): a saved view may
  // drive an export only of the screen it was saved on.
  savedViewResource: "orders",
  filterSchema: PERIOD_FILTERS,
  scope: {
    // The LINE's own model — `OrderLine` inherits its organisation from its
    // order, so the narrowing applies through the relation below.
    model: "OrderLine",
    listPermission: "orders.list",
    ownerNote: "a line belongs to an order, whose `user_id` is its customer — see `orders`.",
  },
  columns: LINE_COLUMNS,
  cursorField: "id",

  count: (context) =>
    prisma.orderLine.count({
      where: { order: orderWhere(context.filters, context.scope.where) },
    }),

  page: async (context, after) => {
    const rows = await prisma.orderLine.findMany({
      where: { order: orderWhere(context.filters, context.scope.where) },
      include: { order: true },
      orderBy: { id: "asc" },
      ...(after === null ? {} : { cursor: { id: after }, skip: 1 }),
      take: context.batchSize,
    });

    const out: ExportRow[] = rows.map((line) => ({
      orderNumber: line.order.orderNumber,
      paidAt: line.order.paidAt?.toISOString() ?? "",
      currency: line.order.currency,
      lineTitle: line.title,
      lineReference: line.reference ?? "",
      quantity: line.quantity,
      // AC3, and the same honesty rule as M40 T40.2d: an order placed before
      // M29 T29.14 has NULL line splits. An empty cell says "this line does not
      // carry a split"; deriving one from the order's total would invent a
      // figure that reconciles with nothing and looks authoritative.
      netMinor: line.netCents,
      taxMinor: line.taxCents,
      taxClass: line.taxClassKey ?? "",
      kind: line.kind,
    }));

    return {
      rows: out,
      nextCursor: rows.length < context.batchSize ? null : (rows.at(-1)?.id ?? null),
    };
  },
});
