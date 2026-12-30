/**
 * The operator's reads of the helpdesk (#182 C5a, D-011 §9.1):
 * `/admin/helpdesk/conversations`.
 *
 * Every shape here is an operator's: it carries internal notes, `seq` beside
 * `publicSeq`, the assignee and who served a chat. None of it is ever handed to
 * a requester; their surfaces have schemas of their own (§8.4).
 *
 * An operator is shown as `{ id, firstName, lastName }` and nothing more: no
 * email, no role. That is enough to show a colleague's name on a row, and it is
 * all a desk needs to say who holds a conversation. A requester is never shown
 * this way: their account is the instance's, and the desk names them by the
 * conversation's `requesterName` (#182 T1).
 */
import { teamNameSchema } from "./admin-operators.schemas.js";
import {
  openResponse,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { requesterAttachmentSchema } from "./requester.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { namedSchema } from "../named-schema.js";

/** What the conversation list can be sorted and searched by (`docs/list-contract.md`). */
export const conversationListContract = defineListContract({
  model: "HelpdeskConversation",
  sortable: {
    lastMessageAt: "lastMessageAt",
    createdAt: "createdAt",
    updatedAt: "updatedAt",
  },
  defaultSort: "-lastMessageAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["requesterName", "lastPreview"],
});

/** The four queues a desk shows (§9.1). `following` and `mentioned` come with the participants' routes. */
export const CONVERSATION_VIEWS = ["mine", "unassigned", "department", "all"] as const;
export type ConversationView = (typeof CONVERSATION_VIEWS)[number];

export const TICKET_STATUSES = ["NEW", "OPEN", "PENDING", "ON_HOLD", "SOLVED", "CLOSED"] as const;
export const TICKET_PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
export const CHAT_STATES = ["QUEUED", "OFFERED", "ACTIVE", "ENDED"] as const;

/** What an operator posts as their attention on a conversation (§5.5). */
export const PRESENCE_STATES = ["viewing", "typing", "left"] as const;
export type PresenceState = (typeof PRESENCE_STATES)[number];

/** Where an operator types (#183 D7): the reply the requester reads, or a note they never do. */
export const TYPING_TARGETS = ["reply", "note"] as const;
export type TypingTarget = (typeof TYPING_TARGETS)[number];

/** The most messages one page of a thread holds. */
export const MESSAGE_PAGE_MAX = 100;
export const MESSAGE_PAGE_DEFAULT = 50;

const ID = { type: "string", minLength: 1, maxLength: 64 } as const;
const SEQ = { type: "integer", minimum: 0, maximum: 2_147_483_647 } as const;
const dateTime = { type: "string", format: "date-time" } as const;
const nullableDateTime = { type: ["string", "null"], format: "date-time" } as const;

const operatorSchema = namedSchema("HelpdeskOperator", {
  type: ["object", "null"],
  additionalProperties: false,
  description: "An operator, by name only.",
  properties: {
    id: { type: "string" },
    firstName: { type: ["string", "null"] },
    lastName: { type: ["string", "null"] },
  },
  required: ["id", "firstName", "lastName"],
} as const);

const ticketSummarySchema = {
  type: ["object", "null"],
  additionalProperties: false,
  description: "The conversation's ticket, or null when it is not one.",
  properties: {
    number: { type: "integer", description: "Per organisation, from 1." },
    subject: { type: "string" },
    status: { type: "string", enum: [...TICKET_STATUSES] },
    priority: { type: "string", enum: [...TICKET_PRIORITIES] },
  },
  required: ["number", "subject", "status", "priority"],
} as const;

const ticketSchema = namedSchema("HelpdeskTicket", {
  ...ticketSummarySchema,
  properties: {
    ...ticketSummarySchema.properties,
    sourceType: { type: ["string", "null"] },
    sourceId: { type: ["string", "null"] },
    firstResponseAt: nullableDateTime,
    solvedAt: nullableDateTime,
    closedAt: nullableDateTime,
    reopenCount: { type: "integer" },
    createdAt: dateTime,
    updatedAt: dateTime,
  },
  required: [
    ...ticketSummarySchema.required,
    "sourceType",
    "sourceId",
    "firstResponseAt",
    "solvedAt",
    "closedAt",
    "reopenCount",
    "createdAt",
    "updatedAt",
  ],
} as const);

const sessionSummarySchema = {
  type: ["object", "null"],
  additionalProperties: false,
  description: "The chat session that has not ended, or null: at most one per conversation.",
  properties: {
    id: { type: "string" },
    state: { type: "string", enum: [...CHAT_STATES] },
    agentId: {
      type: ["string", "null"],
      description: "The operator it is offered to or served by.",
    },
    queuedAt: dateTime,
  },
  required: ["id", "state", "agentId", "queuedAt"],
} as const;

const sessionSchema = namedSchema("HelpdeskChatSession", {
  ...sessionSummarySchema,
  properties: {
    ...sessionSummarySchema.properties,
    departmentId: { type: ["string", "null"] },
    agent: operatorSchema,
    firstSeq: { type: "integer" },
    offeredAt: nullableDateTime,
    acceptedAt: nullableDateTime,
    pageUrl: {
      type: ["string", "null"],
      description: "Where the chat started: origin and path, the query stripped.",
    },
  },
  required: [
    ...sessionSummarySchema.required,
    "departmentId",
    "agent",
    "firstSeq",
    "offeredAt",
    "acceptedAt",
    "pageUrl",
  ],
} as const);

const conversationProperties = {
  id: { type: "string" },
  organizationId: {
    type: "string",
    description: "The acting organisation's, except for an operator who oversees every one.",
  },
  channel: { type: "string" },
  departmentId: { type: ["string", "null"], description: "Null: routed to no team." },
  assignee: operatorSchema,
  isOpen: { type: "boolean" },
  closedAt: nullableDateTime,
  isSpam: { type: "boolean" },
  tags: { type: "array", items: { type: "string" } },
  requesterName: {
    type: ["string", "null"],
    description:
      "What to call the requester, the panel's `requester.name`: the name they gave when they " +
      "wrote, else the one their site gave for them, else, for an operator of the instance, their " +
      "account's. Null: none of these, or an account's that the caller may not read.",
  },
  lastSeq: { type: "integer", description: "The last `seq`, notes included." },
  lastPublicSeq: { type: "integer" },
  lastMessageAt: { ...nullableDateTime, description: "The last PUBLIC message." },
  lastRequesterMessageAt: nullableDateTime,
  lastAgentMessageAt: { ...nullableDateTime, description: "The last public reply." },
  lastPreview: {
    type: ["string", "null"],
    description: "Up to 140 characters of the last PUBLIC text; never a note.",
  },
  readSeq: {
    type: "integer",
    description: "How far the caller has read, in `seq` (`POST …/receipts`); 0 before they have.",
  },
  unread: {
    type: "integer",
    description: "`lastSeq − readSeq`, at least 0: the caller's own count, notes included.",
  },
  version: {
    type: "integer",
    description:
      "Rises with every change of the assignee, the team, the tags or the spam mark, never with " +
      "a message: what `PATCH /conversations/{id}` takes as `If-Match`.",
  },
  createdAt: dateTime,
  updatedAt: dateTime,
} as const;

const CONVERSATION_REQUIRED = Object.keys(conversationProperties);

const conversationSummarySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...conversationProperties,
    ticket: ticketSummarySchema,
    session: sessionSummarySchema,
  },
  required: [...CONVERSATION_REQUIRED, "ticket", "session"],
} as const;

