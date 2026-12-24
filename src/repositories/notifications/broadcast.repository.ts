import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { CreateDeliveryInput } from "./notification.repository.js";

/**
 * A broadcast's row, and the deliveries that carry its id (M81 T81.17).
 *
 * Every status change here is one conditional write: the row moves from the
 * status the caller expects or it does not move, and the count says which.
 * Two operators pressing "send", a send and a cancel, a restarted fan-out and
 * the one it replaces each meet a statement that only one of them wins.
 */

export const BROADCAST_STATUSES = [
  "DRAFT",
  "QUEUED",
  "SENDING",
  "SENT",
  "CANCELLED",
  "FAILED",
] as const;
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number];

/** What a delivery the cancel stopped records. */
export const BROADCAST_CANCELLED_REASON = "the broadcast was cancelled before this was sent";

export function createBroadcast(data: Prisma.BroadcastUncheckedCreateInput) {
  return prisma.broadcast.create({ data });
}

export function findBroadcast(id: string) {
  return prisma.broadcast.findUnique({ where: { id } });
}

/** Change a broadcast while it is still a draft. False: it is one no longer. */
export async function updateDraftBroadcast(
  id: string,
  data: Prisma.BroadcastUncheckedUpdateManyInput,
): Promise<boolean> {
  const { count } = await prisma.broadcast.updateMany({ where: { id, status: "DRAFT" }, data });
  return count === 1;
}

/** Remove a broadcast while it is still a draft. False: it is one no longer, or is gone. */
export async function deleteDraftBroadcast(id: string): Promise<boolean> {
  const { count } = await prisma.broadcast.deleteMany({ where: { id, status: "DRAFT" } });
  return count === 1;
}

export async function listBroadcastsPage(input: {
  where: Prisma.BroadcastWhereInput;
  orderBy: Prisma.BroadcastOrderByWithRelationInput[];
  skip: number;
  take: number;
}) {
  const [rows, total] = await Promise.all([
    prisma.broadcast.findMany(input),
    prisma.broadcast.count({ where: input.where }),
  ]);
  return { rows, total };
}

/** A draft becomes QUEUED, once: of two sends at once, one count is 1. */
export async function queueDraftBroadcast(
  id: string,
  sentById: string,
  at: Date,
): Promise<boolean> {
  const { count } = await prisma.broadcast.updateMany({
    where: { id, status: "DRAFT" },
    data: { status: "QUEUED", sentById, queuedAt: at },
  });
  return count === 1;
}

/** A broadcast whose job could not be queued is a draft again (F-238). */
export async function revertQueuedBroadcast(id: string): Promise<boolean> {
  const { count } = await prisma.broadcast.updateMany({
    where: { id, status: "QUEUED" },
    data: { status: "DRAFT", sentById: null, queuedAt: null },
  });
  return count === 1;
}

/** Broadcasts that have been QUEUED since before `before`: each is meant to have a job. */
export function listQueuedBroadcastsBefore(before: Date, take: number) {
  return prisma.broadcast.findMany({
    where: { status: "QUEUED", queuedAt: { lte: before } },
    orderBy: { queuedAt: "asc" },
    take,
    select: { id: true, scheduledAt: true },
  });
}

/** The fan-out takes a QUEUED broadcast. False: it was taken already, or stopped. */
export async function startBroadcastFanOut(id: string, at: Date): Promise<boolean> {
  const { count } = await prisma.broadcast.updateMany({
    where: { id, status: "QUEUED" },
    data: { status: "SENDING", startedAt: at },
  });
  return count === 1;
}

export interface BroadcastDeliveryRow extends CreateDeliveryInput {
  broadcastId: string;
  /** Never null here: it is what makes a page written twice one set of rows. */
  dedupeKey: string;
}

