import {
  createExchangeRate,
  listCurrencies,
  updateCurrency as updateCurrencyRow,
  insertCurrency as insertCurrencyRow,
  upsertCurrency as upsertCurrencyRow,
  type CurrencyRequired,
  type CurrencyWriteData,
  type ExchangeRateInput,
} from "../../repositories/currency/currency.repository.js";
import { toMoneyCurrency } from "../../models/currency/currency.mappers.js";
import type { MoneyCurrency } from "../../lib/money/money.js";
import {
  bustCurrencyConfigCache,
  getCachedCurrencyConfig,
  setCachedCurrencyConfig,
  type CachedCurrencyConfig,
} from "../../lib/cache/currency-cache.js";
import { NotFoundError } from "../../utils/app-error.js";

/**
 * The currency registry (M29 T29.1): the one place code asks "what currency is
 * this?" — cached whole, invalidated on write.
 *
 * Nothing here ever falls back to a hardcoded currency. An unknown or inactive
 * code raises {@link NotFoundError} instead of quietly resolving to EUR, because
 * silently pricing in the wrong currency is worse than a failed request.
 */

/** Load (or resolve + cache) the active currencies and the default's code. */
export async function getCurrencyConfig(): Promise<CachedCurrencyConfig> {
  const cached = await getCachedCurrencyConfig();
  if (cached) return cached;

  const rows = await listCurrencies(true);
  const config: CachedCurrencyConfig = {
    currencies: rows.map(toMoneyCurrency),
    defaultCode: rows.find((r) => r.isDefault)?.code ?? null,
  };
  await setCachedCurrencyConfig(config);
  return config;
}

/** Every ACTIVE currency, in display order. */
export async function listActiveCurrencies(): Promise<MoneyCurrency[]> {
  return (await getCurrencyConfig()).currencies;
}

/**
 * One active currency by code, or null (#859).
 *
 * 🔴 The null form exists so a **validator** has something to call. `getCurrency`
 * below throws `NotFoundError`, which is right for a lookup and wrong inside a
 * function that is building a field error one line above — and five validators
 * had reached for it, because it is the obvious name and it asks for nothing.
 * `docs/api-contract-standards.md` §1 is the rule: a value NAMED in a request
 * body is refused 422 with `details.fields` naming it; 404 is for the resource
 * the path ADDRESSED.
 */
export async function findCurrency(code: string): Promise<MoneyCurrency | null> {
  const normalized = typeof code === "string" ? code.trim().toUpperCase() : "";
  return (await getCurrencyConfig()).currencies.find((c) => c.code === normalized) ?? null;
}

/**
 * One active currency by code (404 when unknown or deactivated).
 *
 * For a lookup — an endpoint whose subject IS the currency. A write resolving a
 * currency a client named in its body wants {@link findCurrency} and its own
 * `ValidationError`; see the note there.
 */
export async function getCurrency(code: string): Promise<MoneyCurrency> {
  const normalized = typeof code === "string" ? code.trim().toUpperCase() : "";
  const found = await findCurrency(normalized);
  if (!found) {
    throw new NotFoundError({ messageKey: "currency.not_found", params: { code: normalized } });
  }
  return found;
}

/** The instance default currency (404 when the instance has none configured). */
export async function getDefaultCurrency(): Promise<MoneyCurrency> {
  const config = await getCurrencyConfig();
  const found = config.defaultCode
    ? config.currencies.find((c) => c.code === config.defaultCode)
    : undefined;
  if (!found) throw new NotFoundError({ messageKey: "currency.no_default" });
  return found;
}

/** Whether a code is a currently active currency (no throw — for guards). */
export async function isActiveCurrency(code: string): Promise<boolean> {
  const normalized = typeof code === "string" ? code.trim().toUpperCase() : "";
  return (await getCurrencyConfig()).currencies.some((c) => c.code === normalized);
}

/** Create or replace a currency, then bust the cache. */
export async function saveCurrency(code: string, data: CurrencyRequired) {
  const row = await upsertCurrencyRow(code.trim().toUpperCase(), data);
  await bustCurrencyCache();
  return row;
}

/** Create a currency, refusing a code that exists (the unique violation reaches the caller), then bust the cache. */
export async function createCurrency(code: string, data: CurrencyRequired) {
  const row = await insertCurrencyRow(code.trim().toUpperCase(), data);
  await bustCurrencyCache();
  return row;
}

/** Patch a currency, then bust the cache. */
export async function editCurrency(code: string, data: CurrencyWriteData) {
  const row = await updateCurrencyRow(code.trim().toUpperCase(), data);
  await bustCurrencyCache();
  return row;
}

/** Record a rate observation (append-only; no cache to bust — rates aren't cached). */
export function recordExchangeRate(input: ExchangeRateInput) {
  return createExchangeRate({
    ...input,
    fromCode: input.fromCode.trim().toUpperCase(),
    toCode: input.toCode.trim().toUpperCase(),
  });
}

/**
 * 🔴 `convertForDisplay` used to live here, and was deleted (#980).
 *
 * It answered "what do I show when there is no rate?" with `null`, and the live
 * path — `buildPriceContext` → `convertOrKeep` — answers it with **the real
 * amount in the base currency, marked `source: "base"`**. Two documented
 * answers to one question, and the dead one is the one a reader finds first,
 * because its docblock was the only place the intent was written down.
 *
 * The live answer is the better one, so it is the one that survived. `null`
 * obliges every caller to invent a fallback, and there is exactly one sensible
 * fallback — show the price the shop actually charges — so a contract that
 * returns `null` is a contract that asks each caller to rediscover it. It also
 * could not express `compareAtMinor`, the campaign, or the display mode, all of
 * which travel with a price and none of which survive a bare `Money`.
 *
 * What it documented is kept, in `convertOrKeep` where it now applies: a
 * missing rate must never become a zero or a guess, and a converted amount
 * carries the observation it used so its age is reportable. `ResolvedPrice`
 * already carried `rateUsedAt`; as of #980 the DTOs carry it too, which is what
 * makes "how old is the rate behind this price" answerable from a response.
 *
 * Its scenarios were not deleted with it — they moved onto the live path in
 * `test/integration/currency-registry.test.ts`, because effective-dating, the
 * minor-unit difference and the unknown-currency refusal are properties of the
 * shop and not of one function.
 */

/** Drop the cached registry — call after any currency write. */
export function bustCurrencyCache(): Promise<void> {
  return bustCurrencyConfigCache();
}
