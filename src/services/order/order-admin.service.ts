import { listOrders } from "../../repositories/order/order.repository.js";
import {
  findOrderInOrganization,
  type OrgReach,
} from "../../repositories/order/order.repository.js";
import { toAdminOrderDTO, toOrderDTO } from "../../models/order/order.mappers.js";
import type { AdminOrderDTO, OrderDTO } from "../../models/order/order.types.js";
import { transitionOrder } from "./workflow/transition.service.js";
import { loadOrderWorkflow } from "./workflow/workflow.service.js";
import type { TransitionActor, TransitionInput } from "./workflow/types.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { orderListContract } from "../../models/order/order.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { pageMeta } from "../../utils/pagination.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Back-office order management. Since M29 T29.13 this file no longer knows the
 * fulfillment ladder: `NEXT_STAGE` and the per-stage email map are rows in
 * `order_transitions`, and every move goes through the one executor. What is
 * left here is the admin's view of it — listing, reading, and handing a
 * requested target state to the workflow.
 */

export interface AdminOrderListQuery extends ListQueryInput {
  /** Filter by state key (`paid`, `shipped`, …) — no longer an enum. */
  status?: string;
}

export interface AdminOrderListResult {
  orders: OrderDTO[];
  total: number;
  page: number;
  pageSize: number;
}

export async function listOrdersForAdmin(
  query: AdminOrderListQuery,
  organizationId: string,
): Promise<AdminOrderListResult> {
  // The contract resolves the sort, the date ranges and the page in one call,
  // and refuses an unsupported sort or an unparseable date rather than quietly
  // ignoring it. It also replaces the hand-rolled clamp this used to carry —
  // one of the #531 stragglers that never adopted `resolvePage`.
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = orderListContract.resolve(query, dateContext);
  const { rows, total } = await listOrders({
    filter: where,
    orderBy,
    ...(query.status ? { stateKey: query.status } : {}),
    skip: page.skip,
    take: page.take,
    organizationId,
  });
  return { orders: rows.map(toOrderDTO), ...pageMeta(total, page) };
}

/**
 * The admin's view of one order.
 *
 * The only read that returns `handedOverTo` (M50 T50.7, #280) — the LIST does
 * not, because a recipient's name is a detail of one order and not a column of
 * a table an operator scrolls past. The customer's own read of the same order
 * never returns it at all; see `toAdminOrderDTO` and D50.7.
 */
export async function getOrderForAdmin(orderId: string, access: OrgReach): Promise<AdminOrderDTO> {
  const order = await findOrderInOrganization(orderId, access);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  return toAdminOrderDTO(order);
}

export interface AdvanceOrderInput {
  /** The state to move to. Which moves exist is the workflow's answer. */
  status: string;
  trackingCode?: string | null;
  estimatedDeliveryAt?: string | null;
  note?: string | null;
  /**
   * The caller asks for exactly this order to move (F-199), which is what the
   * cancel moves want to hear. One order's own route says it; a batch does not,
   * so a selection is never cancelled, and refunded, in one press.
   */
  confirm?: boolean;
  /** Why it is cancelled. Mandatory for a confirmed cancel of a placed order. */
  reason?: string | null;
}

/**
 * Moves an order to a requested state on an admin's behalf. An illegal move is
 * a 409 naming the states the order could actually reach; a guard refusal is a
 * 422 carrying its reason.
 */