/**
 * Write one page of a broadcast's deliveries, unless it has been stopped.
 *
 * The broadcast's row is locked for the length of the insert and its status
 * read under the lock, so a cancel either commits first, and this writes
 * nothing, or waits and then finds every row of the page to close. Rows
 * already there (a page a killed worker had written) are left as they are:
 * the dedupe key is unique, and `skipDuplicates` is what makes writing the
 * page again the same page.
 *
 * Answers the page's rows as they stand, new and old, or null when the
 * broadcast is not being sent.
 */
export async function writeBroadcastPage(
  broadcastId: string,
  rows: readonly BroadcastDeliveryRow[],
): Promise<{ id: string; dedupeKey: string | null; status: string }[] | null> {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ status: string }[]>`
      SELECT "status" FROM "broadcasts" WHERE "id" = ${broadcastId} FOR UPDATE`;
    if (locked[0]?.status !== "SENDING") return null;
    if (rows.length === 0) return [];
    await tx.notificationDelivery.createMany({ data: [...rows], skipDuplicates: true });
    return tx.notificationDelivery.findMany({
      where: { dedupeKey: { in: rows.map((row) => row.dedupeKey) } },
      select: { id: true, dedupeKey: true, status: true },
    });
  });
}

/**
 * Move the fan-out's cursor past a page whose deliveries are written and
 * enqueued. Conditional on the cursor it read: of two runs that finished the
 * same page, one moves it and neither moves it twice.
 */
export async function advanceBroadcastFanOut(
  id: string,
  from: string | null,
  to: { cursor: string | null; pacedUntil: Date | null; fannedOutAt: Date | null },
): Promise<boolean> {
  const { count } = await prisma.broadcast.updateMany({
    where: { id, status: "SENDING", fanOutCursor: from, fannedOutAt: null },
    data: {
      ...(to.cursor !== null ? { fanOutCursor: to.cursor } : {}),
      ...(to.pacedUntil ? { pacedUntil: to.pacedUntil } : {}),
      ...(to.fannedOutAt ? { fannedOutAt: to.fannedOutAt } : {}),
    },
  });
  return count === 1;
}

/**
 * Stop a broadcast that has not finished: the row, and in the same
 * transaction every delivery of it still waiting. A delivery whose message is
 * in a provider's hands at that instant goes, and says so when it lands.
 */
export async function cancelBroadcastRow(
  id: string,
  cancelledById: string,
  at: Date,
): Promise<{ cancelled: boolean; stopped: number }> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.broadcast.updateMany({
      // A FAILED broadcast keeps what it had enqueued waiting (F-539): it is
      // cancellable so that what waits can be stopped.
      where: { id, status: { in: ["QUEUED", "SENDING", "FAILED"] } },
      data: { status: "CANCELLED", cancelledById, cancelledAt: at },
    });
    if (count !== 1) return { cancelled: false, stopped: 0 };
    const stopped = await tx.notificationDelivery.updateMany({
      where: { broadcastId: id, status: "QUEUED" },
      data: { status: "SKIPPED", error: BROADCAST_CANCELLED_REASON },
    });
    // Nothing of it waits any more: its counts are kept in the same
    // transaction (review Q8).
    await keepBroadcastCounts(id, null, tx);
    return { cancelled: true, stopped: stopped.count };
  });
}

/**
 * The fan-out could not go on. Its deliveries already enqueued are left to be
 * sent; where none is waiting its counts are kept now, and otherwise by the
 * last of them to settle (review Q8).
 */
export async function failBroadcast(id: string, failure: string, at: Date): Promise<boolean> {
  const { count } = await prisma.broadcast.updateMany({
    where: { id, status: { in: ["QUEUED", "SENDING"] } },
    data: { status: "FAILED", failure: failure.slice(0, 500), finishedAt: at },
  });
  if (count === 1) await keepBroadcastCounts(id, null);
  return count === 1;
}

