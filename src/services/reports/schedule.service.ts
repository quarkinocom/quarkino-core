import { scheduleReason } from "../export/schedule-reason.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import { createHash } from "node:crypto";
import { Prisma } from "../../generated/prisma/client.js";
import type { ReportScheduleCadence, TransferFormat } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { adminAppBase } from "../../utils/admin-app-url.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../../utils/app-error.js";
import { FALLBACK_LOCALE } from "../../i18n/locales.js";
import { currentReader, currentRequestLocale } from "../../lib/request-context.js";
import { findOrganizationMemberships } from "../../repositories/department/department.repository.js";
import { resolveAdminActors } from "../actor/actor.js";
import { noticeTo, permissionsInOrganization } from "../organization/organization-grants.js";
import { orgScopeFor, type OrgScope } from "../authz/scope.js";
import { notify } from "../notifications/notify.js";
import { getReportTimeZone, resolvedReportPeriodOptions } from "../settings/report-settings.js";
import {
  claimRun,
  createSchedule as insertSchedule,
  deleteSchedule as removeSchedule,
  findRunById,
  findScheduleById,
  findScheduleBySignature,
  listDueSchedules,
  latestFinishedRuns,
  listRuns,
  listSchedules,
  previousAnomalyOutcome,
  updateRun,
  updateSchedule as writeSchedule,
  type ScheduleWithRecipients,
} from "../../repositories/reports/report-schedule.repository.js";
import {
  evaluateAnomaly,
  validateAnomalyRule,
  type AnomalyOutcome,
  type AnomalyRule,
} from "./anomaly.js";
import { validateFilters } from "./filters.js";
import { holdsReportPermission } from "./permission.js";
import { requireReport, resolveScope } from "./report.service.js";
import { getReport } from "./registry.js";
import {
  impersonalColumnKeys,
  requestReportExport,
  runReportExport,
} from "./report-export.service.js";
import { nextRunAfter, scheduledWindow, type CadenceSpec } from "./schedule-cadence.js";
import { windowBounds } from "./period.js";
import { allReports, reportsForGrants } from "./registry.js";
import type { Granularity, ReportCalendar } from "./period.js";
import type { ReportActor, ReportDefinition } from "./types.js";

/**
 * Scheduled report delivery (M43 T43.3c).
 *
 * ## There is no second scheduler, and that was the constraint
 *
 * The breakdown forbids building one, and M41 T41.5a already answered the
 * question: a repeatable `scan` on `notificationReminderQueue` finds what has
 * come due, CLAIMS each occurrence by inserting against a unique key, and
 * enqueues one job per claim. This rides that same tick, that same queue and
 * that same worker — see `notification-reminder.worker.ts`. What it does not do
 * is become a `NotificationReminder` row, and that is deliberate rather than
 * lazy: a reminder is a customer message and passes through marketing consent,
 * quiet hours and a frequency cap, none of which should ever stand between an
 * accountant and the figures they asked for at seven in the morning.
 *
 * So: M41's mechanism, not M41's data model.
 *
 * ## Nothing about permission is stored, and that is the whole control
 *
 * A schedule outlives the circumstances it was created in. The failure is
 * silent and it is the reason this task carried a security gate: a schedule set
 * up by somebody with the run of the instance keeps delivering the run of the
 * instance after they are moved to another team. So every firing re-resolves —
 * the creator's grants decide whether the schedule may run at all, and each
 * recipient's own grants decide what THEY receive.
 *
 * ## Why the recipient is the requester of their own export
 *
 * M42 binds a download link to the operator who requested it: forwarding it
 * does not work for anybody else, which is the difference between a signed link
 * and a long one. A single export requested in the creator's name could
 * therefore be collected by nobody but the creator, so a schedule with three
 * recipients builds three exports — each requested by that recipient and
 * resolved under that recipient's grants at run time.
 *
 * That is STRICTER than the acceptance criterion asks for, and deliberately.
 * AC2 requires the run to reflect the creator's narrowed scope; this reflects
 * the narrower of the creator's and the recipient's, because a schedule must
 * not become the route by which somebody receives an aggregate they could not
 * have run themselves. The creator's authority gates whether anything is sent;
 * the recipient's decides what arrives.
 *
 * The reports cache means the aggregate itself is computed once where two
 * recipients' scopes coincide, which is the ordinary case.
 */

/** How many schedules one sweep claims. Bounded — see the note on the sweep. */
const SWEEP_LIMIT = 100;

/** How many runs the history endpoint returns. */
export const RUN_HISTORY_LIMIT = 50;

export interface ScheduleInput {
  name: string;
  reportKey: string;
  filters: Record<string, unknown>;
  granularity: Granularity | null;
  calendar: ReportCalendar | null;
  rangeDays: number | null;
  cadence: ReportScheduleCadence;
  sendAtMinute: number;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  format: TransferFormat;
  recipientIds: string[];
  /**
   * The anomaly rule this schedule alerts on, or null for the ordinary case of
   * a schedule that delivers a file and alerts on nothing (M59 T59.3).
   */
  anomalyRule: AnomalyRule | null;
}

