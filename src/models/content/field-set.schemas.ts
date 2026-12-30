import {
  errorRef,
  OPEN_REASON,
  openResponse,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { fieldConditionSchema } from "../fields/condition.schema.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/**
 * The field-set contract (M58 T58.4, #193).
 *
 * `additionalProperties: false` on the member is the load-bearing line, for the
 * reason the metadata document's is: a member is stored JSON that is applied
 * into definitions, so anything the schema lets through is written into every
 * definition that names the set and read back by every consumer of one.
 */
const memberSchema = namedSchema("FieldSetMember", {
  type: "object",
  additionalProperties: false,
  required: ["key", "label", "type"],
  properties: {
    key: { type: "string", pattern: "^[a-z][a-z0-9_]*$", maxLength: 80, examples: ["postcode"] },
    label: { type: "string", minLength: 1, maxLength: 160 },
    type: { type: "string", minLength: 1, maxLength: 40, examples: ["text"] },
    required: { type: "boolean" },
    config: openResponse(OPEN_REASON.fieldConfig, { nullable: true }),
    /**
     * A member may carry a condition (T58.4 AC 8, over T58.2), evaluated per
     * item. There is deliberately no member-level PERMISSION: a member lives
     * inside an array nested in one key, and withholding it would need a second
     * read gate that walked into items — which T58.3 AC 6 forbids.
     */
    visibleWhen: fieldConditionSchema,
  },
} as const);

export const fieldSetKeyPattern = "^[a-z][a-z0-9_]*$";

export const createFieldSetBodySchema = {
  type: "object",
  required: ["key", "name"],
  additionalProperties: false,
  properties: {
    key: { type: "string", pattern: fieldSetKeyPattern, maxLength: 80, examples: ["address"] },
    name: { type: "string", minLength: 1, maxLength: 160, examples: ["Postal address"] },
    description: { type: ["string", "null"], maxLength: 500 },
    members: { type: "array", maxItems: 50, items: memberSchema },
    isActive: { type: "boolean" },
  },
} as const;

export const updateFieldSetBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    key: { type: "string", pattern: fieldSetKeyPattern, maxLength: 80 },
    name: { type: "string", minLength: 1, maxLength: 160 },
    description: { type: ["string", "null"], maxLength: 500 },
    members: { type: "array", maxItems: 50, items: memberSchema },
    isActive: { type: "boolean" },
    /**
     * Proceed with removing a member that still holds stored values.
     *
     * Refused without it, audited with it — the same posture a hand-edited item
     * field already has. The values are RETAINED and become unreachable; they
     * are never deleted, because a member removed by mistake must not take the
     * data with it. A member whose TYPE changes has no force path at all.
     */
    force: { type: "boolean" },
  },
} as const;

const fieldSetSchema = namedSchema("FieldSet", {
  type: "object",
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    description: { type: ["string", "null"] },
    members: { type: "array", items: memberSchema },
    isActive: { type: "boolean" },
    /** How many definitions have applied it — what an operator needs before editing. */
    usedBy: { type: "integer" },
  },
} as const);

export const fieldSetResponseSchema = {
  type: "object",
  properties: { fieldSet: fieldSetSchema },
} as const;

export const fieldSetListResponseSchema = {
  type: "object",
  required: ["fieldSets", "total", "page", "pageSize"],
  properties: {
    fieldSets: { type: "array", items: fieldSetSchema },
    ...paginationMetaProperties,
  },
} as const;

export const fieldSetIdParamsSchema = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1 } },
} as const;

/**
 * The list's own contract (#544 T544.2).
 *
 * `key` is the default sort rather than `createdAt`, which is where this
 * differs from the baseline contract its neighbours take. A field set is picked
 * from a list by NAME — an operator looking for "address" is not looking for
 * the set they happened to declare third — so the useful default order is the
 * alphabetical one the repository already had, and `createdAt` stays available
 * for anyone who wants to see what was added recently.
 */
export const fieldSetListContract = defineListContract({
  // Named so #544 T544.4's guard can check the two columns below against the
  // real model rather than trusting the strings.
  model: "FieldSet",
  sortable: { key: "key", createdAt: "createdAt" },
  defaultSort: "key",
  dateRanges: ["createdAt"],
  // Wired rather than added to T62.3's debt map (#708). The map exists because
  // T62.3's scope was the mechanism plus one surface, not fifty call sites in
  // one MR — which is an argument about EXISTING contracts. A new one costs
  // three lines here and at its resolve site, and adding a fifty-fourth name to
  // a list whose whole purpose is to reach zero is the wrong direction.
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "name"],
});

export const listFieldSetsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    includeInactive: { type: "boolean" },
    ...fieldSetListContract.queryProperties,
    ...paginationQueryProperties,
  },
} as const;

/**
 * What a READ of a field set can answer (#1095) — the write map below spread
 * onto the two reads had them advertising a 409 and a 422 neither produces.
 */
export const fieldSetReadErrors = {
  400: errorRef,
  401: errorRef,
  403: errorRef,
  404: errorRef,
} as const;

export const fieldSetErrors = {
  ...fieldSetReadErrors,
  409: errorRef,
  422: errorRef,
} as const;
