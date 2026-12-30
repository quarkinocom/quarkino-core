import { prisma } from "../../database/prisma.js";
import type { Prisma, ReportSchedule } from "../../generated/prisma/client.js";
import { whereForOrg, type OrgScope } from "../../services/authz/scope.js";

/**
 * The read/write side of scheduled report delivery (M43 T43.3c).
 *
 * The only thing in here that is not an ordinary read is {@link claimRun}, and
 * it is the whole idempotency guarantee — see its own note.
 */

export const scheduleInclude = {
  organization: { select: { id: true, name: true } },
  recipients: {
    include: { user: { select: { id: true, email: true, phone: true, locale: true } } },
  },
} satisfies Prisma.ReportScheduleInclude;

export type ScheduleWithRecipients = Prisma.ReportScheduleGetPayload<{
  include: typeof scheduleInclude;
}>;

export function findScheduleById(id: string): Promise<ScheduleWithRecipients | null> {
  return prisma.reportSchedule.findUnique({ where: { id }, include: scheduleInclude });
}

export function findScheduleBySignature(
  organizationId: string,
  signature: string,
): Promise<ReportSchedule | null> {
  return prisma.reportSchedule.findUnique({
    where: { organizationId_signature: { organizationId, signature } },
  });
}

/**
 * One organisation's schedules, narrowed through the SHARED helper.
 *
 * The predicate is built here from `whereForOrg` rather than taken as a ready
 * `where` from the caller, and that is not ceremony: "a parameter is not a
 * control" is the rule M33 T33.3c had to add after a read trusted its caller to
 * have narrowed it. An `all_orgs` reader sees every organisation's schedules,
 * which is what that grant means everywhere else.
 */
export function listSchedules(orgScope: OrgScope, organizationId: string) {
  return prisma.reportSchedule.findMany({
    where: whereForOrg(orgScope, organizationId),
    include: scheduleInclude,
    orderBy: { createdAt: "desc" },
  });
}

export function createSchedule(
  data: Prisma.ReportScheduleCreateInput,
): Promise<ScheduleWithRecipients> {
  return prisma.reportSchedule.create({ data, include: scheduleInclude });
}

export function updateSchedule(
  id: string,
  data: Prisma.ReportScheduleUpdateInput,
): Promise<ScheduleWithRecipients> {
  return prisma.reportSchedule.update({ where: { id }, data, include: scheduleInclude });
}

export function deleteSchedule(id: string): Promise<ReportSchedule> {
  return prisma.reportSchedule.delete({ where: { id } });
}

/** Schedules whose next firing has arrived, oldest first, bounded. */
export function listDueSchedules(now: Date, limit: number): Promise<ScheduleWithRecipients[]> {
  return prisma.reportSchedule.findMany({
    where: { isEnabled: true, nextRunAt: { lte: now } },
    include: scheduleInclude,
    orderBy: { nextRunAt: "asc" },
    take: limit,
  });
}

/**
 * Claim one firing, or find that somebody already has it.
 *
 * The INSERT is the guarantee, exactly as M41 T41.5a's occurrence claim is:
 * checking first and inserting second leaves a window two sweeps both pass
 * through, and two sweeps is the normal case the moment there are two workers.
 * A unique key on `(scheduleId, dueAt)` means the second insert fails and the
 * second sweep enqueues nothing.
 *
 * Returns null when the firing was already claimed — by a concurrent sweep, or
 * by a past run whose row is still there.
 */
export async function claimRun(scheduleId: string, dueAt: Date) {
  try {
    return await prisma.reportScheduleRun.create({ data: { scheduleId, dueAt } });
  } catch {
    return null;
  }
}

export function findRunById(id: string) {
  return prisma.reportScheduleRun.findUnique({ where: { id } });
}

export function updateRun(id: string, data: Prisma.ReportScheduleRunUpdateInput) {
  return prisma.reportScheduleRun.update({ where: { id }, data });
}

export function listRuns(scheduleId: string, take: number) {
  return prisma.reportScheduleRun.findMany({
    where: { scheduleId },
    orderBy: { dueAt: "desc" },
    take,
  });
}

/**
 * The newest FINISHED firing of each schedule, by the instant it was due. A
 * PENDING row is a firing in flight, not an outcome, so it is not "the last run".
 */
export function latestFinishedRuns(scheduleIds: string[]) {
  if (scheduleIds.length === 0) return Promise.resolve([]);
  return prisma.reportScheduleRun.findMany({
    where: { scheduleId: { in: scheduleIds }, status: { not: "PENDING" } },
    orderBy: [{ scheduleId: "asc" }, { dueAt: "desc" }],
    distinct: ["scheduleId"],
  });
}

/**
 * What the firing BEFORE this one concluded about the schedule's anomaly rule
 * (M59 T59.3).
 *
 * The re-alert state lives in the run history rather than in a column of its
 * own, so nothing holds it twice and nothing has to be reset by hand. Ordered
 * by the DUE instant, matching `listRuns` — a run claimed late must not
 * reorder the history it belongs to.
 *
 * `null` when there is no earlier firing that evaluated a rule at all, which is
 * the state a schedule is in on its first run and after its rule is added.
 */
export async function previousAnomalyOutcome(
  scheduleId: string,
  beforeRunId: string,
): Promise<string | null> {
  const previous = await prisma.reportScheduleRun.findFirst({
    where: { scheduleId, id: { not: beforeRunId }, anomalyOutcome: { not: null } },
    orderBy: { dueAt: "desc" },
    select: { anomalyOutcome: true },
  });
  return previous?.anomalyOutcome ?? null;
}
