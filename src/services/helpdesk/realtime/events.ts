import { logger } from "../../../lib/logger.js";
import { requesterNameForAll } from "../core/requester-identity.js";
import {
  kindSwitchedOn,
  realtimeApi,
  type AnyStreamKind,
} from "../../../modules/kernel/public/realtime.js";
import type { HelpdeskMessageRow } from "../../../repositories/helpdesk/message.repository.js";
import {
  findAuthorName,
  type ConversationSnapshot,
} from "../../../repositories/helpdesk/realtime.repository.js";
import {
  agentNamesIn,
  findPublicMessage,
} from "../../../repositories/helpdesk/requester.repository.js";
import type { HelpdeskTicketStatus as TicketStatus } from "../../../generated/prisma/enums.js";
import { AppError } from "../../../utils/app-error.js";
import { attachmentsOfMessages } from "../requester/attachments.service.js";
import {
  requesterStatus,
  toRequesterMessage,
  type RequesterAttachmentView,
} from "../requester/ticket-view.js";
import { staffAuthorId } from "../core/message-author.js";
import { UNROUTED_QUEUE_PREFIX } from "./audiences.js";
import {
  HELPDESK_AGENT_STREAM,
  HELPDESK_DESK_STREAM,
  HELPDESK_QUEUE_STREAM,
  HELPDESK_STREAM_KINDS,
  HELPDESK_THREAD_STREAM,
} from "./kinds.js";

/**
 * What the helpdesk says on its topics, and how (#182 C9, D-011 §5.4, §5.6):
 * the event data built from committed rows, and one delivery that tells "not
 * switched on" from "not reachable" from "a bug".
 *
 * Every builder reads what is committed: a state event is a snapshot of the
 * row after the write, so two of them arriving out of order still leave a
 * client with a state that existed, and the next one corrects it.
 */

/** What one publish is: a topic, an event, and the kind whose switches it follows. */
export interface Said {
  readonly kind: AnyStreamKind;
  readonly topic: string;
  readonly name: string;
  readonly data: unknown;
}

/** What a delivery did: something went out, nothing was to go out, or the store refused it. */
export type Delivered = "published" | "skipped" | "failed";

/**
 * A body larger than this many bytes, as the event carries it, is cut (§5.6).
 * An event is capped at 16 KB of JSON and Persian text is two bytes a
 * character, so the 10 000 characters a message may hold do not fit; the
 * event then says `truncated: true` and the client reads the message by REST.
 */
export const EVENT_BODY_BYTES = 8 * 1024;

/** The bytes one string takes inside the event's JSON: its UTF-8, with `"`, `\` and controls escaped. */
const encodedBytes = (text: string) => Buffer.byteLength(JSON.stringify(text), "utf8") - 2;

/**
 * `text` cut so that it takes at most `maxBytes` inside the event's JSON, at a
 * character boundary. Measured encoded, not raw: a newline is two bytes there.
 */
export function cutToBytes(text: string, maxBytes: number): { text: string; cut: boolean } {
  if (encodedBytes(text) <= maxBytes) return { text, cut: false };
  let bytes = 0;
  let out = "";
  for (const char of text) {
    const size = encodedBytes(char);
    if (bytes + size > maxBytes) break;
    bytes += size;
    out += char;
  }
  return { text: out, cut: true };
}

const bodyOf = (body: string | null) => {
  if (body === null) return { body: null, truncated: false };
  const { text, cut } = cutToBytes(body, EVENT_BODY_BYTES);
  return { body: text, truncated: cut };
};

/** The longest file name an event carries, as the kinds' schemas bound it. */
const FILE_NAME_MAX = 255;

const clip = (text: string | null, max = 200) =>
  text === null ? null : Array.from(text).slice(0, max).join("");
const iso = (at: Date | null) => (at ? at.toISOString() : null);

/**
 * A message's files as an event carries them, on the desk's topic and on the
 * requester's alike: each name held to the kinds' schema's 255 characters. A
 * stored name has no bound, and one too long would make the closed schema
 * refuse the whole event, so its reader would never be told of the message.
 */
const eventFiles = (files: readonly RequesterAttachmentView[]): RequesterAttachmentView[] =>
  files.map((file) => ({ ...file, name: clip(file.name, FILE_NAME_MAX)! }));

// ---------------------------------------------------------------------------
// Topics
// ---------------------------------------------------------------------------

export const deskTopic = (conversationId: string) =>
  realtimeApi.topic(HELPDESK_DESK_STREAM, conversationId);
export const threadTopic = (conversationId: string) =>
  realtimeApi.topic(HELPDESK_THREAD_STREAM, conversationId);
export const agentTopic = (organizationId: string, userId: string) =>
  realtimeApi.topic(HELPDESK_AGENT_STREAM, `${organizationId}_${userId}`);