export async function advanceOrderStatus(
  orderId: string,
  input: AdvanceOrderInput,
  reach: OrgReach,
  /**
   * 🔒 `actor` is REQUIRED (#987) — see the call to `transitionOrder` below for
   * what the optional one cost. `notifyUser` stays optional; it suppresses a
   * customer email and cannot grant anything.
   */
  opts: { notifyUser?: boolean; actor: TransitionActor },
): Promise<OrderDTO> {
  // The most consequential of the family and the last one measured (#1052). A
  // status transition is not a field edit: it runs the workflow's effects — the
  // customer notification, the stock commitment, the event the shop's own
  // reporting reads — against a shop whose operator did not ask for any of it.
  const current = await findOrderInOrganization(orderId, reach);
  if (!current) throw new NotFoundError({ messageKey: "order.not_found" });
  await assertNotFinalisedByHand(current.stateKey, input.status);
  if (input.confirm) await assertCancelReason(current.stateKey, input);
  if (input.estimatedDeliveryAt) {
    const eta = new Date(input.estimatedDeliveryAt);
    if (Number.isNaN(eta.getTime())) throw new ConflictError({ messageKey: "order.invalid_eta" });
  }

  const transitionInput: TransitionInput = {
    ...(input.trackingCode !== undefined ? { trackingCode: input.trackingCode } : {}),
    ...(input.estimatedDeliveryAt !== undefined
      ? { estimatedDeliveryAt: input.estimatedDeliveryAt }
      : {}),
    ...(input.note !== undefined ? { note: input.note } : {}),
    ...(input.confirm ? { confirm: true } : {}),
    ...(input.reason !== undefined ? { reason: input.reason } : {}),
    ...(opts.notifyUser !== undefined ? { notifyUser: opts.notifyUser } : {}),
  };

  // 🔒 There is no default here any more (#987). "Without a named actor this is
  // trusted back-office code (a bulk run, a test)" is what this said, and the
  // bulk run was the counter-example: `orders:advance` calls this with no actor
  // for an id and a status BOTH taken from the request, so an operator could
  // bulk-advance an order to `paid` — driving `settle_payment`, which is
  // `allowAdmin: false` exactly so no admin route may do that by hand, with the
  // stock commit and the coupon count behind it. A default that means "grant
  // everything" is not a default, and the four callers each had a real answer.
  const { order } = await transitionOrder(orderId, input.status, opts.actor, transitionInput);
  return toOrderDTO(order);
}

/** A placed order is cancelled for a reason somebody can read later (F-199). */
async function assertCancelReason(fromKey: string, input: AdvanceOrderInput): Promise<void> {
  const { stateByKey } = await loadOrderWorkflow();
  if (stateByKey.get(fromKey)?.isEntry) return;
  if (stateByKey.get(input.status)?.category !== "CANCELLED") return;
  if (!input.reason?.trim()) {
    throw new ValidationError(
      { reason: "order.cancel_reason_required" },
      { messageKey: "order.cancel_reason_required" },
    );
  }
}

/**
 * A draft becomes an order by being FINALISED, never by a status move (F-118).
 *
 * The edge is in the graph and an operator may take it, because finalising takes
 * it. Taken alone it made an order with no consent, a draft's number, no
 * delivery slot, no claim on its codes and no frozen rules. Giving a draft up
 * is a status move like any other.
 */
async function assertNotFinalisedByHand(fromKey: string, toKey: string): Promise<void> {
  const { stateByKey } = await loadOrderWorkflow();
  if (!stateByKey.get(fromKey)?.isEntry) return;
  const target = stateByKey.get(toKey);
  if (target && target.category !== "CANCELLED") {
    throw new ConflictError({ messageKey: "order_desk.finalise_required" });
  }
}

/**
 * Refunds a paid order. The Stripe call, the reversal and the event are all the
 * `refund` transition's own business now — this only names the destination.
 *
 * Takes a reach, on the same reasoning as `advanceOrderStatus` above and for a
 * surface that is strictly more consequential: this one moves money out. It
 * carried neither a reach nor an actor until wave 2, so an operator holding
 * `orders.process` anywhere could refund any order in the instance by id, as
 * the system, with the workflow's own gate never consulted (#930, #1052).
 */
export async function refundOrder(
  orderId: string,
  reach: OrgReach,
  actor: TransitionActor,
): Promise<OrderDTO> {
  if (!(await findOrderInOrganization(orderId, reach))) {
    throw new NotFoundError({ messageKey: "order.not_found" });
  }
  const { order } = await transitionOrder(orderId, "refunded", actor);
  return toOrderDTO(order);
}

/** Every state an admin may filter or move to — the workflow, for the UI. */
export async function listOrderStatesForAdmin() {
  const workflow = await loadOrderWorkflow();
  return workflow.states.map((state) => ({
    key: state.key,
    name: state.name,
    nameKey: state.nameKey,
    category: state.category,
    isInitial: state.isInitial,
    isTerminal: state.isTerminal,
    sortOrder: state.sortOrder,
  }));
}
