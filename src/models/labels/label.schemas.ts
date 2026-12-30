import { LABEL_OWNER_TYPES } from "../../services/labels/label-owner.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** JSON schemas for the admin labels API (M37 T37.4a). */

const labelSchema = {
  type: "object",
  required: ["id", "key", "name", "applicableOwnerTypes", "sortOrder"],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    colour: { type: ["string", "null"] },
    description: { type: ["string", "null"] },
    applicableOwnerTypes: { type: "array", items: { type: "string" } },
    sortOrder: { type: "integer", minimum: 0, maximum: 100000 },
    parentId: { type: ["string", "null"] },
    /** The name in the caller's language, falling back to the stored one (#133). */
    displayName: { type: "string" },
    /** The name in each other language that has one: locale → name (#133). */
    translations: { type: "object", additionalProperties: { type: "string" } },
    /**
     * Whether the caller may put this label on a record (#133). A label kept
     * for other operators is listed with `false` rather than hidden.
     */
    canApply: { type: "boolean" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

/**
 * What the label list can be sorted and bounded by.
 *
 * A vocabulary is read in the order the operator arranged it, or alphabetically
 * when they want to find one — so `sortOrder` and `key`, plus the date, and
 * nothing else pretending to be useful.
 */
export const labelListContract = defineListContract({
  model: "Label",
  sortable: { sortOrder: "sortOrder", key: "key", createdAt: "createdAt" },
  defaultSort: ["sortOrder", "key"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "name"],
});

export const labelListQuerySchema = {
  type: "object",
  properties: {
    ...labelListContract.queryProperties,
    ownerType: {
      type: "string",
      enum: LABEL_OWNER_TYPES,
      description:
        "Only the labels a record of this kind may carry: those made for it and those made for " +
        "every kind. `ownerTypes` in the answer lists the kinds.",
    },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;

export const labelListResponseSchema = {
  type: "object",
  required: ["labels", "ownerTypes", "total", "page", "pageSize"],
  properties: {
    labels: { type: "array", items: labelSchema },
    ownerTypes: {
      type: "array",
      items: { type: "string" },
      description:
        "Every kind of record that can carry a label: the values `applicableOwnerTypes`, the " +
        "`ownerType` filter and the paths that apply a label take.",
    },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

export const createLabelBodySchema = {
  type: "object",
  required: ["key", "name"],
  properties: {
    key: { type: "string", minLength: 1, maxLength: 64 },
    name: { type: "string", minLength: 1, maxLength: 200 },
    colour: { type: ["string", "null"], maxLength: 32 },
    description: { type: ["string", "null"], maxLength: 1000 },
    applicableOwnerTypes: {
      type: "array",
      items: { type: "string", maxLength: 64 },
      maxItems: 30,
    },
    sortOrder: { type: "integer", minimum: 0, maximum: 100000 },
    parentId: { type: ["string", "null"], maxLength: 200 },
  },
  additionalProperties: false,
} as const;

export const labelResponseSchema = namedSchema("Label", labelSchema);

/** The rename (#133): the name and its translations, and nothing else of the label. */
export const updateLabelBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 200 },
    translations: {
      type: "object",
      maxProperties: 30,
      propertyNames: { type: "string", minLength: 2, maxLength: 16 },
      additionalProperties: {
        type: "object",
        required: ["name"],
        properties: { name: { type: "string", minLength: 1, maxLength: 200 } },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
} as const;

export const labelOnRecordParamsSchema = {
  type: "object",
  required: ["ownerType", "ownerId"],
  properties: {
    ownerType: { type: "string", minLength: 1, maxLength: 64 },
    ownerId: { type: "string", minLength: 1, maxLength: 200 },
  },
  additionalProperties: false,
} as const;

export const labelIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 200 } },
  additionalProperties: false,
} as const;

export const labelAssignParamsSchema = {
  type: "object",
  required: ["key", "ownerType", "ownerId"],
  properties: {
    key: { type: "string", minLength: 1, maxLength: 64 },
    ownerType: { type: "string", minLength: 1, maxLength: 64 },
    ownerId: { type: "string", minLength: 1, maxLength: 200 },
  },
  additionalProperties: false,
} as const;

export const labelsOnRecordResponseSchema = {
  type: "object",
  required: ["labels"],
  properties: {
    labels: {
      type: "array",
      items: namedSchema("RecordLabel", {
        type: "object",
        required: ["key", "name"],
        properties: {
          key: { type: "string" },
          name: { type: "string" },
          colour: { type: ["string", "null"] },
          assignedAt: { type: "string", format: "date-time" },
          /** The name in the caller's language; on the read of a record's labels (#133). */
          displayName: { type: "string" },
          /** Whether the caller may apply it; on the read of a record's labels (#133) and on a detail (#356). */
          canApply: { type: "boolean" },
        },
      }),
    },
  },
} as const;

/**
 * Who may use a label (M56 T56.7, #227).
 *
 * The END STATE, like every other write on this surface: `PUT` with the whole
 * list rather than add/remove pairs, so a panel that shows a set of checkboxes
 * saves what the operator sees rather than a diff it had to compute.
 *
 * An empty array is meaningful and is the way OFF: it gives the label back to
 * everybody, which is also the state every label starts in.
 */
export const labelOperatorsBodySchema = {
  type: "object",
  required: ["userIds"],
  properties: {
    userIds: {
      type: "array",
      items: { type: "string", minLength: 1, maxLength: 200 },
      maxItems: 200,
    },
  },
  additionalProperties: false,
} as const;

export const labelOperatorsResponseSchema = {
  type: "object",
  required: ["userIds"],
  properties: {
    // Ids, never names or addresses: this is a permission list, not a
    // directory, and a label screen is not a way to enumerate colleagues.
    userIds: { type: "array", items: { type: "string" } },
  },
} as const;

/**
 * The labels on a record, as an admin detail carries them (F-230): the same
 * chips the label writes answer with, each with whether this operator may use it (#356).
 */
export const labelsOnDetailProperty = labelsOnRecordResponseSchema.properties.labels;

/** `?label=<key>`: only the records carrying that label. */
export const labelFilterQueryProperty = {
  type: "string",
  minLength: 1,
  maxLength: 100,
  description:
    "Only the records carrying the label with this key. A label that does not exist matches nothing; one kept for other operators narrows as any other.",
} as const;

/** A detail's response schema, with the record's labels beside the record. */
export function withLabelsOnDetail<S extends { properties?: Record<string, unknown> }>(
  schema: S,
): S & { properties: Record<string, unknown> } {
  return {
    ...schema,
    properties: { ...(schema.properties ?? {}), labels: labelsOnDetailProperty },
  };
}
