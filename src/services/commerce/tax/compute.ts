import { Money, type MoneyCurrency, type MoneyRounding } from "../../../lib/money/money.js";
import {
  addOnComponents,
  orderComponents,
  withholdingComponents,
  type TaxBehavior,
  type TaxComponent,
  type TaxRounding,
} from "./types.js";

/**
 * The tax computation engine (M29 T29.7) — pure, currency-aware, and the ONLY
 * place a tax number is produced. Everything upstream (which class, which zone,
 * which rate, which address) resolves; this decides what the money does.
 *
 * The rules it encodes, and why each one exists:
 *
 *  - **INCLUSIVE / EXCLUSIVE / NONE** is the single switch that changes what a
 *    stored price *means*. Inclusive backs the tax out of the price; exclusive
 *    adds it on; none produces no tax line at all (never a "0 tax" row).
 *  - **Named components, compounded correctly.** A compound component applies to
 *    the base already grown by the ones before it (Canada's QST on top of GST),
 *    and the rounded total is split across components with largest-remainder so
 *    the parts always sum back to it.
 *  - **Withholding is not a price.** A `WITHHOLDING` component is deducted from
 *    the seller's proceeds and reported separately; it never increases what the
 *    buyer pays. (Quark sums it into the price — silently overcharging.)
 *  - **Rounding is a decision, not an accident.** Per line or once per order,
 *    with an explicit mode, because the two differ by a cent on real baskets.
 *  - **Zero-rated is not untaxed.** A reverse-charged or exported sale is
 *    taxable at 0% with a reason, which an invoice and a VAT return must both
 *    show — quite unlike a shop that has no tax at all.
 *
 * Every result satisfies: `Σlines.net == netMinor`, `Σlines.tax == taxMinor`,
 * `Σcomponents == taxMinor`, and `net + tax == gross` (minus untaxed shipping).
 */

export interface TaxLineInput {
  id: string;
  /** The line's total in minor units (quantity × unit price), pre-discount. */
  amountMinor: number;
  /** Which tax class this line falls into; omitted = the order's default. */
  taxClassKey?: string;
  /** Resolved exemption (an exempt class, an exempt category, an exempt buyer). */
  exempt?: boolean;
}

export interface TaxDiscountInput {
  amountMinor: number;
  /** Scope: one line, or (omitted) the whole order, allocated across lines. */
  lineId?: string;
}

export type ShippingTaxBasis = "proportional" | "highest_rate" | "own_class" | "none";

export interface TaxShippingInput {
  amountMinor: number;
  basis: ShippingTaxBasis;
  /** Used by `own_class`. */
  taxClassKey?: string;
}

/** Resolved components per tax-class key (plus a `default` fallback entry). */
export type TaxRateSet = Record<string, TaxComponent[]>;

export interface ZeroRating {
  /** Why no tax is charged — e.g. `reverse_charge`, `export`. Shown on the invoice. */
  reason: string;
  /**
   * With INCLUSIVE pricing, whether the buyer pays the ex-tax amount (default)
   * or the same gross. Backing it out is the honest default: keeping a
   * tax-inclusive price while remitting nothing is a windfall, and it reads
   * wrong on a reverse-charge invoice.
   */
  backOutInclusivePrice?: boolean;
}

export interface ComputeTaxInput {
  currency: MoneyCurrency;
  behavior: TaxBehavior;
  lines: TaxLineInput[];
  rates: TaxRateSet;
  /** The class used by a line that names none. */
  defaultClassKey?: string;
  shipping?: TaxShippingInput;
  discounts?: TaxDiscountInput[];
  /** Whether a discount reduces the taxable base (default) or is applied after. */
  discountTreatment?: "before_tax" | "after_tax";
  rounding?: { strategy?: TaxRounding; mode?: MoneyRounding };
  /** Taxable at 0% with a reason (reverse charge, export) — not "untaxed". */
  zeroRated?: ZeroRating | null;
}

export interface TaxComponentAmount {
  key: string;
  label: string;
  percent: number;
  amountMinor: number;
}

export interface TaxLineResult {
  id: string;
  /** After discounts (when they reduce the base) — what tax was computed on. */
  taxableMinor: number;
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
  exempt: boolean;
  breakdown: TaxComponentAmount[];
}

