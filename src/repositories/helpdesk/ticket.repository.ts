import type { Prisma } from "../../generated/prisma/client.js";
import type { HelpdeskPriority, HelpdeskTicketStatus } from "../../generated/prisma/enums.js";
import { whereForOrg } from "../../services/authz/scope.js";

/**
 * The helpdesk's tickets and their per-organisation counter (#182 C4). Every
 * function takes the caller's transaction: a number is taken, a ticket is
 * written and a status moves inside the transaction that does the rest of the
 * work, so a rollback undoes all of it together.
 */

/** Whether the conversation is one of the organisation's. */
export async function conversationIsInOrganization(
  tx: Prisma.TransactionClient,
  conversationId: string,
  organizationId: string,
): Promise<boolean> {
  const row = await tx.helpdeskConversation.findFirst({
    where: { id: conversationId, ...whereForOrg("own_org", organizationId) },
    select: { id: true },
  });
  return row !== null;
}

/**
 * Take the organisation's next ticket number.
 *
 * One statement against one row: the first ticket of an organisation inserts
 * its counter, every later one increments it. The row lock it takes holds two
 * openers of one organisation apart until the first commits, so they take
 * consecutive numbers with no retry; and because the row is written in the
 * caller's transaction, a rollback gives the number back. (A sequence would
 * not: `nextval()` never rolls back.) The cost is that two tickets of one
 * organisation open one after the other, for as long as the enclosing
 * transaction lasts.
 */
export async function takeTicketNumber(
  tx: Prisma.TransactionClient,
  organizationId: string,
): Promise<number> {
  const [row] = await tx.$queryRaw<{ number: number }[]>`
    INSERT INTO "helpdesk_counters" ("organization_id", "next_number")
    VALUES (${organizationId}, 2)
    ON CONFLICT ("organization_id")
      DO UPDATE SET "next_number" = "helpdesk_counters"."next_number" + 1
    RETURNING "next_number" - 1 AS "number"`;
  return row!.number;
}

export interface InsertTicketData {
  conversationId: string;
  organizationId: string;
  number: number;
  subject: string;
  priority?: HelpdeskPriority;
  sourceType?: string;
  sourceId?: string;
}

/** A second ticket on one conversation is refused by its primary key. */
export function insertTicket(tx: Prisma.TransactionClient, data: InsertTicketData) {
  return tx.helpdeskTicket.create({ data });
}

/**
 * The conversation's ticket, locked until the transaction ends, or null when
 * it has none. By the conversation alone, as `findTicket`.
 */
export async function lockTicket(
  tx: Prisma.TransactionClient,
  conversationId: string,
): Promise<{ status: HelpdeskTicketStatus; firstResponseAt: Date | null } | null> {
  const [row] = await tx.$queryRaw<
    { status: HelpdeskTicketStatus; first_response_at: Date | null }[]
  >`
    SELECT "status", "first_response_at" FROM "helpdesk_tickets"
     WHERE "conversation_id" = ${conversationId} FOR UPDATE`;
  return row ? { status: row.status, firstResponseAt: row.first_response_at } : null;
}

export function updateTicket(
  tx: Prisma.TransactionClient,
  conversationId: string,
  data: Prisma.HelpdeskTicketUpdateInput,
) {
  return tx.helpdeskTicket.update({ where: { conversationId }, data });
}

/**
 * A ticket that closes closes its conversation, in the caller's transaction:
 * it stops taking messages (`isOpen`, which the append reads) and starts the
 * retention clock (`closedAt`, which the purge ages). CLOSED is terminal, so
 * this is written once and never undone.
 */
export function closeConversation(tx: Prisma.TransactionClient, conversationId: string, at: Date) {
  return tx.helpdeskConversation.update({
    where: { id: conversationId },
    data: { isOpen: false, closedAt: at },
  });
}

/**
 * The conversation's ticket, by the conversation alone. The caller has
 * already resolved the conversation (through the operator's scope, the
 * requester's own id, or a sweep over every organisation), and a ticket is
 * keyed by it.
 */
export function findTicket(tx: Prisma.TransactionClient, conversationId: string) {
  return tx.helpdeskTicket.findUniqueOrThrow({ where: { conversationId } });
}
