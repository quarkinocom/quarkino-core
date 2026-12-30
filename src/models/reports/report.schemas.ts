/**
 * AJV schemas for the generic report endpoints (M43 T43.1b).
 *
 * The envelope is described ONCE and every report is served through it — which
 * is the structural promise of the milestone restated in the OpenAPI document:
 * a new report adds a row to `GET /admin/reports` and nothing here.
 *
 * `rows` is therefore `additionalProperties: true`. Fastify strips what a
 * schema does not declare, and the columns are declared per REPORT rather than
 * per endpoint — the `columns` array on the same envelope is what tells a
 * client what the row keys mean, and it is exact where a hand-listed schema
 * would go stale the first time a report gained a column.
 */
import { transferJobHandleSchema } from "../export/export.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import {
  actorSchema,
  declaredFilterSchema,
  OPEN_REASON,
  openResponse,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { namedSchema } from "../named-schema.js";

/** A row, a total or a drilled-through record: the report's own shape (#1096). */
const reportOutputSchema = openResponse(OPEN_REASON.reportOutput);

const columnSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    labelKey: {
      type: ["string", "null"],
      description: "The message `label` came from; null when it is a literal (#20 D14).",
    },
    type: {
      type: "string",
      enum: ["text", "number", "integer", "money", "percent", "date"],
    },
    currencyKey: { type: "string" },
    personal: { type: "boolean" },
  },
} as const;

const seriesSpecSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    labelKey: {
      type: ["string", "null"],
      description: "The message `label` came from; null when it is a literal (#20 D14).",
    },
    axis: { type: "string", enum: ["time", "category"] },
    unit: { type: "string" },
    minorUnits: { type: "boolean" },
  },
} as const;

/** Described once (T43.3a AC5) — every chartable report carries this shape. */
const seriesSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    labelKey: {
      type: ["string", "null"],
      description: "The message `label` came from; null when it is a literal (#20 D14).",
    },
    axis: { type: "string", enum: ["time", "category"] },
    unit: { type: "string" },
    currency: { type: "string" },
    minorUnits: { type: "boolean" },
    points: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: { t: { type: "string" }, v: { type: "number" } },
      },
    },
  },
} as const;

/**
 * What may be opened, or null (M59 T59.2 AC 1).
 *
 * The keys name the row columns whose values identify a cell — a declared set
 * rather than a free-form blob the panel has to guess at — and the measures
 * name the figures a cell may be opened ON. Nullable rather than absent,
 * because "this report offers no drill-through" is an answer a panel renders,
 * and an absent property is one it has to infer.
 */
const drillThroughSpecSchema = {
  type: ["object", "null"],
  additionalProperties: false,
  properties: {
    keys: { type: "array", items: { type: "string" } },
    measures: { type: "array", items: { type: "string" } },
    columns: { type: "array", items: columnSchema },
  },
} as const;

export const reportCatalogResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    reports: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          key: { type: "string" },
          label: { type: "string", description: "In the request's language (#20 D14)." },
          labelKey: {
            type: ["string", "null"],
            description: "The message `label` came from; null when it is a literal.",
          },
          description: { type: "string" },
          descriptionKey: {
            type: ["string", "null"],
            description: "The message `description` came from; null when it is a literal.",
          },
          category: { type: "string" },
          permission: { type: "string" },
          filterSchema: declaredFilterSchema,
          defaultRangeDays: { type: "integer" },
          granularities: { type: "array", items: { type: "string" } },
          columns: { type: "array", items: columnSchema },
          series: { type: "array", items: seriesSpecSchema },
          heavy: { type: "boolean" },
          scoped: { type: "boolean" },
          openPeriodTtlSeconds: { type: "integer" },
          alertMetrics: { type: "array", items: { type: "string" } },
          alertMetricLabels: {
            type: "array",
            description: "Each of `alertMetrics`, in its order, in the request's language.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["key", "label", "labelKey"],
              properties: {
                key: {
                  type: "string",
                  description: "What a schedule's `anomalyRule.metric` takes.",
                },
                label: { type: "string" },
                labelKey: {
                  type: ["string", "null"],
                  description: "The message `label` came from; null when it is a literal.",
                },
              },
            },
          },
          drillThrough: drillThroughSpecSchema,
        },
      },
    },
    categories: {
      type: "array",
      description:
        "The headings of the reports listed, in the picker's order, each in the request's " +
        "language (#20 D14).",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "label", "labelKey"],
        properties: {
          key: { type: "string", description: "What a report's `category` names." },
          label: { type: "string" },
          labelKey: {
            type: ["string", "null"],
            description: "The message `label` came from; null when it is a literal.",
          },
        },
      },
    },
  },
} as const;

