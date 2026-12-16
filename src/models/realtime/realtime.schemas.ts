/** JSON schemas for the real-time routes (M81 T81.3, T81.5). */
import { openValue } from "../common.schemas.js";

/** What a topic's name may be: `<kind>:<id>`. Held to the kind and the id's own form when read. */
const TOPIC = { type: "string", minLength: 3, maxLength: 160 } as const;
const CURSOR = { type: "string", maxLength: 8192, pattern: "^[A-Za-z0-9_-]*$" } as const;

/**
 * A ticket, as a query parameter. Bounded and no more: a ticket that is not
 * one is answered as a spent one is (401), not described by a validator.
 */
const TICKET = {
  type: "string",
  minLength: 1,
  maxLength: 128,
  description:
    "A ticket from `POST /realtime/tickets`, for a client that can set no header. Single-use; " +
    "it stands in place of the session.",
} as const;

export const sseQuerySchema = {
  type: "object",
  required: ["topics"],
  additionalProperties: false,
  properties: {
    topics: {
      type: "string",
      minLength: 3,
      maxLength: 2800,
      description: "One to sixteen topic names, separated by commas.",
    },
    cursor: {
      ...CURSOR,
      description:
        "The `id` of the last event received, for a client that cannot send `Last-Event-ID`.",
    },
    ticket: TICKET,
  },
} as const;

export const wsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ticket: TICKET },
} as const;

/** What the socket carries, for the API document: OpenAPI describes the handshake and no more. */
export const WS_DESCRIPTION =
  "Switching to WebSocket. Frames are JSON text. The client sends " +
  '`{"op":"subscribe","topics":[…],"cursor":"…"}`, `{"op":"unsubscribe","topics":[…]}` and ' +
  '`{"op":"ping"}`, each at most 4 kB. The server sends `{"type":"event","name","topic",' +
  '"offset","data","cursor"}` for an event of a topic (`cursor` is the connection\'s: send the ' +
  "last one with `subscribe` to resume), and the layer's own frames under their name as " +
  "`type`: `rt.subscribed`, `rt.unsubscribed`, `rt.denied`, `rt.reset`, `rt.closed`, " +
  "`rt.lagging`, `rt.reauth`, `rt.shutdown`, `rt.pong`, and `rt.error` with a `key` for a " +
  "frame that was not understood (the connection stays open).";

export const ticketBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    topics: {
      type: "array",
      minItems: 1,
      maxItems: 16,
      items: TOPIC,
      description: "The only topics the connection may read. Absent: whatever the person may read.",
    },
  },
} as const;

export const ticketResponseSchema = {
  type: "object",
  required: ["ticket", "expiresInSeconds"],
  additionalProperties: false,
  properties: {
    ticket: {
      type: "string",
      description: "Present it once, as `?ticket=`, on `/realtime/ws` or `/realtime/sse`.",
    },
    expiresInSeconds: { type: "integer", description: "How long the ticket may wait to be used." },
  },
} as const;

/** What the stream is, for the API document: the route declares it as a file of this type. */
export const SSE_DESCRIPTION =
  "A stream of Server-Sent Events. An event of a topic has an `id` (the connection's cursor: send " +
  "the last one back as `Last-Event-ID` to resume), the name its kind declares, and `data` " +
  "`{ topic, offset, data }`. Events named `rt.*` are the layer's own and carry no `id`: " +
  "`rt.subscribed` (the topics served, first), `rt.denied` (a topic that may not be read, or " +
  "that does not exist), `rt.reset` (what the client held of a topic cannot be continued: " +
  "reload it from the API), `rt.closed` (a topic ended), `rt.lagging` (the reader fell behind " +
  "and is disconnected), `rt.reauth` (the session ran out: refresh, then reconnect), " +
  "`rt.shutdown` (reconnect). A line `: hb` is a keep-alive.";

export const PROBE_DESCRIPTION =
  "A stream of Server-Sent Events that carries one event, `rt.probe` with `{ holdMs }`, written " +
  "at once, and then stays open for `holdMs` milliseconds (3000) before it ends. Nothing else " +
  "is ever sent on it.";

export const topicParamsSchema = {
  type: "object",
  required: ["topic"],
  additionalProperties: false,
  properties: { topic: TOPIC },
} as const;

export const topicEventsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    after: {
      type: "string",
      maxLength: 48,
      pattern: "^[A-Za-z0-9]{0,32}:[0-9]{1,15}$",
      description: "The `cursor` of an earlier answer. Absent: from the start of what is kept.",
    },
    limit: { type: "integer", minimum: 1, maximum: 1000, default: 500 },
  },
} as const;

export const topicEventsResponseSchema = {
  type: "object",
  required: ["events", "cursor", "reset", "closed"],
  additionalProperties: false,
  properties: {
    events: {
      type: "array",
      items: {
        type: "object",
        required: ["name", "offset", "data"],
        additionalProperties: false,
        properties: {
          name: { type: "string" },
          offset: { type: "integer" },
          data: openValue("an event's data is what its kind's schema describes"),
        },
      },
    },
    cursor: { type: "string", description: "What to send as `after` to go on from here." },
    reset: {
      type: "boolean",
      description:
        "The cursor sent could not be continued: reload from the API, then go on from `cursor`.",
    },
    closed: { type: "boolean", description: "The topic has ended, and `events` reach its last." },
  },
} as const;
