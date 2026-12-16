/**
 * A metered ledger's spend, and what converting it into one currency answered
 * (M68 T68.3, #686): the shapes both ledgers group to and the alerts and the
 * provider cost report read, and the one-line rendering of what could not be
 * converted.
 *
 * In the money library rather than beside the converter, because the ledgers,
 * their alerts and the report are the kernel's and the converter was
 * commerce's, and the kernel imports no module (M76 T76.2). The converter is
 * the kernel's too since currencies and rates are (IDEA-76.4,
 * `services/currency/spend-conversion.ts`); these shapes stay where every
 * reader already finds them. Nothing here reads anything.
 */

/** One ledger's spend in one currency. Both metered ledgers group to this shape. */
export interface SpendRow {
  /**
   * Null means UNCOSTED — `costMinor` defaults to 0 and only a provider that
   * priced the send fills the currency in, so a null here is a message nobody
   * priced rather than one that cost nothing.
   */
  currencyCode: string | null;
  costMinor: number;
}

/** Spend that could not be expressed in the target currency, and why. */
export interface UnconvertibleSpend {
  currencyCode: string;
  costMinor: number;
  reason: "no_rate" | "unknown_currency";
}

export interface ConvertedSpend {
  /** The currency `convertedMinor` is expressed in. */
  currency: string;
  /** Everything that could be converted, in the target's minor units. */
  convertedMinor: number;
  /** Everything that could not, kept whole and named (#686 AC 2). */
  unconvertible: UnconvertibleSpend[];
  /** Rows carrying no currency at all — counted, never added to a total. */
  uncostedRows: number;
  /** The instant the rates were read at. Part of the answer, not an internal. */
  convertedAt: Date;
  /** Per-source-currency rate detail, for a caller that renders it in a column. */
  rateOf: ReadonlyMap<string, { rate: string; asOf: string | null }>;
}

/**
 * The unconvertible spend as one line for an alert body.
 *
 * Empty string when there is none, so a caller can drop it into a template
 * without a conditional — and, more to the point, so an alert never carries the
 * word "unconvertible" on a period where everything converted.
 */
export function describeUnconvertible(unconvertible: readonly UnconvertibleSpend[]): string {
  if (unconvertible.length === 0) return "";
  return unconvertible
    .map((entry) => `${entry.costMinor} ${entry.currencyCode}`)
    .sort()
    .join(", ");
}
