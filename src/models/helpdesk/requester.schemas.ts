/**
 * Schemas of the requester's helpdesk API (#182 C6): a signed-in person's
 * tickets under `/me/helpdesk`, and a guest's under `/helpdesk`.
 *
 * Every response schema closes its objects (`additionalProperties: false`),
 * so the serializer drops anything a mapper did not name: no `visibility`, no
 * `seq` beside the requester's own thread position, no assignee, no address.
 * `test/unit/helpdesk-requester-schemas.test.ts` holds it.
 */
import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { namedSchema } from "../named-schema.js";

/** The body of a TEXT message (`HELPDESK_MESSAGE_BODY_MAX`). */
const BODY_MAX = 10_000;
/** A ticket's subject (`HelpdeskTicket.subject`, 250 in the intake). */
const SUBJECT_MAX = 250;

const REQUESTER_STATUSES = ["open", "awaiting_reply", "solved", "closed"] as const;

const nullableDateTime = { type: ["string", "null"], format: "date-time" } as const;

const clientMessageIdProperty = {
  type: "string",
  format: "uuid",
  description:
    "The caller's UUID for this message. A retry with the same one stores nothing new and is answered with what the first stored (200).",
} as const;

const ticketLinkProperties = {
  id: { type: "string" },
  number: { type: "integer" },
} as const;

export const requesterTicketSchema = namedSchema("HelpdeskRequesterTicket", {
  type: "object",
  additionalProperties: false,
  required: [
    "id",
    "number",
    "subject",
    "status",
    "organization",
    "createdAt",
    "lastMessageAt",
    "lastSeq",
    "unread",
    "solvedAt",
    "closedAt",
    "followUpOf",
    "followUps",
  ],
  properties: {
    id: { type: "string" },
    number: { type: "integer", description: "The ticket's number in its organisation." },
    subject: { type: "string" },
    status: {
      type: "string",
      enum: [...REQUESTER_STATUSES],
      description:
        "What the requester is told: `open` (the team owes the next step), `awaiting_reply` (the team asked you something), `solved`, `closed` (read-only).",
    },
    organization: {
      type: "object",
      additionalProperties: false,
      required: ["key", "name"],
      properties: { key: { type: "string" }, name: { type: "string" } },
    },
    createdAt: { type: "string", format: "date-time" },
    lastMessageAt: nullableDateTime,
    lastSeq: {
      type: "integer",
      description: "The `seq` of the newest message the requester can read.",
    },
    unread: { type: "integer", description: "Messages after the requester's read place." },
    solvedAt: nullableDateTime,
    closedAt: nullableDateTime,
    followUpOf: {
      type: ["object", "null"],
      additionalProperties: false,
      description: 'The closed ticket this one was opened from (`source: {type: "ticket"}`).',
      properties: ticketLinkProperties,
      required: ["id", "number"],
    },
    followUps: {
      type: "array",
      description: "The requester's tickets opened from this one, by number.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: ticketLinkProperties,
        required: ["id", "number"],
      },
    },
  },
} as const);

/** What a guest's link opens: their ticket, or their chat (#340). */
export const guestConversationSchema = {
  ...requesterTicketSchema,
  required: ["kind", ...requesterTicketSchema.required],
  properties: {
    kind: {
      type: "string",
      enum: ["ticket", "chat"],
      description:
        "`chat`: a live chat that was answered while the guest was away. It has no `number` and no " +
        "`subject`, and `status` is `open` or `closed`.",
    },
    ...requesterTicketSchema.properties,
    number: { type: ["integer", "null"], description: "The ticket's number; null for a chat." },
    subject: { type: ["string", "null"], description: "Null for a chat." },
  },
} as const;

export const requesterAttachmentSchema = namedSchema("HelpdeskAttachment", {
  type: "object",
  additionalProperties: false,
  required: ["id", "name", "size", "mime", "state"],
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    size: { type: "integer", description: "Bytes." },
    mime: { type: "string" },
    state: {
      type: "string",
      enum: ["available", "pending"],
      description: "`pending` until the file's scan clears it; an infected file is never listed.",
    },
  },
} as const);

export const requesterMessageSchema = namedSchema("HelpdeskRequesterMessage", {
  type: "object",
  additionalProperties: false,
  required: ["id", "seq", "author", "body", "redacted", "attachments", "createdAt"],
  properties: {
    id: { type: "string" },
    seq: {
      type: "integer",
      description: "Its place in the thread the requester reads: from 1, with no gap.",
    },
    author: {
      type: "object",
      additionalProperties: false,
      required: ["type", "name"],
      properties: {
        type: { type: "string", enum: ["requester", "agent", "system"] },
        name: {
          type: ["string", "null"],
          description: "An operator's display name in the organisation; null for the requester.",
        },
      },
    },
    body: { type: ["string", "null"], description: "Null once redacted." },
    redacted: { type: "boolean" },
    attachments: { type: "array", items: requesterAttachmentSchema },
    createdAt: { type: "string", format: "date-time" },
  },
} as const);

