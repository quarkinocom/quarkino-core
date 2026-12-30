import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { defineListContract } from "../../utils/list-query.js";
import { DIVISION_LEVELS } from "../../services/geo/division-validation.js";
import { namedSchema } from "../named-schema.js";

/**
 * The admin division surface's request and response shapes (M54 T54.4).
 *
 * ## What a caller may send, and the two fields that are missing on purpose
 *
 * `path` and `depth` are DERIVED and appear in no request body. With
 * `additionalProperties: false` that is not a convention a reviewer has to
 * notice — a body carrying `path` is a 400 before any handler runs. An endpoint
 * that accepted one would let a caller name ancestors the row does not have, and
 * every subtree read downstream would believe it (AC 6, AC 8).
 *
 * `sortOrder` is absent from create and update for the same reason: ordering is
 * the system's job and it is set by the reorder endpoint, per sibling set. A
 * create that took a `sortOrder` would let one caller renumber a set another was
 * reading.
 */

/** Sorting and bounding a division list (#544's contract). */
export const divisionListContract = defineListContract({
  model: "Division",
  sortable: { name: "name", createdAt: "createdAt", sortOrder: "sortOrder", depth: "depth" },
  // The order a panel wants when it opens a sibling set: what the operator
  // arranged, then a stable name. `id` is appended as the tiebreaker.
  defaultSort: ["sortOrder", "name"],
  dateRanges: ["createdAt", "updatedAt"],
  // T62.3 (#405): this is an operator's grid on an instance whose panel may be
  // Persian, which is the exact shape #405 was raised for — `createdFrom=1405-01-01`
  // bounded by Gregorian days answers a question nobody asked. Wired here rather
  // than added to that milestone's debt map because these endpoints are new in
  // this MR: unwired now means adding a query parameter to a live contract later.
  calendarAwareDates: [...REPORT_CALENDARS],
});

const LEVEL_ENUM = { type: "string", enum: [...DIVISION_LEVELS] } as const;

/** A country code is ISO 3166-1 alpha-2 — the `Country.code` this references. */
const COUNTRY_CODE = { type: "string", minLength: 2, maxLength: 2 } as const;

export const divisionListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...divisionListContract.queryProperties,
    ...paginationQueryProperties,
    // `""` is how a caller asks for the ROOTS. An absent `parentId` means "do
    // not filter by parent at all", and the two are different questions — a
    // nullable string could not tell them apart.
    parentId: { type: "string", maxLength: 64 },
    level: LEVEL_ENUM,
    countryCode: COUNTRY_CODE,
    isActive: {
      type: "boolean",
      description: "`false` lists only retired places, `true` only active ones; absent, both.",
    },
    packKey: {
      type: "string",
      maxLength: 64,
      description: "Only the places one division pack wrote.",
    },
  },
} as const;

export const divisionSearchQuerySchema = {
  type: "object",
  additionalProperties: false,
  required: ["q"],
  properties: {
    ...paginationQueryProperties,
    q: {
      type: "string",
      minLength: 1,
      maxLength: 200,
      description:
        "Any part of any of the place's names, in any locale. Arabic and Persian letter forms, digits, accents, spaces and ZWNJ are folded, so `شاهين شهر` finds `شاهین‌شهر` and `tehran` finds `Tehrān`.",
    },
    level: LEVEL_ENUM,
    isActive: {
      type: "boolean",
      description: "`false` finds only retired places, `true` only active ones; absent, both.",
    },
  },
} as const;

export const idParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;

export const localeParamsSchema = {
  type: "object",
  required: ["id", "locale"],
  properties: {
    id: { type: "string", minLength: 1, maxLength: 64 },
    locale: { type: "string", minLength: 2, maxLength: 10 },
  },
  additionalProperties: false,
} as const;

const LATITUDE = { type: ["number", "null"], minimum: -90, maximum: 90 } as const;
const LONGITUDE = { type: ["number", "null"], minimum: -180, maximum: 180 } as const;

export const createDivisionBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "level"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 200 },
    level: LEVEL_ENUM,
    parentId: { type: ["string", "null"], maxLength: 64 },
    latitude: LATITUDE,
    longitude: LONGITUDE,
    isoCode: { type: ["string", "null"], maxLength: 12 },
    countryCode: { ...COUNTRY_CODE, type: ["string", "null"] },
  },
} as const;

