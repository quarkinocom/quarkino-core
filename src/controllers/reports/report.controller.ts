import type { FastifyReply, FastifyRequest } from "fastify";
import { BadRequestError, LimitReachedError, NotFoundError } from "../../utils/app-error.js";
import { coerceQueryFilters } from "../../services/reports/filters.js";
import { runDrillThrough, type DrillThroughInput } from "../../services/reports/drill-through.js";
import {
  createReportAnnotation,
  deleteReportAnnotation,
  listReportAnnotations,
  updateReportAnnotation,
} from "../../services/reports/annotations.js";
import { translatorFor } from "../../i18n/request-translator.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { reportCategories } from "../../services/reports/vocabulary.js";
import {
  localiseLabelled,
  localiseRunOutput,
  localiseSeries,
  reportCategoryHeading,
} from "../../services/reports/labels.js";
import { interpolate } from "../../i18n/interpolate.js";
import { allReports, reportsForGrants, toCatalogItem } from "../../services/reports/registry.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import { refuseUnproducedJob, waitForTransferJob } from "../../services/export/inline-wait.js";
import { SPREADSHEET_ENCODINGS } from "../../lib/spreadsheet/index.js";
import { hit } from "../../services/limits/limits.js";
import { RATE_LIMIT_TIERS } from "../../config/rate-limit-tiers.js";
import {
  requestReportExport,
  runReportExport,
} from "../../services/reports/report-export.service.js";
import type { ExportFormat } from "../../services/export/types.js";
import {
  DEFAULT_QUEUE_PRIORITY,
  enqueueRun,
  handleIdFor,
  requireRunRecord,
  shouldQueue,
  type ReportRunJob,
} from "../../services/reports/report-jobs.js";
import {
  executePrepared,
  prepareRun,
  servePrepared,
  windowDays,
  type RunReportOutput,
} from "../../services/reports/report.service.js";
import {
  comparisonDeltas,
  comparisonWindow,
  type ComparisonMode,
} from "../../services/reports/series.js";
import type { Granularity, ReportCalendar } from "../../services/reports/period.js";
import type { ReportActor, ReportCell } from "../../services/reports/types.js";
import { pageMeta, resolvePage, type PageRequest } from "../../utils/pagination.js";

/**
 * The generic report endpoints (M43 T43.1b).
 *
 * Two routes serve every report there is or will be: one lists what this actor
 * may run, with each report's declared filter schema so the panel renders the
 * form; the other runs one by key. There is no per-report controller, no
 * per-report response schema and no per-report CSV writer — which is the
 * milestone's whole promise, and the reason the precedent's failure (a
 * framework with two reports in it) is worth avoiding by making the marginal
 * report cost a file.
 */

/** The standard parameters; anything else on the querystring is a FILTER. */
const STANDARD_PARAMS = new Set([
  "from",
  "to",
  "granularity",
  "calendar",
  "windowCalendar",
  "format",
  "refresh",
  "compare",
  "page",
  "pageSize",
]);

export interface RunReportQuery extends PageRequest {
  from?: string;
  to?: string;
  granularity?: Granularity;
  calendar?: ReportCalendar;
  windowCalendar?: ReportCalendar;
  format?: "json" | "csv";
  refresh?: "soft" | "hard";
  compare?: ComparisonMode;
  [filter: string]: unknown;
}

/** The acting admin, in the shape the engine takes. */
function actorFrom(request: FastifyRequest): ReportActor {
  const admin = request.adminUser!;
  return {
    id: admin.id,
    organizationId: admin.organization.id,
    grants: admin.grants,
  };
}

/**
 * Page a report's computed rows (#531).
 *
 * A report is an aggregate, not a table read, so the slice happens after the
 * maths: `meta` stays the grand total over the WHOLE window while `total` is
 * the number of rows. A client reconciling the figures should use `format=csv`,
 * which is never paginated, or read every page — the same rule the two
 * bespoke report endpoints carried before they became definitions.
 */
function pageRows<T>(rows: T[], paging: PageRequest) {
  const resolved = resolvePage(paging);
  return {
    rows: rows.slice(resolved.skip, resolved.skip + resolved.take),
    ...pageMeta(rows.length, resolved),
  };
}

