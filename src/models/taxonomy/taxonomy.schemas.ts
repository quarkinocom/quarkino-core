/** JSON schemas for the admin taxonomy/term CRUD (T13.2–T13.4) + public reads (T13.6). */
import { labelFilterQueryProperty } from "../labels/label.schemas.js";
import { openResponse, paginationMetaProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { paginationQueryProperties } from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { pictureProperties } from "../media/media.schemas.js";
import { namedSchema } from "../named-schema.js";

/** What the taxonomies list can be sorted and bounded by (#544 T544.4). */
export const taxonomyListContract = defineListContract({
  model: "Taxonomy",
  sortable: { createdAt: "createdAt", key: "key" },
  defaultSort: "createdAt",
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "name"],
});

export const taxonomyListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...taxonomyListContract.queryProperties,
    label: labelFilterQueryProperty,
    hierarchical: {
      type: "boolean",
      description: "`true`: only trees. `false`: only flat vocabularies, as tags are.",
    },
    ...paginationQueryProperties,
  },
} as const;

/** What the list of terms across the vocabularies can be sorted, searched and bounded by (#222). */
export const termListContract = defineListContract({
  model: "Term",
  sortable: { name: "name", createdAt: "createdAt" },
  defaultSort: "name",
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["name", "slug"],
});

export const termListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...termListContract.queryProperties,
    taxonomyId: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description: "Only the terms of this vocabulary.",
    },
    isActive: {
      type: "boolean",
      description:
        "`true`: only terms in use, in a vocabulary in use: the ones a collection accepts. " +
        "`false`: the rest.",
    },
    ...paginationQueryProperties,
  },
} as const;

/** One term with the vocabulary it is in, in a list that spans them. */
const termRowSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "name", "displayName", "slug", "parentId", "depth", "isActive", "taxonomy"],
  properties: {
    id: { type: "string" },
    name: {
      type: "string",
      description: "As it was written. `q` searches this and the slug.",
    },
    displayName: { type: "string", description: "The name in the request's language." },
    slug: { type: "string" },
    parentId: { type: ["string", "null"] },
    depth: { type: "integer" },
    isActive: { type: "boolean" },
    taxonomy: {
      type: "object",
      additionalProperties: false,
      description: "The vocabulary it belongs to: two terms of one name are told apart by it.",
      required: ["id", "key", "name", "isActive"],
      properties: {
        id: { type: "string" },
        key: { type: "string" },
        name: { type: "string" },
        isActive: { type: "boolean" },
      },
    },
  },
} as const;

export const termListResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["terms", "total", "page", "pageSize"],
  properties: {
    terms: {
      type: "array",
      items: termRowSchema,
    },
    ...paginationMetaProperties,
  },
} as const;

/** `GET /admin/entries/{id}/terms`: what the PUT beside it replaces. */
export const entryTermsResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["termIds", "terms", "hasWithheld"],
  properties: {
    termIds: {
      type: "array",
      items: { type: "string" },
      description: "The ids of `terms`, as `PUT` takes them.",
    },
    terms: { type: "array", items: termRowSchema },
    hasWithheld: {
      type: "boolean",
      description:
        "True when the entry has terms of a vocabulary whose field the caller may not read: they " +
        "are left out here, and a `PUT` of this list would remove them.",
    },
  },
} as const;

const KEY_PATTERN = "^[a-z0-9]+(?:[_-][a-z0-9]+)*$"; // taxonomy key: allows _ and -
const SLUG_PATTERN = "^[a-z0-9]+(?:-[a-z0-9]+)*$"; // term slug: - only

export const idParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;

export const termParamsSchema = {
  type: "object",
  required: ["id", "termId"],
  properties: { id: { type: "string" }, termId: { type: "string" } },
  additionalProperties: false,
} as const;

// --- response shapes -------------------------------------------------------

