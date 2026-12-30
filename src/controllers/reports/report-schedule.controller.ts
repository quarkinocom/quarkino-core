import type { FastifyReply, FastifyRequest } from "fastify";
import { disabledReasonFields, reasonFields } from "../../services/export/schedule-reason.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { ReportScheduleCadence, TransferFormat } from "../../generated/prisma/client.js";
import { resolveAdminActors, type ActorRef } from "../../services/actor/actor.js";
import { pageMeta, resolvePage, type PageRequest } from "../../utils/pagination.js";
import { coerceQueryFilters } from "../../services/reports/filters.js";
import { allReports } from "../../services/reports/registry.js";
import {
  createReportSchedule,
  deleteReportSchedule,
  lastRunsFor,
  listScheduleRuns,
  listSchedulesFor,
  requireOwnSchedule,
  setScheduleEnabled,
  updateReportSchedule,
  type ScheduleInput,
  type ScheduleLastRun,
} from "../../services/reports/schedule.service.js";
import type { ScheduleWithRecipients } from "../../repositories/reports/report-schedule.repository.js";
import type { Granularity, ReportCalendar } from "../../services/reports/period.js";
import type { ReportActor } from "../../services/reports/types.js";
import type { AnomalyRule } from "../../services/reports/anomaly.js";

/**
 * The schedule endpoints (M43 T43.3c).
 *
 * ## Why the file declares no permission of its own
 *
 * The same reason `admin/reports` does not: the gate is PER REPORT. A schedule
 * for the stock report is gated on `inventory.report` and one for revenue on
 * `orders.report`, and a route-level guard can only name one — so an operator
 * allowed to schedule the stock report would first have to be given the right
 * to read the shop's revenue.
 *
 * So the enforcement is one layer in, in the service, against the same
 * `holdsReportPermission` a guard would have used. The list contains exactly
 * the schedules whose report this caller may run, and reading somebody else's
 * is a 404 rather than a 403 — a schedule's filters and its audience describe
 * an aggregate the caller has no access to, so its very existence is not
 * theirs to learn.
 */

function actorFrom(request: FastifyRequest): ReportActor {
  const admin = request.adminUser!;
  return {
    id: admin.id,
    organizationId: admin.organization.id,
    grants: admin.grants,
  };
}

export interface ScheduleBody {
  name: string;
  reportKey: string;
  filters?: Record<string, unknown>;
  granularity?: Granularity | null;
  calendar?: ReportCalendar | null;
  rangeDays?: number | null;
  cadence: ReportScheduleCadence;
  sendAtMinute?: number;
  dayOfWeek?: number | null;
  dayOfMonth?: number | null;
  format?: TransferFormat;
  anomalyRule?: AnomalyRule | null;
  recipientIds: string[];
}

/**
 * The body as the service takes it.
 *
 * The day columns are NULLED against the cadence rather than passed through:
 * the database refuses a WEEKLY row carrying a day of the month, and a request
 * that sent both should be told what it actually got rather than rejected on a
 * constraint whose message names a check.
 */
function inputFrom(body: ScheduleBody): ScheduleInput {
  const cadence = body.cadence;
  const def = allReports().find((report) => report.key === body.reportKey);
  return {
    name: body.name.trim(),
    reportKey: body.reportKey,
    // Coerced through the report's own declared types, exactly as the run
    // endpoint's querystring is, so a schedule and a run agree about what
    // `limit: "50"` means.
    filters: def ? coerceQueryFilters(def, body.filters ?? {}) : (body.filters ?? {}),
    granularity: body.granularity ?? null,
    calendar: body.calendar ?? null,
    rangeDays: body.rangeDays ?? null,
    cadence,
    sendAtMinute: body.sendAtMinute ?? 360,
    dayOfWeek: cadence === "WEEKLY" ? (body.dayOfWeek ?? 1) : null,
    dayOfMonth: cadence === "MONTHLY" ? (body.dayOfMonth ?? 1) : null,
    format: body.format ?? "CSV",
    // Shape-validated by the schema; validated AGAINST THE REPORT — that the
    // metric is one it declares alertable — inside the service, where the same
    // check runs on a create and on an edit.
    anomalyRule: body.anomalyRule ?? null,
    // De-duplicated: the same account listed twice is one recipient, and the
    // join table would refuse the second row anyway.
    recipientIds: [...new Set(body.recipientIds)],
  };
}

