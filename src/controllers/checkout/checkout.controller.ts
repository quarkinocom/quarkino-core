import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveCartForRequest } from "../../services/cart/cart-session.js";
import {
  createOrderFromCart,
  previewCheckout,
  type CheckoutBody,
} from "../../services/checkout/checkout.service.js";
import { startPaymentForOrder } from "../../services/checkout/payment.service.js";
import { cartTokenOf } from "../../services/cart/cart-session.js";
import { edgeCountry } from "../../services/commerce/tax/edge-country.js";
import { deviceIdOf } from "../../utils/session-transport.js";
import { toOrderDTO } from "../../models/order/order.mappers.js";

/**
 * Who a guest's checkout is, for its `Idempotency-Key`: this storefront's cart
 * token. A guest without one has an empty cart, so nothing to repeat.
 */
export function checkoutGuestOwner(request: FastifyRequest): string | null {
  return cartTokenOf(request);
}

export async function postCheckout(
  request: FastifyRequest<{ Body: CheckoutBody }>,
  reply: FastifyReply,
) {
  const cart = await resolveCartForRequest(request, reply);
  const order = await createOrderFromCart(
    cart,
    request.body,
    request.authUserId ?? null,
    // The language THIS request negotiated (M39 T39.1h), frozen onto the order
    // so a receipt sent months later still speaks it. Resolved rather than read
    // off the memo: the memo is only populated by routes that have already
    // asked, and checkout is not one of them.
    await resolveRequestLocale(request),
    await edgeCountry(request.headers),
    {
      ipAddress: request.ip || null,
      deviceId: deviceIdOf(request) ?? null,
      // An operator acting as the buyer cannot accept for them (see
      // `postAcceptTermsDocument`): the order still names the version.
      personal: !request.impersonatorId,
    },
  );
  return reply
    .header("cache-control", "private, no-store")
    .code(201)
    .send({ order: toOrderDTO(order) });
}

/** The order a checkout would place, priced and not placed. */
export async function postCheckoutPreview(
  request: FastifyRequest<{ Body: Omit<CheckoutBody, "consentAccepted"> }>,
  reply: FastifyReply,
) {
  const cart = await resolveCartForRequest(request, reply);
  const preview = await previewCheckout(
    cart,
    request.body ?? {},
    request.authUserId ?? null,
    await edgeCountry(request.headers),
  );
  return reply.header("cache-control", "private, no-store").code(200).send(preview);
}

export async function postPay(
  request: FastifyRequest<{
    Params: { orderId: string };
    Body?: { storeCard?: boolean; returnUrl?: string };
  }>,
  reply: FastifyReply,
) {
  const session = await startPaymentForOrder(
    request.params.orderId,
    request.authUserId ?? null,
    false,
    cartTokenOf(request),
    request.body?.storeCard ?? false,
    request.body?.returnUrl ?? null,
  );
  return reply.header("cache-control", "private, no-store").code(200).send(session);
}
