import { resolveSettingValue } from "../../settings/setting-resolution.js";
import {
  findLatestExchangeRate,
  listCurrencies,
} from "../../../repositories/currency/currency.repository.js";
import { recordExchangeRate } from "../currency.service.js";
import { logger } from "../../../lib/logger.js";
import { ecbRateProvider } from "./ecb.provider.js";
import { manualRateProvider, type RateProvider } from "./provider.js";

/**
 * Keeping display rates fresh (M29 T29.5).
 *
 * The provider is a setting, defaulting to `manual` — an instance never depends
 * on a third party to be able to price, and turning on an automatic source is a
 * deliberate act. A refresh only ever APPENDS observations, so a manual rate an
 * admin typed stays in the history and a provider outage leaves the last known
 * rates in force rather than blanking them.
 *
 * The staleness check is the honest counterpart: rather than silently showing a
 * month-old conversion, it lets the ops layer (T29.18) say so and the storefront
 * suppress the number.
 */

export const RATE_PROVIDER_KEY = "exchange_rate_provider";
export const RATE_MAX_AGE_DAYS_KEY = "exchange_rate_max_age_days";
export const DEFAULT_RATE_MAX_AGE_DAYS = 7;

const PROVIDERS: RateProvider[] = [manualRateProvider, ecbRateProvider];

export function listRateProviders(): RateProvider[] {
  return [...PROVIDERS];
}

/** The configured provider — unknown or unset falls back to `manual`. */
export async function getRateProvider(): Promise<RateProvider> {
  const row = await resolveSettingValue(RATE_PROVIDER_KEY);
  const key = typeof row === "string" ? row : manualRateProvider.key;
  return PROVIDERS.find((p) => p.key === key) ?? manualRateProvider;
}

export interface RateRefreshResult {
  provider: string;
  written: number;
  /** Set when the provider failed; the previous rates remain in force. */
  error?: string;
}

/**
 * Fetch and append rates from the configured provider, for every active
 * currency pair the instance actually needs (default currency → the others).
 */
export async function refreshExchangeRates(now = new Date()): Promise<RateRefreshResult> {
  const provider = await getRateProvider();
  if (provider.key === manualRateProvider.key) return { provider: provider.key, written: 0 };

  const currencies = await listCurrencies(true);
  const base = currencies.find((c) => c.isDefault);
  if (!base) return { provider: provider.key, written: 0 };
  const targets = currencies.filter((c) => c.code !== base.code).map((c) => c.code);
  if (targets.length === 0) return { provider: provider.key, written: 0 };

  let observations;
  try {
    observations = await provider.fetchRates(base.code, targets);
  } catch (err) {
    // A provider failure must never break pricing: log, keep the old rates, and
    // let the staleness check surface it if it persists.
    const message = err instanceof Error ? err.message : "rate provider failed";
    logger.warn({ provider: provider.key, error: message }, "exchange-rate refresh failed");
    return { provider: provider.key, written: 0, error: message };
  }

  let written = 0;
  for (const observation of observations) {
    await recordExchangeRate({
      fromCode: base.code,
      toCode: observation.toCode,
      rate: observation.rate,
      effectiveAt: now,
      source: provider.key,
    });
    written += 1;
  }
  return { provider: provider.key, written };
}

export interface StaleRatePair {
  fromCode: string;
  toCode: string;
  /** The newest observation's timestamp, or null when the pair has none at all. */
  newestAt: Date | null;
}

/**
 * How old a rate may be before it is stale, from the one declared setting,
 * `exchange_rate_max_age_days` (F-216). The ops alert and this check read it
 * here; the alert used to read a key no setting declares, so the value the
 * panel offers moved nothing.
 */
export async function rateMaxAgeDays(): Promise<number> {
  const configured = await resolveSettingValue(RATE_MAX_AGE_DAYS_KEY);
  return typeof configured === "number" && configured > 0 ? configured : DEFAULT_RATE_MAX_AGE_DAYS;
}

/**
 * Which active pairs have no rate newer than `maxAgeDays` — the input to the
 * ops alert and to suppressing a misleading storefront conversion.
 */
export async function findStaleRatePairs(
  maxAgeDays?: number,
  now = new Date(),
): Promise<StaleRatePair[]> {
  const days = maxAgeDays ?? (await rateMaxAgeDays());
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

  const currencies = await listCurrencies(true);
  const base = currencies.find((c) => c.isDefault);
  if (!base) return [];

  const stale: StaleRatePair[] = [];
  for (const currency of currencies) {
    if (currency.code === base.code) continue;
    const latest = await findLatestExchangeRate(base.code, currency.code, now);
    if (!latest || latest.effectiveAt < cutoff) {
      stale.push({
        fromCode: base.code,
        toCode: currency.code,
        newestAt: latest?.effectiveAt ?? null,
      });
    }
  }
  return stale;
}
