import { assertMoneyFits } from "../../lib/money/amount-ceiling.js";
import { Money, type MoneyCurrency } from "../../lib/money/money.js";
import {
  computeTax,
  type ShippingTaxBasis,
  type TaxComponentAmount,
  type TaxLineInput,
} from "../commerce/tax/compute.js";
import type { TaxContext } from "../commerce/tax/tax-context.service.js";
import {
  DEFAULT_SUPPLY_KIND,
  suppliesGoods,
  type SupplyKind,
} from "../commerce/tax/place-of-supply.js";

/**
 * Order money (M29 T29.14) — pure, and a thin adapter over {@link computeTax}.
 *
 * This file used to divide by a hard-coded `1.22` and decide, with a boolean,
 * whether shipping was inside or outside that division. Shipping is now a
 * taxable unit like any other, with its own configured basis (proportional to
 * the goods, at the highest rate, at its own class, or untaxed), and the rate
 * comes from the destination.
 *
 * What it still guarantees, and what an invoice is built on:
 *
 *  - `net + tax == total`, except for shipping the shop has declared untaxed,
 *    where `net + tax == total − shipping` (AC6);
 *  - the LINES sum to the order — each one carries its own net and tax, so an
 *    invoice line and a partial refund both have a truthful figure;
 *  - integer minor units throughout, whatever the currency's scale.
 */

export interface OrderMoneyLine {
  id: string;
  amountMinor: number;
  taxClassKey?: string;
  exempt?: boolean;
  /**
   * The place-of-supply rule its kind falls under (M29 T29.15; the kind's
   * `supply` since M76 T76.5). Absent ⇒ `PHYSICAL`. A basket may mix kinds, and
   * a mixed basket is taxed by as many rules at once as it holds supplies — see
   * {@link ComputeOrderMoneyInput.taxContexts}.
   */
  supplyKind?: SupplyKind;
}

export interface OrderMoneyLineResult {
  id: string;
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
  taxClassKey: string | null;
}

export interface OrderMoney {
  subtotalMinor: number;
  discountMinor: number;
  shippingMinor: number;
  /** What the customer pays. */
  totalMinor: number;
  netMinor: number;
  taxMinor: number;
  /** The tax total split by component — what the invoice prints. */
  breakdown: TaxComponentAmount[];
  exemptAmountMinor: number;
  /** Set when the sale is taxable at 0% for a stated reason (export, RC). */
  zeroRatedReason?: string;
  lines: OrderMoneyLineResult[];
  /**
   * The same money by the supply it was taxed as (#1316), where the basket was
   * taxed under more than one rule: each group's own net, tax, total and
   * component split, the courier's fee with the goods. They sum to the order.
   * Absent for a basket taxed under one context, whose figures above are that
   * one supply's.
   */
  supplies?: OrderMoneySupply[];
}

/** One supply's share of an order's money. */
export interface OrderMoneySupply {
  supplyKind: SupplyKind;
  netMinor: number;
  taxMinor: number;
  totalMinor: number;
  breakdown: TaxComponentAmount[];
}

/**
 * What this computation reads of a {@link TaxContext}. Named so the rules an
 * order froze (`order-recompose.ts`) can stand in for the live ones.
 */
export type OrderTaxRules = Pick<
  TaxContext,
  "behavior" | "rounding" | "discountTreatment" | "shippingBasis" | "defaultClassKey" | "rates"
> & { treatment: Pick<TaxContext["treatment"], "zeroRated"> };

export interface ComputeOrderMoneyInput {
  currency: MoneyCurrency;
  lines: OrderMoneyLine[];
  discountMinor: number;
  shippingMinor: number;
  /** Everything tax needs, already resolved (T29.8). Absent ⇒ no tax at all. */
  taxContext?: OrderTaxRules | null;
  /**
   * Per-supply-kind tax contexts (M29 T29.15). A basket holding a handbag and
   * a downloadable guide is supplied in two places at once: the bag where it is
   * DELIVERED, the file where the CUSTOMER is. Each kind therefore carries its
   * own resolved context, and each group of lines is taxed under its own. The
   * order composition resolves one for every supply but goods (#1301).
   *
   * A kind with no entry here falls back to {@link taxContext}, so the ordinary
   * all-physical order takes exactly the single-context path it always did.
   */
  taxContexts?: Partial<Record<SupplyKind, OrderTaxRules | null>>;
  /** Overrides the context's basis (a free-shipping coupon, say). */
  shippingBasis?: ShippingTaxBasis;
  /**
   * The tax class the SHIPPING fee is charged under (M29 T29.21). When set, the
   * fee is taxed at this class's rate — `own_class` basis — while the goods keep
   * theirs, so a reduced-rate courier and standard-rate goods coexist in one
   * order (AC8). Overrides `shippingBasis`.
   */
  shippingTaxClassKey?: string;
}