export interface TaxShippingResult {
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
  /** True when the basis is `none` — shipping sits outside net and tax. */
  untaxed: boolean;
  breakdown: TaxComponentAmount[];
}

export interface TaxResult {
  currency: string;
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
  /** The part of net that carried no tax (exempt lines) — a reporting line. */
  exemptAmountMinor: number;
  /** Deducted from the SELLER's proceeds; not part of what the buyer pays. */
  withholdingMinor: number;
  withholdingBreakdown: TaxComponentAmount[];
  /** Present when the sale is taxable at 0% for a stated reason. */
  zeroRatedReason?: string;
  lines: TaxLineResult[];
  shipping: TaxShippingResult | null;
  breakdown: TaxComponentAmount[];
}

const SCALE = 1_000_000n; // integer scaling for exact fractional weights
/**
 * The inclusive back-out divides by (1 + rate), so the factor needs more
 * precision than the weights do: at 1e6 a compound 9.975% loses half a
 * millionth per step, which is enough to move a large order by four cents.
 */
const FACTOR_SCALE = 1_000_000_000_000n;

/** A component's own contribution to the tax on `base`, in scaled integers. */
interface ComponentWeight {
  component: TaxComponent;
  weight: bigint;
}

/**
 * Each add-on component's exact contribution on a net base, as scaled integers.
 * Compound components see the base already grown by the ones before them, which
 * is what makes GST→QST come out at 15.47375% rather than 14.975%.
 */
function componentWeights(components: TaxComponent[], baseMinor: number): ComponentWeight[] {
  const ordered = orderComponents(addOnComponents(components));
  const base = BigInt(Math.abs(baseMinor)) * SCALE;
  let grown = base;
  const out: ComponentWeight[] = [];
  for (const component of ordered) {
    const applyTo = component.compound ? grown : base;
    // percent has at most 6 decimals in practice; scale before dividing.
    const weight = (applyTo * BigInt(Math.round(component.percent * 1_000_000))) / 100_000_000n;
    grown += weight;
    out.push({ component, weight });
  }
  return out;
}

/** The effective add-on multiplier for a component list, as an exact fraction. */
function addOnFactor(components: TaxComponent[]): { num: bigint; den: bigint } {
  let num = FACTOR_SCALE;
  const den = FACTOR_SCALE;
  for (const component of orderComponents(addOnComponents(components))) {
    const percent = BigInt(Math.round(component.percent * 1_000_000));
    if (component.compound) {
      num = (num * (100_000_000n + percent)) / 100_000_000n;
    } else {
      num += (den * percent) / 100_000_000n;
    }
  }
  return { num, den };
}

function label(component: TaxComponent): string {
  return component.label ?? component.key;
}

/** Split a rounded tax total across its components so the parts sum exactly. */
function splitByWeights(total: Money, weights: ComponentWeight[]): TaxComponentAmount[] {
  if (weights.length === 0 || total.isZero()) {
    return weights.map(({ component }) => ({
      key: component.key,
      label: label(component),
      percent: component.percent,
      amountMinor: 0,
    }));
  }
  // `allocate` needs integer weights that fit a safe number; scale them down
  // proportionally rather than truncating, so tiny components keep their share.
  const max = weights.reduce((m, w) => (w.weight > m ? w.weight : m), 0n);
  const divisor = max > 1_000_000_000n ? max / 1_000_000_000n : 1n;
  const parts = total.allocate(weights.map((w) => Number(w.weight / divisor)));
  return weights.map(({ component }, i) => ({
    key: component.key,
    label: label(component),
    percent: component.percent,
    amountMinor: parts[i]?.amountMinor ?? 0,
  }));
}

/** Merge per-line component amounts into one order-level breakdown. */
/**
 * Merge component lists, keyed by `key` AND `percent` (#550).
 *
 * Keying on `key` alone collapses a 22% "vat" and a 10% "vat" into one row that
 * keeps whichever percent was seen first — so an invoice prints "VAT 22%
 * €181.69" when €1.36 of that was charged at 10%. `order-money.ts` already
 * merges the two-place-of-supply case this way, with the same reasoning written
 * down: two rates calling themselves the same tax are two lines on an invoice,
 * not one averaged fiction.
 *
 * It could not happen here until #550 was fixed, because no shipping method's
 * or line's own tax class ever resolved to a rate — every component in one call
 * necessarily came from the default class. Making that feature work is what
 * made this reachable.
 */