/**
 * A digest over everything that decides what this schedule delivers, and to
 * whom (AC7).
 *
 * Two identical schedules are refused rather than allowed to produce two
 * identical deliveries, because a duplicate delivery reads as a bug in the
 * sender and the operator who made it has no way to tell. The recipients are
 * SORTED into it: the same audience listed in a different order is the same
 * audience, and a signature that said otherwise would let the duplicate
 * through on a detail nobody can see.
 *
 * The NAME is deliberately not in it — two schedules that deliver exactly the
 * same thing to exactly the same people are duplicates whatever they are
 * called.
 */
export function scheduleSignature(input: ScheduleInput): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.reportKey,
        canonicalFilters(input.filters),
        input.granularity,
        input.calendar,
        input.rangeDays,
        input.cadence,
        input.sendAtMinute,
        input.dayOfWeek,
        input.dayOfMonth,
        input.format,
        // The rule is in the digest, canonically (M59 T59.3). Two schedules
        // that differ ONLY in their band are two schedules: without this they
        // hash identically and the second is refused as a duplicate of the
        // first, which would read to an operator as their alert having silently
        // become somebody else's. `canonicalRule` sorts by key for the same
        // reason `canonicalFilters` does — an equal rule written in a different
        // key order is one schedule, not two.
        canonicalRule(input.anomalyRule),
        [...input.recipientIds].sort(),
      ]),
    )
    .digest("hex");
}

/** Filters with their keys in a stable order, so `{a,b}` and `{b,a}` agree. */
function canonicalFilters(filters: Record<string, unknown>): [string, unknown][] {
  return Object.entries(filters).sort(([a], [b]) => a.localeCompare(b));
}

/**
 * The rule as Prisma writes it.
 *
 * `DbNull` rather than `null`: a JSON column has two nothings — SQL NULL and
 * the JSON value `null` — and the difference is visible to every reader
 * afterwards. SQL NULL is the one that means "this schedule declares no rule".
 */
function anomalyRuleForWrite(
  rule: AnomalyRule | null,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return rule ? (rule as unknown as Prisma.InputJsonObject) : Prisma.DbNull;
}

/** The same treatment for the anomaly rule, one level into its band. */
function canonicalRule(rule: AnomalyRule | null): unknown {
  if (!rule) return null;
  return [
    rule.metric,
    rule.comparison,
    rule.reAlert,
    Object.entries(rule.band).sort(([a], [b]) => a.localeCompare(b)),
  ];
}

/**
 * Validate a schedule against the report it names and the actor writing it.
 *
 * Every gate is here rather than at the edge, because the same checks run on a
 * create and on an edit — and an edit that skipped them would be the way to
 * point a schedule at a report the operator may not run.
 */
async function assertWritable(input: ScheduleInput, actor: ReportActor): Promise<void> {
  const def = requireReport(input.reportKey);
  // 🔴 The same 404, with the same key, that an unknown report key gets (#998).
  // Every READ on this surface already refuses by hiding — `requireOwnSchedule`
  // answers 404 for a schedule whose report the caller may not run, and the
  // route says why: "its existence is not theirs to learn". This write was the
  // one place that told a caller a report key was REAL, which recovers the set
  // `GET /admin/reports` withholds, one guess at a time.
  //
  // An actionable refusal is worth something on a write — an operator who typed
  // a real key could be told which grant to ask for. It is not worth more than
  // the property the rest of the surface is built on, and one surface answering
  // both ways is the state that cannot be right.
  if (!holdsReportPermission(actor.grants, def.permission)) {
    throw new NotFoundError({ messageKey: "report.unknown_report", params: { key: def.key } });
  }
  // Against the REPORT's own declaration, at write time and again at every run.
  // A filter checked only here would keep being applied by a row nobody
  // re-reads after the report stopped declaring it.
  validateFilters(def, input.filters);
  // Against the report's declared `alertMetrics`, at write time and again at
  // every run — the same discipline, and the sharper case: a rule that has
  // stopped matching its report does not fail, it simply never alerts.
  validateAnomalyRule(def, input.anomalyRule);
  if (input.granularity && !def.granularities.includes(input.granularity)) {
    throw new BadRequestError({
      messageKey: "report_schedule.unsupported_granularity",
      params: { granularity: input.granularity },
    });
  }
  if (input.recipientIds.length === 0) {
    throw new BadRequestError({ messageKey: "report_schedule.no_recipients" });
  }
  // AC4 — the audience is bounded by CONSTRUCTION and again by permission. A
  // recipient is an account, so there is no arbitrary address to add; and an
  // account that could not run the report itself may not be sent its figures,
  // which is the half a relation alone would not give.
  const refused: string[] = [];
  for (const recipientId of input.recipientIds) {
    // In the organisation the schedule is written in (F-081), not wherever the
    // recipient's rights happen to be held.
    const grants = await permissionsInOrganization(recipientId, actor.organizationId);
    if (!holdsReportPermission(grants, def.permission)) refused.push(recipientId);
  }
  if (refused.length === 0) return;
  // All of them at once, and by name: an id is nobody the operator knows, and
  // one refusal at a time is one save for each person to take off (#79).
  const recipients = await recipientsByName(refused, actor.organizationId);
  throw new BadRequestError({
    messageKey: "report_schedule.recipient_not_permitted",
    params: { recipients: listOfNames(recipients.map(({ name }) => name)) },
    details: { recipients },
  });
}

