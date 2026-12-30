/** JSON schemas for the admin spec-form/group/key CRUD + reorder (M15 T15.2). */
import { labelFilterQueryProperty } from "../labels/label.schemas.js";
import {
  OPEN_REASON,
  openResponse,
  openValue,
  paginationMetaProperties,
} from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { paginationQueryProperties } from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** What the spec forms list can be sorted and bounded by (#544 T544.4). */
export const specFormListContract = defineListContract({
  model: "SpecForm",
  sortable: { createdAt: "createdAt", key: "key" },
  defaultSort: "createdAt",
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "name"],
});

export const specFormListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...specFormListContract.queryProperties,
    label: labelFilterQueryProperty,
    ...paginationQueryProperties,
  },
} as const;

const KEY_PATTERN = "^[a-z0-9]+(?:[_-][a-z0-9]+)*$";
const SPEC_KEY_TYPES = [
  "TEXT",
  "TEXTAREA",
  "BOOLEAN",
  "NUMBER",
  "SELECT",
  "MULTISELECT",
  // M35 T35.2b widened the enum and the request schema was never widened with
  // it, so the one type the milestone added could not be written through the
  // API at all. Found by M58 T58.4, which is the first thing to try.
  "GROUP",
] as const;

export const idParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;

export const groupParamsSchema = {
  type: "object",
  required: ["id", "groupId"],
  properties: { id: { type: "string" }, groupId: { type: "string" } },
  additionalProperties: false,
} as const;

export const keyParamsSchema = {
  type: "object",
  required: ["id", "groupId", "keyId"],
  properties: { id: { type: "string" }, groupId: { type: "string" }, keyId: { type: "string" } },
  additionalProperties: false,
} as const;

// --- response shapes -------------------------------------------------------

const keyConfigSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    min: { type: "number" },
    max: { type: "number" },
    maxLength: { type: "integer", minimum: 1 },
    required: { type: "boolean" },
    placeholder: { type: "string" },
    help: { type: "string" },
    /**
     * GROUP members (M35 T35.2b). Declared here so a spec GROUP can be written
     * by hand as well as taken from a field set (M58 T58.4) — the schema
     * refused them before, which made the widening unreachable through the API.
     */
    subFields: {
      type: "array",
      maxItems: 50,
      items: {
        type: "object",
        additionalProperties: true,
        required: ["key", "type"],
        properties: {
          key: { type: "string", minLength: 1, maxLength: 80 },
          label: { type: "string", maxLength: 160 },
          type: { type: "string", minLength: 1, maxLength: 40 },
          required: { type: "boolean" },
          config: { type: ["object", "null"], additionalProperties: true },
        },
      },
    },
  },
} as const;

const specKeySchema = namedSchema("SpecKey", {
  type: "object",
  required: ["id", "key", "label", "type", "options", "config", "sortOrder", "isActive"],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    label: { type: "string" },
    type: { type: "string", enum: SPEC_KEY_TYPES },
    unit: { type: ["string", "null"] },
    options: { type: "array", items: { type: "string" } },
    config: openResponse(OPEN_REASON.fieldConfig),
    fieldSetKey: { type: ["string", "null"] },
    sortOrder: { type: "integer" },
    isActive: { type: "boolean" },
  },
} as const);

const specGroupSchema = namedSchema("SpecGroup", {
  type: "object",
  required: ["id", "name", "sortOrder", "isActive", "keys"],
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    description: { type: ["string", "null"] },
    sortOrder: { type: "integer" },
    isActive: { type: "boolean" },
    keys: { type: "array", items: specKeySchema },
  },
} as const);

