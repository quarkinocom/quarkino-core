import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * The digest window's rows (M51 T51.5a/T51.5b, #346).
 *
 * Two claims live here and both are the database's rather than the
 * application's, for the reason `claimOccurrence` already gives one file over:
 * checking first and writing second leaves a window two workers both pass
 * through, and two workers is the normal case the moment there are two.
 *
 * - **Opening** is an INSERT against the partial unique index
 *   `notification_digest_windows_one_open`. A racer that loses gets P2002 and
 *   re-reads, so two events arriving in the same millisecond accumulate into
 *   one window rather than opening two.
 * - **Closing** is a conditional UPDATE against `closed_at IS NULL`. Exactly one
 *   racer sees a row affected, and that racer sends. Nothing is locked, so a
 *   worker that dies holding nothing releases nothing.
 */

/** The open window for this (recipient, group, kind), or null. */
export function findOpenWindow(userId: string, groupKey: string, channelKind: string) {
  return prisma.notificationDigestWindow.findFirst({
    where: { userId, groupKey, channelKind, closedAt: null },
  });
}

/**
 * Get the open window, opening one if there is none.
 *
 * The INSERT is attempted first and the read is the FALLBACK, not the other way
 * round: a read-then-write would have both racers read null.
 */
export async function openOrGetWindow(input: {
  userId: string;
  groupKey: string;
  channelKind: string;
  locale: string;
  closesAt: Date;
}) {
  const existing = await findOpenWindow(input.userId, input.groupKey, input.channelKind);
  if (existing) return existing;
  try {
    return await prisma.notificationDigestWindow.create({ data: input });
  } catch (err) {
    if (isUniqueViolation(err)) {
      // Somebody opened it between our read and our write, which is the case
      // the index exists for. Their window is as good as ours.
      const won = await findOpenWindow(input.userId, input.groupKey, input.channelKind);
      if (won) return won;
    }
    throw err;
  }
}

export function addWindowItem(input: {
  windowId: string;
  deliveryId: string;
  eventKey: string;
  payload: Prisma.InputJsonValue;
  occurredAt?: Date;
}) {
  return prisma.notificationDigestItem.create({ data: input });
}

/** Windows whose time is up and which nobody has closed. */
export function listDueWindows(now: Date, take: number) {
  return prisma.notificationDigestWindow.findMany({
    where: { closedAt: null, closesAt: { lte: now } },
    orderBy: { closesAt: "asc" },
    take,
  });
}

/**
 * Claim one window's close, or return false because another worker has it.
 *
 * `updateMany` rather than `update`: the WHERE carries `closedAt: null`, so the
 * database decides the winner in one statement. `update` would throw on the
 * loser and a throw is not an outcome this path wants to distinguish from a
 * genuine failure.
 */
export async function claimWindowClose(id: string, now: Date = new Date()): Promise<boolean> {
  const { count } = await prisma.notificationDigestWindow.updateMany({
    where: { id, closedAt: null },
    data: { closedAt: now },
  });
  return count === 1;
}

/**
 * Give back a close that could not be finished (#1336): the window is open
 * again, and the next sweep claims it. Only the claim made at `claimedAt`, and
 * only while nothing was delivered for it.
 */
export async function releaseWindowClose(id: string, claimedAt: Date): Promise<void> {
  await prisma.notificationDigestWindow.updateMany({
    where: { id, closedAt: claimedAt, deliveredAt: null },
    data: { closedAt: null },
  });
}

/** Everything waiting in a window, in the order it happened (#346 AC1). */
export function listWindowItems(windowId: string) {
  return prisma.notificationDigestItem.findMany({
    where: { windowId },
    orderBy: { occurredAt: "asc" },
    include: { delivery: true },
  });
}

export function markWindowDelivered(id: string, carrierDeliveryId: string) {
  return prisma.notificationDigestWindow.update({
    where: { id },
    data: { deliveredAt: new Date(), carrierDeliveryId },
  });
}

export function findWindow(id: string) {
  return prisma.notificationDigestWindow.findUnique({ where: { id } });
}

/**
 * The OTHER deliveries carried by the window this delivery is the carrier of.
 *
 * Empty for an ordinary delivery, which is what makes the worker's hook a
 * no-op for every message that is not a digest.
 */
export async function carriedSiblingsOf(carrierDeliveryId: string) {
  const window = await prisma.notificationDigestWindow.findFirst({
    where: { carrierDeliveryId },
    include: { items: true },
  });
  if (!window) return [];
  return window.items.filter((item) => item.deliveryId !== carrierDeliveryId);
}
