import { Prisma } from "../../../generated/prisma/client.js";
import { composedMap } from "../../../modules/composed.js";
import { BadRequestError } from "../../../utils/app-error.js";
import { appliesToContentType, appliesToSurface } from "./define.js";
import { catalogFilters } from "./catalog.filters.js";
import { contentFilters } from "./content.filters.js";
import { PUBLIC_SURFACES, type FilterDefinition, type FilterSurface } from "./types.js";

/**
 * The list-filter registry (M44 T44.6a).
 *
 * Each group contributes its filters by explicit import — deterministic, no
 * filesystem scan — exactly as admin-search, bulk actions, widgets, features
 * and sale rules do. Adding a filter is a declaration plus one import.
 *
 * ## Composition semantics, written down rather than discovered
 *
 * Two rules, and both are here rather than in whichever module happened to
 * apply them:
 *
 *   1. **Different filters are ANDed.** `?brand=x&color=y` means both. This is
 *      what every list in the product already did and what a shopper expects
 *      from two facets.
 *   2. **The same filter twice is the LAST value.** A query string can repeat a
 *      key, and the alternatives are worse: ORing would make `?brand=a&brand=b`
 *      quietly widen a search somebody meant to narrow, and refusing it would
 *      break a client that appends rather than replaces. Last-wins is what a
 *      form does, and it is the one behaviour a caller can predict without
 *      reading this file.
 *
 * The ambiguous combinations are the specification, so they are asserted:
 * `price_min` above `price_max` yields nothing rather than everything, and
 * `on_sale=false` is the absence of a constraint rather than "not on sale" —
 * because a facet that is off is a facet nobody applied.
 */

/**
 * Every filter the core has, and what answers where nothing was composed. Which
 * ones an instance offers is its modules' (M72 T72.3): content's own, and the
 * catalogue's, which commerce contributes.
 */
export const ALL_FILTERS: readonly FilterDefinition[] = [...contentFilters, ...catalogFilters];

function buildRegistry(filters: readonly FilterDefinition[]): Map<string, FilterDefinition> {
  const map = new Map<string, FilterDefinition>();
  for (const filter of filters) {
    if (map.has(filter.key)) {
      throw new Error(
        `Duplicate filter key: "${filter.key}". Two filters answering to one key means one of ` +
          "them silently never runs.",
      );
    }
    map.set(filter.key, filter);
  }
  return map;
}

const REGISTRY = composedMap("contentFilters", ALL_FILTERS, buildRegistry);

/** Every declared filter. */
export function allFilters(): FilterDefinition[] {
  return [...REGISTRY.values()];
}

export function getFilter(key: string): FilterDefinition | undefined {
  return REGISTRY.get(key);
}

/**
 * Which filters are in play — the question DISCOVERY asks.
 *
 * No field vocabulary here: listing what a surface offers does not compile a
 * predicate, so it has nothing to check keys against.
 */
export interface FilterScope {
  surface: FilterSurface;
  /** The content type being listed, when the surface has one. */
  contentTypeKey?: string;
  /** Whether the caller is the panel. A public caller never reaches a non-public filter. */
  admin?: boolean;
}

/**
 * Who is compiling, and over what (#933).
 *
 * 🔴 A discriminated union rather than one object with an optional field, and
 * that is the whole repair. A content-type surface MUST supply the field keys
 * its predicates may name; a surface without a content type has no such
 * vocabulary and must not pretend to.
 *
 * What it replaces: a module-level seam (`withAllowedFilterFields`) that set a
 * variable in `content.filters.ts` and restored it in a `finally`. It was
 * invisible at the call site, and two callers missed it — `saveSearch` and
 * `resolveSavedSearch` both compiled outside the wrapper, so the allow-list was
 * the EMPTY SET and every field predicate was refused with `Unknown filter
 * field`, for fields the type genuinely declares and the public list filters on
 * happily. A saved search could not hold a search.
 *
 * An empty allow-list is the worst possible default for a seam like this: it
 * refuses everything, so it reads as conservative and safe while being
 * completely broken. A missing REQUIRED argument does not read as anything — it
 * does not compile, which is how the repair found all four call sites rather
 * than the two the issue named.
 */
export type FilterAudience =
  | {
      surface: FilterSurface;
      contentTypeKey: string;
      /**
       * The field keys a `fields` predicate may name — `allowedFilterFieldKeys`
       * for this type. Required, so no third caller can compile without it.
       */
      fieldKeys: ReadonlySet<string>;
      /** Those of `fieldKeys` that are variant options; none where it is left out. */
      variantFieldKeys?: ReadonlySet<string>;
      /** The live terms the requested categories cover (#64); none where it is left out. */
      categoryTermIds?: readonly string[];
      admin?: boolean;
    }
  | {
      surface: FilterSurface;
      contentTypeKey?: undefined;
      fieldKeys?: undefined;
      variantFieldKeys?: undefined;
      categoryTermIds?: undefined;
      admin?: boolean;
    };

