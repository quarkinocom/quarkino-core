import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { ascendingListQueryProperties } from "../list.schemas.js";
import { fieldConditionSchema } from "../fields/condition.schema.js";
const FIELD_TYPES = [
  "TEXT",
  "TEXTAREA",
  "EMAIL",
  "PHONE",
  "NUMBER",
  "SELECT",
  "MULTISELECT",
  "CHECKBOX",
  "RADIO",
  "DATE",
  "FILE",
] as const;

const FORM_STATUSES = ["DRAFT", "PUBLISHED", "DISABLED"] as const;

const fieldTypeSchema = { type: "string", enum: FIELD_TYPES } as const;

const optionSchema = {
  type: "object",
  required: ["value", "label"],
  additionalProperties: false,
  properties: {
    value: { type: "string", minLength: 1 },
    label: { type: "string", minLength: 1 },
  },
} as const;

const nullableOptions = { type: ["array", "null"], items: optionSchema } as const;

// ---- params ----

export const idParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

export const slugParamsSchema = {
  type: "object",
  required: ["slug"],
  properties: { slug: { type: "string", pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$" } },
  additionalProperties: false,
} as const;

// ---- field definition: body + response ----

/**
 * Per-type extras on a form field definition (M36 T36.1b).
 *
 * `uploadPolicyKey` names the rules a FILE field's uploads are accepted under —
 * the same key, in the same place, a content IMAGE or ALBUM field uses.
 */
const nullableFieldConfig = {
  type: ["object", "null"],
  additionalProperties: false,
  properties: {
    uploadPolicyKey: { type: "string", pattern: "^[a-z][a-z0-9_]*$", maxLength: 61 },
  },
} as const;

export const createFieldBodySchema = {
  type: "object",
  required: ["key", "label", "type"],
  additionalProperties: false,
  properties: {
    key: { type: "string", pattern: "^[a-z][a-z0-9_]*$", examples: ["full_name"] },
    label: { type: "string", minLength: 1, examples: ["Full name"] },
    type: fieldTypeSchema,
    placeholder: { type: ["string", "null"] },
    helpText: { type: ["string", "null"] },
    options: nullableOptions,
    config: nullableFieldConfig,
    requiredByDefault: { type: "boolean" },
    minLength: { type: ["integer", "null"], minimum: 0 },
    maxLength: { type: ["integer", "null"], minimum: 0 },
    isActive: { type: "boolean" },
  },
} as const;

export const updateFieldBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    key: { type: "string", pattern: "^[a-z][a-z0-9_]*$" },
    label: { type: "string", minLength: 1 },
    type: fieldTypeSchema,
    placeholder: { type: ["string", "null"] },
    helpText: { type: ["string", "null"] },
    options: nullableOptions,
    config: nullableFieldConfig,
    requiredByDefault: { type: "boolean" },
    minLength: { type: ["integer", "null"], minimum: 0 },
    maxLength: { type: ["integer", "null"], minimum: 0 },
    isActive: { type: "boolean" },
  },
} as const;

export const fieldDefinitionSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    label: { type: "string" },
    type: fieldTypeSchema,
    placeholder: { type: ["string", "null"] },
    helpText: { type: ["string", "null"] },
    options: nullableOptions,
    config: nullableFieldConfig,
    requiredByDefault: { type: "boolean" },
    minLength: { type: ["integer", "null"] },
    maxLength: { type: ["integer", "null"] },
    isActive: { type: "boolean" },
  },
} as const;

export const fieldResponseSchema = {
  type: "object",
  properties: { field: fieldDefinitionSchema },
} as const;

/** The forms that use one question (#135). */
export const fieldUsageResponseSchema = {
  type: "object",
  required: ["forms", "total"],
  properties: {
    forms: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "slug", "title", "status", "required", "sortOrder"],
        properties: {
          id: { type: "string" },
          slug: { type: "string" },
          title: { type: "string" },
          status: { type: "string" },
          // Whether the form makes the question required, which may differ
          // from the question's own default.
          required: { type: "boolean" },
          sortOrder: { type: "integer" },
        },
      },
    },
    // The real number; `forms` is bounded.
    total: { type: "integer" },
  },
} as const;

/**
 * The field picker's querystring (#823).
 *
 * The catalogue used to answer with every field definition in the instance, on
 * every call, with no way to ask for fewer and no `total` to say how many there
 * were. Fields are RETIRED rather than deleted — deliberately, so a retired
 * field leaves the picker without breaking historical submissions — so the one
 * thing this collection does is grow.
 *
 * `isActive` is optional and absent means BOTH, which is the shape the read
 * already had: the screen that reactivates a retired field is this one, and a
 * filter that defaulted to active-only would hide the rows it exists to show.
 */
export const listFieldsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...ascendingListQueryProperties,
    type: fieldTypeSchema,
    isActive: { type: "boolean" },
    ...paginationQueryProperties,
  },
} as const;