const taxonomySummarySchema = namedSchema("Taxonomy", {
  type: "object",
  required: ["id", "key", "name", "hierarchical", "contentTypeKeys", "isActive", "pathPattern"],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    description: { type: ["string", "null"] },
    hierarchical: { type: "boolean" },
    contentTypeKeys: { type: "array", items: { type: "string" } },
    isActive: { type: "boolean" },
    pathPattern: {
      type: ["string", "null"],
      description:
        "Where this vocabulary's term pages live, over the instance's `term_path_pattern`; null keeps the instance's.",
    },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

/** A term's free metadata (#1096): an operator attaches it, a storefront reads it back. */
const termMetadataSchema = openResponse(
  "a term's metadata is operator-defined per taxonomy, for the storefront that renders it",
);

/**
 * A term and, recursively, its children — a shared component (#1096).
 *
 * 🔴 The first level was typed and every nested `children` passed through
 * open. Terms nest six levels deep (`MAX_TERM_DEPTH`), so five of them were
 * filtered by nothing. The recursion is a `$ref` to the component itself,
 * registered as content's shared schema; a depth-bounded copy would have
 * repeated the node six times per operation and outrun the depth every
 * conformance walk stops at.
 */
export const termNodeSchema = {
  $id: "TermNode",
  type: "object",
  required: ["id", "name", "slug", "depth", "isActive", "sortOrder", "children"],
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    slug: { type: "string" },
    description: { type: ["string", "null"] },
    iconSlug: { type: ["string", "null"] },
    imageAssetId: { type: ["string", "null"] },
    specFormId: { type: ["string", "null"] },
    metadata: termMetadataSchema,
    depth: { type: "integer" },
    sortOrder: { type: "integer" },
    isActive: { type: "boolean" },
    children: { type: "array", items: { $ref: "TermNode#" } },
  },
} as const;

const termNodeRef = { $ref: "TermNode#" } as const;

const taxonomyDetailSchema = {
  type: "object",
  required: ["id", "key", "name", "terms"],
  properties: {
    ...taxonomySummarySchema.properties,
    terms: { type: "array", items: termNodeRef },
  },
} as const;

export const taxonomyListResponseSchema = {
  type: "object",
  required: ["taxonomies", "total", "page", "pageSize"],
  properties: {
    taxonomies: { type: "array", items: taxonomySummarySchema },
    ...paginationMetaProperties,
  },
} as const;

export const taxonomyResponseSchema = {
  type: "object",
  properties: { taxonomy: taxonomySummarySchema },
} as const;

export const taxonomyDetailResponseSchema = {
  type: "object",
  properties: { taxonomy: taxonomyDetailSchema },
} as const;

export const termResponseSchema = {
  type: "object",
  properties: { term: termNodeRef },
} as const;

// --- taxonomy bodies -------------------------------------------------------

/** The vocabulary's own term-page pattern; its rule is the setting's, checked by the service. */
const taxonomyPathPatternBody = {
  type: ["string", "null"],
  maxLength: 200,
  description:
    "Where this vocabulary's term pages live, e.g. `/brand/{slug}`: starts with `/`, holds `{slug}`, and may hold `{key}`. Null keeps the instance's `term_path_pattern`. Changing it leaves one redirect rule for the whole pattern, so every old address keeps answering; `redirectOldAddresses: false` beside it leaves none (#304).",
} as const;

export const createTaxonomyBodySchema = {
  type: "object",
  required: ["key", "name"],
  properties: {
    key: { type: "string", pattern: KEY_PATTERN, minLength: 1, maxLength: 80 },
    name: { type: "string", minLength: 1, maxLength: 160 },
    description: { type: ["string", "null"], maxLength: 500 },
    hierarchical: { type: "boolean", default: true },
    contentTypeKeys: { type: "array", items: { type: "string" }, default: [] },
    isActive: { type: "boolean", default: true },
    pathPattern: taxonomyPathPatternBody,
  },
  additionalProperties: false,
} as const;

// key is immutable after creation (public URLs + TAXONOMY-field config reference it).
export const updateTaxonomyBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 160 },
    description: { type: ["string", "null"], maxLength: 500 },
    hierarchical: { type: "boolean" },
    contentTypeKeys: { type: "array", items: { type: "string" } },
    isActive: { type: "boolean" },
    pathPattern: taxonomyPathPatternBody,
    redirectOldAddresses: {
      type: "boolean",
      description:
        "Read only when `pathPattern` changes. Left out or true: one redirect rule " +
        "(`GET /admin/links/redirects?matchKind=address`) sends every old address of the " +
        "vocabulary's terms to its present one. False: the old addresses stop working.",
    },
  },
  additionalProperties: false,
} as const;

// --- term bodies -----------------------------------------------------------

