import { defineListContract } from "../../utils/list-query.js";
import {
  OPEN_REASON,
  openResponse,
  openValue,
  variantSaleWindowSchema,
} from "../common.schemas.js";
import { priceSchema } from "../commerce/price.schemas.js";
/** A price as a page states it, for the lists that state one too. */
export { priceSchema };
import { assetSchema } from "../media/media.schemas.js";
import { TYPE_KEY_PATTERN } from "./type-key.js";
import { namedSchema } from "../named-schema.js";

/** A published entry's, or block's, resolved field values (#1096). */
const authoredFields = openResponse(OPEN_REASON.authoredContent);

/**
 * What the PUBLIC content list may be sorted by (M55 T55.6 AC11).
 *
 * Declared here and consumed twice — by `publicListQuerySchema` below, which
 * spreads `queryProperties` so the accepted values are DERIVED rather than
 * restated, and by the read service, which calls `resolve` for the order and
 * for the 400 an unknown value earns. That is D-5's condition: M49 shipped the
 * list contract so a sort would be declared once, and a hand-rolled `sort` on
 * the busiest public list would be the first instance of the drift it exists to
 * prevent.
 *
 * The default is COMPOSITE and reproduces the order this list has always had —
 * `sortOrder`, then `createdAt`, then `id`. Adoption changes nothing observable
 * for a client that does not ask.
 *
 * `trending` maps to a MATERIALISED column, which is the whole design: the
 * alias is a column name in the same sense every other alias here is, so
 * ordering by it costs the same indexed scan as ordering by `createdAt` and
 * `entry_visit_daily` is not in the query at all (AC3).
 */
export const publicEntryListContract = defineListContract({
  model: "Entry",
  sortable: {
    sortOrder: "sortOrder",
    createdAt: "createdAt",
    publishedAt: "publishedAt",
    trending: "trendingScore",
  },
  defaultSort: ["sortOrder", "createdAt"],
});

/**
 * Whether a request asked for the trending order — one predicate, three readers.
 *
 * The narrowing that keeps unscored entries out of the listing (AC6), the
 * tiebreak that makes the ranking stable across pages (AC1) and the block the
 * payload carries about the score's window and staleness (AC4, AC5) must all
 * agree about what "sorted by trending" means. Three independent reads of the
 * `sort` string would agree until the day one of them was changed.
 */
export function usesTrending(sort: string | undefined): boolean {
  return sort === "trending" || sort === "-trending";
}

/** The resolved, public SEO shape (M8). Always present on a published entry. */
const seoObject = {
  type: "object",
  required: [
    "metaTitle",
    "metaDescription",
    "ogImage",
    "ogImageUrl",
    "ogType",
    "canonicalPath",
    "keywords",
    "noindex",
    "twitterCard",
    "twitterHandle",
    "jsonLd",
  ],
  properties: {
    metaTitle: { type: "string" },
    metaDescription: { type: ["string", "null"] },
    ogImage: { type: ["string", "null"] },
    ogImageUrl: { type: ["string", "null"] },
    ogType: { type: ["string", "null"] },
    canonicalPath: { type: ["string", "null"] },
    keywords: { type: "array", items: { type: "string" } },
    noindex: { type: "boolean" },
    twitterCard: { type: ["string", "null"] },
    twitterHandle: { type: ["string", "null"] },
    jsonLd: { type: "array", items: openResponse(OPEN_REASON.jsonLd) },
  },
} as const;

