import type { Currency } from "../../generated/prisma/client.js";
import { listCurrencies } from "../../repositories/currency/currency.repository.js";
import {
  toCurrencyAdminDTO,
  type CurrencyAdminDTO,
} from "../../models/currency/currency.mappers.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { resolveField } from "../../i18n/translatable.js";

/**
 * A currency's name in the reader's language, and the public projection
 * `/config` lists (M29 T29.5). The kernel's since M76 T76.2 (IDEA-76.4), with
 * the currencies: `/config` answers with them whether or not commerce runs.
 */

/** Localize currency names through the M28 mapping store, in one batched load. */
export async function localizeCurrencies(
  rows: readonly Currency[],
  locale: string,
): Promise<CurrencyAdminDTO[]> {
  const [bundle, defaultLocale] = await Promise.all([
    loadEntityTranslations(
      "currency",
      rows.map((r) => r.code),
    ),
    getDefaultLocale(),
  ]);
  return rows.map((row) =>
    toCurrencyAdminDTO(
      row,
      resolveField(row.name, bundle.get(row.code) ?? {}, "name", locale, defaultLocale),
    ),
  );
}

/** The public money projection for `/config` (never internals). */
export async function getPublicCurrencies(locale = "en") {
  const rows = await listCurrencies(true);
  const dtos = await localizeCurrencies(rows, locale);
  return dtos.map(({ code, name, symbol, minorUnit, symbolPosition }) => ({
    code,
    name,
    symbol,
    minorUnit,
    symbolPosition,
  }));
}
