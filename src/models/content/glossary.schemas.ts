import { paginationMetaProperties, paginationQuerySchema } from "../common.schemas.js";
import { namedSchema } from "../named-schema.js";

/**
 * The glossary's admin surface (M61 T61.2, #452).
 *
 * `targets` is a locale → fixed-target map; an empty map means the term is
 * kept unchanged in every locale (do-not-translate). The import takes the
 * FILE'S PARSED ROWS as a bounded JSON body — the admin panel reads the file;
 * the API takes rows, so the contract is one shape whatever the file was.
 */

const targetsSchema = {
  type: "object",
  additionalProperties: { type: "string", minLength: 1, maxLength: 500 },
  propertyNames: { type: "string", minLength: 2, maxLength: 10 },
  description:
    "locale → the exact string the translation must carry. A locale absent from the map keeps " +
    "the source term unchanged.",
} as const;

export const glossaryTermSchema = namedSchema("GlossaryTerm", {
  type: "object",
  required: ["id", "term", "targets", "updatedAt"],
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    term: { type: "string" },
    targets: targetsSchema,
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

export const glossaryListQuerySchema = paginationQuerySchema;

export const glossaryListResponseSchema = {
  type: "object",
  required: ["terms", "total", "page", "pageSize"],
  additionalProperties: false,
  properties: {
    terms: { type: "array", items: glossaryTermSchema },
    ...paginationMetaProperties,
  },
} as const;

export const glossaryWriteBodySchema = {
  type: "object",
  required: ["term"],
  additionalProperties: false,
  properties: {
    term: { type: "string", minLength: 1, maxLength: 200 },
    targets: targetsSchema,
  },
} as const;

export const glossaryPatchBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: {
    term: { type: "string", minLength: 1, maxLength: 200 },
    targets: targetsSchema,
  },
} as const;

export const glossaryTermResponseSchema = {
  type: "object",
  required: ["term"],
  additionalProperties: false,
  properties: { term: glossaryTermSchema },
} as const;

export const glossaryImportBodySchema = {
  type: "object",
  required: ["rows"],
  additionalProperties: false,
  properties: {
    rows: {
      type: "array",
      minItems: 1,
      maxItems: 500,
      items: {
        type: "object",
        required: ["term"],
        additionalProperties: false,
        properties: {
          term: { type: "string", minLength: 1, maxLength: 200 },
          targets: targetsSchema,
        },
      },
    },
  },
} as const;

export const glossaryImportResponseSchema = {
  type: "object",
  required: ["created", "updated"],
  additionalProperties: false,
  properties: {
    created: { type: "integer" },
    updated: { type: "integer", description: "Rows whose term already existed; targets replaced." },
  },
} as const;