/**
 * Merge two component lists. Keyed by `key` AND `percent`: two jurisdictions
 * both calling their tax "vat" at 22% and 20% are two lines on the invoice, not
 * one averaged fiction.
 */
function mergeBreakdown(into: TaxComponentAmount[], from: TaxComponentAmount[]): void {
  for (const component of from) {
    const existing = into.find(
      (candidate) => candidate.key === component.key && candidate.percent === component.percent,
    );
    if (existing) existing.amountMinor += component.amountMinor;
    else into.push({ ...component });
  }
}

export function computeOrderMoney(input: ComputeOrderMoneyInput): OrderMoney {
  const money = computeOrderMoneyUnchecked(input);
  assertOrderMoneyFits(money);
  return money;
}

/**
 * Every figure an order stores is a 32-bit column (B2). The total is the one a
 * shopper hits, but tax on top of a price can pass it while the subtotal does
 * not, and shipping on top of a subtotal that just fits can too, so each is asked.
 */
function assertOrderMoneyFits(money: OrderMoney): void {
  for (const amount of [
    money.subtotalMinor,
    money.discountMinor,
    money.shippingMinor,
    money.totalMinor,
    money.netMinor,
    money.taxMinor,
    ...money.lines.flatMap((line) => [line.netMinor, line.taxMinor, line.grossMinor]),
  ]) {
    assertMoneyFits(amount);
  }
}

function computeOrderMoneyUnchecked(input: ComputeOrderMoneyInput): OrderMoney {
  const kindOf = (line: OrderMoneyLine): SupplyKind => line.supplyKind ?? DEFAULT_SUPPLY_KIND;
  const contextFor = (kind: SupplyKind): OrderTaxRules | null =>
    input.taxContexts?.[kind] ?? input.taxContext ?? null;

  // Which kinds are actually present, in first-seen order so the line results
  // can be put back the way they arrived.
  const kinds: SupplyKind[] = [];
  for (const line of input.lines) {
    const kind = kindOf(line);
    if (!kinds.includes(kind)) kinds.push(kind);
  }

  // The overwhelmingly common case — one kind, or several sharing one context —
  // takes the original single-pass path, byte for byte.
  const distinct = new Set(kinds.map((kind) => contextFor(kind)));
  if (kinds.length <= 1 || distinct.size <= 1) {
    return computeGroupMoney({
      ...input,
      taxContext: contextFor(kinds[0] ?? DEFAULT_SUPPLY_KIND),
    });
  }

  return computeMixedMoney(input, kinds, kindOf, contextFor);
}

/**
 * A basket taxed under more than one place-of-supply rule (AC3).
 *
 * Each kind is computed as its own little order, then the parts are added back
 * up. Two allocations keep that honest: the DISCOUNT is split across the groups
 * in proportion to what each is worth (so neither group is over-relieved), and
 * SHIPPING lands entirely on the group that actually ships — a file never
 * carries part of a courier fee, whatever the shop's shipping basis says.
 */
