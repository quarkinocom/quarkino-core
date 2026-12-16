import type { RateObservation, RateProvider } from "./provider.js";

/**
 * The European Central Bank daily reference feed (M29 T29.5) — a public, free,
 * machine-readable rate source that needs no key and no account.
 *
 * The feed is quoted against EUR. When the instance prices in something else the
 * rates are crossed through EUR, which is exact here because both legs come from
 * the same publication. Parsing is a narrow regex over the `<Cube currency=…
 * rate=…/>` elements rather than a full XML dependency: the format is fixed and
 * a parse miss degrades to "no rate", never to a wrong rate.
 *
 * Opt-in: an instance uses it only by setting `exchange_rate_provider` to `ecb`.
 */

const FEED_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
const TIMEOUT_MS = 8000;
const CUBE_RE = /currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]+)['"]/g;

/** Parse the feed into `EUR → code` rates. Exported for the provider's tests. */
export function parseEcbFeed(xml: string): Map<string, number> {
  const rates = new Map<string, number>();
  for (const match of xml.matchAll(CUBE_RE)) {
    const code = match[1]!;
    const value = Number(match[2]);
    if (Number.isFinite(value) && value > 0) rates.set(code, value);
  }
  return rates;
}

/** Cross two EUR-quoted rates into a base→target rate, at full precision. */
function cross(perEurTarget: number, perEurBase: number): string {
  return String(perEurTarget / perEurBase);
}

export const ecbRateProvider: RateProvider = {
  key: "ecb",
  labelKey: "currency.provider_ecb",
  async fetchRates(baseCode: string, targetCodes: string[]): Promise<RateObservation[]> {
    const response = await fetch(FEED_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`ECB feed responded ${response.status}`);
    const rates = parseEcbFeed(await response.text());
    rates.set("EUR", 1);

    const perEurBase = rates.get(baseCode);
    if (!perEurBase) return [];

    const out: RateObservation[] = [];
    for (const code of targetCodes) {
      const perEurTarget = rates.get(code);
      if (!perEurTarget || code === baseCode) continue;
      out.push({ toCode: code, rate: cross(perEurTarget, perEurBase) });
    }
    return out;
  },
};