/** The filters usable on a surface by this audience — what discovery returns. */
export function filtersFor(audience: FilterScope): FilterDefinition[] {
  return allFilters().filter((filter) => {
    if (!appliesToSurface(filter, audience.surface)) return false;
    if (audience.contentTypeKey && !appliesToContentType(filter, audience.contentTypeKey)) {
      return false;
    }
    return audience.admin ? true : filter.public;
  });
}

/**
 * Compile a set of requested filters into one predicate.
 *
 * The refusals are the point. A filter that does not exist, does not apply to
 * this surface or this content type, or is not public to a public caller is a
 * 400 — never silently ignored. Ignoring an unknown filter is how a caller
 * believes they narrowed a list that they did not, which on an admin-only
 * filter used publicly would mean serving the unfiltered set.
 */
export function compileFilters(
  requested: Readonly<Record<string, unknown>>,
  audience: FilterAudience,
): Prisma.Sql | null {
  const clauses: Prisma.Sql[] = [];

  for (const [key, raw] of Object.entries(requested)) {
    if (raw === undefined || raw === null || raw === "") continue;

    const filter = REGISTRY.get(key);
    if (!filter) {
      throw new BadRequestError({ messageKey: "content.filter_unknown", params: { key } });
    }
    if (!appliesToSurface(filter, audience.surface)) {
      throw new BadRequestError({
        messageKey: "content.filter_wrong_surface",
        params: { key, surface: audience.surface },
      });
    }
    if (audience.contentTypeKey && !appliesToContentType(filter, audience.contentTypeKey)) {
      throw new BadRequestError({
        messageKey: "content.filter_wrong_content_type",
        params: { key, type: audience.contentTypeKey },
      });
    }
    // The data-exposure boundary (T44.6d AC1). Enforced HERE, at the one place
    // every surface compiles through, rather than at each route — a check every
    // new call site has to remember is a check that will eventually be
    // forgotten on the one route that mattered.
    if (!audience.admin && !filter.public) {
      throw new BadRequestError({ messageKey: "content.filter_not_public", params: { key } });
    }

    // The audience travels to `toSql`, so a filter that needs to know what
    // this request may name reads it from its ARGUMENTS. The alternative —
    // module state set by a wrapper — is what #933 was.
    const sql = filter.toSql(filter.parse(raw), {
      fieldKeys: audience.fieldKeys ?? new Set(),
      variantFieldKeys: audience.variantFieldKeys ?? new Set(),
      categoryTermIds: audience.categoryTermIds ?? [],
    });
    clauses.push(Prisma.sql`(${sql})`);
  }

  if (clauses.length === 0) return null;
  // Rule 1: different filters are ANDed.
  return Prisma.join(clauses, " AND ");
}

/**
 * Refuse an unindexed filter on a surface too large for it (T44.6c AC3).
 *
 * An unindexed filter is allowed — some questions genuinely have no index — but
 * it is BOUNDED, so it degrades on a catalogue of fifty thousand rather than on
 * one of five million. The bound is checked against an ESTIMATE
 * (`pg_class.reltuples`), never a `COUNT(*)`: a guard that ran a full count on
 * every filtered request would cost more than the filter it is protecting
 * against.
 *
 * The refusal is a keyed 400 naming the filter, so a client is told which one
 * to drop rather than being handed a slow list or a timeout.
 */
export function assertWithinBounds(
  requested: Readonly<Record<string, unknown>>,
  estimatedRows: number,
): void {
  for (const [key, raw] of Object.entries(requested)) {
    if (raw === undefined || raw === null || raw === "") continue;
    const filter = REGISTRY.get(key);
    if (!filter) continue;
    // An indexed filter is bounded only for the values its index cannot serve.
    const maxRows =
      filter.index.kind === "unindexed"
        ? filter.index.maxRows
        : filter.index.shortValues?.isShort(filter.parse(raw))
          ? filter.index.shortValues.maxRows
          : undefined;
    if (maxRows !== undefined && estimatedRows > maxRows) {
      throw new BadRequestError({
        messageKey: "content.filter_surface_too_large",
        params: { key, max: maxRows },
      });
    }
  }
}

/** The facet dimensions declared by the filters this audience may use. */
export function facetsFor(
  audience: FilterScope,
): { key: string; expr: Prisma.Sql; jsonKey?: string }[] {
  return filtersFor(audience).flatMap((filter) => (filter.facet ? [filter.facet] : []));
}

/** Whether a surface is reachable without a session. */
export function isPublicSurface(surface: FilterSurface): boolean {
  return PUBLIC_SURFACES.includes(surface);
}

/** Test seam — run the guards over arbitrary filters to prove they refuse them. */
export { buildRegistry as buildFilterRegistryForTests };
