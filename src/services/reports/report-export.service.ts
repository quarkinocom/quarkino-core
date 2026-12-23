import type { Prisma, TransferJob } from "../../generated/prisma/client.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import type { MediaStorage } from "../../lib/storage/media-storage.js";
import { transferRunQueue } from "../../lib/queue/queues.js";
import { BadRequestError, ForbiddenError, NotFoundError } from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import {
  createTransferJob,
  findTransferJobById,
  markTransferRunning,
  updateTransferJob,
} from "../../repositories/transfer/transfer-job.repository.js";
import { DEFAULT_BATCH_SIZE } from "../export/build-file.js";
import { fileTtlDays, type RequestExportOptions } from "../export/export.service.js";
import { columnIsPersonal } from "../export/personal-columns.js";
import { resolveExportReason, type ExportActor } from "../export/gate.js";
import { buildAndStoreTransferFile, type RunTransferResult } from "../export/run-file.js";
import type {
  ExportColumn,
  ExportFormat,
  ExportPage,
  ExportRunContext,
  ExportScope,
} from "../export/types.js";
import type { Granularity, ReportCalendar } from "./period.js";
import { holdsReportPermission } from "./permission.js";
import {
  executePrepared,
  prepareRun,
  requireReport,
  servePrepared,
  visibleColumns,
  type PreparedRun,
} from "./report.service.js";
import type { ReportColumn, ReportColumnType, ReportDefinition, ReportRow } from "./types.js";

/**
 * Exporting a report through M42's engine (M43 T43.3d).
 *
 * ## What this file is NOT
 *
 * It is not a renderer. `taxReportToCsv` and `salesReportToCsv` were per-report
 * CSV writers and M43 deleted both; `reportRowsToCsv` replaced them with ONE
 * renderer and said in its own header that T43.3d would swap it for M42's
 * engine and move no declaration. This is that swap, and the renderer is gone
 * with it. The precedent this milestone is written against put `handleExport()`
 * on the reporter abstract, which is how two export mechanisms end up in one
 * codebase; adding a third would have been the one regression available here.
 *
 * ## Why a report is not a registered exporter
 *
 * `defineExporter` requires a `scope.model` that `scoped-tables.ts` classifies
 * and a `cursorField` the stream pages on. A report has neither and cannot
 * honestly invent one: it aggregates several tables at once, and its rows are
 * computed rather than read. Naming a model would put a lie in a definition
 * whose whole purpose is to be checked at boot.
 *
 * So a report keeps its OWN narrowing — `resolveScope`, through the same
 * `scopedQuery` the list paths use — and that is not a weaker answer to T42's
 * scope question but the same one: an export must contain exactly the rows the
 * requester could have seen, and for an aggregate that is what the report
 * engine already resolves, cache key included.
 *
 * Everything else is M42's, unchanged and shared rather than parallel: the
 * `TransferJob` row, the queue, the file builder, the object write, the hashed
 * collection token bound to its requester, the seven-day expiry, the retention
 * sweep and both audit entries. One adapter serves every report there is or
 * will be, which is T43.3d AC1 — there is no per-report export code anywhere.
 */

/**
 * How a report's transfer job names itself.
 *
 * Namespaced rather than bare, because `definitionKey` is also read as an
 * exporter key and the two registries must not be able to collide. The prefix
 * carries a colon, which `defineExporter`'s key pattern forbids, so a report
 * job can never be mistaken for an exporter job in either direction.
 */
export const REPORT_EXPORT_PREFIX = "report:";

export function reportExportDefinitionKey(reportKey: string): string {
  return `${REPORT_EXPORT_PREFIX}${reportKey}`;
}

/** The report a transfer job names, or null when the job is an exporter's. */
export function reportKeyOfTransfer(definitionKey: string): string | null {
  return definitionKey.startsWith(REPORT_EXPORT_PREFIX)
    ? definitionKey.slice(REPORT_EXPORT_PREFIX.length)
    : null;
}

/**
 * The stem of the generated file's name.
 *
 * `commerce.best_sellers` becomes `commerce-best-sellers`: a dot in the middle
 * of a downloaded filename is the one thing it must not have, and an underscore
 * survives but reads as an internal key rather than a document.
 */
