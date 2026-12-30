import { localiseFilterSchema } from "../../i18n/filter-labels.js";
import { composedMap } from "../../modules/composed.js";
import { holdsReportPermission } from "./permission.js";
import type { ReportCatalogItem, ReportDefinition } from "./types.js";
import { reportCategoryRank } from "./vocabulary.js";
import { localiseLabelled, reportText } from "./labels.js";

/**
 * The report registry (M43 T43.1a), built as the dashboard widget registry is:
 * each module contributes its definitions through its manifest, by explicit
 * import — no filesystem scan, so the set is deterministic and nothing loads
 * by accident — and the guards run when they are composed.
 *
 * Adding a report is a definition in `definitions/` and one line in its
 * module's `back-office.ts`. It is never a route, a controller, a response
 * schema or a cache strategy; that promise is what `report-engine.test.ts`
 * asserts by registering a test-only report and running it end to end.
 *
 * Which reports an instance runs is its modules' (M72 T72.2, M76 D76.4): each
 * is contributed by the manifest of the module whose data it reads, the
 * registry holds the ones the answering app composed, and the kernel lists
 * none of them. The list endpoint answers by category, in the order
 * `REPORT_CATEGORIES` gives and a module's own after them (M81 T81.19), then
 * in composition order. A schedule of a report
 * its instance no longer runs is skipped with the reason, as one whose report
 * was removed is.
 */
const categoryRank = (def: ReportDefinition) => reportCategoryRank(def.category);

/**
 * Build the keyed registry. A duplicate key would silently make one of two
 * reports unreachable — and which one depends on import order, which is the
 * worst kind of bug to be told about at run time.
 */
function buildRegistry(definitions: readonly ReportDefinition[]): Map<string, ReportDefinition> {
  const map = new Map<string, ReportDefinition>();
  // A stable sort: reports of one category keep composition order.
  for (const def of [...definitions].sort((a, b) => categoryRank(a) - categoryRank(b))) {
    if (map.has(def.key)) {
      throw new Error(`Duplicate report key registered: "${def.key}"`);
    }
    map.set(def.key, def);
  }
  return map;
}

const REGISTRY = composedMap("reports", buildRegistry);

export function getReport(key: string): ReportDefinition | undefined {
  return REGISTRY.get(key);
}

export function hasReport(key: string): boolean {
  return REGISTRY.has(key);
}

export function allReports(): ReportDefinition[] {
  return [...REGISTRY.values()];
}

/**
 * The reports this grant set may run.
 *
 * The filter asks the SAME question the run path asks, so the list and the run
 * can never reach different verdicts — a report visible in the list is a
 * report the caller can actually run, and one that is not listed is refused on
 * a direct call rather than silently returning nothing (T43.1b AC1 and AC3 are
 * the two halves of this one property).
 */
export function reportsForGrants(
  definitions: readonly ReportDefinition[],
  grants: readonly string[],
): ReportDefinition[] {
  return definitions.filter((def) => holdsReportPermission(grants, def.permission));
}

/**
 * Strips a definition to the metadata the list endpoint exposes, its words in
 * the request's language (#20 D14).
 */
export function toCatalogItem(def: ReportDefinition, locale: string): ReportCatalogItem {
  return {
    key: def.key,
    ...reportText(def, locale),
    category: def.category,
    permission: def.permission,
    filterSchema: localiseFilterSchema(def.filterSchema, locale),
    defaultRangeDays: def.defaultRangeDays,
    granularities: def.granularities,
    columns: localiseLabelled(def.columns, locale),
    series: localiseLabelled(def.series ?? [], locale),
    heavy: def.heavy === true,
    scoped: def.scope.kind === "scoped",
    openPeriodTtlSeconds: def.cachePolicy.openPeriodTtlSeconds,
    // Published so the schedule form can offer the metrics this report actually
    // means something by, rather than a free-text box that accepts a typo.
    alertMetrics: def.alertMetrics ?? [],
    alertMetricLabels: localiseLabelled(
      (def.alertMetrics ?? []).map((key) => ({ key, label: key, ...def.alertMetricLabels?.[key] })),
      locale,
    ),
    // The declaration, never the machinery: the panel needs to know which
    // columns identify a cell and which figures may be opened. `run`, the
    // record permission and the personal one stay on the server.
    drillThrough: def.drillThrough
      ? {
          keys: def.drillThrough.keys,
          measures: def.drillThrough.measures,
          columns: localiseLabelled(def.drillThrough.columns, locale),
        }
      : null,
  };
}

/** Test seam — build a registry from arbitrary definitions to assert the guards. */
export { buildRegistry as buildRegistryForTests };

/**
 * Test seam — register a report against the LIVE registry so the endpoints,
 * the cache and the scoping can be exercised against a definition that exists
 * only in a test. This is what makes T43.1a AC2 assertable: a report added
 * this way is served by the same endpoints, with no route change at all.
 * Always paired with `removeTestReports` in teardown.
 */
export function addTestReports(definitions: ReportDefinition[]): void {
  REGISTRY.addForTests(definitions, (def) => def.key);
}

export function removeTestReports(keys: string[]): void {
  REGISTRY.removeForTests(keys);
}
