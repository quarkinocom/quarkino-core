import type { Prisma } from "../../../generated/prisma/client.js";

/**
 * What a list filter declares about itself (M44 T44.6a).
 *
 * Filtering was the last closed module in the content path: a new filter meant
 * editing `content-filter.ts` or `product-query.repository.ts`, a new content
 * type could contribute nothing, and the panel had no way to ask what a list
 * supports. This is the same `define`/`registry`/`types` shape admin-search,
 * bulk actions, widgets, features and sale rules already use — the sixth, not
 * a new idea.
 */

/** The list surfaces a filter can apply to. Adding one is a line here. */
export const FILTER_SURFACES = ["content_list", "catalog_list", "admin_entries"] as const;
export type FilterSurface = (typeof FILTER_SURFACES)[number];

/** Which surfaces are reachable without a session. Enforced at the route layer. */
export const PUBLIC_SURFACES: readonly FilterSurface[] = ["content_list", "catalog_list"];

/**
 * How a filter claims its query is served (T44.6c).
 *
 * There is no default and no third option. A filter that says nothing about
 * how it will be answered is a filter nobody has thought about, and the one
 * that turns up in production as a sequential scan over the catalogue.
 */
export type IndexSupport =
  | {
      readonly kind: "index";
      /**
       * The index this filter's predicate relies on, by NAME.
       *
       * Checked at boot against the set the schema and the migrations actually
       * declare, and checked again by a plan test against a seeded dataset. A
       * flag that cannot lie needs both: the first catches a renamed index, the
       * second catches a predicate the planner will not use the index for.
       */
      readonly name: string;
      /**
       * The values the index cannot serve, when some exist: a trigram index
       * holds nothing for a text under three characters, and reading it for one
       * reads all of it. Those values take an unindexed predicate instead, and
       * carry the same bound an unindexed filter does.
       */
      readonly shortValues?: {
        /** Whether these parameters are among them. */
        readonly isShort: (params: FilterParams) => boolean;
        /** Why the index does not serve them. */
        readonly reason: string;
        /** The largest surface they may run on, in rows. */
        readonly maxRows: number;
      };
    }
  | {
      readonly kind: "unindexed";
      /** Why no index serves it. */
      readonly reason: string;
      /**
       * The largest surface this may run on, in rows.
       *
       * An unindexed filter is not forbidden — some questions genuinely have no
       * index — but it is BOUNDED, so it degrades on a catalogue of a thousand
       * rather than on one of a million.
       */
      readonly maxRows: number;
    };

/** A filter's parameters, after validation. */
export type FilterParams = Record<string, unknown>;

/** What the request decided, handed to every `toSql`. */
export interface FilterContext {
  /** The field keys a content-type predicate may name. Empty off a content-type surface. */
  readonly fieldKeys: ReadonlySet<string>;
  /**
   * Those of `fieldKeys` whose value a product sold by variant keeps on its
   * variants rather than in its own document (M79 IDEA-79.1). Empty where the
   * surface has none.
   */
  readonly variantFieldKeys: ReadonlySet<string>;
  /**
   * The live terms the requested categories cover, each with its descendants
   * (#64). Resolved by the caller, because it is a read of the vocabularies.
   * Absent or empty matches nothing.
   */
  readonly categoryTermIds?: readonly string[];
}

export interface FilterDefinition {
  /** Stable snake_case key. It is what a caller sends and what discovery returns. */
  readonly key: string;
  /** What an operator or a storefront sees. */
  readonly label: string;
  /** The surfaces this filter may be used on. */
  readonly surfaces: readonly FilterSurface[];
  /**
   * The content types this applies to, by key, or `"*"` for any.
   *
   * A content type contributing its own filters is the point of the registry;
   * this is how a filter says which ones it belongs to.
   */
  readonly contentTypes: readonly string[] | "*";
  /**
   * May an anonymous caller use it?
   *
   * `false` means panel-only. Enforced at the route layer rather than inside
   * the filter (T44.6d), because a filter that decided its own audience would
   * be a check every new call site could forget.
   *
   * The reason this is a boundary rather than a nicety: a filter on an internal
   * field is an ORACLE. Even without returning the field, filtering by it
   * reveals its value one query at a time.
   */
  readonly public: boolean;
  /** How the query is served. Required — see {@link IndexSupport}. */
  readonly index: IndexSupport;
  /**
   * JSON Schema for this filter's parameters. Required.
   *
   * Required so the panel can build a control for a filter nobody wrote a
   * control for, and so a malformed value is refused at the boundary rather
   * than reaching a query builder.
   */
  readonly schema: Record<string, unknown>;
  /** Validate and normalise the raw value; throw to refuse. Returns the params `toSql` receives. */
  readonly parse: (raw: unknown) => FilterParams;
  /**
   * The SQL predicate. Parameterised — never string-concatenated.
   *
   * `context` carries what the REQUEST decided rather than what the filter
   * knows: the field keys this caller may name. Passed as an argument since
   * #933, because the module-level seam it replaces was invisible at the call
   * site and two callers compiled without it.
   */
  readonly toSql: (params: FilterParams, context: FilterContext) => Prisma.Sql;
  /**
   * The dimension this filter facets over, when it has one.
   *
   * Expressed HERE rather than beside the filter (T44.6b AC3), so a facet and
   * the predicate it counts for can never describe different columns.
   */
  readonly facet?: {
    /** The label the facet is returned under. */
    readonly key: string;
    /** The value expression, a fixed fragment — never user input. */
    readonly expr: Prisma.Sql;
    /**
     * The top-level key of the entry's `data` that `expr` reads, when `expr`
     * is exactly `data->>'<jsonKey>'`. It lets the counts read every dimension
     * from ONE parse of the document (#1138): each `->>` detoasts the document
     * again, and six of them per row were most of the facets' cost.
     */
    readonly jsonKey?: string;
  };
}
