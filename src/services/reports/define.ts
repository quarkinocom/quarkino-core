import { isDeclaredPermission } from "../authz/catalog.js";
import { isPersonalColumn, type ClassifyModel } from "../export/personal-columns.js";
import type { ReportColumn, ReportDefinition } from "./types.js";
import { isKernelReportCategory, isKernelReportDataset, isModuleReportKey } from "./vocabulary.js";

/**
 * The report factory (M43 T43.1a) — `defineDashboardWidget`'s twin.
 *
 * Every guard here throws at MODULE LOAD. That is the whole point of the
 * pattern: a report whose key is malformed, whose permission does not exist or
 * whose cache policy is missing is a developer mistake, and a developer
 * mistake should stop the process starting rather than reach an operator as a
 * 500, a 403 nobody can explain, or — worst of the three — a number.
 *
 * The precedent this milestone is written against built the framework and
 * shipped two reports in six years. So the factory is deliberately small: what
 * it costs to add a report is the thing under design here.
 */

/**
 * The open-period cache lifetime a definition falls back to.
 *
 * ⚠️ Only the CURRENT period is volatile — a closed one is held by
 * `CLOSED_PERIOD_TTL` and kept correct by the invalidation hooks, not by
 * expiry. So this number answers one question: how stale may today's figure be?
 * Sixty seconds is the dashboard's `DEFAULT_WIDGET_CACHE_TTL`, so an
 * un-tuned report and a tile do not disagree about how live "live" is. Every
 * definition states its own value beside its declaration, which is what makes
 * a change to any of them a number edit rather than a redesign.
 */
export const DEFAULT_OPEN_PERIOD_TTL = 60;

/** Same dotted snake_case shape the widget and notification registries enforce. */
const KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

/** The column types a drill-through measure may have — a cell is a figure. */
const NUMERIC_COLUMN_TYPES = new Set<ReportColumn["type"]>([
  "number",
  "integer",
  "money",
  "percent",
]);

/**
 * Validate and freeze one report definition.
 *
 * The order of the checks is the order a mistake is likely to be made in, so
 * the first failure names the thing the author actually got wrong.
 */