/**
 * The run querystring.
 *
 * `additionalProperties: true` on purpose: a report's FILTERS are declared by
 * the report, not by this schema, and anything here that is not one of the
 * standard parameters is validated against that declaration — an undeclared
 * filter is a 400 naming it, never a silently ignored word.
 */
export const runReportQuerySchema = {
  type: "object",
  additionalProperties: true,
  properties: {
    // Shape-only, not `format: "date"`: ajv's date format applies Gregorian
    // month lengths, and 1405-02-30 is a real day under `windowCalendar=persian`.
    // Whether the day exists is decided by the service, in the declared
    // calendar, with a 400 naming the parameter (T62.3).
    from: {
      type: "string",
      pattern: "^\\d{4}-\\d{2}-\\d{2}$",
      maxLength: 10,
      description:
        "Inclusive start (YYYY-MM-DD), bounded at 00:00 in the instance's reporting timezone " +
        "(`reports_timezone`). Read in `windowCalendar`; Gregorian when that is absent. " +
        "Defaults to the report's own range.",
    },
    to: {
      type: "string",
      pattern: "^\\d{4}-\\d{2}-\\d{2}$",
      maxLength: 10,
      description: "Inclusive end (YYYY-MM-DD), bounded at 23:59:59.999 in the reporting timezone.",
    },
    granularity: { type: "string", enum: ["day", "month", "quarter", "year"] },
    // A Persian month straddles two Gregorian months, so these are genuinely
    // different sums rather than the same numbers relabelled (#534, D43.1).
    // Derived from the union the resolver declares: widening `ReportCalendar`
    // widens this contract in the same commit, and nowhere else re-states it.
    calendar: { type: "string", enum: [...REPORT_CALENDARS] },
    windowCalendar: {
      type: "string",
      enum: [...REPORT_CALENDARS],
      description:
        "The calendar `from`/`to` are written in. Separate from `calendar`, which chooses the " +
        "buckets: a Persian panel can ask for 1405-01-01..1405-12-29 grouped Gregorian, or the " +
        "reverse. The answer's window is always echoed in Gregorian ISO days.",
    },
    format: { type: "string", enum: ["json", "csv"], default: "json" },
    refresh: {
      type: "string",
      enum: ["soft", "hard"],
      default: "soft",
      description: "`hard` bypasses the cache and repopulates it.",
    },
    compare: {
      type: "string",
      enum: ["none", "previous_period", "previous_year"],
      default: "none",
      description:
        "Run the same report over a comparison window and return both totals with the delta. " +
        "`previous_year` follows the report's calendar.",
    },
    ...paginationQueryProperties,
  },
} as const;

/**
 * How fresh the figures are (#407) — on EVERY answer, cached or not.
 *
 * Required rather than merely present, because the panel is built from a client
 * generated from this document: an optional `cachedAt` types as "may be
 * missing", and a screen that may omit "as at 09:14" eventually does. The
 * service has always filled all five (`RunReportOutput.cache`); the contract
 * now says so.
 */
const cacheMetaSchema = {
  type: "object",
  additionalProperties: false,
  required: ["cached", "cachedAt", "ageSeconds", "periodClosed", "ttlSeconds"],
  properties: {
    cached: { type: "boolean", description: "True when served from a stored answer." },
    cachedAt: {
      type: "string",
      format: "date-time",
      description:
        'The instant these figures were computed — the "as at" a screen shows beside them. ' +
        "On a fresh answer it is now.",
    },
    ageSeconds: { type: "integer", description: "Seconds since `cachedAt`." },
    periodClosed: {
      type: "boolean",
      description: "True when the window had closed, so the figures cannot change on their own.",
    },
    ttlSeconds: { type: "integer" },
  },
} as const;

const comparisonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    mode: { type: "string" },
    window: {
      type: "object",
      additionalProperties: false,
      properties: { from: { type: "string" }, to: { type: "string" } },
    },
    series: { type: "array", items: seriesSchema },
    deltas: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          key: { type: "string" },
          current: { type: "number" },
          previous: { type: "number" },
          delta: { type: "number" },
          percent: { type: ["number", "null"] },
        },
      },
    },
  },
} as const;

/**
 * One note against a report PERIOD (M59 T59.4, #402).
 *
 * A `Remark` row, so the attribution, the pinning and the threading are M37's
 * and are not reimplemented — which is also why `author` here is the same actor
 * reference every other admin surface renders.
 */
