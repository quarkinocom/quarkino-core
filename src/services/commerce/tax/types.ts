/**
 * The tax vocabulary (M29 T29.6) — the shapes every later tax task computes on.
 * Kept here, free of Prisma types, so the resolution and computation layers stay
 * testable without a database.
 */

/** How prices relate to tax; the SINGLE switch that changes what a price means. */
export type TaxBehavior = "NONE" | "INCLUSIVE" | "EXCLUSIVE";

export const TAX_BEHAVIORS: readonly TaxBehavior[] = ["NONE", "INCLUSIVE", "EXCLUSIVE"];

/** Whether tax is rounded per line or once over the whole order. */
export type TaxRounding = "per_line" | "per_order";

export const TAX_ROUNDINGS: readonly TaxRounding[] = ["per_line", "per_order"];

/**
 * One named part of a rate. Italy has one (`vat` 22); Iran has three
 * (value-added + withholding + municipality); Canada has two where the second
 * is `compound` (QST applies on top of GST).
 */
export interface TaxComponent {
  /** Machine key, unique within its rate, e.g. "vat", "municipality", "qst". */
  key: string;
  /** Author-facing label; falls back to the key when absent. */
  label?: string;
  /** Percentage points, e.g. `22` or `9.975`. */
  percent: number;
  /** When true, applies on top of the components before it, not to the net base. */
  compound?: boolean;
  /** Application order (ascending); ties fall back to declaration order. */
  priority?: number;
  /**
   * What this component DOES with the money. The distinction is not cosmetic:
   *   - `ADD_ON` is borne by the buyer — VAT, a municipality surcharge — and is
   *     part of what the customer pays;
   *   - `WITHHOLDING` is deducted from what the SELLER receives and remitted on
   *     their behalf. It never increases the buyer's price.
   * Quark's tax panel sums all three of its percentages into the price, which
   * silently overcharges the buyer for a withholding component.
   */
  kind?: TaxComponentKind;
}

export type TaxComponentKind = "ADD_ON" | "WITHHOLDING";

export const TAX_COMPONENT_KINDS: readonly TaxComponentKind[] = ["ADD_ON", "WITHHOLDING"];

/** Components the buyer pays (the only ones that grow a price). */
export function addOnComponents(components: TaxComponent[]): TaxComponent[] {
  return components.filter((c) => (c.kind ?? "ADD_ON") === "ADD_ON");
}

/** Components deducted from the seller's proceeds (reported, never charged). */
export function withholdingComponents(components: TaxComponent[]): TaxComponent[] {
  return components.filter((c) => c.kind === "WITHHOLDING");
}

/** A rate as the computation layer consumes it. */
export interface ResolvedTaxRate {
  id: string;
  name: string;
  taxClassKey: string;
  taxZoneKey: string;
  components: TaxComponent[];
  validFrom: Date;
  validTo: Date | null;
}

/** What a zone match needs to know about the destination. */
export interface TaxAddress {
  /** ISO 3166-1 alpha-2. */
  countryCode?: string | null;
  /** ISO 3166-2 region/province code. */
  regionCode?: string | null;
  postcode?: string | null;
}

/** How specific a zone match was — the precedence ladder, highest wins. */
export type TaxZoneMatchLevel = "postcode" | "region" | "country" | "default";

export const ZONE_MATCH_SCORE: Readonly<Record<TaxZoneMatchLevel, number>> = {
  postcode: 3,
  region: 2,
  country: 1,
  default: 0,
};

/**
 * The summed percentage a BUYER pays, treating compounds correctly: a compound
 * component multiplies the base already grown by the ones before it, so
 * 5% + compound 9.975% is 15.474%, not 14.975%. Withholding components are
 * excluded — they never grow a price.
 */
export function effectivePercent(components: TaxComponent[]): number {
  let factor = 1;
  for (const component of orderComponents(addOnComponents(components))) {
    const rate = component.percent / 100;
    factor = component.compound ? factor * (1 + rate) : factor + rate;
  }
  return (factor - 1) * 100;
}

/** The percentage withheld from the seller's net proceeds (never compounded). */
export function withholdingPercent(components: TaxComponent[]): number {
  return withholdingComponents(components).reduce((sum, c) => sum + c.percent, 0);
}

/** Components in application order: `priority` ascending, then declaration order. */
export function orderComponents(components: TaxComponent[]): TaxComponent[] {
  return components
    .map((component, index) => ({ component, index }))
    .sort((a, b) => (a.component.priority ?? 0) - (b.component.priority ?? 0) || a.index - b.index)
    .map(({ component }) => component);
}