export const singletonKeyParamsSchema = {
  type: "object",
  required: ["key"],
  properties: { key: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

export const typeSlugParamsSchema = {
  type: "object",
  required: ["typeKey", "slug"],
  properties: {
    typeKey: { type: "string", minLength: 1 },
    slug: { type: "string", minLength: 1 },
  },
  additionalProperties: false,
} as const;

/**
 * A content type key, bounded the way the write bounds it (#961).
 *
 * 🔴 It was `minLength: 1`, so any string at all reached the handlers — and
 * `GET /{typeKey}/filters` echoes the caller's own key back as `resource` in a
 * cached document without ever resolving it. An unbounded value reflected into
 * a response is worth closing on its own; the same bound also stops one route
 * answering 404 for a key that could never name a type while its sibling
 * answers 400 for it.
 *
 * The pattern is the write's: both import `TYPE_KEY_PATTERN` (`type-key.ts`),
 * so they cannot drift. They used to be two copies, and the comment here named
 * a `_meta` test keeping them in step that did not exist. When the write's copy
 * never matched the seeds, the public copy turned every seeded `_` key into a
 * 400 (#1144).
 */
export const typeKeyParamsSchema = {
  type: "object",
  required: ["typeKey"],
  properties: {
    typeKey: { type: "string", pattern: TYPE_KEY_PATTERN, maxLength: 120 },
  },
  additionalProperties: false,
} as const;

export const publicEntryQuerySchema = {
  type: "object",
  properties: { locale: { type: "string", minLength: 2, maxLength: 10 } },
  additionalProperties: false,
} as const;

export const publicListQuerySchema = {
  type: "object",
  properties: {
    ...publicEntryListContract.queryProperties,
    page: { type: "integer", minimum: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100 },
    q: {
      type: "string",
      description:
        "Full-text search over the type's entries (title, field/body text, SEO), " +
        "ranked by relevance. Matches whole words with a prefix on the last token " +
        '(as-you-type); a quoted `"exact phrase"` matches in order. Combines with ' +
        "`filter`/`terms` (all AND-ed). Scoped to `locale`.",
    },
    locale: {
      type: "string",
      minLength: 2,
      maxLength: 10,
      description: "Locale the `q` search is scoped to (default `en`). No effect without `q`.",
    },
    filter: {
      type: "string",
      description:
        "URL-encoded JSON filter over the type's fields. A predicate is " +
        '`{ "field", "op", "value" }` (op: eq|ne|in|contains|gt|gte|lt|lte; `in` takes an ' +
        'array), combined with `{ "and": [...] }` / `{ "or": [...] }` groups. ' +
        'Example: `{"and":[{"field":"category","op":"eq","value":"bags"},' +
        '{"field":"year","op":"gte","value":2020}]}`.',
    },
    terms: {
      type: "string",
      description:
        "Comma-separated term slugs to classify by (e.g. `guides,visas`). Resolved " +
        "against the taxonomies that apply to this content type. Combines with `filter`.",
    },
    termMode: {
      type: "string",
      enum: ["and", "or"],
      default: "or",
      description: "`or` (default) matches ANY listed term; `and` requires ALL of them.",
    },
    includeSubtree: {
      type: "boolean",
      default: false,
      description: "When true, each listed term also matches entries under its descendant terms.",
    },
  },
  additionalProperties: false,
} as const;

export const publicBlockSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    type: { type: "string" },
    fields: authoredFields,
  },
} as const;

/**
 * One engagement figure, counted per locale AND across the translation group
 * (M44 T44.1c).
 *
 * Both are always present and neither is called `views`. "How many read the
 * Italian version" and "how many read this piece" are different questions, and
 * a field name that answered whichever the implementation happened to pick is
 * how an editor draws the wrong conclusion from a number that is not wrong.
 */
const engagementCountObject = {
  type: "object",
  required: ["thisLocale", "translationGroup"],
  properties: {
    thisLocale: { type: "integer" },
    translationGroup: { type: "integer" },
  },
} as const;

const engagementObject = {
  type: "object",
  required: ["views", "botFilteringSince", "reactions", "favourites"],
  properties: {
    views: engagementCountObject,
    // The date the view figures changed basis, or null when they never have.
    // Beside the number it qualifies, because a discontinuity documented
    // elsewhere is a discontinuity nobody reading the chart will find.
    botFilteringSince: { type: ["string", "null"] },
    reactions: {
      type: "object",
      required: ["up", "down", "mine"],
      properties: {
        up: engagementCountObject,
        down: engagementCountObject,
        // `null` for a caller we do not recognise, `0` for one who simply has
        // not reacted. Two different answers, and a toggle needs both.
        mine: { type: ["integer", "null"] },
      },
    },
    favourites: {
      type: "object",
      required: ["thisLocale", "translationGroup", "mine"],
      properties: {
        thisLocale: { type: "integer" },
        translationGroup: { type: "integer" },
        mine: { type: ["boolean", "null"] },
      },
    },
  },
} as const;