export const requesterTicketListSchema = {
  type: "object",
  additionalProperties: false,
  required: ["items", "total", "page", "pageSize"],
  properties: {
    items: { type: "array", items: requesterTicketSchema },
    ...paginationMetaProperties,
  },
} as const;

export const requesterTicketListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    status: { type: "string", enum: [...REQUESTER_STATUSES] },
    ...paginationQueryProperties,
  },
} as const;

export const requesterThreadSchema = {
  type: "object",
  additionalProperties: false,
  required: ["items", "lastSeq"],
  properties: {
    items: { type: "array", items: requesterMessageSchema },
    lastSeq: {
      type: "integer",
      description: "The newest `seq` the requester can read; page on from it with `afterSeq`.",
    },
  },
} as const;

export const requesterThreadQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    afterSeq: {
      type: "integer",
      minimum: 0,
      description: "Messages after this `seq`, oldest first. The default, from 0.",
    },
    beforeSeq: {
      type: "integer",
      minimum: 1,
      description: "Messages before this `seq`, for scrolling back. Not with `afterSeq`.",
    },
    limit: { type: "integer", minimum: 1, maximum: 100, default: 50 },
  },
  not: { required: ["afterSeq", "beforeSeq"] },
} as const;

export const requesterTicketParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

export const requesterAttachmentParamsSchema = requesterTicketParamsSchema;

export const openTicketBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["subject", "body", "clientMessageId"],
  properties: {
    subject: { type: "string", minLength: 1, maxLength: SUBJECT_MAX },
    body: { type: "string", minLength: 1, maxLength: BODY_MAX },
    clientMessageId: clientMessageIdProperty,
    source: {
      type: "object",
      additionalProperties: false,
      required: ["type", "id"],
      description:
        "What the ticket is about. `order`: the caller's own order; the ticket goes to the organisation the order was placed with. `ticket`: a closed ticket of the caller's this one follows; it goes to that ticket's organisation, and each names the other.",
      properties: {
        type: { type: "string", enum: ["order", "ticket"] },
        id: { type: "string", minLength: 1, maxLength: 64 },
      },
    },
  },
} as const;

export const replyBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["body", "clientMessageId"],
  properties: {
    body: { type: "string", minLength: 1, maxLength: BODY_MAX },
    clientMessageId: clientMessageIdProperty,
    attachmentIds: {
      type: "array",
      maxItems: 5,
      uniqueItems: true,
      items: { type: "string", minLength: 1, maxLength: 64 },
      description: "Files uploaded to this ticket and not yet sent.",
    },
  },
} as const;

export const guestReplyBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["body", "clientMessageId"],
  properties: {
    body: { type: "string", minLength: 1, maxLength: BODY_MAX },
    clientMessageId: clientMessageIdProperty,
  },
} as const;

export const receiptBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["readSeq"],
  properties: {
    readSeq: {
      type: "integer",
      minimum: 0,
      maximum: 2_147_483_647,
      description:
        "The newest `seq` read. A lower one than already recorded changes nothing. Send the last one again every 30 s while the thread is open and on screen: it says so, and an answer is then not pushed.",
    },
  },
} as const;

export const receiptResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["readSeq"],
  properties: { readSeq: { type: "integer", description: "The read place now recorded." } },
} as const;

export const guestOpenBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "email", "subject", "body"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 120 },
    email: { type: "string", format: "email", maxLength: 254 },
    subject: { type: "string", minLength: 1, maxLength: SUBJECT_MAX },
    body: { type: "string", minLength: 1, maxLength: BODY_MAX },
    clientMessageId: clientMessageIdProperty,
    source: {
      type: "object",
      additionalProperties: false,
      required: ["type", "id"],
      description:
        "The closed ticket this one follows: the one the `X-Helpdesk-Guest` token opens, by its `id`. The new ticket is in its organisation and under its name and address; the `name` and `email` sent are not used.",
      properties: {
        type: { type: "string", enum: ["ticket"] },
        id: { type: "string", minLength: 1, maxLength: 64 },
      },
    },
  },
} as const;

export const guestOpenAcceptedSchema = {
  type: "object",
  additionalProperties: false,
  required: ["accepted"],
  properties: {
    accepted: {
      type: "boolean",
      const: true,
      description:
        "Always true. The link to the ticket is emailed to the address; the answer is the same whether or not the address has an account.",
    },
  },
} as const;

/** The guest's token, as a header: never a query parameter, which a log would keep. */
export const guestHeadersSchema = {
  type: "object",
  properties: {
    "x-helpdesk-guest": {
      type: "string",
      maxLength: 256,
      description:
        "The token from the guest's emailed link (the part after `#`). Unknown, revoked and expired tokens are one 401.",
    },
  },
} as const;
