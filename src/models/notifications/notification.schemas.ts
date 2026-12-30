/** JSON schemas for the admin notification-channels API (M11 T11.1). */
import { openResponse, paginationMetaProperties } from "../common.schemas.js";
import { CHANNEL_KINDS } from "../../services/notifications/channels/kinds.js";
import { defineListContract } from "../../utils/list-query.js";
import { paginationQueryProperties } from "../common.schemas.js";
import { NOTIFICATION_GROUP_KEYS } from "../../services/notifications/events/groups.js";
import { namedSchema } from "../named-schema.js";

/** What the notification events list can be sorted and bounded by (#544 T544.4). */
export const notificationEventListContract = defineListContract({
  model: "NotificationEvent",
  sortable: { key: "key" },
  defaultSort: "key",
  tiebreaker: "key",
  search: ["key", "label"],
});

export const notificationEventListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...notificationEventListContract.queryProperties, ...paginationQueryProperties },
} as const;

/**
 * A channel's connection settings, on write (M41 T41.1b).
 *
 * Open by shape and CLOSED by the plugin: the JSON schema cannot enumerate the
 * fields, because they differ per provider and a schema that named SMTP's would
 * have to be edited for every new gateway. The plugin's declared
 * `configFields` is the real validation — it names the required fields, the
 * types and the secrets, and `buildStoredConfig` refuses anything that fails
 * it with the offending FIELDS named (never their values, which would put a
 * credential in an error message).
 */
const channelConfigInputSchema = {
  type: "object",
  // `true` rather than a union of primitive types: ajv's strict mode refuses a
  // union keyword here, and the schema is not where this is validated anyway.
  additionalProperties: true,
} as const;

/** Ordered destination prefixes; `*` is the explicit catch-all (T41.1e AC8). */
const destinationMatchSchema = {
  type: "array",
  items: { type: "string", pattern: "^(\\*|\\+[0-9]{1,6})$" },
  maxItems: 50,
} as const;

/**
 * A provider type, as `SMS_TWILIO`. An open set since M81 T81.15: the types a
 * channel may name are the providers composed on the instance, a module's
 * among them, and the service refuses one that no unit declares
 * (`notification.channel_type_unregistered`).
 */
const CHANNEL_TYPE_PATTERN = "^[A-Z][A-Z0-9_]{1,39}$";

/** One button under a chat message (M81 T81.15): a link, or data the bot receives back. */
const chatButtonSchema = {
  type: "object",
  required: ["text"],
  additionalProperties: false,
  properties: {
    text: { type: "string", minLength: 1, maxLength: 200 },
    url: { type: "string", minLength: 1, maxLength: 2000 },
    data: { type: "string", minLength: 1, maxLength: 200 },
  },
} as const;

export const createChannelBodySchema = {
  type: "object",
  required: ["name", "type", "config"],
  additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 120 },
    type: {
      type: "string",
      pattern: CHANNEL_TYPE_PATTERN,
      maxLength: 40,
      description: "The provider type: one a unit composed on this instance declares.",
      examples: ["EMAIL_SMTP"],
    },
    config: channelConfigInputSchema,
    isActive: { type: "boolean" },
    isDefault: { type: "boolean" },
    destinationMatch: destinationMatchSchema,
  },
} as const;

export const updateChannelBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 120 },
    config: channelConfigInputSchema,
    isActive: { type: "boolean" },
    isDefault: { type: "boolean" },
    destinationMatch: destinationMatchSchema,
  },
} as const;

/**
 * The masked config returned on read.
 *
 * A secret field never appears at all: the projection replaces it with
 * `has<Field>: boolean`, built from the plugin's declaration, so an endpoint
 * cannot become a way to read a credential back out even by accident. The
 * shape is open because the fields are the plugin's, not this schema's.
 */
const maskedConfigSchema = openResponse(
  "a channel's config fields are its plugin's; each secret field is replaced by a " +
    "`has<Field>` flag before it gets here",
);