/** A team's queue, or the organisation's unrouted one. */
export const queueTopic = (organizationId: string, departmentId: string | null) =>
  realtimeApi.topic(
    HELPDESK_QUEUE_STREAM,
    departmentId ?? `${UNROUTED_QUEUE_PREFIX}${organizationId}`,
  );

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/** A message as the desk reads it (`desk.message`): every message, public and internal. */
export async function deskMessage(message: HelpdeskMessageRow): Promise<Said> {
  // A requester is named by nobody's account (#182 T1): the event has no
  // reader to ask, so it carries what every reader of the desk may see.
  const authorId = staffAuthorId(message);
  const [author, files] = await Promise.all([
    authorId ? findAuthorName(authorId) : null,
    attachmentsOfMessages([message.id]),
  ]);
  const redacted = message.redactedAt !== null;
  return {
    kind: HELPDESK_DESK_STREAM,
    topic: deskTopic(message.conversationId),
    name: "message",
    data: {
      id: message.id,
      seq: message.seq,
      publicSeq: message.publicSeq,
      rev: message.rev,
      kind: message.kind,
      visibility: message.visibility,
      authorType: message.authorType,
      authorUserId: message.authorUserId,
      author: author
        ? {
            id: author.id,
            firstName: clip(author.firstName),
            lastName: clip(author.lastName),
          }
        : null,
      ...bodyOf(redacted ? null : message.body),
      redacted,
      event: (message.event as Record<string, unknown> | null) ?? null,
      channel: message.channel,
      clientMessageId: message.clientMessageId,
      // The files as `GET …/messages` lists them; opened by the desk's link route.
      attachments: eventFiles(files.get(message.id) ?? []),
      createdAt: message.createdAt.toISOString(),
    },
  };
}

/**
 * A message as its requester reads it (`thread.message`), or null for one
 * they may not read. 🔒 The row is read again through the requester's own
 * query (`findPublicMessage`: PUBLIC and TEXT only, the same one
 * `GET …/messages` reads) and shaped by the requester's own mapper, so a note
 * or an internal event has no way onto the thread: the query does not find
 * it, and the mapper has no field for what makes it internal.
 */
export async function threadMessage(
  message: HelpdeskMessageRow,
  organizationId: string,
): Promise<Said | null> {
  const visible = await findPublicMessage(message.conversationId, message.id);
  if (!visible) return null;
  const agentIds =
    visible.authorType !== "REQUESTER" && visible.authorUserId ? [visible.authorUserId] : [];
  const [names, files] = await Promise.all([
    agentNamesIn(organizationId, agentIds),
    attachmentsOfMessages([visible.id]),
  ]);
  const view = toRequesterMessage(visible, names, files.get(visible.id) ?? []);
  return {
    kind: HELPDESK_THREAD_STREAM,
    topic: threadTopic(message.conversationId),
    name: "message",
    data: {
      ...view,
      author: { type: view.author.type, name: clip(view.author.name) },
      ...bodyOf(view.body),
      attachments: eventFiles(view.attachments),
      rev: message.rev,
      // What the requester's client sent it with; an operator's key is theirs.
      clientMessageId: visible.authorType === "REQUESTER" ? message.clientMessageId : null,
    },
  };
}

// ---------------------------------------------------------------------------
// Conversations and tickets
// ---------------------------------------------------------------------------

const kindOf = (s: ConversationSnapshot) => (s.ticket ? "ticket" : "chat");

/** `desk.conversation`: who has it, which team, whether it is open, its tags. */
export function deskConversation(s: ConversationSnapshot): Said {
  return {
    kind: HELPDESK_DESK_STREAM,
    topic: deskTopic(s.id),
    name: "conversation",
    data: {
      assigneeId: s.assigneeId,
      departmentId: s.departmentId,
      isOpen: s.isOpen,
      tags: s.tags.slice(0, 20),
    },
  };
}

/** `agent.conversation`, on its assignee's topic: one line of their list. */
function agentConversation(s: ConversationSnapshot, assigneeId: string): Said {
  return {
    kind: HELPDESK_AGENT_STREAM,
    topic: agentTopic(s.organizationId, assigneeId),
    name: "conversation",
    data: {
      id: s.id,
      kind: kindOf(s),
      number: s.ticket?.number ?? null,
      lastSeq: s.lastSeq,
      lastPreview: clip(s.lastPreview),
      lastMessageAt: iso(s.lastMessageAt),
      requesterName: clip(requesterNameForAll(s)),
      isOpen: s.isOpen,
      ticketStatus: s.ticket?.status ?? null,
    },
  };
}

/** `queue.conversation`, on the queue it is in now: one row of that queue. */
function queueConversation(s: ConversationSnapshot): Said {
  return {
    kind: HELPDESK_QUEUE_STREAM,
    topic: queueTopic(s.organizationId, s.departmentId),
    name: "conversation",
    data: {
      id: s.id,
      kind: kindOf(s),
      number: s.ticket?.number ?? null,
      departmentId: s.departmentId,
      assigneeId: s.assigneeId,
      isOpen: s.isOpen,
      lastMessageAt: iso(s.lastMessageAt),
      lastPreview: clip(s.lastPreview),
      priority: s.ticket?.priority ?? null,
    },
  };
}

