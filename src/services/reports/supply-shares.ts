import type { ReportBucket, ReportComponent, ReportSupplyShare } from "./report-aggregate.js";

/**
 * A mixed order's supplies, as the reports read them from its frozen snapshot
 * (#1316). One reader for both sources, the order's and the document's: the
 * two reports are reconciled against each other, and a rule for which bucket a
 * supply falls in that was written twice would be two rules.
 */

/** The part of a frozen tax snapshot the reports read. */
export interface TaxSnapshotFacts {
  place?: { countryCode?: string | null };
  zone?: { key?: string | null };
  supplyKind?: string;
  treatment?: { reverseCharge?: boolean; kind?: string; zeroRatedReason?: string | null };
}

/** Where a supply's tax sits: a zero-rated sale is never in the taxable base (T29.19 AC3). */
export function bucketOf(tax: TaxSnapshotFacts | undefined, taxMinor: number): ReportBucket {
  if (tax?.treatment?.reverseCharge) return "reverse_charge";
  const zero = tax?.treatment?.zeroRatedReason;
  if (zero === "export" || tax?.supplyKind === "EXPORT") return "export";
  if (taxMinor === 0 && (zero || tax?.treatment?.kind === "EXEMPT")) return "exempt";
  return "taxable";
}

export function readComponents(raw: unknown): ReportComponent[] {
  if (!Array.isArray(raw)) return [];
  const out: ReportComponent[] = [];
  for (const c of raw) {
    if (c && typeof c === "object") {
      const r = c as Record<string, unknown>;
      const key = typeof r.key === "string" ? r.key : "";
      out.push({
        key,
        label: typeof r.label === "string" ? r.label : key,
        percent: typeof r.percent === "number" ? r.percent : 0,
        amountMinor: typeof r.amountMinor === "number" ? r.amountMinor : 0,
      });
    }
  }
  return out;
}

const minor = (value: unknown): number => (typeof value === "number" ? value : 0);

/** The shares a snapshot's `supplies` records; none for an order taxed as one supply. */
export function supplySharesOf(rulesSnapshot: unknown): ReportSupplyShare[] {
  const supplies = (rulesSnapshot as { supplies?: unknown } | null)?.supplies;
  if (!Array.isArray(supplies)) return [];
  return supplies
    .filter((supply): supply is Record<string, unknown> => Boolean(supply))
    .map((supply) => {
      const tax = supply.tax as TaxSnapshotFacts | undefined;
      const taxMinor = minor(supply.taxMinor);
      return {
        // An entry names its supply; the composition writes it beside the figures.
        supplyKind:
          typeof supply.supplyKind === "string"
            ? supply.supplyKind
            : (tax?.supplyKind ?? "unknown"),
        jurisdiction: tax?.place?.countryCode ?? "unknown",
        zoneKey: tax?.zone?.key ?? null,
        bucket: bucketOf(tax, taxMinor),
        netMinor: minor(supply.netMinor),
        taxMinor,
        grossMinor: minor(supply.grossMinor),
        components: readComponents(supply.breakdown),
      };
    });
}
