import { createHash } from "node:crypto";
import { logger } from "../../lib/logger.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import type { MediaStorage } from "../../lib/storage/media-storage.js";
import {
  claimExportRun,
  releaseExportRun,
  countConsecutiveFailures,
  createExportSchedule,
  deleteExportSchedule,
  findExportRunById,
  findExportScheduleById,
  findExportScheduleBySignature,
  listDueExportSchedules,
  listExportRuns,
  listExportSchedules,
  updateExportRun,
  updateExportSchedule,
  type ScheduleWithDestination,
} from "../../repositories/export/export-schedule.repository.js";
import { findTransferJobById } from "../../repositories/transfer/transfer-job.repository.js";
import { BadRequestError, ConflictError } from "../../utils/app-error.js";
import { noticeTo, permissionsInOrganization } from "../organization/organization-grants.js";
import { isFeatureEnabled } from "../features/feature-flags.service.js";
import { notify } from "../notifications/notify.js";
import { resolvedReportPeriodOptions } from "../settings/report-settings.js";
import { nextRunAfter, type CadenceSpec } from "../reports/schedule-cadence.js";
import { scheduleReason } from "./schedule-reason.js";
import { getExportDestination, resolveDestinationForDelivery } from "./destination.service.js";
import { getDestinationDriver } from "./destinations/registry.js";
import { deliveryKey } from "./destinations/types.js";
import {
  assertMayExport,
  resolveExportColumns,
  resolveExportReason,
  resolveExportScope,
} from "./gate.js";
import { recordCollection, requestExport, requireExporter, runExport } from "./export.service.js";
import { resolveExportFilters } from "./filters.js";
import { getExporter, mayExportPersonal } from "./registry.js";
import {
  requireOwnExportSchedule,
  requireOwnExportScheduleToWrite,
  scheduleOrgScope,
  type ScheduleActor,
} from "./schedule-access.js";
import { resolvePresetColumns } from "./presets.js";
import type { ExportFormat } from "./types.js";
import type { ExportActor } from "./gate.js";
import type { ExporterDefinition } from "./types.js";
import type {
  ExportScheduleCadence,
  Prisma,
  TransferFormat,
} from "../../generated/prisma/client.js";

/**
 * Scheduled exports to an external destination (M57 T57.10, #370).
 *
 * ## There is no second scheduler, and no second export path
 *
 * Two reuses carry this whole task.
 *
 * The CLOCK is M41's: a repeatable `scan` on `notificationReminderQueue` finds
 * what has come due, claims each firing by inserting against a unique key, and
 * enqueues one job per claim. M43's report schedules already ride it, and this
 * is the sixth feature on that tick rather than the second scheduler to watch.
 * **No new queue is registered**, which is why `queue-mocks.ts` needs no
 * entries and `queue-names.ts` and `worker.ts` are untouched.
 *
 * The EXPORT is `export.service.ts`'s: a firing calls `requestExport` and
 * `runExport`, the same two functions the manual endpoint calls, gated by the
 * same `gate.ts`. AC8 asks for that in as many words, and the reason is the one
 * D42.4 keeps making — a second path is a second place for the personal-column
 * rule to be applied slightly differently.
 *
 * ## Nothing about permission is stored, and that is the control
 *
 * A schedule outlives the circumstances it was created in, and the failure is
 * silent: one set up by somebody with the run of the instance keeps delivering
 * the run of the instance after they move teams. So every firing re-resolves
 * the CREATOR's grants and refuses on two questions.
 *
 * - Lost the exporter's base permission → **disabled**, with the reason on the
 *   row and an admin told (AC2).
 * - Lost `<entity>.personal.export` while the schedule includes personal
 *   columns → **disabled too**, and deliberately NOT narrowed to the impersonal
 *   subset (AC3). An operator who believes the nightly file carries addresses
 *   and it silently does not will act on incomplete data, and nothing in the
 *   file says a column is missing. That is D42.4's refuse-rather-than-narrow
 *   split surviving the convenience of a schedule that keeps working.
 *
 * ## A network failure is not a permission failure
 *
 * An unreachable bucket is `FAILED` with a readable reason and the schedule
 * stays enabled — it retries on its own cadence (AC9). Disabling on a timeout
 * would let one bad night switch off an archive nobody notices for a month.
 * After several consecutive failures somebody is told, because a schedule that
 * fails quietly for ever is the same gap by a slower route.
 */

