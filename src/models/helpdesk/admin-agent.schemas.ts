/**
 * The operator's own place on the helpdesk (#182 C8, D-011 §5.5, §9.1):
 * `/admin/helpdesk/me`, its heartbeat and its status, and a department's
 * routing settings, `/admin/helpdesk/departments/{id}/settings`.
 *
 * `/me` describes the caller and nobody else: no other operator's status or
 * presence is answered here.
 */

import {
  chatSettingsBodyProperties,
  chatSettingsResponseProperties,
} from "./chat-routing.schemas.js";
import { namedSchema } from "../named-schema.js";

/** What an operator declares (`HelpdeskAgentProfile.status`). */
export const AGENT_STATUSES = ["ONLINE", "AWAY", "OFFLINE"] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

const nullableDateTime = { type: ["string", "null"], format: "date-time" } as const;

/** Where a chat limit comes from (`capacity.ts`). */
export const CHAT_LIMIT_SOURCES = ["own", "team", "default"] as const;

export const chatLimitSourceSchema = {
  type: "string",
  enum: [...CHAT_LIMIT_SOURCES],
  description:
    "`own`: the operator's own limit. `team`: none of their own, the team's. `default`: neither, 3.",
} as const;

/** A live chat's limit in one place, and where it comes from (#183). */
const chatLimitSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    limit: { type: "integer", minimum: 1, description: "The most live chats served at once." },
    limitSource: chatLimitSourceSchema,
  },
  required: ["limit", "limitSource"],
} as const;

/** A team as its people know it. */
export const localeMap = {
  type: "object",
  additionalProperties: { type: "string" },
  description: "Locale → label, as the department names itself.",
} as const;

const agentSchema = namedSchema("HelpdeskAgent", {
  type: "object",
  additionalProperties: false,
  properties: {
    userId: { type: "string" },
    organizationId: { type: "string", description: "The acting organisation." },
    status: {
      type: "string",
      enum: [...AGENT_STATUSES],
      description: "What the operator declared here; OFFLINE until they first declare one.",
    },
    statusChangedAt: {
      ...nullableDateTime,
      description: "When the status last changed; null before the first declaration.",
    },
    displayName: { type: ["string", "null"] },
    present: {
      type: "boolean",
      description: "A heartbeat is live: one was posted within `heartbeat.ttlSeconds`.",
    },
    lastHeartbeatAt: {
      ...nullableDateTime,
      description: "The live heartbeat's time; null when absent.",
    },
    available: {
      type: "boolean",
      description:
        "Routing may hand them a conversation: ONLINE, present, and holding `helpdesk:work` here. A team member also needs that team to route automatically.",
    },
    heartbeat: {
      type: "object",
      additionalProperties: false,
      description:
        "The cadence a client keeps: post every `intervalSeconds`; one lasts `ttlSeconds`.",
      properties: {
        intervalSeconds: { type: "integer" },
        ttlSeconds: { type: "integer" },
      },
      required: ["intervalSeconds", "ttlSeconds"],
    },
    departments: {
      type: "array",
      description:
        "The active teams the operator is on here, in their order (at most what one person is on).",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          id: { type: "string" },
          key: { type: "string" },
          name: localeMap,
          isLead: { type: "boolean" },
          chat: {
            ...chatLimitSchema,
            description:
              "Their limit for a chat of this team: their own, else the team's, else 3 (#183).",
          },
        },
        required: ["id", "key", "name", "isLead", "chat"],
      },
    },
    chat: {
      type: "object",
      additionalProperties: false,
      description:
        "Their live chats here (#183): how many they serve now, their own limit (null: none, a team's or 3 applies, set by a lead with `helpdesk:configure`), and the limit for a chat with no team. A team's is on each of `departments`.",
      properties: {
        load: { type: "integer", minimum: 0 },
        own: { type: ["integer", "null"] },
        ...chatLimitSchema.properties,
      },
      required: ["load", "own", "limit", "limitSource"],
    },
  },
  required: [
    "userId",
    "organizationId",
    "status",
    "statusChangedAt",
    "displayName",
    "present",
    "lastHeartbeatAt",
    "available",
    "heartbeat",
    "departments",
    "chat",
  ],
} as const);

export const agentResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { agent: agentSchema },
  required: ["agent"],
} as const;

export const agentStatusBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: { status: { type: "string", enum: [...AGENT_STATUSES] } },
  required: ["status"],
} as const;

// --- a department's routing settings -----------------------------------------

/** A strategy key: what `helpdeskRoutingStrategies` keys its entries by. */
const STRATEGY_KEY = { type: "string", pattern: "^[a-z][a-z0-9_]*$", maxLength: 64 } as const;

export const departmentSettingsParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
  required: ["id"],
} as const;

export const departmentSettingsResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    settings: namedSchema("HelpdeskDepartmentSettings", {
      type: "object",
      additionalProperties: false,
      properties: {
        departmentId: { type: "string" },
        routingStrategy: {
          ...STRATEGY_KEY,
          description: "How the team's queue is handed out; `manual` until it is set.",
        },
        ...chatSettingsResponseProperties,
        updatedAt: {
          ...nullableDateTime,
          description: "When they were last written; null while the team has never had any.",
        },
      },
      required: [
        "departmentId",
        "routingStrategy",
        "officeHours",
        "maxQueueLength",
        "maxConcurrentChats",
        "updatedAt",
      ],
    }),
    strategies: {
      type: "array",
      description:
        "The strategies this instance composes, the built-in ones first (`manual`, `round_robin`, `least_loaded`): what `routingStrategy` may be set to. A handful, never paged.",
      items: STRATEGY_KEY,
    },
  },
  required: ["settings", "strategies"],
} as const;

export const departmentSettingsBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: { routingStrategy: STRATEGY_KEY, ...chatSettingsBodyProperties },
  required: ["routingStrategy"],
} as const;
