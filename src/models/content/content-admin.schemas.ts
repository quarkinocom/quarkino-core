import { expectedVersionSchema, recordVersionSchema } from "../common.schemas.js";
import {
  OPEN_REASON,
  openResponse,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { ascendingListQueryProperties } from "../list.schemas.js";
import { REPORT_CALENDARS } from "../../utils/calendars.js";
import { defineListContract } from "../../utils/list-query.js";
import { fieldComputationRef, fieldConditionSchema } from "../fields/condition.schema.js";
import { TYPE_KEY_PATTERN } from "./type-key.js";
import { namedSchema } from "../named-schema.js";
const CONTENT_FIELD_TYPES = [
  "TEXT",
  "TEXTAREA",
  "RICHTEXT",
  "NUMBER",
  "BOOLEAN",
  "DATE",
  "SELECT",
  "MULTISELECT",
  "IMAGE",
  "GALLERY",
  "ALBUM",
  "VIDEO",
  "URL",
  "REFERENCE",
  "GROUP",
  "TAXONOMY",
] as const;

const CONTENT_TYPE_KINDS = ["COLLECTION", "SINGLETON", "BLOCK"] as const;

const fieldTypeSchema = { type: "string", enum: CONTENT_FIELD_TYPES } as const;
const kindSchema = { type: "string", enum: CONTENT_TYPE_KINDS } as const;

// The precise per-type shape is enforced by the service (config-validation.ts);
// at the transport layer we only require a JSON object or null.
const configSchema = { type: ["object", "null"], additionalProperties: true } as const;

/** A field's `config`, as a response carries it (#1096). */
const fieldConfigResponseSchema = openResponse(OPEN_REASON.fieldConfig, { nullable: true });

/** A type's key: the one grammar the write and `/content/{typeKey}` share (#1144). */
const keyPattern = TYPE_KEY_PATTERN;

// ---- params ----

export const idParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

export const keyParamsSchema = {
  type: "object",
  required: ["key"],
  properties: { key: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

export const typeFieldParamsSchema = {
  type: "object",
  required: ["id", "fieldId"],
  properties: {
    id: { type: "string", minLength: 1 },
    fieldId: { type: "string", minLength: 1 },
  },
  additionalProperties: false,
} as const;

// ---- content field definition ----

export const createContentFieldBodySchema = {
  type: "object",
  required: ["key", "label", "type"],
  additionalProperties: false,
  properties: {
    key: { type: "string", pattern: "^[a-z][a-z0-9_]*$", examples: ["headline"] },
    label: { type: "string", minLength: 1, examples: ["Headline"] },
    type: fieldTypeSchema,
    placeholder: { type: ["string", "null"] },
    helpText: { type: ["string", "null"] },
    config: configSchema,
    fieldSetKey: { type: ["string", "null"], pattern: "^[a-z][a-z0-9_]*$", maxLength: 80 },
    requiredByDefault: { type: "boolean" },
    minLength: { type: ["integer", "null"], minimum: 0 },
    maxLength: { type: ["integer", "null"], minimum: 0 },
    isActive: { type: "boolean" },
  },
} as const;

export const updateContentFieldBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: {
    /** M35 T35.2c. Refused without it, and audited with it. */
    force: {
      type: "boolean",
      description:
        "Confirms a change that entries feel: removing a member or an option they hold, or " +
        "renaming the key their values are under. Without it, such a change is a 409.",
    },
    key: { type: "string", pattern: "^[a-z][a-z0-9_]*$" },
    label: { type: "string", minLength: 1 },
    type: fieldTypeSchema,
    placeholder: { type: ["string", "null"] },
    helpText: { type: ["string", "null"] },
    config: configSchema,
    fieldSetKey: { type: ["string", "null"], pattern: "^[a-z][a-z0-9_]*$", maxLength: 80 },
    requiredByDefault: { type: "boolean" },
    minLength: { type: ["integer", "null"], minimum: 0 },
    maxLength: { type: ["integer", "null"], minimum: 0 },
    isActive: { type: "boolean" },
  },
} as const;

const contentFieldSchema = namedSchema("ContentField", {
  type: "object",
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    label: { type: "string" },
    type: fieldTypeSchema,
    placeholder: { type: ["string", "null"] },
    helpText: { type: ["string", "null"] },
    config: fieldConfigResponseSchema,
    fieldSetKey: { type: ["string", "null"] },
    requiredByDefault: { type: "boolean" },
    minLength: { type: ["integer", "null"] },
    maxLength: { type: ["integer", "null"] },
    isActive: { type: "boolean" },
  },
} as const);

export const contentFieldResponseSchema = {
  type: "object",
  properties: { field: contentFieldSchema },
} as const;

/**
 * These two list querystrings used to be written inline in the route file,
 * which kept them out of `src/models` and therefore out of the request-schema
 * strictness test (#530) — so neither declared `additionalProperties`. Named
 * here, they are covered by that test and refuse an unknown parameter.
 */
export const listContentFieldsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...ascendingListQueryProperties,
    includeInactive: { type: "boolean" },
    ...paginationQueryProperties,
  },
} as const;