/** The declared config schema, so an admin form is generated rather than authored. */
const configFieldsSchema = {
  type: "array",
  items: namedSchema("NotificationChannelConfigField", {
    type: "object",
    properties: {
      name: { type: "string" },
      labelKey: { type: "string" },
      type: { type: "string", enum: ["string", "number", "boolean"] },
      // What a form draws (#135): the one word to switch on.
      kind: { type: "string", enum: ["text", "secret", "number", "boolean", "select"] },
      required: { type: "boolean" },
      secret: { type: "boolean" },
      min: { type: "number" },
      max: { type: "number" },
      options: { type: "array", items: { type: "string" } },
      // The source of the pattern a string must match.
      pattern: { type: "string" },
      // What shape the pattern asks for, as a catalogue key (#146).
      patternMessageKey: { type: "string" },
      default: {
        type: ["string", "number", "boolean"],
        description:
          "What a new form starts with. A save does not fill it in: a required field left out is " +
          "refused. Absent where there is none; never on a secret.",
      },
      multiline: {
        type: "boolean",
        description:
          "Text of several lines (a PEM key), a secret included. Present only when true.",
      },
      currencyKey: {
        type: "string",
        description:
          "The value is an amount in minor units, of the currency whose code this field of the " +
          "same form holds.",
      },
      // Which fields may be given a per-locale sender identity (M51 T51.6a,
      // #350 AC7). Listed here because a response schema SERIALISES to its
      // declared properties: a flag missing from this list is a flag the admin
      // screen never sees, however carefully the provider declares it.
      identity: { type: "boolean" },
      // Written by the system alone: a form shows it and offers no input for
      // it, and a request that would change it is refused (M81 review A2).
      systemOwned: { type: "boolean" },
      // A field that decides where a stored secret is sent (#172): a change to
      // it without the secret again is refused, so a form asks for both.
      scopesSecret: { type: "boolean" },
    },
  }),
} as const;

/** A channel's circuit-breaker state and recent success rate (T41.2c). */
const channelHealthSchema = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["closed", "open", "probing"] },
    consecutiveOutages: { type: "integer" },
    openedAt: { type: ["string", "null"], format: "date-time" },
    cooldownUntil: { type: ["string", "null"], format: "date-time" },
    lastSuccessAt: { type: ["string", "null"], format: "date-time" },
    lastFailureAt: { type: ["string", "null"], format: "date-time" },
    lastError: { type: ["string", "null"] },
    successCount: { type: "integer" },
    failureCount: { type: "integer" },
    successRate: { type: "number" },
  },
} as const;

/**
 * How much of what a channel accepted actually arrived (M51 T51.4a, #342 AC3).
 *
 * `deliveryRate` is nullable and `state` carries `unreported`, because "this
 * transport does not report" is a different answer from "nothing arrived" and
 * an operator surface that cannot tell them apart is the thing #342 exists to
 * fix.
 */
const deliveryHealthSchema = {
  type: "object",
  properties: {
    reports: { type: "boolean" },
    accepted: { type: "integer" },
    delivered: { type: "integer" },
    undelivered: { type: "integer" },
    pending: { type: "integer" },
    deliveryRate: { type: ["number", "null"] },
    state: { type: "string", enum: ["unreported", "unknown", "healthy", "degraded"] },
  },
} as const;

