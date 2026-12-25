import { defineStreamKind, type StreamKind } from "../../../modules/kernel/public/realtime.js";
import { HELPDESK_TICKETS_FEATURE } from "../features.js";
import { AGENT_AUDIENCE, DESK_AUDIENCE, QUEUE_AUDIENCE, THREAD_AUDIENCE } from "./audiences.js";

/**
 * The helpdesk's logged stream kinds (#182 C9, D-011 §5.3–§5.4,
 * `ticketing-technical.md` §7). The live twins, `threadLive` and `deskLive`
 * (typing, viewers), are D7's and not here.
 *
 * | Kind     | Topic id                                | Read by                                   |
 * | -------- | --------------------------------------- | ----------------------------------------- |
 * | `thread` | conversation id                         | its signed-in requester; never an operator |
 * | `desk`   | conversation id                         | the operators who can see it (§8.2)        |
 * | `agent`  | `<organizationId>_<userId>`             | that operator, holding `helpdesk:work`     |
 * | `queue`  | department id, or `org_<organizationId>` | whoever sees what waits there unassigned   |
 *
 * Every schema is closed and bounded. Only the events published today are
 * declared, with only the fields that have a source today: a field the design
 * names for a later phase (a translation, an SLA clock, a custom status, chat
 * sessions, receipts) is added with the code that writes it, as a new optional
 * property, which no reader is broken by.
 *
 * Operators read `desk`, never `thread`, so the requester's schema cannot be
 * widened "for the desk" by mistake. **`thread` carries nothing internal**: no
 * note, no event message, no `visibility`, no `authorUserId`, no `assigneeId`,
 * no `seq` beside `publicSeq` (its `seq` IS the public one).
 * `test/integration/helpdesk-realtime.test.ts` scans these schemas and fails on
 * any of them.
 *
 * Only `thread`, the requester's surface, follows `helpdesk_tickets`, the
 * feature of the requester's routes. The operators' three kinds follow the
 * module being composed and the `realtime` feature, as the desk's REST routes
 * follow the module and nothing else: a desk is live wherever it runs.
 *
 * `message_updated` carries a message again after it changed (a note's edit,
 * a redaction), in the same shape as `message`; a redaction also takes the
 * message's earlier events out of the topic's log (`state-events.ts`).
 */

const ID = { type: "string", maxLength: 64 } as const;
const NULLABLE_ID = { anyOf: [ID, { type: "null" }] } as const;
const AT = { type: "string", maxLength: 40 } as const;
const NULLABLE_AT = { anyOf: [AT, { type: "null" }] } as const;
const SEQ = { type: "integer", minimum: 0 } as const;
const NULLABLE_TEXT = (maxLength: number) => ({
  anyOf: [{ type: "string", maxLength }, { type: "null" }],
});
const TICKET_STATUS = {
  type: "string",
  enum: ["NEW", "OPEN", "PENDING", "ON_HOLD", "SOLVED", "CLOSED"],
} as const;
const PRIORITY = { type: "string", enum: ["LOW", "NORMAL", "HIGH", "URGENT"] } as const;
const CONVERSATION_KIND = { type: "string", enum: ["ticket", "chat"] } as const;

/** The longest body an event carries, in characters; the publisher also cuts it by bytes. */
export const EVENT_BODY_MAX = 10_000;
/** The longest preview or name a summary carries, in characters. */
const SUMMARY_TEXT_MAX = 200;

const object = (
  properties: Record<string, unknown>,
  required: readonly string[] = Object.keys(properties),
) => ({
  type: "object",
  additionalProperties: false,
  required: [...required],
  properties,
});

const kind = (key: string, description: string, change: Partial<StreamKind>): StreamKind =>
  defineStreamKind({
    key,
    since: "1.0.0",
    description,
    terminal: [],
    retention: { maxEvents: 1000, ttlSeconds: 86_400 },
    slowConsumer: "disconnect",
    ...change,
  } as StreamKind);

