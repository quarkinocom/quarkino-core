import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { DIVISION_LEVELS } from "../../services/geo/division-validation.js";
import { namedSchema } from "../named-schema.js";

/**
 * The public place tree's shapes (`GET /reference/divisions…`).
 *
 * Smaller than the admin's on purpose: a storefront needs a name to show, an id
 * to store and whether to ask one level further. Where a row came from
 * (`sourceKey`, `packKey`), its coordinates and its timestamps are the panel's.
 */

const ID = { type: "string", minLength: 1, maxLength: 64 } as const;

const ancestorSchema = {
  type: "object",
  required: ["id", "level", "name"],
  properties: {
    id: { type: "string" },
    level: { type: "string", enum: [...DIVISION_LEVELS] },
    name: { type: "string" },
  },
} as const;

const publicDivisionSchema = namedSchema("PublicDivision", {
  type: "object",
  required: ["id", "level", "name", "isoCode", "hasChildren", "ancestors"],
  properties: {
    id: { type: "string" },
    level: { type: "string", enum: [...DIVISION_LEVELS] },
    name: { type: "string", description: "In the request's language, else the default one." },
    isoCode: { type: ["string", "null"], examples: ["IR-23"] },
    hasChildren: {
      type: "boolean",
      description: "Whether a form can ask one level further down from this place.",
    },
    ancestors: {
      type: "array",
      description: "Root first, the country and above included.",
      items: ancestorSchema,
    },
  },
} as const);

export const publicDivisionParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: ID },
} as const;

export const publicChildrenQuerySchema = {
  type: "object",
  additionalProperties: false,
  required: ["parentId"],
  properties: {
    ...paginationQueryProperties,
    parentId: {
      ...ID,
      description:
        "The place to list the children of: a province's id from `/reference/countries/{code}/provinces`, or any id this API returned.",
    },
  },
} as const;

export const publicSearchQuerySchema = {
  type: "object",
  additionalProperties: false,
  required: ["q"],
  properties: {
    ...paginationQueryProperties,
    q: {
      type: "string",
      minLength: 1,
      maxLength: 100,
      description:
        "Any part of any of the place's names. Arabic and Persian letter forms, digits, accents, spaces and ZWNJ are folded. A name that starts with it comes first.",
    },
    country: {
      type: "string",
      minLength: 2,
      maxLength: 2,
      description: "Search inside this country (ISO 3166-1 alpha-2). This or `within` is required.",
    },
    within: {
      ...ID,
      description: "Search inside this place. Inside `country` when both are given.",
    },
    level: { type: "string", enum: [...DIVISION_LEVELS] },
  },
} as const;

export const publicDivisionResponseSchema = {
  type: "object",
  required: ["division"],
  properties: { division: publicDivisionSchema },
} as const;

export const publicDivisionListResponseSchema = {
  type: "object",
  required: ["divisions", "total", "page", "pageSize"],
  properties: {
    divisions: { type: "array", items: publicDivisionSchema },
    ...paginationMetaProperties,
  },
} as const;
