import { actorSchema } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/** JSON schemas for the admin change-history API (M37 T37.1c). */

const changeFieldSchema = {
  type: "object",
  required: ["field", "label", "valuesRecorded", "oldValue", "newValue", "truncated"],
  properties: {
    field: { type: "string" },
    label: { type: "string" },
    // Explicit rather than inferred from two nulls: a field genuinely set to
    // null and a field whose values were withheld look identical otherwise.
    valuesRecorded: { type: "boolean" },
    oldValue: { type: ["string", "null"] },
    newValue: { type: ["string", "null"] },
    truncated: { type: "boolean" },
  },
} as const;

const changeRecordSchema = {
  type: "object",
  required: ["id", "batchId", "operation", "occurredAt", "actorId", "actorKind", "changes"],
  properties: {
    id: { type: "string" },
    batchId: { type: "string" },
    operation: { type: "string", enum: ["CREATE", "UPDATE", "DELETE", "RESTORE"] },
    occurredAt: { type: "string", format: "date-time" },
    actorId: { type: "string" },
    actorKind: { type: "string", enum: ["ADMIN", "CUSTOMER", "SYSTEM", "IMPERSONATED"] },
    actor: actorSchema,
    impersonatorId: { type: ["string", "null"] },
    impersonator: actorSchema,
    changes: { type: "array", items: changeFieldSchema },
  },
} as const;

/**
 * What a record's history can be sorted and bounded by.
 *
 * `occurredAt` only. A history is read in time order or not at all — sorting it
 * by actor or by field would answer a different question, and the two the table
 * is indexed for are served by their own reads.
 */
export const historyListContract = defineListContract({
  model: "ChangeRecord",
  sortable: { occurredAt: "occurredAt" },
  defaultSort: "-occurredAt",
  dateRanges: ["occurredAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const historyParamsSchema = {
  type: "object",
  required: ["targetType", "targetId"],
  properties: {
    targetType: { type: "string", examples: ["user", "order", "setting"] },
    targetId: { type: "string", minLength: 1, maxLength: 200 },
  },
  additionalProperties: false,
} as const;

export const listHistoryQuerySchema = {
  type: "object",
  properties: {
    ...historyListContract.queryProperties,
    locale: { type: "string", maxLength: 20 },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;

export const historyListResponseSchema = {
  type: "object",
  required: ["changes", "total", "page", "pageSize"],
  properties: {
    changes: { type: "array", items: changeRecordSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

/**
 * Putting a value back (M37 T37.1d).
 *
 * `fields` is optional: absent restores every recorded field in the change,
 * present restores exactly the named ones. Naming a field the change does not
 * carry is a 409 rather than a silent no-op — a restore that quietly did
 * nothing would be indistinguishable from one that worked.
 */
export const restoreChangeBodySchema = {
  type: "object",
  required: ["changeRecordId"],
  properties: {
    changeRecordId: { type: "string", minLength: 1, maxLength: 200 },
    fields: {
      type: "array",
      items: { type: "string", minLength: 1, maxLength: 100 },
      minItems: 1,
      maxItems: 50,
    },
  },
  additionalProperties: false,
} as const;

/**
 * The reverse lookup (M56 T56.6, #226).
 *
 * A BODY rather than a query string, and that is a security decision rather
 * than a stylistic one: the value being searched for can be personal data — an
 * email address, a phone number, a delivery address — and a query string
 * reaches the access log, the `Referer` header of anything the page loads,
 * browser history and every proxy in between. A forensics tool must not deposit
 * the thing it is searching for in five places that are not the audit log.
 */
export const historySearchBodySchema = {
  type: "object",
  required: ["targetType", "field", "value"],
  properties: {
    targetType: { type: "string", minLength: 1, maxLength: 50, examples: ["user", "order"] },
    field: { type: "string", minLength: 1, maxLength: 100, examples: ["status", "stateKey"] },
    value: { type: "string", minLength: 1, maxLength: 2000 },
    // Bounded, unlike the shared `paginationQueryProperties`. Offset paging
    // past this is a scan with nothing at the end of it, and on a forensic
    // search it is also the cheapest way to make the database work for
    // somebody who has learnt nothing from the first page.
    page: { type: "integer", minimum: 1, maximum: 10000, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
    locale: { type: "string", maxLength: 20 },
  },
  additionalProperties: false,
} as const;

const historySearchHitSchema = {
  type: "object",
  required: [
    "changeRecordId",
    "targetType",
    "targetId",
    "field",
    "label",
    "valuesRecorded",
    "oldValue",
    "newValue",
    "truncated",
    "occurredAt",
    "actorId",
    "actorKind",
  ],
  properties: {
    changeRecordId: { type: "string" },
    targetType: { type: "string" },
    targetId: { type: "string" },
    field: { type: "string" },
    label: { type: "string" },
    // The same semantics as the forward read: a value stored as a bounded
    // prefix is reported as truncated rather than presented as a whole one.
    valuesRecorded: { type: "boolean" },
    oldValue: { type: ["string", "null"] },
    newValue: { type: ["string", "null"] },
    truncated: { type: "boolean" },
    occurredAt: { type: "string", format: "date-time" },
    actorId: { type: "string" },
    actorKind: { type: "string", enum: ["ADMIN", "CUSTOMER", "SYSTEM", "IMPERSONATED"] },
    actor: actorSchema,
  },
} as const;

export const historySearchResponseSchema = {
  type: "object",
  required: ["hits", "total", "page", "pageSize"],
  properties: {
    hits: { type: "array", items: historySearchHitSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;
