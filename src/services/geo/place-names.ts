import type { Division } from "../../generated/prisma/client.js";
import { DivisionLevel } from "../../generated/prisma/enums.js";
import { findDivisionsById } from "../../repositories/geo/division-public.repository.js";
import { mergeRecord } from "../../i18n/translatable.js";
import { divisionTranslatable } from "../i18n/kernel.translatables.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { ancestorIdsFromPath } from "../tree/materialized-path.js";

/**
 * What a place is called, in a reader's language: the operator's translation,
 * else the default language's, else the base name. One translation read for all
 * of `rows`; with no locale, the base names.
 */
export async function divisionNamer(
  rows: readonly Division[],
  locale: string | undefined,
): Promise<(row: Division) => string> {
  if (!locale) return (row) => row.name;
  const [bundle, defaultLocale] = await Promise.all([
    loadEntityTranslations(
      "division",
      rows.map((row) => row.id),
    ),
    getDefaultLocale(),
  ]);
  return (row) =>
    mergeRecord(
      { name: row.name },
      bundle.get(row.id) ?? {},
      divisionTranslatable.fields,
      locale,
      defaultLocale,
    ).name;
}

/** The place's own line of places that an address names: its province, and its city or else its town. */
export function provinceAndCityOf(line: readonly Division[]): {
  province: Division | null;
  city: Division | null;
} {
  const at = (level: DivisionLevel) => line.find((row) => row.level === level) ?? null;
  return {
    province: at(DivisionLevel.PROVINCE),
    city: at(DivisionLevel.CITY) ?? at(DivisionLevel.TOWN),
  };
}

/** The names of the province and the city a place lies in; null where it lies in none. */
export interface PlaceNames {
  cityName: string | null;
  provinceName: string | null;
}

export const NO_PLACE_NAMES: PlaceNames = Object.freeze({ cityName: null, provinceName: null });

/**
 * The province's and the city's names for each of these places, in the
 * reader's language. A retired place still has its names: an address keeps the
 * place it was saved with. An id with no place is absent. Two reads of the
 * tree and one of the translations, however many ids there are.
 */
export async function placeNamesOf(
  divisionIds: readonly string[],
  locale: string | undefined,
): Promise<Map<string, PlaceNames>> {
  const places = await findDivisionsById([...new Set(divisionIds)]);
  if (places.length === 0) return new Map();
  const ancestors = await findDivisionsById([
    ...new Set(places.flatMap((place) => ancestorIdsFromPath(place.path))),
  ]);
  const byId = new Map(ancestors.map((row) => [row.id, row]));
  const found = places.map((place) => {
    const above = ancestorIdsFromPath(place.path).flatMap((id) => byId.get(id) ?? []);
    return { id: place.id, ...provinceAndCityOf([...above, place]) };
  });
  const named = found
    .flatMap(({ province, city }) => [province, city])
    .filter((row) => row !== null);
  const nameOf = await divisionNamer(named, locale);
  return new Map(
    found.map(({ id, province, city }) => [
      id,
      { cityName: city && nameOf(city), provinceName: province && nameOf(province) },
    ]),
  );
}