/** Who vouches for the requester's name and email at the desk (`requester-identity.ts`). */
export const REQUESTER_IDENTITIES = ["account", "site", "typed"] as const;

const requesterSchema = namedSchema("HelpdeskRequester", {
  type: "object",
  additionalProperties: false,
  description:
    "Who the conversation is with: the snapshot it was opened with. For an operator of the " +
    "instance (acting at the root, or holding `helpdesk:oversee@all_orgs`), the account fills " +
    "what the snapshot lacks: its name, email, phone and language. An organisation's operator " +
    "sees only the snapshot, which holds what the requester gave that organisation. For a site's " +
    "visitor at a `jwt` widget, the name its site's signed token gave fills an empty name. " +
    "`identity` says who vouches for the `name` and `email` shown. " +
    "`previousCount` counts only conversations the caller may see.",
  properties: {
    userId: { type: ["string", "null"] },
    visitorId: { type: ["string", "null"] },
    name: { type: ["string", "null"] },
    email: { type: ["string", "null"] },
    phone: { type: ["string", "null"] },
    locale: { type: ["string", "null"] },
    identity: {
      type: "string",
      enum: REQUESTER_IDENTITIES,
      description:
        "Who vouches for the `name` and `email` shown, the weaker of the two. `account`: each is " +
        "the account's, or was written from it when a signed-in requester opened the ticket. " +
        "`site`: the requester is a visitor a site's signed token named (`jwt`), and the name is " +
        "the token's. `typed`: somebody typed one of them, at a pre-chat form, a form or a guest's " +
        "ticket, and nobody vouched for it. A non-null `userId` with `typed` is a real link to an " +
        "account (a sign-in happened) beside words that are not the account's: do not hand an " +
        "account's orders or data to whoever the typed name and address claim to be. With " +
        "neither shown: `account` when an account is named, `site` for a site's visitor, else " +
        "`typed`. Never vouches for `phone`.",
    },
    previousCount: {
      type: "integer",
      description: "The requester's other conversations here that the caller may see.",
    },
  },
  required: [
    "userId",
    "visitorId",
    "name",
    "email",
    "phone",
    "locale",
    "identity",
    "previousCount",
  ],
} as const);