function computeMixedMoney(
  input: ComputeOrderMoneyInput,
  kinds: SupplyKind[],
  kindOf: (line: OrderMoneyLine) => SupplyKind,
  contextFor: (kind: SupplyKind) => OrderTaxRules | null,
): OrderMoney {
  const currency = input.currency;
  const subtotalMinor = input.lines.reduce((sum, line) => sum + Math.max(0, line.amountMinor), 0);
  const shippingMinor = Math.max(0, input.shippingMinor);
  const discountMinor = Math.min(Math.max(0, input.discountMinor), subtotalMinor);

  const groups = kinds.map((kind) => ({
    kind,
    lines: input.lines.filter((line) => kindOf(line) === kind),
  }));
  const weights = groups.map((group) =>
    group.lines.reduce((sum, line) => sum + Math.max(0, line.amountMinor), 0),
  );

  const discountParts =
    discountMinor > 0 && weights.some((weight) => weight > 0)
      ? Money.of(discountMinor, currency)
          .allocate(weights)
          .map((part) => part.amountMinor)
      : weights.map(() => 0);

  const shippingGroup = groups.findIndex((group) => suppliesGoods(group.kind));

  const results = groups.map((group, index) =>
    computeGroupMoney({
      currency,
      lines: group.lines,
      discountMinor: discountParts[index] ?? 0,
      shippingMinor: index === shippingGroup ? shippingMinor : 0,
      taxContext: contextFor(group.kind),
      ...(input.shippingBasis === undefined ? {} : { shippingBasis: input.shippingBasis }),
      ...(index === shippingGroup && input.shippingTaxClassKey !== undefined
        ? { shippingTaxClassKey: input.shippingTaxClassKey }
        : {}),
    }),
  );

  const breakdown: TaxComponentAmount[] = [];
  for (const result of results) mergeBreakdown(breakdown, result.breakdown);

  const byId = new Map<string, OrderMoneyLineResult>();
  for (const result of results) for (const line of result.lines) byId.set(line.id, line);

  const sum = (pick: (result: OrderMoney) => number): number =>
    results.reduce((total, result) => total + pick(result), 0);

  const zeroRatedReason = results.find(
    (result) => result.zeroRatedReason !== undefined,
  )?.zeroRatedReason;

  return {
    subtotalMinor,
    discountMinor,
    shippingMinor,
    totalMinor: sum((result) => result.totalMinor),
    netMinor: sum((result) => result.netMinor),
    taxMinor: sum((result) => result.taxMinor),
    breakdown: breakdown.filter((component) => component.amountMinor !== 0),
    exemptAmountMinor: sum((result) => result.exemptAmountMinor),
    ...(zeroRatedReason === undefined ? {} : { zeroRatedReason }),
    supplies: groups.map((group, index) => ({
      supplyKind: group.kind,
      netMinor: results[index]!.netMinor,
      taxMinor: results[index]!.taxMinor,
      totalMinor: results[index]!.totalMinor,
      breakdown: results[index]!.breakdown,
    })),
    // Back in the caller's order, not the grouping's.
    lines: input.lines.map(
      (line) =>
        byId.get(line.id) ?? {
          id: line.id,
          netMinor: line.amountMinor,
          taxMinor: 0,
          grossMinor: line.amountMinor,
          taxClassKey: line.taxClassKey ?? null,
        },
    ),
  };
}