export async function listReports(request: FastifyRequest, reply: FastifyReply) {
  const grants = request.adminUser!.grants;
  // Exactly the reports this actor may run — the same `permissionGranted` the
  // run path uses, so the list and the run can never disagree.
  const locale = await resolveRequestLocale(request);
  const reports = reportsForGrants(allReports(), grants).map((def) => toCatalogItem(def, locale));
  // The headings of the reports listed, in the picker's order, in the request's language (#20 D14).
  const used = new Set<string>(reports.map((report) => report.category));
  const categories = reportCategories()
    .filter((category) => used.has(category.key))
    .map((category) => reportCategoryHeading(category, locale));
  return reply.code(200).send({ reports, categories });
}

/**
 * The drill-through's own standard parameters.
 *
 * A superset of the run's minus the ones that make no sense on a record page
 * (`format`, `refresh`, `compare`), plus `measure` and `at`. Anything left
 * after these and the `cell.` prefix is one of the report's declared FILTERS,
 * which travel here because the records must be computed over the same
 * population the number was.
 */
const DRILL_PARAMS = new Set([
  "from",
  "to",
  "granularity",
  "calendar",
  "windowCalendar",
  "measure",
  "at",
  "page",
  "pageSize",
]);

/** `cell.entryId=abc` → `{ entryId: "abc" }`. */
const CELL_PREFIX = "cell.";

/**
 * One cell key's value, narrowed to something a row can be compared against.
 *
 * A querystring can carry a repeated key as an array and a bracketed one as an
 * object, and neither identifies a cell — `String(["a","b"])` would silently
 * become `"a,b"` and match a row that does not exist. Refused by name instead,
 * because a cell that quietly means something else is how a drill-through comes
 * to answer about the wrong number.
 *
 * An empty value is the NULL bucket (F-569): `matchesCell` compares a null key
 * only with null, so the text "" found no row for a cell the summary shows.
 */
function cellValue(name: string, value: unknown): ReportCell {
  if (value === undefined || value === null) return null;
  // The wire form of a null key is the empty string: a querystring has no null,
  // and `cell.key=` is what a client writes for a bucket with no value (F-569).
  if (value === "") return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  throw new BadRequestError({
    messageKey: "report.drill_through_cell_invalid",
    params: { key: name.slice(CELL_PREFIX.length) },
  });
}

export interface DrillThroughQuery extends PageRequest {
  from?: string;
  to?: string;
  granularity?: Granularity;
  calendar?: ReportCalendar;
  windowCalendar?: ReportCalendar;
  measure: string;
  at: string;
  [key: string]: unknown;
}

/**
 * Open the records behind one cell (M59 T59.2, #399).
 *
 * The controller does no checking of its own beyond splitting the querystring:
 * the permission, the binding to the summary's moment and the comparison of the
 * records against the cell are all in the service, because they are the same
 * for every report there is or will be. A report gains a drill-through by
 * declaring one, and nothing here changes.
 */
export async function drillThroughEndpoint(
  request: FastifyRequest<{ Params: { key: string }; Querystring: DrillThroughQuery }>,
  reply: FastifyReply,
) {
  const query = request.query;
  const cell: Record<string, ReportCell> = {};
  const filters: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(query)) {
    if (name.startsWith(CELL_PREFIX)) {
      // Left as the string the querystring carried. The engine compares a cell
      // against the cached row textually, because a period key is text and a
      // count is a number and a querystring cannot tell them apart.
      cell[name.slice(CELL_PREFIX.length)] = cellValue(name, value);
      continue;
    }
    if (!DRILL_PARAMS.has(name)) filters[name] = value;
  }

  const input: DrillThroughInput = {
    key: request.params.key,
    from: query.from,
    to: query.to,
    granularity: query.granularity,
    calendar: query.calendar,
    windowCalendar: query.windowCalendar,
    filters: coerceQueryFiltersFor(request.params.key, filters),
    cell,
    measure: query.measure,
    at: query.at,
    page: query.page,
    pageSize: query.pageSize,
  };
  const raw = await runDrillThrough(input, actorFrom(request));
  // The records' columns in the reader's language (#20 D14).
  const output = {
    ...raw,
    columns: localiseLabelled(raw.columns, await resolveRequestLocale(request)),
  };
  if (output.reconstructed) return reply.code(200).send(output);

  // The refusal carries a sentence, not only a code (AC 4). Resolved at the
  // EDGE like every other user-facing string here — the service deals in the
  // reason and knows no language — and interpolated with the moment, because
  // "the records cannot be reconstructed" without saying FOR WHEN is the half
  // of the message that makes it actionable.
  const translate = await translatorFor(request);
  const note = interpolate(translate(`report.drill_through_${output.reason!}`), {
    report: output.key,
    asAt: output.asAt,
  });
  return reply.code(200).send({ ...output, note });
}