const conversationDetailSchema = namedSchema("HelpdeskConversation", {
  type: "object",
  additionalProperties: false,
  properties: {
    ...conversationProperties,
    following: {
      type: "boolean",
      description: "Whether the caller follows it (`POST` and `DELETE …/participants`).",
    },
  },
  required: [...CONVERSATION_REQUIRED, "following"],
} as const);

const messageSchema = namedSchema("HelpdeskMessage", {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    seq: { type: "integer" },
    publicSeq: { type: ["integer", "null"], description: "Null exactly for a note." },
    kind: { type: "string", enum: ["TEXT", "EVENT"] },
    visibility: { type: "string", enum: ["PUBLIC", "INTERNAL"] },
    authorType: { type: "string", enum: ["REQUESTER", "AGENT", "SYSTEM", "INTEGRATION"] },
    author: {
      ...operatorSchema,
      description:
        "The operator who wrote it, by name, for a staff author (`AGENT`, `SYSTEM`, `INTEGRATION`). " +
        "Null for every `REQUESTER` message, a signed-in one included: the client names the " +
        "requester by the conversation's `requesterName`.",
    },
    body: { type: ["string", "null"], description: "Null for an EVENT, and once redacted." },
    event: openResponse(
      "an EVENT message's payload, `{ type, … }`: each event type (assigned, status, routed, …) " +
        "carries its own fields, written by the system and never by a requester; null for TEXT",
      { nullable: true },
    ),
    channel: { type: "string" },
    clientMessageId: { type: ["string", "null"] },
    rev: { type: "integer", description: "Rises on a note's edit and on a redaction." },
    editedAt: nullableDateTime,
    redactedAt: nullableDateTime,
    attachments: {
      type: "array",
      items: requesterAttachmentSchema,
      description:
        "Its files, in the order they were sent, as the requester's thread lists them: `pending` " +
        "until the scan clears one, an infected one never. A note's files are the desk's alone. " +
        "Open one with `GET …/attachments/{attachmentId}/link`.",
    },
    createdAt: dateTime,
  },
  required: [
    "id",
    "seq",
    "publicSeq",
    "kind",
    "visibility",
    "authorType",
    "author",
    "body",
    "event",
    "channel",
    "clientMessageId",
    "rev",
    "editedAt",
    "redactedAt",
    "attachments",
    "createdAt",
  ],
} as const);

export const conversationIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: ID },
  required: ["id"],
} as const;

