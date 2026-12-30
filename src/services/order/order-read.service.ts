import type { Prisma } from "../../generated/prisma/client.js";
import { ORDER_STATUS_CATEGORIES } from "../../models/order/order.schemas.js";
import { loadOrderWorkflow } from "./workflow/workflow.service.js";
import {
  claimGuestOrder,
  countOrdersForUserByState,
  findOrderById,
  findOrderByNumber,
  listOrdersForUserPage,
  type OrderWithDetail,
} from "../../repositories/order/order.repository.js";
import type { CustomerOrderView, PhoneProofOrderView } from "../../models/order/order.types.js";
import { toPhoneProofOrder } from "../../models/order/order.mappers.js";
import { withinGuestLookupBudget } from "./guest-lookup-budget.js";
import {
  presentCustomerOrder,
  presentCustomerOrders,
  type CustomerOrderReader,
} from "./customer-order-view.js";
import { NotFoundError } from "../../utils/app-error.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { completePhoneNumber, inAsciiDigits } from "../../utils/phone.js";
import { normalise } from "../auth/identifiers.js";
import { otpPolicy } from "../settings/auth-settings.js";
import { customerVisibleOrderFilter, isCustomerVisibleOrder } from "./order-visibility.js";
import { pageMeta } from "../../utils/pagination.js";
import { defaultListContract, type ListQueryInput } from "../../utils/list-query.js";
import { listDateContext } from "../settings/report-settings.js";

/** The state groups a storefront's order tabs are cut by. */
export type OrderCategory = (typeof ORDER_STATUS_CATEGORIES)[number];

/**
 * The states of the groups `category` names (`PENDING,PROCESSING`), as a
 * filter; none for no `category`. A state an operator added is in its own
 * group, so a shop's own `in_atelier` is under PROCESSING with no setting.
 */
async function categoryFilter(category: string | undefined): Promise<Prisma.OrderWhereInput> {
  if (!category) return {};
  const wanted = new Set(category.split(","));
  const keys = (await loadOrderWorkflow()).states
    .filter((state) => wanted.has(state.category))
    .map((state) => state.key);
  return { stateKey: { in: keys } };
}