/**
 * What the operator calls these accounts. One that is no person of their
 * organisation stays the id they sent: its name is not theirs to learn by
 * trying ids, unless they open every account anyway.
 */
async function recipientsByName(
  ids: readonly string[],
  organizationId: string,
): Promise<{ userId: string; name: string }[]> {
  const known = currentReader()?.opensAccounts
    ? new Set(ids)
    : new Set((await findOrganizationMemberships(organizationId, ids)).map((row) => row.userId));
  const actors = await resolveAdminActors([...known]);
  return ids.map((userId) => {
    const actor = actors.get(userId);
    return { userId, name: actor && !actor.deleted ? actor.displayName : userId };
  });
}

const listOfNames = (names: readonly string[]): string =>
  new Intl.ListFormat(currentRequestLocale() ?? FALLBACK_LOCALE, { type: "conjunction" }).format(
    names,
  );

/** The persisted shape of one schedule's cadence. */
function cadenceOf(input: CadenceSpec): CadenceSpec {
  return {
    cadence: input.cadence,
    sendAtMinute: input.sendAtMinute,
    dayOfWeek: input.dayOfWeek,
    dayOfMonth: input.dayOfMonth,
  };
}

export async function createReportSchedule(
  input: ScheduleInput,
  actor: ReportActor,
  now: Date = new Date(),
): Promise<ScheduleWithRecipients> {
  await assertWritable(input, actor);
  const signature = scheduleSignature(input);
  const existing = await findScheduleBySignature(actor.organizationId, signature);
  if (existing) {
    // The documented behaviour AC7 asks for. Naming the existing schedule is
    // the part that matters: "already exists" alone leaves the operator
    // hunting through a list for something they cannot describe. By its name,
    // and by its id in `details` for a link to it (#358).
    throw new ConflictError({
      messageKey: "report_schedule.duplicate",
      params: { schedule: existing.name },
      details: { schedule: { id: existing.id, name: existing.name } },
    });
  }
  // The firing boundary follows the same calendar chain the run itself will
  // resolve (the schedule's own override, else the instance calendar), so the
  // stated next-run and the delivered labels cannot disagree (T62.2, AC 5).
  const period = await resolvedReportPeriodOptions(input.calendar);
  return insertSchedule({
    organization: { connect: { id: actor.organizationId } },
    createdBy: { connect: { id: actor.id } },
    name: input.name,
    reportKey: input.reportKey,
    filters: input.filters as Prisma.InputJsonValue,
    granularity: input.granularity,
    calendar: input.calendar,
    rangeDays: input.rangeDays,
    cadence: input.cadence,
    sendAtMinute: input.sendAtMinute,
    dayOfWeek: input.dayOfWeek,
    dayOfMonth: input.dayOfMonth,
    format: input.format,
    anomalyRule: anomalyRuleForWrite(input.anomalyRule),
    signature,
    nextRunAt: nextRunAfter(cadenceOf(input), now, period),
    recipients: { create: input.recipientIds.map((userId) => ({ userId })) },
  });
}

/**
 * Write a schedule whole, but for its anomaly rule: left out, the stored one
 * stays, and null removes it. An alert that goes must have been taken away by
 * somebody, not by a client that never knew it was there.
 */
export async function updateReportSchedule(
  id: string,
  given: Omit<ScheduleInput, "anomalyRule"> & { anomalyRule?: AnomalyRule | null },
  actor: ReportActor,
  now: Date = new Date(),
): Promise<ScheduleWithRecipients> {
  const current = await requireOwnSchedule(id, actor);
  const input: ScheduleInput = {
    ...given,
    anomalyRule:
      given.anomalyRule === undefined
        ? (current.anomalyRule as unknown as AnomalyRule | null)
        : given.anomalyRule,
  };
  await assertWritable(input, actor);
  const signature = scheduleSignature(input);
  const clash = await findScheduleBySignature(actor.organizationId, signature);
  if (clash && clash.id !== current.id) {
    throw new ConflictError({
      messageKey: "report_schedule.duplicate",
      params: { schedule: clash.name },
      details: { schedule: { id: clash.id, name: clash.name } },
    });
  }
  const period = await resolvedReportPeriodOptions(input.calendar);
  return writeSchedule(id, {
    name: input.name,
    reportKey: input.reportKey,
    filters: input.filters as Prisma.InputJsonValue,
    granularity: input.granularity,
    calendar: input.calendar,
    rangeDays: input.rangeDays,
    cadence: input.cadence,
    sendAtMinute: input.sendAtMinute,
    dayOfWeek: input.dayOfWeek,
    dayOfMonth: input.dayOfMonth,
    format: input.format,
    anomalyRule: anomalyRuleForWrite(input.anomalyRule),
    signature,
    // Re-armed from NOW rather than kept: an operator who moved the send time
    // means the new time, and a stale `nextRunAt` would deliver once more at
    // the old one first.
    nextRunAt: nextRunAfter(cadenceOf(input), now, period),
    recipients: { deleteMany: {}, create: input.recipientIds.map((userId) => ({ userId })) },
  });
}