/**
 * The season this piece is on sale in (M55 T55.8 AC5).
 *
 * `null` on a listing, where it was not resolved — a different answer from an
 * `open: false` a caller can act on, and the distinction is the reason this is
 * nullable rather than defaulting to open.
 *
 * A closed window never removes the entry from a listing or from search. That
 * is the whole feature: seasonal availability without unpublishing.
 */
/**
 * What a product varies by (M79 T79.6): each option its variants on sale use,
 * and each value at least one of them has. `available` says whether a variant
 * with that value can be bought now, and `images` are the value's own
 * photographs (#1347). Labels are in the reader's language; the values are
 * what a variant's `options` carries.
 */
const variantOptionsSchema = {
  type: "array",
  items: {
    type: "object",
    required: ["key", "label", "values"],
    properties: {
      key: { type: "string" },
      label: { type: "string" },
      values: {
        type: "array",
        items: {
          type: "object",
          required: ["value", "label", "available"],
          properties: {
            value: { type: "string" },
            label: { type: "string" },
            available: { type: "boolean" },
            // The photographs every variant with this value shows (#1347), in
            // the operator's order; empty where it has none. A storefront
            // swaps the gallery to these when the value is chosen.
            images: { type: "array", items: assetSchema },
          },
        },
      },
    },
  },
} as const;

/**
 * A product's variants on sale. `id` is what `POST /cart/lines` takes as
 * `productUnitId`; `options` is the variant's value for each option, by key.
 */
const variantsSchema = {
  type: "array",
  items: {
    type: "object",
    required: ["id", "code", "options", "price", "availability", "maxPerOrder", "saleWindow"],
    properties: {
      id: { type: "string" },
      code: { type: ["string", "null"] },
      options: openResponse(
        "a variant's option values are keyed by the option fields of its product type, which operators define at runtime",
      ),
      price: priceSchema,
      availability: { type: "string" },
      maxPerOrder: {
        type: ["integer", "null"],
        description:
          "The most one order may take of this variant; null is no cap. More is refused with 422 `cart.max_per_order`. Never a stock figure.",
      },
      saleWindow: variantSaleWindowSchema,
    },
  },
} as const;

const saleWindowObject = {
  type: ["object", "null"],
  properties: {
    open: { type: "boolean", description: "Whether this can be bought today." },
    reason: {
      type: "string",
      enum: ["not_yet", "ended"],
      description:
        "Why not, when `open` is false. `not_yet` — the season has not opened; " +
        "`ended` — it has closed. Absent when it is open.",
    },
    on: {
      type: "string",
      description:
        "`YYYY-MM-DD`, in the shop's own time zone: the day the season opens for " +
        "`not_yet`, and the last day it was on sale for `ended`.",
    },
  },
} as const;

/**
 * A published entry as the public reads it: the `PublicEntry` component
 * (#1133). Every content, catalogue and layout read returns one, and a
 * storefront renders one, so it is named rather than written out per route.
 */