export const conversationListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...conversationListContract.queryProperties,
    ...paginationQueryProperties,
    view: {
      type: "string",
      enum: [...CONVERSATION_VIEWS],
      default: "all",
      description:
        "`mine`: assigned to the caller. `unassigned`: assigned to nobody. `department`: routed to " +
        "one of the caller's teams (with `helpdesk:work`). `all`: everything the caller may see.",
    },
    isOpen: { type: "boolean", description: "Only open, or only closed, conversations." },
    departmentId: ID,
    assigneeId: ID,
    channel: { type: "string", minLength: 1, maxLength: 32 },
    tag: { type: "string", minLength: 1, maxLength: 64 },
    kind: {
      type: "string",
      enum: ["ticket", "chat"],
      description: "`ticket`: has a ticket. `chat`: has had a chat session.",
    },
    status: { type: "string", enum: [...TICKET_STATUSES], description: "The ticket's status." },
    priority: { type: "string", enum: [...TICKET_PRIORITIES] },
    sessionState: {
      type: "string",
      enum: CHAT_STATES.filter((s) => s !== "ENDED"),
      description: "The state of the chat session that has not ended.",
    },
  },
} as const;

export const conversationListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    conversations: { type: "array", items: conversationSummarySchema },
    ...paginationMetaProperties,
  },
  required: ["conversations", "total", "page", "pageSize"],
} as const;

export const conversationCountsResponseSchema = {
  type: "object",
  additionalProperties: false,
  description: "Open conversations only, each count over what the caller may see.",
  properties: {
    mine: { type: "integer", description: "`view=mine&isOpen=true`'s total." },
    unassigned: { type: "integer", description: "`view=unassigned&isOpen=true`'s total." },
    department: { type: "integer", description: "`view=department&isOpen=true`'s total." },
    all: { type: "integer", description: "`view=all&isOpen=true`'s total." },
    byDepartment: {
      type: "object",
      additionalProperties: { type: "integer" },
      description: "Department id → open conversations routed there. A team with none is absent.",
    },
    chatsWaiting: { type: "integer", description: "With a chat session in `QUEUED`." },
  },
  required: ["mine", "unassigned", "department", "all", "byDepartment", "chatsWaiting"],
} as const;

const linkedTicketProperties = {
  conversationId: { type: "string" },
  number: { type: "integer", description: "The ticket's number in its organisation." },
} as const;

/** #340: a ticket opened from a closed one, both ways. */
const relatedSchema = {
  type: "object",
  additionalProperties: false,
  description:
    "The tickets linked to this one, each only where the caller may see it. A closed ticket takes no " +
    "reply: its requester opens a new one from it.",
  properties: {
    followUpOf: {
      type: ["object", "null"],
      additionalProperties: false,
      description: "The closed ticket this one was opened from.",
      properties: linkedTicketProperties,
      required: ["conversationId", "number"],
    },
    followUps: {
      type: "array",
      description: "The tickets opened from this one, by number.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: linkedTicketProperties,
        required: ["conversationId", "number"],
      },
    },
  },
  required: ["followUpOf", "followUps"],
} as const;

export const conversationDetailResponseSchema = namedSchema("HelpdeskConversationDetail", {
  type: "object",
  additionalProperties: false,
  properties: {
    conversation: conversationDetailSchema,
    ticket: ticketSchema,
    related: relatedSchema,
    session: sessionSchema,
    requester: requesterSchema,
  },
  required: ["conversation", "ticket", "related", "session", "requester"],
} as const);

/**
 * What an assignment and a release answer (#333): the conversation as `GET`
 * reads it, or, when the move took it out of the caller's sight, where it went.
 */
export const conversationMovedResponseSchema = namedSchema("HelpdeskConversationMove", {
  type: "object",
  additionalProperties: false,
  properties: {
    conversation: {
      ...conversationDetailSchema,
      type: ["object", "null"],
      description:
        "As `GET` reads it after the move. Null when the caller no longer sees it: the move is " +
        "done, and `moved` says where it went.",
    },
    ticket: ticketSchema,
    related: {
      ...relatedSchema,
      type: ["object", "null"],
      description: "As `GET` reads it; null exactly when `conversation` is.",
    },
    session: sessionSchema,
    requester: {
      ...requesterSchema,
      type: ["object", "null"],
      description: "As `GET` reads it; null exactly when `conversation` is.",
    },
    moved: {
      type: ["object", "null"],
      additionalProperties: false,
      description:
        "Set exactly when `conversation` is null: where this move put the conversation, under the " +
        "names a transfer answers with. Null while the caller still sees it.",
      properties: {
        conversationId: { type: "string" },
        assigneeId: { type: ["string", "null"], description: "Who owns it; null: nobody." },
        departmentId: { type: ["string", "null"], description: "Its team; null: none." },
        department: {
          ...teamNameSchema,
          type: ["object", "null"],
          description: "That team by name, for whoever cannot read it; null: none.",
        },
      },
      required: ["conversationId", "assigneeId", "departmentId", "department"],
    },
  },
  required: ["conversation", "ticket", "related", "session", "requester", "moved"],
} as const);