function mergeBreakdowns(parts: TaxComponentAmount[][]): TaxComponentAmount[] {
  const byRate = new Map<string, TaxComponentAmount>();
  for (const list of parts) {
    for (const item of list) {
      const rate = `${item.key}@${item.percent}`;
      const existing = byRate.get(rate);
      if (existing) existing.amountMinor += item.amountMinor;
      else byRate.set(rate, { ...item });
    }
  }
  return [...byRate.values()];
}

interface TaxableUnit {
  id: string;
  amountMinor: number;
  components: TaxComponent[];
  exempt: boolean;
}

/**
 * The tax on one taxable unit. `INCLUSIVE` backs the tax out of the amount;
 * `EXCLUSIVE` adds it on; anything exempt, zero-rated or `NONE` yields no tax.
 */
function taxFor(
  unit: TaxableUnit,
  behavior: TaxBehavior,
  mode: MoneyRounding,
  currency: MoneyCurrency,
  zeroRated: ZeroRating | null,
): { netMinor: number; taxMinor: number; exactTax: bigint; weights: ComponentWeight[] } {
  const amount = Money.of(unit.amountMinor, currency);
  const noTax = behavior === "NONE" || unit.exempt || addOnComponents(unit.components).length === 0;

  if (noTax) return { netMinor: unit.amountMinor, taxMinor: 0, exactTax: 0n, weights: [] };

  if (zeroRated) {
    // Taxable at 0%. With a tax-inclusive price the tax that is not charged has
    // to come OUT of the price: a reverse-charged buyer pays the net, and a
    // shop that kept the gross would be collecting a tax it never remits.
    // `backOutInclusivePrice: false` is the deliberate opt-out.
    if (behavior === "INCLUSIVE" && zeroRated.backOutInclusivePrice !== false) {
      const factor = addOnFactor(unit.components);
      const net = Number(
        divideRoundScaled(BigInt(unit.amountMinor) * factor.den, factor.num, mode),
      );
      return { netMinor: net, taxMinor: 0, exactTax: 0n, weights: [] };
    }
    return { netMinor: unit.amountMinor, taxMinor: 0, exactTax: 0n, weights: [] };
  }

  if (behavior === "EXCLUSIVE") {
    const weights = componentWeights(unit.components, unit.amountMinor);
    const exactTax = weights.reduce((sum, w) => sum + w.weight, 0n);
    return {
      netMinor: amount.amountMinor,
      taxMinor: Number(divideRoundScaled(exactTax, SCALE, mode)),
      exactTax,
      weights,
    };
  }

  // INCLUSIVE: net = gross ÷ (1 + rate), tax = gross − net (so they always sum).
  const factor = addOnFactor(unit.components);
  const scaledGross = BigInt(unit.amountMinor) * SCALE;
  const exactNet = (scaledGross * factor.den) / factor.num;
  const net = Money.of(
    Number(divideRoundScaled(BigInt(unit.amountMinor) * factor.den, factor.num, mode)),
    currency,
  );
  const tax = amount.minus(net);
  return {
    netMinor: net.amountMinor,
    taxMinor: tax.amountMinor,
    exactTax: scaledGross - exactNet,
    weights: componentWeights(unit.components, net.amountMinor),
  };
}

/** Integer division with an explicit rounding mode (mirrors `Money`'s). */
function divideRoundScaled(num: bigint, den: bigint, mode: MoneyRounding): bigint {
  const negative = num < 0n;
  const abs = negative ? -num : num;
  const q = abs / den;
  const r = abs % den;
  let result = q;
  if (r !== 0n) {
    switch (mode) {
      case "DOWN":
        break;
      case "UP":
        result = q + 1n;
        break;
      case "HALF_UP":
        if (r * 2n >= den) result = q + 1n;
        break;
      case "HALF_EVEN": {
        const twice = r * 2n;
        if (twice > den || (twice === den && q % 2n === 1n)) result = q + 1n;
        break;
      }
    }
  }
  return negative ? -result : result;
}