const metadataSchema = { type: "object", additionalProperties: true } as const;

export const createTermBodySchema = {
  type: "object",
  required: ["name", "slug"],
  properties: {
    parentId: { type: ["string", "null"] },
    name: { type: "string", minLength: 1, maxLength: 160 },
    slug: { type: "string", pattern: SLUG_PATTERN, minLength: 1, maxLength: 160 },
    description: { type: ["string", "null"], maxLength: 1000 },
    iconSlug: { type: ["string", "null"], maxLength: 120 },
    imageAssetId: { type: ["string", "null"] },
    specFormId: { type: ["string", "null"] },
    metadata: metadataSchema,
    isActive: { type: "boolean", default: true },
  },
  additionalProperties: false,
} as const;

export const updateTermBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    parentId: { type: ["string", "null"] },
    name: { type: "string", minLength: 1, maxLength: 160 },
    slug: { type: "string", pattern: SLUG_PATTERN, minLength: 1, maxLength: 160 },
    description: { type: ["string", "null"], maxLength: 1000 },
    iconSlug: { type: ["string", "null"], maxLength: 120 },
    imageAssetId: { type: ["string", "null"] },
    specFormId: { type: ["string", "null"] },
    metadata: metadataSchema,
    isActive: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

export const reorderTermsBodySchema = {
  type: "object",
  required: ["orderedTermIds"],
  properties: {
    parentId: { type: ["string", "null"] },
    orderedTermIds: {
      type: "array",
      minItems: 1,
      maxItems: 1000,
      items: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
  additionalProperties: false,
} as const;

// --- public read -----------------------------------------------------------

export const taxonomyKeyParamsSchema = {
  type: "object",
  required: ["key"],
  properties: { key: { type: "string" } },
  additionalProperties: false,
} as const;

export const termPathParamsSchema = {
  type: "object",
  required: ["key", "slug"],
  properties: { key: { type: "string" }, slug: { type: "string" } },
  additionalProperties: false,
} as const;

export const termPageQuerySchema = {
  type: "object",
  properties: {
    includeSubtree: { type: "boolean", default: false },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;

/** The PUBLIC term tree — the same recursion, as its own component (#1096). */
export const publicTermNodeSchema = {
  $id: "PublicTermNode",
  type: "object",
  required: ["name", "slug", "children"],
  properties: {
    name: { type: "string" },
    slug: { type: "string" },
    description: { type: ["string", "null"] },
    icon: {
      type: ["object", "null"],
      properties: { slug: { type: "string" }, url: { type: "string" }, ...pictureProperties },
    },
    metadata: termMetadataSchema,
    count: { type: "integer" },
    children: { type: "array", items: { $ref: "PublicTermNode#" } },
  },
} as const;

const publicTermNodeRef = { $ref: "PublicTermNode#" } as const;

/**
 * A taxonomy's active term TREE, not a list (#531).
 *
 * Deliberately unpaginated: the terms are nested parent→child with facet counts
 * and the whole structure is cached as one blob for the CDN. Slicing it would
 * return orphaned children whose parents fell on another page, which is not a
 * tree — a caller that wants a flat, paginated view of terms uses the admin
 * taxonomy detail endpoint.
 */
export const publicTaxonomyResponseSchema = {
  type: "object",
  required: ["key", "name", "terms"],
  properties: {
    key: { type: "string" },
    name: { type: "string" },
    hierarchical: { type: "boolean" },
    terms: { type: "array", items: publicTermNodeRef },
  },
} as const;

export const publicTermPageResponseSchema = {
  type: "object",
  required: ["term", "breadcrumb", "children", "entries"],
  properties: {
    taxonomyKey: { type: "string" },
    term: publicTermNodeRef,
    breadcrumb: {
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string" }, slug: { type: "string" } },
      },
    },
    children: { type: "array", items: publicTermNodeRef },
    // `findPublishedEntrySummaries` — four columns, declared (#1096). It was an
    // open object on a PUBLIC read, one `select` away from publishing a draft's
    // fields.
    entries: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "type", "slug", "title"],
        additionalProperties: false,
        properties: {
          id: { type: "string" },
          type: { type: "string", description: "The entry's content type key." },
          slug: { type: "string" },
          title: { type: "string" },
        },
      },
    },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;