export function reportFileStem(reportKey: string): string {
  return reportKey.replace(/[._]/g, "-");
}

/**
 * A report column, in the exporter's vocabulary.
 *
 * `percent` is the only translation with a decision in it: M42's writers have
 * no percent type, and inventing one would mean a second opinion about how a
 * ratio is written into a cell. It travels as the number it already is — a
 * report's percent column carries a plain number, not a formatted string — and
 * the header keeps the label that says what it is.
 */
const COLUMN_TYPES: Record<ReportColumnType, ExportColumn["type"]> = {
  text: "text",
  number: "number",
  integer: "integer",
  money: "money",
  percent: "number",
  date: "date",
};

/**
 * One column, translated.
 *
 * A column with no source is `computed`, which is the truth about almost every
 * column a report has: a count, a total or a rank is a fact ABOUT records
 * rather than a column of them, and `personal-columns.ts` says the same thing
 * about a computed export column. The two that do read a stored field name it,
 * so M42 derives their personal-ness from the same map erasure uses.
 */
export function toExportColumn(reportKey: string, column: ReportColumn): ExportColumn {
  return {
    key: column.key,
    label: column.label,
    type: COLUMN_TYPES[column.type],
    ...(column.currencyKey ? { currencyKey: column.currencyKey } : {}),
    ...(column.source
      ? { source: column.source }
      : { computed: `Aggregated by the ${reportKey} report over its window.` }),
  };
}

/**
 * Does taking this column disclose a person?
 *
 * Two sources, and the OR is deliberate. `columnIsPersonal` asks
 * `personal-data.ts`, which is the map erasure and every other export already
 * use. The report's own `personal` flag is the second, because a report is
 * allowed to be stricter than the map and one is: `people.customer_value` gates
 * the account id, which the map does not list only because erasure KEEPS it as
 * the tombstone every retained record points at.
 *
 * Reading only the map would let that column leave without a stated reason and
 * without the disclosure audit entry, which is the side door D42.4 exists to
 * close.
 */
function disclosesPerson(report: ReportColumn, exported: ExportColumn): boolean {
  return report.personal === true || columnIsPersonal(exported);
}

/**
 * The keys of this report's columns that disclose nobody (F-256): what a
 * request that cannot state a reason may ask for. A schedule is such a request:
 * "every column this caller may see" includes the personal ones for somebody
 * who holds their right, and those need a reason typed for this export.
 */
export function impersonalColumnKeys(def: ReportDefinition): string[] {
  return def.columns
    .filter((column) => !disclosesPerson(column, toExportColumn(def.key, column)))
    .map((column) => column.key);
}

/** What was asked for, recorded on the job so the run reproduces it exactly. */
export interface ReportExportRequest {
  from: string;
  to: string;
  granularity: Granularity;
  calendar: ReportCalendar;
  filters: Record<string, unknown>;
}

export interface RequestReportExportInput {
  key: string;
  from?: string;
  to?: string;
  granularity?: Granularity;
  calendar?: ReportCalendar;
  /** The calendar `from`/`to` are written in (T62.3); the run input's own rule. */
  windowCalendar?: ReportCalendar;
  filters: Record<string, unknown>;
  format: ExportFormat;
  /** The operator's chosen columns, or null for "what this caller may see". */
  columns: readonly string[] | null;
  /** Required when the request carries personal columns (D42.4), refused otherwise. */
  reason: string | null;
  requestedIp: string | null;
}

/** The columns this prepared run offers, and their report-side twins. */
function offeredColumns(prepared: PreparedRun): { report: ReportColumn; exported: ExportColumn }[] {
  return visibleColumns(prepared.def, prepared.personalColumns).map((column) => ({
    report: column,
    exported: toExportColumn(prepared.def.key, column),
  }));
}

/**
 * Which columns this export will actually write.
 *
 * The asymmetry is M42's, unchanged, and it is the one worth keeping identical:
 * an EXPLICIT request for a personal column without the capability is refused,
 * because they asked and must be told no; the DEFAULT — no column list at all —
 * is not a request for them and yields what the caller may see. Refusing the
 * default would make every report export unusable for the majority who hold
 * only the base permission.
 */