/** Everything on the querystring that is not a standard parameter. */
function filtersFrom(query: RunReportQuery): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(query)) {
    if (!STANDARD_PARAMS.has(key)) out[key] = value;
  }
  return out;
}

export async function runReportEndpoint(
  request: FastifyRequest<{ Params: { key: string }; Querystring: RunReportQuery }>,
  reply: FastifyReply,
) {
  const actor = actorFrom(request);
  const query = request.query;
  const now = new Date();

  // Prepared once: the definition is resolved, the caller is refused if they
  // may not run it, the filters are validated against the DECLARATION, and the
  // cache key is built — including the timezone, the calendar and the scope.
  const prepared = await prepareRun(
    {
      key: request.params.key,
      from: query.from,
      to: query.to,
      granularity: query.granularity,
      calendar: query.calendar,
      windowCalendar: query.windowCalendar,
      // A querystring has no way to say "number", so the declared types decide
      // how each value is read before it is validated.
      filters: coerceQueryFiltersFor(request.params.key, filtersFrom(query)),
    },
    actor,
    now,
  );

  // A file is an EXPORT now, not a rendering (T43.3d). `reportRowsToCsv` and
  // the two per-report writers before it are all gone; what a caller gets here
  // is M42's engine over the report's declared columns, with M42's job row, its
  // signed link, its audit entries and its seven-day expiry.
  //
  // The route keeps working, in D42.2's shape: it enqueues, waits briefly for
  // the common small case and returns the file if it finished inside the
  // window, otherwise it hands back the job to poll. An integration that has
  // always received a CSV keeps receiving one at the sizes it always had, and
  // stops timing out at the sizes it never handled.
  if (query.format === "csv") {
    return runCsvExport(request, reply, prepared, actor);
  }

  const cached = query.refresh === "hard" ? null : await servePrepared(prepared, now);
  if (!cached && shouldQueue(prepared.def, windowDays(prepared.window))) {
    // Heavy, and not already answered. The handle is a hash of the cache key,
    // so a second operator asking the same question right now joins this job
    // rather than starting another (T43.1d AC2).
    const record = await queuePrepared(prepared, actor);
    return reply.code(202).send({
      handle: {
        id: record.id,
        key: record.key,
        status: record.status,
        ...(record.reason ? { reason: record.reason } : {}),
      },
    });
  }

  const output = cached ?? (await executePrepared(prepared, now));
  const comparison = await buildComparison(query, prepared, actor, now, output);

  // Fetched HERE rather than inside the run, and deliberately: `meta` is part
  // of the cached value, so an annotation folded into it would be frozen with
  // the figures — a note written this afternoon would not appear under a closed
  // period's answer until something invalidated a cache that has no reason to
  // be invalidated (M59 T59.4).
  const { annotations } = await listReportAnnotations(
    {
      reportKey: prepared.def.key,
      granularity: prepared.granularity,
      fromDay: prepared.window.fromDay,
      toDay: prepared.window.toDay,
    },
    actor,
  );

  // The words on the way out, after the cache (#20 D14): the cached result is English.
  const locale = await resolveRequestLocale(request);
  const localised = localiseRunOutput(prepared.def, output, locale);
  const { rows, ...meta } = pageRows(localised.rows, query);
  return reply.code(200).send({
    ...localised,
    rows,
    ...meta,
    annotations,
    ...(comparison
      ? {
          comparison: {
            ...comparison,
            series: localiseSeries(prepared.def, comparison.series, locale),
          },
        }
      : {}),
  });
}

