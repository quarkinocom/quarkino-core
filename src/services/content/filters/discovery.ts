import { filtersFor } from "./registry.js";
import { FILTER_SURFACES, PUBLIC_SURFACES, type FilterSurface } from "./types.js";
import { ADMIN_ENTRY_FILTER_PROPERTIES } from "../../../models/content/content-entry.schemas.js";
import { BadRequestError } from "../../../utils/app-error.js";

/**
 * What a list supports, so a panel or a storefront can build a filter UI it was
 * never told about (M44 T44.6d).
 *
 * ## The shape is M35 T35.3's, deliberately
 *
 * That contract answers "what are this resource's fields" as
 * `{ surface, resource, fields[] }`, each entry carrying a key, a label, a
 * value schema and a capability bag. This answers "what are this list's
 * filters" in the same envelope with the same names. Two metadata documents
 * that a panel has to consume differently, for no reason but that two people
 * wrote them, is the outcome AC4 exists to prevent.
 */

export interface FilterDescriptor {
  key: string;
  label: string;
  /** Whether an anonymous caller may use it. Present on the admin response, marking the two apart. */
  public: boolean;
  /** JSON Schema for the value, playing the same role as M35's `valueSchema`. */
  valueSchema: Record<string, unknown>;
  /** What this filter says about how it is served — an index name, or an unindexed bound. */
  index: { indexed: boolean; name?: string; maxRows?: number };
}

/** A narrowing the list applies itself, outside the registry (#1012). */
export interface ListParameterDescriptor {
  key: string;
  /** JSON Schema for the value, taken from the endpoint's own querystring. */
  valueSchema: Record<string, unknown>;
}

export interface FilterDiscovery {
  surface: FilterSurface;
  /** The content type this list is of, or the surface itself when it has no type. */
  resource: string;
  filters: FilterDescriptor[];
  /**
   * The list's OWN query parameters, when it narrows outside the registry.
   *
   * 🔴 `admin_entries` answered `{"filters":[]}` for every input, and an empty
   * array reads as "this list supports no filtering" when the truth was "this
   * surface was never enrolled" (#1012). The admin entry list does narrow — by
   * `status`, `contentTypeId`, `isTemplate` and `q` — through its own Prisma
   * query builder rather than through the registry's SQL compiler.
   *
   * Reported separately rather than as `filters`, and the separation is the
   * honest part: a registry filter carries an INDEX declaration checked at boot
   * against the indexes that exist, and these carry no such guarantee. Folding
   * them in would have meant inventing an index claim for each, which is the
   * one thing the registry's `index` field exists to prevent.
   */
  parameters?: ListParameterDescriptor[];
}

/**
 * The surfaces whose lists narrow outside the registry, and by what.
 *
 * Read from the endpoint's own querystring declaration, so the two cannot
 * drift: `listEntriesQuerySchema` spreads the same object.
 */
const NATIVE_PARAMETERS: Partial<Record<FilterSurface, Record<string, unknown>>> = {
  admin_entries: ADMIN_ENTRY_FILTER_PROPERTIES,
};

/** What this surface's own list narrows by, outside the registry. */
function nativeParametersOf(surface: FilterSurface): ListParameterDescriptor[] {
  const properties = NATIVE_PARAMETERS[surface];
  if (!properties) return [];
  return Object.entries(properties).map(([key, valueSchema]) => ({
    key,
    valueSchema: valueSchema as Record<string, unknown>,
  }));
}

/**
 * Parse a requested surface, refusing one this audience may not ask about.
 *
 * 🔴 Both refusals used to borrow `content.filter_wrong_surface`, whose sentence
 * is _"{key}" is not available on the {surface} list_ — written for a FILTER key
 * on a surface. Asked about an unknown surface it rendered `"surface" is not
 * available on the nonsense list`, naming the query PARAMETER as if it were a
 * filter and the bad value as if it were a list that exists (#962). A message
 * that is not true of the request is worse than a vague one.
 *
 * The two refusals still answer **identically**, which is the property the
 * audience check needs: a public caller asking about an admin surface must not
 * be able to tell it apart from an invented name. `allowed` is the set THIS
 * audience may ask about, so the answer discloses nothing either.
 */
export function resolveSurface(raw: unknown, opts: { admin: boolean }): FilterSurface {
  const value = typeof raw === "string" && raw ? raw : "content_list";
  const allowed = opts.admin ? [...FILTER_SURFACES] : [...PUBLIC_SURFACES];
  const refuse = () => {
    throw new BadRequestError({
      messageKey: "content.surface_unknown",
      params: { surface: value, allowed: allowed.join(", ") },
    });
  };
  if (!(FILTER_SURFACES as readonly string[]).includes(value)) refuse();
  const surface = value as FilterSurface;
  // A public caller cannot ask about the panel's surfaces at all. The filters
  // would be stripped anyway, but answering with an empty list would still tell
  // them the surface exists.
  if (!opts.admin && !PUBLIC_SURFACES.includes(surface)) refuse();
  return surface;
}

/** The discovery document for one surface, filtered by the caller's audience. */
export function describeFilters(opts: {
  surface: FilterSurface;
  contentTypeKey?: string;
  admin: boolean;
}): FilterDiscovery {
  const filters = filtersFor({
    surface: opts.surface,
    ...(opts.contentTypeKey ? { contentTypeKey: opts.contentTypeKey } : {}),
    admin: opts.admin,
  });
  // Only an admin sees them: they are the panel list's parameters, and a public
  // caller cannot reach a surface that has any.
  const parameters = opts.admin ? nativeParametersOf(opts.surface) : [];
  return {
    surface: opts.surface,
    resource: opts.contentTypeKey ?? opts.surface,
    ...(parameters.length ? { parameters } : {}),
    filters: filters.map((filter) => ({
      key: filter.key,
      label: filter.label,
      public: filter.public,
      valueSchema: filter.schema,
      index:
        filter.index.kind === "index"
          ? { indexed: true, name: filter.index.name }
          : { indexed: false, maxRows: filter.index.maxRows },
    })),
  };
}