export const channelResponseSchema = namedSchema("NotificationChannel", {
  type: "object",
  required: ["id", "name", "type", "kind", "isActive", "isDefault", "config"],
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    // An OPEN set since M80 T80.10: a gateway is added by adding a provider,
    // and a closed enum here made every new one a breaking change for a typed
    // client. The types this build has are the request's enum, above.
    type: {
      type: "string",
      description:
        "The provider type. An open set: a client shows a type it does not know by its name.",
      examples: ["SMS_IPPANEL"],
    },
    kind: { type: "string", enum: CHANNEL_KINDS },
    // False where no unit composed here declares the type (M81 T81.15): the
    // module that brought the provider is not on this instance. The channel is
    // kept, sends nothing, and comes back with the module.
    available: { type: "boolean" },
    isActive: { type: "boolean" },
    isDefault: { type: "boolean" },
    destinationMatch: { type: "array", items: { type: "string" } },
    config: maskedConfigSchema,
    deliveryHealth: deliveryHealthSchema,
    configFields: configFieldsSchema,
    health: channelHealthSchema,
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

export const channelListResponseSchema = {
  type: "object",
  required: ["channels"],
  properties: { channels: { type: "array", items: channelResponseSchema } },
} as const;

export const testResultSchema = {
  type: "object",
  required: ["ok"],
  properties: {
    ok: { type: "boolean" },
    error: { type: ["string", "null"] },
    /**
     * 🔒 Which of five things went wrong, from a closed set (#917). The
     * provider's own message is NOT here — it is in the log, under
     * `correlationId`. Truncating it into this field was the defect: the first
     * 200 characters of an SMTP rejection are the part that names the account.
     */
    reason: {
      type: ["string", "null"],
      enum: ["auth", "connection", "timeout", "refused", "unknown", null],
    },
    /** What support quotes to find the log line carrying the raw message. */
    correlationId: { type: ["string", "null"] },
    /**
     * Which switch stopped the send, or `null` when the provider was actually
     * called (#931). `ok: false, blockedBy: null` is "attempted and failed";
     * `ok: false, blockedBy: "event_disabled"` is "we refused to try". They are
     * different facts with different next actions.
     */
    blockedBy: {
      type: ["string", "null"],
      enum: [
        "event_disabled",
        "route_disabled",
        "no_route",
        "channel_inactive",
        "no_template",
        "no_provider",
        "feature_off",
        "kill_switch",
        null,
      ],
    },
  },
} as const;

export const idParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;

// --- Events + routing (T11.2) ----------------------------------------------

const eventChannelSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    channelKind: { type: "string", enum: CHANNEL_KINDS },
    audience: { type: "string", enum: ["USER", "ADMIN", "BOTH"] },
    isEnabled: { type: "boolean" },
    channelId: { type: ["string", "null"] },
    // 0 is the primary; the rest are its fallbacks, in order (T41.2a).
    position: { type: "integer" },
  },
} as const;

/** One template variable as the panel shows it (#155). */
export const variableInfoSchema = namedSchema("NotificationVariable", {
  type: "object",
  required: ["name", "labelKey", "example"],
  properties: {
    name: { type: "string", description: "The placeholder: `{{name}}`." },
    labelKey: {
      type: "string",
      description: "The catalogue key of the variable's label, `notification.variable.<name>`.",
    },
    example: {
      type: ["string", "null"],
      description: "What a value looks like; null where no honest example exists.",
    },
  },
} as const);

export const eventResponseSchema = namedSchema("NotificationEvent", {
  type: "object",
  required: [
    "key",
    "label",
    "groupLabel",
    "groupLabelKey",
    "isEnabled",
    "channels",
    "variables",
    "variableInfo",
  ],
  properties: {
    key: { type: "string" },
    // In the language of the request; `labelKey` is the message it came from,
    // null where the event's unit names none or the row's word is not the code's (#20 D14).
    label: { type: "string" },
    labelKey: { type: ["string", "null"] },
    description: {
      type: ["string", "null"],
      description:
        "What sends this event and who receives it, in the request's language. A module's event " +
        "without a message of its own answers its declared description, with `descriptionKey` null.",
    },
    descriptionKey: { type: ["string", "null"] },
    audienceUser: { type: "boolean" },
    audienceAdmin: { type: "boolean" },
    isEnabled: { type: "boolean" },
    smsForm: { type: "string", enum: ["pattern", "text", "either"] },
    // Which group the event belongs to (M51 T51.1a). The group carries the
    // mandatory/marketing classification; the event carries its key and its
    // name, for a page that shows one event alone (#212).
    group: { type: "string", enum: NOTIFICATION_GROUP_KEYS },
    groupLabel: { type: "string" },
    groupLabelKey: { type: "string" },
    variables: { type: "array", items: { type: "string" } },
    // The same variables, in the same order, each with its label key and an example (#155).
    variableInfo: { type: "array", items: variableInfoSchema },
    channels: { type: "array", items: eventChannelSchema },
  },
} as const);

/**
 * One group and its events (M51 T51.1b, #344 AC3).
 *
 * `label` and `description` are already resolved into the caller's negotiated
 * locale — the controller translates and the service deals in keys, so nothing
 * below a controller has to know a language.
 */
const eventGroupSchema = {
  type: "object",
  required: [
    "key",
    "label",
    "labelKey",
    "description",
    "descriptionKey",
    "mandatory",
    "marketing",
    "events",
  ],
  properties: {
    key: { type: "string", enum: NOTIFICATION_GROUP_KEYS },
    label: { type: "string" },
    labelKey: { type: "string" },
    description: { type: "string" },
    descriptionKey: { type: "string" },
    mandatory: { type: "boolean" },
    marketing: { type: "boolean" },
    digestWindowMinutes: { type: ["integer", "null"] },
    events: { type: "array", items: eventResponseSchema },
  },
  additionalProperties: false,
} as const;

