import { assertMoneyFits } from "../../lib/money/amount-ceiling.js";
import { heldMinorOf, wasSettled } from "./money-by-hand.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { Money } from "../../lib/money/money.js";
import { requireLineKind } from "../catalog/product-kind.js";
import {
  computeOrderMoney,
  type OrderMoneyLineResult,
  type OrderTaxRules,
} from "../checkout/order-money.js";
import type { TaxComponentAmount } from "../commerce/tax/compute.js";
import type { SupplyKind } from "../commerce/tax/place-of-supply.js";
import type { TaxSnapshot } from "../commerce/tax/tax-context.service.js";
import { captureChange } from "../history/capture.js";
import {
  currencyFromSnapshot,
  readOrderRulesSnapshot,
  readTaxBreakdown,
  type OrderRulesSnapshot,
} from "./order-rules-snapshot.js";

/**
 * The money of a PLACED order, computed again under the rules it was placed
 * with (F-113, F-114).
 *
 * An edit used to move the totals by arithmetic: a line's catalogue price on or
 * off the subtotal, the total and the net alike. That is wrong as soon as the
 * order has VAT (net moved by the gross, the VAT never), an agreed price (the
 * catalogue's came off) or a discount. Running the live composition instead
 * would rewrite the sale under today's prices and rates.
 *
 * So the inputs are the order's own: what each line was charged, the discount
 * and the delivery fee it carries, and the tax rules frozen on it. The engine
 * is the one that priced it, so an order nobody changed comes out unchanged.
 */

/** What the computation reads of an order. */
export interface RecomposableOrder {
  currency: string;
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  totalCents: number;
  vatCents: number;
  rulesSnapshot: unknown;
  taxBreakdown: unknown;
}

export interface RecomposableLine {
  id: string;
  quantity: number;
  unitPriceCents: number;
  overriddenUnitPriceCents: number | null;
  kind: string;
  taxClassKey: string | null;
}

export interface RecomposedMoney {
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  netCents: number;
  vatCents: number;
  breakdown: TaxComponentAmount[];
  /** Per-line shares; empty when the order froze no rules to compute them by. */
  lines: OrderMoneyLineResult[];
  /** The frozen rules with each supply's money brought up to date. */
  rulesSnapshot: OrderRulesSnapshot | null;
}

/** What a line is charged: the agreed price where there is one. */
export function chargedCents(
  line: Pick<RecomposableLine, "quantity" | "unitPriceCents" | "overriddenUnitPriceCents">,
): number {
  return (line.overriddenUnitPriceCents ?? line.unitPriceCents) * line.quantity;
}

/** The tax rules a snapshot froze, in the shape the engine reads. */
function frozenRules(
  tax: TaxSnapshot,
  snapshot: OrderRulesSnapshot,
  labels: ReadonlyMap<string, string>,
): OrderTaxRules {
  const reason = tax.treatment.zeroRatedReason;
  return {
    behavior: snapshot.money.taxBehavior,
    rounding: snapshot.money.rounding,
    discountTreatment: snapshot.money.discountTreatment,
    shippingBasis: snapshot.money.shippingBasis,
    defaultClassKey: snapshot.money.defaultTaxClassKey ?? undefined,
    rates: Object.fromEntries(
      Object.entries(tax.rates).map(([key, components]) => [
        key,
        components.map((component) => ({
          key: component.key,
          label: labels.get(`${component.key}@${component.percent}`) ?? component.key,
          percent: component.percent,
          compound: component.compound,
          kind: component.kind as "ADD_ON" | "WITHHOLDING",
        })),
      ]),
    ),
    treatment: {
      zeroRated: reason
        ? { reason, backOutInclusivePrice: tax.treatment.keepsGross !== true }
        : null,
    },
  };
}

/**
 * An order that froze no rules: written before M29 T29.14, or carried over from
 * another system. Its VAT keeps the share of the total it had, which is the
 * rule a refund of such an order follows (`allocateRefund`).
 */
