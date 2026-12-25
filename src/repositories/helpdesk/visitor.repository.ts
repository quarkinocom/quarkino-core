import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * A widget's visitors (#183 D2, livechat-technical §2.4): minting one, finding
 * one by the digest of the token it presents, linking it to the account that
 * signed in beside it, and whether it may stay connected.
 *
 * 🔒 These are the reads of a REQUEST that holds no session an organisation
 * could scope: the token is the visitor's whole authority, and its digest the
 * only way in. Each read below is keyed by that digest or by the visitor's id,
 * and the caller then holds the row to the widget and the organisation the
 * request named (`visitor-identity.service.ts`). None answers an operator.
 */

type Tx = Prisma.TransactionClient;

export interface VisitorInsert {
  organizationId: string;
  widgetId: string;
  tokenHash: string;
  ipHash: string | null;
  userAgent: string | null;
  locale: string | null;
}

/** A new visitor; its token's digest is unique, as 256 random bits make it. */
export function insertVisitor(data: VisitorInsert): Promise<{ id: string }> {
  return prisma.helpdeskVisitor.create({ data, select: { id: true } });
}

/** What a presented token is decided on. */
export const VISITOR_TOKEN_SELECT = {
  id: true,
  organizationId: true,
  widgetId: true,
  tokenHash: true,
  userId: true,
  revokedAt: true,
  lastSeenAt: true,
} as const satisfies Prisma.HelpdeskVisitorSelect;

export type VisitorTokenRow = Prisma.HelpdeskVisitorGetPayload<{
  select: typeof VISITOR_TOKEN_SELECT;
}>;

/** The visitor whose token digests to `tokenHash`, whatever its widget or state. */
export function findVisitorByTokenHash(tokenHash: string): Promise<VisitorTokenRow | null> {
  return prisma.helpdeskVisitor.findUnique({
    where: { tokenHash },
    select: VISITOR_TOKEN_SELECT,
  });
}

/** Note that the visitor came back, unless it was noted since `notSince`: one write a minute at most. */
export async function touchVisitor(id: string, at: Date, notSince: Date): Promise<void> {
  await prisma.helpdeskVisitor.updateMany({
    where: { id, revokedAt: null, lastSeenAt: { lt: notSince } },
    data: { lastSeenAt: at },
  });
}

/** Whether a visitor, its widget and its organisation still stand: what a connection is held to. */
export function findVisitorStanding(id: string) {
  return prisma.helpdeskVisitor.findUnique({
    where: { id },
    select: {
      revokedAt: true,
      widget: { select: { isActive: true, revokedAt: true } },
      organization: { select: { status: true } },
    },
  });
}

/** Run `work` in one transaction. */
export function inVisitorTransaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(work);
}

/**
 * Link the visitor to the account, in the transaction that stamps its
 * conversations. One conditional statement: the visitor must be the widget's,
 * in its organisation, not revoked, and linked to nobody or to this account
 * already. Count 0 is a refusal the caller reads the row to name; a read before
 * the write would lose the race with an erasure revoking it, or with a second
 * account linking it, in between.
 */
export async function linkVisitorToUser(
  tx: Tx,
  where: { visitorId: string; organizationId: string; widgetId: string },
  userId: string,
): Promise<boolean> {
  const { count } = await tx.helpdeskVisitor.updateMany({
    where: {
      id: where.visitorId,
      organizationId: where.organizationId,
      widgetId: where.widgetId,
      revokedAt: null,
      OR: [{ userId: null }, { userId }],
    },
    data: { userId },
  });
  return count === 1;
}

/**
 * Name the account on the visitor's conversations that name nobody yet, and on
 * what the visitor wrote in them as the requester (#182 C12's guest gap): then
 * the person's export, erasure and merge reach them, as they reach the
 * account's own. A conversation already naming an account keeps it. The same
 * two writes an erasure's claim makes (`claimForErasure`).
 */
export async function stampVisitorConversations(
  tx: Tx,
  organizationId: string,
  visitorId: string,
  userId: string,
): Promise<{ conversations: number; messages: number }> {
  const conversations = await tx.helpdeskConversation.updateMany({
    where: { organizationId, requesterVisitorId: visitorId, requesterUserId: null },
    data: { requesterUserId: userId },
  });
  const messages = await tx.helpdeskMessage.updateMany({
    where: {
      authorVisitorId: visitorId,
      authorType: "REQUESTER",
      authorUserId: null,
      conversation: { organizationId, requesterUserId: userId },
    },
    data: { authorUserId: userId },
  });
  return { conversations: conversations.count, messages: messages.count };
}
