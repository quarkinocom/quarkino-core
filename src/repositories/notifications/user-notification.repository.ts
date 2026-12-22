import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Persistence for the in-app inbox (M22 T22.5, generalised by M41 T41.3a).
 *
 * Since M41 the ONLY writer is the inbox channel provider — the case feature's
 * direct path is gone. Two paths writing one table diverge, and the symptom is
 * a customer whose case update looks different from every other notification
 * they get.
 */

export function createUserNotification(input: {
  userId: string;
  kind: string;
  title: string;
  body: string;
  data?: Prisma.InputJsonValue;
  /** The delivery that produced this row — support follows it back (T41.3a). */
  deliveryId?: string | null;
}) {
  return prisma.userNotification.create({
    data: {
      userId: input.userId,
      kind: input.kind,
      title: input.title,
      body: input.body,
      ...(input.data !== undefined ? { data: input.data } : {}),
      ...(input.deliveryId ? { deliveryId: input.deliveryId } : {}),
    },
  });
}

/** One inbox row a person owns, or null — ownership is enforced by the query. */
export function findUserNotification(userId: string, id: string) {
  return prisma.userNotification.findFirst({ where: { id, userId } });
}

/** One page of a person's inbox, filtered (M41 T41.3c). */
/**
 * Newest first, and total: two notifications of one millisecond (one event
 * notifying a person twice) are ordered by id, so a page boundary between them
 * neither repeats nor drops one (#1307).
 */
const NEWEST_FIRST: Prisma.UserNotificationOrderByWithRelationInput[] = [
  { createdAt: "desc" },
  { id: "desc" },
];

export async function listUserNotificationsPage(
  userId: string,
  opts: { skip: number; take: number; unreadOnly?: boolean; kindPrefix?: string },
) {
  const where = {
    userId,
    ...(opts.unreadOnly ? { readAt: null } : {}),
    ...(opts.kindPrefix ? { kind: { startsWith: opts.kindPrefix } } : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.userNotification.findMany({
      where,
      orderBy: NEWEST_FIRST,
      skip: opts.skip,
      take: opts.take,
    }),
    prisma.userNotification.count({ where }),
  ]);
  return { rows, total };
}

/** Mark exactly one row read, only if the caller owns it. Idempotent. */
export function markOneNotificationRead(userId: string, id: string) {
  return prisma.userNotification.updateMany({
    where: { id, userId, readAt: null },
    data: { readAt: new Date() },
  });
}

/**
 * Inbox rows older than a cut-off (M41 T41.3a AC7/AC8 — read state ignored).
 *
 * 🔴 Nothing has ever called this, which is how `UserNotification` came to have
 * a documented 180-day window and no deletion path at all (#735). It is kept
 * rather than removed because the retention job now does exactly this — the
 * `user_notifications` entry in `retention/registry.ts`, on the same column and
 * through the policy's own window — and the note is here so nobody wires this
 * up as a second sweep beside it.
 */
export function purgeUserNotificationsBefore(cutoff: Date) {
  return prisma.userNotification.deleteMany({ where: { createdAt: { lt: cutoff } } });
}

export function listUserNotifications(userId: string, opts: { skip?: number; take?: number } = {}) {
  return prisma.userNotification.findMany({
    where: { userId },
    orderBy: NEWEST_FIRST,
    skip: opts.skip ?? 0,
    take: opts.take ?? 20,
  });
}

export function countUnreadNotifications(userId: string): Promise<number> {
  return prisma.userNotification.count({ where: { userId, readAt: null } });
}

/**
 * Mark some (or, when `ids` is omitted, all) of a user's unread notifications read.
 *
 * An empty list is a choice of nothing (F-553), not of everything: only an
 * omitted `ids` means all.
 */
export function markNotificationsRead(userId: string, ids?: string[]) {
  return prisma.userNotification.updateMany({
    where: { userId, readAt: null, ...(ids === undefined ? {} : { id: { in: ids } }) },
    data: { readAt: new Date() },
  });
}
