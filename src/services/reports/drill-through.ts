import { BadRequestError, ForbiddenError, NotFoundError } from "../../utils/app-error.js";
import { resolvePage, type PageRequest } from "../../utils/pagination.js";
import { holdsReportPermission } from "./permission.js";
import { getCachedReport } from "./report-cache.js";
import { prepareRun, scopeInputFor, scopeWhereFor, type RunReportInput } from "./report.service.js";
import type {
  ReportActor,
  ReportCell,
  ReportColumn,
  ReportDefinition,
  ReportDrillThrough,
  ReportRow,
} from "./types.js";

/**
 * Opening the records behind a number (M59 T59.2, #399).
 *
 * ## The property this module exists to hold
 *
 * 🔴 **A drill-through never contradicts the number it was opened from.** Not
 * "rarely", not "unless the data moved" — never. A cell reading 43 that opens
 * onto 41 orders is worse than no drill-through at all, because it destroys
 * confidence in the detail AND in the summary, and an operator cannot tell
 * which of the two was wrong.
 *
 * That is not achievable by being careful with a query, because the two numbers
 * are computed at different instants. It is achievable by CHECKING, and
 * refusing when the check fails.
 *
 * ## How the check works
 *
 * The caller's number came from a cached answer written at some `cachedAt` —
 * a value the run response carries on every response, cached or fresh
 * (`report.service.ts` populates it on an uncached run too). The caller sends
 * it back. This module then:
 *
 *   1. resolves the SAME cache key the summary run resolved — same report,
 *      window, filters, granularity, calendar, organisation and scope, because
 *      `prepareRun` is the one function that builds it;
 *   2. reads that entry and refuses unless it is still there AND its `cachedAt`
 *      is the one the caller named — a different one is a different answer, and
 *      a missing one is an answer that can no longer be spoken for;
 *   3. finds the row whose declared grouping keys match the opened cell, and
 *      reads the measure out of it. That is N, the number on the screen;
 *   4. recomputes the records now, and compares what they sum to against N.
 *
 * Equal, and the records ARE the records behind that number: served, stamped
 * `asAt` the summary's own moment. Unequal, and something moved in between:
 * refused, saying so.
 *
 * ## Why the refusal is a feature
 *
 * It fires exactly when somebody is investigating something that moved, which
 * is the only occasion anybody opens a drill-through. Answering "as at now"
 * under a number from twenty minutes ago passes every manual test — the cache
 * is warm and the data has not moved — and is wrong in precisely the case the
 * feature was built for. It is also the outcome that will look like a bug in a
 * bug report. It is not one. **A report that admits a limit keeps the trust
 * that a report which guesses loses.**
 *
 * ## What is deliberately NOT done
 *
 * The record ids are not stored with the number (D59.1). `meta` is cached with
 * the result, so storing them would multiply every cached answer by the size of
 * the sets behind it, and the stored set would go stale on the next write while
 * still looking authoritative. Recomputation plus a check is smaller and
 * honest; storage is bigger and quietly wrong.
 */

/** Why a drill-through could not be bound to the number it was opened from. */
export type DrillRefusalReason =
  /** The summary's cached answer is gone, or was written at a different moment. */
  | "summary_unavailable"
  /** The records recompute to a different figure than the cell claimed. */
  | "figures_disagree";

export interface DrillThroughInput extends PageRequest {
  key: string;
  from?: string;
  to?: string;
  granularity?: RunReportInput["granularity"];
  calendar?: RunReportInput["calendar"];
  windowCalendar?: RunReportInput["windowCalendar"];
  filters?: Record<string, unknown>;
  /** The grouping-key values identifying the opened cell. */
  cell: Record<string, ReportCell>;
  /** Which declared measure was opened. */
  measure: string;
  /**
   * The `cache.cachedAt` the summary carried — REQUIRED.
   *
   * Not optional with a fresh fallback, deliberately. An optional binding is a
   * binding a caller forgets, and forgetting it produces exactly the silent
   * "as at now" answer this whole module exists to prevent. Every run response
   * carries the value, so there is no caller that cannot supply it.
   */
  at: string;
}

export interface DrillThroughOutput {
  key: string;
  cell: Record<string, ReportCell>;
  measure: string;
  /** The moment the served records are true for — always the summary's own. */
  asAt: string;
  /**
   * Whether the records could be bound to that moment. FALSE is a supported
   * outcome with its own shape, not an error: `records` is empty, `total` is
   * zero, and `reason` says which of the two checks failed.
   */
  reconstructed: boolean;
  reason?: DrillRefusalReason;
  /** The cell's figure, when the summary could still be read. */
  value: number | null;
  columns: ReportColumn[];
  records: ReportRow[];
  total: number;
  page: number;
  pageSize: number;
}

/** The report's drill-through, or a clean refusal (AC 10). */
function requireDrillThrough(def: ReportDefinition): ReportDrillThrough {
  // Absence is the default: a report that offers nothing declares nothing, and
  // needs no field to say so (D59.4).
  if (!def.drillThrough) {
    throw new NotFoundError({
      messageKey: "report.drill_through_unavailable",
      params: { report: def.key },
    });
  }
  return def.drillThrough;
}

/**
 * 🔒 May this caller read the RECORDS?
 *
 * Two checks, both separate from the report's own, and both refusals rather
 * than reductions.
 *
 * The record permission is the security heart of T59.2: report rights are
 * granted widely precisely because a report is an aggregate, so inheriting the
 * report's right here would silently widen every one of those grants into a
 * licence to read the underlying records.
 *
 * The personal one is a refusal rather than a column strip on purpose. The
 * summary strips its identifying columns and still renders every figure, which
 * is the right trade for an aggregate. A record page whose identifying columns
 * are stripped is a list of opaque ids — it answers nothing, and it invites the
 * reader to believe they have seen the records. A clear no is more useful.
 */
