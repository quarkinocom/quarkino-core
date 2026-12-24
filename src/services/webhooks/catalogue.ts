import { isPublishedEvent, type DomainEvent } from "../events/define.js";
import type { SchemaNode } from "../../recipes/define.js";
import { VERIFY_TOLERANCE_SECONDS } from "./signing.js";

/**
 * What a webhook receiver can be sent (#1246 T7, W3 of
 * `docs/milestones/1246-outbound-webhooks.md`): every domain event composed
 * here, and the test event an operator sends by hand.
 *
 * An event's payload schema is a contract with a stranger from the release it
 * is first sent in. So it is published twice, from this one list: at the desk
 * (`GET /admin/webhooks/events`), for an operator choosing what to subscribe
 * to, and in the API document's own `webhooks` (OpenAPI 3.1), where
 * `spec:diff` reads each payload the way it reads a response, and a payload
 * narrowed is a break as a narrowed response is.
 *
 * Pure: no database and no queue, because the document is built from it when
 * the app starts.
 */

/**
 * The key of the event an operator sends to try a subscription (T6). Declared
 * by no unit and subscribable by nobody: a receiver is sent one only when an
 * operator asks, and should answer it 2xx and do nothing else.
 */
export const TEST_EVENT_KEY = "webhook.test";

const ID = { type: "string", minLength: 1, maxLength: 64 } as const;

/** The test event's data: the subscription it tries, and nothing else. */
export const TEST_EVENT_SCHEMA: SchemaNode = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["subscriptionId"],
  properties: { subscriptionId: ID },
});

/** One event a receiver can be sent, as the catalogue lists it. */
export interface WebhookEventEntry {
  readonly key: string;
  readonly description: string;
  /** The version it was first sent in: the version that promises its payload. */
  readonly since: string;
  /** `experimental` where the event does not say: its payload may change in a minor release. */
  readonly stability: "experimental" | "stable";
  readonly deprecatedIn: string | null;
  /** False for the test event alone, which is sent by hand and never subscribed to. */
  readonly subscribable: boolean;
  /** The JSON Schema of the envelope's `data`. */
  readonly schema: SchemaNode;
}

/**
 * The release the test event and the envelope were first sent in: the first
 * public release, 1.0.0 (#244). Never above `API_CONTRACT_VERSION`, which
 * `test/unit/webhook-catalogue-since.test.ts` holds for every entry.
 */
const WEBHOOKS_SINCE = "1.0.0";

/** Every event a receiver can be sent, by key, the test event last. An internal event is none. */
export function webhookEventEntries(events: readonly DomainEvent[]): WebhookEventEntry[] {
  const declared = events
    .filter(isPublishedEvent)
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((event): WebhookEventEntry => ({
      key: event.key,
      description: event.description,
      since: event.since,
      stability: event.stability === "stable" ? "stable" : "experimental",
      deprecatedIn: event.deprecatedIn ?? null,
      subscribable: true,
      schema: event.schema,
    }));
  return [
    ...declared,
    {
      key: TEST_EVENT_KEY,
      description: "A test an operator sent by hand. Answer it 2xx and do nothing else.",
      since: WEBHOOKS_SINCE,
      stability: "experimental",
      deprecatedIn: null,
      subscribable: false,
      schema: TEST_EVENT_SCHEMA,
    },
  ];
}

/** The body a receiver is posted for one event: Standard Webhooks' envelope around its payload. */
export function envelopeSchemaOf(entry: WebhookEventEntry): SchemaNode {
  return {
    type: "object",
    additionalProperties: false,
    required: ["type", "timestamp", "data"],
    properties: {
      type: { type: "string", const: entry.key, description: "The event's key." },
      timestamp: {
        type: "string",
        format: "date-time",
        description: "When the event happened: the same on every attempt.",
      },
      data: entry.schema,
    },
  };
}

const HEADERS = [
  {
    name: "webhook-id",
    description:
      "The event's id: the same on every attempt, on a re-send, and to every subscription. " +
      "Dedupe on it.",
  },
  {
    name: "webhook-timestamp",
    description:
      "Unix seconds when this attempt was signed. Refuse one more than " +
      `${VERIFY_TOLERANCE_SECONDS / 60} minutes from your clock: it is a replay.`,
  },
  {
    name: "webhook-signature",
    description:
      '`v1,<base64 HMAC-SHA256 of "<webhook-id>.<webhook-timestamp>.<body>">` keyed by the ' +
      "subscription's secret, space-separated; two while a rotation's overlap lasts. Accept the " +
      "request when any one verifies.",
  },
] as const;

/**
 * The document's `webhooks`: one entry per event, keyed by its key, its `post`
 * the request a receiver gets. An event not marked stable carries the same
 * `x-stability` mark as an experimental operation, and `spec:diff` lets its
 * payload change in a minor release, as it lets such an operation.
 */
export function openApiWebhooksOf(events: readonly DomainEvent[]): Record<string, unknown> {
  return Object.fromEntries(
    webhookEventEntries(events).map((entry) => [
      entry.key,
      {
        post: {
          tags: ["webhooks-sent"],
          summary: entry.description,
          description:
            `Sent since ${entry.since}` +
            (entry.deprecatedIn ? `, deprecated in ${entry.deprecatedIn}` : "") +
            (entry.subscribable
              ? ", to every enabled subscription to it."
              : ", when an operator tests a subscription; nobody subscribes to it.") +
            " Signed by the Standard Webhooks rules; see `docs/webhooks.md`.",
          ...(entry.stability === "experimental" ? { "x-stability": "experimental" } : {}),
          ...(entry.deprecatedIn ? { deprecated: true } : {}),
          parameters: HEADERS.map((header) => ({
            in: "header",
            name: header.name,
            required: true,
            description: header.description,
            schema: { type: "string" },
          })),
          requestBody: {
            required: true,
            content: { "application/json": { schema: envelopeSchemaOf(entry) } },
          },
          responses: {
            "2XX": { description: "Received. Answer within 15 seconds, and work after." },
            "410": { description: "Gone: the subscription is switched off and not sent again." },
            default: {
              description:
                "Anything else, a redirect or no answer is tried again, ten attempts over about " +
                "three days.",
            },
          },
        },
      },
    ]),
  );
}
