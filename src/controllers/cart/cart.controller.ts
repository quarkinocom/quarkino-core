import type { FastifyReply, FastifyRequest } from "fastify";
import {
  addLineToCart,
  buildCartView,
  removeLineFromCart,
  setCartGift,
  setCartNote,
  setLineQuantity,
  setLineSaved,
  swapLineUnit,
  type CartView,
} from "../../services/cart/cart.service.js";
import { displayCartLines, displayGiftPackaging } from "../../services/cart/cart-line-display.js";
import { resolveCartForRequest as resolveCart } from "../../services/cart/cart-session.js";
import { suggestionsForCart } from "../../services/cart/cart-suggestions.service.js";
import { CART_SUGGESTIONS_DEFAULT } from "../../models/cart/cart.schemas.js";
import { storefrontReadScope } from "../../services/organization/storefront-key.service.js";
import { reserveCart } from "../../services/cart/reservation.service.js";
import {
  applyCouponToCart,
  removeCouponFromCart,
} from "../../services/coupon/coupon-cart.service.js";
import { quoteShippingForCart } from "../../services/shipping/cart-quote.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { resolveMessage } from "../../i18n/message-catalog.js";

/**
 * A cart is private and volatile — never cache it, not even shared. Each
 * dropped code's reason is localized here (the service carries only the i18n
 * key + params so the message text is resolved in the request locale; M27
 * T27.8).
 */
async function sendCart(request: FastifyRequest, reply: FastifyReply, view: CartView, code = 200) {
  return reply
    .header("cache-control", "private, no-store")
    .code(code)
    .send({ cart: await cartPayload(request, view) });
}

/**
 * The cart as every cart answer carries it: its lines with their pictures,
 * addresses and options, and its dropped codes' reasons, in the reader's language.
 */
export async function cartPayload(request: FastifyRequest, view: CartView) {
  const locale = await resolveRequestLocale(request);
  const couponsDropped = view.couponsDropped.map((drop) => ({
    code: drop.code,
    reason: resolveMessage(drop.reasonKey, locale, {
      params: drop.reasonParams,
      fallback: drop.reasonKey,
    }),
  }));
  const giftPackagingDropped = view.giftPackagingDropped
    ? {
        reason: resolveMessage(view.giftPackagingDropped.reasonKey, locale, {
          fallback: view.giftPackagingDropped.reasonKey,
        }),
      }
    : null;
  const baseUrl = request.server.config.PUBLIC_APP_URL;
  // One pass over the basket and the saved lines, so the reads do not double.
  const [displayed, giftPackagingOptions] = await Promise.all([
    displayCartLines([...view.lines, ...view.saved], locale, baseUrl),
    displayGiftPackaging(view.giftPackagingOptions, baseUrl),
  ]);
  return {
    ...view,
    lines: displayed.slice(0, view.lines.length),
    saved: displayed.slice(view.lines.length),
    couponsDropped,
    giftPackagingOptions,
    giftPackagingDropped,
  };
}

export async function getCart(request: FastifyRequest, reply: FastifyReply) {
  const cart = await resolveCart(request, reply);
  return sendCart(request, reply, await buildCartView(cart, await resolveRequestLocale(request)));
}

export async function postLine(
  request: FastifyRequest<{
    Body: { productId: string; productUnitId?: string; quantity?: number };
  }>,
  reply: FastifyReply,
) {
  const cart = await resolveCart(request, reply);
  const updated = await addLineToCart(
    cart,
    request.body.productId,
    storefrontReadScope(request),
    request.body.productUnitId ?? null,
    request.body.quantity ?? 1,
  );
  return sendCart(
    request,
    reply,
    await buildCartView(updated, await resolveRequestLocale(request)),
    201,
  );
}

/**
 * What to suggest beside the basket. Private to the basket, so never cached.
 * The basket is found as every cart route finds it; an empty one gets an empty row.
 */
