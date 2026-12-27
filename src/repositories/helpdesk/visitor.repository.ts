import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { whereForOrg } from "../../services/authz/scope.js";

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
  /** The keyed digest of the address's bucket (#183 D9), for a ban. */
  bucketHash: string | null;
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

/** Where a returning visitor came from this time: the keyed digests, never the address. */
export interface VisitorAddress {
  ipHash: string;
  bucketHash: string;
}

/**
 * Note that the visitor came back, and from where (so a ban of "the address
 * it last came from" means the last one, #183 D9), unless it was noted since
 * `notSince`: one write a minute at most.
 */
export async function touchVisitor(
  id: string,
  at: Date,
  notSince: Date,
  from?: VisitorAddress,
): Promise<void> {
  await prisma.helpdeskVisitor.updateMany({
    where: { id, revokedAt: null, lastSeenAt: { lt: notSince } },
    data: { lastSeenAt: at, ...(from ?? {}) },
  });
}

/** What a signed token's visitor is decided on (#183 D9). */
export const SITE_USER_SELECT = {
  id: true,
  organizationId: true,
  widgetId: true,
  userId: true,
  revokedAt: true,
} as const satisfies Prisma.HelpdeskVisitorSelect;

export type SiteUserVisitorRow = Prisma.HelpdeskVisitorGetPayload<{
  select: typeof SITE_USER_SELECT;
}>;

/** The widget's visitor for a host application's user, whatever browser they use; null if none yet. */
export function findSiteUserVisitor(
  organizationId: string,
  widgetId: string,
  externalId: string,
): Promise<SiteUserVisitorRow | null> {
  // The unique (organisation, widget, site user) index answers it, as the
  // compound key would; the organisation is the one the widget names.
  return prisma.helpdeskVisitor.findFirst({
    where: { widgetId, externalId, ...whereForOrg("own_org", organizationId) },
    select: SITE_USER_SELECT,
  });
}

export interface SiteUserVisitorInsert extends VisitorInsert {
  externalId: string;
  name: string | null;
  email: string | null;
}

/**
 * The widget's visitor for a host application's user: created on its first
 * signed arrival, or the one a concurrent arrival created first (the unique
 * key decides, so two browsers arriving at once are still one visitor).
 */
export async function insertSiteUserVisitor(
  data: SiteUserVisitorInsert,
): Promise<{ row: SiteUserVisitorRow; created: boolean }> {
  const rows = await prisma.helpdeskVisitor.createManyAndReturn({
    data: [data],
    skipDuplicates: true,
    select: SITE_USER_SELECT,
  });
  if (rows[0]) return { row: rows[0], created: true };
  const row = await findSiteUserVisitor(data.organizationId, data.widgetId, data.externalId);
  return { row: row!, created: false };
}

/**
 * Whether a conversation's visitor is a site's user (#183 D9), and the name the
 * site's signed token gave it: the desk's requester panel reads it, in the
 * conversation's organisation. A site's visitor's `name` is the site's word
 * only: `rememberVisitorContact` writes no typed name onto it. Its `email` is
 * not read here: a transcript may keep a typed address on it.
 */
export function findVisitorSiteName(organizationId: string, visitorId: string) {
  return prisma.helpdeskVisitor.findFirst({
    where: { id: visitorId, ...whereForOrg("own_org", organizationId) },
    select: { externalId: true, name: true },
  });
}

/** What the host application now says of its user: their name and address, when it says them. */
export async function refreshSiteUserVisitor(
  id: string,
  facts: { name?: string; email?: string },
): Promise<void> {
  if (facts.name === undefined && facts.email === undefined) return;
  await prisma.helpdeskVisitor.updateMany({ where: { id, revokedAt: null }, data: facts });
}

/** Whether a visitor, its widget and its organisation still stand: what a connection is held to. */
export function findVisitorStanding(id: string) {
  return prisma.helpdeskVisitor.findUnique({
    where: { id },
    select: {
      widgetId: true,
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