/** Components for a line: its own class, else the order default, else none. */
function componentsFor(input: ComputeTaxInput, classKey: string | undefined): TaxComponent[] {
  const key = classKey ?? input.defaultClassKey ?? "default";
  return input.rates[key] ?? input.rates[input.defaultClassKey ?? "default"] ?? [];
}

/** Apply discounts to line amounts, allocating order-level ones by amount. */
function applyDiscounts(
  lines: TaxLineInput[],
  discounts: TaxDiscountInput[],
  currency: MoneyCurrency,
): Map<string, number> {
  const reduced = new Map(lines.map((l) => [l.id, l.amountMinor]));
  let orderLevel = 0;
  for (const discount of discounts) {
    if (discount.lineId && reduced.has(discount.lineId)) {
      reduced.set(
        discount.lineId,
        Math.max(0, (reduced.get(discount.lineId) ?? 0) - discount.amountMinor),
      );
    } else {
      orderLevel += discount.amountMinor;
    }
  }
  if (orderLevel > 0) {
    const weights = lines.map((l) => reduced.get(l.id) ?? 0);
    const total = weights.reduce((a, b) => a + b, 0);
    // Never discount below zero, and never lose a minor unit in the split.
    const parts = Money.of(Math.min(orderLevel, total), currency).allocate(weights);
    lines.forEach((line, i) => {
      reduced.set(line.id, Math.max(0, (reduced.get(line.id) ?? 0) - (parts[i]?.amountMinor ?? 0)));
    });
  }
  return reduced;
}

/** The shipping fee's own taxable unit, per the configured basis. */
function shippingUnit(input: ComputeTaxInput, lineUnits: TaxableUnit[]): TaxableUnit | null {
  const shipping = input.shipping;
  if (!shipping || shipping.amountMinor === 0 || shipping.basis === "none") return null;

  // `proportional` shipping was already folded into the lines by the caller, so
  // it has no unit of its own. This must be decided BEFORE the "nothing is
  // taxable" branch below: an untaxed basket with proportional shipping would
  // otherwise get the fee counted twice — once inside the lines' share and
  // once standalone (found by the first caller that passed shipping, T29.14).
  if (shipping.basis === "proportional") return null;

  if (shipping.basis === "own_class") {
    return {
      id: "shipping",
      amountMinor: shipping.amountMinor,
      components: componentsFor(input, shipping.taxClassKey),
      exempt: false,
    };
  }
  const taxable = lineUnits.filter((u) => !u.exempt && addOnComponents(u.components).length > 0);
  if (taxable.length === 0) {
    return { id: "shipping", amountMinor: shipping.amountMinor, components: [], exempt: true };
  }
  if (shipping.basis === "highest_rate") {
    const highest = taxable.reduce((best, unit) =>
      effectiveOf(unit.components) > effectiveOf(best.components) ? unit : best,
    );
    return {
      id: "shipping",
      amountMinor: shipping.amountMinor,
      components: highest.components,
      exempt: false,
    };
  }
  // `proportional` is handled by the caller (it splits shipping across lines).
  return null;
}

function effectiveOf(components: TaxComponent[]): number {
  let factor = 1;
  for (const component of orderComponents(addOnComponents(components))) {
    const rate = component.percent / 100;
    factor = component.compound ? factor * (1 + rate) : factor + rate;
  }
  return factor;
}

