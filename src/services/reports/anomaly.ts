import { namedInRefusal } from "../../i18n/filter-labels.js";
import { BadRequestError } from "../../utils/app-error.js";
import { comparableMeta, comparisonWindow } from "./series.js";
import { runReport } from "./report.service.js";
import type { PeriodOptions } from "./period.js";
import type { ReportActor, ReportDefinition, ReportWindow } from "./types.js";

/**
 * Anomaly alerts on the existing scheduler (M59 T59.3, #403).
 *
 * ## What an anomaly is here, and what it deliberately is not
 *
 * A DECLARED comparison against a DECLARED band. The operator names the metric,
 * names the window to compare against, and names how far it may move. There is
 * no learned baseline, no standard-deviation model and no seasonality (D59.2),
 * and that is a decision rather than a first version.
 *
 * A statistical band needs history the instance does not have — a shop in its
 * first quarter has none at all — and on real retail data it fires every
 * December, on every promotion, and on the week a product launches. An alert
 * that cries wolf is muted in week two, and a muted alert is worse than one that
 * never existed, because everybody believes it is watching.
 *
 * ## Why the band is a PERCENTAGE and an absolute band is refused by name
 *
 * The metrics a report exposes arrive in one `meta` object mixing minor-unit
 * money, plain counts and percentages. "Alert below 100" has no unit until you
 * know which metric it is about and, for money, which currency — and a
 * threshold whose unit is ambiguous is the one kind that must not exist. A
 * percentage of the declared comparison window is unit-free, reads identically
 * for revenue in cents and for order counts, and is expressed in the same
 * vocabulary as the baseline it is a percentage of.
 *
 * So `belowAbsolute` is refused at WRITE time, by name, rather than accepted and
 * interpreted later. That is the difference between a decision and a default.
 *
 * ## Why the metric is declared on the report
 *
 * A rule naming a metric the report does not produce is a band that evaluates
 * nothing, and it fails in the direction that matters: silently. So a report
 * declares `alertMetrics` — the numeric `meta` keys a schedule may watch — and a
 * rule naming anything else is refused when it is written rather than being a
 * quiet no-op for a year. A report that declares none accepts no anomaly rule at
 * all, which makes the feature available exactly where somebody has thought
 * about which of its numbers means something.
 */

/** What one firing's rule concluded. Mirrors `ReportScheduleRun.anomalyOutcome`. */
export const ANOMALY_OUTCOMES = [
  /** Evaluated, and the metric sat inside the band. Nothing sent. */
  "INSIDE_BAND",
  /** The comparison window produced no figure to compare against. Nothing sent. */
  "NO_BASELINE",
  /** Outside the band, and this is the firing that said so. */
  "ALERTED",
  /** Still outside, and the previous firing already alerted. Nothing sent. */
  "STILL_OUTSIDE",
  /** Back inside after having been outside — the state that re-arms the alert. */
  "RECOVERED",
  /** The report no longer produces the metric the rule names. Nothing sent. */
  "METRIC_MISSING",
  /** The report has left the registry entirely. Nothing sent. */
  "REPORT_GONE",
] as const;
export type AnomalyOutcome = (typeof ANOMALY_OUTCOMES)[number];

/** The outcomes that mean "the metric is outside its band right now". */
const OUTSIDE: ReadonlySet<string> = new Set<AnomalyOutcome>(["ALERTED", "STILL_OUTSIDE"]);

export const ANOMALY_COMPARISONS = ["previous_period", "previous_year"] as const;
export type AnomalyComparison = (typeof ANOMALY_COMPARISONS)[number];

/**
 * How a continuing anomaly re-alerts (AC 4).
 *
 * One value today, and it is a union rather than a boolean so that adding a
 * decaying repeat later is a new member rather than a second field that has to
 * agree with this one.
 *
 * `once_until_recovered`: the firing that first leaves the band alerts; every
 * firing that stays outside records `STILL_OUTSIDE` and sends nothing; the
 * firing that comes back inside records `RECOVERED` and re-arms. **An alert that
 * repeats on every run is turned off, and then it is worse than never having
 * existed** — so the default is the quiet one, and the recovery is what makes it
 * safe to be quiet.
 */
export const ANOMALY_RE_ALERTS = ["once_until_recovered"] as const;
export type AnomalyReAlert = (typeof ANOMALY_RE_ALERTS)[number];

export interface AnomalyBand {
  /** Alert when the metric falls more than this many percent below the baseline. */
  belowPercent?: number;
  /** Alert when it rises more than this many percent above it. */
  abovePercent?: number;
}

