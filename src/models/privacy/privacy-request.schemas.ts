import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";

/**
 * The privacy requests an operator can see (#1470 D10): a person's request for
 * a copy of their data, and an erasure a legal retention obligation postponed.
 * Read only.
 */

const STATUSES = ["PENDING", "BUILDING", "READY", "FAILED", "EXPIRED", "DISCHARGED"] as const;

export const listPrivacyRequestsQuerySchema = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["export", "erasure"] },
    status: {
      type: "string",
      enum: STATUSES,
      description:
        "An export is PENDING, BUILDING, READY, FAILED or EXPIRED; a postponed erasure is " +
        "PENDING until it is carried out and DISCHARGED after.",
    },
    userId: { type: "string", minLength: 1, maxLength: 40 },
    dueBefore: {
      type: "string",
      format: "date-time",
      description: "Requests whose due date is before this instant.",
    },
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

export const privacyRequestSchema = {
  type: "object",
  required: [
    "id",
    "kind",
    "userId",
    "subject",
    "status",
    "requestedAt",
    "dueAt",
    "completedAt",
    "overdue",
    "documentNumber",
  ],
  properties: {
    id: { type: "string" },
    kind: { type: "string", enum: ["export", "erasure"] },
    userId: {
      type: ["string", "null"],
      description: "The person. Null once an erasure has removed the account.",
    },
    subject: {
      type: ["string", "null"],
      description: "The address a postponed erasure was asked for, masked. Null on an export.",
    },
    status: { type: "string", enum: STATUSES },
    requestedAt: { type: "string", format: "date-time" },
    dueAt: {
      type: ["string", "null"],
      format: "date-time",
      description:
        "An erasure: when the retention obligation ends and it is carried out. An export: when " +
        "the built file stops being collectable. Null on an export that is not built yet.",
    },
    completedAt: {
      type: ["string", "null"],
      format: "date-time",
      description: "When the export was built, or the erasure carried out.",
    },
    overdue: {
      type: "boolean",
      description: "An erasure that was due and has not been carried out.",
    },
    documentNumber: {
      type: ["string", "null"],
      description: "The retained document that postponed an erasure; null on an export.",
    },
  },
} as const;

export const listPrivacyRequestsResponseSchema = {
  type: "object",
  required: ["requests", "total", "page", "pageSize"],
  properties: {
    requests: { type: "array", items: privacyRequestSchema },
    ...paginationMetaProperties,
  },
} as const;
