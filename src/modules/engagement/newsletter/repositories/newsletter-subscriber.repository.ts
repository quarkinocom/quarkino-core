import { prisma } from "../../../../database/prisma.js";
import type { Prisma } from "../../../../generated/prisma/client.js";
import type {
  NewsletterConsentStatus,
  NewsletterSource,
} from "../../../../generated/prisma/enums.js";

export interface SubscriberFilter {
  source?: NewsletterSource;
  consentStatus?: NewsletterConsentStatus;
}

function subscriberWhere(filter: SubscriberFilter): Prisma.NewsletterSubscriberWhereInput {
  return {
    ...(filter.source !== undefined ? { source: filter.source } : {}),
    ...(filter.consentStatus !== undefined ? { consentStatus: filter.consentStatus } : {}),
  };
}

/** Admin listing: newest-first, filterable by source + consent status, paginated. */
export async function listSubscribers(
  opts: SubscriberFilter & {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.NewsletterSubscriberWhereInput;
    orderBy?: Prisma.NewsletterSubscriberOrderByWithRelationInput[];
  },
) {
  const where = { ...(opts.filter ?? {}), ...subscriberWhere(opts) };
  const [rows, total] = await Promise.all([
    prisma.newsletterSubscriber.findMany({
      where,
      orderBy: opts.orderBy ?? { createdAt: "desc" },
      skip: opts.skip,
      take: opts.take,
    }),
    prisma.newsletterSubscriber.count({ where }),
  ]);
  return { rows, total };
}

/** The full filtered set for the CSV export — every row the filters select, unpaged. */
export function listSubscribersForExport(
  opts: SubscriberFilter & {
    /** The list contract's date range and id set (#1127). */
    filter?: Prisma.NewsletterSubscriberWhereInput;
    orderBy: Prisma.NewsletterSubscriberOrderByWithRelationInput[];
  },
) {
  return prisma.newsletterSubscriber.findMany({
    where: { AND: [opts.filter ?? {}, subscriberWhere(opts)] },
    orderBy: opts.orderBy,
  });
}

export function findNewsletterSubscriberByEmail(email: string) {
  return prisma.newsletterSubscriber.findUnique({ where: { email } });
}

/** Looked up by the HASHED token — the raw token only ever lives in the email link. */
/** Every subscriber that is one of `userIds`, or signed up under one of `emails`. */
export function findNewsletterSubscribersFor(
  userIds: readonly string[],
  emails: readonly string[],
) {
  return prisma.newsletterSubscriber.findMany({
    where: { OR: [{ userId: { in: [...userIds] } }, { email: { in: [...emails] } }] },
    select: { userId: true, email: true, consentStatus: true, source: true },
  });
}

export function findNewsletterSubscriberByToken(confirmationTokenHash: string) {
  return prisma.newsletterSubscriber.findUnique({
    where: { confirmationToken: confirmationTokenHash },
  });
}

/** Looked up by the HASHED unsubscribe token (durable, one-click opt-out). */
export function findNewsletterSubscriberByUnsubscribeToken(unsubscribeTokenHash: string) {
  return prisma.newsletterSubscriber.findUnique({
    where: { unsubscribeToken: unsubscribeTokenHash },
  });
}

/** Looked up by id: the id a signed unsubscribe token carries, once its signature holds. */
export function findNewsletterSubscriberById(id: string) {
  return prisma.newsletterSubscriber.findUnique({ where: { id } });
}

export interface UpsertPendingSubscriberInput {
  email: string;
  source: NewsletterSource;
  confirmationTokenHash: string;
  unsubscribeTokenHash: string;
  expiresAt: Date;
}

/**
 * Records (or refreshes) a not-yet-confirmed subscription. Re-subscribing a
 * PENDING/UNSUBSCRIBED email issues a fresh token and expiry; the caller
 * guarantees this is never invoked for an already-SUBSCRIBED email.
 */
export function upsertPendingSubscriber(input: UpsertPendingSubscriberInput) {
  return prisma.newsletterSubscriber.upsert({
    where: { email: input.email },
    create: {
      email: input.email,
      source: input.source,
      consentStatus: "PENDING",
      confirmationToken: input.confirmationTokenHash,
      confirmationTokenExpiresAt: input.expiresAt,
      unsubscribeToken: input.unsubscribeTokenHash,
    },
    update: {
      source: input.source,
      consentStatus: "PENDING",
      confirmationToken: input.confirmationTokenHash,
      confirmationTokenExpiresAt: input.expiresAt,
      unsubscribeToken: input.unsubscribeTokenHash,
      confirmedAt: null,
      unsubscribedAt: null,
    },
  });
}

/**
 * Arms a fresh confirmation link on an address that opted out, and changes
 * nothing else (F-060). The row stays UNSUBSCRIBED with its time, and keeps its
 * unsubscribe token so the old link still answers: a request anybody can make
 * must not undo an objection. Only following the link re-subscribes.
 */
export function armResubscribeConfirmation(
  id: string,
  input: { confirmationTokenHash: string; expiresAt: Date },
) {
  return prisma.newsletterSubscriber.update({
    where: { id },
    data: {
      confirmationToken: input.confirmationTokenHash,
      confirmationTokenExpiresAt: input.expiresAt,
    },
  });
}

/**
 * Confirms a subscriber and clears the single-use token so the link can't be
 * replayed. `linkUserId` backfills the account the address belongs to (F-086);
 * it is ignored when another row already names that account, since a user owns
 * at most one subscriber row.
 */
export async function markNewsletterSubscriberConfirmed(id: string, linkUserId?: string | null) {
  const link =
    linkUserId &&
    !(await prisma.newsletterSubscriber.findFirst({
      where: { userId: linkUserId, id: { not: id } },
      select: { id: true },
    }))
      ? { userId: linkUserId }
      : {};
  return prisma.newsletterSubscriber.update({
    where: { id },
    data: {
      ...link,
      consentStatus: "SUBSCRIBED",
      confirmedAt: new Date(),
      unsubscribedAt: null,
      confirmationToken: null,
      confirmationTokenExpiresAt: null,
    },
  });
}

/** Records a one-click opt-out. Keeps the unsubscribe token so a re-click is idempotent. */
export function markNewsletterSubscriberUnsubscribed(id: string) {
  return prisma.newsletterSubscriber.update({
    where: { id },
    data: { consentStatus: "UNSUBSCRIBED", unsubscribedAt: new Date() },
  });
}

export interface UpsertSubscribedForUserInput {
  email: string;
  userId: string;
  source: NewsletterSource;
  unsubscribeTokenHash: string;
}

/**
 * Records an already-verified account holder as SUBSCRIBED with no double
 * opt-in (their email is already proven via login), linking the row to the
 * user for unified consent tracking.
 */
export function upsertSubscribedForUser(input: UpsertSubscribedForUserInput) {
  return prisma.newsletterSubscriber.upsert({
    where: { email: input.email },
    create: {
      email: input.email,
      userId: input.userId,
      source: input.source,
      consentStatus: "SUBSCRIBED",
      confirmedAt: new Date(),
      unsubscribeToken: input.unsubscribeTokenHash,
    },
    // Keep the existing unsubscribe token if the row already has one, so a link
    // in a previously-sent email keeps working; only backfill when missing.
    update: {
      userId: input.userId,
      source: input.source,
      consentStatus: "SUBSCRIBED",
      confirmedAt: new Date(),
      confirmationToken: null,
      confirmationTokenExpiresAt: null,
      unsubscribedAt: null,
      unsubscribeToken: input.unsubscribeTokenHash,
    },
  });
}