/** The summaries a change to a conversation owes the lists: its queue's, and its assignee's. */
export function summaries(s: ConversationSnapshot): Said[] {
  return [queueConversation(s), ...(s.assigneeId ? [agentConversation(s, s.assigneeId)] : [])];
}

/** `desk.ticket`: its status and priority, as the desk is shown them. */
export function deskTicket(s: ConversationSnapshot): Said[] {
  if (!s.ticket) return [];
  return [
    {
      kind: HELPDESK_DESK_STREAM,
      topic: deskTopic(s.id),
      name: "ticket",
      data: { number: s.ticket.number, status: s.ticket.status, priority: s.ticket.priority },
    },
  ];
}

/** `thread.ticket`: the status as the requester is shown it (`ticket-view.ts`). */
export function threadTicket(s: ConversationSnapshot): Said[] {
  if (!s.ticket) return [];
  return [
    {
      kind: HELPDESK_THREAD_STREAM,
      topic: threadTopic(s.id),
      name: "ticket",
      data: { number: s.ticket.number, statusCategory: requesterStatus(s.ticket.status) },
    },
  ];
}

/**
 * Whether a status move is one the requester is shown: the category they see
 * changed (`requesterStatus`). PENDING to ON_HOLD, NEW to OPEN, a priority, a
 * note: none of it is theirs to be told, and an event on their topic for it
 * would tell them that the team did something.
 */
export const requesterSeesMove = (moved: { from: TicketStatus; to: TicketStatus }) =>
  requesterStatus(moved.from) !== requesterStatus(moved.to);

/** `agent.assigned` / `agent.unassigned`, on that operator's topic. */
export function agentMoved(
  organizationId: string,
  userId: string,
  name: "assigned" | "unassigned",
  conversationId: string,
  by: string | null,
): Said {
  return {
    kind: HELPDESK_AGENT_STREAM,
    topic: agentTopic(organizationId, userId),
    name,
    data: { conversationId, by },
  };
}

/** `queue.removed`, on a queue the conversation has left. */
export function queueRemoved(
  organizationId: string,
  departmentId: string | null,
  conversationId: string,
): Said {
  return {
    kind: HELPDESK_QUEUE_STREAM,
    topic: queueTopic(organizationId, departmentId),
    name: "removed",
    data: { id: conversationId },
  };
}

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

/** Whether the realtime layer and any of these kinds is switched on. */
export async function anySwitchedOn(kinds: readonly AnyStreamKind[]): Promise<boolean> {
  for (const kind of kinds) if (await kindSwitchedOn(kind)) return true;
  return false;
}

/**
 * Publish each event, and say what became of them together (§5.6).
 *
 * - A kind switched off (the layer's `realtime`, or the kind's feature) is
 *   asked first and skipped: nobody is listening, and REST catches a later
 *   reader up.
 * - A publish the layer refuses as invalid (400: an event off its schema, too
 *   large) is a bug, not an outage: logged as an error and not retried.
 * - With `strict`, a store that cannot be reached (503) is `failed`: the
 *   republish sweep tries the whole message again, and a client drops what it
 *   is told twice by the message's id and `rev`.
 */
export async function deliver(said: readonly Said[], strict: boolean): Promise<Delivered> {
  let published = false;
  let failed = false;
  for (const s of said) {
    if (!(await kindSwitchedOn(s.kind))) continue;
    try {
      await realtimeApi.publish(s.topic, { name: s.name, data: s.data }, { strict });
      published = true;
    } catch (error) {
      if (error instanceof AppError && error.statusCode === 503) {
        failed = true;
        continue;
      }
      if (error instanceof AppError && error.statusCode === 400) {
        logger.error(
          {
            topic: s.topic,
            event: s.name,
            messageKey: error.messageKey,
            params: error.messageParams,
          },
          "helpdesk realtime: the layer refused an event as invalid; it is a bug, and not retried",
        );
        continue;
      }
      throw error;
    }
  }
  if (failed) return "failed";
  return published ? "published" : "skipped";
}

/**
 * {@link deliver}, for a state event after its write committed: best effort.
 * Nothing it meets fails the write that caused it; the next state event, or
 * the client's REST re-read on a reset, corrects what it lost.
 */
export async function deliverBestEffort(what: string, build: () => Promise<Said[]>): Promise<void> {
  try {
    if (!(await anySwitchedOn(HELPDESK_STREAM_KINDS))) return;
    await deliver(await build(), false);
  } catch (error) {
    logger.warn(
      { what, error: (error as Error).message },
      "helpdesk realtime: a state event was lost",
    );
  }
}
