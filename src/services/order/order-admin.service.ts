import { listOrders } from "../../repositories/order/order.repository.js";
import {
  findOrderInOrganization,
  type OrgReach,
} from "../../repositories/order/order.repository.js";
import { deliveryAnswersOf, moneyByHandOf, presentOrdersForOperator } from "./admin-order-view.js";
import { settlementOfOrder } from "./order-settlement.js";
import { toAdminOrderDTO, toOrderDTO } from "../../models/order/order.mappers.js";
import type { AdminOrderDTO, OrderDTO } from "../../models/order/order.types.js";
import {
  assertTransitionAllowed,
  availableTransitions,
  transitionOrder,
} from "./workflow/transition.service.js";
import { listPaymentTransactionsFor } from "../../modules/payments/public/index.js";
import { transitionLabel } from "./workflow/transition-label.js";
import { loadOrderWorkflow } from "./workflow/workflow.service.js";
import type { TransitionActor, TransitionInput } from "./workflow/types.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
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
  /** Paid and not finished. */
  needsWork?: boolean;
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
    ...(query.needsWork ? { category: "PROCESSING" as const } : {}),
    ...(query.status ? { stateKey: query.status } : {}),
    skip: page.skip,
    take: page.take,
    organizationId,
  });
  return { orders: await presentOrdersForOperator(rows), ...pageMeta(total, page) };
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

/** The order's own page (#348): the same, with its seat, its codes and the money held by hand. */
export async function getOrderPageForAdmin(orderId: string, access: OrgReach) {
  const order = await findOrderInOrganization(orderId, access);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  const [presented, byHand, settlement] = await Promise.all([
    presentOrdersForOperator([order]),
    moneyByHandOf(order),
    settlementOfOrder(order),
  ]);
  const { deliverySlot, couponCodes } = presented[0]!;
  return {
    ...toAdminOrderDTO(order),
    deliverySlot,
    couponCodes,
    deliveryFormAnswers: deliveryAnswersOf(order.deliveryFormAnswers),
    moneyByHand: byHand,
    settlement,
  };
}

/** One move the caller may make on this order now (F-516). */
export interface AvailableMove {
  /** The state it moves to: the `status` a move is asked with. */
  status: string;
  /** The move's own name, as the workflow gives it. */
  label: string;
  /** The same in the reader's language, and its message key (`transitionLabel`). */
  localizedLabel: string;
  labelKey: string | null;
  /** Whether the move asks for a reason or a confirmation: cancelling does. */
  key: string;
}

/** The customer's payment of an order, as the page needs to name it (F-516). */
export interface OrderPaymentRef {
  id: string;
  trackingCode: string | null;
  status: string;
  providerKey: string;
  methodKey: string | null;
}

/**
 * What the order page asks beside the order itself (F-516): the moves THIS
 * operator may make from here and now, and the customer's payment. Both were
 * the page's own joins, over the workflow and the capabilities, and the join
 * is the server's to make: it already holds the one definition of "may".
 *
 * The moves are those the actor's own capabilities allow from the order's
 * state, as `transitionOrder` would judge them, less the one that is not made
 * by a status move at all (a draft is finalised on its own route). A closed
 * order has none: it is frozen until it is reopened.
 */
export async function describeOrderForAdmin(
  order: AdminOrderDTO,
  actor: { adminUserId: string; capabilities: ReadonlySet<string> },
): Promise<{ availableMoves: AvailableMove[]; payment: OrderPaymentRef | null }> {
  const moves = order.closedAt
    ? []
    : (
        await availableTransitions(order.status, {
          kind: "admin",
          adminUserId: actor.adminUserId,
          capabilities: actor.capabilities,
        })
      ).filter((transition) => transition.key !== "finalise_draft");
  // The attempt that was paid, else the latest the customer made.
  const attempts = await listPaymentTransactionsFor("order", order.id);
  const incoming = attempts.filter((attempt) => attempt.direction === "IN");
  const chosen = incoming.find((attempt) => attempt.status === "CONFIRMED") ?? incoming[0];
  return {
    availableMoves: moves.map((transition) => ({
      status: transition.toKey,
      label: transition.label,
      ...transitionLabel(transition),
      key: transition.key,
    })),
    payment: chosen
      ? {
          id: chosen.id,
          trackingCode: chosen.trackingCode,
          status: chosen.status,
          providerKey: chosen.providerKey,
          methodKey: chosen.methodKey,
        }
      : null,
  };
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
  /** What the customer is told of why, from the cancellation reasons' catalogue. */
  cancellationReasonKey?: string;
  /** Why it is cancelled. The cancel moves ask an operator for it. */
  reason?: string | null;
  /** The state the caller read the order in; a move from another is 409 (#132). */
  expectedState?: string;
}