/** How many schedules one sweep claims. Bounded — each firing builds a FILE. */
const SWEEP_LIMIT = 25;

/** How many runs the history endpoint returns. */
export const EXPORT_RUN_HISTORY_LIMIT = 50;

/** Consecutive failures before somebody is told (AC9). */
const FAILURE_ALERT_AFTER = 3;

export const SCHEDULED_EXPORTS_FEATURE = "scheduled_exports";

export interface ExportScheduleInput {
  name: string;
  exporterKey: string;
  filters: Record<string, unknown>;
  /** A saved column set to resolve, or null. Resolved to keys and never stored. */
  presetId: string | null;
  columns: readonly string[] | null;
  format: ExportFormat;
  cadence: ExportScheduleCadence;
  sendAtMinute: number;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  destinationId: string;
  reason: string | null;
}

/**
 * A digest over everything that decides WHAT this delivers and WHERE.
 *
 * The NAME is not in it, on `scheduleSignature`'s reasoning: two schedules that
 * deliver exactly the same file to exactly the same bucket are duplicates
 * whatever they are called, and a duplicate reads as a bug in the sender to
 * whoever receives two identical files at two in the morning.
 *
 * The resolved COLUMN KEYS are in it rather than the preset id, because two
 * presets naming the same columns produce the same file.
 */
export function exportScheduleSignature(
  input: ExportScheduleInput,
  columnKeys: readonly string[] | null,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.exporterKey,
        Object.entries(input.filters).sort(([a], [b]) => a.localeCompare(b)),
        columnKeys ? [...columnKeys].sort() : null,
        input.format,
        input.cadence,
        input.sendAtMinute,
        input.dayOfWeek,
        input.dayOfMonth,
        input.destinationId,
      ]),
    )
    .digest("base64url");
}

const actorOf = (actor: ScheduleActor): ExportActor => ({
  id: actor.id,
  organizationId: actor.organizationId,
  grants: actor.grants,
});

function cadenceOf(row: {
  cadence: ExportScheduleCadence;
  sendAtMinute: number;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
}): CadenceSpec {
  return {
    cadence: row.cadence,
    sendAtMinute: row.sendAtMinute,
    dayOfWeek: row.dayOfWeek,
    dayOfMonth: row.dayOfMonth,
  };
}

/** The feature is off — said out loud rather than answered as "nothing due". */
async function assertScheduledExportsOn(): Promise<void> {
  if (!(await isFeatureEnabled(SCHEDULED_EXPORTS_FEATURE))) {
    throw new BadRequestError({ messageKey: "transfer.schedule.feature_off" });
  }
}

/**
 * Resolve what this schedule will actually take, under the ACTOR's authority.
 *
 * Run at write time and again at every firing, through the SAME gate the manual
 * export uses. What comes back is the resolved column key list and whether it
 * identifies people — decided by the gate rather than asserted by the caller,
 * which is what stops `includesPersonal` becoming a flag somebody sets.
 */
async function resolveScheduleColumns(
  input: Pick<ExportScheduleInput, "exporterKey" | "filters" | "presetId" | "columns">,
  actor: ScheduleActor,
): Promise<{ columnKeys: string[]; includesPersonal: boolean }> {
  const definition = requireExporter(input.exporterKey);
  const exportActor = actorOf(actor);
  assertMayExport(definition, exportActor);
  const scope = resolveExportScope(definition, exportActor);
  const filters = await resolveExportFilters({
    definition,
    filters: input.filters,
    savedViewId: null,
    actorId: actor.id,
    actorRoleIds: actor.roleIds,
    actorGrants: exportActor.grants,
  });
  const requested = await resolvePresetColumns({
    presetId: input.presetId,
    columns: input.columns,
    definition,
    actorId: actor.id,
  });
  const { columns, includesPersonal } = await resolveExportColumns(
    definition,
    exportActor,
    requested,
    mayExportPersonal(exportActor.grants, definition),
    filters,
    scope,
  );
  return { columnKeys: columns.map((column) => column.key), includesPersonal };
}

