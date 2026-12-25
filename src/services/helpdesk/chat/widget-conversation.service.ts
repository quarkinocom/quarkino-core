import { isUniqueViolation } from "../../../database/unique-violation.js";
import {
  latestSession,
  lockChatConversation,
} from "../../../repositories/helpdesk/chat-lifecycle.repository.js";
import {
  findMessageByIdempotencyKey,
  lockConversation,
  type HelpdeskMessageRow,
} from "../../../repositories/helpdesk/message.repository.js";
import {
  agentNamesIn,
  findPublicMessage,
  listPublicMessages,
  raiseRequesterReadState,
  type RequesterMessageRow,
} from "../../../repositories/helpdesk/requester.repository.js";
import {
  agentDisplayName,
  findOfferedDepartments,
  findOpenChatsOfVisitor,
  findVisitorConversation,
  findVisitorTicket,
  findWidgetOpening,
  findWidgetPage,
  inWidgetTransaction,
  insertChatSession,
  insertWidgetConversation,
  listVisitorConversations,
  lockLatestSession,
  lockVisitor,
  queuePositionOf,
  raiseRequesterDelivered,
  rateSession,
  rememberVisitorContact,
  requesterPlaces,
  WIDGET_CHANNEL,
  type VisitorConversationRow,
  type WidgetPageRow,
} from "../../../repositories/helpdesk/widget-api.repository.js";
import type { WidgetConfig } from "../../../models/helpdesk/widget-config.schemas.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from "../../../utils/app-error.js";
import { pageMeta, resolvePage, type PageRequest } from "../../../utils/pagination.js";
import { isFeatureEnabled } from "../../features/feature-state.js";
import { appendMessageInTransaction, type AppendAuthor } from "../core/message.service.js";
import { HELPDESK_TICKETS_FEATURE } from "../features.js";
import { noticeAppended, noticeTicketOpened } from "../notify/dispatcher.js";
import { publishAndMark } from "../realtime/republish.js";
import { attachmentsOfMessages, linkAttachments } from "../requester/attachments.service.js";
import { replyAsRequester } from "../requester/thread.service.js";
import { toRequesterMessage, type RequesterMessageView } from "../requester/ticket-view.js";
import { requestRouting } from "../routing/triggers.js";
import { issueGuestLink } from "../guest/guest-link.service.js";
import { openTicket } from "../ticket/ticket.service.js";
import { endChatByRequester, settleChatEnd } from "./lifecycle/end.service.js";
import { reopenChatInTransaction, type ReopenOutcome } from "./lifecycle/reopen.service.js";
import { spendVisitorLimit } from "./visitor-limits.js";
import { actingAccount, readKey, type WidgetCall } from "./widget-call.js";
import { availabilityOf } from "./widget-page.service.js";
import { shows, toVisitorConversation, type VisitorConversationView } from "./widget-view.js";

/**
 * A widget visitor's conversations (#183 D3, livechat-technical §3.1, §4.1,
 * §4.3): opening one, listing and reading them, writing in them, receipts, the
 * end and the rating.
 *
 * ## Whose conversation
 *
 * Every load goes through {@link loadOwn}: by (conversation id, the visitor,
 * the visitor's widget, the widget's organisation), and an account's
 * conversation only beside that account's counted session (`readKey`). A
 * missing conversation, another visitor's, another widget's or
 * organisation's, and an account's without its session are one 404
 * `helpdesk.conversation_not_found`, with one body.
 *
 * ## What moves what
 *
 * A chat's state moves only through D1's `nextChatState` (`chat-session.ts`),
 * a ticket's only through C4's `applyTicketEvent` (C6's `replyAsRequester`),
 * and every message is C3's append. A conversation that is a ticket (an
 * offline message became one) takes no chat: a visitor's message there is a
 * reply on the ticket (D-011).
 */