function chooseColumns(
  prepared: PreparedRun,
  requested: readonly string[] | null,
): { report: ReportColumn; exported: ExportColumn }[] {
  const offered = offeredColumns(prepared);
  if (requested === null) return offered;

  const byKey = new Map(offered.map((pair) => [pair.report.key, pair]));
  const declared = new Set(prepared.def.columns.map((column) => column.key));
  const chosen: { report: ReportColumn; exported: ExportColumn }[] = [];
  for (const key of requested) {
    const pair = byKey.get(key);
    if (pair) {
      chosen.push(pair);
      continue;
    }
    // Declared but not offered means exactly one thing: it is a personal column
    // and this caller may not have it. Refused rather than reported as unknown —
    // "no such column" would teach an operator the report does not carry it.
    if (declared.has(key)) {
      throw new ForbiddenError({ messageKey: "transfer.personal_columns_refused" });
    }
    throw new BadRequestError({ messageKey: "transfer.unknown_column", params: { column: key } });
  }
  if (chosen.length === 0) throw new BadRequestError({ messageKey: "transfer.no_columns" });
  return chosen;
}

/**
 * Accept a report export and queue it.
 *
 * Every gate runs HERE, before the job row exists: `prepareRun` refuses a
 * caller who may not run the report at all, validates the filters against the
 * report's own declaration and resolves the narrowing. A refused request
 * therefore leaves no trace of a job that never ran, and the operator is told
 * no in the response rather than by polling something that turns out to have
 * failed. M42's `requestExport` is built the same way and for the same reason.
 */
export async function requestReportExport(
  input: RequestReportExportInput,
  actor: ExportActor,
  now: Date = new Date(),
  options: RequestExportOptions = {},
): Promise<TransferJob> {
  const prepared = await prepareRun(
    {
      key: input.key,
      ...(input.from ? { from: input.from } : {}),
      ...(input.to ? { to: input.to } : {}),
      ...(input.granularity ? { granularity: input.granularity } : {}),
      ...(input.calendar ? { calendar: input.calendar } : {}),
      ...(input.windowCalendar ? { windowCalendar: input.windowCalendar } : {}),
      filters: input.filters,
    },
    { id: actor.id, organizationId: actor.organizationId, grants: actor.grants },
    now,
  );

  const chosen = chooseColumns(prepared, input.columns);
  const includesPersonal = chosen.some((pair) => disclosesPerson(pair.report, pair.exported));
  const reason = resolveExportReason(includesPersonal, input.reason);

  // The whole ASK, not only the filters: a report's answer is a function of its
  // window, its granularity and its calendar as much as of its filters, and a
  // run that reproduced only part of it would produce a different file from the
  // one the operator requested.
  const request: ReportExportRequest = {
    from: prepared.window.fromDay,
    to: prepared.window.toDay,
    granularity: prepared.granularity,
    calendar: prepared.period.calendar,
    filters: prepared.filters,
  };

  const job = await createTransferJob({
    direction: "EXPORT",
    status: "QUEUED",
    format: input.format.toUpperCase() as "CSV" | "XLSX",
    definitionKey: reportExportDefinitionKey(prepared.def.key),
    requestedById: actor.id,
    requestedIp: input.requestedIp,
    organizationId: actor.organizationId,
    filters: request as unknown as Prisma.InputJsonValue,
    columnKeys: chosen.map((pair) => pair.report.key),
    includesPersonal,
    reason,
  });

  // Ids, counts and flags — never a value from the data being exported. The
  // audit must not become a second copy of the thing it is auditing.
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.TransferRequested,
    targetType: AuditTargetType.Transfer,
    targetId: job.id,
    organizationId: actor.organizationId,
    metadata: {
      definitionKey: job.definitionKey,
      format: input.format,
      columnCount: chosen.length,
      includesPersonal,
      // The report's own narrowing, in M42's vocabulary, so a report export and
      // an entity export answer "how far did this reach" the same way.
      orgScope: prepared.scope?.orgScope ?? "all_orgs",
      recordScope: prepared.scope?.scope ?? null,
    },
  });

  // A SECOND entry for the disclosure, not a flag on the first — an export that
  // carried names is the act a supervisory authority asks about under Art. 30,
  // and it should be findable by action rather than by filtering every export
  // ever taken on a boolean.
  if (includesPersonal) {
    await recordAudit({
      actorId: actor.id,
      action: AuditAction.TransferPersonalDisclosure,
      targetType: AuditTargetType.Transfer,
      targetId: job.id,
      organizationId: actor.organizationId,
      metadata: {
        definitionKey: job.definitionKey,
        personalColumns: chosen
          .filter((pair) => disclosesPerson(pair.report, pair.exported))
          .map((pair) => pair.report.key),
        reason,
      },
    });
  }

  // Not queued for a caller that builds it now (F-248): see RequestExportOptions.
  if (options.enqueue !== false) {
    await transferRunQueue.add("run", { jobId: job.id }, { jobId: job.id });
  }
  return job;
}