export async function createSchedule(
  input: ExportScheduleInput,
  actor: ScheduleActor,
  now: Date = new Date(),
): Promise<ScheduleWithDestination> {
  await assertScheduledExportsOn();
  const { columnKeys, includesPersonal } = await resolveScheduleColumns(input, actor);

  // The reason is required BEFORE anything is written, not recorded afterwards.
  // A standing disclosure with no stated purpose is what Art. 5(2) asks about,
  // and asking at firing time would be asking nobody. It is the manual export's
  // own gate, both ways (F-247): a reason on an impersonal set was saved here
  // and refused by that gate at every firing, so it is refused now instead.
  const reason = resolveExportReason(includesPersonal, input.reason);

  // The destination is resolved through the SAME permission-and-organisation
  // gate the destination surface uses, so a schedule cannot become a way to
  // reach a bucket its creator may not see. `getExportDestination` answers 404
  // rather than 403 for another organisation's id, and connecting by id without
  // this read would have accepted one (AC6).
  await getExportDestination(input.destinationId, {
    id: actor.id,
    organizationId: actor.organizationId,
    grants: [...actor.grants],
  });

  const signature = exportScheduleSignature(input, columnKeys);
  await assertNoTwin(actor.organizationId, signature);

  // An export schedule has no calendar of its own; its monthly boundary
  // follows the instance's resolved chain, the same one the report schedules
  // fire by — two monthly promises on one instance must mean one month
  // (T62.2).
  const period = await resolvedReportPeriodOptions();
  return createExportSchedule({
    organization: { connect: { id: actor.organizationId } },
    createdBy: { connect: { id: actor.id } },
    destination: { connect: { id: input.destinationId } },
    name: input.name,
    exporterKey: input.exporterKey,
    filters: input.filters as Prisma.InputJsonValue,
    columnKeys: columnKeys,
    format: input.format.toUpperCase() as TransferFormat,
    cadence: input.cadence,
    sendAtMinute: input.sendAtMinute,
    dayOfWeek: input.dayOfWeek,
    dayOfMonth: input.dayOfMonth,
    includesPersonal,
    reason,
    signature,
    nextRunAt: nextRunAfter(cadenceOf(input), now, period),
  });
}

export async function listSchedulesFor(actor: ScheduleActor): Promise<ScheduleWithDestination[]> {
  const rows = await listExportSchedules(scheduleOrgScope(actor), actor.organizationId);
  return rows.filter((row) => {
    // A schedule of an exporter this instance does not run is left out, as the
    // catalogue leaves the exporter out, rather than failing the whole list
    // (M72 T72.2); it returns when its module does.
    const definition = getExporter(row.exporterKey);
    if (!definition) return false;
    try {
      assertMayExport(definition, actorOf(actor));
      return true;
    } catch {
      return false;
    }
  });
}

/** A schedule's creator, with what they hold NOW in its organisation. */
async function creatorOf(schedule: ScheduleWithDestination): Promise<ScheduleActor> {
  return {
    id: schedule.createdById,
    organizationId: schedule.organizationId,
    grants: await permissionsInOrganization(schedule.createdById, schedule.organizationId),
    roleIds: [],
  };
}

/** What its creator no longer holds of what the schedule needs, or null when it may run. */
async function creatorLost(
  schedule: ScheduleWithDestination,
  definition: ExporterDefinition,
  creator?: ScheduleActor,
): Promise<{ permission: string; reason: string } | null> {
  const who = creator ?? (await creatorOf(schedule));
  const without = (permission: string) => ({
    permission,
    reason: scheduleReason("transfer.schedule.reason.creator_lost_right", { permission }),
  });
  try {
    assertMayExport(definition, actorOf(who));
  } catch {
    return without(definition.permission);
  }
  try {
    resolveExportScope(definition, actorOf(who));
  } catch {
    // The rows are the ones they could list: with that right gone, every firing would fail.
    return without(definition.scope.listPermission);
  }
  if (schedule.includesPersonal && !mayExportPersonal(who.grants, definition)) {
    // NOT narrowed to the impersonal subset. An operator who believes the
    // nightly file carries addresses and it silently does not will act on
    // incomplete data, and nothing in the file says a column is missing.
    return {
      permission: definition.personalColumnPermission ?? definition.permission,
      reason: scheduleReason("transfer.schedule.reason.creator_lost_personal_right"),
    };
  }
  return null;
}

