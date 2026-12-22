import { prisma } from "../../database/prisma.js";
import {
  findOrderInOrganization,
  type OrgReach,
} from "../../repositories/order/order.repository.js";
import { whereForOrg } from "../authz/scope.js";
import type { OrderReopen, Prisma } from "../../generated/prisma/client.js";
import { orderReopenListContract } from "../../models/order/order.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { pageMeta, resolvePage } from "../../utils/pagination.js";
import { findOrderById, type OrderWithDetail } from "../../repositories/order/order.repository.js";
import { resolveOrderState } from "./workflow/workflow.service.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Closing an order, and reversing that (M50 T50.5a, #278).
 *
 * ## What closing is, and what it deliberately is not
 *
 * A delivered order stays editable in every way an in-flight one is, so a
 * correction made months later silently rewrites a period that has already been
 * reported and — once credit notes exist — invoiced. Closing is the boundary
 * that stops it.
 *
 * **It is an EDITING boundary, not a money boundary** (AC 3). A closed order
 * still owes its customer whatever it owes them, so a refund or a credit note
 * raised against it goes through. That is not an oversight to be tightened
 * later; it is the distinction the whole feature turns on, and it is why the
 * freeze lives in `orderEditPolicy` — which the edit paths consult and the
 * refund path does not.
 *
 * ## Why it is not redundant with `state.isTerminal`
 *
 * Terminal already freezes editing, so on a delivered order the two overlap.
 * They are different facts. Terminal is a property of the STATE: every
 * delivered order has it, nobody chose it for this order, it carries no actor
 * and no timestamp, and it cannot be lifted for one order without redrawing the
 * workflow for all of them. Closure is DECLARED, attributed, dated, and
 * reversible by a named person who has to say why. An accounting boundary needs
 * all four.
 *
 * ## Which orders may be closed
 *
 * Terminal ones, whatever made them terminal (D50.6, AC 8 and AC 10). A
 * cancelled or refunded order is as finished as a delivered one and its figures
 * are as much part of the period. A NON-terminal order may not be closed: it
 * still has somewhere to go, and freezing it would produce an order that cannot
 * be edited and cannot be advanced either.
 *
 * ## Close runs no effects, and writes no row in #285's ledger (D50.17)
 *
 * #278's AC 6 and its DoD both assume close has effect LEGS — the precedent's
 * `close` finalises an order's side effects and throws a named exception when
 * one fails. In this codebase it has none. Closing stamps two columns; there is
 * nothing external to finalise, no stock to move, no document to issue.
 *
 * Giving it legs anyway would mean running them through the order-effect
 * registry, whose context is transition-shaped — `transition`, `fromState`,
 * `toState`, `input`, `patch`. Close is not a transition, so every one of those
 * would have to be fabricated. That type is deliberately not shared even
 * between the order and claim workflows, precisely so an effect cannot be wired
 * onto something it was not written for; fabricating a transition to satisfy it
 * would be the same mistake with the check disabled. A second registry, with
 * its own context and no handlers in it, is machinery built for an AC rather
 * than for a user.
 *
 * So no ledger row either. The ledger answers "which effects have run against
 * this order", and a row for something that is not an effect makes that
 * question unanswerable without a filter — the argument the model's doc comment
 * already makes for guards, applied to the same shape.
 *
 * What survives of AC 6 is its GUARANTEE, and it holds by construction: close
 * is one transaction, so it cannot partially apply. What is lost is a named
 * failing leg, and there is no leg to name.
 *
 * Closure is not unrecorded. It is on the order (`closedAt`,
 * `closedByAdminId`), in the audit log, and in the timeline.
 */

