import type { FastifyInstance } from "fastify";
import { appendMessage } from "../../src/services/helpdesk/core/message.service.js";
import { asAdminWithCapability, asOperatorIn, type GrantableCapability } from "./actors.js";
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

export const BANS = "/admin/helpdesk/bans";

/**
 * An operator of the instance's own organisation, `org_root` (#183 D9): an
 * admin whose standing is the root, acting there without `X-Organization`.
 */
export async function rootOperator(app: FastifyInstance, grants: readonly GrantableCapability[]) {
  const actor = await asAdminWithCapability(app, grants);
  return { ...actor, headers: { cookie: actor.cookie } };
}