/**
 * Annotations against a report period (M59 T59.4, #402).
 *
 * Four thin handlers over `Remark` rows. Everything interesting — the period
 * key, the gate, the intersecting read — is in the service, because all three
 * are properties of the report rather than of the request.
 */
export interface CreateAnnotationBody {
  granularity: Granularity;
  periodStart: string;
  periodEnd: string;
  body: string;
  parentId?: string;
  isPinned?: boolean;
}

export async function createAnnotation(
  request: FastifyRequest<{ Params: { key: string }; Body: CreateAnnotationBody }>,
  reply: FastifyReply,
) {
  const annotation = await createReportAnnotation(
    {
      reportKey: request.params.key,
      granularity: request.body.granularity,
      periodStart: request.body.periodStart,
      periodEnd: request.body.periodEnd,
      body: request.body.body,
      ...(request.body.parentId ? { parentId: request.body.parentId } : {}),
      ...(request.body.isPinned !== undefined ? { isPinned: request.body.isPinned } : {}),
    },
    actorFrom(request),
  );
  return reply.code(201).send({ annotation });
}

export async function updateAnnotation(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { body?: string; isPinned?: boolean };
  }>,
  reply: FastifyReply,
) {
  const annotation = await updateReportAnnotation(
    request.params.id,
    actorFrom(request),
    request.body,
  );
  return reply.code(200).send({ annotation });
}

export async function deleteAnnotation(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteReportAnnotation(request.params.id, actorFrom(request));
  return reply.code(204).send();
}

/**
 * The comparison run (T43.3b).
 *
 * Offered only on a report that declares a TIME series — a comparison of two
 * categorical rankings is two lists, not a delta, and pretending otherwise
 * would produce a number nobody could interpret. The delta is computed here
 * rather than left to the panel, because two clients will eventually disagree
 * about dividing by zero.
 */
async function buildComparison(
  query: RunReportQuery,
  prepared: Awaited<ReturnType<typeof prepareRun>>,
  actor: ReportActor,
  now: Date,
  current: RunReportOutput,
) {
  const mode: ComparisonMode = query.compare ?? "none";
  if (mode === "none") return null;
  if (!prepared.def.series?.some((s) => s.axis === "time")) return null;
  const window = comparisonWindow(prepared.window, mode, prepared.period);
  if (!window) return null;

  const previousPrepared = await prepareRun(
    {
      key: prepared.def.key,
      from: window.fromDay,
      to: window.toDay,
      granularity: prepared.granularity,
      calendar: prepared.period.calendar,
      filters: prepared.filters,
    },
    actor,
    now,
  );
  const previous =
    (await servePrepared(previousPrepared, now)) ?? (await executePrepared(previousPrepared, now));

  return {
    mode,
    window: { from: window.fromDay, to: window.toDay },
    series: previous.series,
    deltas: comparisonDeltas(numericMeta(current), numericMeta(previous)),
  };
}

/** The numeric half of a report's `meta` — the totals a delta is taken over. */
function numericMeta(output: RunReportOutput): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(output.meta)) {
    if (typeof value === "number") out[key] = value;
  }
  return out;
}

/** Coerce querystring filters using the report's own declared types. */
function coerceQueryFiltersFor(key: string, raw: Record<string, unknown>): Record<string, unknown> {
  const def = allReports().find((d) => d.key === key);
  return def ? coerceQueryFilters(def, raw) : raw;
}

/**
 * Queue (or join) the run that answers this prepared question: the job is the
 * same whether a request starts it or a poll finds its answer gone (F-255).
 */
