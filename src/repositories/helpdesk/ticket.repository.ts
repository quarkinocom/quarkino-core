import type { Prisma } from "../../generated/prisma/client.js";
import type { HelpdeskPriority, HelpdeskTicketStatus } from "../../generated/prisma/enums.js";

/**
 * The helpdesk's tickets and their per-organisation counter (#182 C4). Every
 * function takes the caller's transaction: a number is taken, a ticket is
 * written and a status moves inside the transaction that does the rest of the
 * work, so a rollback undoes all of it together.
 */

/** The organisation a conversation belongs to, or null when there is no such conversation. */
export async function findConversationOrganization(
  tx: Prisma.TransactionClient,
  conversationId: string,
): Promise<string | null> {
  const row = await tx.helpdeskConversation.findUnique({
    where: { id: conversationId },
    select: { organizationId: true },
  });
  return row?.organizationId ?? null;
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

/** The conversation's ticket, locked until the transaction ends, or null when it has none. */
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

export function findTicket(tx: Prisma.TransactionClient, conversationId: string) {
  return tx.helpdeskTicket.findUniqueOrThrow({ where: { conversationId } });
}
