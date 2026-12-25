import type { FastifyInstance } from "fastify";
import { appendMessage } from "../../src/services/helpdesk/core/message.service.js";
import { asOperatorIn, type GrantableCapability } from "./actors.js";
import { prisma } from "./db.js";

/**
 * The world the operator desk's endpoint tests share (#182 C5a): two
 * organisations, teams, operators acting in one of them, and conversations
 * with messages written through the real append.
 */

const unique = () => Math.random().toString(36).slice(2, 10);

export const DESK = "/admin/helpdesk/conversations";

/** The app the desk is mounted in: the opt-in module composed. */
export const DESK_MODULES = ["helpdesk"] as const;

export function organization(key = `o-${unique()}`) {
  return prisma.organization.create({ data: { key, name: "Org" } });
}

export function team(organizationId: string, key = `t_${unique()}`) {
  return prisma.department.create({ data: { organizationId, key, name: { en: "Team" } } });
}

/** An operator of `org` with `grants`, on `teams` (`lead` makes them each team's lead). */
export async function operator(
  app: FastifyInstance,
  org: { id: string; key: string },
  grants: readonly GrantableCapability[],
  teams: readonly { id: string }[] = [],
  lead = false,
) {
  const actor = await asOperatorIn(app, org, grants);
  for (const t of teams) {
    await prisma.departmentMember.create({
      data: { departmentId: t.id, userId: actor.id, isLead: lead },
    });
  }
  return actor;
}

export interface ConversationOver {
  departmentId?: string | null;
  assigneeId?: string | null;
  isOpen?: boolean;
  channel?: string;
  tags?: string[];
  requesterUserId?: string | null;
  requesterName?: string | null;
  requesterEmail?: string | null;
}

export function conversation(organizationId: string, over: ConversationOver = {}) {
  return prisma.helpdeskConversation.create({
    data: {
      organizationId,
      channel: over.channel ?? "portal",
      requesterName: over.requesterName === undefined ? "Sara" : over.requesterName,
      requesterEmail:
        over.requesterEmail === undefined ? `r-${unique()}@x.test` : over.requesterEmail,
      ...(over.requesterUserId ? { requesterUserId: over.requesterUserId } : {}),
      ...(over.departmentId ? { departmentId: over.departmentId } : {}),
      ...(over.assigneeId ? { assigneeId: over.assigneeId } : {}),
      ...(over.isOpen === false ? { isOpen: false, closedAt: new Date() } : {}),
      ...(over.tags ? { tags: over.tags } : {}),
    },
  });
}

/** Write `n` messages through the real append: odd ones from the requester, even ones notes. */
export async function thread(conversationId: string, n: number, agentId: string) {
  for (let i = 1; i <= n; i += 1) {
    await appendMessage(
      i % 2 === 1
        ? {
            conversationId,
            kind: "TEXT",
            visibility: "PUBLIC",
            author: { type: "REQUESTER" },
            body: `public ${i}`,
            channel: "portal",
          }
        : {
            conversationId,
            kind: "TEXT",
            visibility: "INTERNAL",
            author: { type: "AGENT", userId: agentId },
            body: `note ${i}`,
            channel: "panel",
          },
    );
  }
}

export function readStateOf(conversationId: string, userId: string) {
  return prisma.helpdeskReadState.findUnique({
    where: { conversationId_readerKey: { conversationId, readerKey: `user:${userId}` } },
  });
}

/** The organisation setting that keeps unrouted conversations to the leads. */
export async function unroutedToLeads(organizationId: string) {
  const key = "helpdesk_unrouted_visible_to";
  await prisma.setting.upsert({
    where: { key },
    create: { key, group: "helpdesk", label: "Unrouted", type: "SELECT", value: "agents" },
    update: {},
  });
  await prisma.organizationSetting.create({ data: { organizationId, key, value: "leads" } });
}

// ---------------------------------------------------------------------------
// The writes (#182 C5b)
// ---------------------------------------------------------------------------

/** A fresh `clientMessageId`. */
export const clientId = () => crypto.randomUUID();

export const TICKETS = "/admin/helpdesk/tickets";

/** Give the conversation a ticket, numbered by hand, in `status`. */
export function ticketOn(
  c: { id: string; organizationId: string },
  status: "NEW" | "OPEN" | "PENDING" | "ON_HOLD" | "SOLVED" | "CLOSED" = "NEW",
  number = 1,
) {
  return prisma.helpdeskTicket.create({
    data: {
      conversationId: c.id,
      organizationId: c.organizationId,
      number,
      subject: "Help",
      status,
    },
  });
}

/** A chat session that has not ended, served by `agentId`. */
export function liveChat(c: { id: string; organizationId: string }, agentId: string | null) {
  return prisma.helpdeskChatSession.create({
    data: {
      conversationId: c.id,
      organizationId: c.organizationId,
      state: "ACTIVE",
      agentId,
      firstSeq: 1,
    },
  });
}

/** The conversation as stored. */
export function stored(id: string) {
  return prisma.helpdeskConversation.findUniqueOrThrow({ where: { id } });
}

/** The thread's events of one type, oldest first. */
export async function eventsOf(conversationId: string, type: string) {
  const rows = await prisma.helpdeskMessage.findMany({
    where: { conversationId, kind: "EVENT" },
    orderBy: { seq: "asc" },
  });
  return rows.filter((m) => (m.event as { type?: string } | null)?.type === type);
}

/** Audit entries of one action, oldest first. */
export function auditOf(action: string) {
  return prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
}

// ---------------------------------------------------------------------------
// Live chats waiting for an agent (#183 D5)
// ---------------------------------------------------------------------------

/** A widget of the organisation and a visitor who came by it. */
export async function widgetVisitor(organizationId: string, offlineMode = "ticket") {
  const widget = await prisma.helpdeskWidget.create({
    data: { organizationId, key: `wk_${unique()}${unique()}`, name: "Widget", offlineMode },
  });
  const visitor = await prisma.helpdeskVisitor.create({
    data: { organizationId, widgetId: widget.id, tokenHash: `vt_${unique()}${unique()}` },
  });
  return { widget, visitor };
}

export interface QueuedChatOver {
  departmentId?: string | null;
  queuedAt?: Date;
  visitorId?: string;
}

/**
 * A chat waiting in its team's queue: a conversation nobody owns, the
 * visitor's first message written through the real append, and its QUEUED
 * session.
 */
export async function queuedChat(organizationId: string, over: QueuedChatOver = {}) {
  const c = await prisma.helpdeskConversation.create({
    data: {
      organizationId,
      channel: "chat",
      requesterName: "Visitor",
      requesterEmail: `v-${unique()}@x.test`,
      ...(over.visitorId ? { requesterVisitorId: over.visitorId } : {}),
      ...(over.departmentId ? { departmentId: over.departmentId } : {}),
    },
  });
  await appendMessage({
    conversationId: c.id,
    kind: "TEXT",
    visibility: "PUBLIC",
    author: { type: "REQUESTER" },
    body: "Where is my order?",
    channel: "chat",
  });
  const session = await prisma.helpdeskChatSession.create({
    data: {
      conversationId: c.id,
      organizationId,
      departmentId: over.departmentId ?? null,
      state: "QUEUED",
      firstSeq: 1,
      ...(over.queuedAt ? { queuedAt: over.queuedAt } : {}),
    },
  });
  return { ...c, session };
}

/** The conversation's latest chat session as stored. */
export function sessionOf(conversationId: string) {
  return prisma.helpdeskChatSession.findFirstOrThrow({
    where: { conversationId },
    orderBy: { createdAt: "desc" },
  });
}
