import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { whereForOrg } from "../../services/authz/scope.js";

/**
 * The reads of the two status sweeps (#182 C11, `ticketing-technical.md` §8):
 * `helpdesk.auto-close` (SOLVED long enough → CLOSED) and
 * `helpdesk.pending-auto-solve` (PENDING and silent long enough → SOLVED).
 *
 * Each window is an organisation's setting, so a sweep asks first which
 * organisations have a candidate at all, then reads each organisation's
 * candidates narrowed to it. A candidate is only a candidate: the write
 * re-reads its ticket under the row lock (`lockTicketAge`) and moves it only
 * if it still qualifies, so a requester's answer or an agent's reply that
 * landed in between wins.
 */

type Tx = Prisma.TransactionClient;

/** How many tickets one organisation's pass takes; the next run takes the rest. */
export const AUTO_STATUS_BATCH = 500;

/** The organisations with a ticket in `status` at all: where a sweep has anything to read. */
export async function organizationsWithStatus(status: "SOLVED" | "PENDING"): Promise<string[]> {
  const rows = await prisma.helpdeskTicket.findMany({
    where: { status },
    distinct: ["organizationId"],
    select: { organizationId: true },
  });
  return rows.map((row) => row.organizationId);
}

/** The organisation's tickets solved before `cutoff`, oldest first. */
export async function solvedBefore(organizationId: string, cutoff: Date): Promise<string[]> {
  const rows = await prisma.helpdeskTicket.findMany({
    where: {
      ...whereForOrg("own_org", organizationId),
      status: "SOLVED",
      solvedAt: { lt: cutoff },
    },
    orderBy: [{ solvedAt: "asc" }, { conversationId: "asc" }],
    take: AUTO_STATUS_BATCH,
    select: { conversationId: true },
  });
  return rows.map((row) => row.conversationId);
}

/**
 * The organisation's pending tickets quiet since before `cutoff`: nothing
 * changed on the ticket (its move to PENDING included), and no public reply
 * by an agent, since then. Oldest first.
 */
export async function pendingQuietBefore(organizationId: string, cutoff: Date): Promise<string[]> {
  const rows = await prisma.helpdeskTicket.findMany({
    where: {
      ...whereForOrg("own_org", organizationId),
      status: "PENDING",
      updatedAt: { lt: cutoff },
      conversation: {
        OR: [{ lastAgentMessageAt: null }, { lastAgentMessageAt: { lt: cutoff } }],
      },
    },
    orderBy: [{ updatedAt: "asc" }, { conversationId: "asc" }],
    take: AUTO_STATUS_BATCH,
    select: { conversationId: true },
  });
  return rows.map((row) => row.conversationId);
}

/**
 * The ticket's age, read under the locks a write takes, in the order the
 * append takes them: the conversation's row first, then the ticket's, so a
 * sweep and a requester's answer on the same conversation queue behind each
 * other instead of deadlocking. Null where there is no ticket.
 */
export async function lockTicketAge(
  tx: Tx,
  conversationId: string,
): Promise<{
  status: string;
  solvedAt: Date | null;
  updatedAt: Date;
  lastAgentMessageAt: Date | null;
} | null> {
  const [conversation] = await tx.$queryRaw<{ last_agent_message_at: Date | null }[]>`
    SELECT "last_agent_message_at" FROM "helpdesk_conversations"
     WHERE "id" = ${conversationId} FOR UPDATE`;
  if (!conversation) return null;
  const [ticket] = await tx.$queryRaw<
    { status: string; solved_at: Date | null; updated_at: Date }[]
  >`
    SELECT "status", "solved_at", "updated_at" FROM "helpdesk_tickets"
     WHERE "conversation_id" = ${conversationId} FOR UPDATE`;
  return ticket
    ? {
        status: ticket.status,
        solvedAt: ticket.solved_at,
        updatedAt: ticket.updated_at,
        lastAgentMessageAt: conversation.last_agent_message_at,
      }
    : null;
}

/** One ticket's move, in a transaction of its own. */
export function inAutoStatusTransaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(work);
}