export function defineReport(def: ReportDefinition): ReportDefinition {
  if (!KEY_PATTERN.test(def.key)) {
    throw new Error(`Report key must be dotted snake_case: "${def.key}"`);
  }
  if (!def.label.trim()) {
    throw new Error(`Report "${def.key}" needs a label.`);
  }
  // The kernel's five, or a key in a module's shape (M81 T81.19). Whether a
  // module's is declared is the composition's to say, which holds the report
  // to the categories composed with it.
  if (!isKernelReportCategory(def.category) && !isModuleReportKey(def.category)) {
    throw new Error(`Report "${def.key}" has an unknown category: "${def.category}"`);
  }
  // Checked against the CATALOG, not against the coarse capability enum — see
  // the note on `ReportDefinition`. A permission the catalog lacks is a report
  // nobody can ever run.
  if (!isDeclaredPermission(def.permission)) {
    throw new Error(
      `Report "${def.key}" declares a permission that is not in the catalog: ` +
        `"${def.permission}". Add the resource to services/authz/catalog.ts, or fix the spelling.`,
    );
  }
  if (!def.filterSchema || def.filterSchema.type !== "object" || !def.filterSchema.properties) {
    throw new Error(`Report "${def.key}" must declare a filterSchema object.`);
  }
  // Free-form filters are the failure mode this guard exists for: a report
  // that accepts anything is a report whose cache key cannot be complete.
  if (def.filterSchema.additionalProperties !== false) {
    throw new Error(
      `Report "${def.key}" must declare filterSchema.additionalProperties: false — ` +
        `an undeclared filter cannot be validated, cached or audited.`,
    );
  }
  if (!Number.isInteger(def.defaultRangeDays) || def.defaultRangeDays <= 0) {
    throw new Error(`Report "${def.key}" needs a positive whole defaultRangeDays.`);
  }
  if (def.granularities.length === 0) {
    throw new Error(`Report "${def.key}" must accept at least one granularity.`);
  }
  if (!def.cachePolicy) {
    throw new Error(`Report "${def.key}" must declare a cachePolicy.`);
  }
  if (
    !isKernelReportDataset(def.cachePolicy.dataset) &&
    !isModuleReportKey(def.cachePolicy.dataset)
  ) {
    throw new Error(
      `Report "${def.key}" declares an unknown cache dataset: "${def.cachePolicy.dataset}"`,
    );
  }
  if (
    !Number.isInteger(def.cachePolicy.openPeriodTtlSeconds) ||
    def.cachePolicy.openPeriodTtlSeconds <= 0
  ) {
    throw new Error(`Report "${def.key}" needs a positive whole openPeriodTtlSeconds.`);
  }
  // Either scoped through the shared helper or explicitly unscoped, never
  // neither (T43.1e AC2). TypeScript already refuses a third value; this
  // catches the shape arriving from an untyped edge.
  if (def.scope.kind === "scoped") {
    if (!isDeclaredPermission(def.scope.permission)) {
      throw new Error(
        `Report "${def.key}" scopes on a permission that is not in the catalog: ` +
          `"${def.scope.permission}"`,
      );
    }
    // Exactly one of the two. A definition that names neither has not said
    // whether an `:own` grant can be honoured, and one that names both is
    // saying two contradictory things about the same column.
    const hasOwner = def.scope.owner !== undefined;
    const hasNote = (def.scope.ownerNote ?? "").trim().length > 0;
    if (hasOwner === hasNote) {
      throw new Error(
        `Report "${def.key}" must declare either scope.owner (the operator-owner column) ` +
          `or scope.ownerNote (why record ownership is not expressible here), and not both.`,
      );
    }
    if (def.scope.owner && !def.scope.owner.field.trim()) {
      throw new Error(`Report "${def.key}" is scoped but names no owner field.`);
    }
  } else if (!def.scope.reason.trim()) {
    throw new Error(
      `Report "${def.key}" is unscoped and must say why — the reason is what the ops ` +
        `record prints when an unrestricted aggregate is taken.`,
    );
  }
  if (def.columns.length === 0) {
    throw new Error(`Report "${def.key}" must declare at least one column.`);
  }
  const columnKeys = new Set<string>();
  for (const column of def.columns) {
    if (columnKeys.has(column.key)) {
      throw new Error(`Report "${def.key}" declares the column "${column.key}" twice.`);
    }
    columnKeys.add(column.key);
  }
  for (const column of def.columns) {
    // A money figure without its currency is the export bug this codebase has
    // already paid for elsewhere; the column names where the unit lives.
    if (column.type === "money") {
      if (!column.currencyKey) {
        throw new Error(
          `Report "${def.key}" column "${column.key}" is money and must name its currencyKey.`,
        );
      }
      if (!columnKeys.has(column.currencyKey)) {
        throw new Error(
          `Report "${def.key}" column "${column.key}" names a currencyKey ` +
            `("${column.currencyKey}") that is not one of its columns.`,
        );
      }
    }
  }
  // A column that reads a person's stored field cannot be UNMARKED (T43.3d).
  //
  // The check runs in one direction on purpose. `personal-data.ts` is the map
  // that already answers "is this column a person's" for erasure and for
  // export, and M42's rule applies here unchanged: *if a column is person data
  // for erasure, it is person data for export.* So a column naming a source the
  // map calls personal MUST be marked, and a definition that forgets is refused
  // at boot rather than at the first export of somebody's email.
  //
  // A report may be STRICTER than the map, and one is: `people.customer_value`
  // gates the account id. `User.id` is not on the map's list because erasure
  // KEEPS it — it is the tombstone the retained records point at — but an
  // account id in a customer list still identifies the account, and a report is
  // allowed to say so. Stricter is always allowed; looser never is.
  for (const column of def.columns) {
    if (!column.source) continue;
    if (!column.source.model.trim() || !column.source.column.trim()) {
      throw new Error(`Report "${def.key}" column "${column.key}" names an incomplete source.`);
    }
    // Whether the map calls it a person's is asked where the units are
    // composed (`assertReportGoverned`, M76 D76.4).
  }

  const hasPersonal = def.columns.some((c) => c.personal);
  if (hasPersonal && !def.personalColumnPermission) {
    throw new Error(
      `Report "${def.key}" declares personal columns and must name the ` +
        `personalColumnPermission that unlocks them.`,
    );
  }
  if (!hasPersonal && def.personalColumnPermission) {
    throw new Error(
      `Report "${def.key}" names a personalColumnPermission but has no personal columns.`,
    );
  }
  if (def.personalColumnPermission && !isDeclaredPermission(def.personalColumnPermission)) {
    throw new Error(
      `Report "${def.key}" declares a personalColumnPermission that is not in the catalog: ` +
        `"${def.personalColumnPermission}"`,
    );
  }
  for (const metric of def.alertMetrics ?? []) {
    // The keys of a report's `meta` are produced by its `run`, so they cannot
    // be checked against the declaration here. What CAN be checked is that
    // somebody wrote a name at all — an empty string in this list is a rule
    // nothing could ever match, refused at boot rather than at the schedule
    // whose alert never fires.
    if (!metric.trim()) {
      throw new Error(`Report "${def.key}" declares an empty alertMetrics entry.`);
    }
  }
  for (const metric of Object.keys(def.alertMetricLabels ?? {})) {
    if (!def.alertMetrics?.includes(metric)) {
      throw new Error(
        `Report "${def.key}" labels the metric "${metric}", which is not one of its alertMetrics.`,
      );
    }
  }
  validateDrillThrough(def, columnKeys);
  const seriesKeys = new Set<string>();
  for (const series of def.series ?? []) {
    if (seriesKeys.has(series.key)) {
      throw new Error(`Report "${def.key}" declares the series "${series.key}" twice.`);
    }
    seriesKeys.add(series.key);
  }
  return Object.freeze(def);
}