/** A message's files, as both sides list them: an infected one is never listed. */
const MESSAGE_FILES = {
  type: "array",
  maxItems: 20,
  items: object({
    id: ID,
    name: { type: "string", maxLength: 255 },
    size: { type: "integer", minimum: 0 },
    mime: { type: "string", maxLength: 255 },
    state: { type: "string", enum: ["available", "pending"] },
  }),
} as const;

const THREAD_MESSAGE = object(
  {
    id: ID,
    // Its `publicSeq`. Not dense on this topic: a public EVENT message takes
    // one and is not a thread message (REST lists TEXT only).
    seq: SEQ,
    rev: SEQ,
    author: object({
      type: { type: "string", enum: ["requester", "agent", "system"] },
      name: NULLABLE_TEXT(SUMMARY_TEXT_MAX),
    }),
    body: NULLABLE_TEXT(EVENT_BODY_MAX),
    redacted: { type: "boolean" },
    // The body was cut to fit the stream; the client reads the message by REST.
    truncated: { type: "boolean" },
    attachments: MESSAGE_FILES,
    // Only on the requester's own messages: what their client sent it with.
    clientMessageId: NULLABLE_ID,
    createdAt: AT,
  },
  ["id", "seq", "rev", "author", "body", "redacted", "attachments", "createdAt"],
);

// ---------------------------------------------------------------------------
// helpdesk.thread: the requester's
// ---------------------------------------------------------------------------

export const HELPDESK_THREAD_STREAM = kind(
  "helpdesk.thread",
  "A requester's conversation as they read it: each public message as it is written, and the " +
    "ticket's status as they are shown it. Never a note, never an internal event. The topic's " +
    "id is the conversation's; only its signed-in requester reads it.",
  {
    audience: THREAD_AUDIENCE,
    feature: HELPDESK_TICKETS_FEATURE,
    retention: { maxEvents: 500, ttlSeconds: 86_400 },
    events: {
      // The message as `GET /me/helpdesk/tickets/{id}/messages` lists it, with
      // the requester's own `clientMessageId` and the message's `rev`.
      message: THREAD_MESSAGE,
      message_updated: THREAD_MESSAGE,
      // The ticket's status as the requester is shown it (`ticket-view.ts`).
      ticket: object({
        number: { type: "integer", minimum: 1 },
        statusCategory: {
          type: "string",
          enum: ["open", "awaiting_reply", "solved", "closed"],
        },
      }),
    },
  },
);

/** The message as the desk's `GET …/messages` answers it. */
const DESK_MESSAGE = object(
  {
    id: ID,
    seq: SEQ,
    publicSeq: { anyOf: [SEQ, { type: "null" }] },
    rev: SEQ,
    kind: { type: "string", enum: ["TEXT", "EVENT"] },
    visibility: { type: "string", enum: ["PUBLIC", "INTERNAL"] },
    authorType: { type: "string", enum: ["REQUESTER", "AGENT", "SYSTEM"] },
    authorUserId: NULLABLE_ID,
    // A staff author's name; null for every requester (#182 T1).
    author: {
      anyOf: [
        object({
          id: ID,
          firstName: NULLABLE_TEXT(SUMMARY_TEXT_MAX),
          lastName: NULLABLE_TEXT(SUMMARY_TEXT_MAX),
        }),
        { type: "null" },
      ],
    },
    body: NULLABLE_TEXT(EVENT_BODY_MAX),
    redacted: { type: "boolean" },
    truncated: { type: "boolean" },
    // An EVENT message's `{ type, ... }` (an assignment, a status move).
    event: { anyOf: [{ type: "object", maxProperties: 32 }, { type: "null" }] },
    channel: { type: "string", maxLength: 64 },
    clientMessageId: NULLABLE_ID,
    // Its files (an optional property, so no reader of the earlier shape breaks).
    attachments: MESSAGE_FILES,
    createdAt: AT,
  },
  [
    "id",
    "seq",
    "publicSeq",
    "rev",
    "kind",
    "visibility",
    "authorType",
    "authorUserId",
    "author",
    "body",
    "redacted",
    "event",
    "channel",
    "createdAt",
  ],
);