export const publicEntryComponentSchema = {
  $id: "PublicEntry",
  type: "object",
  // What `buildPublicEntry` always writes, a teaser's included, null where it
  // may be null. `gated`, `priceFrom`, `pricesVary`, `saleWindow`, `options`,
  // `variants` and `maxPerOrder` are absent where they do not apply.
  required: [
    "id",
    "type",
    "slug",
    "urlEncode",
    "locale",
    "title",
    "fields",
    "blocks",
    "terms",
    "availableLocales",
    "seo",
    "publishedAt",
    "updatedAt",
    "price",
    "engagement",
  ],
  properties: {
    id: { type: "string" },
    type: { type: "string" },
    slug: { type: "string" },
    urlEncode: { type: "string" },
    locale: { type: "string" },
    title: { type: "string" },
    fields: authoredFields,
    blocks: { type: "array", items: publicBlockSchema },
    /**
     * Present ONLY on a teaser (M48 T48.2c AC3): the entitlement that would
     * unlock this entry, and nothing about its content.
     *
     * The entitlement key rather than a plan name, because several plans may
     * confer one and naming a single plan would be arbitrary — a storefront
     * resolves it against the public plan list.
     */
    gated: {
      type: "object",
      properties: { requires: { type: ["string", "null"] } },
    },
    terms: {
      type: "array",
      items: {
        type: "object",
        required: ["taxonomy", "name", "slug"],
        properties: {
          taxonomy: { type: "string" },
          name: { type: "string" },
          slug: { type: "string" },
        },
      },
    },
    availableLocales: {
      type: "array",
      items: {
        type: "object",
        required: ["locale", "slug", "urlEncode", "direction"],
        properties: {
          locale: { type: "string" },
          slug: { type: "string" },
          urlEncode: { type: "string" },
          direction: { type: "string" },
        },
      },
    },
    seo: seoObject,
    publishedAt: { type: ["string", "null"] },
    updatedAt: {
      type: "string",
      format: "date-time",
      description:
        "When the entry itself was last written: an edit, a publish, a translation saved on it. " +
        "A value it inherits from a parent entry does not move it.",
    },
    price: priceSchema,
    // As on the product's card; absent, with `pricesVary`, where `price` is null.
    priceFrom: priceSchema,
    pricesVary: {
      type: "boolean",
      description:
        "True when the variants on sale are sold at more than one price. `priceFrom` is then the " +
        "cheapest of them, and otherwise the one price there is. Both absent where nothing is priced.",
    },
    saleWindow: saleWindowObject,
    maxPerOrder: {
      type: "integer",
      description:
        "The most one order may take of a product without variants, present only when the shop set a cap; a product with variants says it on each variant.",
    },
    options: variantOptionsSchema,
    variants: variantsSchema,
    engagement: engagementObject,
  },
} as const;

/** A public entry, by reference to the `PublicEntry` component. */
export const publicEntrySchema = { $ref: "PublicEntry#" } as const;

/**
 * What a trending listing says about its own numbers (M55 T55.6 AC4, AC5).
 *
 * Present only when the caller asked for `sort=trending`, because it describes
 * that ranking and nothing else. Both figures exist for the same reason: a
 * ranking whose basis and age are invisible is one a reader has to guess about,
 * and the guess is always "this is live".
 */
const trendingMetaSchema = {
  type: "object",
  properties: {
    windowDays: {
      type: "integer",
      description: "How many closed days the score sums. A setting, not a request parameter.",
    },
    basis: {
      type: "string",
      enum: ["human", "mixed"],
      description:
        "`human` when every day in the window was counted with crawlers told apart; " +
        "`mixed` when at least one entry on this page rests on a day recorded before " +
        "classification existed, whose total therefore includes programs.",
    },
    computedAt: {
      type: ["string", "null"],
      description:
        "When the OLDEST score on this page was last recomputed — the real age of the " +
        "ranking, not of the request. Null only when the page is empty.",
    },
    maxStalenessMinutes: {
      type: "integer",
      description:
        "The bound: how long the scores may lag the reads behind them, which is the " +
        "interval between engagement sweeps. `computedAt` is what actually happened; " +
        "this is what is promised.",
    },
  },
} as const;

