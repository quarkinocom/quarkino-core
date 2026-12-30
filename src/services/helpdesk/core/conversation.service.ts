import type { Prisma } from "../../../generated/prisma/client.js";
import {
  conversationListContract,
  MESSAGE_PAGE_DEFAULT,
  type ConversationView,
  type PresenceState,
  type TypingTarget,
} from "../../../models/helpdesk/admin-conversations.schemas.js";
import { findVisibleConversation } from "../../../repositories/helpdesk/conversation.repository.js";
import { findVisitorSiteName } from "../../../repositories/helpdesk/visitor.repository.js";
import {
  countOpenConversations,
  countOtherConversationsOf,
  findOperatorName,
  findRequesterAccount,
  findVisibleFollowUps,
  raiseOperatorReadState,
  readConversationPage,
  readConversationParts,
  readMessageWindow,
  type ConversationSummaryRow,
} from "../../../repositories/helpdesk/desk.repository.js";
import { NotFoundError } from "../../../utils/app-error.js";
import type { ListQueryInput } from "../../../utils/list-query.js";
import { pageMeta } from "../../../utils/pagination.js";
import { listDateContext } from "../../settings/report-settings.js";
import type { FastifyBaseLogger } from "fastify";
import { auditConversationRead, auditWideRead } from "./cross-org-audit.js";
import { staffAuthorId } from "./message-author.js";
import {
  accountNameOf,
  requesterNameForAll,
  shownRequester,
  siteNameOf,
} from "./requester-identity.js";
import { speaksForInstance, type OperatorScope } from "./operator-scope.js";
import { setPresence } from "./presence.service.js";
import { publishTyping } from "../realtime/live.js";
import { attachmentsOfMessages, mintAttachmentLink } from "../requester/attachments.service.js";

/**
 * The operator's reads of the helpdesk (#182 C5a, D-011 §9.1).
 *
 * 🔒 **One door to a conversation.** Every function that takes a conversation
 * id starts with {@link visibleConversationOrThrow}, which asks
 * `findVisibleConversation`: a conversation outside the operator's scope and
 * one that does not exist are the same 404 `helpdesk.conversation_not_found`,
 * so a probe learns nothing about another team or another organisation. The
 * lists and the counts AND the same predicate into their own queries. A
 * meta-test (`test/endpoint/_meta/helpdesk-visible-loads.test.ts`) fails on a
 * handler that reaches a conversation any other way.
 *
 * Filters and views only narrow: another team's `departmentId`, or another
 * person's `assigneeId`, is an empty page, never a 403 that would say the rows
 * exist.
 */

const notFound = () => new NotFoundError({ messageKey: "helpdesk.conversation_not_found" });

/** The conversation, if this operator may see it; the documented 404 otherwise. */
export async function visibleConversationOrThrow(scope: OperatorScope, id: string) {
  const conversation = await findVisibleConversation(scope, id);
  if (!conversation) throw notFound();
  return conversation;
}

/** The operator's teams as the `department` view reads them: only with `helpdesk:work`. */
const teamsOf = (scope: OperatorScope): readonly string[] =>
  scope.work ? scope.departmentIds : [];

function viewWhere(
  scope: OperatorScope,
  view: ConversationView,
): Prisma.HelpdeskConversationWhereInput {
  switch (view) {
    case "mine":
      return { assigneeId: scope.userId };
    case "unassigned":
      return { assigneeId: null };
    case "department": {
      const teams = teamsOf(scope);
      // No team: nothing, rather than an empty `IN` Prisma would also answer with nothing.
      return teams.length > 0 ? { departmentId: { in: [...teams] } } : { id: { in: [] } };
    }
    case "all":
      return {};
  }
}

export interface ConversationListQuery extends ListQueryInput {
  view?: ConversationView;
  isOpen?: boolean;
  departmentId?: string;
  assigneeId?: string;
  channel?: string;
  tag?: string;
  kind?: "ticket" | "chat";
  status?: "NEW" | "OPEN" | "PENDING" | "ON_HOLD" | "SOLVED" | "CLOSED";
  priority?: "LOW" | "NORMAL" | "HIGH" | "URGENT";
  sessionState?: "QUEUED" | "OFFERED" | "ACTIVE";
}