/** What an advance is refused for before the workflow is asked: the order, the draft rule, the date. */
async function assertAdvanceAllowed(
  orderId: string,
  input: AdvanceOrderInput,
  reach: OrgReach,
): Promise<void> {
  const current = await findOrderInOrganization(orderId, reach);
  if (!current) throw new NotFoundError({ messageKey: "order.not_found" });
  await assertNotFinalisedByHand(current.stateKey, input.status);
  if (input.estimatedDeliveryAt) {
    const eta = new Date(input.estimatedDeliveryAt);
    if (Number.isNaN(eta.getTime())) throw new ConflictError({ messageKey: "order.invalid_eta" });
  }
}

function transitionInputOf(input: AdvanceOrderInput, notifyUser?: boolean): TransitionInput {
  return {
    ...(input.trackingCode !== undefined ? { trackingCode: input.trackingCode } : {}),
    ...(input.estimatedDeliveryAt !== undefined
      ? { estimatedDeliveryAt: input.estimatedDeliveryAt }
      : {}),
    ...(input.note !== undefined ? { note: input.note } : {}),
    ...(input.confirm ? { confirm: true } : {}),
    ...(input.reason !== undefined ? { reason: input.reason } : {}),
    ...(input.cancellationReasonKey !== undefined
      ? { cancellationReasonKey: input.cancellationReasonKey }
      : {}),
    ...(input.expectedState !== undefined ? { expectedState: input.expectedState } : {}),
    ...(notifyUser !== undefined ? { notifyUser } : {}),
  };
}

/**
 * Whether a move gives the order's money back, by its effects and not by its
 * name: a shop may add one of its own.
 */
const GIVES_MONEY_BACK: ReadonlySet<string> = new Set([
  "pre.refund_payment",
  "effect.refund_to_wallet",
]);

/**
 * 🔒 A selection of orders is never refunded in one press (#348). The cancel
 * moves were guarded by a confirmation a batch cannot give; the refund had
 * nothing, so one wrong choice in a list sent the money of every order picked
 * back at its gateway, which nothing undoes. A move that asks for a
 * confirmation is left to refuse in its own words.
 */
export async function assertBatchGivesNoMoneyBack(
  orderId: string,
  status: string,
  reach: OrgReach,
): Promise<void> {
  const order = await findOrderInOrganization(orderId, reach);
  if (!order) return;
  const { transitions } = await loadOrderWorkflow();
  const move = transitions.find((edge) => edge.fromKey === order.stateKey && edge.toKey === status);
  if (!move || move.guardKeys.includes("guard.customer_confirmed")) return;
  if ([...move.preEffectKeys, ...move.effectKeys].some((key) => GIVES_MONEY_BACK.has(key))) {
    throw new ConflictError({ messageKey: "order.refund_one_at_a_time" });
  }
}

/**
 * Every refusal of an advance, without the move (F-296): the checks above, then
 * the workflow's own read-only question (`assertTransitionAllowed`: the edge,
 * who may take it, its guards).
 */
export async function checkAdvanceOrder(
  orderId: string,
  input: AdvanceOrderInput,
  reach: OrgReach,
  actor: TransitionActor,
): Promise<void> {
  await assertAdvanceAllowed(orderId, input, reach);
  await assertTransitionAllowed(orderId, input.status, actor, transitionInputOf(input));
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
  await assertAdvanceAllowed(orderId, input, reach);

  const transitionInput = transitionInputOf(input, opts.notifyUser);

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