export const messageListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    afterSeq: { ...SEQ, description: "Only messages with a `seq` above this, oldest first." },
    beforeSeq: {
      ...SEQ,
      description: "Only messages with a `seq` below this: the `limit` closest to it.",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: MESSAGE_PAGE_MAX,
      default: MESSAGE_PAGE_DEFAULT,
    },
  },
} as const;

export const messageListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    messages: {
      type: "array",
      items: messageSchema,
      description: "By `seq`, oldest first, notes included.",
    },
    lastSeq: {
      type: "integer",
      description: "The conversation's last `seq` as this read found it.",
    },
    hasMore: {
      type: "boolean",
      description:
        "More messages lie beyond this page in the direction asked: after it for `afterSeq` (or " +
        "for both bounds), before it otherwise.",
    },
  },
  required: ["messages", "lastSeq", "hasMore"],
} as const;

export const receiptBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    readSeq: {
      ...SEQ,
      description:
        "The highest `seq` the caller has seen. Only rises; above the conversation's `lastSeq` " +
        "it is held at `lastSeq`.",
    },
  },
  required: ["readSeq"],
} as const;

export const presenceBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    state: {
      type: "string",
      enum: [...PRESENCE_STATES],
      description: "`viewing` or `typing` for the next 30 s; `left` ends it at once.",
    },
  },
  required: ["state"],
} as const;

export const typingBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    active: {
      type: "boolean",
      description:
        "`true` while the caller types, again at most every 2 s; `false` when they stop.",
    },
    target: {
      type: "string",
      enum: [...TYPING_TARGETS],
      description:
        "Where they type. `reply` is told to the requester too; `note` to the desk only. " +
        "Required, so that a client that forgets it never tells the requester of a note.",
    },
  },
  required: ["active", "target"],
} as const;

// ---------------------------------------------------------------------------
// The operator's writes (#182 C5b, D-011 §9.1)
// ---------------------------------------------------------------------------

/** The longest body a reply or a note takes: C3's `HELPDESK_MESSAGE_BODY_MAX`. */
export const MESSAGE_BODY_MAX = 10_000;
/** The statuses an operator sets by hand; CLOSED is the sweep's and NEW is where a ticket starts. */
export const SETTABLE_STATUSES = ["OPEN", "PENDING", "ON_HOLD", "SOLVED"] as const;

const NULLABLE_ID = { type: ["string", "null"], minLength: 1, maxLength: 64 } as const;
const body = (description: string) =>
  ({ type: "string", minLength: 1, maxLength: MESSAGE_BODY_MAX, description }) as const;
const CLIENT_MESSAGE_ID = {
  type: "string",
  format: "uuid",
  description:
    "The client's UUID for this write. A retry with the same one stores nothing more and answers " +
    "what the first stored, with 200.",
} as const;
const setStatusSchema = {
  type: "string",
  enum: [...SETTABLE_STATUSES],
  description: "The ticket's status to set with it (C4's machine). Ignored without a ticket.",
} as const;

export const attachmentIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: ID, attachmentId: ID },
  required: ["id", "attachmentId"],
} as const;

export const messageIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: ID, mid: ID },
  required: ["id", "mid"],
} as const;