function filterWhere(q: ConversationListQuery): Prisma.HelpdeskConversationWhereInput[] {
  const out: Prisma.HelpdeskConversationWhereInput[] = [];
  if (typeof q.isOpen === "boolean") out.push({ isOpen: q.isOpen });
  if (q.departmentId !== undefined) out.push({ departmentId: q.departmentId });
  if (q.assigneeId !== undefined) out.push({ assigneeId: q.assigneeId });
  if (q.channel !== undefined) out.push({ channel: q.channel });
  if (q.tag !== undefined) out.push({ tags: { has: q.tag } });
  if (q.kind === "ticket") out.push({ ticket: { isNot: null } });
  if (q.kind === "chat") out.push({ chatSessions: { some: {} } });
  if (q.status !== undefined || q.priority !== undefined) {
    out.push({
      ticket: {
        is: {
          ...(q.status !== undefined ? { status: q.status } : {}),
          ...(q.priority !== undefined ? { priority: q.priority } : {}),
        },
      },
    });
  }
  if (q.sessionState !== undefined) {
    out.push({ chatSessions: { some: { state: q.sessionState } } });
  }
  return out;
}

const operatorView = (
  u: { id: string; firstName: string | null; lastName: string | null } | null,
) => (u ? { id: u.id, firstName: u.firstName, lastName: u.lastName } : null);

