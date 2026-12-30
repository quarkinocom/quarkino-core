import { loadEntryDepth } from "../../../repositories/reports/content-depth.repository.js";
import { COMPLETION_DEPTH, completionRate, MIN_DEPTH_SAMPLES } from "../../content/visit-depth.js";
import { defineReport } from "../define.js";
import { QUEUE_PRIORITY } from "../report-jobs.js";
import type { ReportDefinition, ReportRow } from "../types.js";

/**
 * Do they finish it? (M66 T66.2, #427)
 *
 * ## 🔴 A completion rate, deliberately not an average
 *
 * D66.2b, and it is the decision the whole report is built on. Reading depth is
 * **bimodal**: people leave in ten seconds or read to the end, and few stop in
 * the middle. A mean over that population describes nobody — half at 5% and
 * half at 95% averages to 50%, a figure no reader experienced, handed to an
 * editor as "average depth" and acted on as if it were typical.
 *
 * So the headline is _what share of readers reached `COMPLETION_DEPTH`_. It
 * answers the question an editor actually asks, it shows both peaks instead of
 * hiding them between, and it is honest at the cost of being one number less
 * tidy. The median is carried as a footnote because a single figure is
 * sometimes unavoidable, and a median is the least misleading one available.
 *
 * ## What the numbers are, and what they are not
 *
 * `meta.basis` says this in the response rather than leaving it to be inferred:
 *
 * - **Human reads only.** A read classified as a program is excluded, and a
 *   read that was never classified is **not counted as human** (D66.5) — the
 *   same rule `bot_visits` follows.
 * - **Measured reads only.** A depth exists only if the reader's browser sent a
 *   beacon, which an ad blocker, a crashed tab or a closed laptop all prevent.
 *   `depthSamples` is therefore smaller than `visits`, and the gap is the
 *   measurement's coverage rather than a set of readers who bounced.
 * - 🔴 **Suppressed below `MIN_DEPTH_SAMPLES`.** A rate over three readers is
 *   not a weak measurement, it is a different kind of statement — and "two of
 *   three" reads as 67% exactly as loudly as 67% over three hundred. The sample
 *   count is always shown, so "not enough readers yet" stays distinguishable
 *   from "nobody finished".
 */
const contentReadingDepth: ReportDefinition = defineReport({
  key: "content.reading_depth",
  label: "Reading depth",
  labelKey: "content_report.content_reading_depth.label",
  description:
    "What share of readers reach the end of an entry, per entry per locale.\n\n" +
    "A COMPLETION RATE, not an average depth. Reading is bimodal — readers leave early or " +
    "finish — and a mean over that population reports a middle nobody experienced. The rate " +
    "answers the question an editor asks: do they finish this?\n\n" +
    "Counts human reads that reported a depth. A read classified as a program is excluded, and " +
    "one that was never classified is not counted as human. A depth exists only when the " +
    "reader's browser sent a beacon, so the sample is smaller than the visit count and the " +
    "difference is this measurement's coverage.\n\n" +
    "The rate is suppressed below the declared sample floor; the sample count is always shown, " +
    "so too few readers stays distinguishable from nobody finishing.",
  descriptionKey: "content_report.content_reading_depth.description",
  category: "operations",
  // `content_types.report`, not a permission of its own: entry permissions are
  // computed per TYPE at read time, so a report that crosses every type cannot
  // be gated by any of them. It sits on the resource that owns the types, which
  // is where the block-usage report sits and for the same reason.
  permission: "content_types.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      entryId: {
        type: "string",
        label: "Entry",
        labelKey: "content_report.filter.entry.label",
        description: "Only this entry.",
        descriptionKey: "content_report.filter.entry.description",
      },
      locale: {
        type: "string",
        label: "Language",
        labelKey: "content_report.filter.language.label",
        description: "Only this language.",
        descriptionKey: "content_report.filter.language.description",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 1000,
        default: 200,
        label: "Number of rows",
        labelKey: "content_report.filter.limit.label",
        description: "The most rows the report shows.",
        descriptionKey: "content_report.filter.limit.description",
      },
    },
  },
  defaultRangeDays: 30,
  granularities: ["day", "month", "quarter", "year"],
  cachePolicy: { dataset: "inventory", openPeriodTtlSeconds: 60 * 15 },
  scope: {
    kind: "unscoped",
    reason:
      "`EntryVisitDaily` carries no organisation column — it is keyed by entry, locale and " +
      "day, and the entry is what belongs to an organisation. Narrowing here would suggest a " +
      "scope the model does not have; the entry filter is how a caller reaches one tenant's " +
      "content.",
  },
  queuePriority: QUEUE_PRIORITY.Merchandising,
  columns: [
    { key: "title", label: "Entry", labelKey: "content_report.field.entry", type: "text" },
    { key: "locale", label: "Locale", labelKey: "content_report.field.locale", type: "text" },
    { key: "visits", label: "Reads", labelKey: "content_report.field.reads", type: "integer" },
    {
      key: "depthSamples",
      label: "Measured",
      labelKey: "content_report.field.measured",
      type: "integer",
    },
    {
      key: "completedReads",
      label: "Finished",
      labelKey: "content_report.field.finished",
      type: "integer",
    },
    {
      key: "completionRate",
      label: "Finished %",
      labelKey: "content_report.field.finished_pct",
      type: "number",
    },
    {
      key: "medianScrollDepth",
      label: "Median depth",
      labelKey: "content_report.field.median_depth",
      type: "number",
    },
  ],
  async run(ctx) {
    const rows = await loadEntryDepth({
      from: ctx.window.from,
      to: ctx.window.to,
      entryId: ctx.filters.entryId as string | undefined,
      locale: ctx.filters.locale as string | undefined,
      limit: (ctx.filters.limit as number | undefined) ?? 200,
    });

    const reportRows: ReportRow[] = rows.map((row) => ({
      title: row.title,
      locale: row.locale,
      visits: row.visits,
      depthSamples: row.depthSamples,
      completedReads: row.completedReads,
      // null, not 0, below the floor. A zero would be read as "nobody
      // finished", which is the one thing this must not be mistaken for.
      completionRate: completionRate(row.completedReads, row.depthSamples),
      medianScrollDepth: row.medianScrollDepth,
    }));

    const measured = rows.reduce((sum, row) => sum + row.depthSamples, 0);
    const read = rows.reduce((sum, row) => sum + row.visits, 0);

    return {
      rows: reportRows,
      meta: {
        // The basis, stated the way the existing reports state theirs.
        basis: "human reads that reported a depth; unclassified reads are not counted as human",
        completionDepth: COMPLETION_DEPTH,
        minimumSamples: MIN_DEPTH_SAMPLES,
        suppressedRows: reportRows.filter((row) => row.completionRate === null).length,
        measuredReads: measured,
        totalReads: read,
        // Coverage, as a figure rather than a caveat: an editor reading a
        // completion rate needs to know it describes a fifth of the audience.
        coveragePercent: read === 0 ? null : Math.round((measured / read) * 1000) / 10,
        medianIsOfDailyMedians: true,
      },
    };
  },
});

export const contentDepthReports: ReportDefinition[] = [contentReadingDepth];