export async function listMyOrders(
  userId: string,
  { category, ...query }: ListQueryInput & { category?: string } = {},
  reader: CustomerOrderReader = { locale: "en" },
) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = defaultListContract.resolve(query, dateContext);
  const { rows, total } = await listOrdersForUserPage(userId, {
    // An order in a state the customer may not be shown — a DRAFT an operator
    // is still building (M39 T39.1b) — is not in their history.
    // ANDed, not merged (#694): the second fragment is an ACCESS rule, and a
    // merge would let a contract key silence it — or be silenced by it.
    filter: {
      AND: [where, await customerVisibleOrderFilter(), await categoryFilter(category)],
    },
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { orders: await presentCustomerOrders(rows, reader), ...pageMeta(total, page) };
}

/**
 * How many of the reader's orders each state group holds, for a storefront's
 * tabs, and how many the list shows in all. Counted over what the list shows
 * (a draft is not counted), in one grouped read. An order in a state the
 * workflow no longer has is in `total` and in no group, as the list filtered
 * by any group leaves it out.
 */
export async function countMyOrders(
  userId: string,
): Promise<{ counts: Record<OrderCategory, number>; total: number }> {
  const [workflow, byState] = await Promise.all([
    loadOrderWorkflow(),
    countOrdersForUserByState(userId, await customerVisibleOrderFilter()),
  ]);
  const counts = Object.fromEntries(ORDER_STATUS_CATEGORIES.map((c) => [c, 0])) as Record<
    OrderCategory,
    number
  >;
  let total = 0;
  for (const [stateKey, count] of byState) {
    total += count;
    const state = workflow.stateByKey.get(stateKey);
    if (state) counts[state.category] += count;
  }
  return { counts, total };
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

/**
 * What a guest proves beside the order number: the order's email, or the phone
 * on its delivery address. The schema lets exactly one through.
 */
export type GuestOrderProof =
  { email: string; phone?: undefined } | { phone: string; email?: undefined };

/**
 * One phone number as a comparable key: E.164 where it can be completed (a
 * national form takes the instance's calling code), else the loose lookup form.
 * Null for something that is not a phone at all, which matches nothing.
 */
function phoneKey(raw: string, callingCode: string | null): string | null {
  return completePhoneNumber(raw.trim(), callingCode) ?? normalise("phone", raw);
}

/** Whether `typed` is the phone the order was placed with (#68), or was sent to. */
async function provesPhone(order: OrderWithDetail, typed: string): Promise<boolean> {
  const { defaultCallingCode } = await otpPolicy();
  const theirs = phoneKey(typed, defaultCallingCode);
  if (theirs === null) return false;
  return [order.phone, (order.shipTo as { phone?: unknown } | null)?.phone].some(
    (stored) =>
      typeof stored === "string" &&
      stored.trim() !== "" &&
      phoneKey(stored, defaultCallingCode) === theirs,
  );
}

/**
 * Guest visibility: an order is looked up by its number and the matching email
 * or phone. Every way of not matching (no such number, another email, another
 * phone, an order with no phone, a draft) is the one 404, so an answer never
 * tells whether a number or an address has orders.
 */
export async function loadGuestOrder(
  orderNumber: string,
  proof: GuestOrderProof,
): Promise<OrderWithDetail> {
  const order = await matchGuestOrder(orderNumber, proof);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  return order;
}

/**
 * An order by its number as a person types it: with spaces around it, and in the
 * digits of a Persian or an Arabic keyboard. As typed first, since a number an
 * import brought is kept as it was.
 */
async function findOrderByTypedNumber(typed: string): Promise<OrderWithDetail | null> {
  const order = await findOrderByNumber(typed.trim());
  const folded = order ? null : inAsciiDigits(typed);
  return folded === null ? order : findOrderByNumber(folded);
}

/** The order the pair proves, or null for every way of not matching. */
async function matchGuestOrder(
  orderNumber: string,
  proof: GuestOrderProof,
): Promise<OrderWithDetail | null> {
  const order = await findOrderByTypedNumber(orderNumber);
  const matches =
    order !== null &&
    (proof.email !== undefined
      ? order.email?.toLowerCase() === proof.email.trim().toLowerCase()
      : await provesPhone(order, proof.phone));
  return order && matches && (await isCustomerVisibleOrder(order)) ? order : null;
}

/**
 * `loadGuestOrder` spending the proof's budget of failed tries
 * (`guest-lookup-budget.ts`): ten per phone, or per email, per hour. A spent
 * budget is the same 404 as a miss, the right pair included; a match costs
 * nothing. A phone with no lookup form can match nothing and is not counted.
 */
async function loadGuestOrderWithinBudget(
  orderNumber: string,
  proof: GuestOrderProof,
): Promise<OrderWithDetail> {
  const normalised =
    proof.email !== undefined
      ? proof.email.trim().toLowerCase()
      : phoneKey(proof.phone, (await otpPolicy()).defaultCallingCode);
  if (normalised === null) return loadGuestOrder(orderNumber, proof);
  let order: OrderWithDetail | null = null;
  const matched = await withinGuestLookupBudget(
    { kind: proof.email !== undefined ? "email" : "phone", normalised },
    async () => (order = await matchGuestOrder(orderNumber, proof)) !== null,
  );
  if (!matched || !order) throw new NotFoundError({ messageKey: "order.not_found" });
  return order;
}

/**
 * The guest's order proved by its EMAIL: the customer's order.
 *
 * The lookup's first read, so the one that spends the email's budget; the
 * tracker read after it finds the order this one already proved.
 */
export async function getGuestOrderStatus(
  orderNumber: string,
  email: string,
  reader: CustomerOrderReader = { locale: "en" },
): Promise<CustomerOrderView> {
  return presentCustomerOrder(await loadGuestOrderWithinBudget(orderNumber, { email }), reader);
}

/**
 * The guest's order proved by its PHONE: the phone proof's smaller answer
 * (`PHONE_PROOF_ORDER_FIELDS`: no address, no email, no money). Its own
 * function, so no caller can hand a phone the full view.
 */
export async function getGuestPhoneOrderStatus(
  orderNumber: string,
  phone: string,
  reader: CustomerOrderReader = { locale: "en" },
): Promise<PhoneProofOrderView> {
  const order = await loadGuestOrderWithinBudget(orderNumber, { phone });
  return toPhoneProofOrder(await presentCustomerOrder(order, reader));
}

/**
 * A guest order placed with this account's phone becomes the account's (#68).
 *
 * An order placed with an email follows it by itself, once the address is
 * proved. A phone does not: numbers are given out again, and an order placed
 * by a number's last holder must not open for its next one. So the buyer names
 * the order as well, and the number must be the one the order was PLACED with:
 * the phone on the delivery address is printed on the parcel, and may be
 * somebody else's.
 *
 * Every way of not matching is the lookup's 404, under the phone lookup's own
 * budget: an account with no confirmed phone, no such order, another phone, an
 * order somebody owns. An order that is already this account's answers as it
 * did the first time.
 */
export async function attachGuestOrder(
  userId: string,
  orderNumber: string,
  reader: CustomerOrderReader = { locale: "en" },
): Promise<CustomerOrderView> {
  const missing = () => new NotFoundError({ messageKey: "order.not_found" });
  const account = await findUserById(userId);
  const phone = account?.phoneVerifiedAt ? account.phone : null;
  if (!phone) throw missing();
  let order: OrderWithDetail | null = null;
  const matched = await withinGuestLookupBudget({ kind: "phone", normalised: phone }, async () => {
    // The lookup's own match, then the narrower proof: placed with it, not sent to it.
    const found = await matchGuestOrder(orderNumber, { phone });
    if (!found || found.phone !== phone) return false;
    if (found.userId !== userId && !(await claimGuestOrder(found.id, userId))) return false;
    order = found;
    return true;
  });
  if (!matched || !order) throw missing();
  return getMyOrder(userId, (order as OrderWithDetail).id, reader);
}