/**
 * The page unit is the GROUP, not the event (M51 T51.1b).
 *
 * There is deliberately no `events` key here any more. A flat list of a hundred
 * rows is the screen #344 exists to replace, and leaving the old key beside the
 * new one would let a client keep rendering it — which is how a replaced surface
 * survives its replacement.
 */
export const eventListResponseSchema = {
  type: "object",
  required: ["groups", "total", "page", "pageSize"],
  properties: {
    groups: { type: "array", items: eventGroupSchema },
    ...paginationMetaProperties,
  },
} as const;

export const eventKeyParamsSchema = {
  type: "object",
  required: ["key"],
  properties: { key: { type: "string" } },
  additionalProperties: false,
} as const;

/** `POST /admin/notifications/events/{key}/test` (#358): no body tests the route the server would choose. */
export const testEventBodySchema = {
  type: ["object", "null"],
  additionalProperties: false,
  properties: {
    channelKind: { type: "string", enum: CHANNEL_KINDS },
    audience: {
      type: "string",
      enum: ["USER", "ADMIN", "BOTH"],
      description:
        "`USER` and `ADMIN` find a route for `BOTH` where that audience has none of its own.",
    },
  },
} as const;

export const eventChannelParamsSchema = {
  type: "object",
  required: ["key", "channelKind"],
  properties: { key: { type: "string" }, channelKind: { type: "string", enum: CHANNEL_KINDS } },
  additionalProperties: false,
} as const;

export const toggleEventBodySchema = {
  type: "object",
  // One or both. `isEnabled` was required while it was the only thing an
  // event's own row could be told; an empty body is refused now as it was then
  // (#1058), by this line where it was by `required`.
  minProperties: 1,
  additionalProperties: false,
  properties: {
    isEnabled: { type: "boolean" },
    smsForm: {
      type: "string",
      enum: ["pattern", "text", "either"],
      description:
        "The form a text message of this event takes on a gateway that sends approved patterns: " +
        "`pattern` (a pattern or nothing), `text`, or `either` (the pattern where one is bound, " +
        "else text).",
    },
  },
} as const;

export const setEventChannelBodySchema = {
  type: "object",
  required: ["audience"],
  additionalProperties: false,
  properties: {
    audience: { type: "string", enum: ["USER", "ADMIN", "BOTH"] },
    isEnabled: { type: "boolean" },
    channelId: { type: ["string", "null"], maxLength: 40 },
    // A route with more than a handful of fallbacks is a configuration mistake,
    // not a use case: each step is another gateway a failed message is offered
    // to, and each of those can cost money.
    position: { type: "integer", minimum: 0, maximum: 20 },
  },
} as const;

/** Append a fallback step to a route (T41.2a). */
export const addRouteStepBodySchema = {
  type: "object",
  required: ["audience", "channelId"],
  additionalProperties: false,
  properties: {
    audience: { type: "string", enum: ["USER", "ADMIN", "BOTH"] },
    channelId: { type: "string", minLength: 1, maxLength: 40 },
  },
} as const;

/**
 * Reorder a route.
 *
 * The WHOLE list is supplied. A partial reorder has to guess what the operator
 * meant about the steps they did not mention, and the guess is wrong the first
 * time two people reorder at once.
 */
export const reorderRouteBodySchema = {
  type: "object",
  required: ["audience", "stepIds"],
  additionalProperties: false,
  properties: {
    audience: { type: "string", enum: ["USER", "ADMIN", "BOTH"] },
    stepIds: { type: "array", items: { type: "string", maxLength: 40 }, minItems: 1, maxItems: 20 },
  },
} as const;

export const routeStepParamsSchema = {
  type: "object",
  required: ["key", "stepId"],
  properties: { key: { type: "string" }, stepId: { type: "string" } },
  additionalProperties: false,
} as const;

// --- Templates (T11.3) ------------------------------------------------------