export const reportAnnotationSchema = namedSchema("ReportAnnotation", {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    reportKey: { type: "string" },
    granularity: { type: "string" },
    periodStart: { type: "string" },
    periodEnd: { type: "string" },
    authorId: { type: "string" },
    author: actorSchema,
    body: { type: "string" },
    isPinned: { type: "boolean" },
    threadRootId: { type: ["string", "null"] },
    parentId: { type: ["string", "null"] },
    createdAt: { type: "string" },
    updatedAt: { type: "string" },
    mentionsNotDelivered: {
      type: "array",
      items: { type: "string" },
      description:
        "Handles this note named that nobody was told about. A mention in a report annotation " +
        "notifies nobody today \u2014 the readability check behind mentions asks about a RECORD, " +
        "and a period is not one \u2014 so the author is told rather than left believing a " +
        "colleague was called.",
    },
  },
} as const);

export const reportAnnotationResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { annotation: reportAnnotationSchema },
} as const;

/**
 * Writing one.
 *
 * The PERIOD is named explicitly rather than derived from the window: a window
 * covers many periods and a note belongs to one of them, and guessing which
 * would attach it to whichever the engine happened to bucket first.
 */
export const createReportAnnotationBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["granularity", "periodStart", "periodEnd", "body"],
  properties: {
    granularity: { type: "string", enum: ["day", "month", "quarter", "year"] },
    periodStart: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", maxLength: 10 },
    periodEnd: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", maxLength: 10 },
    body: { type: "string", minLength: 1, maxLength: 4000 },
    parentId: { type: "string", maxLength: 64 },
    isPinned: { type: "boolean" },
  },
} as const;

export const updateReportAnnotationBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    body: { type: "string", minLength: 1, maxLength: 4000 },
    isPinned: { type: "boolean" },
  },
} as const;

export const runReportResponseSchema = namedSchema("ReportResult", {
  type: "object",
  additionalProperties: false,
  // Every field `RunReportOutput` guarantees (#407). `comparison` and
  // `annotations` are the live run route's additions, and a queued run's
  // result (`GET /admin/reports/runs/{id}`) carries neither.
  required: [
    "key",
    "label",
    "window",
    "granularity",
    "timeZone",
    "calendar",
    "filters",
    "columns",
    "rows",
    "series",
    "meta",
    "cache",
    "rowCount",
  ],
  properties: {
    key: { type: "string" },
    label: { type: "string", description: "In the request's language (#20 D14)." },
    labelKey: {
      type: ["string", "null"],
      description: "The message `label` came from; null when it is a literal.",
    },
    window: {
      type: "object",
      additionalProperties: false,
      required: ["from", "to"],
      properties: { from: { type: "string" }, to: { type: "string" } },
    },
    granularity: { type: "string" },
    timeZone: { type: "string" },
    calendar: { type: "string" },
    filters: openResponse(OPEN_REASON.filters),
    columns: { type: "array", items: columnSchema },
    rows: { type: "array", items: reportOutputSchema },
    series: { type: "array", items: seriesSchema },
    meta: reportOutputSchema,
    totalsByCurrency: {
      type: "array",
      items: reportOutputSchema,
      description:
        "Of a report of money: what the whole of it came to, a row per currency, never to be " +
        "added. A single total in `meta` is null once two currencies are in the window.",
    },
    cache: cacheMetaSchema,
    rowCount: { type: "integer" },
    comparison: comparisonSchema,
    // Fetched alongside the run and never CACHED with it: the figures for a
    // closed period cannot change and the notes about it can (M59 T59.4).
    annotations: { type: "array", items: reportAnnotationSchema },
    ...paginationMetaProperties,
  },
} as const);

/** A queued export, as this surface reports it (T43.3d). One shape with the forms export's (#1143). */
const transferJobSchema = transferJobHandleSchema;

/**
 * The 202 body — one of TWO things to come back for, and never both.
 *
 * `handle` is a heavy report's run (T43.1d): the aggregate is being computed
 * and the answer will land in the cache. `job` is an export (T43.3d): the file
 * is being built and will be collected through M42's signed link. They are
 * described on one schema rather than two status codes because the caller's
 * next move is the same in kind — poll the thing named — and the property that
 * is present says where.
 */
export const reportRunHandleSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    handle: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string" },
        key: { type: "string" },
        status: { type: "string", enum: ["queued", "running", "ready", "failed"] },
        reason: { type: "string" },
      },
    },
    job: transferJobSchema,
  },
} as const;

/** What `POST /admin/reports/:key/export` answers with. */
export const reportExportResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { job: transferJobSchema },
} as const;

/**
 * Requesting a report export (T43.3d).
 *
 * The window and the filters are the SAME vocabulary the run endpoint takes,
 * because an export is a run whose answer goes to a file — a second filter
 * vocabulary would be the thing that eventually disagrees with the report on
 * screen. `filters` is open because a report declares its own; every key in it
 * is validated against that declaration, and one the report does not declare is
 * refused rather than ignored.
 */
