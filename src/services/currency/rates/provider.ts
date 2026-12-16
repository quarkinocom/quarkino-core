/**
 * The exchange-rate provider port (M29 T29.5). A provider's only job is to
 * answer "what is 1 unit of `base` worth in each of these currencies right
 * now?"; everything else — which pairs to ask for, how to store them, when to
 * run — belongs to the refresh service.
 *
 * Rates are always **appended**, never applied in place, so a provider can never
 * rewrite what an old order was converted at. A provider that fails simply
 * writes nothing: the previous observations stay in force and the staleness
 * check (T29.18) is what surfaces the problem, rather than a silent wrong number.
 */

export interface RateObservation {
  toCode: string;
  /** Units of `toCode` per 1 unit of the base, as an exact decimal string. */
  rate: string;
}

export interface RateProvider {
  /** Stable key, stored as the rate row's `source`. */
  key: string;
  labelKey: string;
  /** Resolve rates for the requested targets; unknown targets are simply omitted. */
  fetchRates(baseCode: string, targetCodes: string[]): Promise<RateObservation[]>;
}

/**
 * The default: rates are entered by an admin. Chosen deliberately as the
 * fallback — the same stance the client took on shipping rates — so an instance
 * never depends on a third party to be able to price.
 */
export const manualRateProvider: RateProvider = {
  key: "manual",
  labelKey: "currency.provider_manual",
  fetchRates: () => Promise.resolve([]),
};