/** Switch a schedule on or off by hand, without losing its history. */
export async function setScheduleEnabled(
  id: string,
  enabled: boolean,
  actor: ReportActor,
  now: Date = new Date(),
): Promise<ScheduleWithRecipients> {
  // Switching OFF is one of the three row-only operations (#737). Switching ON
  // is not: it re-arms `nextRunAt`, and arming a schedule for a report that
  // does not exist would queue a run that cannot execute — a worse state than
  // the dangling row, because it looks live.
  const schedule = await requireOwnSchedule(id, actor, enabled ? "refuse" : "creator");
  if (enabled) {
    // Asked now, as the firing asks: on, and off again at its first moment, is
    // an answer nobody would read as "it will not run" (#349).
    const { permission } = requireReport(schedule.reportKey);
    const held = await permissionsInOrganization(schedule.createdById, schedule.organizationId);
    if (!holdsReportPermission(held, permission)) {
      throw new ConflictError({
        messageKey: "report_schedule.creator_lacks_right",
        params: { permission },
      });
    }
  }
  const period = await resolvedReportPeriodOptions(schedule.calendar);
  return writeSchedule(id, {
    isEnabled: enabled,
    disabledAt: enabled ? null : now,
    disabledReason: enabled ? null : scheduleReason("transfer.schedule.reason.switched_off"),
    ...(enabled ? { nextRunAt: nextRunAfter(cadenceOf(schedule), now, period) } : {}),
  });
}

export async function deleteReportSchedule(id: string, actor: ReportActor): Promise<void> {
  await requireOwnSchedule(id, actor, "creator");
  await removeSchedule(id);
}

/** Whether this caller reads a report over every organisation, by its own permission. */
function reachesEveryOrganization(actor: ReportActor, def: ReportDefinition): boolean {
  return orgScopeFor(actor.grants, def.permission) === "all_orgs";
}

/**
 * One schedule this actor may see, or a 404.
 *
 * Not-found rather than forbidden for another organisation's schedule they may
 * not read: an operator must not learn that a schedule id exists by being
 * refused it.
 */
export async function requireOwnSchedule(
  id: string,
  actor: ReportActor,
  /**
   * What to do when the schedule's report is not in the registry (#737).
   *
   * `"refuse"` is the default and the old behaviour: a 404, because the
   * permission that would authorise the caller is declared BY the report and
   * cannot be evaluated without it.
   *
   * `"creator"` is for the three operations that need only the schedule row —
   * reading it, switching it off, deleting it. A report leaves the registry
   * for ordinary reasons: renamed, retired, moved behind a feature flag, or
   * absent for a few minutes while a deployment rolls. Its schedules outlive
   * it, and with `"refuse"` everywhere there was no way to remove them from
   * the panel at all — the only remedy was a database write.
   *
   * The fallback is the CREATOR, not "anyone in the organisation". The schedule
   * is the creator's own object and the report is what they scheduled; losing
   * the second must not lock them out of the first. Dropping the gate entirely
   * would have been the wider reading of the same fix, and it would let any
   * authenticated administrator read and delete a row whose name, cadence and
   * audience they had no claim to — the route carries only
   * `authenticateAdmin`, so this function IS the authorisation.
   */
  whenUnregistered: "refuse" | "creator" = "refuse",
  /**
   * A report's reach over every organisation is for READING, as the list reads
   * it (#356): what the list shows opens, with its runs. Changing, switching and
   * deleting stay inside the acting organisation, and are 403 for a schedule the
   * caller may read (404 for any other).
   */
  act: "read" | "write" = "write",
): Promise<ScheduleWithRecipients> {
  const schedule = await findScheduleById(id);
  if (!schedule) throw new NotFoundError({ messageKey: "report_schedule.not_found" });
  const def = getReport(schedule.reportKey);
  if (schedule.organizationId !== actor.organizationId) {
    if (!def || !reachesEveryOrganization(actor, def)) {
      throw new NotFoundError({ messageKey: "report_schedule.not_found" });
    }
    // They read it in the list, so "it does not exist" would be false: it is
    // changed by acting in its organisation (#79).
    if (act === "write") {
      throw new ForbiddenError({ messageKey: "report_schedule.of_another_organization" });
    }
  }
  if (!def) {
    if (whenUnregistered === "creator" && schedule.createdById === actor.id) return schedule;
    throw new NotFoundError({ messageKey: "report_schedule.not_found" });
  }
  // A schedule for a report this caller may not run is one they may not read
  // either: its filters and its audience describe an aggregate they have no
  // access to.
  if (!holdsReportPermission(actor.grants, def.permission)) {
    throw new NotFoundError({ messageKey: "report_schedule.not_found" });
  }
  return schedule;
}