function recomposeWithoutRules(
  order: RecomposableOrder,
  subtotalCents: number,
  discountCents: number,
): RecomposedMoney {
  const oldBase = order.subtotalCents - order.discountCents + order.shippingCents;
  const base = subtotalCents - discountCents + order.shippingCents;
  const currency = currencyFromSnapshot(null, order.currency);
  const vatCents =
    order.vatCents === 0 || oldBase <= 0
      ? 0
      : Money.of(order.vatCents, currency).times(base).dividedBy(oldBase).amountMinor;
  // VAT inside the prices, or on top of them: the order's own figures say which.
  const onTop = order.vatCents > 0 && order.totalCents === oldBase + order.vatCents;
  const old = readTaxBreakdown(order.taxBreakdown);
  const weights = old.map((component) => component.amountMinor);
  const parts =
    vatCents > 0 && weights.some((weight) => weight > 0)
      ? Money.of(vatCents, currency).allocate(weights)
      : [];
  const totalCents = onTop ? base + vatCents : base;
  // As `computeOrderMoney` asks of an order with rules: 422, not the column's 500.
  for (const amount of [subtotalCents, totalCents]) assertMoneyFits(amount);
  return {
    subtotalCents,
    discountCents,
    totalCents,
    netCents: onTop ? base : base - vatCents,
    vatCents,
    breakdown: old.map((component, index) => ({
      ...component,
      amountMinor: parts[index]?.amountMinor ?? 0,
    })),
    lines: [],
    rulesSnapshot: null,
  };
}

/** The order's money for these lines and this discount. Pure. */
export function recomposeOrderMoney(
  order: RecomposableOrder,
  lines: readonly RecomposableLine[],
  discountCents: number,
): RecomposedMoney {
  const subtotalCents = lines.reduce((sum, line) => sum + chargedCents(line), 0);
  const snapshot = readOrderRulesSnapshot(order.rulesSnapshot);
  if (!snapshot) {
    return recomposeWithoutRules(
      order,
      subtotalCents,
      Math.min(Math.max(0, discountCents), subtotalCents),
    );
  }

  const labels = new Map(
    readTaxBreakdown(order.taxBreakdown).map((component) => [
      `${component.key}@${component.percent}`,
      component.label,
    ]),
  );
  const taxContexts: Partial<Record<SupplyKind, OrderTaxRules>> = Object.fromEntries(
    (snapshot.supplies ?? []).map((supply) => [
      supply.supplyKind,
      frozenRules(supply.tax, snapshot, labels),
    ]),
  );
  const shippingTaxClassKey = snapshot.shipping?.taxClassKey;
  const money = computeOrderMoney({
    currency: currencyFromSnapshot(snapshot, order.currency),
    lines: lines.map((line) => ({
      id: line.id,
      amountMinor: chargedCents(line),
      supplyKind: requireLineKind(line.kind).supply,
      ...(line.taxClassKey ? { taxClassKey: line.taxClassKey } : {}),
    })),
    discountMinor: discountCents,
    shippingMinor: order.shippingCents,
    taxContext: frozenRules(snapshot.tax, snapshot, labels),
    taxContexts,
    ...(shippingTaxClassKey ? { shippingTaxClassKey } : {}),
  });

  return {
    subtotalCents: money.subtotalMinor,
    discountCents: money.discountMinor,
    totalCents: money.totalMinor,
    netCents: money.netMinor,
    vatCents: money.taxMinor,
    breakdown: money.breakdown,
    lines: money.lines,
    rulesSnapshot: withSupplies(snapshot, lines, money.supplies),
  };
}

/** The frozen reasoning, with each supply's own share of the new money. */
function withSupplies(
  snapshot: OrderRulesSnapshot,
  lines: readonly RecomposableLine[],
  supplies: ReturnType<typeof computeOrderMoney>["supplies"],
): OrderRulesSnapshot {
  if (!snapshot.supplies) return snapshot;
  const { supplies: frozen, ...rest } = snapshot;
  const taxOf = (kind: SupplyKind) =>
    frozen.find((supply) => supply.supplyKind === kind)?.tax ?? snapshot.tax;
  if (!supplies || supplies.length < 2) {
    // One supply is left: the order is that one, and says so once.
    const left = lines[0] ? requireLineKind(lines[0].kind).supply : undefined;
    return { ...rest, tax: left ? taxOf(left) : snapshot.tax };
  }
  return {
    ...rest,
    supplies: supplies.map((supply) => ({
      supplyKind: supply.supplyKind,
      netMinor: supply.netMinor,
      taxMinor: supply.taxMinor,
      grossMinor: supply.totalMinor,
      breakdown: supply.breakdown,
      tax: taxOf(supply.supplyKind),
    })),
  };
}

