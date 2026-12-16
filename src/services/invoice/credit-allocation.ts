import { Money, type MoneyCurrency } from "../../lib/money/money.js";
import type { TaxComponentAmount } from "../commerce/tax/compute.js";

/**
 * Splitting a credit across the invoice lines it reverses (M40 T40.3b).
 *
 * The genuinely hard arithmetic in this milestone. Crediting part of a
 * discounted, mixed-rate invoice has to reconcile **to the cent** against its
 * parent, for every tax treatment, and several partial credits summing to the
 * full amount have to equal the invoice exactly with no drift.
 *
 * ## It reuses the remainder discipline rather than inventing a second one
 *
 * `allocateRefund` already splits a refund's tax across components with
 * `Money.allocate`'s largest-remainder method, so the parts sum back to the
 * whole. This does the same thing one level down — across LINES — and then
 * splits each line's share into net and tax by that line's own ratio. Two rules
 * for the same arithmetic is how a credit note and its refund come to disagree
 * by a cent that nobody can explain.
 *
 * ## Why the discounted base needs no special case
 *
 * An invoice line's `netMinor` is the frozen, already-discounted figure: the
 * order line carried its own net/tax split from checkout (M29 T29.14), and a
 * discount was applied before that split was taken. So crediting proportionally
 * to the line's stored gross credits the discounted base automatically. The
 * corpus asserts it against worked examples rather than against a derived
 * expectation, because a derived expectation would reproduce a bug in the
 * derivation.
 *
 * ## Reverse charge and exemption need no special case either
 *
 * Both store `taxMinor = 0` on every line, so the proportional split returns
 * zero tax and the whole credited amount as net. The statutory note travels
 * with the document (T40.3a) rather than with the arithmetic.
 */

/** One invoice line, as the allocator needs to see it. */
export interface CreditableLine {
  id: string;
  sortOrder: number;
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
  /** What has already been credited against this line, across every prior note. */
  alreadyCreditedGrossMinor?: number;
  /**
   * The rate the line bore, in hundredths of a percent, as the invoice stored
   * it. What says which component a line's credited tax belongs to (#1325);
   * absent, the tax is shared by the invoice's components.
   */
  taxPercentBasis?: number;
}

/** What a credit note takes back from one line. */
export interface AllocatedCreditLine {
  lineId: string;
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
}

export interface CreditAllocation {
  /** What is actually credited, clamped to what is left on the invoice. */
  grossMinor: number;
  netMinor: number;
  taxMinor: number;
  /** Per line, in the invoice's own line order. Lines crediting nothing are omitted. */
  lines: AllocatedCreditLine[];
  /** The credited tax split by component, summing exactly to `taxMinor`. */
  breakdown: TaxComponentAmount[];
}

/** A line's own tax share of a credited gross, rounded once. */
function taxWithin(line: CreditableLine, creditedGross: number, currency: MoneyCurrency): number {
  if (line.taxMinor === 0 || line.grossMinor === 0 || creditedGross === 0) return 0;
  // Proportional in integers: lineTax × credited ÷ lineGross. Rounded once, at
  // the end, so a line credited in three parts does not accumulate three
  // roundings.
  return Money.of(line.taxMinor, currency).times(creditedGross).dividedBy(line.grossMinor)
    .amountMinor;
}

/**
 * What a credit of `requestedGrossMinor` takes back from each line.
 *
 * The amount is spread across the lines in proportion to what each still has
 * left to credit — not to its original gross. Using the original would let a
 * line that is already fully credited absorb part of a later credit, which
 * either overshoots that line or strands cents on the others.
 */
export function allocateCreditByAmount(
  invoice: { currency: MoneyCurrency; breakdown: TaxComponentAmount[] },
  lines: readonly CreditableLine[],
  requestedGrossMinor: number,
): CreditAllocation {
  // Sorted by the document's own line order, never by whatever order the query
  // returned. `Money.allocate` distributes its remainder by position, so an
  // unstable order would make the same credit allocate differently twice
  // (T40.3b AC8).
  const ordered = [...lines].sort((a, b) => a.sortOrder - b.sortOrder);
  const remaining = ordered.map((line) =>
    Math.max(0, line.grossMinor - (line.alreadyCreditedGrossMinor ?? 0)),
  );
  const creditable = remaining.reduce((sum, value) => sum + value, 0);
  const grossMinor = Math.min(Math.max(0, Math.trunc(requestedGrossMinor)), creditable);

  if (grossMinor === 0) {
    return { grossMinor: 0, netMinor: 0, taxMinor: 0, lines: [], breakdown: [] };
  }

  const shares =
    grossMinor === creditable
      ? // The whole remainder: hand each line exactly what it has left rather
        // than re-deriving it. A full credit must equal its parent EXACTLY
        // (AC3), and proportional arithmetic over a total that already equals
        // the sum is an opportunity to lose a cent for no reason.
        remaining
      : Money.of(grossMinor, invoice.currency)
          .allocate(remaining)
          .map((part) => part.amountMinor);

  const allocated: AllocatedCreditLine[] = [];
  for (const [index, line] of ordered.entries()) {
    const lineGross = shares[index] ?? 0;
    if (lineGross === 0) continue;
    const lineTax = taxWithin(line, lineGross, invoice.currency);
    allocated.push({
      lineId: line.id,
      grossMinor: lineGross,
      taxMinor: lineTax,
      netMinor: lineGross - lineTax,
    });
  }

  const taxMinor = allocated.reduce((sum, line) => sum + line.taxMinor, 0);
  return {
    grossMinor,
    taxMinor,
    netMinor: grossMinor - taxMinor,
    lines: allocated,
    breakdown: splitBreakdown(invoice.breakdown, taxMinor, invoice.currency),
  };
}