/** The schedules this actor may see — their organisation's, for reports they may run. */
export async function listSchedulesFor(actor: ReportActor): Promise<ScheduleWithRecipients[]> {
  const runnable = reportsForGrants(allReports(), actor.grants);
  const keys = new Map(runnable.map((def) => [def.key, reachesEveryOrganization(actor, def)]));
  // The organisation reach is the WIDEST any runnable report gives this caller,
  // resolved through the shared `orgScopeFor` rather than by reading grant
  // strings here — a second implementation of "does this grant cross
  // organisations" is how the schedule list and the report itself come to
  // disagree. The per-report filter below is what keeps the two apart: a
  // caller reaching every organisation for revenue but only their own for
  // stock sees the revenue schedules of all and no stock schedule that is not
  // theirs: another organisation's row needs its OWN report's reach (#356).
  const orgScope: OrgScope = [...keys.values()].some(Boolean) ? "all_orgs" : "own_org";
  const rows = await listSchedules(orgScope, actor.organizationId);
  // …plus this caller's OWN schedules whose report has left the registry
  // (#737). Without them the fix is unreachable: the row can be deleted only
  // by somebody who already knows its id, and the panel is where somebody
  // would go to find it. The gate is the same one `requireOwnSchedule` uses
  // for those rows — the creator, and nobody else, because no permission can
  // be evaluated for a report that is not there.
  return rows.filter((row) =>
    row.organizationId === actor.organizationId
      ? keys.has(row.reportKey) ||
        (getReport(row.reportKey) === undefined && row.createdById === actor.id)
      : keys.get(row.reportKey) === true,
  );
}

export async function listScheduleRuns(id: string, actor: ReportActor) {
  await requireOwnSchedule(id, actor, "refuse", "read");
  return listRuns(id, RUN_HISTORY_LIMIT);
}

/** The status of a firing that did not fully deliver → the key a client translates it by. */
const RUN_ERROR_KEYS: Readonly<Record<string, string>> = {
  FAILED: "report_schedule.run_failed",
  PARTIAL: "report_schedule.run_partial",
  SKIPPED: "report_schedule.run_skipped",
};

export interface ScheduleLastRun {
  status: string;
  /** When it finished (when it was due, if the row never recorded a finish). */
  finishedAt: string;
  /** A translatable key for an outcome that was not a clean delivery; null when it was. */
  errorKey: string | null;
  /** What happened, in the operator-facing words the run recorded. */
  reason: string | null;
  delivered: number;
  refused: number;
}

/**
 * How each schedule's most recent finished firing went (#134), so an operator
 * can tell from the list whether reports are being sent. Read from the run
 * rows that already exist: nothing is stored twice, and a run that was SKIPPED
 * (which leaves `lastRunAt` alone) is still visible.
 */
export async function lastRunsFor(scheduleIds: string[]): Promise<Map<string, ScheduleLastRun>> {
  const rows = await latestFinishedRuns(scheduleIds);
  return new Map(
    rows.map((run) => [
      run.scheduleId,
      {
        status: run.status,
        finishedAt: (run.finishedAt ?? run.dueAt).toISOString(),
        errorKey: RUN_ERROR_KEYS[run.status] ?? null,
        reason: run.reason,
        delivered: run.delivered,
        refused: run.refused,
      },
    ]),
  );
}

export interface ScheduleSweepReport {
  claimed: number;
  enqueued: number;
}

/**
 * One pass over every enabled schedule that has come due.
 *
 * Bounded, because the first run after a deployment sees every schedule whose
 * time passed while the worker was down — M41's send-storm reasoning applied to
 * a surface where each firing builds a FILE per recipient. The read is ordered
 * oldest-first so a bounded sweep always takes the most overdue and a backlog
 * drains rather than leaving one behind for ever.
 *
 * The claim is what makes a second sweep over the same backlog a no-op.
 */
export async function scanDueReportSchedules(
  now: Date,
  enqueue: (runId: string) => Promise<void>,
): Promise<ScheduleSweepReport> {
  const report: ScheduleSweepReport = { claimed: 0, enqueued: 0 };
  for (const schedule of await listDueSchedules(now, SWEEP_LIMIT)) {
    // The DUE instant, not `now`: two workers sweeping a second apart must
    // claim the same key, and the history should say when the run was owed
    // rather than when a sweep happened to notice.
    const claimed = await claimRun(schedule.id, schedule.nextRunAt);
    if (!claimed) continue;
    report.claimed += 1;
    // Advanced immediately, so a firing that takes minutes to build its files
    // cannot be claimed a second time by the next sweep.
    const period = await resolvedReportPeriodOptions(schedule.calendar);
    await writeSchedule(schedule.id, {
      nextRunAt: nextRunAfter(cadenceOf(schedule), schedule.nextRunAt, period),
    });
    await enqueue(claimed.id);
    report.enqueued += 1;
  }
  return report;
}

type PanelAddress = Parameters<typeof adminAppBase>[0];

/**
 * Where the mail sends a recipient for their file (#349): the panel, which signs
 * them in, or refreshes a session, and then fetches the file by its token. The
 * API answers a browser with no live session with a JSON 401 and nothing else.
 * Without `ADMIN_APP_URL` nothing says where the panel is, so the link is the
 * API's own, as it was.
 */