export function computeTax(input: ComputeTaxInput): TaxResult {
  const currency = input.currency;
  const mode: MoneyRounding = input.rounding?.mode ?? currency.roundingMode ?? "HALF_UP";
  const strategy: TaxRounding = input.rounding?.strategy ?? "per_line";
  const treatment = input.discountTreatment ?? "before_tax";
  const zeroRated = input.zeroRated ?? null;
  const discounts = input.discounts ?? [];

  // 1. Discounts. `before_tax` shrinks the taxable base; `after_tax` leaves the
  //    base alone and only reduces what is finally payable.
  const discounted = applyDiscounts(input.lines, discounts, currency);
  const taxableOf = (line: TaxLineInput): number =>
    treatment === "before_tax" ? (discounted.get(line.id) ?? line.amountMinor) : line.amountMinor;

  const lineUnits: TaxableUnit[] = input.lines.map((line) => ({
    id: line.id,
    amountMinor: taxableOf(line),
    components: componentsFor(input, line.taxClassKey),
    exempt: line.exempt === true,
  }));

  // 2. Proportional shipping is split across the lines it rides on, so each
  //    part is taxed at the rate of the goods it is delivering.
  const shipping = input.shipping;
  const proportional = shipping && shipping.basis === "proportional" && shipping.amountMinor > 0;
  const shippingParts = new Map<string, number>();
  if (proportional) {
    const weights = lineUnits.map((u) => (u.exempt ? 0 : u.amountMinor));
    const anyWeight = weights.some((w) => w > 0);
    const parts = Money.of(shipping.amountMinor, currency).allocate(
      anyWeight ? weights : lineUnits.map(() => 1),
    );
    lineUnits.forEach((unit, i) => shippingParts.set(unit.id, parts[i]?.amountMinor ?? 0));
  }

  // 3. Tax each line (plus its share of shipping, when proportional).
  const lines: TaxLineResult[] = [];
  const lineBreakdowns: TaxComponentAmount[][] = [];
  const shippingBreakdowns: TaxComponentAmount[][] = [];
  const exactTaxes: bigint[] = [];
  const lineWeights: ComponentWeight[][] = [];
  let shippingNet = 0;
  let shippingTax = 0;

  for (const unit of lineUnits) {
    const share = shippingParts.get(unit.id) ?? 0;
    const withShare: TaxableUnit = { ...unit, amountMinor: unit.amountMinor + share };
    const { netMinor, taxMinor, exactTax, weights } = taxFor(
      withShare,
      input.behavior,
      mode,
      currency,
      zeroRated,
    );
    exactTaxes.push(exactTax);
    lineWeights.push(weights);
    const breakdown = splitByWeights(Money.of(taxMinor, currency), weights);

    // Split the result back into "the goods" and "their share of shipping" so
    // an untaxed-shipping report and a per-line invoice both stay truthful.
    const shareNet =
      share === 0 ? 0 : Math.round((netMinor * share) / (withShare.amountMinor || 1));
    const shareTax =
      share === 0 ? 0 : Math.round((taxMinor * share) / (withShare.amountMinor || 1));
    shippingNet += shareNet;
    shippingTax += shareTax;

    const lineNet = netMinor - shareNet;
    const lineTax = taxMinor - shareTax;
    lines.push({
      id: unit.id,
      taxableMinor: unit.amountMinor,
      netMinor: lineNet,
      taxMinor: lineTax,
      grossMinor: lineNet + lineTax,
      exempt: unit.exempt,
      breakdown,
    });
    lineBreakdowns.push(breakdown);
  }

  // 4. Shipping taxed on its own (highest_rate / own_class).
  const standalone = shippingUnit(input, lineUnits);
  if (standalone) {
    const { netMinor, taxMinor, exactTax, weights } = taxFor(
      standalone,
      input.behavior,
      mode,
      currency,
      zeroRated,
    );
    exactTaxes.push(exactTax);
    const breakdown = splitByWeights(Money.of(taxMinor, currency), weights);
    shippingNet += netMinor;
    shippingTax += taxMinor;
    shippingBreakdowns.push(breakdown);
  }

  // 5. Rounding strategy. `per_line` rounds each line and sums the results;
  //    `per_order` sums the EXACT amounts and rounds once, then hands the
  //    difference back to the lines so the parts still add up to the whole.
  //    On a real basket the two differ by a minor unit — which is exactly why
  //    this is a configured decision rather than an accident of the code.
  let taxTotal = lines.reduce((sum, l) => sum + l.taxMinor, 0) + shippingTax;
  if (strategy === "per_order") {
    const exactSum = exactTaxes.reduce((sum, t) => sum + t, 0n);
    const rounded = Number(divideRoundScaled(exactSum, SCALE, mode));
    if (rounded !== taxTotal) {
      redistribute(lines, exactTaxes, rounded, shippingTax, currency);
      // The per-component split must follow the adjusted line tax, or the
      // order breakdown would no longer add up to the total it describes.
      lines.forEach((line, i) => {
        line.breakdown = splitByWeights(Money.of(line.taxMinor, currency), lineWeights[i] ?? []);
        lineBreakdowns[i] = line.breakdown;
      });
      taxTotal = rounded;
    }
  }

  const netTotal = lines.reduce((sum, l) => sum + l.netMinor, 0) + shippingNet;
  const untaxedShipping =
    shipping && shipping.basis === "none" && shipping.amountMinor > 0 ? shipping.amountMinor : 0;

  // 6. `after_tax` discounts reduce the payable gross without having reduced
  //    the taxable base — so they come off here, at the very end.
  const afterTaxDiscount =
    treatment === "after_tax" ? discounts.reduce((sum, d) => sum + d.amountMinor, 0) : 0;

  const grossTotal = netTotal + taxTotal + untaxedShipping - afterTaxDiscount;

  // 7. Withholding: computed on the net, reported, never added to the price.
  const withholding = computeWithholding(input, lineUnits, currency, mode);

  const result: TaxResult = {
    currency: currency.code,
    netMinor: netTotal,
    taxMinor: taxTotal,
    grossMinor: grossTotal,
    exemptAmountMinor: lines.filter((l) => l.exempt).reduce((sum, l) => sum + l.netMinor, 0),
    withholdingMinor: withholding.total,
    withholdingBreakdown: withholding.breakdown,
    lines,
    shipping: shipping
      ? {
          netMinor: untaxedShipping > 0 ? 0 : shippingNet,
          taxMinor: untaxedShipping > 0 ? 0 : shippingTax,
          grossMinor: untaxedShipping > 0 ? untaxedShipping : shippingNet + shippingTax,
          untaxed: untaxedShipping > 0,
          breakdown: mergeBreakdowns(shippingBreakdowns),
        }
      : null,
    breakdown: mergeBreakdowns([...lineBreakdowns, ...shippingBreakdowns]),
  };
  if (zeroRated) result.zeroRatedReason = zeroRated.reason;
  return result;
}

