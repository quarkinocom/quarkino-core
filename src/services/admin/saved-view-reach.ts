import type { Prisma } from "../../generated/prisma/client.js";
import { allReports, getReport, reportsForGrants } from "../reports/registry.js";
import { holdsReportPermission } from "../reports/permission.js";

/**
 * Saved-view resources whose views are gated ONE BY ONE (#406).
 *
 * `ADMIN_RESOURCES` answers "may you reach this screen" with one capability,
 * and for a list screen that is the whole question: every view of `orders` is
 * a filter over the same list. A report favourite is not. The reports screen
 * has no single capability. Each report is gated on its own permission
 * (`orders.report`, `inventory.report`, `inventory_cost.report`, …), so a
 * favourite is reachable exactly while its report is.
 *
 * Kept out of `ADMIN_RESOURCES` on purpose. That map also keys labels, bulk
 * actions and export presets, and "reports" is none of those. Putting it there
 * with some capability would make that capability the gate, and a revoked
 * `inventory_cost.report` would still list the margin report's favourite. That
 * is the #940 lesson: ownership survives a revocation, reach does not.
 */
export interface PerViewReach {
  /** Narrows a list to the views this grant set may reach, in the query itself. */
  reachable(grants: readonly string[]): Prisma.SavedViewWhereInput;
  /** May this grant set reach the view with this query? Asked on every read and write. */
  reaches(query: unknown, grants: readonly string[]): boolean;
  /** The field to name when an authored query is refused, and its message key. */
  refusal: { field: string; key: string };
}

/** The report a favourite names, if its query names one. */
function reportKeyOf(query: unknown): string | null {
  if (query === null || typeof query !== "object" || Array.isArray(query)) return null;
  const key = (query as { reportKey?: unknown }).reportKey;
  return typeof key === "string" && key.length > 0 ? key : null;
}

/**
 * A report favourite: `{ reportKey, …the report's own query }`.
 *
 * Only `reportKey` is read. The rest is the report's own window, granularity,
 * comparison and filters, which the panel replays against the report's run
 * endpoint. That endpoint applies its own validation and its own permission,
 * so the view stays as opaque as every other resource's.
 *
 * A key that names no report and a key the caller may not run are ONE answer.
 * `listReports` withholds the reports a caller may not run, and a refusal that
 * told the two apart would recover that list one guess at a time (#998).
 */
const reports: PerViewReach = {
  reachable(grants) {
    const keys = reportsForGrants(allReports(), grants).map((def) => def.key);
    // Spelled out rather than an empty OR, whose meaning is Prisma's to decide.
    if (keys.length === 0) return { id: { in: [] } };
    return { OR: keys.map((key) => ({ query: { path: ["reportKey"], equals: key } })) };
  },
  reaches(query, grants) {
    const key = reportKeyOf(query);
    const def = key === null ? undefined : getReport(key);
    return def !== undefined && holdsReportPermission(grants, def.permission);
  },
  refusal: { field: "query.reportKey", key: "admin.saved_view_report_unknown" },
};

export const PER_VIEW_RESOURCES: Readonly<Record<string, PerViewReach>> = { reports };

export function perViewReach(resource: string): PerViewReach | undefined {
  return Object.prototype.hasOwnProperty.call(PER_VIEW_RESOURCES, resource)
    ? PER_VIEW_RESOURCES[resource]
    : undefined;
}