/** The content types list: oldest first, and by whether a type is on. */
export const contentTypeListContract = defineListContract({
  model: "ContentType",
  sortable: { createdAt: "createdAt" },
  defaultSort: "createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  flags: { isActive: "isActive" },
});

export const listContentTypesQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...contentTypeListContract.queryProperties,
    kind: { type: "string", enum: ["COLLECTION", "SINGLETON", "BLOCK"] },
    ...paginationQueryProperties,
  },
} as const;

export const contentFieldListResponseSchema = {
  type: "object",
  required: ["fields", "total", "page", "pageSize"],
  properties: { fields: { type: "array", items: contentFieldSchema }, ...paginationMetaProperties },
} as const;

// ---- content type ----

export const createContentTypeBodySchema = {
  type: "object",
  required: ["key", "name", "kind"],
  additionalProperties: false,
  properties: {
    key: { type: "string", pattern: keyPattern, examples: ["landing"] },
    name: { type: "string", minLength: 1, examples: ["Landing page"] },
    kind: kindSchema,
    description: { type: ["string", "null"] },
    isRoutable: { type: "boolean" },
    searchable: {
      type: "boolean",
      description: "Include this type's entries in the unified public /search (M17).",
    },
  },
} as const;

// Type-level relation settings (M14). Shape/refs are validated in the service
// (content-relations.config.ts); the schema just gates the top-level container.
const typeConfigSchema = {
  type: ["object", "null"],
  additionalProperties: true,
  properties: {
    reverseRelations: {
      type: "array",
      items: {
        type: "object",
        required: ["key", "fromTypeKey", "fromFieldKey"],
        properties: {
          key: { type: "string" },
          fromTypeKey: { type: "string" },
          fromFieldKey: { type: "string" },
          label: { type: "string" },
        },
      },
    },
    inheritsFrom: {
      type: ["object", "null"],
      properties: { fieldKey: { type: "string" } },
    },
    card: {
      type: ["object", "null"],
      description:
        "What a list card of this type carries besides its own keys: the fields named, under " +
        "`fields` on the card, in this order. At most 12; each an active field of this type " +
        "holding text, a number, a choice, a date, a URL or a reference, with no read " +
        "permission and no members-only gate. Read by the catalogue's product card.",
      properties: {
        fields: { type: "array", maxItems: 50, items: { type: "string", maxLength: 128 } },
      },
    },
    pathPattern: {
      type: ["string", "null"],
      maxLength: 200,
      description:
        "Where this type's entries live on the storefront, e.g. `/collections/{slug}` or " +
        "`/{key}/{slug}` (`key` is the type's key). Must start with `/` and end with `/{slug}`. " +
        "The canonical, the sitemap and the path lookup follow it. Absent or null, an entry is " +
        "`/{slug}`. Refused beside `hierarchy.composedUrls`. " +
        "Changing it leaves one redirect rule for the whole " +
        "pattern, so every old address keeps answering; `redirectOldAddresses: false` beside it " +
        "leaves none (#304).",
    },
  },
} as const;

export const updateContentTypeBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1 },
    description: { type: ["string", "null"] },
    isRoutable: { type: "boolean" },
    isActive: { type: "boolean" },
    searchable: {
      type: "boolean",
      description: "Include this type's entries in the unified public /search (M17).",
    },
    config: typeConfigSchema,
    redirectOldAddresses: {
      type: "boolean",
      description:
        "Read when the save moves the type's addresses: `config.pathPattern` changes, or " +
        "`config.hierarchy.composedUrls` is switched on. Switching that off writes no rule, whatever " +
        "this says, so the addresses made from the tree stop working. Left out or true: one redirect rule " +
        "(`GET /admin/links/redirects?matchKind=address`) sends every old address of the type to " +
        "its page's present one. False: the old addresses stop working.",
    },
    version: expectedVersionSchema,
  },
} as const;