/** The DTO. Recipients are named by account and by address, never by address alone. */
function present(
  schedule: ScheduleWithRecipients,
  actors: Map<string, ActorRef>,
  lastRuns: Map<string, ScheduleLastRun>,
  locale: string,
) {
  const lastRun = lastRuns.get(schedule.id);
  return {
    id: schedule.id,
    name: schedule.name,
    organization: { id: schedule.organization.id, name: schedule.organization.name },
    reportKey: schedule.reportKey,
    filters: schedule.filters as Record<string, unknown>,
    granularity: schedule.granularity,
    calendar: schedule.calendar,
    rangeDays: schedule.rangeDays,
    cadence: schedule.cadence,
    sendAtMinute: schedule.sendAtMinute,
    dayOfWeek: schedule.dayOfWeek,
    dayOfMonth: schedule.dayOfMonth,
    format: schedule.format,
    anomalyRule: schedule.anomalyRule as unknown as AnomalyRule | null,
    isEnabled: schedule.isEnabled,
    disabledAt: schedule.disabledAt?.toISOString() ?? null,
    ...disabledReasonFields(schedule.disabledReason, locale),
    createdById: schedule.createdById,
    createdBy: actors.get(schedule.createdById) ?? null,
    lastRunAt: schedule.lastRunAt?.toISOString() ?? null,
    lastRun: lastRun ? { ...lastRun, ...reasonFields(lastRun.reason, locale) } : null,
    nextRunAt: schedule.nextRunAt.toISOString(),
    recipients: schedule.recipients.map((recipient) => ({
      userId: recipient.userId,
      email: recipient.user.email,
    })),
  };
}

/** One schedule, with the actor and the last run it needs. */
async function presentOne(request: FastifyRequest, schedule: ScheduleWithRecipients) {
  const [actors, lastRuns] = await Promise.all([
    resolveAdminActors([schedule.createdById]),
    lastRunsFor([schedule.id]),
  ]);
  return present(schedule, actors, lastRuns, await resolveRequestLocale(request));
}

export async function listReportSchedules(
  request: FastifyRequest<{ Querystring: PageRequest & { enabled?: boolean } }>,
  reply: FastifyReply,
) {
  const { enabled } = request.query;
  const all = (await listSchedulesFor(actorFrom(request))).filter(
    (schedule) => enabled === undefined || schedule.isEnabled === enabled,
  );
  // Paged AFTER the permission filter, so the total is the number this caller
  // may see rather than the number that exist — a total that counted schedules
  // for reports they cannot run would leak how many there are.
  const resolved = resolvePage(request.query);
  const schedules = all.slice(resolved.skip, resolved.skip + resolved.take);
  const actors = await resolveAdminActors(schedules.map((schedule) => schedule.createdById));
  const lastRuns = await lastRunsFor(schedules.map((schedule) => schedule.id));
  const locale = await resolveRequestLocale(request);
  return reply.code(200).send({
    schedules: schedules.map((schedule) => present(schedule, actors, lastRuns, locale)),
    ...pageMeta(all.length, resolved),
  });
}

export async function getReportSchedule(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  // A dangling schedule is readable by its creator, so they can see what they
  // are about to switch off or delete (#737).
  const schedule = await requireOwnSchedule(
    request.params.id,
    actorFrom(request),
    "creator",
    "read",
  );
  return reply.code(200).send({ schedule: await presentOne(request, schedule) });
}

export async function postReportSchedule(
  request: FastifyRequest<{ Body: ScheduleBody }>,
  reply: FastifyReply,
) {
  const schedule = await createReportSchedule(inputFrom(request.body), actorFrom(request));
  return reply.code(201).send({ schedule: await presentOne(request, schedule) });
}

export async function putReportSchedule(
  request: FastifyRequest<{ Params: { id: string }; Body: ScheduleBody }>,
  reply: FastifyReply,
) {
  const schedule = await updateReportSchedule(
    request.params.id,
    // Left out is not null here: a client that does not know the rule must not
    // take it away by saving a new name (#349).
    { ...inputFrom(request.body), anomalyRule: request.body.anomalyRule },
    actorFrom(request),
  );
  return reply.code(200).send({ schedule: await presentOne(request, schedule) });
}

export async function patchReportScheduleEnabled(
  request: FastifyRequest<{ Params: { id: string }; Body: { enabled: boolean } }>,
  reply: FastifyReply,
) {
  const schedule = await setScheduleEnabled(
    request.params.id,
    request.body.enabled,
    actorFrom(request),
  );
  return reply.code(200).send({ schedule: await presentOne(request, schedule) });
}

export async function deleteReportScheduleEndpoint(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteReportSchedule(request.params.id, actorFrom(request));
  return reply.code(204).send();
}

export async function getReportScheduleRuns(
  request: FastifyRequest<{ Params: { id: string }; Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  const all = await listScheduleRuns(request.params.id, actorFrom(request));
  const resolved = resolvePage(request.query);
  const runs = all.slice(resolved.skip, resolved.skip + resolved.take);
  const locale = await resolveRequestLocale(request);
  return reply.code(200).send({
    ...pageMeta(all.length, resolved),
    runs: runs.map((run) => ({
      id: run.id,
      dueAt: run.dueAt.toISOString(),
      status: run.status,
      ...reasonFields(run.reason, locale),
      delivered: run.delivered,
      refused: run.refused,
      startedAt: run.startedAt?.toISOString() ?? null,
      finishedAt: run.finishedAt?.toISOString() ?? null,
    })),
  });
}
