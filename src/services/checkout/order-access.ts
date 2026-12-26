import { hashOpaqueToken } from "../../utils/crypto.js";
import { NotFoundError } from "../../utils/app-error.js";
import { findUserById } from "../../repositories/user/user.repository.js";

/**
 * Who may act on an order (#862).
 *
 * ## Why this file exists at all
 *
 * The rule used to live in two services, written out twice and independently —
 * `payment.service.ts` and `offline-payment.service.ts` — and both of them
 * described the same policy in their own words:
 *
 * > A user order requires its owner; a guest order is authorised by its id
 * > alone.
 *
 * That was not a forgotten guard. It was a decision, recorded twice, and the
 * duplication is what let a THIRD endpoint arrive behind it without anybody
 * re-examining the trade-off: `POST /checkout/{orderId}/offline-payment/receipt`
 * is where a caller asserts *"I have sent the bank transfer"*, and an operator's
 * queue exists to act on that assertion. One policy was covering a read, a
 * payment, and a claim that money had moved — three endpoints of very different
 * consequence.
 *
 * So the rule is written ONCE, here, and both services call it. A future
 * endpoint on this surface gets the rule by asking for it rather than by
 * somebody remembering to copy a sentence.
 *
 * ## What replaced "the id is the credential"
 *
 * The load-bearing argument was that a cuid is unguessable. It is — and it is
 * not SECRET. An order id travels in URLs, `Referer` headers, browser history,
 * screenshots, support tickets and email, and none of those treat it as a
 * credential because nothing ever told them it is one. It is an identifier being
 * used as a bearer token for a money-moving action.
 *
 * A guest order now records the `cart_token` it was placed from (hashed), which
 * is a credential the guest ALREADY HOLDS: nothing new to deliver, nothing new
 * to lose, no second token to expire. Of the options #862 lists, it is the only
 * one that adds no new artefact to the flow.
 *
 * ## The refusal is a 404, and stays one
 *
 * Not 403. A 403 would confirm that the id names a real order, which hands an
 * attacker the one bit they were missing — and the same refusal has always been
 * a 404 for a user order, for exactly that reason.
 */

/** Everything the rule reads. Deliberately small, so the rule is auditable. */
export interface OrderAccessSubject {
  userId: string | null;
  guestTokenHash: string | null;
  /** The contact the order was placed with — the guest's only other identity. */
  email: string | null;
  phone: string | null;
}

export interface OrderAccessClaim {
  /** The verified session's user id, or null for an anonymous caller. */
  requesterUserId: string | null;
  /** The raw `cart_token` cookie the request arrived with, if any. */
  guestToken?: string | null;
  /**
   * A PAYMENT LINK authorised this (M39 T39.5a). The link is bound to the order,
   * unexpired, unrevoked and amount-matched, so it has already proved the bearer
   * may pay THIS order. Kept as its own input rather than folded into the others
   * because "a link said so" and "this is my order" are different
   * authorisations, and collapsing them would make the link path
   * indistinguishable from the weaker one.
   */
  authorisedByLink?: boolean;
}

/**
 * May this claim act on this order?
 *
 * A user order wants its owner. A guest order wants the cart token it was placed
 * from — or, for a SIGNED-IN caller, the address the order carries: they proved
 * possession of that mailbox to sign in, and a guest order placed with it is
 * theirs in every sense the product recognises. Without that second path a guest
 * who ordered and then created an account would lose the order, because signing
 * in drops the guest cart cookie (`resolveCartForRequest` merges and clears it).
 *
 * That second path is NOT "email is a credential". The address is not supplied by
 * the caller and is never compared to anything they typed: it is read off the
 * account, and only once the account has PROVED it (`emailVerifiedAt`, F-089).
 * A session alone does not prove the address: an operator may set one nobody
 * confirmed, and the phone-code door signs such an account in. An anonymous caller cannot reach this
 * branch at all, which is what separates it from §6.2's question about
 * `/orders/lookup`.
 */
export async function mayActOnOrder(
  order: OrderAccessSubject,
  claim: OrderAccessClaim,
): Promise<boolean> {
  if (claim.authorisedByLink) return true;

  if (order.userId) return order.userId === claim.requesterUserId;

  if (claim.guestToken && order.guestTokenHash) {
    if (hashOpaqueToken(claim.guestToken) === order.guestTokenHash) return true;
  }

  // The second path, and the ONLY one a signed-in caller has on a guest order.
  // Read lazily: an anonymous caller never reaches it, and a caller whose cart
  // token matched never reaches it either, so the common paths pay nothing.
  if (!claim.requesterUserId) return false;
  const requester = await findUserById(claim.requesterUserId);
  // 🔒 A PROVED address only (F-089): an account an operator made, or whose
  // address they changed, with an unconfirmed address would otherwise pay for,
  // and so act on, any guest order placed with it.
  // A phone the same way (#68), and each compared only where the order has one:
  // null is not an address two people share.
  if (!requester) return false;
  const emailProved = requester.emailVerifiedAt !== null && requester.email === order.email;
  const phoneProved = requester.phoneVerifiedAt !== null && requester.phone === order.phone;
  return (order.email !== null && emailProved) || (order.phone !== null && phoneProved);

  // A guest order placed before #862 has no `guestTokenHash` and cannot grow
  // one, so it falls through both paths and is unreachable by a guest — an
  // operator settles it through a payment link. Returning true for a missing
  // credential "for compatibility" would keep exactly the hole this closes, on
  // every order an attacker already cares about.
}

/** The same rule, as the refusal the payment surface owes. */
export async function assertMayActOnOrder(
  order: OrderAccessSubject,
  claim: OrderAccessClaim,
): Promise<void> {
  if (!(await mayActOnOrder(order, claim))) {
    throw new NotFoundError({ messageKey: "order.not_found" });
  }
}