/** The request a report job recorded, or a keyed failure if the row is malformed. */
function readRequest(job: TransferJob): ReportExportRequest {
  const raw = job.filters as Partial<ReportExportRequest> | null;
  if (!raw || typeof raw !== "object" || typeof raw.from !== "string") {
    throw new Error("report export job carries no recorded request");
  }
  return {
    from: raw.from,
    to: raw.to as string,
    granularity: raw.granularity as Granularity,
    calendar: raw.calendar as ReportCalendar,
    filters: raw.filters ?? {},
  };
}

/**
 * The narrowing this run reached, in M42's vocabulary.
 *
 * The `where` fragment is the report's own — the one `scopedQuery` produced —
 * so the two surfaces describe the same reach in the same words rather than
 * each inventing a shape. Nothing downstream reads it (the rows are already
 * computed), and it travels anyway because the context is what the file builder
 * is handed and a context that lied about scope would be the wrong thing to
 * hand anyone later.
 */
function exportScopeOf(prepared: PreparedRun, actor: ExportActor): ExportScope {
  return {
    scope: prepared.scope?.scope ?? "all",
    orgScope: prepared.scope?.orgScope ?? "all_orgs",
    where: prepared.scope?.where ?? {},
    organizationId: actor.organizationId,
    actorId: actor.id,
  };
}

/**
 * Build one queued report export.
 *
 * ## The grants are the CALLER's, re-resolved
 *
 * The worker reads them again when the job runs (the `report-run` precedent),
 * so a report queued by somebody whose access was narrowed in the meantime
 * produces the narrower answer — and one queued by somebody who has since lost
 * the report's permission fails with a reason rather than delivering. That is
 * the same control T43.3c's schedules need, which is why it lives here rather
 * than in the schedule.
 *
 * ## The cached result is reused rather than recomputed (AC4)
 *
 * `servePrepared` first, and the cache key is the run's own — period, timezone,
 * calendar, organisation, scope and dataset epoch — so exporting a heavy report
 * an operator has just looked at reads the answer instead of running the
 * aggregate a second time.
 */