export const postMessageBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    body: body("The text. A public reply is the requester's to read; a note never is."),
    visibility: {
      type: "string",
      enum: ["PUBLIC", "INTERNAL"],
      description: "`PUBLIC`: a reply the requester sees. `INTERNAL`: a note for operators only.",
    },
    clientMessageId: CLIENT_MESSAGE_ID,
    basedOnSeq: {
      ...SEQ,
      description:
        "The last `seq` the caller had read. A public reply behind somebody else's newer public " +
        "message is 409 `helpdesk.stale_reply` (`details.latestSeq`) unless `force`.",
    },
    force: { type: "boolean", description: "Send the public reply even though it is stale." },
    setStatus: setStatusSchema,
    cannedReplyId: {
      ...ID,
      description:
        "#182 C11: the canned reply `body` came from, as the composer left it. Its placeholders " +
        "(`{{requester.name}}`, `{{agent.name}}`, `{{conversation.number}}`) are filled from the " +
        "conversation; a reply the caller cannot use here is 404 `helpdesk.canned_reply_not_found`.",
    },
    attachmentIds: {
      type: "array",
      maxItems: 5,
      uniqueItems: true,
      items: ID,
      description:
        "Files the caller uploaded to this conversation (`POST …/attachments`) and has not sent " +
        "yet, in the order to show them. One that is not theirs, not this conversation's, sent " +
        "already or found infected is 422 `helpdesk.attachment_not_usable`, and nothing is written.",
    },
  },
  required: ["body", "visibility", "clientMessageId"],
} as const;

export const postMessageResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    message: messageSchema,
    ticket: { ...ticketSchema, description: "The ticket after the write, or null." },
  },
  required: ["message", "ticket"],
} as const;

export const editNoteBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: { body: body("The note's new text.") },
  required: ["body"],
} as const;

export const messageResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { message: messageSchema },
  required: ["message"],
} as const;

export const redactBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    reason: {
      type: "string",
      minLength: 1,
      maxLength: 500,
      description: "Why: kept in the audit entry, never on the thread.",
    },
  },
  required: ["reason"],
} as const;

export const assignBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    assigneeId: {
      ...NULLABLE_ID,
      description: "Who owns it next; null takes the owner away. Absent: kept, or see below.",
    },
    departmentId: {
      ...NULLABLE_ID,
      description:
        "Which team holds it next; null leaves it unrouted. With no `assigneeId`, the owner stays " +
        "if they are on the new team, and the conversation waits in its queue otherwise.",
    },
    note: {
      type: "string",
      maxLength: 2000,
      description:
        "Why, written on the thread as part of the move (internal). Required when the team changes.",
    },
  },
  anyOf: [{ required: ["assigneeId"] }, { required: ["departmentId"] }],
} as const;

export const patchConversationBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    tags: {
      type: "array",
      maxItems: 20,
      items: { type: "string", minLength: 1, maxLength: 50 },
      description: "The whole list: trimmed, lower-cased and without repeats when stored.",
    },
  },
  required: ["tags"],
} as const;

/** The conversation's `version`, as `If-Match` carries it on `PATCH /conversations/{id}`. */
export const conversationIfMatchHeadersSchema = {
  type: "object",
  required: ["if-match"],
  properties: {
    "if-match": {
      type: "string",
      pattern: '^(W/)?"?[0-9]{1,10}"?$',
      description:
        "The conversation's `version` as last read. A conversation changed since (its assignee, " +
        "team, tags or spam mark; never a message) is 409 `helpdesk.conflict`, and nothing is " +
        "written. With no header, 400.",
    },
  },
  additionalProperties: true,
} as const;

/** The ticket's `updatedAt`, as `If-Match` carries it on `PATCH /tickets/{conversationId}`. */
export const ticketIfMatchHeadersSchema = {
  type: "object",
  required: ["if-match"],
  properties: {
    "if-match": {
      type: "string",
      minLength: 1,
      maxLength: 40,
      description:
        "The ticket's `updatedAt` as last read (ISO 8601). A ticket changed since, by anybody " +
        "(a reply that reopened it included), is 409 `helpdesk.conflict`, and nothing is " +
        "written. With no header, 400.",
    },
  },
  additionalProperties: true,
} as const;

export const spamBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    isSpam: {
      type: "boolean",
      default: true,
      description: "`false` takes the mark off a conversation marked by mistake.",
    },
  },
} as const;

export const participantsResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    participants: {
      type: "array",
      description: "Who follows the conversation, or was mentioned in it. Grants no visibility.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          user: operatorSchema,
          role: { type: "string", description: "`follower`, `mentioned` or `collaborator`." },
          createdAt: dateTime,
        },
        required: ["user", "role", "createdAt"],
      },
    },
  },
  required: ["participants"],
} as const;

