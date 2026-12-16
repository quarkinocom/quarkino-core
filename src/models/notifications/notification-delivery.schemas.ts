import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/**
 * The delivery log at the desk (#1470 D2): what the instance tried to send, to
 * whom, on which channel, and how it went. The log holds no message: the
 * rendered text travels in the queue's job and is gone with it, so there is
 * none to leave out, and the address is answered masked.
 */

export const deliveryListContract = defineListContract({
  model: "NotificationDelivery",
  sortable: { createdAt: "createdAt", sentAt: "sentAt" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt", "sentAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

const STATUSES = ["QUEUED", "SENT", "FAILED", "SKIPPED"] as const;

export const listDeliveriesQuerySchema = {
  type: "object",
  properties: {
    ...deliveryListContract.queryProperties,
    eventKey: { type: "string", minLength: 1, maxLength: 120 },
    channelKind: { type: "string", minLength: 1, maxLength: 40 },
    status: { type: "string", enum: STATUSES },
    userId: {
      type: "string",
      minLength: 1,
      maxLength: 40,
      description: "The account the message was for. There is no filter by address.",
    },
    isTest: { type: "boolean", description: "Only test sends, or none of them." },
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

const summaryProperties = {
  id: { type: "string" },
  eventKey: { type: "string" },
  channelKind: { type: "string" },
  channelType: { type: "string", description: "The provider type that carried it." },
  channelId: { type: ["string", "null"] },
  audience: { type: "string" },
  recipient: {
    type: "string",
    description: "The address, masked: enough to tell two apart, not to write to.",
  },
  recipientKind: { type: "string" },
  userId: { type: ["string", "null"] },
  locale: { type: "string" },
  status: { type: "string", enum: STATUSES },
  attempts: { type: "integer" },
  failureClass: { type: ["string", "null"] },
  isTest: { type: "boolean" },
  broadcastId: { type: ["string", "null"] },
  originType: { type: ["string", "null"] },
  originId: { type: ["string", "null"] },
  createdAt: { type: "string", format: "date-time" },
  sentAt: { type: ["string", "null"], format: "date-time" },
} as const;

const summaryRequired = Object.keys(summaryProperties);

export const deliverySummarySchema = {
  type: "object",
  required: summaryRequired,
  properties: summaryProperties,
} as const;

export const listDeliveriesResponseSchema = {
  type: "object",
  required: ["deliveries", "total", "page", "pageSize"],
  properties: {
    deliveries: { type: "array", items: deliverySummarySchema },
    ...paginationMetaProperties,
  },
} as const;

export const deliveryDetailSchema = {
  type: "object",
  required: [...summaryRequired, "error", "attemptLog"],
  properties: {
    ...summaryProperties,
    error: {
      type: ["string", "null"],
      description: "Why it failed, with any address in it masked.",
    },
    attemptLog: {
      type: "array",
      description: "Each try, in order: which channel, how it ended, what it cost.",
      items: {
        type: "object",
        required: [
          "routePosition",
          "attemptNumber",
          "channelType",
          "outcome",
          "failureClass",
          "error",
          "units",
          "costMinor",
          "currencyCode",
          "receiptState",
          "createdAt",
        ],
        properties: {
          routePosition: { type: "integer" },
          attemptNumber: { type: "integer" },
          channelType: { type: "string" },
          outcome: { type: "string" },
          failureClass: { type: ["string", "null"] },
          error: { type: ["string", "null"] },
          units: { type: "integer" },
          costMinor: { type: "integer" },
          currencyCode: { type: ["string", "null"] },
          receiptState: { type: "string" },
          createdAt: { type: "string", format: "date-time" },
        },
      },
    },
  },
} as const;

export const deliveryResponseSchema = {
  type: "object",
  required: ["delivery"],
  properties: { delivery: deliveryDetailSchema },
} as const;

export const deliveryParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 40 } },
  additionalProperties: false,
} as const;