export const templateParamsSchema = {
  type: "object",
  required: ["key", "channelKind"],
  properties: { key: { type: "string" }, channelKind: { type: "string", enum: CHANNEL_KINDS } },
  additionalProperties: false,
} as const;

// BCP-47-ish locale, e.g. "en", "fa", "en-US" (M27 T27.11). Optional everywhere —
// omitting it manages the instance DEFAULT locale (back-compat).
const LOCALE_PATTERN = "^[a-z]{2}(-[A-Z]{2})?$";

export const audienceQuerySchema = {
  type: "object",
  required: ["audience"],
  properties: {
    audience: { type: "string", enum: ["USER", "ADMIN", "BOTH"] },
    locale: { type: "string", pattern: LOCALE_PATTERN, maxLength: 10, examples: ["fa"] },
  },
  additionalProperties: false,
} as const;

export const templateResponseSchema = namedSchema("NotificationTemplate", {
  type: "object",
  required: [
    "eventKey",
    "channelKind",
    "audience",
    "locale",
    "subject",
    "body",
    "isCustomized",
    "fallsBack",
    "variables",
    "variableInfo",
  ],
  properties: {
    eventKey: { type: "string" },
    channelKind: { type: "string", enum: CHANNEL_KINDS },
    audience: { type: "string", enum: ["USER", "ADMIN", "BOTH"] },
    locale: { type: "string", examples: ["fa"] },
    subject: { type: "string" },
    body: { type: "string" },
    // Pattern-approved gateways: the provider-side id for THIS locale, and the
    // event variables in the order the gateway's pattern expects them.
    patternRef: { type: ["string", "null"] },
    patternArgs: { type: "array", items: { type: "string" } },
    supportsPattern: { type: "boolean" },
    // The `chat` kind: the buttons under the message, in order.
    buttons: { type: "array", items: chatButtonSchema },
    supportsButtons: { type: "boolean" },
    isCustomized: { type: "boolean" },
    // True = this locale has no own row; the copy shown is the default fallback.
    fallsBack: { type: "boolean" },
    variables: { type: "array", items: { type: "string" } },
    // The same variables, in the same order, each with its label key and an example (#155).
    variableInfo: { type: "array", items: variableInfoSchema },
  },
} as const);

export const saveTemplateBodySchema = {
  type: "object",
  required: ["audience", "subject", "body"],
  additionalProperties: false,
  properties: {
    audience: { type: "string", enum: ["USER", "ADMIN", "BOTH"] },
    locale: { type: "string", pattern: LOCALE_PATTERN, maxLength: 10, examples: ["fa"] },
    subject: { type: "string", minLength: 1, maxLength: 300 },
    // An email body is prose with markup; 64 KB is generous for the longest
    // transactional message and still a bound rather than an invitation.
    body: { type: "string", minLength: 1, maxLength: 65_536 },
    patternRef: { type: ["string", "null"], maxLength: 200 },
    patternArgs: { type: "array", items: { type: "string", maxLength: 64 }, maxItems: 20 },
    // The `chat` kind only. Nine are refused by the service with the reason,
    // so the bound here is the request's, not the contract's.
    buttons: { type: "array", items: chatButtonSchema, maxItems: 20 },
  },
} as const;

export const resetTemplateBodySchema = {
  type: "object",
  required: ["audience"],
  additionalProperties: false,
  properties: {
    audience: { type: "string", enum: ["USER", "ADMIN", "BOTH"] },
    locale: { type: "string", pattern: LOCALE_PATTERN, maxLength: 10, examples: ["fa"] },
  },
} as const;

export const previewTemplateBodySchema = {
  type: "object",
  required: ["audience"],
  additionalProperties: false,
  properties: {
    audience: { type: "string", enum: ["USER", "ADMIN", "BOTH"] },
    locale: { type: "string", pattern: LOCALE_PATTERN, maxLength: 10, examples: ["fa"] },
    subject: { type: "string", maxLength: 300 },
    body: { type: "string", maxLength: 65_536 },
  },
} as const;

/**
 * The body of a test send (M51 T51.3b, #343 AC4).
 *
 * `additionalProperties: false` and NO destination field, which is the security
 * property rather than a schema detail: a caller-supplied `to` is not refused by
 * a check that a later refactor could soften — there is nowhere to put one, and
 * a request carrying one is rejected by the schema before a handler sees it.
 */