export interface ExportScheduleChange {
  isEnabled?: boolean;
  destinationId?: string;
}

/**
 * Switch a schedule on or off, or point it at another destination (#349).
 *
 * Where it delivers is half of what a standing disclosure is, so moving it is
 * asked everything creating it was: the feature, the exporter with the same
 * columns (the personal ones too), and a destination this operator may see. What
 * it sends stays as it is; for that, it is deleted and made again.
 */
export async function changeSchedule(
  id: string,
  change: ExportScheduleChange,
  actor: ScheduleActor,
  now: Date = new Date(),
): Promise<ScheduleWithDestination> {
  const schedule = await requireOwnExportScheduleToWrite(id, actor);
  const { isEnabled: enabled, destinationId } = change;
  const moved =
    destinationId !== undefined && destinationId !== schedule.destinationId
      ? await destinationChange(schedule, destinationId, actor)
      : {};
  if (enabled) {
    await assertScheduledExportsOn();
    // Asked now, as the firing asks: on, and off again at its first moment, is
    // an answer nobody would read as "it will not run" (#349).
    const lost = await creatorLost(schedule, requireExporter(schedule.exporterKey));
    if (lost) {
      throw new ConflictError({
        messageKey: "transfer.schedule.creator_lacks_right",
        params: { permission: lost.permission },
      });
    }
  }
  if (enabled === undefined) return updateExportSchedule(id, moved);
  const period = await resolvedReportPeriodOptions();
  return updateExportSchedule(id, {
    ...moved,
    isEnabled: enabled,
    disabledAt: enabled ? null : now,
    disabledReason: enabled ? null : scheduleReason("transfer.schedule.reason.switched_off"),
    ...(enabled ? { nextRunAt: nextRunAfter(cadenceOf(schedule), now, period) } : {}),
  });
}

async function destinationChange(
  schedule: ScheduleWithDestination,
  destinationId: string,
  actor: ScheduleActor,
): Promise<Prisma.ExportScheduleUpdateInput> {
  await assertScheduledExportsOn();
  const columns = schedule.columnKeys as string[] | null;
  const filters = (schedule.filters ?? {}) as Record<string, unknown>;
  // Asked for the answer it refuses with: the stored columns stay the ones sent.
  await resolveScheduleColumns(
    { exporterKey: schedule.exporterKey, filters, presetId: null, columns },
    actor,
  );
  await getExportDestination(destinationId, {
    id: actor.id,
    organizationId: actor.organizationId,
    grants: [...actor.grants],
  });
  const signature = exportScheduleSignature(
    {
      name: schedule.name,
      exporterKey: schedule.exporterKey,
      filters,
      presetId: null,
      columns,
      format: schedule.format.toLowerCase() as ExportFormat,
      ...cadenceOf(schedule),
      dayOfWeek: schedule.dayOfWeek,
      dayOfMonth: schedule.dayOfMonth,
      destinationId,
      reason: schedule.reason,
    },
    columns,
  );
  await assertNoTwin(schedule.organizationId, signature);
  return { destination: { connect: { id: destinationId } }, signature };
}

/** Refused where a schedule already delivers this file to this place, naming it. */
async function assertNoTwin(organizationId: string, signature: string): Promise<void> {
  const existing = await findExportScheduleBySignature(organizationId, signature);
  if (!existing) return;
  // Naming the existing one is the part that matters: "already exists" alone
  // leaves an operator hunting through a list for something they cannot
  // describe. By its name, and by its id in `details` for a link to it (#358).
  throw new ConflictError({
    messageKey: "transfer.schedule.duplicate",
    params: { schedule: existing.name },
    details: { schedule: { id: existing.id, name: existing.name } },
  });
}

export async function deleteSchedule(id: string, actor: ScheduleActor): Promise<void> {
  await requireOwnExportScheduleToWrite(id, actor);
  await deleteExportSchedule(id);
}

export async function listScheduleRuns(id: string, actor: ScheduleActor) {
  await requireOwnExportSchedule(id, actor);
  return listExportRuns(id, EXPORT_RUN_HISTORY_LIMIT);
}

export interface ScheduleSweepReport {
  claimed: number;
  enqueued: number;
  /** Present when the sweep did nothing on purpose — AC11's visible reason. */
  skipped?: string;
}