/**
 * Re-split a once-rounded order tax across the lines that produced it, keeping
 * `Σlines.tax + shippingTax == total` true after the change of strategy.
 */
function redistribute(
  lines: TaxLineResult[],
  exactTaxes: bigint[],
  roundedTotal: number,
  shippingTax: number,
  currency: MoneyCurrency,
): void {
  const forLines = roundedTotal - shippingTax;
  const weights = lines.map((_, i) => Number((exactTaxes[i] ?? 0n) / 1000n));
  const parts = Money.of(forLines, currency).allocate(
    weights.some((w) => w > 0) ? weights : lines.map(() => 1),
  );
  lines.forEach((line, i) => {
    const tax = parts[i]?.amountMinor ?? 0;
    // Keep gross = net + tax coherent for the line after the adjustment.
    line.grossMinor = line.netMinor + tax;
    line.taxMinor = tax;
  });
}

/**
 * Withholding, on the seller's side of the ledger: a percentage of the net that
 * the payer remits on the seller's behalf. It is reported so an invoice can show
 * it and an accountant can reconcile it — it is never part of the buyer's total.
 */
function computeWithholding(
  input: ComputeTaxInput,
  units: TaxableUnit[],
  currency: MoneyCurrency,
  mode: MoneyRounding,
): { total: number; breakdown: TaxComponentAmount[] } {
  if (input.behavior === "NONE" || input.zeroRated) return { total: 0, breakdown: [] };

  const byKey = new Map<string, TaxComponentAmount>();
  let total = 0;
  for (const unit of units) {
    if (unit.exempt) continue;
    const components = withholdingComponents(unit.components);
    if (components.length === 0) continue;

    // The base is the unit's NET (ex add-on tax), matching how withholding is
    // assessed on the supplier's revenue rather than on the customer's total.
    const { netMinor } = taxFor(unit, input.behavior, mode, currency, null);
    for (const component of components) {
      const amount = Number(
        divideRoundScaled(
          BigInt(netMinor) * BigInt(Math.round(component.percent * 1_000_000)),
          100_000_000n,
          mode,
        ),
      );
      total += amount;
      const existing = byKey.get(component.key);
      if (existing) existing.amountMinor += amount;
      else
        byKey.set(component.key, {
          key: component.key,
          label: label(component),
          percent: component.percent,
          amountMinor: amount,
        });
    }
  }
  return { total, breakdown: [...byKey.values()] };
}