export const testSendBodySchema = {
  type: "object",
  required: ["audience"],
  additionalProperties: false,
  properties: {
    audience: { type: "string", enum: ["USER", "ADMIN", "BOTH"] },
    locale: { type: "string", pattern: LOCALE_PATTERN, maxLength: 10, examples: ["fa"] },
  },
} as const;

export const testSendResponseSchema = {
  type: "object",
  required: ["status", "channelKind", "locale", "destination"],
  additionalProperties: false,
  properties: {
    status: { type: "string", enum: ["QUEUED", "SKIPPED"] },
    channelKind: { type: "string" },
    locale: { type: "string" },
    /** Where it went, so the operator knows where to look for it. */
    destination: { type: "string" },
    /** Present on SKIPPED: the reason an ordinary send would have recorded. */
    error: { type: "string" },
  },
} as const;

/**
 * A preview, in whatever shape the kind renders to (T41.1c).
 *
 * The union of all five `ChannelMessage` shapes, each field optional, rather
 * than the old fixed `{subject, html, text}`: an SMS preview has no subject and
 * no HTML, and a pattern-approved one has no body at all — it has a reference
 * and an argument list. A schema that insisted on the email triple would have
 * to invent two of the three.
 *
 * 🔴 That argument was written to justify `additionalProperties: true`, and it
 * does not reach it (#922). Optional properties already cover a shape that
 * omits two of them; the open root covered the shapes' union being INCOMPLETE,
 * and it was — `push` and `inbox` carry a `data` payload no property here
 * named, so it travelled undeclared. Enumerating the union is what makes the
 * shapes (six since M81 T81.15's `chat`) visible in the published document, and it is what makes the next
 * one added to `contracts.ts` fail a test rather than leak quietly.
 */
export const previewResponseSchema = {
  type: "object",
  required: ["shape", "to", "unresolved"],
  properties: {
    shape: { type: "string", enum: ["email", "text", "push", "inbox", "pattern", "chat"] },
    to: { type: "string" },
    subject: { type: "string" },
    html: { type: "string" },
    text: { type: "string" },
    title: { type: "string" },
    body: { type: "string" },
    truncated: { type: "boolean" },
    patternRef: { type: "string" },
    args: { type: "array", items: { type: "string" } },
    // The same values under the gateway's own parameter names (M80 T80.10).
    values: { type: "object", additionalProperties: { type: "string" } },
    // `chat` only (M81 T81.15): how `text` is written, the buttons under it,
    // and the one asset a sender that composes a message itself may attach.
    format: { type: "string", enum: ["plain", "markdown"] },
    buttons: { type: "array", items: chatButtonSchema },
    media: {
      type: "object",
      required: ["assetId"],
      additionalProperties: false,
      properties: { assetId: { type: "string" }, caption: { type: "string" } },
    },
    /** `push` and `inbox` only — the client payload, shaped by the event. */
    data: openResponse("a push/inbox payload is shaped by its event"),
    /**
     * `push` only: what a device folds the notification with (D-011 K6). A
     * producer sets it at send; a preview renders no send, so it never has one.
     */
    collapseKey: { type: "string" },
    /**
     * Placeholders the copy uses that the event does not declare (M51 T51.3a,
     * #343 AC2). Always present, empty when there are none — a client that has
     * to test for the key's absence is a client that will forget to.
     */
    unresolved: { type: "array", items: { type: "string" } },
  },
} as const;

// ── A gateway's approved pattern, bound to an event on one channel (M80 T80.10) ──

const patternParamSchema = {
  type: "object",
  required: ["param", "variable"],
  additionalProperties: false,
  properties: {
    param: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description: "The gateway's own placeholder name.",
      examples: ["verification-code"],
    },
    variable: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description: "The event variable that feeds it.",
      examples: ["code"],
    },
  },
} as const;