const specFormSummarySchema = {
  type: "object",
  required: ["id", "key", "name", "isActive"],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    description: { type: ["string", "null"] },
    isActive: { type: "boolean" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

const specFormDetailSchema = {
  type: "object",
  required: ["id", "key", "name", "isActive", "groups"],
  properties: {
    ...specFormSummarySchema.properties,
    groups: { type: "array", items: specGroupSchema },
  },
} as const;

export const specFormListResponseSchema = {
  type: "object",
  required: ["forms", "total", "page", "pageSize"],
  properties: {
    forms: { type: "array", items: specFormSummarySchema },
    ...paginationMetaProperties,
  },
} as const;

export const specFormResponseSchema = {
  type: "object",
  properties: { form: specFormSummarySchema },
} as const;

/** What the admin read adds to each part of the tree (#135): field → locale → text. */
const translationsSchema = {
  type: "object",
  additionalProperties: { type: "object", additionalProperties: { type: "string" } },
} as const;

/** A key's option labels: locale → option value → label (#135). */
const optionLabelsSchema = {
  type: "object",
  additionalProperties: { type: "object", additionalProperties: { type: "string" } },
} as const;

const specFormAdminDetailSchema = {
  ...specFormDetailSchema,
  required: [...specFormDetailSchema.required, "translations"],
  properties: {
    ...specFormDetailSchema.properties,
    translations: translationsSchema,
    groups: {
      type: "array",
      items: {
        ...specGroupSchema,
        required: [...specGroupSchema.required, "translations"],
        properties: {
          ...specGroupSchema.properties,
          translations: translationsSchema,
          keys: {
            type: "array",
            items: {
              ...specKeySchema,
              required: [...specKeySchema.required, "translations", "optionLabels"],
              properties: {
                ...specKeySchema.properties,
                translations: translationsSchema,
                optionLabels: optionLabelsSchema,
              },
            },
          },
        },
      },
    },
  },
} as const;

export const specFormDetailResponseSchema = {
  type: "object",
  properties: { form: specFormDetailSchema },
} as const;

/** `GET /admin/spec-forms/{id}`: the detail with its translations read back (#135). */
export const specFormAdminDetailResponseSchema = {
  type: "object",
  properties: { form: specFormAdminDetailSchema },
} as const;

export const specGroupResponseSchema = {
  type: "object",
  properties: { group: specGroupSchema },
} as const;

export const specKeyResponseSchema = {
  type: "object",
  properties: { key: specKeySchema },
} as const;

// --- form bodies -----------------------------------------------------------

export const createFormBodySchema = {
  type: "object",
  required: ["key", "name"],
  properties: {
    key: { type: "string", pattern: KEY_PATTERN, minLength: 1, maxLength: 80 },
    name: { type: "string", minLength: 1, maxLength: 160 },
    description: { type: ["string", "null"], maxLength: 500 },
    isActive: { type: "boolean", default: true },
  },
  additionalProperties: false,
} as const;

// key is immutable after creation (type-config + term attach reference it).
export const updateFormBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 160 },
    description: { type: ["string", "null"], maxLength: 500 },
    isActive: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

// --- group bodies ----------------------------------------------------------

export const createGroupBodySchema = {
  type: "object",
  required: ["name"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 160 },
    description: { type: ["string", "null"], maxLength: 500 },
    isActive: { type: "boolean", default: true },
  },
  additionalProperties: false,
} as const;

export const updateGroupBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 160 },
    description: { type: ["string", "null"], maxLength: 500 },
    isActive: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

export const reorderBodySchema = {
  type: "object",
  required: ["orderedIds"],
  properties: {
    orderedIds: {
      type: "array",
      minItems: 1,
      maxItems: 500,
      items: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
  additionalProperties: false,
} as const;

// --- key bodies ------------------------------------------------------------

export const createKeyBodySchema = {
  type: "object",
  required: ["key", "label", "type"],
  properties: {
    key: { type: "string", pattern: KEY_PATTERN, minLength: 1, maxLength: 80 },
    label: { type: "string", minLength: 1, maxLength: 160 },
    type: { type: "string", enum: SPEC_KEY_TYPES },
    unit: { type: ["string", "null"], maxLength: 40 },
    options: { type: "array", items: { type: "string", minLength: 1, maxLength: 160 } },
    config: keyConfigSchema,
    /** A named shape to take a GROUP key's members from (M58 T58.4, #193). */
    fieldSetKey: { type: ["string", "null"], pattern: "^[a-z][a-z0-9_]*$", maxLength: 80 },
    isActive: { type: "boolean", default: true },
  },
  additionalProperties: false,
} as const;

// key + type are immutable after creation (values reference the key's id/type).
export const updateKeyBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    label: { type: "string", minLength: 1, maxLength: 160 },
    unit: { type: ["string", "null"], maxLength: 40 },
    options: { type: "array", items: { type: "string", minLength: 1, maxLength: 160 } },
    config: keyConfigSchema,
    /**
     * A named shape to take a GROUP key's members from; `null` leaves the set and
     * keeps the members it had (F-351).
     */
    fieldSetKey: { type: ["string", "null"], pattern: "^[a-z][a-z0-9_]*$", maxLength: 80 },
    isActive: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

// --- entry spec authoring (T15.4) ------------------------------------------

export const entryIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;

export const entrySpecViewResponseSchema = {
  type: "object",
  required: ["formKey", "form", "values", "disabledGroupIds", "disabledKeyIds", "version"],
  properties: {
    formKey: { type: ["string", "null"] },
    // `toSpecFormDetail`, the same mapper `GET /admin/spec-forms/{id}` answers
    // with — so the same schema, rather than an open object beside it (#1096).
    form: { ...specFormDetailSchema, type: ["object", "null"] },
    // Keyed by spec key id; each value's type follows that key's own type.
    values: {
      type: "object",
      additionalProperties: openValue("a spec value's type follows the key's own SpecKeyType"),
    },
    disabledGroupIds: { type: "array", items: { type: "string" } },
    disabledKeyIds: { type: "array", items: { type: "string" } },
    /** The sheet's own version, apart from the entry's; null before its first save (#95). */
    version: { type: ["string", "null"], format: "date-time" },
  },
} as const;

export const putEntrySpecBodySchema = {
  type: "object",
  properties: {
    values: { type: "object", additionalProperties: true, default: {} },
    disabledGroupIds: { type: "array", items: { type: "string" }, default: [] },
    disabledKeyIds: { type: "array", items: { type: "string" }, default: [] },
    version: {
      type: ["string", "null"],
      format: "date-time",
      maxLength: 40,
      description:
        "The `version` the sheet was read at, null for one never saved. When somebody saved it " +
        "since, the change is refused with 409 `common.changed_since_read`. Without it, the " +
        "last save wins.",
    },
  },
  additionalProperties: false,
} as const;