/** Freeze an order into a settled period. */
export async function closeOrder(
  orderId: string,
  actorId: string,
  access: OrgReach,
): Promise<OrderWithDetail> {
  const order = await findOrderInOrganization(orderId, access);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  if (order.closedAt) throw new ConflictError({ messageKey: "order_close.already_closed" });

  const state = await resolveOrderState(order.stateKey);
  // A state the workflow no longer knows cannot be asked whether it is
  // finished, and closing on a guess is the wrong side to err on.
  if (!state) throw new ConflictError({ messageKey: "order_close.state_unknown" });
  if (!state.isTerminal) {
    throw new ConflictError({
      messageKey: "order_close.not_finished",
      params: { state: order.stateKey },
    });
  }

  // 🔒 The close is claimed, not read-then-written (F-510): the write names the
  // open order it expects, so of two closes at once one stamps it and the other
  // finds it closed and answers 409 with the existing key. A plain update let
  // both answer 200 and the second overwrite the first one's name and time.
  const claimed = await prisma.order.updateMany({
    where: { id: order.id, closedAt: null },
    data: { closedAt: new Date(), closedByAdminId: actorId },
  });
  if (claimed.count === 0) throw new ConflictError({ messageKey: "order_close.already_closed" });

  const updated = await findOrderById(orderId);
  /* c8 ignore next -- the row was just updated inside a committed transaction */
  if (!updated) throw new NotFoundError({ messageKey: "order.not_found" });
  return updated;
}

/**
 * Reverse a closure, on the record.
 *
 * Supervisory, and gated by its own capability at the route. The reason is
 * required because the capability check cannot substitute for it: knowing who
 * was permitted to reopen a settled period is not knowing why they did.
 *
 * Append-only (AC 5, AC 14). The row is created and never touched again, and
 * closing the order a second time leaves every earlier row where it is — an
 * order reopened twice has two rows, which is the case a `reopenedAt` column
 * would have overwritten and the case an investigator is looking for.
 */
export async function reopenOrder(
  orderId: string,
  actorId: string,
  reason: string,
  access: OrgReach,
): Promise<OrderWithDetail> {
  const trimmed = reason.trim();
  if (!trimmed) {
    throw new ValidationError(
      { reason: "order_close.reopen_reason_required" },
      { messageKey: "order_close.reopen_reason_required" },
    );
  }

  const order = await findOrderInOrganization(orderId, access);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  const closedAt = order.closedAt;
  if (!closedAt) throw new ConflictError({ messageKey: "order_close.not_closed" });

  await prisma.$transaction(async (tx) => {
    // The history row carries the closure it reverses, copied rather than
    // joined: the order's `closedAt` is overwritten by the next closure, and a
    // row pointing at it would then describe a closure that never happened.
    await tx.orderReopen.create({
      data: { orderId: order.id, actorId, reason: trimmed, closedAt },
    });
    await tx.order.update({
      where: { id: order.id },
      data: { closedAt: null, closedByAdminId: null },
    });
  });

  const updated = await findOrderById(orderId);
  /* c8 ignore next -- the row was just updated inside a committed transaction */
  if (!updated) throw new NotFoundError({ messageKey: "order.not_found" });
  return updated;
}

/**
 * This order's reopen history, oldest first.
 *
 * Oldest first and not newest: this is a sequence, and a period reopened three
 * times is read forwards. Every other admin list here defaults to newest first
 * because it is a queue of things to deal with; this one is a narrative.
 */
export async function listOrderReopens(
  orderId: string,
  access: OrgReach,
  query: ListQueryInput = {},
): Promise<{ reopens: OrderReopen[]; total: number; page: number; pageSize: number }> {
  // The querystring declares this contract's `sort`, `createdFrom`/`createdTo`
  // and id set, so they are resolved here rather than accepted and dropped
  // (#1127). Its default is still oldest first — the contract says so.
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where: listed, orderBy } = orderReopenListContract.resolve(query, dateContext);
  const page = resolvePage(query);
  // Narrowed through the ORDER, which is where this row's organisation lives —
  // `where: { orderId }` addressed the parent by its foreign key and proved
  // nothing about whether the parent was authorised, because that id came
  // straight from the URL (#1052). The caller's filters sit beside it under
  // `AND`, so they can narrow the history and never widen it.
  const where: Prisma.OrderReopenWhereInput = {
    AND: [listed, { orderId, order: whereForOrg(access.orgScope, access.organizationId) }],
  };
  const [reopens, total] = await Promise.all([
    prisma.orderReopen.findMany({
      where,
      orderBy: orderBy,
      skip: page.skip,
      take: page.take,
    }),
    prisma.orderReopen.count({ where }),
  ]);
  return { reopens, ...pageMeta(total, page) };
}