/**
 * One pass over every enabled schedule that has come due.
 *
 * The claim is what makes a second sweep over the same backlog a no-op, and
 * `nextRunAt` is advanced immediately so a firing that takes minutes to build
 * and upload cannot be claimed again by the next tick.
 */
export async function scanDueExportSchedules(
  now: Date,
  enqueue: (runId: string) => Promise<void>,
): Promise<ScheduleSweepReport> {
  if (!(await isFeatureEnabled(SCHEDULED_EXPORTS_FEATURE))) {
    // Not silence. A kill switch whose effect is indistinguishable from "there
    // was nothing due" is one nobody can tell is on.
    return { claimed: 0, enqueued: 0, skipped: "the scheduled_exports feature is off" };
  }

  const report: ScheduleSweepReport = { claimed: 0, enqueued: 0 };
  const period = await resolvedReportPeriodOptions();
  for (const schedule of await listDueExportSchedules(now, SWEEP_LIMIT)) {
    // The DUE instant, not `now`: two workers sweeping a second apart must
    // claim the same key, and the history should say when the run was owed.
    const claimed = await claimExportRun(schedule.id, schedule.nextRunAt);
    if (!claimed) continue;
    report.claimed += 1;
    await updateExportSchedule(schedule.id, {
      nextRunAt: nextRunAfter(cadenceOf(schedule), schedule.nextRunAt, period),
    });
    try {
      await enqueue(claimed.id);
    } catch (err) {
      // The claim and the advanced `nextRunAt` are already written, and with no
      // job behind them the run would sit PENDING for ever and the schedule
      // would skip this firing. Put both back so the next sweep tries again
      // (F-565), and go on to the schedules that are still due.
      await releaseExportRun(claimed.id, schedule.id, schedule.nextRunAt);
      report.claimed -= 1;
      logger.error({ err, scheduleId: schedule.id }, "export schedule enqueue failed; released");
      continue;
    }
    report.enqueued += 1;
  }
  return report;
}

export interface FireResult {
  status: "DELIVERED" | "SKIPPED" | "FAILED";
  bytes?: number;
  objectKey?: string;
  reason?: string;
}

async function finish(runId: string, now: Date, result: FireResult): Promise<FireResult> {
  await updateExportRun(runId, {
    status: result.status,
    finishedAt: now,
    ...(result.reason === undefined ? {} : { reason: result.reason }),
    ...(result.bytes === undefined ? {} : { bytes: result.bytes }),
    ...(result.objectKey === undefined ? {} : { objectKey: result.objectKey }),
  });
  return result;
}

async function disable(
  schedule: ScheduleWithDestination,
  reason: string,
  now: Date,
  /** What setting it up again takes, so those who hold it are told. */
  permission: string,
): Promise<void> {
  await updateExportSchedule(schedule.id, {
    isEnabled: false,
    disabledAt: now,
    disabledReason: reason,
  });
  await safeNotify(
    "export_schedule.disabled",
    {
      scheduleName: schedule.name,
      exporterKey: schedule.exporterKey,
      destination: schedule.destination.label,
      reason,
      at: now.toISOString(),
    },
    () => noticeTo(schedule.organizationId, permission),
  );
}

/**
 * Deliver one claimed firing.
 *
 * Everything that could have changed since the schedule was written is
 * re-checked HERE, which is what makes this safe rather than merely correct on
 * the day it was set up.
 */
