/**
 * "Who can take this?" (#183): `GET /admin/helpdesk/operators`, the picker of
 * the desk's transfer and assignment dialogs.
 *
 * An operator is named and nothing more: no address, no phone, no account
 * field beyond the name. What is said of them is what the transfer and the
 * assignment decide with, so the dialog offers what the action accepts.
 */
import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { AGENT_STATUSES, chatLimitSourceSchema, localeMap } from "./admin-agent.schemas.js";

const ID_PATTERN = "^[A-Za-z0-9_-]{1,64}$";

export const operatorListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    conversationId: {
      type: "string",
      pattern: ID_PATTERN,
      description:
        "The conversation to hand over: its team decides who may work it, unless `departmentId` names another.",
    },
    departmentId: {
      type: "string",
      pattern: ID_PATTERN,
      description:
        "The team it would end up in (a transfer's `toDepartmentId`, an assignment's `departmentId`). Absent: the conversation's team; with neither, a conversation with no team.",
    },
    ...paginationQueryProperties,
  },
} as const;

const operatorRowSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    firstName: { type: ["string", "null"] },
    lastName: { type: ["string", "null"] },
    displayName: {
      type: ["string", "null"],
      description: "What visitors see them as here; null shows their first name.",
    },
    status: {
      type: "string",
      enum: [...AGENT_STATUSES],
      description: "What they declared in this organisation; OFFLINE until they first declare one.",
    },
    present: { type: "boolean", description: "A heartbeat of theirs is live here." },
    takesChatNow: {
      type: "boolean",
      description:
        "Whether a transfer to them is taken now: ONLINE, present, able to work it there and under their limit (`chat.limit`). False is the transfer's 422 `helpdesk.transfer_target_unavailable`.",
    },
    chat: {
      type: "object",
      additionalProperties: false,
      description:
        "The live chats they serve in the organisation, against the limit routing and a claim count: their own, else the team's, else 3.",
      properties: {
        load: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1 },
        limitSource: chatLimitSourceSchema,
      },
      required: ["load", "limit", "limitSource"],
    },
  },
  required: [
    "id",
    "firstName",
    "lastName",
    "displayName",
    "status",
    "present",
    "takesChatNow",
    "chat",
  ],
} as const;

export const operatorListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    operators: {
      type: "array",
      items: operatorRowSchema,
      description:
        "Whoever may work it there: everyone listed, an assignment accepts from a holder of `helpdesk:assign`; anyone else, it refuses. An agent handing over the chat they serve is held to `takesChatNow`.",
    },
    departmentId: {
      type: ["string", "null"],
      description: "The team they were chosen for; null: a conversation with no team.",
    },
    team: {
      type: ["object", "null"],
      additionalProperties: false,
      description: "For a team: whether a transfer to the team itself is taken now.",
      properties: {
        id: { type: "string" },
        takesChatNow: {
          type: "boolean",
          description:
            "Somebody on it other than the caller can take a chat now. False is the transfer's 422 on `toDepartmentId`.",
        },
      },
      required: ["id", "takesChatNow"],
    },
    ...paginationMetaProperties,
  },
  required: ["operators", "departmentId", "team", "total", "page", "pageSize"],
} as const;

/** `PUT /admin/helpdesk/operators/{userId}/chat-limit` (#183): an operator's own chat limit. */
export const operatorParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["userId"],
  properties: { userId: { type: "string", pattern: ID_PATTERN } },
} as const;

export const chatLimitBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["maxConcurrentChats"],
  properties: {
    maxConcurrentChats: {
      type: ["integer", "null"],
      minimum: 1,
      maximum: 100,
      description:
        "How many live chats they serve at once in this organisation, whatever team a chat comes from. Null: none of their own; routing, a claim and a transfer take the team's limit, else 3.",
    },
  },
} as const;

export const chatLimitResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    chatLimit: {
      type: "object",
      additionalProperties: false,
      properties: {
        userId: { type: "string" },
        maxConcurrentChats: {
          type: ["integer", "null"],
          description: "Their own limit as now stored; null: the team's, else 3.",
        },
        updatedAt: { type: "string", format: "date-time" },
      },
      required: ["userId", "maxConcurrentChats", "updatedAt"],
    },
  },
  required: ["chatLimit"],
} as const;

/** A team to move a conversation to, or the one it was moved to. */
export const teamNameSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: { type: "string" }, name: localeMap },
  required: ["id", "name"],
} as const;

export const helpdeskTeamListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { departments: { type: "array", items: teamNameSchema } },
  required: ["departments"],
} as const;