export interface AnomalyRule {
  metric: string;
  comparison: AnomalyComparison;
  band: AnomalyBand;
  reAlert: AnomalyReAlert;
}

const RULE_KEYS = new Set(["metric", "comparison", "band", "reAlert"]);
const BAND_KEYS = new Set(["belowPercent", "abovePercent"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate a rule against the report it is written for.
 *
 * Runs at WRITE time and again at every run, which is the discipline
 * `ReportSchedule.filters` already carries and for the same stated reason: a
 * declaration checked only once keeps being applied by a row nobody re-reads.
 * An anomaly rule is the sharper case, because a rule that has quietly stopped
 * matching its report does not fail — it simply never alerts.
 *
 * `null` is legal and means the ordinary thing: this schedule delivers a file
 * and alerts on nothing.
 */
export function validateAnomalyRule(def: ReportDefinition, raw: unknown): AnomalyRule | null {
  if (raw === null || raw === undefined) return null;
  if (!isPlainObject(raw)) {
    throw new BadRequestError({ messageKey: "report_schedule.anomaly_rule_invalid" });
  }
  for (const key of Object.keys(raw)) {
    if (!RULE_KEYS.has(key)) {
      // Named rather than ignored. This is also where `belowAbsolute` and every
      // other well-meant alternative shape is refused — see the note above on
      // why an absolute band cannot exist here.
      throw new BadRequestError({
        messageKey: "report_schedule.anomaly_unknown_field",
        params: { field: key },
      });
    }
  }

  const metrics = def.alertMetrics ?? [];
  if (metrics.length === 0) {
    throw new BadRequestError({
      messageKey: "report_schedule.anomaly_not_supported",
      ...namedInRefusal({ report: def }),
      details: { report: def.key },
    });
  }
  const metric = raw.metric;
  const words = def.alertMetricLabels ?? {};
  if (typeof metric !== "string" || !metrics.includes(metric)) {
    throw new BadRequestError({
      messageKey: "report_schedule.anomaly_unknown_metric",
      params: { metrics: metrics.map((key) => words[key]?.label ?? key).join(", ") },
      // In the reader's language where every one has a message.
      ...(metrics.every((key) => words[key]?.labelKey)
        ? { terms: { metrics: metrics.map((key) => words[key]!.labelKey!) } }
        : {}),
      details: { report: def.key, metrics },
    });
  }

  const comparison = raw.comparison;
  if (typeof comparison !== "string" || !ANOMALY_COMPARISONS.includes(comparison as never)) {
    throw new BadRequestError({
      messageKey: "report_schedule.anomaly_unknown_comparison",
      params: { comparisons: ANOMALY_COMPARISONS.join(", ") },
    });
  }

  const reAlert = raw.reAlert;
  if (typeof reAlert !== "string" || !ANOMALY_RE_ALERTS.includes(reAlert as never)) {
    throw new BadRequestError({
      messageKey: "report_schedule.anomaly_unknown_re_alert",
      params: { behaviours: ANOMALY_RE_ALERTS.join(", ") },
    });
  }

  const band = raw.band;
  if (!isPlainObject(band)) {
    throw new BadRequestError({ messageKey: "report_schedule.anomaly_band_invalid" });
  }
  for (const key of Object.keys(band)) {
    if (!BAND_KEYS.has(key)) {
      throw new BadRequestError({
        messageKey: "report_schedule.anomaly_unknown_field",
        params: { field: `band.${key}` },
      });
    }
  }
  const bounds: AnomalyBand = {};
  for (const key of ["belowPercent", "abovePercent"] as const) {
    const value = band[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      throw new BadRequestError({
        messageKey: "report_schedule.anomaly_band_invalid",
      });
    }
    bounds[key] = value;
  }
  if (bounds.belowPercent === undefined && bounds.abovePercent === undefined) {
    // A band with no edge is a rule that can never fire, which is the same
    // silence as no rule at all and much harder to notice.
    throw new BadRequestError({ messageKey: "report_schedule.anomaly_band_empty" });
  }

  return {
    metric,
    comparison: comparison as AnomalyComparison,
    band: bounds,
    reAlert: reAlert as AnomalyReAlert,
  };
}

export interface AnomalyEvaluation {
  outcome: AnomalyOutcome;
  /** Present once both figures were read. */
  current?: number;
  baseline?: number;
  /** The signed percentage move from the baseline. */
  percent?: number;
  /** Which edge was crossed — for the message, and for nothing else. */
  direction?: "below" | "above";
  /** In words, for `ReportScheduleRun.reason`. */
  detail: string;
}

/**
 * Evaluate one schedule's rule for one firing.
 *
 * The comparison window is the SAME window one cycle back, computed by
 * `comparisonWindow` — the helper the run endpoint's `compare=` already uses, so
 * an operator who checks the alert against the panel's own comparison sees the
 * same two numbers rather than two defensible ones.
 *
 * The runs go through `runReport` as the schedule's CREATOR, whose continued
 * authority is what keeps the schedule alive at all and has already been
 * re-checked by the caller. The recipients' own permissions gate who is told,
 * separately — an alert must not deliver a figure to somebody who could not run
 * the report that produced it.
 */
export async function evaluateAnomaly(opts: {
  def: ReportDefinition;
  rule: AnomalyRule;
  window: ReportWindow;
  period: PeriodOptions;
  granularity?: string;
  filters: Record<string, unknown>;
  actor: ReportActor;
  /** What the previous firing of this schedule concluded, or null for the first. */
  previousOutcome: string | null;
  now: Date;
}): Promise<AnomalyEvaluation> {
  const previous = comparisonWindow(opts.window, opts.rule.comparison, opts.period);
  if (!previous) {
    return { outcome: "NO_BASELINE", detail: "the comparison window could not be computed" };
  }

  const run = (window: ReportWindow) =>
    runReport(
      {
        key: opts.def.key,
        from: window.fromDay,
        to: window.toDay,
        ...(opts.granularity ? { granularity: opts.granularity as never } : {}),
        calendar: opts.period.calendar,
        filters: opts.filters,
      },
      opts.actor,
      opts.now,
    );

  const [currentRun, baselineRun] = await Promise.all([run(opts.window), run(previous)]);
  const { current: currentMeta, previous: baselineMeta } = comparableMeta(
    currentRun.meta,
    baselineRun.meta,
  );

  const current = currentMeta[opts.rule.metric];
  const baseline = baselineMeta[opts.rule.metric];
  if (current === undefined && opts.rule.metric in currentRun.meta) {
    return {
      outcome: "NO_BASELINE",
      detail: `"${opts.rule.metric}" settled in more than one currency across the two windows, and two currencies are not compared`,
    };
  }
  if (current === undefined) {
    // The rule was legal when it was written and the report has changed since.
    // Recorded rather than thrown: one stale schedule must not fail a sweep.
    return {
      outcome: "METRIC_MISSING",
      detail: `the report no longer produces "${opts.rule.metric}"`,
    };
  }
  if (baseline === undefined || baseline === 0) {
    // 🔴 A new shop has no month before its first, and a new product has no
    // week before its launch. Dividing by that would read as an infinite rise
    // and alert on every one of them — which is how an alerting feature is
    // switched off in its first month. Recorded so the silence is
    // distinguishable from the quiet case below, which sends nothing too.
    return {
      outcome: "NO_BASELINE",
      current,
      detail: `the ${opts.rule.comparison} window has no "${opts.rule.metric}" to compare against`,
    };
  }

  const percent = Math.round(((current - baseline) / baseline) * 10000) / 100;
  const { belowPercent, abovePercent } = opts.rule.band;
  let direction: "below" | "above" | null = null;
  if (belowPercent !== undefined && percent <= -belowPercent) direction = "below";
  if (abovePercent !== undefined && percent >= abovePercent) direction = "above";

  const wasOutside = opts.previousOutcome !== null && OUTSIDE.has(opts.previousOutcome);
  if (!direction) {
    // Two distinct quiet outcomes, and the distinction is what re-arms the
    // alert: coming back inside is an event, staying inside is not.
    return wasOutside
      ? {
          outcome: "RECOVERED",
          current,
          baseline,
          percent,
          detail: `"${opts.rule.metric}" is back inside its band at ${percent}%`,
        }
      : {
          outcome: "INSIDE_BAND",
          current,
          baseline,
          percent,
          detail: `"${opts.rule.metric}" moved ${percent}%, inside its band`,
        };
  }

  const detail = `"${opts.rule.metric}" moved ${percent}% against the ${opts.rule.comparison} window (${baseline} → ${current})`;
  return wasOutside
    ? { outcome: "STILL_OUTSIDE", current, baseline, percent, direction, detail }
    : { outcome: "ALERTED", current, baseline, percent, direction, detail };
}