const channelPatternSchema = {
  type: "object",
  required: ["id", "channelId", "eventKey", "audience", "locale", "patternRef", "params"],
  properties: {
    id: { type: "string" },
    channelId: { type: "string" },
    eventKey: { type: "string" },
    audience: { type: "string", enum: ["USER", "ADMIN"] },
    locale: { type: "string" },
    patternRef: { type: "string" },
    params: { type: "array", items: patternParamSchema },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

export const channelPatternListResponseSchema = {
  type: "object",
  required: ["params", "patterns"],
  properties: {
    params: {
      type: "string",
      enum: ["named", "positional"],
      description:
        "How this channel's gateway takes a pattern's values: under the pattern's own names, or in order.",
    },
    patterns: { type: "array", items: channelPatternSchema },
  },
} as const;

export const bindChannelPatternBodySchema = {
  type: "object",
  required: ["eventKey", "audience", "locale", "patternRef"],
  additionalProperties: false,
  properties: {
    eventKey: { type: "string", minLength: 1, maxLength: 120, examples: ["auth.otp_code_sms"] },
    audience: { type: "string", enum: ["USER", "ADMIN"] },
    locale: { type: "string", minLength: 2, maxLength: 12, examples: ["fa"] },
    patternRef: { type: "string", minLength: 1, maxLength: 200, examples: ["apv2ulg289"] },
    params: { type: "array", maxItems: 20, items: patternParamSchema },
  },
} as const;

export const bindChannelPatternResponseSchema = {
  type: "object",
  required: ["pattern", "check"],
  properties: {
    pattern: channelPatternSchema,
    check: {
      type: ["object", "null"],
      description:
        "What the gateway said about the pattern when it was bound. Null: this gateway cannot be asked, or could not be reached.",
      properties: {
        usable: { type: "boolean" },
        status: { type: "string" },
      },
    },
  },
} as const;

export const channelPatternParamsSchema = {
  type: "object",
  required: ["id", "patternId"],
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1, maxLength: 64 },
    patternId: { type: "string", minLength: 1, maxLength: 64 },
  },
} as const;

/**
 * What a channel kind holds a message to (#155). Each value is the constant the
 * render path enforces; `null` means nothing cuts or refuses it.
 */
const smsPartSchema = {
  type: "object",
  required: ["single", "each"],
  properties: { single: { type: "integer" }, each: { type: "integer" } },
} as const;

export const channelLimitsSchema = {
  type: "object",
  required: ["bodyMaxChars", "smsParts", "buttonsMax", "buttonDataMaxBytes"],
  description:
    "What this kind holds a message to. `null` means nothing enforces a limit: push and inbox " +
    "have none beyond the template's own field size, and chat has none on the text.",
  properties: {
    bodyMaxChars: {
      type: ["integer", "null"],
      description:
        "Characters (code points) a rendered body is cut to; a longer body ends in `…` and the " +
        "delivery records that it was cut. Null: not cut. Only SMS (480).",
    },
    smsParts: {
      type: ["object", "null"],
      required: ["gsm7", "ucs2"],
      description:
        "SMS only: what one part holds, in septets (gsm7) or UTF-16 units (ucs2), alone (`single`) " +
        "and in each part of several (`each`).",
      properties: { gsm7: smsPartSchema, ucs2: smsPartSchema },
    },
    buttonsMax: {
      type: ["integer", "null"],
      description: "Chat only: buttons one message may carry. A template with more is refused.",
    },
    buttonDataMaxBytes: {
      type: ["integer", "null"],
      description: "Chat only: bytes (UTF-8) a button's `data` may hold.",
    },
  },
} as const;

/**
 * The provider catalogue (#135): per channel kind, the providers and the
 * settings each takes, so a form is drawn from the server.
 */
export const providerCatalogueResponseSchema = {
  type: "object",
  required: ["channels"],
  properties: {
    channels: {
      type: "array",
      items: {
        type: "object",
        required: ["kind", "limits", "featureOff", "providers"],
        properties: {
          kind: { type: "string" },
          limits: channelLimitsSchema,
          featureOff: {
            type: ["string", "null"],
            description:
              "The feature to switch on before a channel of this kind can be created; null when " +
              "nothing stops it.",
          },
          providers: {
            type: "array",
            items: {
              type: "object",
              required: ["type", "kind", "labelKey", "localizedLabel", "configFields"],
              properties: {
                type: { type: "string" },
                kind: { type: "string" },
                labelKey: {
                  type: ["string", "null"],
                  description: "Null for a module's provider that names none.",
                },
                localizedLabel: {
                  type: "string",
                  description: "The provider's name in the request's language, or its `type`.",
                },
                configFields: configFieldsSchema,
              },
            },
          },
        },
      },
    },
  },
} as const;
