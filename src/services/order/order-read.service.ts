import {
  findOrderById,
  findOrderByNumber,
  listOrdersForUserPage,
  type OrderWithDetail,
} from "../../repositories/order/order.repository.js";
import type { CustomerOrderView } from "../../models/order/order.types.js";
import {
  presentCustomerOrder,
  presentCustomerOrders,
  type CustomerOrderReader,
} from "./customer-order-view.js";
import { NotFoundError } from "../../utils/app-error.js";
import { customerVisibleOrderFilter, isCustomerVisibleOrder } from "./order-visibility.js";
import { pageMeta } from "../../utils/pagination.js";
import { defaultListContract, type ListQueryInput } from "../../utils/list-query.js";
import { listDateContext } from "../settings/report-settings.js";

export async function listMyOrders(
  userId: string,
  query: ListQueryInput = {},
  reader: CustomerOrderReader = { locale: "en" },
) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = defaultListContract.resolve(query, dateContext);
  const { rows, total } = await listOrdersForUserPage(userId, {
    // An order in a state the customer may not be shown — a DRAFT an operator
    // is still building (M39 T39.1b) — is not in their history.
    // ANDed, not merged (#694): the second fragment is an ACCESS rule, and a
    // merge would let a contract key silence it — or be silenced by it.
    filter: { AND: [where, await customerVisibleOrderFilter()] },
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { orders: await presentCustomerOrders(rows, reader), ...pageMeta(total, page) };
}

/**
 * A user may read only their own order (a cross-user id is a 404, not a 403).
 *
 * Exported as the LOADER rather than only as the DTO because the tracker
 * (M50 T50.8) has to be refused on exactly these terms — #229 AC 6 asks for no
 * new visibility path, and two functions that mean to agree about who may see
 * an order are two functions that will eventually disagree. Sharing the loader
 * is what makes the tracker's 404 byte-identical to this one's.
 *
 * It is THE rule, not one copy of it (#878). Cancel, withdraw, the invoice and
 * its documents, claims and claim evidence each carried the same condition
 * inline — seven copies, one of which (the claim service's) had already drifted
 * to admit a `null` user as "any owner" — so a change made here reached one
 * endpoint of the eight it looked like it governed. Every customer-facing
 * order read takes its order through this function now, and
 * `_meta/order-ownership-rule.test.ts` fails on a second definition.
 */
export async function loadMyOrder(userId: string, orderId: string): Promise<OrderWithDetail> {
  const order = await findOrderById(orderId);
  if (!order || order.userId !== userId || !(await isCustomerVisibleOrder(order))) {
    throw new NotFoundError({ messageKey: "order.not_found" });
  }
  return order;
}

export async function getMyOrder(
  userId: string,
  orderId: string,
  reader: CustomerOrderReader = { locale: "en" },
): Promise<CustomerOrderView> {
  return presentCustomerOrder(await loadMyOrder(userId, orderId), reader);
}

/** Guest visibility: an order is looked up by its number + the matching email. */
export async function loadGuestOrder(orderNumber: string, email: string): Promise<OrderWithDetail> {
  const order = await findOrderByNumber(orderNumber.trim());
  if (
    !order ||
    order.email.toLowerCase() !== email.trim().toLowerCase() ||
    !(await isCustomerVisibleOrder(order))
  ) {
    throw new NotFoundError({ messageKey: "order.not_found" });
  }
  return order;
}

export async function getGuestOrderStatus(
  orderNumber: string,
  email: string,
  reader: CustomerOrderReader = { locale: "en" },
): Promise<CustomerOrderView> {
  return presentCustomerOrder(await loadGuestOrder(orderNumber, email), reader);
}
