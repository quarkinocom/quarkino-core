import type { Prisma } from "../../generated/prisma/client.js";
import { invalidateReportDataset } from "./report-cache.js";
import type { ReportDataset } from "./types.js";
import { reportDataset } from "./vocabulary.js";

/**
 * The writing paths that reopen a closed period (M43 T43.1c AC4).
 *
 * ## Why this list exists rather than a TTL
 *
 * "Closed period" is not "in the past". A report over last March is cached
 * indefinitely because its answer cannot change — and then a backdated order
 * lands in March, or a credit note is issued against a March sale, or somebody
 * corrects a stock movement, and it can. Indefinite caching is only safe
 * because these paths exist, so they are ENUMERATED here rather than assumed:
 *
 *   orders     · `createOrder`        — a new order, at whatever `paidAt` it carries
 *              · `updateOrder`        — every edit to an order's money, its
 *                                       payment date, its refund total or its
 *                                       cancellation. The single edit path.
 *   inventory  · `recordMovement`     — every stock change: a sale, a return, a
 *                                       write-off, a stocktake correction.
 *              · the reservation transitions — a hold released, consumed or
 *                                       swept, which is what unmet demand counts.
 *              · a waitlist join      — the other half of unmet demand.
 *
 * When M40's credit notes and M39's backdated orders land they write through
 * `updateOrder`, so they are covered by construction; if either grows a write
 * path of its own it belongs on this list.
 *
 * ## Coarse on purpose
 *
 * A bump retires every cached answer for that organisation's dataset rather
 * than the specific periods affected. Working out which keys a backdated order
 * touches means knowing every window and granularity it could fall in, and
 * getting that wrong prints a wrong number. Over-invalidating costs a re-query.
 *
 * ## A module's dataset (M81 T81.19)
 *
 * A module declares its own (`defineReportDataset`) and calls this from every
 * writing path its declaration names. A dataset declared `append_only` says a
 * closed period of it cannot change, so a bump of one is a contradiction
 * between the declaration and the code, and is refused rather than obeyed:
 * the declaration is what a reader of the catalogue trusts, and the module
 * that has grown a path which revises a row owes it the change to `epoch`.
 */
export function reportsChanged(organizationId: string, dataset: ReportDataset): Promise<void> {
  const declared = reportDataset(dataset);
  if (declared?.invalidation.kind === "append_only") {
    throw new Error(
      `reportsChanged: the report dataset "${dataset}" is declared append-only (` +
        `${declared.invalidation.reason}). A path that can change a closed period makes it an ` +
        "`epoch` dataset: declare it so, naming the path.",
    );
  }
  return invalidateReportDataset(organizationId, dataset);
}

/**
 * Bump the inventory dataset for the organisation a product unit belongs to.
 *
 * The unit carries the organisation itself (D38.5) — a movement does not, and
 * deliberately: it belongs to the organisation its unit does, by construction.
 *
 * Called from inside the writing transaction. That is the right trade here:
 * bumping a counter that a rolled-back transaction did not earn costs one
 * re-query, while bumping only after a commit would need every caller to
 * remember to, and the one that forgot would serve a stale figure for as long
 * as the entry lived.
 */
export async function reportsChangedForUnit(
  tx: Prisma.TransactionClient,
  productUnitId: string,
): Promise<void> {
  const unit = await tx.productUnit.findUnique({
    where: { id: productUnitId },
    select: { organizationId: true },
  });
  if (unit) await reportsChanged(unit.organizationId, "inventory");
}
