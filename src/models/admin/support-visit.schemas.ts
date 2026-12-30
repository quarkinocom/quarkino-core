import { actorSchema, OPEN_REASON, openValue } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/**
 * Reviewing one support visit (M64 T64.2, #171).
 *
 * The contract's own shape carries AC 3: `recording` is a required object on
 * every visit, saying what is and is not recorded. A panel cannot render the
 * difference between "support changed nothing" and "we do not record what
 * support read" unless the payload tells it, and the first is the claim
 * everybody will make on the second's behalf.
 */

const RECORDING = {
  type: "object",
  additionalProperties: false,
  required: ["actions", "reads", "note"],
  properties: {
    /** Always true — this view is a projection of the audit log. */
    actions: { type: "boolean" },
    /** Always false until T64.3 says otherwise, and it says so out loud. */
    reads: { type: "boolean" },
    note: { type: "string", maxLength: 500 },
  },
} as const;

const supportVisitSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "visitId",
    "operator",
    "subject",
    "kind",
    "startedAt",
    "endedAt",
    "live",
    "actionCount",
    "volume",
    "recording",
  ],
  properties: {
    visitId: { type: "string" },
    // The closed actor shape (#545), and only the two people a support visit
    // has: whoever went in, and whose account it was.
    operator: actorSchema,
    subject: actorSchema,
    kind: { type: "string", enum: ["write", "readonly"] },
    startedAt: { type: "string", format: "date-time" },
    /** Null when no stop was recorded — see `live`. */
    endedAt: { type: ["string", "null"], format: "date-time" },
    live: { type: "boolean" },
    actionCount: { type: "integer" },
    /**
     * 🔴 How much the visit TOUCHED. Null when nothing was recorded — which is
     * a real state, not a zero: a visit that read nothing and a visit whose
     * recording failed look the same here, and the recording is best-effort by
     * design (T64.3 AC 8).
     */
    volume: {
      type: ["object", "null"],
      additionalProperties: false,
      required: [
        "recordsRead",
        "personalRecordsRead",
        "distinctModels",
        "requestCount",
        "durationMs",
      ],
      properties: {
        recordsRead: { type: "integer" },
        personalRecordsRead: { type: "integer" },
        distinctModels: { type: "integer" },
        requestCount: { type: "integer" },
        durationMs: { type: "integer" },
      },
    },
    recording: RECORDING,
  },
} as const;

const supportVisitActionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "action", "actionLabel", "actionLabelKey", "targetType", "targetId", "at"],
  properties: {
    id: { type: "string" },
    action: { type: "string" },
    actionLabel: {
      type: "string",
      description: "The action's name in the request's language, as the audit log's rows give it.",
    },
    actionLabelKey: { type: ["string", "null"] },
    targetType: { type: "string" },
    targetId: { type: ["string", "null"] },
    at: { type: "string", format: "date-time" },
    /**
     * Declared as an OPEN schema — `{}` — and the spelling was measured, not chosen (#949).
     *
     * 🔴 The union it replaces (`type: ["object","array","string","number","boolean","null"]`)
     * declares everything and serialises NOTHING: fast-json-stringify emits `{}` for an object
     * value and for an array, and passes scalars through. So the one shape this column exists to
     * carry was the one shape that never arrived.
     *
     * The obvious repair — `{ type: "object", additionalProperties: true }`, the idiom one module
     * over — is wrong here, and the measurement is why:
     *
     * | value                  | union (before) | `object` + `additionalProperties` | `{}` |
     * | ---------------------- | -------------- | --------------------------------- | ---- |
     * | `{ field, version }`   | `{}`           | faithful                          | faithful |
     * | `null`                 | `null`         | **`{}`**                          | `null` |
     * | `[1, 2]`               | `{}`           | **`{"0":1,"1":2}`**               | `[1, 2]` |
     * | `"text"`               | `"text"`       | **`{"0":"t","1":"e",…}`**         | `"text"` |
     *
     * `{ type: ["object","null"], additionalProperties: true }` is worse still: it THROWS on a
     * scalar, which is a 500 raised after the handler has returned.
     *
     * So `{}` — the only spelling that round-trips every JSON value this column may hold. It is
     * deliberately the shape #922 counts as unfiltered, and that is the trade: a bag whose
     * contents are decided by its writers cannot be declared, and emptying it is worse than
     * passing it through. `openValue` keeps the spelling and puts the trade in the published
     * document (#1096), where this comment could not.
     */
    metadata: openValue(OPEN_REASON.eventPayload),
  },
} as const;

/**
 * What the visit list can be sorted and bounded by.
 *
 * `AuditLog` is the model, because a visit IS its start row — there is no
 * `SupportVisit` table and the whole point of T64.2 is that there need not be.
 * The date range is what a reviewer actually asks for: "what happened while I
 * was away".
 */
export const supportVisitListContract = defineListContract({
  model: "AuditLog",
  // 🔴 The two volume aliases are answered by `SupportVisitStat`, not by the
  // audit row this contract's `model` names — the service routes them to an
  // inverted query before the contract resolves. Declared here anyway, and
  // deliberately: the contract is what a caller reads to learn what may be
  // asked, and a sort that worked but was undocumented would be a second,
  // private API.
  sortable: {
    startedAt: "createdAt",
    recordsRead: "createdAt",
    personalRecordsRead: "createdAt",
  },
  defaultSort: "-startedAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const listSupportVisitsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...supportVisitListContract.queryProperties,
    operatorId: { type: "string", maxLength: 64 },
    subjectId: { type: "string", maxLength: 64 },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
} as const;

export const supportVisitListResponseSchema = {
  type: "object",
  required: ["visits", "total", "page", "pageSize"],
  properties: {
    visits: { type: "array", items: supportVisitSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

export const supportVisitDetailResponseSchema = {
  type: "object",
  required: ["visit", "actions", "total", "page", "pageSize"],
  properties: {
    visit: supportVisitSchema,
    actions: { type: "array", items: supportVisitActionSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

export const visitIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["visitId"],
  properties: { visitId: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

export const supportVisitPageQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
} as const;
