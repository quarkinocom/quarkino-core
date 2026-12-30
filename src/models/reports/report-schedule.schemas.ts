import { disabledReasonKeyProperties, reasonKeyProperties } from "../export/export.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import {
  actorSchema,
  OPEN_REASON,
  openResponse,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { namedSchema } from "../named-schema.js";

/**
 * AJV schemas for scheduled report delivery (M43 T43.3c).
 *
 * `filters` is open for the reason the run endpoint's querystring is: a report
 * declares its own filters, and every key here is validated against THAT
 * declaration — at write time and again at every firing. One the report does
 * not declare is refused naming it, never ignored.
 *
 * `recipientIds` is a list of ACCOUNTS and there is deliberately no address
 * field anywhere on this surface. A schedule that accepted an address would be
 * a standing pipe out of the building that no permission check covers, and the
 * bound has to be structural rather than a validation somebody can widen.
 */
const CADENCES = ["DAILY", "WEEKLY", "MONTHLY"] as const;

/**
 * The anomaly rule, or null (M59 T59.3, #403).
 *
 * A DECLARED comparison against a DECLARED band, and there is no learned
 * baseline: a statistical model needs history a new instance does not have, and
 * on real retail data it fires every December and on every promotion. An alert
 * that cries wolf is muted in week two, and a muted alert is worse than none.
 *
 * The band is a PERCENTAGE of the comparison window, and an absolute one is
 * refused by name. The metrics a report exposes are minor-unit money, plain
 * counts and percentages in one object, so "alert below 100" has no unit until
 * you know which metric and which currency — and an ambiguous threshold is the
 * one kind that must not exist.
 *
 * The metric must be one the report DECLARES as alertable (`alertMetrics` on
 * its definition). A report that declares none accepts no rule at all: a band
 * on a figure nobody chose is a rule that quietly evaluates nothing.
 */
const anomalyRuleSchema = namedSchema("ReportAnomalyRule", {
  type: ["object", "null"],
  additionalProperties: false,
  required: ["metric", "comparison", "band", "reAlert"],
  properties: {
    metric: {
      type: "string",
      maxLength: 64,
      description:
        "One of the report's declared alertable metrics; `GET /admin/reports` publishes them.",
    },
    comparison: {
      type: "string",
      enum: ["previous_period", "previous_year"],
      description: "The window this one is measured against — the same window one cycle back.",
    },
    band: {
      type: "object",
      additionalProperties: false,
      properties: {
        // Bounded at 100 because a figure cannot fall more than all the way.
        belowPercent: { type: "number", exclusiveMinimum: 0, maximum: 100 },
        // No such natural ceiling upward — revenue doubling is +100% and
        // tripling is +200% — so the bound is a judgement, and it is here
        // rather than absent for the reason the description below already
        // gives about the empty band: a band of a million percent can never
        // fire, which is the same silence as no rule and much harder to
        // notice. A hundredfold move is not a band, it is a mute switch.
        abovePercent: { type: "number", exclusiveMinimum: 0, maximum: 10_000 },
      },
      description:
        "How far the metric may move before it is an anomaly, as a percentage of the " +
        "comparison window. At least one edge; a band with neither can never fire, which is " +
        "the same silence as no rule and much harder to notice \u2014 and neither can a band " +
        "so wide nothing reaches it, which is why the upward edge is capped at 10,000%.",
    },
    reAlert: {
      type: "string",
      enum: ["once_until_recovered"],
      description:
        "How a CONTINUING anomaly behaves. `once_until_recovered`: the firing that leaves the " +
        "band alerts, every firing that stays outside is silent, and the firing that comes " +
        "back inside re-arms it. An alert that repeats on every run is turned off, and then it " +
        "is worse than never having existed.",
    },
  },
} as const);

