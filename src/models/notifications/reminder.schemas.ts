import {
  errorRef,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** The admin surface of the scheduled reminders (#1333). */

export { errorRef };

/** What an occurrence may say. A string column; these are the values the scheduler writes. */
export const REMINDER_OCCURRENCE_STATUSES = ["PENDING", "SENT", "SKIPPED", "CANCELLED"] as const;

/** The most offsets one reminder may carry: each is a scan per tick and a message per subject. */
export const REMINDER_OFFSETS_MAX = 6;
/** A year: the longest a reminder may wait on its anchor. */
export const REMINDER_OFFSET_MAX_MINUTES = 365 * 24 * 60;
/** The most occurrences one reminder may claim per scan, per offset. */
export const REMINDER_BATCH_LIMIT_MAX = 1000;

const reminderSchema = namedSchema("NotificationReminder", {
  type: "object",
  additionalProperties: false,
  required: [
    "key",
    "label",
    "description",
    "eventKey",
    "isEnabled",
    "offsetsMinutes",
    "usesOffsets",
    "batchLimit",
    "updatedAt",
  ],
  properties: {
    key: { type: "string", examples: ["order.unpaid"] },
    label: { type: "string" },
    description: { type: ["string", "null"] },
    eventKey: {
      type: "string",
      description: "The notification event it sends: its templates and routes are that event's.",
      examples: ["order.unpaid_reminder"],
    },
    isEnabled: { type: "boolean" },
    offsetsMinutes: {
      type: "array",
      items: { type: "integer" },
      description:
        "How long from its anchor each message is due, in minutes, ascending. Whether that is " +
        "after the anchor (an order was placed) or before it (a membership ends) is the " +
        "reminder's own: its description says which.",
      examples: [[60, 1440]],
    },
    usesOffsets: {
      type: "boolean",
      description:
        "False for a reminder that keeps its own timing (the hold reminder reads the shop's " +
        "notice setting): it can be switched, and its offsets cannot be set.",
    },
    batchLimit: { type: "integer" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

export const reminderListResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["reminders"],
  properties: { reminders: { type: "array", items: reminderSchema } },
} as const;

export const reminderResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["reminder"],
  properties: { reminder: reminderSchema },
} as const;

export const reminderKeyParamsSchema = {
  type: "object",
  required: ["key"],
  properties: { key: { type: "string", minLength: 1, maxLength: 120 } },
  additionalProperties: false,
} as const;

export const updateReminderBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    isEnabled: { type: "boolean" },
    offsetsMinutes: {
      type: "array",
      maxItems: REMINDER_OFFSETS_MAX,
      items: { type: "integer", minimum: 1, maximum: REMINDER_OFFSET_MAX_MINUTES },
    },
    batchLimit: { type: "integer", minimum: 1, maximum: REMINDER_BATCH_LIMIT_MAX },
  },
} as const;

/** One reminder's occurrences, newest first. */
export const reminderOccurrenceListContract = defineListContract({
  model: "NotificationReminderOccurrence",
  sortable: { createdAt: "createdAt", dueAt: "dueAt" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const reminderOccurrenceListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...reminderOccurrenceListContract.queryProperties,
    ...paginationQueryProperties,
    status: { type: "string", enum: [...REMINDER_OCCURRENCE_STATUSES] },
  },
} as const;

export const reminderOccurrenceListResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["occurrences", "total", "page", "pageSize"],
  properties: {
    occurrences: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "id",
          "subjectType",
          "subjectId",
          "offsetMinutes",
          "dueAt",
          "status",
          "reason",
          "sentAt",
          "createdAt",
        ],
        properties: {
          id: { type: "string" },
          subjectType: { type: "string", examples: ["order"] },
          subjectId: { type: "string" },
          offsetMinutes: { type: "integer" },
          dueAt: { type: "string", format: "date-time" },
          status: { type: "string", enum: [...REMINDER_OCCURRENCE_STATUSES] },
          reason: {
            type: ["string", "null"],
            description: "Why it was skipped or cancelled. Null while pending and once sent.",
          },
          sentAt: { type: ["string", "null"], format: "date-time" },
          createdAt: { type: "string", format: "date-time" },
        },
      },
    },
    ...paginationMetaProperties,
  },
} as const;
