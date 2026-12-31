/**
 * Broadcasts at the desk (M81 T81.17): `/admin/broadcasts`.
 *
 * One rule shapes the request schemas: whether an announcement is a service
 * message or marketing is the operator's legal question (Q81.4). The more
 * comfortable choice is marketing, the one that asks consent and carries the
 * way out, so it is the default (F-540); `service` is chosen on purpose, and
 * says so with `confirmService: true`.
 */
import {
  actorSchema,
  openResponse,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { cursorPageSchema, cursorQueryProperties } from "../../utils/cursor.js";
import { defineListContract } from "../../utils/list-query.js";
import { namedSchema } from "../named-schema.js";

/** What the list can be sorted and bounded by. */
export const broadcastListContract = defineListContract({
  model: "Broadcast",
  sortable: { createdAt: "createdAt", title: "title", status: "status" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["title"],
});

const STATUSES = ["DRAFT", "QUEUED", "SENDING", "SENT", "CANCELLED", "FAILED"] as const;
const CLASSES = ["service", "marketing"] as const;

/** The longest text one locale of a broadcast holds. A kind's own limit is its provider's. */
export const BROADCAST_TEXT_MAX = 4000;
export const BROADCAST_TITLE_MAX = 200;
/** The most locales one broadcast is written in. */
export const BROADCAST_MAX_LOCALES = 20;

const INSTANT = { type: "string", format: "date-time" } as const;
const NULLABLE_INSTANT = { type: ["string", "null"], format: "date-time" } as const;
const localePattern = "^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$";

const buttonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    text: { type: "string", minLength: 1, maxLength: 64 },
    url: { type: "string", minLength: 1, maxLength: 2048 },
    data: { type: "string", minLength: 1, maxLength: 64 },
  },
  required: ["text"],
} as const;

const localeContentSchema = namedSchema("BroadcastContent", {
  type: "object",
  additionalProperties: false,
  properties: {
    text: {
      type: "string",
      minLength: 1,
      maxLength: BROADCAST_TEXT_MAX,
      description:
        "What is said, as written: plain text, with its line breaks. It is never markup: a " +
        "tag or a `*` in it reaches the person as typed.",
    },
    subject: {
      type: "string",
      minLength: 1,
      maxLength: 200,
      description:
        "The title, for a kind that has one (an email's subject, a push's, an inbox row's): " +
        "required there, refused on `sms` and `chat`.",
    },
    assetId: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description: "`chat` only: one asset sent with the message.",
    },
    buttons: {
      type: "array",
      maxItems: 8,
      items: buttonSchema,
      description:
        "`chat` only: at most eight, each with a label and exactly one of `url` (http or " +
        "https) and `data` (at most 64 bytes).",
    },
  },
  required: ["text"],
} as const);

const contentSchema = {
  type: "object",
  minProperties: 1,
  maxProperties: BROADCAST_MAX_LOCALES,
  propertyNames: { pattern: localePattern },
  additionalProperties: localeContentSchema,
  description:
    "The content per locale, keyed by locale. The instance's default locale is required: it " +
    "is what a person of a locale not written here is sent.",
} as const;

const audienceBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: {
      type: "string",
      minLength: 1,
      maxLength: 80,
      description: "One of `availableAudiences` on the list: a key a composed module declares.",
    },
    params: {
      type: "object",
      additionalProperties: true,
      maxProperties: 20,
      description: "What the audience takes, as it documents: `{ provider }` for `with_identity`.",
    },
  },
  required: ["key"],
} as const;