export const createTicketBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    requester: {
      description:
        "Who the ticket is for: an account (`userId`) or a guest address (`email`, `name`). An " +
        "address is never matched to an account.",
      oneOf: [
        {
          type: "object",
          additionalProperties: false,
          properties: { userId: ID },
          required: ["userId"],
        },
        {
          type: "object",
          additionalProperties: false,
          properties: {
            email: { type: "string", format: "email", maxLength: 254 },
            name: { type: "string", minLength: 1, maxLength: 120 },
          },
          required: ["email"],
        },
      ],
    },
    subject: { type: "string", minLength: 1, maxLength: 250 },
    body: body("The first message, as the operator took it down."),
    visibility: {
      type: "string",
      enum: ["PUBLIC", "INTERNAL"],
      default: "PUBLIC",
      description: "`PUBLIC`: the requester's first message. `INTERNAL`: a note to start with.",
    },
    priority: { type: "string", enum: [...TICKET_PRIORITIES] },
    departmentId: { ...ID, description: "The team it goes to; absent, it is unrouted." },
    clientMessageId: {
      ...CLIENT_MESSAGE_ID,
      description:
        "The client's UUID for this request. A retry with the same one opens nothing more and " +
        "answers the ticket the first opened, with 200.",
    },
  },
  required: ["requester", "subject", "body", "clientMessageId"],
} as const;

export const createTicketResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    conversationId: { type: "string" },
    ticket: ticketSchema,
  },
  required: ["conversationId", "ticket"],
} as const;

export const ticketParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { conversationId: ID },
  required: ["conversationId"],
} as const;

export const patchTicketBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    status: setStatusSchema,
    priority: { type: "string", enum: [...TICKET_PRIORITIES] },
    subject: { type: "string", minLength: 1, maxLength: 250 },
  },
} as const;

export const ticketResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { ticket: ticketSchema },
  required: ["ticket"],
} as const;

export const BULK_ACTION_NAMES = [
  "assign",
  "release",
  "status",
  "priority",
  "tag",
  "spam",
] as const;

export const bulkBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: {
      type: "string",
      enum: [...BULK_ACTION_NAMES],
      description:
        "`assign` (`helpdesk:assign`; `params.assigneeId`, `params.departmentId`, `params.note`), " +
        "`release` (`helpdesk:assign`: back to the queue, whoever owns it), `status` and " +
        "`priority` (`params.status`, `params.priority`), `tag` (`params.add`, `params.remove`), " +
        "`spam` (`helpdesk:moderate`; `params.isSpam`).",
    },
    ids: {
      type: "array",
      minItems: 1,
      maxItems: 100,
      items: ID,
      description: "Conversation ids; a repeat is done once.",
    },
    params: {
      type: "object",
      additionalProperties: false,
      default: {},
      properties: {
        assigneeId: NULLABLE_ID,
        departmentId: NULLABLE_ID,
        note: { type: "string", maxLength: 2000 },
        status: { type: "string", enum: [...SETTABLE_STATUSES] },
        priority: { type: "string", enum: [...TICKET_PRIORITIES] },
        add: {
          type: "array",
          maxItems: 20,
          items: { type: "string", minLength: 1, maxLength: 50 },
        },
        remove: {
          type: "array",
          maxItems: 20,
          items: { type: "string", minLength: 1, maxLength: 50 },
        },
        isSpam: { type: "boolean" },
      },
    },
  },
  required: ["action", "ids"],
} as const;

export const bulkResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: { type: "string", enum: [...BULK_ACTION_NAMES] },
    processed: { type: "integer", description: "Distinct ids attempted." },
    succeeded: { type: "integer" },
    failed: { type: "integer" },
    results: {
      type: "array",
      description: "One per distinct id, in the order sent.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          id: { type: "string" },
          ok: { type: "boolean" },
          error: { type: "string", description: "The refusal's default sentence." },
          errorKey: {
            type: "string",
            description:
              "The refusal's key, as the single-record route answers it: an id the caller may " +
              "not see is `helpdesk.conversation_not_found`, as a missing one.",
          },
        },
        required: ["id", "ok"],
      },
    },
  },
  required: ["action", "processed", "succeeded", "failed", "results"],
} as const;