/**
 * SENDING becomes SENT when every page has been written and no delivery is
 * waiting, in one statement, so of the deliveries that settle last at once
 * exactly one finishes the broadcast.
 *
 * The same statement keeps the counts it ends with (review Q8). Nothing of a
 * `SENT` broadcast changes afterwards: none of its deliveries is waiting, and
 * the delivery worker leaves a row that is not waiting as it is.
 */
export async function finishBroadcastIfDone(id: string, at: Date): Promise<boolean> {
  const changed = await prisma.$executeRaw`
    UPDATE "broadcasts" SET "status" = 'SENT', "finished_at" = ${at}, "updated_at" = ${at},
      ("final_total", "final_sent", "final_failed", "final_skipped") = (${finalCountsQuery(id)})
    WHERE "id" = ${id} AND "status" = 'SENDING' AND "fanned_out_at" IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM "notification_deliveries"
        WHERE "broadcast_id" = ${id} AND "status" = 'QUEUED'
      )`;
  return changed === 1;
}

/**
 * One broadcast's counts, as the four kept columns take them: the query that
 * writes them wherever they are written, so a cancel, a failure and a finish
 * cannot count differently.
 */
function finalCountsQuery(id: string): Prisma.Sql {
  return Prisma.sql`
    SELECT count(*),
           count(*) FILTER (WHERE "status" = 'SENT'),
           count(*) FILTER (WHERE "status" = 'FAILED'),
           count(*) FILTER (WHERE "status" = 'SKIPPED')
      FROM "notification_deliveries" WHERE "broadcast_id" = ${id}`;
}

/**
 * Keep the counts of a broadcast that was cancelled or failed, once none of
 * its deliveries is waiting (review Q8). A finished one keeps them in
 * `finishBroadcastIfDone`. Asked after a cancel, after a failure, and after
 * every delivery of a broadcast settles: for a broadcast still being sent the
 * status alone answers, and for one already kept the conditions below do.
 *
 * Kept once, with one exception. A message in a provider's hands at the
 * instant of a cancel goes, and its row, closed by the cancel, is then marked
 * sent or failed by the worker that sent it. That worker names its delivery
 * here (`settledDeliveryId`), and when the delivery is one of this cancelled
 * broadcast's and has an outcome, the counts are taken again, so they say
 * what went, as the rows do. The jobs that find their row closed name a
 * skipped one and take nothing again; the total must also be the one kept, so
 * a count taken after the purge began is never written over the kept one.
 */
export async function keepBroadcastCounts(
  id: string,
  settledDeliveryId: string | null,
  client: Pick<Prisma.TransactionClient, "$executeRaw"> = prisma,
): Promise<boolean> {
  const changed = await client.$executeRaw`
    UPDATE "broadcasts" AS b
       SET ("final_total", "final_sent", "final_failed", "final_skipped") = (${finalCountsQuery(id)})
     WHERE b."id" = ${id} AND b."status" IN ('CANCELLED', 'FAILED')
       AND NOT EXISTS (
         SELECT 1 FROM "notification_deliveries"
          WHERE "broadcast_id" = ${id} AND "status" = 'QUEUED'
       )
       AND (
         b."final_total" IS NULL
         OR (
           b."status" = 'CANCELLED'
           AND EXISTS (
             SELECT 1 FROM "notification_deliveries"
              WHERE "id" = ${settledDeliveryId} AND "broadcast_id" = ${id}
                AND "status" IN ('SENT', 'FAILED')
           )
           AND b."final_total" = (
             SELECT count(*) FROM "notification_deliveries" WHERE "broadcast_id" = ${id}
           )
         )
       )`;
  return changed === 1;
}

export interface BroadcastCounts {
  total: number;
  sent: number;
  failed: number;
  skipped: number;
  pending: number;
}

/** The kept columns of a broadcast's row (review Q8). */
export interface FinalCountsRow {
  finalTotal: number | null;
  finalSent: number | null;
  finalFailed: number | null;
  finalSkipped: number | null;
}