const contentTypeFieldSchema = namedSchema("ContentTypeField", {
  type: "object",
  properties: {
    id: { type: "string" },
    fieldId: { type: "string" },
    key: { type: "string" },
    label: { type: "string" },
    type: fieldTypeSchema,
    required: { type: "boolean" },
    sortOrder: { type: "integer" },
    labelOverride: { type: ["string", "null"] },
    group: { type: ["string", "null"] },
    visibleWhen: fieldConditionSchema,
    readPermission: { type: ["string", "null"] },
    writePermission: { type: ["string", "null"] },
    // Declared: `parseComputation` normalises the stored JSON onto exactly this
    // shape before it gets here, and the request side already names it (#1096).
    computed: fieldComputationRef,
    config: fieldConfigResponseSchema,
    placeholder: { type: ["string", "null"] },
    helpText: { type: ["string", "null"] },
    minLength: { type: ["integer", "null"] },
    maxLength: { type: ["integer", "null"] },
  },
} as const);

const contentTypeSchema = namedSchema("ContentType", {
  type: "object",
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    kind: kindSchema,
    description: { type: ["string", "null"] },
    isRoutable: { type: "boolean" },
    isActive: { type: "boolean" },
    searchable: { type: "boolean" },
    // Relations, cases, UGC, layout, auto short links … each feature reads its
    // own section of this and validates it on write (#1096).
    config: openResponse(OPEN_REASON.featureConfig),
    fields: { type: "array", items: contentTypeFieldSchema },
    /** Moves with the type's own settings, its sale rules included (#95). */
    version: recordVersionSchema,
  },
} as const);

export const contentTypeResponseSchema = {
  type: "object",
  properties: { contentType: contentTypeSchema },
} as const;

/**
 * The detach answer (#844). The type, plus how many of ITS entries still hold a
 * value at the departing field's address — unreferenced, not destroyed, and a
 * re-attach reaches them again. The number is the whole point of the response:
 * without it the consequence is invisible at the moment it happens, which is
 * indistinguishable from nobody having considered it.
 */
export const detachFieldResponseSchema = {
  type: "object",
  required: ["contentType", "orphanedValues"],
  properties: {
    contentType: contentTypeSchema,
    orphanedValues: { type: "integer", minimum: 0 },
  },
} as const;

export const contentTypeListResponseSchema = {
  type: "object",
  properties: {
    contentTypes: {
      type: "array",
      items: {
        // The list omits the heavy `fields` array; details come from GET /:id.
        type: "object",
        properties: {
          id: { type: "string" },
          key: { type: "string" },
          name: { type: "string" },
          kind: kindSchema,
          description: { type: ["string", "null"] },
          isRoutable: { type: "boolean" },
          isActive: { type: "boolean" },
        },
      },
    },
    ...paginationMetaProperties,
  },
  required: ["contentTypes", "total", "page", "pageSize"],
} as const;

export const attachFieldBodySchema = {
  type: "object",
  required: ["fieldId"],
  additionalProperties: false,
  properties: {
    fieldId: { type: "string", minLength: 1 },
    required: { type: "boolean" },
    sortOrder: { type: "integer", minimum: 0 },
    labelOverride: { type: ["string", "null"] },
    // A group KEY, a permission NAME: both are identifiers resolved against a
    // registry, not free text, so the bound is the identifier's own length.
    group: { type: ["string", "null"], maxLength: 80 },
    visibleWhen: fieldConditionSchema,
    readPermission: { type: ["string", "null"], maxLength: 80 },
    writePermission: { type: ["string", "null"], maxLength: 80 },
    computed: fieldComputationRef,
  },
} as const;

/** What an attached field may be given in place (#349): the attach body, less what names or places it. */
export const updateAttachedFieldBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: {
    required: { type: "boolean" },
    labelOverride: { type: ["string", "null"], maxLength: 200 },
    group: { type: ["string", "null"], maxLength: 80 },
    visibleWhen: fieldConditionSchema,
    readPermission: { type: ["string", "null"], maxLength: 80 },
    writePermission: { type: ["string", "null"], maxLength: 80 },
  },
} as const;

export const reorderFieldsBodySchema = {
  type: "object",
  required: ["fieldIds"],
  additionalProperties: false,
  properties: {
    fieldIds: {
      type: "array",
      // Bounded, not de-duplicated and not required to be non-empty: an empty
      // list and a duplicate are both refusals of the PERMUTATION property, and
      // that property has one owner (#975). See `utils/ordering.ts`.
      maxItems: 500,
      items: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
} as const;