const bodyProperties = {
  title: {
    type: "string",
    minLength: 1,
    maxLength: BROADCAST_TITLE_MAX,
    description: "For operators: what the list names it by. Never sent to anybody.",
  },
  channelId: {
    type: "string",
    minLength: 1,
    maxLength: 64,
    description: "The notification channel it goes through. Active, and of a composed provider.",
  },
  audience: audienceBodySchema,
  class: {
    type: "string",
    enum: CLASSES,
    description:
      "`service`: about the service a person already uses; no consent is asked. " +
      "`marketing`: reaches only a person whose marketing consent is recorded, and carries " +
      "the link that withdraws it. The default. `service` is accepted only with " +
      "`confirmService: true` (422 otherwise) and answers to nothing but the rules of a " +
      "transactional message: it asks no consent and carries no way out, so it is never an " +
      "advertisement.",
  },
  confirmService: {
    type: "boolean",
    description:
      'The operator\'s answer to "does this message sell anything?": `true` says it does ' +
      "not, and is required whenever `class` is `service`. Not stored.",
  },
  content: contentSchema,
  scheduledAt: {
    ...NULLABLE_INSTANT,
    description:
      "When the fan-out may start, once sent. Null: at once. A time already past: at once.",
  },
} as const;

export const createBroadcastBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: bodyProperties,
  required: ["title", "channelId", "audience", "content"],
} as const;

export const updateBroadcastBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: bodyProperties,
} as const;

export const previewBroadcastBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    locale: {
      type: "string",
      pattern: localePattern,
      maxLength: 35,
      description: "The locale to preview. Omitted: the instance's default.",
    },
  },
} as const;

export const broadcastIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
  required: ["id"],
} as const;

const countsSchema = namedSchema("BroadcastCounts", {
  type: "object",
  additionalProperties: false,
  description:
    "Until the broadcast ends, read from its deliveries at the moment of the request. Once it " +
    "is `SENT`, `CANCELLED` or `FAILED` and none of its deliveries waits, the counts it ended " +
    "with, kept on the broadcast: they outlive the delivery log's retention, which purges the " +
    "deliveries themselves. `total` is the sum of the next four.",
  properties: {
    total: { type: "integer" },
    sent: { type: "integer", description: "A provider accepted it." },
    failed: { type: "integer", description: "Tried, and could not be delivered." },
    skipped: {
      type: "integer",
      description:
        "Passed over without a try: no consent, switched off by the person, not reachable on " +
        "the channel, or stopped by a cancel.",
    },
    pending: { type: "integer", description: "Written, and waiting to be sent." },
    final: {
      type: "boolean",
      description:
        "True: the counts the broadcast ended with, kept on it, which no longer change. " +
        "False: its deliveries' as they stand now.",
    },
  },
  required: ["total", "sent", "failed", "skipped", "pending", "final"],
} as const);

const broadcastSchema = namedSchema("Broadcast", {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    status: {
      type: "string",
      enum: STATUSES,
      description:
        "`DRAFT`: edited freely, reaches nobody. `QUEUED`: sent, waiting for its fan-out or " +
        "for `scheduledAt`. `SENDING`: deliveries are being written and sent. `SENT`: none is " +
        "pending. `CANCELLED`: stopped; what had gone, had gone. `FAILED`: the fan-out could " +
        "not go on (`failure` says why); what it had enqueued is still sent.",
    },
    class: { type: "string", enum: CLASSES },
    channelId: { type: "string" },
    channelKind: { type: "string", description: "The channel's kind when the draft was saved." },
    audience: {
      type: "object",
      additionalProperties: false,
      properties: {
        key: { type: "string" },
        params: openResponse(
          "an audience's parameters follow the audience a module declares, which checks them on write",
        ),
        available: {
          type: "boolean",
          description: "False once no composed module declares the key: it cannot be sent.",
        },
        label: {
          type: ["string", "null"],
          description: "In the request's language. Null once nothing here declares the audience.",
        },
      },
      required: ["key", "params", "available", "label"],
    },
    content: contentSchema,
    scheduledAt: NULLABLE_INSTANT,
    counts: countsSchema,
    failure: { type: ["string", "null"] },
    createdById: { type: "string" },
    createdBy: actorSchema,
    sentById: { type: ["string", "null"] },
    sentBy: actorSchema,
    cancelledById: { type: ["string", "null"] },
    cancelledBy: actorSchema,
    queuedAt: NULLABLE_INSTANT,
    startedAt: NULLABLE_INSTANT,
    finishedAt: NULLABLE_INSTANT,
    cancelledAt: NULLABLE_INSTANT,
    createdAt: INSTANT,
    updatedAt: INSTANT,
  },
  required: [
    "id",
    "title",
    "status",
    "class",
    "channelId",
    "channelKind",
    "audience",
    "content",
    "scheduledAt",
    "counts",
    "failure",
    "createdById",
    "createdBy",
    "sentById",
    "sentBy",
    "cancelledById",
    "cancelledBy",
    "queuedAt",
    "startedAt",
    "finishedAt",
    "cancelledAt",
    "createdAt",
    "updatedAt",
  ],
} as const);

