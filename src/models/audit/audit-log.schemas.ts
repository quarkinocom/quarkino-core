import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { actorSchema, OPEN_REASON, openValue } from "../common.schemas.js";
/** JSON schemas for the admin audit-log API. */

const auditLogSchema = {
  type: "object",
  required: ["id", "action", "actionLabel", "actionLabelKey", "targetType", "createdAt"],
  properties: {
    id: { type: "string" },
    actorId: { type: ["string", "null"] },
    // Beside the id, never instead of it (#545): a client that learned to live
    // without a name keeps working, and one that wants it stops needing a
    // request per row.
    actor: actorSchema,
    impersonatorId: {
      type: ["string", "null"],
      description: "The operator acting as the actor, in a support visit; null otherwise.",
    },
    impersonator: actorSchema,
    action: { type: "string" },
    // The action's name in the language of the request, and the message it came
    // from: null when it is the declared label or the key itself (#20 D14).
    actionLabel: { type: "string", examples: ["User deactivate"] },
    actionLabelKey: { type: ["string", "null"], examples: ["kernel_audit.user.deactivate"] },
    targetType: { type: "string" },
    targetId: { type: ["string", "null"] },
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
    createdAt: { type: "string", format: "date-time" },
  },
} as const;

/**
 * What the audit trail can be sorted and bounded by (#544 T544.3).
 *
 * A date range matters more here than anywhere else: "what happened between
 * these two dates" is the question an audit log exists to answer, and until now
 * it could only be answered by paging.
 */
export const auditListContract = defineListContract({
  model: "AuditLog",
  sortable: { createdAt: "createdAt" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  // Wired in M64 T64.2, and the reason is consistency rather than ambition.
  // The support-visit review reads the same table through a second contract,
  // and it is new — so by T62.3's own rule it is wired at the moment it is
  // written rather than added to the debt map. Leaving THIS one unwired would
  // then mean `createdFrom=1405-01-01` bounded by Persian days on one endpoint
  // and by Gregorian days on the other, over the same rows. One model, one
  // answer: `AuditLog` leaves the debt map, truthfully.
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const listAuditLogsQuerySchema = {
  type: "object",
  properties: {
    ...auditListContract.queryProperties,
    actorId: { type: "string" },
    action: { type: "string", examples: ["user.deactivate"] },
    targetType: { type: "string", examples: ["user", "setting"] },
    targetId: {
      type: "string",
      minLength: 1,
      maxLength: 200,
      description:
        "Only entries about this record: its id, or its key for a record addressed by one. With " +
        "`targetType`, since two types may use the same key.",
    },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;

/**
 * One entry, with what the list leaves out: the organisation it was recorded in
 * and the operator who acted as the actor, when somebody did (#1470 D15).
 */
export const auditLogResponseSchema = {
  type: "object",
  required: ["log"],
  properties: {
    log: {
      type: "object",
      required: [...auditLogSchema.required, "organizationId", "impersonatorId"],
      properties: {
        ...auditLogSchema.properties,
        organizationId: { type: "string" },
      },
    },
  },
} as const;

export const auditLogParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 40 } },
  additionalProperties: false,
} as const;

export const auditLogListResponseSchema = {
  type: "object",
  required: ["logs", "total", "page", "pageSize"],
  properties: {
    logs: { type: "array", items: auditLogSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

export const auditActionsResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["actions", "actionLabels", "targetTypes"],
  properties: {
    actions: {
      type: "array",
      items: { type: "string" },
      description:
        "Every action this instance records, as `action` filters it. A row names its own in `actionLabel`.",
    },
    actionLabels: {
      type: "array",
      description:
        "The same actions in the same order, each with the name a row gives it in the request's " +
        "language.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["action", "actionLabel", "actionLabelKey"],
        properties: {
          action: { type: "string", examples: ["user.deactivate"] },
          actionLabel: { type: "string", examples: ["User deactivate"] },
          actionLabelKey: { type: ["string", "null"], examples: ["kernel_audit.user.deactivate"] },
        },
      },
    },
    targetTypes: {
      type: "array",
      items: { type: "string" },
      description:
        "The kinds of record the kernel files an entry against, as `targetType` filters them. A " +
        "module may use one more of its own.",
    },
  },
} as const;