function queuePrepared(prepared: Awaited<ReturnType<typeof prepareRun>>, actor: ReportActor) {
  const job: ReportRunJob = {
    handleId: handleIdFor(prepared.cacheKey),
    key: prepared.def.key,
    fromDay: prepared.window.fromDay,
    toDay: prepared.window.toDay,
    granularity: prepared.granularity,
    calendar: prepared.period.calendar,
    filters: prepared.filters,
    actorId: actor.id,
    organizationId: actor.organizationId,
  };
  return enqueueRun(job, prepared.cacheKey, prepared.def.queuePriority ?? DEFAULT_QUEUE_PRIORITY);
}

export async function getReportRun(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const record = await requireRunRecord(request.params.id);
  const actor = actorFrom(request);
  // Re-prepared from what was ASKED, not from the defaults — both so the
  // envelope describes the right window and, more importantly, so the caller's
  // own cache key is compared against the handle's. A handle guessed by
  // somebody whose scope differs resolves to a different key and is refused.
  const prepared = await prepareRun(
    {
      key: record.key,
      from: record.request.fromDay,
      to: record.request.toDay,
      granularity: record.request.granularity,
      calendar: record.request.calendar,
      filters: record.request.filters,
    },
    actor,
    new Date(),
  );
  if (prepared.cacheKey !== record.cacheKey) {
    throw new NotFoundError({ messageKey: "report.run_not_found" });
  }
  if (record.status !== "ready") {
    return reply.code(200).send({
      id: record.id,
      key: record.key,
      status: record.status,
      ...(record.reason ? { reason: record.reason } : {}),
    });
  }
  // A ready handle is one cache read away — the queued run wrote its answer
  // into the SAME cache an inline run reads, which is what makes the third
  // request for it an ordinary hit rather than a third job.
  const result = await servePrepared(prepared, new Date());
  if (result) {
    const localised = localiseRunOutput(prepared.def, result, await resolveRequestLocale(request));
    return reply
      .code(200)
      .send({ id: record.id, key: record.key, status: "ready", result: localised });
  }
  // 🔴 F-255: ready, and the answer has gone (its TTL is shorter than the
  // record's). "queued" used to be said here with nothing queued, for ever;
  // now it is computed again, and the answer is true.
  const restarted = await queuePrepared(prepared, actor);
  return reply.code(200).send({ id: restarted.id, key: restarted.key, status: restarted.status });
}

/**
 * The CSV branch's own budget (F-080): `POST /admin/reports/{key}/export`'s
 * file, through the GET, at the metered tier's numbers.
 */
export const REPORT_CSV_LIMIT = {
  limit: RATE_LIMIT_TIERS.metered.max,
  windowSeconds: 60 * 60,
} as const;

/** One count per operator, as the metered tier keys by actor. */
export const reportCsvLimitKey = (actorId: string): string => `reports:csv:${actorId}`;

/**
 * Why a CSV taken from this URL states a reason nobody typed.
 *
 * D42.4 requires one whenever personal columns leave the building, and this URL
 * has returned `people.customer_value`'s email column to anybody holding
 * `users.export` since the report shipped. An operator would otherwise get a
 * 400 asking them to justify columns they did not choose — and the two ways out
 * are worse: dropping the columns would silently change what the URL returns,
 * and leaving it unreasoned would put an unexplained disclosure in the Art. 30
 * record. So the entry says truthfully where the disclosure came from, which is
 * more use to an investigator than a box a human types "export" into. Exactly
 * the argument M42 recorded for the submissions endpoint.
 */
const RUN_ENDPOINT_REASON =
  "Requested through GET /admin/reports/:key?format=csv, which returns the report as a file " +
  "and does not offer a column choice.";

/**
 * The CSV branch, as an export (T43.3d) in D42.2's shape.
 *
 * A HEAVY report is never built inline: it is queued and the job comes back, on
 * exactly T43.1d's reasoning — the size of the ask is what decides, and holding
 * a connection open for a five-year aggregate is the thing that route already
 * refuses to do for JSON.
 */
