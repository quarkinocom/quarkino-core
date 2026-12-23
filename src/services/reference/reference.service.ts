import {
  findCountry,
  listCountries,
  listProvinces,
} from "../../repositories/reference/reference.repository.js";
import { NotFoundError } from "../../utils/app-error.js";
import { mergeRecord } from "../../i18n/translatable.js";
import { divisionTranslatable } from "../i18n/kernel.translatables.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";

export interface CountryDTO {
  code: string;
  name: string;
  region: string | null;
  isEu: boolean;
}

export interface ProvinceDTO {
  /** The place id: the `divisionId` an address stores, and the parent for `/reference/divisions`. */
  id: string;
  /**
   * ISO 3166-2 where the subdivision has one, and its division id where it does
   * not (M54 T54.8).
   *
   * The field is required and has always been a string, so it stays one. Every
   * row the retirement migration moved and every row the seed writes carries an
   * ISO code; the fallback fires only for a place an operator added through the
   * panel, which the flat table could not hold at all. A client using this as an
   * opaque key is unaffected either way.
   */
  code: string;
  name: string;
}

export async function getCountries(): Promise<{ countries: CountryDTO[] }> {
  const rows = await listCountries();
  return {
    countries: rows.map((c) => ({ code: c.code, name: c.name, region: c.region, isEu: c.isEu })),
  };
}

/**
 * A country's subdivisions, each named in the request's language (F-227): the
 * translation an operator wrote, else the default language's, else the base
 * name. One batched load for the whole list. Order and codes stay the base
 * name's, so a client's list does not reshuffle with the language.
 */
export async function getProvinces(
  countryCode: string,
  locale?: string,
): Promise<{ provinces: ProvinceDTO[] }> {
  const country = await findCountry(countryCode);
  if (!country) throw new NotFoundError({ messageKey: "reference.country_not_found" });
  const rows = await listProvinces(countryCode);
  const [bundle, defaultLocale] = await Promise.all([
    loadEntityTranslations(
      "division",
      rows.map((row) => row.id),
    ),
    getDefaultLocale(),
  ]);
  return {
    provinces: rows.map((row) => ({
      id: row.id,
      code: row.isoCode ?? row.id,
      name: locale
        ? mergeRecord(
            { name: row.name },
            bundle.get(row.id) ?? {},
            divisionTranslatable.fields,
            locale,
            defaultLocale,
          ).name
        : row.name,
    })),
  };
}