/** One set of lines under ONE tax context — the original T29.14 computation. */
function computeGroupMoney(input: ComputeOrderMoneyInput): OrderMoney {
  const currency = input.currency;
  const subtotalMinor = input.lines.reduce((sum, line) => sum + Math.max(0, line.amountMinor), 0);
  const shippingMinor = Math.max(0, input.shippingMinor);
  // A discount can never exceed the goods it is discounting.
  const discountMinor = Math.min(Math.max(0, input.discountMinor), subtotalMinor);

  const taxContext = input.taxContext ?? null;
  const behavior = taxContext?.behavior ?? "NONE";
  // A method's own tax class turns the fee into an `own_class` unit; otherwise
  // the configured basis (or the context's, or proportional) decides.
  const shippingBasis: ShippingTaxBasis =
    input.shippingTaxClassKey !== undefined
      ? "own_class"
      : (input.shippingBasis ?? taxContext?.shippingBasis ?? "proportional");

  const emptyLines = (): OrderMoneyLineResult[] =>
    input.lines.map((line) => ({
      id: line.id,
      netMinor: line.amountMinor,
      taxMinor: 0,
      grossMinor: line.amountMinor,
      taxClassKey: line.taxClassKey ?? null,
    }));

  if (!taxContext || behavior === "NONE") {
    const totalMinor = subtotalMinor - discountMinor + shippingMinor;
    return {
      subtotalMinor,
      discountMinor,
      shippingMinor,
      totalMinor,
      netMinor: totalMinor,
      taxMinor: 0,
      breakdown: [],
      exemptAmountMinor: 0,
      lines: emptyLines(),
    };
  }

  const taxLines: TaxLineInput[] = input.lines.map((line) => ({
    id: line.id,
    amountMinor: line.amountMinor,
    ...(line.taxClassKey === undefined ? {} : { taxClassKey: line.taxClassKey }),
    ...(line.exempt === undefined ? {} : { exempt: line.exempt }),
  }));

  const result = computeTax({
    currency,
    behavior,
    lines: taxLines,
    rates: taxContext.rates,
    ...(taxContext.defaultClassKey === undefined
      ? {}
      : { defaultClassKey: taxContext.defaultClassKey }),
    discounts: discountMinor > 0 ? [{ amountMinor: discountMinor }] : [],
    discountTreatment: taxContext.discountTreatment,
    rounding: { strategy: taxContext.rounding },
    ...(shippingMinor > 0
      ? {
          shipping: {
            amountMinor: shippingMinor,
            basis: shippingBasis,
            ...(input.shippingTaxClassKey !== undefined
              ? { taxClassKey: input.shippingTaxClassKey }
              : {}),
          },
        }
      : {}),
    zeroRated: taxContext.treatment.zeroRated,
  });

  return {
    subtotalMinor,
    discountMinor,
    shippingMinor,
    // The engine's gross IS what the customer pays, in every mode — see
    // `cart-money.ts` for why that collapses three cases into one.
    totalMinor: result.grossMinor,
    // `net` is the TAXABLE base, which is what an invoice prints and what a
    // VAT return sums. With untaxed shipping that is deliberately less than
    // "total minus tax": the fee is payable but outside the base, so
    // `net + tax == total − shipping` (AC6).
    netMinor: result.netMinor,
    taxMinor: result.taxMinor,
    breakdown: result.breakdown.filter((component) => component.amountMinor !== 0),
    exemptAmountMinor: result.exemptAmountMinor,
    ...(result.zeroRatedReason === undefined ? {} : { zeroRatedReason: result.zeroRatedReason }),
    lines: result.lines.map((line, index) => ({
      id: line.id,
      netMinor: line.netMinor,
      taxMinor: line.taxMinor,
      grossMinor: line.grossMinor,
      taxClassKey: input.lines[index]?.taxClassKey ?? null,
    })),
  };
}

export interface RefundAllocation {
  /** What is actually sent back, clamped to what is left to refund. */
  amountMinor: number;
  /** The tax inside that amount, allocated from the order's own breakdown. */
  taxMinor: number;
  netMinor: number;
  /** The refunded tax split by component, summing exactly to `taxMinor`. */
  breakdown: TaxComponentAmount[];
}

/**
 * What a refund of `requestedMinor` takes back, computed **from the order's
 * frozen figures** and never from live rules (AC2/AC5).
 *
 * This is the rule for a refund of an AMOUNT, which names no line (#1325): a
 * refund that names lines takes back those lines' own tax, and is allocated
 * where the lines are known (`allocateCreditByLines`, from the claim).
 *
 * A partial refund returns its proportional share of the tax: refunding half of
 * a €122 order at 22% returns €61, of which €11 is tax — not €61 net plus tax
 * recomputed at whatever the shop charges today. The split across components
 * uses `Money.allocate`, so the parts sum exactly to the refunded tax and no
 * minor unit is stranded.
 */
export function allocateRefund(
  order: {
    currency: MoneyCurrency;
    totalMinor: number;
    taxMinor: number;
    refundedMinor: number;
    breakdown: TaxComponentAmount[];
  },
  requestedMinor: number,
): RefundAllocation {
  const remaining = Math.max(0, order.totalMinor - order.refundedMinor);
  const amountMinor = Math.min(Math.max(0, requestedMinor), remaining);
  if (amountMinor === 0 || order.totalMinor === 0) {
    return { amountMinor, taxMinor: 0, netMinor: amountMinor, breakdown: [] };
  }

  // Proportional, in integers: tax × amount ÷ total, rounded once.
  const taxMinor =
    order.taxMinor === 0
      ? 0
      : Money.of(order.taxMinor, order.currency).times(amountMinor).dividedBy(order.totalMinor)
          .amountMinor;

  const weights = order.breakdown.map((component) => component.amountMinor);
  const parts =
    taxMinor > 0 && weights.some((weight) => weight > 0)
      ? Money.of(taxMinor, order.currency).allocate(weights)
      : [];

  return {
    amountMinor,
    taxMinor,
    netMinor: amountMinor - taxMinor,
    breakdown: order.breakdown.map((component, index) => ({
      ...component,
      amountMinor: parts[index]?.amountMinor ?? 0,
    })),
  };
}