async function runCsvExport(
  request: FastifyRequest,
  reply: FastifyReply,
  prepared: Awaited<ReturnType<typeof prepareRun>>,
  actor: ReportActor,
) {
  // 🔒 Counted as the file it is (F-080). The tier is chosen per route, and
  // this route's JSON read must stay a read, so the CSV branch keeps its own
  // count at the metered tier's numbers, per operator.
  const budget = await hit(reportCsvLimitKey(actor.id), REPORT_CSV_LIMIT);
  if (!budget.allowed) {
    throw new LimitReachedError(budget.retryAfterSeconds, { messageKey: "report.csv_too_often" });
  }

  const job = await requestReportExport(
    {
      key: prepared.def.key,
      from: prepared.window.fromDay,
      to: prepared.window.toDay,
      granularity: prepared.granularity,
      calendar: prepared.period.calendar,
      filters: prepared.filters,
      format: "csv",
      // The columns this caller may see. An operator without the personal
      // permission gets the impersonal set rather than a refusal — this URL has
      // always simply returned a file.
      columns: null,
      reason: prepared.personalColumns && hasPersonalColumn(prepared) ? RUN_ENDPOINT_REASON : null,
      requestedIp: request.ip,
    },
    actor,
  );

  if (shouldQueue(prepared.def, windowDays(prepared.window))) {
    return reply.code(202).send({ job: { id: job.id, status: job.status, progress: 0 } });
  }

  // Run it inline: this endpoint is answering NOW if it can, and the worker is
  // a second process the caller cannot wait for.
  await runReportExport(job.id, actor);
  const settled = await waitForTransferJob(job.id);

  if (settled?.status === "READY" && settled.objectKey) {
    const object = await storageForTarget(settled.storageTarget).getObject(settled.objectKey);
    // The 200 schema serialises the JSON envelope; a file must pass through
    // untouched, so the serializer is overridden for this reply.
    reply.serializer((payload: unknown) => payload as string);
    return reply
      .header("content-type", SPREADSHEET_ENCODINGS.csv.contentType)
      .header(
        "content-disposition",
        `attachment; filename="${settled.fileName ?? `${prepared.def.key}.csv`}"`,
      )
      .code(200)
      .send(object.body);
  }

  // A job that FAILED or was cancelled is finished, and there is no file to
  // poll for (#1143). Only one still running answers 202, and the caller polls
  // `/admin/exports/jobs/:id`, the same handle every other export uses.
  refuseUnproducedJob(settled);
  return reply.code(202).send({
    job: { id: job.id, status: settled?.status ?? job.status, progress: settled?.progress ?? 0 },
  });
}

/** Does this report carry a column the personal-column permission unlocks? */
function hasPersonalColumn(prepared: Awaited<ReturnType<typeof prepareRun>>): boolean {
  return prepared.def.columns.some((column) => column.personal === true);
}

/**
 * Request an export of a report (T43.3d).
 *
 * The full surface the CSV branch cannot offer: a format, a column choice and
 * the stated reason a personal column needs. Everything after this point is
 * M42's — the job is polled, cancelled and collected through
 * `/admin/exports/*`, because a report export is an export and there is exactly
 * one of those in this system.
 */
export async function exportReport(
  request: FastifyRequest<{ Params: { key: string }; Body: ReportExportBody }>,
  reply: FastifyReply,
) {
  const body = request.body;
  const job = await requestReportExport(
    {
      key: request.params.key,
      ...(body.from ? { from: body.from } : {}),
      ...(body.to ? { to: body.to } : {}),
      ...(body.granularity ? { granularity: body.granularity } : {}),
      ...(body.calendar ? { calendar: body.calendar } : {}),
      ...(body.windowCalendar ? { windowCalendar: body.windowCalendar } : {}),
      filters: coerceQueryFiltersFor(request.params.key, body.filters ?? {}),
      format: body.format ?? "csv",
      columns: body.columns ?? null,
      reason: body.reason ?? null,
      requestedIp: request.ip,
    },
    actorFrom(request),
  );
  return reply.code(202).send({ job: { id: job.id, status: job.status, progress: 0 } });
}

export interface ReportExportBody {
  format?: ExportFormat;
  from?: string;
  to?: string;
  granularity?: Granularity;
  calendar?: ReportCalendar;
  windowCalendar?: ReportCalendar;
  filters?: Record<string, unknown>;
  columns?: string[];
  reason?: string;
}
