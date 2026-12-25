import type { FastifyInstance } from "fastify";
import { invalidateUser } from "../../src/services/authz/capability-resolver.js";
import { appendMessage } from "../../src/services/helpdesk/core/message.service.js";
import { asAdmin, asOperatorIn, type GrantableCapability } from "./actors.js";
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

/** How far an {@link operator} reaches, and where they lead. */
export interface OperatorOptions {
  /** Each of `teams` is led by them. */
  lead?: boolean;
  /**
   * `grants` held GLOBALLY as well, through a role assignment: they then hold
   * them in the instance's own organisation (where everybody is enrolled) and
   * at the root. Only for a test whose subject is that reach; an operator an
   * organisation invites never has it.
   */
  allOrgs?: boolean;
}

/**
 * An operator of `org` with `grants`, on `teams`, as an invitation leaves one:
 * the grants come through the membership's role in `org` and nowhere else.
 *
 * Every account is enrolled in `org_root` by a trigger, so an actor that also
 * held its grants through a global role assignment (what `asOperatorIn`
 * mints) held them in `org_root` too, and a refusal aimed there was decided by
 * that grant, not by the product. The global assignment is removed unless
 * `allOrgs` asks for it; the role stays, the membership's.
 */
export async function operator(
  app: FastifyInstance,
  org: { id: string; key: string },
  grants: readonly GrantableCapability[],
  teams: readonly { id: string }[] = [],
  { lead = false, allOrgs = false }: OperatorOptions = {},
) {
  const actor = await asOperatorIn(app, org, grants);
  if (!allOrgs) {
    await prisma.roleAssignment.deleteMany({ where: { userId: actor.id } });
    await invalidateUser(actor.id);
  }
  for (const t of teams) {
    await prisma.departmentMember.create({
      data: { departmentId: t.id, userId: actor.id, isLead: lead },
    });
  }
  return actor;
}

/**
 * An operator of the instance itself: `grants` held globally, acting at the
 * root (no `X-Organization`). Only here does `helpdesk:oversee@all_orgs` reach
 * every organisation; held through an organisation's role it is that
 * organisation's `oversee` (#182 T1).
 */
export async function rootOperator(app: FastifyInstance, grants: readonly GrantableCapability[]) {
  const actor = await asAdmin(app, grants);
  return { ...actor, headers: { cookie: actor.cookie } };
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

/**
 * `userId` accepted an invitation into `organizationId`: the invitation, spent
 * by them, and the ACTIVE membership it left. The tie an organisation's
 * operator may open a ticket on (#182 T1); a bare membership row is not one.
 */
export async function acceptedMember(organizationId: string, userId: string) {
  await prisma.organizationInvitation.create({
    data: {
      organizationId,
      email: `inv-${unique()}@x.test`,
      tokenHash: crypto.randomUUID(),
      expiresAt: new Date(Date.now() + 86_400_000),
      acceptedAt: new Date(),
      acceptedByUserId: userId,
    },
  });
  await prisma.membership.create({ data: { userId, organizationId } });
}

/** `userId` wrote, as the requester, in a conversation of `organizationId`: the other tie. */
export async function wroteIn(organizationId: string, userId: string) {
  const c = await conversation(organizationId, { requesterUserId: userId });
  await appendMessage({
    conversationId: c.id,
    kind: "TEXT",
    visibility: "PUBLIC",
    author: { type: "REQUESTER", userId },
    body: "Hello",
    channel: "portal",
  });
  return c;
}

/**
 * What C7's intake writes when `userId`, signed in, sends `organizationId`'s
 * contact form as `contactName` (`ticketFromFormSubmission`): the conversation
 * under the name they gave, no address of the account's, and their first
 * message as the requester, through the real append (which publishes it).
 * Written here rather than through the form store, which the desk's
 * composition (the helpdesk alone) does not have. Answers the conversation's id.
 */
export async function formTicket(organizationId: string, userId: string, contactName: string) {
  const c = await prisma.helpdeskConversation.create({
    data: {
      organizationId,
      channel: "form",
      externalThreadId: crypto.randomUUID(),
      requesterUserId: userId,
      requesterName: contactName,
      requesterLocale: "en",
    },
  });
  await appendMessage({
    conversationId: c.id,
    kind: "TEXT",
    visibility: "PUBLIC",
    author: { type: "REQUESTER", userId },
    body: "Topic: Where is my parcel?",
    channel: "form",
  });
  return c.id;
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

export const WIDGETS = "/admin/helpdesk/widgets";

/** A chat widget of the organisation, written straight to its table (#183 D2). */
export function widgetIn(
  organizationId: string,
  over: { name?: string; isActive?: boolean; revokedAt?: Date; allowedOrigins?: string[] } = {},
) {
  return prisma.helpdeskWidget.create({
    data: { organizationId, key: `hw_${unique()}${unique()}`, name: "Shop chat", ...over },
  });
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

/** The organisation's visitor bans (#183 D9). */
export const BANS = "/admin/helpdesk/bans";