export const updateDivisionBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 200 },
    level: LEVEL_ENUM,
    latitude: LATITUDE,
    longitude: LONGITUDE,
    isoCode: { type: ["string", "null"], maxLength: 12 },
    countryCode: { ...COUNTRY_CODE, type: ["string", "null"] },
    isActive: {
      type: "boolean",
      description:
        "`false` retires the place: it leaves the public reads and a new address cannot name it, while every address, order and zone that already does keeps its link. `true` restores it.",
    },
  },
} as const;

/** Moving is its own endpoint, so a rename can never be a reparent by accident. */
export const moveDivisionBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["parentId"],
  properties: { parentId: { type: ["string", "null"], maxLength: 64 } },
} as const;

export const reorderDivisionsBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["orderedIds"],
  properties: {
    parentId: { type: ["string", "null"], maxLength: 64 },
    orderedIds: {
      type: "array",
      minItems: 1,
      maxItems: 500,
      description:
        "Places of ONE sibling set, each once, in the order they should take. They need not be the whole set: the places left out keep their order after the ones listed. At most 500 per request, so a larger set is arranged in steps.",
      items: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
} as const;

export const translateDivisionBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["name"],
  properties: { name: { type: "string", minLength: 1, maxLength: 200 } },
} as const;

// --- responses -------------------------------------------------------------

const displayNameSchema = {
  type: "string",
  description:
    "The name in the request's language, or as it was written where that language has none. On " +
    "the list, the search and the single read.",
} as const;

const divisionSchema = namedSchema("Division", {
  type: "object",
  required: ["id", "name", "level", "parentId", "path", "depth", "sortOrder", "isActive"],
  properties: {
    id: { type: "string" },
    name: { type: "string", description: "As it was written: what an edit changes." },
    displayName: displayNameSchema,
    translations: {
      type: "object",
      additionalProperties: { type: "string" },
      description:
        "The name written in each language, by its code: what `PUT …/translations/{locale}` wrote, " +
        "or a division pack. A language with none is absent. On the list, the search and the " +
        "single read.",
    },
    childCount: {
      type: "integer",
      description:
        "The places directly under it, retired ones included. On the list, the search and the " +
        "single read.",
    },
    level: { type: "string" },
    parentId: { type: ["string", "null"] },
    // Readable, never writable: a panel drawing a breadcrumb needs it, and the
    // absence of a matching request property is what makes it derived.
    path: { type: "string" },
    depth: { type: "integer" },
    latitude: { type: ["number", "null"] },
    longitude: { type: ["number", "null"] },
    isoCode: { type: ["string", "null"] },
    countryCode: { type: ["string", "null"] },
    sortOrder: { type: "integer" },
    // Where the row came from: a stable outside key (`wd:Q3616`, `custom:…`)
    // and the division pack that wrote it. Both are written by packs and the
    // importer, never by this API.
    sourceKey: { type: ["string", "null"] },
    packKey: { type: ["string", "null"] },
    isActive: { type: "boolean" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

/** One ancestor, as a breadcrumb reads it: enough to disambiguate, no more. */
const ancestorSchema = {
  type: "object",
  required: ["id", "name", "level"],
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    displayName: displayNameSchema,
    level: { type: "string" },
  },
} as const;

const divisionWithAncestorsSchema = namedSchema("DivisionWithAncestors", {
  type: "object",
  required: [...divisionSchema.required, "ancestors"],
  properties: {
    ...divisionSchema.properties,
    // AC 4: "Springfield" alone is not an answer.
    ancestors: { type: "array", items: ancestorSchema },
  },
} as const);

export const divisionListResponseSchema = {
  type: "object",
  required: ["divisions", "total", "page", "pageSize"],
  properties: {
    divisions: { type: "array", items: divisionSchema },
    ...paginationMetaProperties,
  },
} as const;

/**
 * The reorder answer: the whole sibling set in its new order.
 *
 * Not paginated, and it is the one read here that is not — a sibling set is
 * bounded by the request that just reordered it (`orderedIds`, capped at 500),
 * so the response is bounded by the same number. The LIST read, which is
 * bounded by nothing, is paginated.
 */
export const divisionSiblingsResponseSchema = {
  type: "object",
  required: ["divisions"],
  properties: { divisions: { type: "array", items: divisionSchema } },
} as const;

export const divisionSearchResponseSchema = {
  type: "object",
  required: ["divisions", "total", "page", "pageSize"],
  properties: {
    divisions: { type: "array", items: divisionWithAncestorsSchema },
    ...paginationMetaProperties,
  },
} as const;

export const divisionResponseSchema = {
  type: "object",
  required: ["division"],
  properties: { division: divisionWithAncestorsSchema },
} as const;
