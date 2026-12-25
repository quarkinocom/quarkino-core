import { prisma } from "../../database/prisma.js";
import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";

/**
 * A conversation's messages (#182 C3, D-011 §4.5): the only file that writes
 * `helpdesk_messages`, and the counters on the conversation that order them.
 *
 * An append runs inside {@link withLockedConversation}: the conversation's row
 * is taken `FOR UPDATE` first, so two sends to one conversation queue on it
 * and each reads the counters the other wrote. That lock is the whole of the
 * ordering: `seq` and `publicSeq` are the locked counters plus one.
 */

/** A message as the helpdesk hands it on: every column. */
export type HelpdeskMessageRow = Prisma.HelpdeskMessageGetPayload<object>;

/** What the transaction hands each step: the client, nothing wider. */
export type AppendTx = Pick<
  PrismaClient,
  "helpdeskMessage" | "helpdeskConversation" | "domainEventOutbox"
>;

/** The conversation as the lock reads it: what an append decides on. */
export interface LockedConversation {
  id: string;
  /** #182 C11: what the append's domain event names. */
  organizationId: string;
  isOpen: boolean;
  lastSeq: number;
  lastPublicSeq: number;
}

/**
 * How long one append may wait for a connection and then run (ms). Sends to
 * one busy conversation queue on its row; each holds the lock for a few
 * statements, so the wait is the queue's length and not the work.
 */
const APPEND_TX = { maxWait: 10_000, timeout: 10_000 } as const;

/**
 * Run `work` in one transaction with the conversation's row locked. Answers
 * `null` when there is no such conversation, without calling `work`.
 */
export function withLockedConversation<T>(
  conversationId: string,
  work: (tx: AppendTx, conversation: LockedConversation) => Promise<T>,
): Promise<T | null> {
  return prisma.$transaction(async (tx) => {
    const conversation = await lockConversation(tx, conversationId);
    if (!conversation) return null;
    return work(tx, conversation);
  }, APPEND_TX);
}

/**
 * Take the conversation's row `FOR UPDATE` in the caller's transaction, or
 * answer null when there is none (#182 C7): what an append inside a larger
 * transaction (a conversation opened with its first message and its ticket)
 * locks on, as {@link withLockedConversation} does for its own.
 */
export async function lockConversation(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  conversationId: string,
): Promise<LockedConversation | null> {
  const rows = await tx.$queryRaw<LockedConversation[]>`
    SELECT id, organization_id AS "organizationId", is_open AS "isOpen", last_seq AS "lastSeq",
           last_public_seq AS "lastPublicSeq"
    FROM helpdesk_conversations WHERE id = ${conversationId} FOR UPDATE`;
  return rows[0] ?? null;
}

/**
 * The highest `seq` of a PUBLIC message written by a requester or by another
 * agent after `afterSeq`: what the stale-reply guard refuses an agent's reply
 * over (`ticketing-technical.md` §6.1). Null when there is none.
 */
export async function latestPublicSeqByOthers(
  tx: AppendTx,
  conversationId: string,
  agentUserId: string,
  afterSeq: number,
): Promise<number | null> {
  const found = await tx.helpdeskMessage.findFirst({
    where: {
      conversationId,
      visibility: "PUBLIC",
      seq: { gt: afterSeq },
      OR: [
        { authorType: "REQUESTER" },
        {
          authorType: "AGENT",
          OR: [{ authorUserId: null }, { authorUserId: { not: agentUserId } }],
        },
      ],
    },
    orderBy: { seq: "desc" },
    select: { seq: true },
  });
  return found?.seq ?? null;
}

/** Insert one message. A duplicate `clientMessageId` or `externalId` throws P2002. */
export function insertMessage(
  tx: AppendTx,
  data: Prisma.HelpdeskMessageUncheckedCreateInput,
): Promise<HelpdeskMessageRow> {
  return tx.helpdeskMessage.create({ data });
}

/** Write the conversation's counters and its `last*` columns after an append. */
export async function advanceConversation(
  tx: AppendTx,
  conversationId: string,
  data: Pick<
    Prisma.HelpdeskConversationUncheckedUpdateInput,
    | "lastSeq"
    | "lastPublicSeq"
    | "lastMessageAt"
    | "lastPreview"
    | "lastRequesterMessageAt"
    | "lastAgentMessageAt"
  >,
): Promise<void> {
  await tx.helpdeskConversation.update({ where: { id: conversationId }, data });
}

/**
 * The message a retry stands for: the one with this `clientMessageId` or this
 * `externalId` in the conversation. Read outside the append's transaction,
 * which a unique violation has already rolled back.
 */
export function findMessageByIdempotencyKey(
  conversationId: string,
  keys: { clientMessageId?: string; externalId?: string },
  client: Pick<AppendTx, "helpdeskMessage"> = prisma,
): Promise<HelpdeskMessageRow | null> {
  const or: Prisma.HelpdeskMessageWhereInput[] = [];
  if (keys.clientMessageId) or.push({ clientMessageId: keys.clientMessageId });
  if (keys.externalId) or.push({ externalId: keys.externalId });
  if (or.length === 0) return Promise.resolve(null);
  return client.helpdeskMessage.findFirst({ where: { conversationId, OR: or } });
}

/**
 * Record that a message was published, or that it never will be. Only a row
 * not yet marked is written, so the sweep and the append cannot both stamp it.
 */
export async function markMessagePublished(id: string, at: Date): Promise<Date | null> {
  const { count } = await prisma.helpdeskMessage.updateMany({
    where: { id, publishedAt: null },
    data: { publishedAt: at },
  });
  return count > 0 ? at : null;
}

/**
 * Messages never published and created before `before`, oldest first, after
 * the keyset cursor. Read through the partial index on `created_at WHERE
 * published_at IS NULL` (C1), so the sweep costs what is unpublished, not the
 * table.
 */
export function findUnpublishedMessages(
  before: Date,
  take: number,
  after?: { createdAt: Date; id: string },
): Promise<HelpdeskMessageRow[]> {
  return prisma.helpdeskMessage.findMany({
    where: {
      publishedAt: null,
      createdAt: { lt: before },
      ...(after
        ? {
            OR: [
              { createdAt: { gt: after.createdAt } },
              { createdAt: after.createdAt, id: { gt: after.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take,
  });
}