/** The counts a broadcast's row kept when it ended, or null while they are its deliveries'. */
export function finalCountsOf(row: FinalCountsRow): BroadcastCounts | null {
  if (row.finalTotal === null) return null;
  return {
    total: row.finalTotal,
    sent: row.finalSent ?? 0,
    failed: row.finalFailed ?? 0,
    skipped: row.finalSkipped ?? 0,
    pending: 0,
  };
}

/** A broadcast's counts, read from its deliveries as they stand. */
export async function countBroadcastDeliveries(broadcastId: string): Promise<BroadcastCounts> {
  const groups = await prisma.notificationDelivery.groupBy({
    by: ["status"],
    where: { broadcastId },
    _count: { _all: true },
  });
  const of = (status: string) => groups.find((group) => group.status === status)?._count._all ?? 0;
  const counts = {
    sent: of("SENT"),
    failed: of("FAILED"),
    skipped: of("SKIPPED"),
    pending: of("QUEUED"),
  };
  return { total: counts.sent + counts.failed + counts.skipped + counts.pending, ...counts };
}

/** The people passed over, counted by the reason their delivery records, most first. */
export async function countSkippedByReason(
  broadcastId: string,
): Promise<{ reason: string | null; count: number }[]> {
  const groups = await prisma.notificationDelivery.groupBy({
    by: ["error"],
    where: { broadcastId, status: "SKIPPED" },
    _count: { _all: true },
  });
  return groups
    .map((group) => ({ reason: group.error, count: group._count._all }))
    .sort((a, b) => b.count - a.count || (a.reason ?? "").localeCompare(b.reason ?? ""));
}

/** The counts of several broadcasts in one read, for a list. */
export async function countDeliveriesOfBroadcasts(
  ids: readonly string[],
): Promise<Map<string, BroadcastCounts>> {
  const out = new Map<string, BroadcastCounts>(
    ids.map((id) => [id, { total: 0, sent: 0, failed: 0, skipped: 0, pending: 0 }]),
  );
  if (ids.length === 0) return out;
  const groups = await prisma.notificationDelivery.groupBy({
    by: ["broadcastId", "status"],
    where: { broadcastId: { in: [...ids] } },
    _count: { _all: true },
  });
  const field = { SENT: "sent", FAILED: "failed", SKIPPED: "skipped", QUEUED: "pending" } as const;
  for (const group of groups) {
    const counts = group.broadcastId ? out.get(group.broadcastId) : undefined;
    if (!counts) continue;
    counts[field[group.status]] += group._count._all;
    counts.total += group._count._all;
  }
  return out;
}

/** A broadcast's deliveries in one status, newest first, for a cursor page. */
export function listBroadcastDeliveries(input: {
  broadcastId: string;
  status: "FAILED" | "SKIPPED";
  after: Prisma.NotificationDeliveryWhereInput;
  orderBy: Prisma.NotificationDeliveryOrderByWithRelationInput[];
  take: number;
}) {
  return prisma.notificationDelivery.findMany({
    where: { AND: [{ broadcastId: input.broadcastId, status: input.status }, input.after] },
    orderBy: input.orderBy,
    take: input.take,
    select: {
      id: true,
      userId: true,
      status: true,
      error: true,
      failureClass: true,
      channelType: true,
      locale: true,
      attempts: true,
      createdAt: true,
    },
  });
}

// --- the kernel's audiences --------------------------------------------------

/** Account ids matching `where`, ascending, after `cursor`: one page of an audience. */
export async function pageUserIds(
  where: Prisma.UserWhereInput,
  cursor: string | null,
  limit: number,
): Promise<string[]> {
  const rows = await prisma.user.findMany({
    where: cursor === null ? where : { AND: [where, { id: { gt: cursor } }] },
    orderBy: { id: "asc" },
    take: limit,
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

export function countUsers(where: Prisma.UserWhereInput): Promise<number> {
  return prisma.user.count({ where });
}
