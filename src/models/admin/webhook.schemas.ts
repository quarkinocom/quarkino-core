/**
 * Outbound webhooks at the desk (#1246 T5): `/admin/webhooks`.
 *
 * One rule shapes every schema here: a subscription's signing secret is in
 * exactly two kinds of response, the one that made it and the one that
 * rotated it (T6). Every other shape has no property it could be put in.
 */
import {
  OPEN_REASON,
  openResponse,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { defineListContract } from "../../utils/list-query.js";
import { namedSchema } from "../named-schema.js";

/** What the list can be sorted and bounded by. */
export const webhookSubscriptionListContract = defineListContract({
  model: "WebhookSubscription",
  sortable: { createdAt: "createdAt", url: "url" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["url", "description"],
  flags: { enabled: "enabled" },
  situations: {
    state: {
      description:
        "`failing`: on, and nothing it was sent has been accepted since its first failure. " +
        "`off`: switched off, by an operator or by the system.",
      values: {
        failing: () => ({ enabled: true, failingSince: { not: null } }),
        off: () => ({ enabled: false }),
      },
    },
  },
});

/** What a subscription's deliveries can be sorted and bounded by (T6). */
export const webhookDeliveryListContract = defineListContract({
  model: "WebhookDelivery",
  sortable: { createdAt: "createdAt", occurredAt: "occurredAt" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

/** The most events one subscription receives. */
export const WEBHOOK_MAX_EVENTS = 50;

/** The longest URL a subscription is sent to. */
export const WEBHOOK_URL_MAX = 2048;

const subscriptionSchema = namedSchema("WebhookSubscription", {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    url: {
      type: "string",
      description: "Where each event is posted: `https:` only, and never a private host.",
    },
    description: { type: ["string", "null"] },
    events: {
      type: "array",
      items: { type: "string" },
      description: "The keys of the domain events it receives.",
    },
    enabled: { type: "boolean" },
    disabledReason: {
      type: ["string", "null"],
      description:
        "Why the system switched it off: `gone` (its receiver answered 410) or `failing` " +
        "(nothing but failures for three days). Null while it is on, or when an operator " +
        "switched it off.",
    },
    disabledAt: { type: ["string", "null"], format: "date-time" },
    lastSuccessAt: {
      type: ["string", "null"],
      format: "date-time",
      description: "The last time its receiver answered 2xx.",
    },
    failingSince: {
      type: ["string", "null"],
      format: "date-time",
      description:
        "The first failure since its last 2xx; null while it answers. Three days of it " +
        "switch the subscription off.",
    },
    previousSecretExpiresAt: {
      type: ["string", "null"],
      format: "date-time",
      description:
        "While a rotation's overlap lasts, when the secret before it stops signing. Null: one " +
        "secret signs.",
    },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
  required: [
    "id",
    "url",
    "description",
    "events",
    "enabled",
    "disabledReason",
    "disabledAt",
    "lastSuccessAt",
    "failingSince",
    "previousSecretExpiresAt",
    "createdAt",
    "updatedAt",
  ],
} as const);

export const webhookSubscriptionIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
  required: ["id"],
} as const;

export const webhookSubscriptionListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...webhookSubscriptionListContract.queryProperties, ...paginationQueryProperties },
} as const;

export const webhookSubscriptionListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    webhookSubscriptions: { type: "array", items: subscriptionSchema },
    ...paginationMetaProperties,
  },
  required: ["webhookSubscriptions", "total", "page", "pageSize"],
} as const;

export const webhookSubscriptionResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { webhookSubscription: subscriptionSchema },
  required: ["webhookSubscription"],
} as const;

const urlProperty = {
  type: "string",
  minLength: 9,
  maxLength: WEBHOOK_URL_MAX,
  description:
    "An `https:` URL whose host is a public name or address. Anything else is 422: " +
    "`webhook.url_invalid`, `webhook.url_not_https`, `webhook.url_private`.",
} as const;

const eventsProperty = {
  type: "array",
  minItems: 1,
  maxItems: WEBHOOK_MAX_EVENTS,
  uniqueItems: true,
  items: { type: "string", minLength: 5, maxLength: 100 },
  description:
    "Keys of domain events composed here. One nothing declares is 422 `webhook.event_unknown`.",
} as const;

const descriptionProperty = { type: ["string", "null"], maxLength: 500 } as const;

export const webhookDeliveryParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1, maxLength: 64 },
    deliveryId: { type: "string", minLength: 1, maxLength: 64 },
  },
  required: ["id", "deliveryId"],
} as const;

const DELIVERY_STATUS_ENUM = ["PENDING", "DELIVERED", "FAILED"] as const;

export const webhookDeliveryListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...webhookDeliveryListContract.queryProperties,
    ...paginationQueryProperties,
    status: {
      type: "string",
      enum: DELIVERY_STATUS_ENUM,
      description: "Only the deliveries in this status.",
    },
    eventKey: {
      type: "string",
      minLength: 1,
      maxLength: 100,
      description: "Only the deliveries of this event (`webhook.test` for the test events).",
    },
  },
} as const;

