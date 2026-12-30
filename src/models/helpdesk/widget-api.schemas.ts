/**
 * Schemas of the chat widget's public API (#183 D3, livechat-technical §3.1):
 * everything under `/helpdesk/widgets/{key}`.
 *
 * 🔒 Two rules shape every schema here:
 *
 * - **No token anywhere but the header.** The visitor's token is read from
 *   `X-Helpdesk-Visitor` only. Every query string and body is closed
 *   (`additionalProperties: false`) and none has a `token`, so a token put in
 *   a URL or a form is refused (400) and never opens anything: a URL is kept by
 *   access logs, proxies and `Referer`.
 * - **Closed responses.** The serializer drops whatever a mapper did not name:
 *   no note, no `seq` beside the visitor's own thread position, no department,
 *   no assignee id, no address, no account.
 */
import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { widgetConfigSchema } from "./widget-config.schemas.js";
import { replyBodySchema, requesterMessageSchema } from "./requester.schemas.js";
import { namedSchema } from "../named-schema.js";

const BODY_MAX = 10_000;
const nullableDateTime = { type: ["string", "null"], format: "date-time" } as const;
const ID = { type: "string", minLength: 1, maxLength: 64 } as const;
const STATE = { type: "string", enum: ["online", "offline"] } as const;
/** Why it is offline, as a visitor may read it; absent while online. */
const OFFLINE_REASON = {
  type: "string",
  enum: ["outside_hours", "unavailable"],
  description:
    "`outside_hours`: the team's office hours are closed (see `opensAt`). `unavailable`: nobody can take a chat now (nobody available, the queue full, or the team switched off).",
} as const;
const OPENS_AT = {
  type: ["string", "null"],
  format: "date-time",
  description: "With `outside_hours`: when the office hours next open; null when they never do.",
} as const;

export const widgetKeyParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["key"],
  properties: {
    key: { type: "string", minLength: 1, maxLength: 64, description: "The widget's public key." },
  },
} as const;

export const widgetConversationParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["key", "id"],
  properties: { key: widgetKeyParamsSchema.properties.key, id: ID },
} as const;

export const widgetFileParamsSchema = widgetConversationParamsSchema;

/** The visitor's credential: the header, and nowhere else. */
export const visitorHeadersSchema = {
  type: "object",
  properties: {
    "x-helpdesk-visitor": {
      type: "string",
      maxLength: 4096,
      description:
        "The visitor token `POST /helpdesk/widgets/{key}/visitors` answered once; or, at a widget whose `identityMode` is `jwt`, the site's own signed token for its user (HS256, signed with the widget's secret, `aud` the widget's key, `sub` the site's user id, `exp` at most 10 minutes ahead). Missing, unknown, revoked, idle for more than 90 days, another widget's, a signed token refused for any reason, or a party the organisation banned: one 401. Never put it in a URL or a body.",
    },
  },
} as const;

export const widgetPageSchema = {
  type: "object",
  additionalProperties: false,
  required: ["widget", "availability"],
  properties: {
    widget: {
      type: "object",
      additionalProperties: false,
      required: ["key", "name", "organization", "identityMode", "config", "departments"],
      properties: {
        key: { type: "string" },
        name: { type: "string" },
        organization: {
          type: "object",
          additionalProperties: false,
          required: ["key", "name"],
          properties: { key: { type: "string" }, name: { type: "string" } },
        },
        identityMode: { type: "string", enum: ["anonymous", "instance_session", "jwt"] },
        config: widgetConfigSchema,
        departments: {
          type: "array",
          description: "The teams the pre-chat form offers; empty means no choice.",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "name"],
            properties: {
              id: { type: "string" },
              name: { type: "object", additionalProperties: { type: "string" } },
            },
          },
        },
      },
    },
    availability: {
      type: "object",
      additionalProperties: false,
      required: ["state", "departments"],
      description:
        "Whether a chat is taken now, as the helpdesk's chat routing judges it: inside the team's office hours, with an operator available (declared online, a live heartbeat, allowed to work it) who has room, or with the queue below its limit. Online, a chat starts and queues; offline, the widget shows the offline form. Each team in `departments`; overall, what a chat started without choosing a team gets: the widget's only team, else the organisation's unrouted queue. Kept up to 5 seconds per widget, and the answer is cacheable for 15.",
      properties: {
        state: STATE,
        reason: OFFLINE_REASON,
        opensAt: OPENS_AT,
        departments: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "state"],
            properties: {
              id: { type: "string" },
              state: STATE,
              reason: OFFLINE_REASON,
              opensAt: OPENS_AT,
            },
          },
        },
      },
    },
  },
} as const;

export const visitorStartBodySchema = {
  type: "object",
  additionalProperties: false,
  description:
    "Empty. A returning visitor sends its token in the `X-Helpdesk-Visitor` header, never here.",
  properties: {},
} as const;

export const visitorStartedSchema = {
  type: "object",
  additionalProperties: false,
  required: ["visitorId"],
  properties: {
    visitorId: { type: "string" },
    token: {
      type: "string",
      description:
        "Only when the visitor was created (201): keep it in the browser and send it in `X-Helpdesk-Visitor`. It is never answered again.",
    },
  },
} as const;