export const publicEntryListSchema = {
  type: "object",
  // `trending` only on a list ranked by it.
  required: ["entries", "total", "page", "pageSize"],
  properties: {
    entries: { type: "array", items: publicEntrySchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
    trending: trendingMetaSchema,
  },
} as const;

// --- reverse relations (M14 T14.2) ----------------------------------------

export const typeSlugRelationParamsSchema = {
  type: "object",
  required: ["typeKey", "slug", "relationKey"],
  properties: {
    typeKey: { type: "string", minLength: 1 },
    slug: { type: "string", minLength: 1 },
    relationKey: { type: "string", minLength: 1 },
  },
  additionalProperties: false,
} as const;

export const reverseQuerySchema = {
  type: "object",
  properties: {
    page: { type: "integer", minimum: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100 },
    locale: { type: "string", minLength: 2, maxLength: 10 },
  },
  additionalProperties: false,
} as const;

const entrySummarySchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    type: { type: "string" },
    slug: { type: "string" },
    title: { type: "string" },
  },
} as const;

export const reverseListSchema = {
  type: "object",
  properties: {
    relationKey: { type: "string" },
    entries: { type: "array", items: entrySummarySchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

// --- breadcrumb trails (M14 T14.4) ----------------------------------------

export const breadcrumbQuerySchema = {
  type: "object",
  properties: {
    via: {
      type: "string",
      description:
        "Which parent chain to climb: `<typeKey>:<slug>` for an alternate " +
        "REFERENCE ancestor, or `term:<taxonomyKey>/<slug>` for a taxonomy path. " +
        "Omit for the entry's primary-parent trail.",
    },
    locale: { type: "string", minLength: 2, maxLength: 10 },
  },
  additionalProperties: false,
} as const;

/** One step of a trail — `BreadcrumbNode` in `content-breadcrumb.service.ts`. */
export const breadcrumbNodeSchema = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["entry", "term"] },
    key: { type: "string" },
    slug: { type: "string" },
    title: { type: "string" },
  },
} as const;

export const breadcrumbSchema = {
  type: "object",
  properties: {
    trail: { type: "array", items: breadcrumbNodeSchema },
  },
} as const;

/**
 * What a list's filters look like on the wire (M44 T44.6d).
 *
 * The envelope is M35 T35.3's — `{ surface, resource, <list> }`, each entry with
 * a key, a label and a value schema — so a panel consuming field metadata and a
 * panel consuming filter metadata read the same shape.
 */
export const filterDiscoverySchema = {
  type: "object",
  required: ["surface", "resource", "filters"],
  additionalProperties: false,
  properties: {
    surface: { type: "string" },
    resource: { type: "string" },
    filters: {
      type: "array",
      items: {
        type: "object",
        required: ["key", "label", "public", "valueSchema", "index"],
        additionalProperties: false,
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          public: { type: "boolean" },
          valueSchema: openResponse(OPEN_REASON.jsonSchema),
          index: {
            type: "object",
            additionalProperties: false,
            properties: {
              indexed: { type: "boolean" },
              name: { type: "string" },
              maxRows: { type: "integer" },
            },
          },
        },
      },
    },
  },
} as const;

/**
 * The same document, for a caller who is the panel (#1012).
 *
 * 🔴 A separate schema rather than one with an optional `parameters`, and the
 * reason is this wave's own subject. `parameters` reports what a list narrows
 * by OUTSIDE the registry, and the only surface with any is `admin_entries` —
 * which a public caller cannot even ask about, because `resolveSurface` refuses
 * it. Declaring the property on the public route would have been a response
 * property that route can never emit: the shape #961 is about, introduced by
 * the repair for #1012 one route across.
 *
 * Separate from `filters` for a different reason: a registry filter carries an
 * index declaration checked at boot against the indexes that exist, and these
 * carry no such guarantee. See `discovery.ts`.
 */
export const adminFilterDiscoverySchema = {
  ...filterDiscoverySchema,
  properties: {
    ...filterDiscoverySchema.properties,
    parameters: {
      type: "array",
      items: {
        type: "object",
        required: ["key", "valueSchema"],
        additionalProperties: false,
        properties: {
          key: { type: "string" },
          valueSchema: openResponse(OPEN_REASON.jsonSchema),
        },
      },
    },
  },
} as const;