export async function fireExportSchedule(
  runId: string,
  now: Date = new Date(),
  /** A test's fake; otherwise the location the built job recorded (#158). */
  storage?: MediaStorage,
): Promise<FireResult> {
  const run = await findExportRunById(runId);
  if (!run || run.status !== "PENDING") return { status: "SKIPPED" };
  await updateExportRun(runId, { startedAt: now });

  const schedule = await findExportScheduleById(run.scheduleId);
  if (!schedule) {
    return finish(runId, now, {
      status: "SKIPPED",
      reason: scheduleReason("transfer.schedule.reason.deleted"),
    });
  }
  if (!schedule.isEnabled) {
    return finish(runId, now, {
      status: "SKIPPED",
      reason: scheduleReason("transfer.schedule.reason.was_off"),
    });
  }
  if (!(await isFeatureEnabled(SCHEDULED_EXPORTS_FEATURE))) {
    return finish(runId, now, {
      status: "SKIPPED",
      reason: scheduleReason("transfer.schedule.reason.feature_off"),
    });
  }

  // An exporter this instance does not run: its module is not enabled, or the
  // exporter was removed (M72 T72.2 AC4). Skipped, with the reason on the run,
  // rather than failing on every firing; the schedule is left enabled, so it
  // resumes when the module does.
  const definition = getExporter(schedule.exporterKey);
  if (!definition) {
    return finish(runId, now, {
      status: "SKIPPED",
      reason: scheduleReason("transfer.schedule.reason.exporter_missing", {
        exporter: schedule.exporterKey,
      }),
    });
  }

  // AC2 / AC3 — the creator's authority in the schedule's organisation, re-resolved. Both refusals DISABLE
  // rather than narrow, and both say why on the row.
  const creator = await creatorOf(schedule);
  const lost = await creatorLost(schedule, definition, creator);
  if (lost) {
    await disable(schedule, lost.reason, now, definition.permission);
    return finish(runId, now, { status: "SKIPPED", reason: lost.reason });
  }

  try {
    const job = await requestExport(
      {
        definitionKey: schedule.exporterKey,
        format: schedule.format.toLowerCase() as ExportFormat,
        columns: (schedule.columnKeys as string[] | null) ?? null,
        filters: (schedule.filters as Record<string, unknown>) ?? {},
        savedViewId: null,
        requesterRoleIds: [],
        presetId: null,
        // A row saved before F-247 may carry a reason on an impersonal set,
        // which the gate refuses; only a personal export has one to give.
        reason: schedule.includesPersonal ? schedule.reason : null,
        requestedIp: null,
      },
      actorOf(creator),
      // Built on the next line, by this firing; queued as well, a worker could
      // claim it first and this run would find no file (F-248).
      { enqueue: false },
    );
    await runExport(job.id, actorOf(creator), storage, now);

    const built = await findTransferJobById(job.id);
    if (!built?.objectKey) {
      throw new Error(built?.errorDetail ?? "the export produced no file");
    }

    const destination = await resolveDestinationForDelivery(schedule.destinationId);
    const key = deliveryKey({
      pathPrefix: destination.pathPrefix,
      scheduleName: schedule.name,
      runId,
      dueAt: run.dueAt,
      extension: schedule.format.toLowerCase(),
    });
    await recordCollection(built, creator.id);
    const object = await (storage ?? storageForTarget(built.storageTarget)).getObject(
      built.objectKey,
    );
    const result = await getDestinationDriver(destination.kind).deliver(destination, {
      key,
      body: object.body,
      contentType: "application/octet-stream",
      ...(object.contentLength === undefined ? {} : { contentLength: object.contentLength }),
    });

    await updateExportRun(runId, { transferJob: { connect: { id: job.id } } });
    await updateExportSchedule(schedule.id, { lastRunAt: now });
    return finish(runId, now, {
      status: "DELIVERED",
      bytes: result.bytes,
      objectKey: result.objectKey,
    });
  } catch (error) {
    // A network failure is NOT a permission failure: the schedule stays enabled
    // and retries on its own cadence (AC9). Disabling here would let one bad
    // night switch off an archive nobody looks at for a month.
    const reason = error instanceof Error ? error.message : "unknown delivery failure";
    await finish(runId, now, { status: "FAILED", reason });
    const failures = await countConsecutiveFailures(schedule.id, FAILURE_ALERT_AFTER);
    if (failures >= FAILURE_ALERT_AFTER) {
      await safeNotify("export_schedule.failing", {
        scheduleName: schedule.name,
        destination: schedule.destination.label,
        failures: String(failures),
        reason,
        at: now.toISOString(),
      });
    }
    return { status: "FAILED", reason };
  }
}

async function safeNotify(
  eventKey: string,
  context: Record<string, string>,
  /** Resolved in here, so that a failure to find whom to tell never fails the firing. */
  to?: () => ReturnType<typeof noticeTo>,
): Promise<void> {
  try {
    await notify(eventKey, context, await to?.());
  } catch (err) {
    logger.error({ err, eventKey }, "export schedule notification failed");
  }
}