const NOT_FOUND = () => new NotFoundError({ messageKey: "helpdesk.conversation_not_found" });
const TAKEN = () => new ConflictError({ messageKey: "helpdesk.message_id_taken" });
const ENDED = () => new ConflictError({ messageKey: "helpdesk.chat_ended" });

/** One of the visitor's own conversations, or the one 404. */
async function loadOwn(call: WidgetCall, conversationId: string): Promise<VisitorConversationRow> {
  const row = await findVisitorConversation(readKey(call), conversationId);
  if (!row) throw NOT_FOUND();
  return row;
}

async function pageOf(call: WidgetCall): Promise<WidgetPageRow> {
  const page = await findWidgetPage(call.widget.id);
  if (!page) throw new NotFoundError({ messageKey: "helpdesk.widget_not_found" });
  return page;
}

async function viewOf(row: VisitorConversationRow, config: WidgetConfig) {
  const session = row.chatSessions[0] ?? null;
  const queued = session !== null && (session.state === "QUEUED" || session.state === "OFFERED");
  const showAgent = shows(config, "showAgentNames");
  return toVisitorConversation(row, {
    queuePosition:
      queued && shows(config, "showQueuePosition")
        ? await queuePositionOf(row.organizationId, session.departmentId, session.queuedAt)
        : null,
    agentName:
      showAgent && session?.agentId
        ? await agentDisplayName(row.organizationId, session.agentId)
        : null,
    showAgent,
  });
}

export async function listWidgetConversations(call: WidgetCall, query: PageRequest) {
  const page = resolvePage(query);
  const { rows, total } = await listVisitorConversations(readKey(call), page);
  const { config } = await pageOf(call);
  const items: VisitorConversationView[] = [];
  for (const row of rows) items.push(await viewOf(row, config as WidgetConfig));
  return { items, ...pageMeta(total, page) };
}

export async function getWidgetConversation(call: WidgetCall, id: string) {
  const row = await loadOwn(call, id);
  return viewOf(row, (await pageOf(call)).config as WidgetConfig);
}

// ---------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------

export interface OpenWidgetConversationInput {
  body: string;
  clientMessageId: string;
  preChat?: {
    name?: string;
    email?: string;
    phone?: string;
    departmentId?: string;
  };
  /** The page the chat started on; kept as origin and path, the query and fragment dropped. */
  pageUrl?: string;
}

/** A test seam: called once the opening has been read, before the visitor's row is held. */
export interface OpenHooks {
  beforeLock?: () => Promise<void>;
}

/** `https://shop.example/p/1?q=2#x` → `https://shop.example/p/1`; anything that is no web page, null. */
export function strippedPageUrl(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username !== "" || url.password !== "") return null;
  return `${url.origin}${url.pathname}`.slice(0, 2048);
}

/** The department a chat goes to: the pre-chat answer (one the widget offers), else its only one, else none. */
async function departmentFor(
  page: WidgetPageRow,
  asked: string | undefined,
): Promise<string | null> {
  const offered = (await findOfferedDepartments(page.organizationId, page.departmentIds)).map(
    (d) => d.id,
  );
  if (asked !== undefined) {
    if (!offered.includes(asked)) {
      throw new ValidationError({ "preChat.departmentId": "helpdesk.widget_department_invalid" });
    }
    return asked;
  }
  return offered.length === 1 ? offered[0]! : null;
}

/** A ticket's subject from the message: its first line, at most 120 characters. */
function subjectOf(body: string): string {
  const line = body.split(/\r?\n/).find((l) => l.trim() !== "") ?? body;
  return Array.from(line.trim()).slice(0, 120).join("") || "Chat";
}

export interface OpenedWidgetConversation {
  conversation: VisitorConversationView;
  message: RequesterMessageView;
  created: boolean;
}

