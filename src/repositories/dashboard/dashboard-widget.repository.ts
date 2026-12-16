import { prisma } from "../../database/prisma.js";
import type { DashboardWidget, Prisma } from "../../generated/prisma/client.js";

/** One placement to persist for an admin's dashboard (order is the array index). */
export interface DashboardWidgetInput {
  widgetKey: string;
  size: string;
  title?: string | null;
  color?: string | null;
  config?: Record<string, unknown> | null;
}

/** The admin's saved widgets, ordered by their placement. */
export function listWidgetsForAdmin(adminId: string): Promise<DashboardWidget[]> {
  return prisma.dashboardWidget.findMany({
    where: { adminId },
    orderBy: { sortOrder: "asc" },
  });
}

/**
 * Replace an admin's entire layout atomically: a save is a transactional
 * delete-then-insert of that admin's rows only, so removed widgets disappear
 * with no orphans and `sortOrder` is re-derived from the incoming order. Never
 * touches another admin's rows (scoped by `adminId`).
 *
 * ## 🔴 Atomic is not serialisable (#808)
 *
 * The transaction made each save all-or-nothing and did nothing at all about
 * two of them. Under Postgres' default READ COMMITTED both transactions see the
 * rows the other has not yet committed as absent, **both delete**, and the
 * second insert violates `(adminId, widgetKey)` — so one save returns a 500 and
 * the operator does not know whether their arrangement was stored. It was not:
 * the failed transaction rolled back while the first one's landed.
 *
 * The realistic trigger is not load. It is a double-click on Save, or a client
 * retrying a request whose response was slow.
 *
 * ## Why an advisory lock and not `SELECT … FOR UPDATE`
 *
 * There may be **no rows to lock**. An admin saving a layout for the first time
 * has none, so `FOR UPDATE` over their widgets locks nothing and two concurrent
 * first saves collide exactly as before — the case a row lock looks like it
 * covers and does not. The lock has to be on the ADMIN, which is a name rather
 * than a row, and `pg_advisory_xact_lock` is what this codebase already uses
 * for that (see `lockWallet` in `wallet.repository.ts`).
 *
 * Keyed on the admin, so AC 3 holds by construction: two different admins hash
 * to different keys and never wait on each other. It is a transaction-scoped
 * lock, so it is released by the commit or the rollback and there is nothing to
 * unlock by hand.
 *
 * The issue offered catch-and-retry as the smallest fix. It is smaller and it
 * is worse: a retry answers correctly while still *doing* the collision, so the
 * endpoint's floor stays a function of how often two saves overlap rather than
 * of the work it does.
 */
export async function replaceLayoutForAdmin(
  adminId: string,
  items: DashboardWidgetInput[],
): Promise<DashboardWidget[]> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dashboard:${adminId}`}))`;
    await tx.dashboardWidget.deleteMany({ where: { adminId } });
    for (const [index, item] of items.entries()) {
      await tx.dashboardWidget.create({
        data: {
          adminId,
          widgetKey: item.widgetKey,
          sortOrder: index,
          size: item.size,
          title: item.title ?? null,
          color: item.color ?? null,
          ...(item.config !== undefined && item.config !== null
            ? { config: item.config as Prisma.InputJsonValue }
            : {}),
        },
      });
    }
    return tx.dashboardWidget.findMany({ where: { adminId }, orderBy: { sortOrder: "asc" } });
  });
}