export async function runReportExport(
  jobId: string,
  actor: ExportActor,
  /** A test's fake; otherwise the location the job recorded when it was created (#158). */
  storage?: MediaStorage,
  now: Date = new Date(),
): Promise<RunTransferResult> {
  const job = await findTransferJobById(jobId);
  if (!job) throw new NotFoundError({ messageKey: "transfer.not_found" });

  // A claim, not an update: BullMQ can redeliver, and two runners building one
  // export would both write an object and one would orphan the other's.
  if (!(await markTransferRunning(job.id, now))) {
    return { status: job.status === "READY" ? "READY" : "FAILED", rowCount: job.rowCount ?? 0 };
  }

  const reportKey = reportKeyOfTransfer(job.definitionKey);
  if (reportKey === null) throw new NotFoundError({ messageKey: "transfer.unknown_definition" });

  let prepared: PreparedRun;
  let rows: ReportRow[];
  let columns: ExportColumn[];
  try {
    const request = readRequest(job);
    // 🔴 The report permission is checked HERE too, and as a FORBIDDEN (#998).
    // `assertMayRun` now refuses with the catalogue's own 404, so that a caller
    // cannot recover the set of reports `GET /admin/reports` withholds by
    // probing keys. This is not that surface: the job is the requester's own,
    // on a key they were already permitted to use when they asked for it, so
    // naming the reason teaches them nothing they did not have. What it buys is
    // the one thing an operator whose access was withdrawn mid-flight can act
    // on — ask for it back. Without this the job would fail as
    // `transfer.failed_unknown`, and the pinned scenario below says so.
    //
    // `holdsReportPermission` is the same predicate `assertMayRun` uses, not a
    // second implementation of what a grant covers.
    const def = requireReport(reportKey);
    if (!holdsReportPermission(actor.grants, def.permission)) {
      throw new ForbiddenError({ messageKey: "transfer.export_forbidden" });
    }
    prepared = await prepareRun(
      {
        key: reportKey,
        from: request.from,
        to: request.to,
        granularity: request.granularity,
        calendar: request.calendar,
        filters: request.filters,
      },
      { id: actor.id, organizationId: actor.organizationId, grants: actor.grants },
      now,
    );
    const output = (await servePrepared(prepared, now)) ?? (await executePrepared(prepared, now));
    rows = output.rows;
    // Resolved again against what this actor may see NOW, not against the list
    // recorded at request time. A requester who has since lost the personal
    // permission gets the file without those columns rather than a file the
    // engine no longer believes they may have.
    const offered = new Map(
      offeredColumns(prepared).map((pair) => [pair.report.key, pair.exported]),
    );
    columns = (job.columnKeys as string[])
      .map((key) => offered.get(key))
      .filter((column): column is ExportColumn => column !== undefined);
  } catch (error) {
    // A refusal is the operator's answer, recorded on the job. Rethrowing into
    // BullMQ would retry a job that can never succeed — the permission it needs
    // is gone — and leave the requester polling a handle that never resolves.
    await markReportExportFailed(job.id, error, now);
    return { status: "FAILED", rowCount: 0 };
  }

  const context: ExportRunContext = {
    filters: prepared.filters,
    scope: exportScopeOf(prepared, actor),
    columns,
    batchSize: DEFAULT_BATCH_SIZE,
    now,
  };

  return buildAndStoreTransferFile({
    job,
    source: rowSourceFor(prepared.def.label, rows),
    fileStem: reportFileStem(prepared.def.key),
    format: job.format.toLowerCase() as ExportFormat,
    context,
    totalRows: rows.length,
    storage: storage ?? storageForTarget(job.storageTarget),
    now,
    ttlDays: await fileTtlDays(),
  });
}

/**
 * The rows, handed out a page at a time.
 *
 * A report result is bounded BY CONSTRUCTION — every definition declares a
 * `limit` filter or groups into periods — so it is already whole in memory by
 * the time it reaches here, and paging it is not what keeps the run bounded.
 * It is done anyway, in `batchSize` slices, because it is what keeps the file
 * builder's `peakRowsHeld` guarantee meaning the same thing on both paths: a
 * number that equals the batch size whatever the row count is a property worth
 * having on one code path rather than two.
 *
 * The cursor is the index of the next row. Nothing else could be: an aggregate
 * has no keyset, which is the other half of why a report is not a registered
 * exporter.
 */
function rowSourceFor(label: string, rows: readonly ReportRow[]) {
  return {
    label,
    page(context: ExportRunContext, after: string | null): Promise<ExportPage> {
      const start = after === null ? 0 : Number(after);
      const end = Math.min(rows.length, start + context.batchSize);
      return Promise.resolve({
        rows: rows.slice(start, end).map((row) => ({ ...row })),
        nextCursor: end >= rows.length ? null : String(end),
      });
    },
  };
}

/** Record a refusal or a failure on the job, in the requester's own terms. */
async function markReportExportFailed(jobId: string, error: unknown, now: Date): Promise<void> {
  const forbidden = error instanceof ForbiddenError;
  await updateTransferJob(jobId, {
    status: "FAILED",
    finishedAt: now,
    // A permission that has gone is a different fact from a run that broke, and
    // the operator can act on the first: ask for the access back. Both are keys
    // the client localises; neither carries a database error verbatim.
    errorKey: forbidden ? "transfer.export_forbidden" : "transfer.failed_unknown",
    errorDetail: error instanceof Error ? error.name : "unknown",
  });
}