const scheduleBodyProperties = {
  name: { type: "string", minLength: 1, maxLength: 120 },
  reportKey: { type: "string", minLength: 1, maxLength: 120 },
  filters: openResponse(OPEN_REASON.filters),
  granularity: { type: ["string", "null"], enum: ["day", "month", "quarter", "year", null] },
  // Derived from the resolver's union, plus the explicit "follow the
  // instance" null.
  calendar: { type: ["string", "null"], enum: [...REPORT_CALENDARS, null] },
  rangeDays: {
    type: ["integer", "null"],
    minimum: 1,
    maximum: 3650,
    description: "How many days back the window reaches, or null for the report's own default.",
  },
  cadence: { type: "string", enum: CADENCES },
  sendAtMinute: {
    type: "integer",
    minimum: 0,
    maximum: 1439,
    default: 360,
    description:
      "Minutes past midnight IN THE REPORTING TIMEZONE (`reports_timezone`), not UTC — a " +
      "report's day boundary follows the shop's zone and a schedule has to agree with it.",
  },
  // 🔴 Neither of these is required, and neither is refused. Both said so until
  // W7.8 (#999), and the code has always done the other thing: the controller
  // defaults the one the cadence uses and NULLS the other, so a WEEKLY body
  // with no `dayOfWeek` is a 201 on Mondays and a WEEKLY body carrying
  // `dayOfMonth` is a 201 with it dropped. The nulling is deliberate and
  // `inputFrom` argues for it — the database refuses a WEEKLY row carrying a
  // day of the month, and a caller who sent both is better told what they got
  // than refused on a constraint whose message names a check.
  //
  // The descriptions are what changed, not the behaviour, because the sentence
  // was the defect: a client generated from this document would validate a body
  // this API accepts, and a reviewer would believe a validation exists that
  // does not. The conditional default cannot be a JSON Schema `default` — that
  // keyword has no way to say "only when `cadence` is WEEKLY", and AJV would
  // fill it for every cadence — so it is stated in prose, where it is true.
  dayOfWeek: {
    type: ["integer", "null"],
    minimum: 0,
    maximum: 6,
    description:
      "0 (Sunday) to 6. Read only when `cadence` is `WEEKLY`, where omitting it selects 1 " +
      "(Monday, the ISO-8601 week start); under any other cadence it is ignored and stored as " +
      "null, and the response shows the null.",
  },
  dayOfMonth: {
    type: ["integer", "null"],
    minimum: 1,
    maximum: 28,
    description:
      "1 to 28. Read only when `cadence` is `MONTHLY`, where omitting it selects 1; under any " +
      "other cadence it is ignored and stored as null, and the response shows the null. Capped " +
      "at 28 because a schedule set to the 31st would silently skip February.",
  },
  format: { type: "string", enum: ["CSV", "XLSX"], default: "CSV" },
  anomalyRule: anomalyRuleSchema,
  recipientIds: {
    type: "array",
    items: { type: "string", maxLength: 64 },
    minItems: 1,
    maxItems: 50,
    description:
      "The accounts that receive it. Each must itself be permitted to run the report — a " +
      "schedule may not send somebody figures they could not have asked for.",
  },
} as const;

export const createReportScheduleBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "reportKey", "cadence", "recipientIds"],
  properties: scheduleBodyProperties,
} as const;

export const updateReportScheduleBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "reportKey", "cadence", "recipientIds"],
  properties: {
    ...scheduleBodyProperties,
    anomalyRule: {
      ...anomalyRuleSchema,
      description:
        "The alert. Left out, the stored one stays; null removes it. Every other field is " +
        "written whole, and a field left out takes its default.",
    },
  },
} as const;

export const toggleReportScheduleBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["enabled"],
  properties: { enabled: { type: "boolean" } },
} as const;

export const reportScheduleIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: { type: "string" } },
} as const;

const scheduleSchema = namedSchema("ReportSchedule", {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    organization: {
      type: "object",
      additionalProperties: false,
      properties: { id: { type: "string" }, name: { type: "string" } },
      required: ["id", "name"],
      description:
        "Whose schedule it is. One of another organisation than the acting one is read here by " +
        "whoever reads its report everywhere, and changed only by acting in it.",
    },
    reportKey: { type: "string" },
    filters: openResponse(OPEN_REASON.filters),
    granularity: { type: ["string", "null"] },
    calendar: { type: ["string", "null"] },
    rangeDays: { type: ["integer", "null"] },
    cadence: { type: "string" },
    sendAtMinute: { type: "integer" },
    dayOfWeek: { type: ["integer", "null"] },
    dayOfMonth: { type: ["integer", "null"] },
    format: { type: "string" },
    anomalyRule: anomalyRuleSchema,
    isEnabled: { type: "boolean" },
    disabledAt: { type: ["string", "null"] },
    disabledReason: { type: ["string", "null"] },
    ...disabledReasonKeyProperties,
    createdById: { type: "string" },
    // The id STAYS and the object is additive (#545): a panel listing
    // schedules shows who set each one up, and "who is still vouching for this
    // standing disclosure" is the question this surface is most often opened
    // to answer.
    createdBy: actorSchema,
    lastRunAt: { type: ["string", "null"] },
    // How the newest finished firing went (#134), or null before the first.
    // `lastRunAt` only moves when something was sent; this also shows a firing
    // that was skipped or failed, which is the one an operator needs to see.
    lastRun: {
      type: ["object", "null"],
      additionalProperties: false,
      properties: {
        status: { type: "string" },
        finishedAt: { type: "string" },
        errorKey: { type: ["string", "null"] },
        reason: { type: ["string", "null"] },
        ...reasonKeyProperties,
        delivered: { type: "integer" },
        refused: { type: "integer" },
      },
    },
    nextRunAt: { type: "string" },
    recipients: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: { userId: { type: "string" }, email: { type: "string" } },
      },
    },
  },
} as const);

export const reportScheduleResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { schedule: scheduleSchema },
} as const;

export const reportScheduleListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { schedules: { type: "array", items: scheduleSchema }, ...paginationMetaProperties },
} as const;

export const reportScheduleListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    enabled: {
      type: "boolean",
      description: "Only schedules that are on, or off. Left out, both.",
    },
    ...paginationQueryProperties,
  },
} as const;

export const reportScheduleRunsResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    runs: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          id: { type: "string" },
          dueAt: { type: "string" },
          status: { type: "string" },
          reason: { type: ["string", "null"] },
          ...reasonKeyProperties,
          delivered: { type: "integer" },
          refused: { type: "integer" },
          startedAt: { type: ["string", "null"] },
          finishedAt: { type: ["string", "null"] },
        },
      },
    },
    ...paginationMetaProperties,
  },
} as const;

export const reportScheduleRunsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...paginationQueryProperties },
} as const;
