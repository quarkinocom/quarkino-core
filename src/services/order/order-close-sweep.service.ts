import { prisma } from "../../database/prisma.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { logger } from "../../lib/logger.js";
import { getOrderCloseAfterDays } from "../commerce/commerce-settings.js";
import { loadOrderWorkflow } from "./workflow/workflow.service.js";
import { closeOrder } from "./order-close.service.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";

/**
 * Closing finished orders on a clock (M50 T50.5b, #278).
 *
 * The owner's decision was manual close PLUS an automatic sweep, and the second
 * half is not optional: without it nobody closes anything and the boundary
 * exists on paper only. Everything about which orders qualify is
 * `closeOrder`'s, not this file's — the sweep decides WHEN, never WHETHER, so
 * there is one definition of a closable order and the automatic path cannot
 * drift from the manual one.
 *
 * ## The window
 *
 * `order_close_after_days`, a commerce `Setting`, default 90. Zero, unset,
 * negative or non-numeric all mean MANUAL ONLY, and the last three matter: a
 * sweep that read a bad value as zero days elapsed would close every finished
 * order in the shop on its next run, which is the one failure here that cannot
 * be undone quietly. The fail-closed reading lives in `getOrderCloseAfterDays`
 * so the sweep and any future reader cannot disagree about it.
 *
 * ## Measured from the terminal transition, not from `createdAt`
 *
 * An order delivered yesterday after a six-month dispute is one day old as an
 * accounting fact and six months old by its creation date. Closing it on
 * arrival would freeze the period it has only just entered.
 *
 * The terminal moment is the order's own `OrderEvent` for the state it is in —
 * the same source `claim.service.ts` reads for a delivery date, rather than a
 * second column that could disagree with it. An order with no such event (one
 * seeded directly, or moved before the workflow recorded events) falls back to
 * `updatedAt`, which is never EARLIER than the transition. That direction is
 * deliberate: the fallback can only ever delay a close, and an operator can
 * always close by hand, whereas closing early freezes a period somebody was
 * still working in.
 *
 * A REOPEN starts the window again (F-508). The day the order was finished does
 * not move, so without this the next run closed what somebody had just opened,
 * hours after they opened it.
 */

/** How many orders one sweep closes, so a backlog cannot monopolise it. */
const BATCH_LIMIT = 200;

/** The actor recorded on an automatic closure — never a null (AC 4). */
export const SWEEP_ACTOR = "system:order-close-sweep";

export interface CloseSweepResult {
  closed: number;
  failed: number;
  /** Set when the window says manual-only, so the log can say why nothing ran. */
  skippedBecause?: "manual_only";
}

export async function runDueOrderCloses(): Promise<CloseSweepResult> {
  const days = await getOrderCloseAfterDays();
  if (days === null) return { closed: 0, failed: 0, skippedBecause: "manual_only" };

  const workflow = await loadOrderWorkflow();
  const terminalKeys = workflow.states.filter((s) => s.isTerminal).map((s) => s.key);
  if (terminalKeys.length === 0) return { closed: 0, failed: 0 };

  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const candidates = await prisma.order.findMany({
    // `closedAt: null` is what makes the sweep idempotent, and it is the state
    // machine's own trick rather than a dedupe key: the first close moves the
    // order out of this set, so a second run — or a second worker — finds
    // nothing. That stays true even if a run dies half way through the batch.
    where: { closedAt: null, stateKey: { in: terminalKeys } },
    orderBy: { createdAt: "asc" },
    take: BATCH_LIMIT,
    select: {
      id: true,
      stateKey: true,
      updatedAt: true,
      events: {
        where: { type: { in: terminalKeys } },
        orderBy: { createdAt: "desc" },
        select: { type: true, createdAt: true },
      },
      reopens: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } },
    },
  });

  let closed = 0;
  let failed = 0;

  for (const order of candidates) {
    const terminalEvent = order.events.find((event) => event.type === order.stateKey);
    const finishedAt = terminalEvent?.createdAt ?? order.updatedAt;
    const reopenedAt = order.reopens[0]?.createdAt;
    const openSince = reopenedAt && reopenedAt > finishedAt ? reopenedAt : finishedAt;
    if (openSince >= cutoff) continue;

    try {
      // The sweep acts as the SYSTEM over a candidate set it selected itself,
      // so its reach is every organisation by construction — stated rather
      // than defaulted, which is the whole point of the required parameter.
      await closeOrder(order.id, SWEEP_ACTOR, {
        organizationId: ROOT_ORGANIZATION_ID,
        orgScope: "all_orgs",
      });
      // Audited here rather than left to the caller, because the HTTP route is
      // where the manual close is audited and the sweep has no route. Without
      // this, an automatic close would be answerable only from the order's own
      // `closedByAdminId` — which a later reopen nulls, taking the only record
      // that the closure ever happened with it.
      //
      // `actorId: null` on the `grant-sweep` precedent: time closed this order,
      // not a person, and naming the operator who set the window would put
      // somebody's name on an act they did not perform today. Who it was is on
      // the order as `SWEEP_ACTOR` (AC 4), which is a system actor rather than
      // the null the AC forbids there.
      await recordAudit({
        actorId: null,
        action: AuditAction.OrderClose,
        targetType: AuditTargetType.Order,
        targetId: order.id,
        metadata: { automatic: true, windowDays: days, finishedAt: finishedAt.toISOString() },
      });
      closed += 1;
    } catch (error) {
      // One order that cannot be closed must not stop the rest. The likely
      // cause is a race with an operator closing it by hand, which is not an
      // error worth failing a sweep over.
      failed += 1;
      logger.warn(
        { orderId: order.id, error: error instanceof Error ? error.message : String(error) },
        "order close sweep could not close an order",
      );
    }
  }

  return { closed, failed };
}