export const broadcastResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { broadcast: broadcastSchema },
  required: ["broadcast"],
} as const;

export const broadcastDetailResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    broadcast: broadcastSchema,
    skippedByReason: {
      type: ["array", "null"],
      description:
        "The people passed over (`counts.skipped`), counted by the reason their delivery " +
        "records, most first. Null once the delivery log's retention has purged any of them: " +
        "the total is kept, the reasons are not.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: { reason: { type: ["string", "null"] }, count: { type: "integer" } },
        required: ["reason", "count"],
      },
    },
  },
  required: ["broadcast", "skippedByReason"],
} as const;

export const broadcastMessageQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    locale: {
      type: "string",
      pattern: localePattern,
      maxLength: 35,
      description: "The locale of the message. Omitted: the instance's default.",
    },
  },
} as const;

export const broadcastMessageResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    message: {
      type: "object",
      additionalProperties: false,
      properties: {
        channelKind: { type: "string" },
        locale: {
          type: "string",
          description:
            "Whose content it is: the default locale's where the one asked for has none.",
        },
        subject: {
          type: ["string", "null"],
          description:
            "An email's subject, a push's or an inbox row's title. Null for `sms`, `chat`.",
        },
        text: {
          type: ["string", "null"],
          description:
            "The message as plain text; for a gateway that holds the words itself, the values " +
            "it is sent, one to a line. Null when `refusal` is set.",
        },
        html: { type: ["string", "null"], description: "An email's HTML. Null for other kinds." },
        buttons: { type: "array", maxItems: 8, items: buttonSchema },
        assetId: { type: ["string", "null"] },
        refusal: {
          type: ["string", "null"],
          description: "Why no recipient would be sent this message, as their delivery records it.",
        },
      },
      required: [
        "channelKind",
        "locale",
        "subject",
        "text",
        "html",
        "buttons",
        "assetId",
        "refusal",
      ],
    },
  },
  required: ["message"],
} as const;

export const broadcastListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...broadcastListContract.queryProperties,
    ...paginationQueryProperties,
    status: { type: "string", enum: STATUSES, description: "Only broadcasts in this status." },
  },
} as const;

export const broadcastListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    broadcasts: { type: "array", items: broadcastSchema },
    availableAudiences: {
      type: "array",
      description:
        "Every audience a broadcast can be sent to on this instance: the ones its composed " +
        "modules declare.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          key: { type: "string" },
          label: { type: "string", description: "In the request's language." },
          labelKey: {
            type: ["string", "null"],
            description: "The message `label` came from; null when it is a literal.",
          },
          description: { type: "string", description: "In the request's language." },
          descriptionKey: {
            type: ["string", "null"],
            description: "The message `description` came from; null when it is a literal.",
          },
          takesParams: { type: "boolean" },
          paramOptions: {
            type: "object",
            description:
              "The values a parameter can take, by the parameter's name, with a label in the " +
              "request's language: `provider` of `with_identity` is the identity providers " +
              "composed here. A parameter not named takes what `description` says.",
            additionalProperties: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  value: { type: "string" },
                  label: { type: "string" },
                  labelKey: { type: "string", description: "The message `label` came from." },
                },
                required: ["value", "label"],
              },
            },
          },
        },
        required: [
          "key",
          "label",
          "labelKey",
          "description",
          "descriptionKey",
          "takesParams",
          "paramOptions",
        ],
      },
    },
    ...paginationMetaProperties,
  },
  required: ["broadcasts", "availableAudiences", "total", "page", "pageSize"],
} as const;