export const visitorConversationSchema = namedSchema("HelpdeskVisitorConversation", {
  type: "object",
  additionalProperties: false,
  required: [
    "id",
    "kind",
    "isOpen",
    "chat",
    "ticket",
    "createdAt",
    "lastMessageAt",
    "lastSeq",
    "unread",
  ],
  properties: {
    id: { type: "string" },
    kind: {
      type: "string",
      enum: ["chat", "ticket"],
      description: "`ticket`: nobody was online and the message became a ticket.",
    },
    isOpen: { type: "boolean" },
    chat: namedSchema("HelpdeskVisitorChat", {
      type: ["object", "null"],
      additionalProperties: false,
      required: ["state", "queuePosition", "agent", "endedAt", "rating"],
      properties: {
        state: { type: "string", enum: ["queued", "active", "ended"] },
        queuePosition: { type: ["integer", "null"], minimum: 1 },
        agent: {
          type: ["object", "null"],
          additionalProperties: false,
          required: ["name"],
          properties: { name: { type: ["string", "null"] } },
        },
        endedAt: nullableDateTime,
        rating: {
          type: ["object", "null"],
          additionalProperties: false,
          required: ["up"],
          properties: { up: { type: "boolean" } },
        },
      },
    }),
    ticket: {
      type: ["object", "null"],
      additionalProperties: false,
      required: ["number", "status"],
      properties: {
        number: { type: "integer" },
        status: { type: "string", enum: ["open", "awaiting_reply", "solved", "closed"] },
      },
    },
    createdAt: { type: "string", format: "date-time" },
    lastMessageAt: nullableDateTime,
    lastSeq: { type: "integer" },
    unread: { type: "integer" },
  },
} as const);

export const visitorConversationListSchema = {
  type: "object",
  additionalProperties: false,
  required: ["items", "total", "page", "pageSize"],
  properties: {
    items: { type: "array", items: visitorConversationSchema },
    ...paginationMetaProperties,
  },
} as const;

export const visitorConversationListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...paginationQueryProperties },
} as const;

export const openWidgetConversationBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["body", "clientMessageId"],
  properties: {
    body: { type: "string", minLength: 1, maxLength: BODY_MAX },
    clientMessageId: replyBodySchema.properties.clientMessageId,
    preChat: {
      type: "object",
      additionalProperties: false,
      description:
        "What the pre-chat form asked. `email` is required when nobody is online and the widget turns an offline message into a ticket.",
      properties: {
        name: { type: "string", minLength: 1, maxLength: 120 },
        email: { type: "string", format: "email", maxLength: 254 },
        phone: { type: "string", minLength: 3, maxLength: 32, pattern: "^[0-9+()\\- ]+$" },
        departmentId: { ...ID, description: "One of the widget's `departments`." },
      },
    },
    pageUrl: {
      type: "string",
      maxLength: 2048,
      description:
        "The page the chat started on. Kept as its origin and path; the query is dropped.",
    },
  },
} as const;

export const openedWidgetConversationSchema = {
  type: "object",
  additionalProperties: false,
  required: ["conversation", "message"],
  properties: {
    conversation: visitorConversationSchema,
    message: requesterMessageSchema,
  },
} as const;

export const widgetMessageBodySchema = replyBodySchema;

export const widgetReceiptBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  description:
    "Send the last receipt again every 30 s while the chat is open and on screen: it raises nothing and says the visitor is there, so an answer is not pushed or emailed.",
  properties: {
    deliveredSeq: {
      type: "integer",
      minimum: 0,
      maximum: 2_147_483_647,
      description: "The newest message the widget has received (its `seq`).",
    },
    readSeq: {
      type: "integer",
      minimum: 0,
      maximum: 2_147_483_647,
      description: "The newest message the visitor has seen; reading implies receiving.",
    },
  },
} as const;

export const widgetReceiptResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["deliveredSeq", "readSeq"],
  properties: { deliveredSeq: { type: "integer" }, readSeq: { type: "integer" } },
} as const;

export const widgetTypingBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["active"],
  properties: { active: { type: "boolean" } },
} as const;

export const widgetRatingBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["up"],
  properties: {
    up: { type: "boolean", description: "Thumbs up (true) or down (false)." },
    comment: { type: "string", minLength: 1, maxLength: 1000 },
  },
} as const;

export const widgetTranscriptBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    email: {
      type: "string",
      format: "email",
      maxLength: 254,
      description:
        "Where to send it, when the visitor has given no address yet; it is then kept. Once one is kept, only that one.",
    },
  },
} as const;

export const widgetAcceptedSchema = {
  type: "object",
  additionalProperties: false,
  required: ["accepted"],
  properties: { accepted: { type: "boolean", enum: [true] } },
} as const;

export const widgetRealtimeTicketSchema = {
  type: "object",
  additionalProperties: false,
  required: ["ticket", "expiresInSeconds", "topics"],
  properties: {
    ticket: { type: "string" },
    expiresInSeconds: { type: "integer" },
    topics: { type: "array", items: { type: "string" } },
  },
} as const;