export const fieldListResponseSchema = {
  type: "object",
  required: ["fields", "total", "page", "pageSize"],
  properties: {
    fields: { type: "array", items: fieldDefinitionSchema },
    ...paginationMetaProperties,
  },
} as const;

// ---- form: body + response ----

const assignmentInputSchema = {
  type: "object",
  required: ["fieldId"],
  additionalProperties: false,
  properties: {
    fieldId: { type: "string", minLength: 1 },
    required: { type: "boolean" },
    sortOrder: { type: "integer", minimum: 0 },
    labelOverride: { type: ["string", "null"] },
    visibleWhen: fieldConditionSchema,
  },
} as const;

export const createFormBodySchema = {
  type: "object",
  required: ["slug", "title"],
  additionalProperties: false,
  properties: {
    slug: { type: "string", pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$", examples: ["contact-us"] },
    title: { type: "string", minLength: 1 },
    description: { type: ["string", "null"] },
    status: { type: "string", enum: FORM_STATUSES },
    ackSubject: { type: ["string", "null"] },
    ackHeadline: { type: ["string", "null"] },
    ackBody: { type: ["string", "null"] },
    honeypotKey: { type: ["string", "null"] },
    notifyEmails: { type: "array", items: { type: "string", format: "email" } },
    fields: { type: "array", items: assignmentInputSchema },
  },
} as const;

export const updateFormBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    slug: { type: "string", pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$" },
    title: { type: "string", minLength: 1 },
    description: { type: ["string", "null"] },
    status: { type: "string", enum: FORM_STATUSES },
    ackSubject: { type: ["string", "null"] },
    ackHeadline: { type: ["string", "null"] },
    ackBody: { type: ["string", "null"] },
    honeypotKey: { type: ["string", "null"] },
    notifyEmails: { type: "array", items: { type: "string", format: "email" } },
    fields: { type: "array", items: assignmentInputSchema },
  },
} as const;

const formFieldSchema = {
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
    visibleWhen: fieldConditionSchema,
    placeholder: { type: ["string", "null"] },
    helpText: { type: ["string", "null"] },
    options: nullableOptions,
    minLength: { type: ["integer", "null"] },
    maxLength: { type: ["integer", "null"] },
  },
} as const;

export const formSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    slug: { type: "string" },
    title: { type: "string" },
    description: { type: ["string", "null"] },
    status: { type: "string", enum: FORM_STATUSES },
    ackSubject: { type: ["string", "null"] },
    ackHeadline: { type: ["string", "null"] },
    ackBody: { type: ["string", "null"] },
    honeypotKey: { type: ["string", "null"] },
    notifyEmails: { type: "array", items: { type: "string" } },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
    fields: { type: "array", items: formFieldSchema },
  },
} as const;

/** A form as the single read answers it: with what asks it, which no list row and no write carries. */
export const formDetailSchema = {
  type: "object",
  properties: {
    ...formSchema.properties,
    usedBy: {
      type: "array",
      description:
        "What this instance has stored that asks this form. " +
        "`content_type_case`: a content type whose enquiries open with it. `helpdesk_intake`: " +
        "its organisation's setting `helpdesk_intake_forms` names it, so its submissions open " +
        "tickets (`id` and `name` are null). A page of the " +
        "storefront that shows the form is in the storefront's code and is not named here, so " +
        "an empty list is not proof that nobody uses it.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "id", "key", "name"],
        properties: {
          kind: { type: "string", enum: ["content_type_case", "helpdesk_intake"] },
          id: { type: ["string", "null"] },
          key: { type: "string" },
          name: { type: ["string", "null"] },
        },
      },
    },
  },
} as const;

export const formResponseSchema = {
  type: "object",
  properties: { form: formSchema },
} as const;

export const formDetailResponseSchema = {
  type: "object",
  properties: { form: formDetailSchema },
} as const;

export const formListResponseSchema = {
  type: "object",
  required: ["forms", "total", "page", "pageSize"],
  properties: { forms: { type: "array", items: formSchema }, ...paginationMetaProperties },
} as const;

// ---- public form definition ----

export const publicFieldSchema = {
  type: "object",
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    type: fieldTypeSchema,
    required: { type: "boolean" },
    placeholder: { type: ["string", "null"] },
    helpText: { type: ["string", "null"] },
    options: nullableOptions,
    minLength: { type: ["integer", "null"] },
    maxLength: { type: ["integer", "null"] },
    sortOrder: { type: "integer" },
    // Public on purpose: the browser must evaluate the SAME rule the server
    // does, and it can only do that from the same declaration.
    visibleWhen: fieldConditionSchema,
  },
} as const;

export const publicFormSchema = {
  type: "object",
  properties: {
    slug: { type: "string" },
    title: { type: "string" },
    description: { type: ["string", "null"] },
    honeypotKey: { type: ["string", "null"] },
    fields: { type: "array", items: publicFieldSchema },
  },
} as const;