// ---------------------------------------------------------------------------
// helpdesk.desk: the operators'
// ---------------------------------------------------------------------------

export const HELPDESK_DESK_STREAM = kind(
  "helpdesk.desk",
  "One conversation as the operator desk reads it: every message, public and internal, its " +
    "assignment, team, tags and whether it is open, and its ticket's status and priority. The " +
    "topic's id is the conversation's; the operators who can see it read it.",
  {
    audience: DESK_AUDIENCE,
    events: {
      message: DESK_MESSAGE,
      message_updated: DESK_MESSAGE,
      conversation: object({
        assigneeId: NULLABLE_ID,
        departmentId: NULLABLE_ID,
        isOpen: { type: "boolean" },
        tags: { type: "array", maxItems: 20, items: { type: "string", maxLength: 50 } },
      }),
      ticket: object({
        number: { type: "integer", minimum: 1 },
        status: TICKET_STATUS,
        priority: PRIORITY,
      }),
    },
  },
);

// ---------------------------------------------------------------------------
// helpdesk.agent: one operator's own
// ---------------------------------------------------------------------------

export const HELPDESK_AGENT_STREAM = kind(
  "helpdesk.agent",
  "One operator's own stream in one organisation: a summary of every change to a conversation " +
    "assigned to them, and conversations given to them or taken away. The topic's id is " +
    "`<organizationId>_<userId>`; that operator reads it while they hold helpdesk:work there.",
  {
    audience: AGENT_AUDIENCE,
    retention: { maxEvents: 500, ttlSeconds: 86_400 },
    events: {
      conversation: object({
        id: ID,
        kind: CONVERSATION_KIND,
        number: { anyOf: [{ type: "integer", minimum: 1 }, { type: "null" }] },
        lastSeq: SEQ,
        lastPreview: NULLABLE_TEXT(SUMMARY_TEXT_MAX),
        lastMessageAt: NULLABLE_AT,
        requesterName: NULLABLE_TEXT(SUMMARY_TEXT_MAX),
        isOpen: { type: "boolean" },
        ticketStatus: { anyOf: [TICKET_STATUS, { type: "null" }] },
      }),
      // `by`: the operator who moved it; null for the system (routing, a sweep).
      assigned: object({ conversationId: ID, by: NULLABLE_ID }),
      unassigned: object({ conversationId: ID, by: NULLABLE_ID }),
    },
  },
);

// ---------------------------------------------------------------------------
// helpdesk.queue: one team's queue, or an organisation's unrouted one
// ---------------------------------------------------------------------------

export const HELPDESK_QUEUE_STREAM = kind(
  "helpdesk.queue",
  "One queue: a team's (the topic's id is the department's) or an organisation's unrouted " +
    "conversations (`org_<organizationId>`). A summary of each conversation there as it changes, " +
    "and the ones that left it. Read by whoever would see a conversation waiting there.",
  {
    audience: QUEUE_AUDIENCE,
    // A list: only the latest of each row matters, and the desk re-reads it after a reset.
    slowConsumer: "drop_oldest",
    events: {
      conversation: object({
        id: ID,
        kind: CONVERSATION_KIND,
        number: { anyOf: [{ type: "integer", minimum: 1 }, { type: "null" }] },
        departmentId: NULLABLE_ID,
        assigneeId: NULLABLE_ID,
        isOpen: { type: "boolean" },
        lastMessageAt: NULLABLE_AT,
        lastPreview: NULLABLE_TEXT(SUMMARY_TEXT_MAX),
        priority: { anyOf: [PRIORITY, { type: "null" }] },
      }),
      removed: object({ id: ID }),
    },
  },
);

/** The four, as the module contributes them. */
export const HELPDESK_STREAM_KINDS = [
  HELPDESK_THREAD_STREAM,
  HELPDESK_DESK_STREAM,
  HELPDESK_AGENT_STREAM,
  HELPDESK_QUEUE_STREAM,
] as const;