const estimateSchema = {
  type: "object",
  additionalProperties: false,
  description:
    "What sending to the whole audience costs. `costMinor` is `recipients` times the price of " +
    "one unit on the channel, times `unitsPerMessage` where the unit is a part of a text " +
    "message. The parts are counted from the default locale's text through the class's copy; " +
    "a person who reads another locale is sent that locale's text, which may run to more or " +
    "fewer parts, a marketing message's opt-out link is each person's own (the operator's is " +
    "the one measured), and a person passed over costs nothing. Null where the kind is not " +
    "metered or the channel states no price: null is not zero.",
  properties: {
    recipients: {
      type: "integer",
      description: "The accounts the audience holds now. Not how many will be sent to.",
    },
    metered: { type: "boolean" },
    unitCostMinor: { type: ["integer", "null"] },
    unitKind: { type: ["string", "null"] },
    currencyCode: { type: ["string", "null"] },
    unitsPerMessage: {
      type: ["integer", "null"],
      minimum: 1,
      description:
        "The parts one text message is sent as: GSM-7 at 160 characters to one part and 153 to " +
        "each of several (an extension character such as `€` counts two), anything else as " +
        "UCS-2 at 70 and 67. Counted here, with no call to the gateway. Null for any kind but a " +
        "text message, or where the copy does not render.",
    },
    costMinor: { type: ["integer", "null"] },
  },
  required: [
    "recipients",
    "metered",
    "unitCostMinor",
    "unitKind",
    "currencyCode",
    "unitsPerMessage",
    "costMinor",
  ],
} as const;

export const broadcastPreviewResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    preview: {
      type: "object",
      additionalProperties: false,
      properties: {
        status: {
          type: "string",
          enum: ["QUEUED", "SKIPPED"],
          description: "`SKIPPED` with `error`: the reason a recipient's delivery would record.",
        },
        channelKind: { type: "string" },
        locale: { type: "string" },
        destination: {
          type: "string",
          description: "Where the operator receives it: their own address or account.",
        },
        error: { type: "string" },
      },
      required: ["status", "channelKind", "locale", "destination"],
    },
    estimate: estimateSchema,
  },
  required: ["preview", "estimate"],
} as const;

export const broadcastSendResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    broadcast: broadcastSchema,
    audienceCount: {
      type: "integer",
      description: "The audience's size when it was sent, as the audit entry records it.",
    },
  },
  required: ["broadcast", "audienceCount"],
} as const;

export const broadcastCancelResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    broadcast: broadcastSchema,
    cancelled: {
      type: "boolean",
      description: "False when it was already cancelled: nothing changed.",
    },
    stopped: { type: "integer", description: "Deliveries that were waiting and will not go." },
  },
  required: ["broadcast", "cancelled", "stopped"],
} as const;

export const broadcastDeliveriesQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...cursorQueryProperties,
    status: {
      type: "string",
      enum: ["FAILED", "SKIPPED"],
      default: "FAILED",
      description: "`FAILED` (the default): tried and not delivered. `SKIPPED`: passed over.",
    },
  },
} as const;

const deliverySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    userId: {
      type: ["string", "null"],
      description: "The account. Never an address: who, and why, is what this list answers.",
    },
    status: { type: "string", enum: ["FAILED", "SKIPPED"] },
    reason: { type: ["string", "null"] },
    failureClass: {
      type: ["string", "null"],
      description:
        "The provider's class of the failure that ended it: `terminal`, `retry_elsewhere` or " +
        "`retry_here`. Null for a person passed over.",
    },
    channelType: { type: "string" },
    locale: { type: "string" },
    attempts: { type: "integer" },
    createdAt: INSTANT,
  },
  required: [
    "id",
    "userId",
    "status",
    "reason",
    "failureClass",
    "channelType",
    "locale",
    "attempts",
    "createdAt",
  ],
} as const;

/**
 * A page of a broadcast's deliveries: `items`, `nextCursor`, `limit` (T80.7's
 * convention). Spread into a literal so the rules that index response schemas
 * by reading this file find it by name.
 */
export const broadcastDeliveriesResponseSchema = {
  ...cursorPageSchema(deliverySchema),
} as const;