/**
 * The drill-through's own guards (M59 T59.2), on the same terms as the
 * report's: everything throws at MODULE LOAD.
 *
 * A drill-through is the one part of a report definition whose mistakes are
 * SILENT rather than loud. A grouping key that is not a column produces a cell
 * nothing matches; a measure that is not an aggregate over the returned records
 * produces a drill-through that refuses every time and looks broken; and a
 * record permission equal to the report's produces one that grants, by default,
 * exactly the thing it exists to gate. None of the three fails a request
 * visibly, so all three are caught here.
 */
/**
 * A report's columns against the personal-data map: a column whose source the
 * map calls a person's is marked personal, on the report and on its
 * drill-through. Throws BY NAME for a model the map does not classify — the
 * fail-closed edge, reached at boot rather than at an export.
 *
 * Run where the units are composed, against the models of every unit the
 * process knows (M76 D76.4): `defineReport` runs as the definition loads, and a
 * module's models are known only once the units are composed.
 */
export function assertReportGoverned(def: ReportDefinition, classify: ClassifyModel): void {
  for (const column of def.columns) {
    if (column.source && isPersonalColumn(column.source, classify) && column.personal !== true) {
      throw new Error(
        `Report "${def.key}" column "${column.key}" reads ` +
          `${column.source.model}.${column.source.column}, which ` +
          `services/privacy/personal-data.ts classifies as a person's, and must be marked ` +
          `personal: true. The map decides; a report may be stricter but never looser.`,
      );
    }
  }
  for (const column of def.drillThrough?.columns ?? []) {
    if (column.source && isPersonalColumn(column.source, classify) && column.personal !== true) {
      throw new Error(
        `Report "${def.key}" drill-through column "${column.key}" reads ` +
          `${column.source.model}.${column.source.column}, which ` +
          `services/privacy/personal-data.ts classifies as a person's, and must be marked ` +
          `personal: true.`,
      );
    }
  }
}

