import { errorRef, OPEN_REASON, openResponse } from "../common.schemas.js";
import { fieldConditionSchema } from "./condition.schema.js";
import { FIELD_KINDS, FIELD_SURFACES } from "../../services/fields/types.js";
import { namedSchema } from "../named-schema.js";

/**
 * The one metadata document, in the OpenAPI contract (M35 T35.3a).
 *
 * `additionalProperties: false` on the field object is the load-bearing line.
 * AC2 says the metadata carries no presentation, and a schema that let anything
 * through would make that a promise instead of a rule — the first `icon`
 * somebody added would serialise, validate and ship.
 */
const fieldMetadataSchema = namedSchema("FieldMetadata", {
  type: "object",
  additionalProperties: false,
  required: ["key", "type", "kind", "label", "required", "config", "capabilities"],
  properties: {
    key: { type: "string" },
    type: { type: "string" },
    kind: { type: "string", enum: [...FIELD_KINDS] },
    label: { type: "string" },
    help: { type: ["string", "null"] },
    control: { type: ["string", "null"] },
    required: { type: "boolean" },
    unique: { type: "boolean" },
    readOnly: { type: "boolean" },
    /**
     * The field's type is not installed on this instance: its stored value is
     * kept and read, and a write is refused (M72 T72.3).
     */
    unavailable: {
      type: "boolean",
      description:
        "True when the field's type is not installed on this instance (its module is not " +
        "enabled). The stored value is kept and read; a write to it is refused.",
    },
    /** When the field is shown, so the panel evaluates the server's own rule. */
    visibleWhen: fieldConditionSchema,
    /** The named shape the members came from, beside the expansion (T58.4 AC 6). */
    fieldSet: { type: ["string", "null"] },
    /** The sibling keys this field is derived from (T58.5 AC 8). */
    computedFrom: { type: ["array", "null"], items: { type: "string" } },
    /** Which tab this field sits in (T58.7 AC 1) — the KEY only. */
    group: { type: "string" },
    config: openResponse(OPEN_REASON.fieldConfig),
    /** What a value of this field must be, as JSON Schema — for a client-side validator. */
    valueSchema: openResponse(OPEN_REASON.jsonSchema),
    capabilities: {
      type: "object",
      additionalProperties: false,
      properties: {
        sortable: { type: "boolean" },
        filterable: { type: "boolean" },
        searchable: { type: "boolean" },
        localisable: { type: "boolean" },
      },
    },
  },
} as const);

export const resourceFieldMetadataSchema = namedSchema("ResourceFieldMetadata", {
  type: "object",
  required: ["surface", "resource", "fields", "groups"],
  properties: {
    surface: { type: "string", enum: [...FIELD_SURFACES] },
    resource: { type: "string" },
    fields: { type: "array", items: fieldMetadataSchema },
    /**
     * The tabs a panel can draw, ordered (M58 T58.7, #175).
     *
     * Derived from the fields this document actually serves, so a group whose
     * every field was hidden or withheld is not offered as an empty tab.
     */
    groups: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "messageKey", "order"],
        properties: {
          key: { type: "string" },
          messageKey: { type: "string" },
          order: { type: "integer" },
        },
      },
    },
  },
} as const);

export const metadataKeyParamsSchema = {
  type: "object",
  required: ["key"],
  additionalProperties: false,
  properties: { key: { type: "string", minLength: 1, maxLength: 200 } },
} as const;

/** The response set every one of these routes shares. */
export const metadataResponses = {
  200: resourceFieldMetadataSchema,
  400: errorRef,
  401: errorRef,
  403: errorRef,
  404: errorRef,
} as const;

/** One list a choice field may take its options from (#146): what `config.optionsFrom` names. */
export const optionSourceListSchema = {
  type: "object",
  required: ["items"],
  additionalProperties: false,
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        required: ["key", "labelKey", "description", "since"],
        additionalProperties: false,
        properties: {
          key: {
            type: "string",
            description: "The value `config.optionsFrom` takes, as `commerce.order.lineKind`.",
          },
          labelKey: {
            type: ["string", "null"],
            description:
              "The catalogue key of the list's name; null for a list that declares none, " +
              "where `description` is the only text.",
          },
          description: { type: "string" },
          since: { type: "string" },
        },
      },
    },
  },
} as const;