export function collectLink(token: string, config: PanelAddress): string {
  return config.ADMIN_APP_URL?.trim()
    ? `${adminAppBase(config)}/data/exports/download/${token}`
    : `${config.PUBLIC_APP_URL}/admin/exports/download/${token}`;
}

/** What one firing did, for the run row and for the tests. */
export interface FireResult {
  status: "SENT" | "PARTIAL" | "SKIPPED" | "FAILED";
  delivered: number;
  refused: number;
  reason?: string;
}

/**
 * Deliver one claimed firing.
 *
 * Everything that could have changed since the schedule was written is
 * re-checked HERE. That is what makes this safe rather than merely correct on
 * the day it was set up.
 */
export async function fireReportSchedule(
  runId: string,
  now: Date = new Date(),
  config: PanelAddress = {
    ADMIN_APP_URL: process.env.ADMIN_APP_URL,
    PUBLIC_APP_URL: process.env.PUBLIC_APP_URL ?? "",
  },
): Promise<FireResult> {
  const run = await findRunById(runId);
  if (!run || run.status !== "PENDING") return { status: "SKIPPED", delivered: 0, refused: 0 };
  await updateRun(runId, { startedAt: now });

  const schedule = await findScheduleById(run.scheduleId);
  if (!schedule)
    return finish(runId, now, {
      status: "SKIPPED",
      delivered: 0,
      refused: 0,
      reason: scheduleReason("transfer.schedule.reason.deleted"),
    });
  // Switched off between the sweep and the send: an already-queued firing
  // becomes a no-op rather than the last delivery of a schedule somebody
  // stopped.
  if (!schedule.isEnabled) {
    return finish(runId, now, {
      status: "SKIPPED",
      delivered: 0,
      refused: 0,
      reason: scheduleReason("transfer.schedule.reason.was_off"),
    });
  }

  // 🔴 A LOOKUP, not `requireReport` (M59 T59.3 AC 6). A report can leave the
  // registry — renamed, retired, moved behind a feature flag — and the
  // schedules pointing at it outlive it. `requireReport` throws, which killed
  // the firing and left the run row PENDING for ever: the sweep had already
  // advanced `nextRunAt`, so nothing retried it and nothing said why. One stale
  // schedule must not cost a run row, and it certainly must not fail the sweep
  // it was claimed by.
  //
  // The schedule is left ENABLED rather than disabled. A report absent because
  // a deployment is halfway through comes back, and a schedule somebody has to
  // recreate afterwards is a worse answer than one that skipped a firing.
  const def = getReport(schedule.reportKey);
  if (!def) {
    const reason = scheduleReason("transfer.schedule.reason.report_missing", {
      report: schedule.reportKey,
    });
    await updateRun(runId, {
      ...(schedule.anomalyRule ? { anomalyOutcome: "REPORT_GONE" satisfies AnomalyOutcome } : {}),
    });
    return finish(runId, now, { status: "SKIPPED", delivered: 0, refused: 0, reason });
  }

  // AC3 — the creator's authority, re-resolved. A schedule whose creator has
  // lost the report's permission is DISABLED and somebody is told, rather than
  // quietly continuing to deliver on their behalf.
  const creatorGrants = await permissionsInOrganization(
    schedule.createdById,
    schedule.organizationId,
  );
  if (!holdsReportPermission(creatorGrants, def.permission)) {
    const reason = scheduleReason("transfer.schedule.reason.creator_lost_right", {
      permission: def.permission,
    });
    await writeSchedule(schedule.id, {
      isEnabled: false,
      disabledAt: now,
      disabledReason: reason,
    });
    await safeNotify(
      "report_schedule.disabled",
      {
        scheduleName: schedule.name,
        reportLabel: def.label,
        reason,
        at: now.toISOString(),
      },
      () => noticeTo(schedule.organizationId, def.permission),
    );
    return finish(runId, now, { status: "SKIPPED", delivered: 0, refused: 0, reason });
  }

  const timeZone = await getReportTimeZone();
  const window = scheduledWindow(now, schedule.rangeDays ?? def.defaultRangeDays, timeZone);

  let delivered = 0;
  let refused = 0;
  const problems: string[] = [];

  for (const recipient of schedule.recipients) {
    // Each recipient's OWN grants, read now. A recipient demoted since the
    // schedule was written receives nothing rather than an aggregate they could
    // not run themselves.
    const grants = await permissionsInOrganization(recipient.userId, schedule.organizationId);
    if (!holdsReportPermission(grants, def.permission)) {
      refused += 1;
      problems.push(
        `${recipient.user.email ?? recipient.user.id} no longer holds ${def.permission}`,
      );
      continue;
    }
    try {
      const actor = { id: recipient.userId, organizationId: schedule.organizationId, grants };
      const job = await requestReportExport(
        {
          key: schedule.reportKey,
          from: window.from,
          to: window.to,
          ...(schedule.granularity ? { granularity: schedule.granularity as Granularity } : {}),
          ...(schedule.calendar ? { calendar: schedule.calendar as ReportCalendar } : {}),
          filters: schedule.filters as Record<string, unknown>,
          format: schedule.format.toLowerCase() as "csv" | "xlsx",
          // The columns that disclose nobody, for every recipient (F-256). A
          // schedule does not choose columns: it would then be a stored request
          // for a personal disclosure with a reason typed once, months ago, by
          // somebody else. "What this recipient may see" was refused outright
          // for a recipient holding the personal right, for want of that reason.
          columns: impersonalColumnKeys(def),
          reason: null,
          requestedIp: null,
        },
        actor,
        now,
        // Built on the next line, by this firing, which is also the one that
        // receives the collection link; a worker that won the claim would keep
        // it (F-248).
        { enqueue: false },
      );
      const built = await runReportExport(job.id, actor, undefined, now);
      if (built.status !== "READY" || !built.token) {
        refused += 1;
        problems.push(
          `the export for ${recipient.user.email ?? recipient.user.id} ended ${built.status}`,
        );
        continue;
      }
      // AC6 — the delivery LINKS an M42 export. Nothing is rendered here and
      // no figure travels in the message: the link is the file, collected
      // through the same requester-bound token every other export uses.
      await safeNotify(
        "report_schedule.delivered",
        {
          scheduleName: schedule.name,
          reportLabel: def.label,
          from: window.from,
          to: window.to,
          rowCount: String(built.rowCount),
          downloadUrl: collectLink(built.token, config),
        },
        {
          admin: contactAddressOf(recipient.user),
          // One message per (run, recipient), so a redelivered job cannot send
          // a second copy even if the run row's status write lost a race.
          dedupeKey: `report-schedule:${runId}:${recipient.userId}`,
          ...(recipient.user.locale ? { locale: recipient.user.locale } : {}),
        },
      );
      delivered += 1;
    } catch (err) {
      refused += 1;
      problems.push(
        `${recipient.user.email ?? recipient.user.id}: ${err instanceof Error ? err.message : "unknown error"}`,
      );
    }
  }

  // The anomaly rule, evaluated on the SAME firing rather than on a sweep of its
  // own (AC 8). A second scheduler would be a milestone failure and it would
  // also be a second opinion about which window "this period" means.
  const anomalyOutcome = await evaluateAndAlert({
    schedule,
    def,
    runId,
    window,
    creatorGrants,
    now,
  });

  const status = delivered === 0 ? "FAILED" : refused > 0 ? "PARTIAL" : "SENT";
  // AC5 — a failed firing is REPORTED and the schedule keeps its cadence. The
  // next `nextRunAt` was already written by the sweep, so nothing here can
  // stop it; what a failure costs is one delivery and an ops notice.
  if (status !== "SENT") {
    await safeNotify("report_schedule.failed", {
      scheduleName: schedule.name,
      reportLabel: def.label,
      delivered: String(delivered),
      refused: String(refused),
      detail: problems.join("; "),
      at: now.toISOString(),
    });
  }
  await writeSchedule(schedule.id, { lastRunAt: now });
  if (anomalyOutcome) await updateRun(runId, { anomalyOutcome });
  return finish(runId, now, {
    status,
    delivered,
    refused,
    ...(problems.length > 0 ? { reason: problems.join("; ") } : {}),
  });
}