function validateDrillThrough(def: ReportDefinition, columnKeys: Set<string>): void {
  const drill = def.drillThrough;
  if (!drill) return;

  if (drill.keys.length === 0) {
    throw new Error(
      `Report "${def.key}" declares a drill-through with no grouping keys — there would be ` +
        `no way to say WHICH cell was opened.`,
    );
  }
  for (const key of drill.keys) {
    if (!columnKeys.has(key)) {
      throw new Error(
        `Report "${def.key}" drills through on "${key}", which is not one of its columns. ` +
          `A grouping key names a column of the report's own rows.`,
      );
    }
  }
  if (drill.measures.length === 0) {
    throw new Error(`Report "${def.key}" declares a drill-through with no drillable measure.`);
  }
  for (const measure of drill.measures) {
    if (!columnKeys.has(measure)) {
      throw new Error(
        `Report "${def.key}" offers a drill-through on the measure "${measure}", which is not ` +
          `one of its columns.`,
      );
    }
    const column = def.columns.find((c) => c.key === measure)!;
    if (!NUMERIC_COLUMN_TYPES.has(column.type)) {
      throw new Error(
        `Report "${def.key}" offers a drill-through on "${measure}", which is a ` +
          `${column.type} column. A cell is opened on a FIGURE, and the engine compares that ` +
          `figure against what the records recompute.`,
      );
    }
  }
  if (!isDeclaredPermission(drill.recordPermission)) {
    throw new Error(
      `Report "${def.key}" drills through under a permission that is not in the catalog: ` +
        `"${drill.recordPermission}"`,
    );
  }
  // 🔒 The check that makes AC 6 structural rather than aspirational. A
  // drill-through gated on the right the SUMMARY needed is not a second gate at
  // all: every caller who reached the number reaches the records, which is the
  // precise thing "an aggregate is not a licence to read its inputs" forbids.
  // No test could distinguish that from a working gate, so it is refused here.
  if (drill.recordPermission === def.permission) {
    throw new Error(
      `Report "${def.key}" drills through under its OWN permission ` +
        `("${def.permission}"). The records need a right the aggregate did not: report ` +
        `permissions are granted widely precisely because a report is an aggregate.`,
    );
  }
  if (drill.columns.length === 0) {
    throw new Error(`Report "${def.key}" declares a drill-through with no columns.`);
  }
  const drillKeys = new Set<string>();
  for (const column of drill.columns) {
    if (drillKeys.has(column.key)) {
      throw new Error(
        `Report "${def.key}" declares the drill-through column "${column.key}" twice.`,
      );
    }
    drillKeys.add(column.key);
  }
  for (const column of drill.columns) {
    if (column.type === "money") {
      if (!column.currencyKey) {
        throw new Error(
          `Report "${def.key}" drill-through column "${column.key}" is money and must name ` +
            `its currencyKey.`,
        );
      }
      if (!drillKeys.has(column.currencyKey)) {
        throw new Error(
          `Report "${def.key}" drill-through column "${column.key}" names a currencyKey ` +
            `("${column.currencyKey}") that is not one of its columns.`,
        );
      }
    }
    // The same one-directional rule the report's own columns carry: the map in
    // `personal-data.ts` decides, a definition may be stricter, never looser.
    if (!column.source) continue;
    if (!column.source.model.trim() || !column.source.column.trim()) {
      throw new Error(
        `Report "${def.key}" drill-through column "${column.key}" names an incomplete source.`,
      );
    }
  }
  // 🔒 Declared on the DRILL-THROUGH, not inherited from the report. A report
  // whose own columns are pure aggregate names no personal permission and is
  // right not to; its record page naming customers still needs one.
  const hasPersonal = drill.columns.some((c) => c.personal);
  if (hasPersonal && !drill.personalColumnPermission) {
    throw new Error(
      `Report "${def.key}" drills through onto personal columns and must name the ` +
        `personalColumnPermission that unlocks them — the report's own does not carry over, ` +
        `because a report may legitimately have none.`,
    );
  }
  if (!hasPersonal && drill.personalColumnPermission) {
    throw new Error(
      `Report "${def.key}" names a drill-through personalColumnPermission but the record ` +
        `page has no personal columns.`,
    );
  }
  if (drill.personalColumnPermission && !isDeclaredPermission(drill.personalColumnPermission)) {
    throw new Error(
      `Report "${def.key}" declares a drill-through personalColumnPermission that is not in ` +
        `the catalog: "${drill.personalColumnPermission}"`,
    );
  }
}