export const reportExportBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    format: { type: "string", enum: ["csv", "xlsx"], default: "csv" },
    // Shape-only for the same reason as the run querystring: existence is
    // checked in `windowCalendar`, not by ajv's Gregorian-only date format.
    from: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", maxLength: 10 },
    to: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", maxLength: 10 },
    granularity: { type: "string", enum: ["day", "month", "quarter", "year"] },
    // Derived from the union the resolver declares: widening `ReportCalendar`
    // widens this contract in the same commit, and nowhere else re-states it.
    calendar: { type: "string", enum: [...REPORT_CALENDARS] },
    windowCalendar: { type: "string", enum: [...REPORT_CALENDARS] },
    filters: openResponse(OPEN_REASON.filters),
    columns: {
      type: "array",
      // Bounded because every request input is (#532). The ceiling is well
      // above any report's declared column count and the length above any
      // column key, so neither is a bound a caller can meet by accident.
      maxItems: 200,
      items: { type: "string", maxLength: 80 },
      description:
        "The columns to write, or omit for the ones this caller may see. Naming a column that " +
        "identifies a person without the report's personal-column permission is refused, never " +
        "silently dropped.",
    },
    reason: {
      type: "string",
      minLength: 3,
      maxLength: 500,
      description:
        "Why the personal columns are being taken. Required when the export carries one, and " +
        "refused when it does not — a reason that is sometimes recorded and sometimes dropped " +
        "is a field nobody can rely on afterwards.",
    },
  },
} as const;

/** A handle read: the status, plus the result once it is ready. */
export const reportRunStatusResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    status: { type: "string", enum: ["queued", "running", "ready", "failed"] },
    reason: { type: "string" },
    result: runReportResponseSchema,
  },
} as const;

/**
 * The drill-through querystring (M59 T59.2).
 *
 * `additionalProperties: true` for the same reason the run schema has it: the
 * report's own declared FILTERS travel here too, because the records must be
 * computed over the same population the number was. Anything that is neither a
 * standard parameter nor a `cell.` key is validated against the report's
 * declaration, exactly as on a run.
 *
 * The cell arrives as `cell.<key>=<value>` rather than as a JSON blob, so it
 * survives a bookmark and reads in a log — and every key in it is checked
 * against the report's declared grouping keys, so an undeclared one is a 400
 * naming it rather than a silently widened cell.
 */
export const drillThroughQuerySchema = {
  type: "object",
  additionalProperties: true,
  required: ["measure", "at"],
  properties: {
    from: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", maxLength: 10 },
    to: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", maxLength: 10 },
    granularity: { type: "string", enum: ["day", "month", "quarter", "year"] },
    calendar: { type: "string", enum: [...REPORT_CALENDARS] },
    windowCalendar: { type: "string", enum: [...REPORT_CALENDARS] },
    measure: {
      type: "string",
      description: "Which of the report's declared drillable measures the cell was opened on.",
    },
    at: {
      type: "string",
      minLength: 1,
      maxLength: 40,
      description:
        "The `cache.cachedAt` the summary carried. REQUIRED: the records are bound to that " +
        "moment or the drill-through refuses, and an optional binding is one a caller forgets " +
        "— which produces exactly the silent 'as at now' answer under an older number that " +
        "this endpoint exists to prevent.",
    },
    ...paginationQueryProperties,
  },
} as const;

/**
 * What a drill-through answers with.
 *
 * `reconstructed: false` is a SUPPORTED outcome on this same shape, not an
 * error and not a 500: `records` is empty, `total` is zero and `reason` says
 * which check failed. The panel renders "this figure is from 09:14 and the
 * records behind it can no longer be reconstructed for that moment" — which is
 * the honest answer, and a better one than a fresh list under an old number.
 */
export const drillThroughResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string" },
    cell: reportOutputSchema,
    measure: { type: "string" },
    asAt: {
      type: "string",
      description: "The moment the records are true for — always the summary's own.",
    },
    reconstructed: { type: "boolean" },
    reason: {
      type: "string",
      enum: ["summary_unavailable", "figures_disagree"],
      description:
        "`summary_unavailable`: the cached answer that figure came from has expired, been " +
        "invalidated or was written at another moment. `figures_disagree`: the records " +
        "recompute to something other than the cell claimed, so the world moved in between.",
    },
    value: { type: ["number", "null"], description: "The cell's figure, when it could be read." },
    note: {
      type: "string",
      description:
        "Present only when `reconstructed` is false: the refusal in the caller's language, " +
        "naming the moment the figure is from. A panel may render it as it stands.",
    },
    columns: { type: "array", items: columnSchema },
    records: { type: "array", items: reportOutputSchema },
    ...paginationMetaProperties,
  },
} as const;
