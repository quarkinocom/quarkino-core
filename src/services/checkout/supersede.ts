import { listOrdersFromCart } from "../../repositories/order/order.repository.js";
import { hasOpenPaymentFor } from "../../modules/payments/public/index.js";
import { availableTransitions, transitionOrder } from "../order/workflow/transition.service.js";
import { resolveOrderState } from "../order/workflow/workflow.service.js";
import { AppError, ConflictError } from "../../utils/app-error.js";
import { hashOpaqueToken } from "../../utils/crypto.js";

/** The reason a superseded order carries, as `cancelReason` and on its timeline. */
export const SUPERSEDED_REASON = "superseded";

const SYSTEM = { kind: "system", reason: "checkout:superseded" } as const;

/** Whether an order is this buyer's: their account's, or placed by the holder of this cart token. */
export function isBuyersOrder(
  order: { userId: string | null; guestTokenHash: string | null },
  cart: { token: string | null },
  userId: string | null,
): boolean {
  if (userId) return order.userId === userId;
  return (
    cart.token !== null &&
    order.userId === null &&
    order.guestTokenHash === hashOpaqueToken(cart.token)
  );
}

/**
 * A new checkout of a basket replaces the buyer's unpaid order from it (#275).
 *
 * A buyer who goes back and changes the delivery, the address or a quantity
 * checks out again. The earlier order was holding the pieces, so the new one
 * was refused on the buyer's own piece (`checkout.piece_unavailable`), and for
 * a basket with nothing to hold a second order was placed beside the first.
 *
 * Now each unpaid order of this buyer from this basket is cancelled first,
 * through the workflow's own route to a cancelled state, as the system with
 * the reason `superseded`. That route gives back everything the order held:
 * its pieces, its delivery seat, its store-credit hold, its coupon uses. The
 * move is written on the order's timeline and in its history. The buyer is
 * not sent a cancellation email: they are placing the order that replaces it.
 *
 * Refused, with the order's id, and nothing cancelled:
 *
 * - **Money may still arrive** for it (an attempt PENDING at a gateway, a
 *   receipt CLAIMED, a deposit taken): 409 `checkout.payment_in_flight`. The
 *   buyer finishes that payment, or withdraws it, then checks out again.
 * - **The workflow has no way to cancel it**, or its guards refuse: the same
 *   409, since what the buyer can do is the same.
 *
 * Two checkouts of one basket at once both find the earlier order; the
 * workflow's move is a conditional write, so one cancels it and the other is
 * answered 409 `checkout.in_progress`, never a second order beside the first.
 * That answer names no order: the other request has cancelled the earlier one
 * and has not placed its own yet.
 * Two FIRST checkouts find no earlier order to move, so `known`, every order the
 * basket had when this one looked, is returned: the order's own transaction
 * refuses when there is one more (`cartOrderedMeanwhile`, #356), and names it.
 *
 * Runs after the refusals that need nothing the earlier order holds (consent,
 * email, the address's place, a membership, a retired variant), so those leave
 * it as it was, and before the basket is priced: priced while the earlier order
 * still holds a code's only use, the code would be dropped from the basket. A
 * refusal that comes from pricing (the total changed, a delivery method that
 * no longer fits) therefore comes after the earlier order is cancelled. The
 * basket and its lines are untouched, so the buyer checks out again.
 */
export async function supersedeUnpaidOrders(
  cart: { id: string; token: string | null },
  userId: string | null,
): Promise<{ superseded: string[]; known: string[] }> {
  const fromCart = await listOrdersFromCart(cart.id);
  const superseded: string[] = [];
  for (const order of fromCart) {
    if (!isBuyersOrder(order, cart, userId)) continue;
    if (!["PENDING", "PARTIALLY_PAID"].includes(order.paymentStatus)) continue;
    const state = await resolveOrderState(order.stateKey);
    if (state?.category !== "PENDING") continue;
    const refuse = () =>
      new ConflictError({
        messageKey: "checkout.payment_in_flight",
        details: { orderId: order.id, orderNumber: order.orderNumber },
      });
    if (order.paymentStatus !== "PENDING" || (await hasOpenPaymentFor("order", order.id))) {
      throw refuse();
    }
    const options = await availableTransitions(order.stateKey, SYSTEM);
    const routes = await Promise.all(
      options.map(async (transition) => ({
        transition,
        to: await resolveOrderState(transition.toKey),
      })),
    );
    const cancel = routes.find((route) => route.to?.category === "CANCELLED");
    if (!cancel) throw refuse();
    try {
      await transitionOrder(order.id, cancel.transition.toKey, SYSTEM, {
        confirm: true,
        reason: SUPERSEDED_REASON,
        messageKey: "order.event.superseded_by_checkout",
        expectedState: order.stateKey,
        notifyUser: false,
      });
    } catch (error) {
      // Another checkout of this basket moved it first.
      if (error instanceof AppError && error.messageKey === "common.changed_since_read") {
        throw new ConflictError({ messageKey: "checkout.in_progress" });
      }
      // A guard refused (a receipt arrived in between, a deposit was taken).
      if (error instanceof AppError && (error.statusCode === 409 || error.statusCode === 422)) {
        throw refuse();
      }
      throw error;
    }
    superseded.push(order.id);
  }
  return { superseded, known: fromCart.map((order) => order.id) };
}