/**
 * Evaluate this schedule's anomaly rule and, if it has just left its band, tell
 * the people entitled to hear (M59 T59.3).
 *
 * Returns the outcome to record on the run, or null when the schedule declares
 * no rule at all — which is the ORDINARY case and deliberately records nothing.
 * A null outcome and a recorded `INSIDE_BAND` are different facts: one says
 * nobody asked, the other says the rule ran and the figure was fine, and a
 * column that conflated them would make the quiet cases indistinguishable
 * exactly where that distinction matters most.
 *
 * Nothing here can fail the firing. A schedule whose file went out and whose
 * band could not be evaluated has still delivered what it was asked for.
 */
async function evaluateAndAlert(opts: {
  schedule: ScheduleWithRecipients;
  def: ReportDefinition;
  runId: string;
  window: { from: string; to: string };
  creatorGrants: readonly string[];
  now: Date;
}): Promise<AnomalyOutcome | null> {
  const { schedule, def, runId, now } = opts;
  if (!schedule.anomalyRule) return null;

  let rule: AnomalyRule | null;
  try {
    // Re-validated at RUN time as well as at write time — the discipline
    // `filters` carries, and the sharper case: a rule whose report has stopped
    // declaring its metric does not fail, it silently never alerts.
    rule = validateAnomalyRule(def, schedule.anomalyRule);
  } catch {
    return "METRIC_MISSING";
  }
  if (!rule) return null;

  const period = await resolvedReportPeriodOptions(schedule.calendar);
  const bounds = windowBounds(opts.window.from, opts.window.to, period.timeZone);
  const previousOutcome = await previousAnomalyOutcome(schedule.id, runId);

  let evaluation;
  try {
    evaluation = await evaluateAnomaly({
      def,
      rule,
      window: { fromDay: opts.window.from, toDay: opts.window.to, ...bounds },
      period,
      ...(schedule.granularity ? { granularity: schedule.granularity } : {}),
      filters: schedule.filters as Record<string, unknown>,
      // The CREATOR, whose continued authority is what keeps this schedule
      // alive and has already been re-checked above. Who is TOLD is a separate
      // question, answered per recipient below.
      actor: {
        id: schedule.createdById,
        organizationId: schedule.organizationId,
        grants: [...opts.creatorGrants],
      },
      previousOutcome,
      now,
    });
  } catch (err) {
    logger.error({ err, scheduleId: schedule.id }, "anomaly evaluation failed");
    return "METRIC_MISSING";
  }

  if (evaluation.outcome !== "ALERTED" && evaluation.outcome !== "RECOVERED") {
    return evaluation.outcome;
  }
  // The alert promises "you will hear next when it comes back inside": the
  // recovery is sent, once, to the same audience the alert reached (F-573).
  const recovered = evaluation.outcome === "RECOVERED";

  const band =
    evaluation.direction === "below"
      ? `${rule.band.belowPercent}% below`
      : `${rule.band.abovePercent}% above`;
  for (const recipient of schedule.recipients) {
    // 🔒 AC 7. An alert carries a FIGURE, and a figure is the report in
    // miniature — so it goes only to somebody who could have run the report
    // that produced it. Re-resolved here rather than inherited from the
    // delivery loop above: a recipient refused their file must not be handed
    // the number in a subject line instead.
    const grants = await permissionsInOrganization(recipient.userId, schedule.organizationId);
    if (!holdsReportPermission(grants, def.permission)) continue;
    // 🔒 F-082: and only a figure their own run would reach. Their file, built
    // with their own grants, still went out above; the creator's total does not.
    const creatorActor = {
      id: schedule.createdById,
      organizationId: schedule.organizationId,
      grants: [...opts.creatorGrants],
    };
    const recipientActor = {
      id: recipient.userId,
      organizationId: schedule.organizationId,
      grants,
    };
    if (!reachesCreatorsFigure(def, creatorActor, recipientActor)) continue;
    const figures = {
      scheduleName: schedule.name,
      reportLabel: def.label,
      metric: rule.metric,
      current: String(evaluation.current ?? ""),
      baseline: String(evaluation.baseline ?? ""),
      percent: String(evaluation.percent ?? ""),
      comparison: rule.comparison,
      from: opts.window.from,
      to: opts.window.to,
      at: now.toISOString(),
    };
    await safeNotify(
      recovered ? "report_schedule.recovered" : "report_schedule.anomaly",
      recovered ? figures : { ...figures, direction: evaluation.direction ?? "", band },
      {
        admin: contactAddressOf(recipient.user),
        // One per (run, recipient): a redelivered job must not alert twice, and
        // the run is the unit an alert belongs to.
        dedupeKey: `${recovered ? "report-recovered" : "report-anomaly"}:${runId}:${recipient.userId}`,
        ...(recipient.user.locale ? { locale: recipient.user.locale } : {}),
      },
    );
  }
  return evaluation.outcome;
}