function assertMayReadRecords(
  def: ReportDefinition,
  drill: ReportDrillThrough,
  actor: ReportActor,
): void {
  if (!holdsReportPermission(actor.grants, drill.recordPermission)) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  if (
    drill.personalColumnPermission &&
    !holdsReportPermission(actor.grants, drill.personalColumnPermission)
  ) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  void def;
}

/** The cell the caller opened, read strictly against the declared keys. */
function resolveCell(
  def: ReportDefinition,
  drill: ReportDrillThrough,
  supplied: Record<string, ReportCell>,
): Record<string, ReportCell> {
  const cell: Record<string, ReportCell> = {};
  for (const key of drill.keys) {
    if (!(key in supplied)) {
      throw new BadRequestError({
        messageKey: "report.drill_through_cell_incomplete",
        params: { report: def.key, key },
      });
    }
    cell[key] = supplied[key]!;
  }
  // Anything else is refused rather than ignored, on the filter contract's own
  // rule: a key the report does not declare cannot be matched against a row, so
  // accepting it would silently widen the cell to whatever the declared keys
  // alone select.
  for (const key of Object.keys(supplied)) {
    if (!drill.keys.includes(key)) {
      throw new BadRequestError({
        messageKey: "report.drill_through_unknown_key",
        params: { report: def.key, key },
      });
    }
  }
  return cell;
}

/**
 * Does this row describe the opened cell?
 *
 * Compared as STRINGS, because a cell arrives off a querystring where 2026 and
 * "2026" are the same three characters, and a period key is text while a count
 * is a number. `null` matches only `null`: a grouping key with no value is a
 * real bucket in several of these reports and must not collide with "0".
 */
function matchesCell(row: ReportRow, cell: Record<string, ReportCell>): boolean {
  return Object.entries(cell).every(([key, value]) => {
    const actual = row[key];
    if (value === null || actual === null || actual === undefined) return actual === value;
    return String(actual) === String(value);
  });
}

/**
 * Open the records behind one cell.
 *
 * `now` is injected rather than read, so the tests that matter here — the ones
 * about a moment that has passed — do not depend on how long the suite took.
 */
export async function runDrillThrough(
  input: DrillThroughInput,
  actor: ReportActor,
  now: Date = new Date(),
): Promise<DrillThroughOutput> {
  // Resolves the definition, refuses a caller who may not run the report at
  // all, validates the filters against the DECLARATION and builds the cache
  // key. The same function the run path uses, so the key it produces is the key
  // the summary was stored under — a second implementation here would be a
  // drill-through that never finds the answer it is trying to bind to.
  const prepared = await prepareRun(
    {
      key: input.key,
      from: input.from,
      to: input.to,
      granularity: input.granularity,
      calendar: input.calendar,
      windowCalendar: input.windowCalendar,
      filters: input.filters,
    },
    actor,
    now,
  );
  const def = prepared.def;
  const drill = requireDrillThrough(def);
  assertMayReadRecords(def, drill, actor);

  if (!drill.measures.includes(input.measure)) {
    throw new BadRequestError({
      messageKey: "report.drill_through_unknown_measure",
      params: { report: def.key, measure: input.measure },
    });
  }
  const cell = resolveCell(def, drill, input.cell);
  const resolved = resolvePage(input);

  const refusal = (reason: DrillRefusalReason, value: number | null): DrillThroughOutput => ({
    key: def.key,
    cell,
    measure: input.measure,
    asAt: input.at,
    reconstructed: false,
    reason,
    value,
    columns: drill.columns,
    records: [],
    total: 0,
    page: resolved.page,
    pageSize: resolved.pageSize,
  });

  // Step 1 — the exact answer the caller's number came from, or nothing.
  //
  // An entry that has expired, been invalidated by a backdated write, or been
  // lost to a Redis restart is an answer nobody can speak for any more. So is
  // one written at a different moment: the caller is holding a figure this
  // process cannot show them the inputs to.
  const summary = await getCachedReport(prepared.cacheKey);
  if (!summary || summary.cachedAt !== input.at) return refusal("summary_unavailable", null);

  // Step 2 — the cell, out of that answer rather than out of a fresh one.
  const row = summary.result.rows.find((candidate) => matchesCell(candidate, cell));
  if (!row) {
    throw new NotFoundError({
      messageKey: "report.drill_through_cell_not_found",
      params: { report: def.key },
    });
  }
  const claimed = row[input.measure];
  if (typeof claimed !== "number" || !Number.isFinite(claimed)) {
    // The declaration said this measure is a figure and the stored row says it
    // is not. Refusing beats drilling into something that cannot be compared.
    return refusal("figures_disagree", null);
  }

  // Step 3 — recompute, under a scope resolved for THIS request (AC 8).
  const page = await drill.run({
    cell,
    measure: input.measure,
    window: prepared.window,
    period: prepared.period,
    granularity: prepared.granularity,
    filters: prepared.filters,
    scopeInput: scopeInputFor(prepared.scope, actor.organizationId),
    scopeWhere: scopeWhereFor(prepared.scope),
    actor,
    page: { skip: resolved.skip, take: resolved.take },
    now,
  });

  // Step 4 — the check. This is the whole module.
  if (page.measure !== claimed) return refusal("figures_disagree", claimed);

  return {
    key: def.key,
    cell,
    measure: input.measure,
    asAt: summary.cachedAt,
    reconstructed: true,
    value: claimed,
    columns: drill.columns,
    records: page.records,
    total: page.total,
    page: resolved.page,
    pageSize: resolved.pageSize,
  };
}