const deliverySchema = namedSchema("WebhookDelivery", {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    eventId: {
      type: "string",
      description:
        "The event, sent as `webhook-id`: the same on every attempt and every re-send, and to " +
        "every subscription, so a receiver dedupes on it.",
    },
    eventKey: {
      type: "string",
      description: "The event's key, sent as the body's `type`. `webhook.test` for a test event.",
    },
    status: {
      type: "string",
      enum: DELIVERY_STATUS_ENUM,
      description:
        "`PENDING`: to be tried (again) at `nextAttemptAt`. `DELIVERED`: its receiver answered " +
        "2xx. `FAILED`: given up; `lastError` says why.",
    },
    attempts: {
      type: "integer",
      description: "Attempts since it was made or last re-sent; ten at most.",
    },
    resends: { type: "integer", description: "How many times an operator re-sent it." },
    nextAttemptAt: { type: ["string", "null"], format: "date-time" },
    lastAttemptAt: { type: ["string", "null"], format: "date-time" },
    lastStatusCode: {
      type: ["integer", "null"],
      description: "What the last attempt was answered; null when nothing answered.",
    },
    lastError: {
      type: ["string", "null"],
      description: "The first line of why the last attempt failed. Never the receiver's body.",
    },
    deliveredAt: { type: ["string", "null"], format: "date-time" },
    occurredAt: { type: "string", format: "date-time" },
    createdAt: { type: "string", format: "date-time" },
  },
  required: [
    "id",
    "eventId",
    "eventKey",
    "status",
    "attempts",
    "resends",
    "nextAttemptAt",
    "lastAttemptAt",
    "lastStatusCode",
    "lastError",
    "deliveredAt",
    "occurredAt",
    "createdAt",
  ],
} as const);

export const webhookDeliveryListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    webhookDeliveries: { type: "array", items: deliverySchema },
    ...paginationMetaProperties,
  },
  required: ["webhookDeliveries", "total", "page", "pageSize"],
} as const;

export const webhookDeliveryResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { webhookDelivery: deliverySchema },
  required: ["webhookDelivery"],
} as const;

export const rotateWebhookSecretBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    expirePrevious: {
      type: "boolean",
      description:
        "`true` stops the current secret signing at once, for one that leaked. Default false: " +
        "it keeps signing beside the new one for 24 hours, so the receiver can be changed " +
        "without a request it cannot verify.",
    },
  },
} as const;

export const createWebhookSubscriptionBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    url: urlProperty,
    events: eventsProperty,
    description: descriptionProperty,
    enabled: { type: "boolean", description: "Default true." },
  },
  required: ["url", "events"],
} as const;

export const updateWebhookSubscriptionBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    url: urlProperty,
    events: eventsProperty,
    description: descriptionProperty,
    enabled: {
      type: "boolean",
      description:
        "`true` switches it on again, after an operator or the system switched it off, and " +
        "forgets when it began failing. Deliveries already failed are not sent by it.",
    },
  },
} as const;

export const createdWebhookSubscriptionResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    webhookSubscription: subscriptionSchema,
    secret: {
      type: "string",
      description:
        "The signing secret, `whsec_` and the base64 of 32 bytes. **This response is the only " +
        "place it appears**: the instance keeps it sealed and never shows it again. A receiver " +
        "verifies each request with it by the Standard Webhooks rules.",
    },
  },
  required: ["webhookSubscription", "secret"],
} as const;

export const rotatedWebhookSecretResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    webhookSubscription: subscriptionSchema,
    secret: {
      type: "string",
      description:
        "The new signing secret. **This response is the only place it appears.** Until " +
        "`previousSecretExpiresAt`, each request carries two signatures, one by each secret.",
    },
  },
  required: ["webhookSubscription", "secret"],
} as const;

/** What a receiver can be sent (T7), as the desk lists it. */
export const webhookEventCatalogueResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    events: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          key: { type: "string", description: "The event's key: the body's `type`." },
          description: { type: "string" },
          since: {
            type: "string",
            description: "The version it was first sent in, which promises its payload.",
          },
          stability: {
            type: "string",
            enum: ["experimental", "stable"],
            description:
              "`experimental`: its payload may still change in a minor release. `stable`: a " +
              "narrowed payload is a breaking change, held by `spec:diff`.",
          },
          deprecatedIn: { type: ["string", "null"] },
          subscribable: {
            type: "boolean",
            description: "False for `webhook.test` alone, which an operator sends by hand.",
          },
          schema: openResponse(OPEN_REASON.jsonSchema),
        },
        required: [
          "key",
          "description",
          "since",
          "stability",
          "deprecatedIn",
          "subscribable",
          "schema",
        ],
      },
    },
  },
  required: ["events"],
} as const;