/** The fields every conversation answer shares. */
function conversationFields(
  c: Omit<
    ConversationSummaryRow,
    "ticket" | "chatSessions" | "readStates" | "assignee" | "requesterVisitor" | "requesterUser"
  >,
  assignee: { id: string; firstName: string | null; lastName: string | null } | null,
  readSeq: number,
  /** What the caller reads the requester's name as: the panel's own rule. */
  requesterName: string | null,
) {
  return {
    id: c.id,
    organizationId: c.organizationId,
    channel: c.channel,
    departmentId: c.departmentId,
    assignee: operatorView(assignee),
    isOpen: c.isOpen,
    closedAt: c.closedAt,
    isSpam: c.isSpam,
    tags: c.tags,
    requesterName,
    lastSeq: c.lastSeq,
    lastPublicSeq: c.lastPublicSeq,
    lastMessageAt: c.lastMessageAt,
    lastRequesterMessageAt: c.lastRequesterMessageAt,
    lastAgentMessageAt: c.lastAgentMessageAt,
    lastPreview: c.lastPreview,
    readSeq,
    unread: Math.max(0, c.lastSeq - readSeq),
    version: c.version,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

/**
 * One row of the list. The requester is named as their panel names them: by what
 * the conversation holds, else the site's word for its visitor, else (for an
 * operator who speaks for the instance) their account.
 */
function summaryView(row: ConversationSummaryRow, seesAccounts: boolean) {
  const requesterName =
    requesterNameForAll(row) ?? (seesAccounts ? accountNameOf(row.requesterUser) : null);
  const readSeq = row.readStates[0]?.readSeq ?? 0;
  const session = row.chatSessions[0];
  return {
    ...conversationFields(row, row.assignee, readSeq, requesterName),
    ticket: row.ticket,
    session: session
      ? {
          id: session.id,
          state: session.state,
          agentId: session.agentId,
          queuedAt: session.queuedAt,
        }
      : null,
  };
}

/** `GET /admin/helpdesk/conversations`. */
export async function listConversations(
  scope: OperatorScope,
  query: ConversationListQuery,
  logger?: FastifyBaseLogger,
) {
  const {
    view = "all",
    isOpen,
    departmentId,
    assigneeId,
    channel,
    tag,
    kind,
    status,
    priority,
    sessionState,
    ...rest
  } = query;
  const dateContext = rest.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = conversationListContract.resolve(rest, dateContext);
  const { rows, total } = await readConversationPage(scope, {
    narrowing: [
      where,
      viewWhere(scope, view),
      ...filterWhere({
        isOpen,
        departmentId,
        assigneeId,
        channel,
        tag,
        kind,
        status,
        priority,
        sessionState,
      }),
    ],
    // A conversation with no public message yet has no `lastMessageAt`; it
    // goes last whichever way the list is read, not first on a descending sort.
    orderBy: orderBy.map((entry) =>
      entry.lastMessageAt
        ? { lastMessageAt: { sort: entry.lastMessageAt, nulls: "last" as const } }
        : (entry as Prisma.HelpdeskConversationOrderByWithRelationInput),
    ),
    skip: page.skip,
    take: page.take,
  });
  await auditWideRead(scope, "list", logger);
  const seesAccounts = speaksForInstance(scope);
  return {
    conversations: rows.map((row) => summaryView(row, seesAccounts)),
    ...pageMeta(total, page),
  };
}

/** `GET /admin/helpdesk/conversations/counts`: each view's open total. */
export async function countConversations(scope: OperatorScope, logger?: FastifyBaseLogger) {
  const counts = await countOpenConversations(scope, teamsOf(scope));
  await auditWideRead(scope, "counts", logger);
  return counts;
}

/** `GET /admin/helpdesk/conversations/{id}`. */
export async function getConversation(
  scope: OperatorScope,
  id: string,
  logger?: FastifyBaseLogger,
) {
  return conversationDetail(scope, await visibleConversationOrThrow(scope, id), logger);
}

/**
 * The same, or null where the caller does not see it (now): what a move
 * answers with, since the move itself may take the conversation out of the
 * caller's sight (#333).
 */
export async function getConversationIfVisible(
  scope: OperatorScope,
  id: string,
  logger?: FastifyBaseLogger,
) {
  const conversation = await findVisibleConversation(scope, id);
  return conversation && (await conversationDetail(scope, conversation, logger));
}

async function conversationDetail(
  scope: OperatorScope,
  conversation: Awaited<ReturnType<typeof visibleConversationOrThrow>>,
  logger?: FastifyBaseLogger,
) {
  await auditConversationRead(scope, conversation, "conversation", logger);
  const requesterMatch: Prisma.HelpdeskConversationWhereInput[] = [];
  if (conversation.requesterUserId) {
    requesterMatch.push({ requesterUserId: conversation.requesterUserId });
  }
  if (conversation.requesterVisitorId) {
    requesterMatch.push({ requesterVisitorId: conversation.requesterVisitorId });
  }
  // #182 T1: the account behind the snapshot is the instance's to show. An
  // organisation's operator sees what the conversation itself holds: the name
  // the requester gave when they opened it, and the address, phone and
  // language written on it. Orders add nothing: the kernel's order port says
  // only whose order it is, never its contact details.
  const readAccount = conversation.requesterUserId !== null && speaksForInstance(scope);
  const [parts, assignee, account, previousCount, visitor] = await Promise.all([
    readConversationParts(conversation.id, scope.userId),
    conversation.assigneeId ? findOperatorName(conversation.assigneeId) : null,
    readAccount ? findRequesterAccount(conversation.requesterUserId!) : null,
    countOtherConversationsOf(scope, conversation.id, requesterMatch),
    conversation.requesterVisitorId
      ? findVisitorSiteName(conversation.organizationId, conversation.requesterVisitorId)
      : null,
  ]);
  // #183 D9 follow-up: who vouches for the name and email shown, so a typed
  // "Sara, sara@…" never reads as Sara's account.
  const siteVisitor = visitor?.externalId != null;
  const shown = shownRequester({
    channel: conversation.channel,
    requesterUserId: conversation.requesterUserId,
    requesterName: conversation.requesterName,
    requesterEmail: conversation.requesterEmail,
    siteVisitor,
    siteName: siteNameOf(visitor),
    accountName: accountNameOf(account),
    accountEmail: account?.email ?? null,
  });
  const { session } = parts;
  const related = parts.ticket
    ? await findVisibleFollowUps(scope, conversation.id, parts.ticket)
    : { followUpOf: null, followUps: [] };
  return {
    conversation: {
      ...conversationFields(conversation, assignee, parts.readSeq, shown.name),
      following: parts.following,
    },
    ticket: parts.ticket,
    related,
    session: session
      ? {
          id: session.id,
          state: session.state,
          departmentId: session.departmentId,
          agentId: session.agentId,
          agent: operatorView(session.agent),
          firstSeq: session.firstSeq,
          queuedAt: session.queuedAt,
          offeredAt: session.offeredAt,
          acceptedAt: session.acceptedAt,
          pageUrl: session.pageUrl,
        }
      : null,
    requester: {
      userId: conversation.requesterUserId,
      visitorId: conversation.requesterVisitorId,
      name: shown.name,
      email: shown.email,
      identity: shown.identity,
      phone: conversation.requesterPhone ?? account?.phone ?? null,
      locale: conversation.requesterLocale ?? account?.locale ?? null,
      previousCount,
    },
  };
}

export interface MessageListQuery {
  afterSeq?: number;
  beforeSeq?: number;
  limit?: number;
}

/**
 * `GET /admin/helpdesk/conversations/{id}/messages`: by `seq`, oldest first.
 *
 * - `afterSeq` (with or without `beforeSeq`): the first `limit` after it, the
 *   catch-up read (§6.5); `hasMore` says more follow.
 * - `beforeSeq` alone: the `limit` just before it, scrolling back; `hasMore`
 *   says older ones remain.
 * - neither: the newest `limit`.
 */
export async function listMessages(
  scope: OperatorScope,
  id: string,
  query: MessageListQuery,
  logger?: FastifyBaseLogger,
) {
  const conversation = await visibleConversationOrThrow(scope, id);
  await auditConversationRead(scope, conversation, "messages", logger);
  const limit = query.limit ?? MESSAGE_PAGE_DEFAULT;
  const forward = query.afterSeq !== undefined;
  const rows = await readMessageWindow(conversation.id, {
    afterSeq: query.afterSeq,
    beforeSeq: query.beforeSeq,
    take: limit + 1,
    direction: forward ? "asc" : "desc",
  });
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  if (!forward) page.reverse();
  // One read for the page's files, as the requester's thread reads them.
  const files = await attachmentsOfMessages(page.map((m) => m.id));
  return {
    messages: page.map((m) => ({
      id: m.id,
      seq: m.seq,
      publicSeq: m.publicSeq,
      kind: m.kind,
      visibility: m.visibility,
      authorType: m.authorType,
      author: staffAuthorId(m) ? operatorView(m.authorUser) : null,
      body: m.body,
      event: m.event,
      channel: m.channel,
      clientMessageId: m.clientMessageId,
      rev: m.rev,
      editedAt: m.editedAt,
      redactedAt: m.redactedAt,
      attachments: files.get(m.id) ?? [],
      createdAt: m.createdAt,
    })),
    lastSeq: conversation.lastSeq,
    hasMore,
  };
}

/**
 * `GET /admin/helpdesk/conversations/{id}/attachments/{attachmentId}/link`: a
 * short-lived signed link to one file of a conversation the operator may see,
 * minted through the helpdesk's door (`desk-file-access.ts`), which the kernel
 * asks again when the link is redeemed.
 *
 * The conversation first, through the desk's one door: outside the scope it is
 * the 404 `helpdesk.conversation_not_found`. Then the door: a file that is not
 * on a message of this conversation, one not yet scanned, one found bad and
 * one that does not exist are the kernel's one 404 `media.media_not_found`,
 * the requester's refusal. A note's file opens, as the note does. A file of
 * another organisation's conversation, read by an overseer of every
 * organisation, is audited as the thread's read is; the redemption itself is
 * not audited (`mintDoorLink`).
 */
export async function attachmentLink(
  scope: OperatorScope,
  id: string,
  attachmentId: string,
  logger?: FastifyBaseLogger,
) {
  const conversation = await visibleConversationOrThrow(scope, id);
  const link = await mintAttachmentLink(
    {
      operatorId: scope.userId,
      actingOrganizationId: scope.orgId,
      conversationId: conversation.id,
    },
    attachmentId,
  );
  await auditConversationRead(scope, conversation, "attachment", logger);
  return link;
}

/**
 * `POST /admin/helpdesk/conversations/{id}/receipts`: how far the caller has
 * read, in `seq`. Only rises, and never past the conversation's last message:
 * a client cannot have read what was not written.
 */
export async function recordReceipt(scope: OperatorScope, id: string, readSeq: number) {
  const conversation = await visibleConversationOrThrow(scope, id);
  await raiseOperatorReadState(
    conversation.id,
    scope.userId,
    Math.min(readSeq, conversation.lastSeq),
  );
}

/** `POST /admin/helpdesk/conversations/{id}/presence`: held in Redis for 30 s, never stored. */
export async function recordPresence(scope: OperatorScope, id: string, state: PresenceState) {
  const conversation = await visibleConversationOrThrow(scope, id);
  await setPresence(conversation, scope.userId, state);
}

/**
 * `POST /admin/helpdesk/conversations/{id}/typing` (#183 D7): said live, kept
 * nowhere. A note's typing reaches the desk only (`publishTyping`).
 */
export async function recordTyping(
  scope: OperatorScope,
  id: string,
  typing: { active: boolean; target: TypingTarget },
) {
  const conversation = await visibleConversationOrThrow(scope, id);
  await publishTyping(conversation, { side: "agent", userId: scope.userId }, typing);
}
