import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { namedSchema } from "../named-schema.js";

/** The desk of the `chat_bots` module (D11 of #1470). */

export const chatBotUpdateListContract = defineListContract({
  model: "ChatBotUpdate",
  sortable: { receivedAt: "receivedAt", handledAt: "handledAt" },
  defaultSort: "-receivedAt",
});

const ID = { type: "string", minLength: 1, maxLength: 64 } as const;
export const CHAT_BOT_UPDATE_STATUSES = [
  "PENDING",
  "HANDLED",
  "FAILED",
  "KEPT",
  "UNHANDLED",
  "SETTLED",
] as const;

export const chatBotUpdateListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...paginationQueryProperties,
    ...chatBotUpdateListContract.queryProperties,
    channelId: ID,
    userId: ID,
    status: {
      type: "string",
      enum: [...CHAT_BOT_UPDATE_STATUSES],
      description:
        "`KEPT`: nothing could be done with it, such as a payment notice that names no open " +
        "transaction. `FAILED`: its handler failed on every try. `UNHANDLED`: no handler is " +
        "composed for the messenger, so nobody received it. `SETTLED`: an operator looked at a " +
        "failed or kept one and closed it.",
    },
  },
} as const;

const chatBotUpdateRowSchema = namedSchema("ChatBotUpdate", {
  type: "object",
  additionalProperties: false,
  required: [
    "id",
    "channelId",
    "updateId",
    "kind",
    "status",
    "attempts",
    "reason",
    "detail",
    "userId",
    "receivedAt",
    "handledAt",
  ],
  properties: {
    id: { type: "string" },
    channelId: { type: "string" },
    updateId: { type: "string", description: "The messenger's own id for it." },
    kind: { type: "string" },
    status: { type: "string", enum: [...CHAT_BOT_UPDATE_STATUSES] },
    attempts: { type: "integer" },
    reason: {
      type: ["string", "null"],
      description: "Why it failed or was kept, in the module's words.",
    },
    detail: {
      type: ["object", "null"],
      additionalProperties: false,
      description: "Of a kept payment notice: what it says was paid, and its references.",
      properties: {
        reference: { type: ["string", "null"] },
        amountMinor: { type: ["integer", "null"] },
        currencyCode: { type: ["string", "null"] },
        chargeId: { type: ["string", "null"] },
        providerChargeId: { type: ["string", "null"] },
      },
    },
    userId: { type: ["string", "null"] },
    receivedAt: { type: "string", format: "date-time" },
    handledAt: { type: ["string", "null"], format: "date-time" },
  },
} as const);

export const chatBotUpdateListResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["updates", "total", "page", "pageSize"],
  properties: {
    updates: {
      type: "array",
      items: chatBotUpdateRowSchema,
    },
    ...paginationMetaProperties,
  },
} as const;

export const chatBotChannelParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["channelId"],
  properties: { channelId: ID },
} as const;

export const chatBotWebhookResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["channelId", "dialect", "url", "proof"],
  properties: {
    channelId: { type: "string" },
    dialect: { type: "string" },
    url: { type: "string", description: "Where the messenger posts, without the secret." },
    proof: { type: "string", enum: ["header", "path"] },
  },
} as const;

export const chatBotUpdateParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: ID },
} as const;

export const chatBotUpdateActionResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["update"],
  properties: { update: chatBotUpdateRowSchema },
} as const;
