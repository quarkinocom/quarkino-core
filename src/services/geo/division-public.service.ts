import type { Division, DivisionLevel } from "../../generated/prisma/client.js";
import {
  findDivisionsById,
  findVisibleCountry,
  findVisibleDivision,
  idsWithActiveChildren,
  listVisibleChildren,
  searchVisibleDivisions,
} from "../../repositories/geo/division-public.repository.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";
import { pageMeta, resolvePage } from "../../utils/pagination.js";
import { mergeRecord } from "../../i18n/translatable.js";
import { divisionTranslatable } from "../i18n/kernel.translatables.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { ancestorIdsFromPath, descendantPrefix } from "../tree/materialized-path.js";

/**
 * The place tree for a storefront's address form (docs/proposals/divisions-packs.md §5.8).
 *
 * Read-only and public. Only visible places are served: active, under active
 * ancestors (`division-public.repository.ts`). Names are in the request's
 * language, as the provinces list does (F-227): the operator's translation,
 * else the default language's, else the base name.
 */

export interface PublicAncestorDTO {
  id: string;
  level: string;
  name: string;
}

export interface PublicDivisionDTO {
  id: string;
  level: string;
  name: string;
  isoCode: string | null;
  /** Whether the form can ask one level further down from here. */
  hasChildren: boolean;
  /** Root first; the country and above included. */
  ancestors: PublicAncestorDTO[];
}

/** Localise every row and ancestor in ONE translation read, and attach `hasChildren`. */
async function present(rows: Division[], locale: string | undefined): Promise<PublicDivisionDTO[]> {
  const ancestorIds = new Set<string>();
  for (const row of rows) for (const id of ancestorIdsFromPath(row.path)) ancestorIds.add(id);
  const ancestors = await findDivisionsById([...ancestorIds]);
  const everyone = [...rows, ...ancestors];
  const [bundle, defaultLocale, withChildren] = await Promise.all([
    loadEntityTranslations(
      "division",
      everyone.map((row) => row.id),
    ),
    getDefaultLocale(),
    idsWithActiveChildren(rows.map((row) => row.id)),
  ]);
  const nameOf = (row: Division): string =>
    locale
      ? mergeRecord(
          { name: row.name },
          bundle.get(row.id) ?? {},
          divisionTranslatable.fields,
          locale,
          defaultLocale,
        ).name
      : row.name;
  const byId = new Map(ancestors.map((row) => [row.id, row]));
  return rows.map((row) => ({
    id: row.id,
    level: row.level,
    name: nameOf(row),
    isoCode: row.isoCode,
    hasChildren: withChildren.has(row.id),
    ancestors: ancestorIdsFromPath(row.path).flatMap((id) => {
      const ancestor = byId.get(id);
      return ancestor ? [{ id: ancestor.id, level: ancestor.level, name: nameOf(ancestor) }] : [];
    }),
  }));
}

async function visibleOr404(id: string): Promise<Division> {
  const division = await findVisibleDivision(id);
  if (!division) throw new NotFoundError({ messageKey: "geo.not_found" });
  return division;
}

/** One place with its ancestors, to prefill an address form from a stored `divisionId`. */
export async function getPublicDivision(
  id: string,
  locale: string | undefined,
): Promise<{ division: PublicDivisionDTO }> {
  const [division] = await present([await visibleOr404(id)], locale);
  return { division: division! };
}

/** The places one level down from a visible place, in the operator's order. */
export async function listPublicChildren(
  query: { parentId: string; page?: number; pageSize?: number },
  locale: string | undefined,
) {
  await visibleOr404(query.parentId);
  const page = resolvePage(query);
  const { rows, total } = await listVisibleChildren({
    parentId: query.parentId,
    skip: page.skip,
    take: page.take,
  });
  return { divisions: await present(rows, locale), ...pageMeta(total, page) };
}

/**
 * Search inside one country, or inside one place (`within`), for a customer
 * typing the start of their city. A scope is required: a public search over
 * the whole world's tree answers "Springfield" with every Springfield there is.
 */
export async function searchPublicDivisions(
  query: {
    q: string;
    country?: string;
    within?: string;
    level?: DivisionLevel;
    page?: number;
    pageSize?: number;
  },
  locale: string | undefined,
) {
  let scope: Division;
  if (query.within) {
    scope = await visibleOr404(query.within);
    if (query.country) {
      // Both given: the place must be inside the country, or the two scopes
      // contradict each other and one of them would be silently ignored.
      const country = await findVisibleCountry(query.country);
      if (!country || !scope.path.startsWith(descendantPrefix(country))) {
        throw new BadRequestError({ messageKey: "geo.within_outside_country" });
      }
    }
  } else if (query.country) {
    const country = await findVisibleCountry(query.country);
    if (!country) throw new NotFoundError({ messageKey: "reference.country_not_found" });
    scope = country;
  } else {
    throw new BadRequestError({ messageKey: "geo.search_scope_required" });
  }
  const page = resolvePage(query);
  const { rows, total } = await searchVisibleDivisions({
    q: query.q,
    within: descendantPrefix(scope),
    ...(query.level ? { level: query.level } : {}),
    skip: page.skip,
    take: page.take,
  });
  return { divisions: await present(rows, locale), ...pageMeta(total, page) };
}