/**
 * What a credit of specific lines takes back.
 *
 * The operator's case: "this piece came back, that one did not". Each selection
 * names a line and how much of it to credit; omitting the amount credits
 * whatever the line has left.
 */
export function allocateCreditByLines(
  invoice: { currency: MoneyCurrency; breakdown: TaxComponentAmount[] },
  lines: readonly CreditableLine[],
  selections: readonly { lineId: string; grossMinor?: number }[],
): CreditAllocation {
  const byId = new Map(lines.map((line) => [line.id, line]));
  // One request per line: two selections naming the same line (two pieces of
  // one line coming back) are one credit of it, bounded once by what it has left.
  const requested = new Map<string, number | undefined>();
  for (const selection of selections) {
    if (!byId.has(selection.lineId)) continue;
    const amount =
      selection.grossMinor === undefined
        ? undefined
        : Math.max(0, Math.trunc(selection.grossMinor));
    if (!requested.has(selection.lineId)) {
      requested.set(selection.lineId, amount);
      continue;
    }
    const before = requested.get(selection.lineId);
    requested.set(
      selection.lineId,
      before === undefined || amount === undefined ? undefined : before + amount,
    );
  }
  const ordered = [...requested.entries()].sort(
    ([a], [b]) => (byId.get(a)?.sortOrder ?? 0) - (byId.get(b)?.sortOrder ?? 0),
  );

  const allocated: AllocatedCreditLine[] = [];
  for (const [lineId, amount] of ordered) {
    const line = byId.get(lineId)!;
    const left = Math.max(0, line.grossMinor - (line.alreadyCreditedGrossMinor ?? 0));
    const lineGross = Math.min(amount === undefined ? left : amount, left);
    if (lineGross === 0) continue;
    const lineTax = taxWithin(line, lineGross, invoice.currency);
    allocated.push({
      lineId: line.id,
      grossMinor: lineGross,
      taxMinor: lineTax,
      netMinor: lineGross - lineTax,
    });
  }

  const grossMinor = allocated.reduce((sum, line) => sum + line.grossMinor, 0);
  const taxMinor = allocated.reduce((sum, line) => sum + line.taxMinor, 0);
  return {
    grossMinor,
    taxMinor,
    netMinor: grossMinor - taxMinor,
    lines: allocated,
    breakdown: splitBreakdownByLines(
      invoice.breakdown,
      allocated.map((line) => ({
        taxMinor: line.taxMinor,
        taxPercentBasis: byId.get(line.lineId)?.taxPercentBasis,
      })),
      invoice.currency,
    ),
  };
}

/** How far a line's stored rate may sit from a component's and still be it. */
const RATE_TOLERANCE_BASIS = 25;

/**
 * The credited tax of NAMED lines, by component (#1325).
 *
 * A credit of the whole invoice by amount gives every component back in
 * proportion, which is right because every line is in it. A credit of named
 * lines is not the whole invoice: the tax a 10% book carried is the 10%
 * component's, and sharing it with a 22% component the book never bore
 * understates one rate on the return and overstates the other.
 *
 * So each line's credited tax goes to the one component whose rate is the
 * line's. Where a line's rate is no single component's (a state tax and a city
 * tax on one line), or the invoice stored none for it, that line's tax is
 * shared by the invoice's components as before.
 */
function splitBreakdownByLines(
  breakdown: readonly TaxComponentAmount[],
  credited: readonly { taxMinor: number; taxPercentBasis: number | undefined }[],
  currency: MoneyCurrency,
): TaxComponentAmount[] {
  const result = breakdown.map((component) => ({ ...component, amountMinor: 0 }));
  let shared = 0;
  for (const line of credited) {
    if (line.taxMinor === 0) continue;
    const basis = line.taxPercentBasis;
    const matches =
      basis === undefined
        ? []
        : breakdown
            .map((component, index) => ({
              index,
              distance: Math.abs(Math.round(component.percent * 100) - basis),
            }))
            .filter((candidate) => candidate.distance <= RATE_TOLERANCE_BASIS);
    if (matches.length === 1) result[matches[0]!.index]!.amountMinor += line.taxMinor;
    else shared += line.taxMinor;
  }
  if (shared > 0) {
    const parts = splitBreakdown(breakdown, shared, currency);
    for (const [index, part] of parts.entries()) result[index]!.amountMinor += part.amountMinor;
  }
  return result;
}

/**
 * The credited tax, split across the invoice's own components.
 *
 * Weighted by each component's amount on the parent, so a two-rate invoice
 * credits each rate in proportion to what it actually charged. The parts sum
 * exactly to `taxMinor` — that is what `Money.allocate` is for, and it is why a
 * credit note's breakdown reconciles against its parent rather than nearly
 * doing so.
 */
function splitBreakdown(
  breakdown: readonly TaxComponentAmount[],
  taxMinor: number,
  currency: MoneyCurrency,
): TaxComponentAmount[] {
  if (breakdown.length === 0) return [];
  const weights = breakdown.map((component) => Math.max(0, component.amountMinor));
  if (taxMinor === 0 || weights.every((weight) => weight === 0)) {
    return breakdown.map((component) => ({ ...component, amountMinor: 0 }));
  }
  const parts = Money.of(taxMinor, currency).allocate(weights);
  return breakdown.map((component, index) => ({
    ...component,
    amountMinor: parts[index]?.amountMinor ?? 0,
  }));
}