/**
 * Whether a recipient's run of this report reaches at least as far as the
 * creator's (F-082): every row the creator's figure counted, in every
 * organisation it counted them in. The alert is evaluated once, as the
 * creator, so it is the creator's figure; somebody whose own run is narrower
 * (an `:own` grant, or one organisation where the creator spans all of them)
 * would be told a total they could not produce. A recipient whose grants give
 * no reach at all is refused by the narrowing itself.
 */
function reachesCreatorsFigure(
  def: ReportDefinition,
  creator: ReportActor,
  recipient: ReportActor,
): boolean {
  let theirs;
  let mine;
  try {
    theirs = resolveScope(def, creator);
    mine = resolveScope(def, recipient);
  } catch {
    return false;
  }
  if (!theirs || !mine) return theirs === mine; // an unscoped report narrows nobody
  const rows =
    theirs.scope === "all"
      ? mine.scope === "all"
      : mine.scope === "all" || recipient.id === creator.id;
  const organisations = theirs.orgScope !== "all_orgs" || mine.orgScope === "all_orgs";
  return rows && organisations;
}

/** Write the outcome onto the run row and hand it back. */
async function finish(runId: string, now: Date, result: FireResult): Promise<FireResult> {
  await updateRun(runId, {
    status: result.status,
    delivered: result.delivered,
    refused: result.refused,
    reason: result.reason ?? null,
    finishedAt: now,
  });
  return result;
}

/**
 * Notify, and never let the notice fail the delivery.
 *
 * A schedule that stopped because its "your report is ready" email could not be
 * composed would be the most confusing failure this feature could have.
 */
async function safeNotify(
  eventKey: string,
  context: Record<string, string>,
  /** The options, or how to find them: a failure to is logged, and never fails the firing. */
  options?: Parameters<typeof notify>[2] | (() => ReturnType<typeof noticeTo>),
): Promise<void> {
  try {
    await notify(eventKey, context, typeof options === "function" ? await options() : options);
  } catch (err) {
    logger.error({ err, eventKey }, "report schedule notification failed");
  }
}