export async function getSuggestions(
  request: FastifyRequest<{ Querystring: { limit?: number; currency?: string } }>,
  reply: FastifyReply,
) {
  const cart = await resolveCart(request, reply);
  const suggestions = await suggestionsForCart(cart, {
    limit: request.query.limit ?? CART_SUGGESTIONS_DEFAULT,
    baseUrl: request.server.config.PUBLIC_APP_URL,
    currency: request.query.currency ?? null,
    locale: await resolveRequestLocale(request),
  });
  return reply.header("cache-control", "private, no-store").code(200).send({ suggestions });
}

export async function patchLine(
  request: FastifyRequest<{
    Params: { lineKey: string };
    Body: { quantity?: number; productUnitId?: string; saved?: boolean };
  }>,
  reply: FastifyReply,
) {
  const cart = await resolveCart(request, reply);
  const { quantity, productUnitId, saved } = request.body;
  // The schema sends `saved` alone.
  const updated =
    saved !== undefined
      ? await setLineSaved(cart, request.params.lineKey, saved, storefrontReadScope(request))
      : productUnitId
        ? await swapLineUnit(
            cart,
            request.params.lineKey,
            productUnitId,
            storefrontReadScope(request),
            quantity,
          )
        : await setLineQuantity(cart, request.params.lineKey, quantity!);
  return sendCart(
    request,
    reply,
    await buildCartView(updated, await resolveRequestLocale(request)),
  );
}

export async function deleteLine(
  request: FastifyRequest<{
    Params: { productId: string };
    Querystring: { productUnitId?: string };
  }>,
  reply: FastifyReply,
) {
  const cart = await resolveCart(request, reply);
  const updated = await removeLineFromCart(
    cart,
    request.params.productId,
    request.query.productUnitId ?? null,
  );
  return sendCart(
    request,
    reply,
    await buildCartView(updated, await resolveRequestLocale(request)),
  );
}

export async function postGift(
  request: FastifyRequest<{
    Body: { giftPackaging?: boolean; giftPackagingKey?: string | null; note?: string | null };
  }>,
  reply: FastifyReply,
) {
  const cart = await resolveCart(request, reply);
  let updated = await setCartGift(cart, request.body);
  if (request.body.note !== undefined) updated = await setCartNote(updated, request.body.note);
  return sendCart(
    request,
    reply,
    await buildCartView(updated, await resolveRequestLocale(request)),
  );
}

export async function postReserve(request: FastifyRequest, reply: FastifyReply) {
  const cart = await resolveCart(request, reply);
  // The view is built from what the reserve already resolved (#1145): the same
  // basket, the same price context, one pass.
  const resolved = await reserveCart(cart);
  return sendCart(
    request,
    reply,
    await buildCartView(cart, await resolveRequestLocale(request), resolved),
  );
}

export async function postCoupon(
  request: FastifyRequest<{ Body: { code: string } }>,
  reply: FastifyReply,
) {
  const cart = await resolveCart(request, reply);
  const updated = await applyCouponToCart(cart, request.body.code);
  return sendCart(
    request,
    reply,
    await buildCartView(updated, await resolveRequestLocale(request)),
  );
}

export async function deleteCoupon(
  request: FastifyRequest<{ Params: { code?: string } }>,
  reply: FastifyReply,
) {
  const cart = await resolveCart(request, reply);
  // No `:code` on the path removes every code; naming one removes just it.
  const updated = await removeCouponFromCart(cart, request.params.code);
  return sendCart(
    request,
    reply,
    await buildCartView(updated, await resolveRequestLocale(request)),
  );
}

export async function getShippingQuote(
  request: FastifyRequest<{
    Querystring: { country: string; region?: string; postcode?: string; divisionId?: string };
  }>,
  reply: FastifyReply,
) {
  const cart = await resolveCart(request, reply);
  const { country, region, postcode, divisionId } = request.query;
  const quote = await quoteShippingForCart(
    cart,
    {
      countryCode: country,
      regionCode: region ?? null,
      postcode: postcode ?? null,
      divisionId: divisionId ?? null,
    },
    await resolveRequestLocale(request),
  );
  // The answer is about this basket and this buyer: never shared, never stored.
  return reply.header("cache-control", "private, no-store").code(200).send(quote);
}