/**
 * A reading-depth claim (M66 T66.1, #427).
 *
 * `additionalProperties: false` and no `required`: a beacon may report either
 * figure, both, or — through a race with the page closing — neither. The
 * bounds here are the SCHEMA's, and the service clamps again on top of them,
 * because a schema rejects and a clamp records. A number the schema refuses
 * never reaches the service; a number inside the schema but outside the
 * declared bound is stored bounded, with `depthClamped` set, so a series knows
 * its own basis.
 */
export const depthBeaconBodySchema = {
  type: "object",
  properties: {
    dwellSeconds: { type: "number", minimum: 0, maximum: 86_400 },
    scrollDepth: { type: "number", minimum: 0, maximum: 1000 },
  },
  additionalProperties: false,
} as const;

/**
 * Related entries, with the floor stated in the response (M66 T66.3, #430).
 *
 * `supportFloor` is published rather than hidden because an empty list is the
 * ordinary answer on a young instance, and a reader of this API needs to be
 * able to tell "nothing qualifies yet" from "the feature is broken". It also
 * puts the number where somebody notices it is a constant.
 */
export const relatedEntriesSchema = {
  type: "object",
  required: ["related", "supportFloor"],
  properties: {
    related: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          slug: { type: "string" },
          urlEncode: { type: "string" },
          locale: { type: "string" },
          typeKey: { type: "string" },
        },
      },
    },
    supportFloor: {
      type: "integer",
      description:
        "How many distinct people must have saved both entries before a pair is shown at all.",
    },
  },
} as const;

// --- spec sheets, shared by the sheet and the comparison (M15, #922) --------

/**
 * A spec key's own value is polymorphic BY DESIGN — `SpecKeyType` decides
 * whether it is a string, a number, a date or a list — so it is the one field
 * here that cannot be typed, and `openValue` says so on the wire. Everything
 * around it can be, and was not: both spec surfaces described a group as an
 * open object, which left the key rows undescribed and unfiltered.
 */
export const specSheetKeySchema = {
  type: "object",
  required: ["key", "label", "type", "unit", "value"],
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    type: { type: "string" },
    unit: { type: ["string", "null"] },
    value: openValue("a spec value's type follows the key's own SpecKeyType"),
  },
} as const;

export const specSheetSchema = namedSchema("SpecSheet", {
  type: "object",
  required: ["formKey", "name", "description", "groups"],
  properties: {
    formKey: { type: ["string", "null"] },
    /**
     * The form's own name and description in the requested locale (#886).
     * Required-and-nullable rather than optional: `null` says "no form resolved
     * for this entry", which is the same case `formKey: null` reports, and a
     * key that is sometimes absent makes a client write two readers.
     */
    name: { type: ["string", "null"] },
    description: { type: ["string", "null"] },
    groups: {
      type: "array",
      items: {
        type: "object",
        required: ["name", "keys"],
        properties: {
          name: { type: "string" },
          keys: { type: "array", items: specSheetKeySchema },
        },
      },
    },
  },
} as const);

/** The comparison matrix — `SpecComparison` in `spec-compare.service.ts`. */
export const specComparisonSchema = {
  type: "object",
  required: ["formKey", "diff", "entries", "groups"],
  properties: {
    formKey: { type: ["string", "null"] },
    diff: { type: "boolean" },
    entries: {
      type: "array",
      items: {
        type: "object",
        required: ["slug", "title"],
        properties: { slug: { type: "string" }, title: { type: "string" } },
      },
    },
    groups: {
      type: "array",
      items: {
        type: "object",
        required: ["name", "keys"],
        properties: {
          name: { type: "string" },
          keys: {
            type: "array",
            items: {
              type: "object",
              required: ["key", "label", "type", "unit", "values"],
              properties: {
                key: { type: "string" },
                label: { type: "string" },
                type: { type: "string" },
                unit: { type: ["string", "null"] },
                // One cell per requested entry, in the order of `entries`.
                values: {
                  type: "array",
                  items: openValue("a spec value's type follows the key's own SpecKeyType"),
                },
                // Present only when `diff` was asked for.
                differs: { type: "boolean" },
              },
            },
          },
        },
      },
    },
  },
} as const;