/** Takes the order's row lock and reads it as it stands under that lock. */
export async function lockPlacedOrder(tx: Prisma.TransactionClient, orderId: string) {
  await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
  return tx.order.findUnique({
    where: { id: orderId },
    include: { lines: { orderBy: { id: "asc" } } },
  });
}

/**
 * What is paid and owed once the total is `totalCents` (#79), written with it.
 *
 * An order that was paid is square at the total it had: a refund made as a
 * favour is not asked back by an edit, and only what the edit adds is owed. It
 * then reads partly paid, and keeps its state, its stock and `paidAt`.
 *
 * One never settled that is now covered is NOT written as paid here: that is
 * the settling move's to do, with its stock, its codes and its invoice, once
 * this has committed (`settleOrderWithNothingToPay`).
 */
async function settlementAfter(
  tx: Prisma.TransactionClient,
  before: NonNullable<Awaited<ReturnType<typeof lockPlacedOrder>>>,
  totalCents: number,
): Promise<{ paidCents?: number; paymentStatus?: "PENDING" | "PARTIALLY_PAID" | "PAID" }> {
  const status = before.paymentStatus;
  if (status !== "PENDING" && status !== "PARTIALLY_PAID" && status !== "PAID") return {};
  const held = await heldMinorOf(before, tx);
  const covered =
    status === "PAID"
      ? Math.max(held, before.totalCents - before.walletAppliedCents)
      : Math.max(held, before.paidCents);
  if (totalCents - before.walletAppliedCents - covered > 0) {
    const owing = wasSettled(before) || covered > 0;
    return { paidCents: covered, paymentStatus: owing ? "PARTIALLY_PAID" : "PENDING" };
  }
  if (wasSettled(before)) return { paidCents: held, paymentStatus: "PAID" };
  return { paidCents: covered };
}

/**
 * Computes the order again from the lines it now has and writes the order's and
 * every line's figures together, with the change recorded.
 *
 * Call it holding {@link lockPlacedOrder}'s lock and after the lines have been
 * changed: the money is read from the rows, so two edits at once both count.
 */
export async function rewriteOrderMoney(
  tx: Prisma.TransactionClient,
  before: NonNullable<Awaited<ReturnType<typeof lockPlacedOrder>>>,
  change: {
    discountCents?: number;
    couponCode?: string | null;
    /** The codes the order still carries, for the reprint of its invoice. */
    couponCodes?: string[];
  } = {},
): Promise<RecomposedMoney> {
  const lines = await tx.orderLine.findMany({
    where: { orderId: before.id },
    orderBy: { id: "asc" },
  });
  const money = recomposeOrderMoney(before, lines, change.discountCents ?? before.discountCents);
  const codes = change.couponCodes;
  const rules = money.rulesSnapshot && {
    ...money.rulesSnapshot,
    ...(codes
      ? {
          couponCodes: codes,
          ...(money.rulesSnapshot.couponVersions
            ? {
                couponVersions: money.rulesSnapshot.couponVersions.filter((version) =>
                  codes.includes(version.code.toUpperCase()),
                ),
              }
            : {}),
        }
      : {}),
  };

  const settlement = await settlementAfter(tx, before, money.totalCents);
  const { lines: _lines, ...beforeRow } = before;
  const after = await tx.order.update({
    where: { id: before.id },
    data: {
      subtotalCents: money.subtotalCents,
      discountCents: money.discountCents,
      // An operator's slice of a discount cannot be more than the discount.
      manualDiscountCents: Math.min(before.manualDiscountCents, money.discountCents),
      totalCents: money.totalCents,
      netCents: money.netCents,
      vatCents: money.vatCents,
      ...settlement,
      taxBreakdown: money.breakdown as unknown as Prisma.InputJsonValue,
      ...(rules
        ? {
            rulesSnapshot: rules as unknown as Prisma.InputJsonValue,
            taxSnapshot: rules.tax as unknown as Prisma.InputJsonValue,
          }
        : {}),
      ...(change.couponCode === undefined ? {} : { couponCode: change.couponCode }),
    },
  });
  for (const line of money.lines) {
    await tx.orderLine.update({
      where: { id: line.id },
      data: { netCents: line.netMinor, taxCents: line.taxMinor },
    });
  }
  // What somebody EDITED, which is what the registry says an order's history is
  // for: "the total used to be 128000" is not a transition, and `order_events`
  // does not hold it (#756). In the transaction the money moves in.
  await captureChange(tx, "order", { before: beforeRow, after });
  return money;
}
