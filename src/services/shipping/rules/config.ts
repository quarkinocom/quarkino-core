/**
 * Defensive readers for the untyped `rule.config` JSON (M29 T29.21), the same
 * shape the coupon rules use. Each returns null when the value is missing or of
 * the wrong type, so a handler can fall back or reject cleanly.
 */

export function readInt(config: Record<string, unknown>, key: string): number | null {
  const v = config[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function readString(config: Record<string, unknown>, key: string): string | null {
  const v = config[key];
  return typeof v === "string" && v.length > 0 ? v : null;
}

export function readStringArray(config: Record<string, unknown>, key: string): string[] | null {
  const v = config[key];
  if (!Array.isArray(v) || v.length === 0) return null;
  return v.every((x) => typeof x === "string") ? v : null;
}

/** A tier `{ upToMinor?, upToGrams?, amountMinor }`, read from an array. */
export interface Tier {
  /** Inclusive upper bound; absent = the open-ended top band. */
  upTo: number | null;
  amountMinor: number;
  currency: string | null;
  /** The currency of `upTo` where the bound is an amount (#172); null is the order's. */
  upToCurrency: string | null;
}

export function readTiers(
  config: Record<string, unknown>,
  boundKey: string,
  boundCurrencyKey?: string,
): Tier[] | null {
  const raw = config.tiers;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const tiers: Tier[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) return null;
    const row = item as Record<string, unknown>;
    const amount = row.amountMinor;
    if (typeof amount !== "number" || !Number.isFinite(amount)) return null;
    const bound = row[boundKey];
    tiers.push({
      upTo: typeof bound === "number" && Number.isFinite(bound) ? bound : null,
      amountMinor: amount,
      currency: typeof row.currency === "string" ? row.currency : null,
      upToCurrency: boundCurrencyKey ? readString(row, boundCurrencyKey) : null,
    });
  }
  return tiers;
}
