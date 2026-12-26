import { prisma } from "../../database/prisma.js";
import { whereForOrg, type OrgScope } from "../../services/authz/scope.js";
import type { ExportSchedule, Prisma } from "../../generated/prisma/client.js";

/**
 * Persistence for export schedules and their firings (M57 T57.10, #370).
 *
 * The only thing here that is not an ordinary read is {@link claimRun}, and it
 * is the whole idempotency guarantee — see its own note. Everything else is the
 * `report-schedule.repository.ts` shape, which is deliberate: the two features
 * answer the same questions and a second answer to any of them would be a
 * second thing to keep in step.
 */

export const scheduleInclude = {
  destination: { select: { id: true, label: true, kind: true } },
} satisfies Prisma.ExportScheduleInclude;

export type ScheduleWithDestination = Prisma.ExportScheduleGetPayload<{
  include: typeof scheduleInclude;
}>;

export function findExportScheduleById(id: string): Promise<ScheduleWithDestination | null> {
  return prisma.exportSchedule.findUnique({ where: { id }, include: scheduleInclude });
}

export function findExportScheduleBySignature(
  organizationId: string,
  signature: string,
): Promise<ExportSchedule | null> {
  return prisma.exportSchedule.findUnique({
    where: { organizationId_signature: { organizationId, signature } },
  });
}

export function listExportSchedules(
  orgScope: OrgScope,
  organizationId: string,
): Promise<ScheduleWithDestination[]> {
  return prisma.exportSchedule.findMany({
    where: { ...whereForOrg(orgScope, organizationId) },
    orderBy: { createdAt: "desc" },
    include: scheduleInclude,
  });
}

/** Every schedule that delivers to a destination, whoever's: what stops its deletion. */
export function listSchedulesOfDestination(destinationId: string) {
  return prisma.exportSchedule.findMany({
    where: { destinationId },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, exporterKey: true, organizationId: true, createdById: true },
  });
}

export function createExportSchedule(
  data: Prisma.ExportScheduleCreateInput,
): Promise<ScheduleWithDestination> {
  return prisma.exportSchedule.create({ data, include: scheduleInclude });
}

export function updateExportSchedule(
  id: string,
  data: Prisma.ExportScheduleUpdateInput,
): Promise<ScheduleWithDestination> {
  return prisma.exportSchedule.update({ where: { id }, data, include: scheduleInclude });
}

export function deleteExportSchedule(id: string): Promise<ExportSchedule> {
  return prisma.exportSchedule.delete({ where: { id } });
}

/**
 * Enabled schedules whose time has come, oldest first.
 *
 * Oldest first and bounded, so a backlog drains rather than leaving the same
 * overdue schedule behind for ever — the first sweep after a deployment sees
 * every schedule whose time passed while the worker was down, and each firing
 * here builds a FILE and sends it somewhere.
 */
export function listDueExportSchedules(
  now: Date,
  limit: number,
): Promise<ScheduleWithDestination[]> {
  return prisma.exportSchedule.findMany({
    where: { isEnabled: true, nextRunAt: { lte: now } },
    orderBy: { nextRunAt: "asc" },
    take: limit,
    include: scheduleInclude,
  });
}

/**
 * Claim one firing by INSERTING against `(scheduleId, dueAt)`.
 *
 * The insert IS the claim, and the catch is what makes it one. A read-then-
 * insert has a window between the two: two sweeps a second apart both find
 * nothing and both proceed, and the schedule delivers twice. Here the second
 * insert violates the unique index, the violation is caught, and `null` means
 * somebody else has it.
 *
 * Deliberately swallowing every error rather than only `P2002`: any failure to
 * claim is "we do not hold this firing", and treating an unexpected one as a
 * successful claim is the direction that delivers twice.
 */
export async function claimExportRun(scheduleId: string, dueAt: Date) {
  try {
    return await prisma.exportScheduleRun.create({ data: { scheduleId, dueAt } });
  } catch {
    return null;
  }
}

/**
 * Undo a claim whose job never reached the queue (F-565).
 *
 * The claim row is deleted, not marked failed: the claim key is `(scheduleId,
 * dueAt)`, so a FAILED row would still hold the instant and the next sweep
 * could never claim it again. The schedule's `nextRunAt` goes back to the
 * instant that was owed, in the same transaction, so it is due on the next
 * tick. `updateMany` because the schedule may have been deleted meanwhile.
 */
export async function releaseExportRun(
  runId: string,
  scheduleId: string,
  dueAt: Date,
): Promise<void> {
  await prisma.$transaction([
    prisma.exportScheduleRun.deleteMany({ where: { id: runId } }),
    prisma.exportSchedule.updateMany({ where: { id: scheduleId }, data: { nextRunAt: dueAt } }),
  ]);
}

export function findExportRunById(id: string) {
  return prisma.exportScheduleRun.findUnique({ where: { id } });
}

export function updateExportRun(id: string, data: Prisma.ExportScheduleRunUpdateInput) {
  return prisma.exportScheduleRun.update({ where: { id }, data });
}

export function listExportRuns(scheduleId: string, take: number) {
  return prisma.exportScheduleRun.findMany({
    where: { scheduleId },
    orderBy: { dueAt: "desc" },
    take,
  });
}

/** How many of this schedule's most recent firings failed, newest first. */
export async function countConsecutiveFailures(scheduleId: string, take: number): Promise<number> {
  const runs = await prisma.exportScheduleRun.findMany({
    where: { scheduleId, status: { in: ["DELIVERED", "FAILED"] } },
    orderBy: { dueAt: "desc" },
    take,
    select: { status: true },
  });
  let count = 0;
  for (const run of runs) {
    if (run.status !== "FAILED") break;
    count += 1;
  }
  return count;
}