/**
 * Open a conversation from the widget (§4.1), with its first message, in one
 * transaction:
 *
 * 1. a retry with the same `clientMessageId` opens nothing and answers the
 *    first (200); the same key of another visitor is 409
 *    `helpdesk.message_id_taken`;
 * 2. the limits (`conversation`, per visitor and per address), then the act's
 *    account (rule 4: linking on this act, with a counted session);
 * 3. the visitor's row held, so a second opening waits; a chat not ended among
 *    the visitor's conversations is 409 `helpdesk.chat_already_open` with its
 *    id (only one this request may read: rule 1);
 * 4. the department: the pre-chat answer, which must be one the widget offers
 *    (422), else the widget's only one, else the organisation's unrouted queue;
 * 5. online: a chat, queued. Offline (nobody could take it, §4.4): the widget's
 *    `offlineMode` says, `ticket` (with tickets switched on) opens a ticket and
 *    needs an address to answer (422 `preChat.email`), `queued_chat` queues
 *    the chat for whoever comes;
 * 6. after the commit: the message published, the requester's notices, and
 *    routing asked to look at the chat.
 */
export async function openWidgetConversation(
  call: WidgetCall,
  input: OpenWidgetConversationInput,
  hooks: OpenHooks = {},
  now: Date = new Date(),
): Promise<OpenedWidgetConversation> {
  const organizationId = call.widget.organizationId;
  const replay = async (): Promise<OpenedWidgetConversation | null> => {
    const found = await findWidgetOpening(organizationId, input.clientMessageId);
    if (!found) return null;
    if (found.requesterVisitorId !== call.visitor.id) throw TAKEN();
    const row = await findVisitorConversation(readKey(call), found.id);
    if (!row) throw TAKEN();
    const first = await listPublicMessages(row.id, { afterSeq: 0, limit: 1 });
    const page = await pageOf(call);
    return {
      conversation: await viewOf(row, page.config as WidgetConfig),
      message: (await messageViews(row.organizationId, first))[0]!,
      created: false,
    };
  };
  const already = await replay();
  if (already) return already;

  await spendVisitorLimit("conversation", call.visitor.id, call.ip);
  const userId = await actingAccount(call);
  const key = { ...readKey(call), userId };
  const page = await pageOf(call);
  const departmentId = await departmentFor(page, input.preChat?.departmentId);
  const availability = await availabilityOf(
    call.widget,
    departmentId === null ? page.departmentIds : [departmentId],
  );
  const online =
    departmentId === null
      ? availability.state === "online"
      : availability.departments.some((d) => d.id === departmentId && d.state === "online");
  const asTicket =
    !online && page.offlineMode === "ticket" && (await isFeatureEnabled(HELPDESK_TICKETS_FEATURE));
  const email = input.preChat?.email?.trim() || null;
  if (asTicket && email === null) {
    throw new ValidationError({ "preChat.email": "helpdesk.offline_email_required" });
  }
  const author: Extract<AppendAuthor, { type: "REQUESTER" }> = {
    type: "REQUESTER",
    visitorId: call.visitor.id,
    ...(userId ? { userId } : {}),
  };

  await hooks.beforeLock?.();
  let opened: { conversationId: string; message: HelpdeskMessageRow };
  try {
    opened = await inWidgetTransaction(async (tx) => {
      if (!(await lockVisitor(tx, call.visitor.id))) {
        // Revoked since the token was read (an erasure): the one 401.
        throw new UnauthorizedError({ messageKey: "helpdesk.visitor_token_invalid" });
      }
      const open = await findOpenChatsOfVisitor(key, tx);
      if (open.length > 0) {
        throw new ConflictError({
          messageKey: "helpdesk.chat_already_open",
          details: { conversationId: open[0]!.id },
        });
      }
      const contact = {
        name: input.preChat?.name?.trim() || null,
        email,
        phone: input.preChat?.phone?.trim() || null,
      };
      const conversation = await insertWidgetConversation(tx, {
        organizationId,
        externalThreadId: input.clientMessageId,
        requesterVisitorId: call.visitor.id,
        requesterUserId: userId,
        requesterName: contact.name,
        requesterEmail: contact.email,
        requesterPhone: contact.phone,
        requesterLocale: null,
        departmentId,
      });
      const { message } = await appendMessageInTransaction(tx, {
        conversationId: conversation.id,
        kind: "TEXT",
        visibility: "PUBLIC",
        author,
        body: input.body,
        channel: WIDGET_CHANNEL,
        clientMessageId: input.clientMessageId,
      });
      if (asTicket) {
        await openTicket(tx, {
          conversationId: conversation.id,
          organizationId,
          subject: subjectOf(input.body),
          source: { type: "chat", id: conversation.id },
        });
      } else {
        await insertChatSession(tx, {
          conversationId: conversation.id,
          organizationId,
          departmentId,
          firstSeq: message.seq,
          pageUrl: strippedPageUrl(input.pageUrl),
          queuedAt: now,
        });
      }
      await rememberVisitorContact(tx, call.visitor.id, contact);
      // The visitor has read what they wrote.
      await raiseRequesterReadState(conversation.id, message.publicSeq!, tx);
      return { conversationId: conversation.id, message };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const winner = await replay();
      if (winner) return winner;
    }
    throw error;
  }

  await publishAndMark(opened.message);
  if (asTicket) {
    // An account is told in its inbox; a visitor naming no account is emailed
    // the guest link to the ticket (its number and the link, nothing typed).
    if (userId !== null) await noticeTicketOpened(opened.conversationId);
    else await issueGuestLink(opened.conversationId);
  } else await requestRouting({ conversationId: opened.conversationId });
  const row = await findVisitorConversation(key, opened.conversationId);
  const visible = await findPublicMessage(opened.conversationId, opened.message.id);
  return {
    conversation: await viewOf(row!, page.config as WidgetConfig),
    message: (await messageViews(organizationId, [visible!]))[0]!,
    created: true,
  };
}

// ---------------------------------------------------------------------------
// The thread
// ---------------------------------------------------------------------------

async function messageViews(
  organizationId: string,
  rows: readonly RequesterMessageRow[],
): Promise<RequesterMessageView[]> {
  const agentIds = [
    ...new Set(
      rows
        .filter((row) => row.authorType !== "REQUESTER" && row.authorUserId)
        .map((row) => row.authorUserId!),
    ),
  ];
  const [names, files] = await Promise.all([
    agentNamesIn(organizationId, agentIds),
    attachmentsOfMessages(rows.map((row) => row.id)),
  ]);
  return rows.map((row) => toRequesterMessage(row, names, files.get(row.id) ?? []));
}

export interface ThreadWindow {
  afterSeq?: number;
  beforeSeq?: number;
  limit: number;
}

/** A window of the public thread, oldest first, and the newest seq the visitor can read. */
export async function widgetThread(call: WidgetCall, id: string, window: ThreadWindow) {
  const row = await loadOwn(call, id);
  const rows = await listPublicMessages(row.id, window);
  if (window.beforeSeq !== undefined) rows.reverse();
  return { items: await messageViews(row.organizationId, rows), lastSeq: row.lastPublicSeq };
}

export interface WidgetMessageInput {
  body: string;
  clientMessageId: string;
  attachmentIds?: readonly string[];
}

/**
 * Write in one of the visitor's conversations. A ticket's is a reply on the
 * ticket (C6's `replyAsRequester`: C4 reopens it where it says so). A chat's
 * goes through D6's reopen (`reopenChatInTransaction`), in this transaction:
 *
 * - a session that has not ended takes the message;
 * - an ended chat within `helpdesk_chat_reopen_minutes` takes a new session
 *   on the same conversation, then the message, and the reopen is settled
 *   (published, routed) after the commit;
 * - past the window, a closed conversation, or one that never had a chat: 409
 *   `helpdesk.chat_ended` (the widget starts a new conversation);
 * - a ticket opened under it since the first read: the message is the reply on
 *   the ticket, written after this transaction, which holds its lock no more.
 *
 * A reopen never gives the visitor a second chat not ended: with another one
 * live it is 409 `helpdesk.chat_already_open` naming it, decided under the
 * visitor's row, held first as the opening holds it.
 *
 * A retry with the same `clientMessageId` answers the stored message (200),
 * read before the reopen, so it moves nothing. With a counted session the
 * visitor is linked first (rule 4).
 */
export async function sendWidgetMessage(
  call: WidgetCall,
  id: string,
  input: WidgetMessageInput,
): Promise<{ message: RequesterMessageView; created: boolean }> {
  await loadOwn(call, id);
  await spendVisitorLimit("message", call.visitor.id, call.ip);
  const userId = await actingAccount(call);
  const key = { ...readKey(call), userId };
  const author: Extract<AppendAuthor, { type: "REQUESTER" }> = {
    type: "REQUESTER",
    visitorId: call.visitor.id,
    ...(userId ? { userId } : {}),
  };
  const onTicket = async () => {
    const ticket = await findVisitorTicket(key, id);
    if (!ticket) throw ENDED();
    return replyAsRequester(ticket, author, input, WIDGET_CHANNEL);
  };

  if (await findVisitorTicket(key, id)) return onTicket();

  const conversation = await findVisitorConversation(key, id);
  if (!conversation) throw NOT_FOUND();
  const idempotency = { clientMessageId: input.clientMessageId };
  type Sent =
    | { message: HelpdeskMessageRow; chat: Extract<ReopenOutcome, { kind: "live" }> }
    | { replay: HelpdeskMessageRow }
    | { ticket: true };
  let sent: Sent;
  try {
    sent = await inWidgetTransaction(async (tx): Promise<Sent> => {
      if (!(await lockVisitor(tx, call.visitor.id))) {
        throw new UnauthorizedError({ messageKey: "helpdesk.visitor_token_invalid" });
      }
      if (!(await lockConversation(tx, id))) throw NOT_FOUND();
      const original = await findMessageByIdempotencyKey(id, idempotency, tx);
      if (original) return { replay: original };
      // The same row lock again, in the same transaction: Postgres grants it at once.
      const chat = await reopenChatInTransaction(tx, id);
      if (chat.kind === "refused") {
        if (chat.reason === "ticket") return { ticket: true };
        throw ENDED();
      }
      if (chat.created) {
        const other = (await findOpenChatsOfVisitor(key, tx)).find((c) => c.id !== id);
        if (other) {
          throw new ConflictError({
            messageKey: "helpdesk.chat_already_open",
            details: { conversationId: other.id },
          });
        }
      }
      const { message } = await appendMessageInTransaction(tx, {
        conversationId: id,
        kind: "TEXT",
        visibility: "PUBLIC",
        author,
        body: input.body,
        channel: WIDGET_CHANNEL,
        clientMessageId: input.clientMessageId,
      });
      if (input.attachmentIds?.length) {
        await linkAttachments(tx, conversation, author, message.id, input.attachmentIds);
      }
      await raiseRequesterReadState(id, message.publicSeq!, tx);
      return { message, chat };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const original = await findMessageByIdempotencyKey(id, idempotency);
      if (original) sent = { replay: original };
      else throw error;
    } else throw error;
  }
  if ("ticket" in sent) return onTicket();
  if ("replay" in sent) {
    const original = sent.replay;
    const own =
      original.authorType === "REQUESTER" &&
      original.authorVisitorId === call.visitor.id &&
      original.authorUserId === (userId ?? null);
    const visible = own ? await findPublicMessage(id, original.id) : null;
    if (!visible) throw TAKEN();
    return {
      message: (await messageViews(conversation.organizationId, [visible]))[0]!,
      created: false,
    };
  }

  // The reopen's event and routing first: its event's seq is below the message's.
  await sent.chat.settle();
  await publishAndMark(sent.message);
  await noticeAppended(sent.message);
  const visible = await findPublicMessage(id, sent.message.id);
  return {
    message: (await messageViews(conversation.organizationId, [visible!]))[0]!,
    created: true,
  };
}

/**
 * The visitor's receipts: how far they have received the thread, and how far
 * read it. Both only rise and are held to what exists; reading implies
 * receiving. Answers both places as they stand.
 */
export async function widgetReceipt(
  call: WidgetCall,
  id: string,
  input: { deliveredSeq?: number; readSeq?: number },
): Promise<{ deliveredSeq: number; readSeq: number }> {
  const row = await loadOwn(call, id);
  await spendVisitorLimit("receipt", call.visitor.id, call.ip);
  if (input.readSeq !== undefined) {
    await raiseRequesterReadState(id, Math.min(input.readSeq, row.lastPublicSeq));
  }
  if (input.deliveredSeq !== undefined) {
    await raiseRequesterDelivered(id, Math.min(input.deliveredSeq, row.lastPublicSeq));
  }
  return requesterPlaces(id);
}

// ---------------------------------------------------------------------------
// End and rating
// ---------------------------------------------------------------------------

/**
 * The visitor ends the chat: D6's `endChatByRequester`, the one writer of a
 * chat's end (`lifecycle/end.service.ts`). It writes the PUBLIC `chat_ended`
 * event, ends the session (its range closed, `missed` where no agent answered
 * in it) and leaves the conversation open: a message within
 * `helpdesk_chat_reopen_minutes` continues it in a new session, and D6's idle
 * sweep closes it once that window has passed.
 *
 * A chat that already ended is answered as it stands (200, nothing written
 * twice); a conversation that is a ticket, or that never had a chat session,
 * has no chat to end (409 `helpdesk.not_a_chat`), decided under its lock.
 */
export async function endWidgetChat(
  call: WidgetCall,
  id: string,
): Promise<VisitorConversationView> {
  const row = await loadOwn(call, id);
  if (row.ticket) throw new ConflictError({ messageKey: "helpdesk.not_a_chat" });
  const end = await inWidgetTransaction(async (tx) => {
    const conversation = await lockChatConversation(tx, id);
    if (!conversation) throw NOT_FOUND();
    if (conversation.hasTicket) throw new ConflictError({ messageKey: "helpdesk.not_a_chat" });
    if (!(await latestSession(tx, conversation.organizationId, id))) {
      throw new ConflictError({ messageKey: "helpdesk.not_a_chat" });
    }
    return endChatByRequester(tx, id);
  });
  if (end) await settleChatEnd(end);
  return getWidgetConversation(call, id);
}

/**
 * The visitor rates the chat they had, once it ended: up or down, with a
 * comment. Once only (409 `helpdesk.already_rated`); before the end, 409
 * `helpdesk.chat_not_ended`. Where the widget offers no rating, 403
 * `helpdesk.widget_feature_off`.
 */
export async function rateWidgetChat(
  call: WidgetCall,
  id: string,
  input: { up: boolean; comment?: string },
  now: Date = new Date(),
): Promise<VisitorConversationView> {
  const row = await loadOwn(call, id);
  const page = await pageOf(call);
  if (!shows(page.config as WidgetConfig, "rating")) {
    throw new ForbiddenError({ messageKey: "helpdesk.widget_feature_off" });
  }
  if (row.ticket) throw new ConflictError({ messageKey: "helpdesk.not_a_chat" });
  await inWidgetTransaction(async (tx) => {
    const session = await lockLatestSession(tx, id);
    if (session === null) throw new ConflictError({ messageKey: "helpdesk.not_a_chat" });
    if (session.state !== "ENDED") {
      throw new ConflictError({ messageKey: "helpdesk.chat_not_ended" });
    }
    const comment = input.comment?.trim() || null;
    if (!(await rateSession(tx, session.id, { up: input.up, comment, at: now }))) {
      throw new ConflictError({ messageKey: "helpdesk.already_rated" });
    }
  });
  return getWidgetConversation(call, id);
}
