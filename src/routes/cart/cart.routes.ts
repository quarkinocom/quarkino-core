import type { FastifyInstance } from "fastify";
import {
  deleteCoupon,
  deleteLine,
  getCart,
  getShippingQuote,
  getSuggestions,
  postCoupon,
  postGift,
  patchLine,
  postLine,
  postReserve,
} from "../../controllers/cart/cart.controller.js";
import {
  addLineBodySchema,
  applyCouponBodySchema,
  cartResponseSchema,
  cartSuggestionsQuerySchema,
  cartSuggestionsResponseSchema,
  couponCodeParamsSchema,
  giftBodySchema,
  lineKeyParamsSchema,
  productIdParamsSchema,
  removeLineQuerySchema,
  setLineQuantityBodySchema,
} from "../../models/cart/cart.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  cartShippingQuoteQuerySchema,
  offersResponseSchema,
} from "../../models/shipping/shipping.schemas.js";
import { featureGated } from "../../plugins/require-feature.js";

/**
 * The public cart surface. Every route is `authenticateOptional` — a guest cart
 * is keyed by the HttpOnly `cart_token` cookie, a signed-in user's by their id
 * (their guest bag merges in on first authenticated access). Cart responses are
 * `private, no-store` (set in the controller) so they're never cached.
 */
export default async function cartRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateOptional);

  fastify.get(
    "/",
    {
      schema: {
        tags: ["cart"],
        summary: "Get the current cart (guest via cookie, user via session)",
        operationId: "getCart",
        response: { 200: cartResponseSchema },
      },
    },
    getCart,
  );

  fastify.get<{
    Querystring: { country: string; region?: string; postcode?: string; divisionId?: string };
  }>(
    "/shipping-quote",
    {
      schema: {
        tags: ["cart"],
        summary: "Quote shipping for the current cart to a destination",
        operationId: "quoteCartShipping",
        description:
          "The shipping methods that serve the destination, priced for THIS basket: its lines (weight, " +
          "size, fragility), its subtotal, its currency and the buyer's benefits. The same answer " +
          "checkout charges. Never cached. `GET /shipping/offers` answers a destination alone.",
        querystring: cartShippingQuoteQuerySchema,
        response: { 200: offersResponseSchema, 400: errorRef },
      },
    },
    getShippingQuote,
  );

  fastify.get<{ Querystring: { limit?: number; currency?: string } }>(
    "/suggestions",
    {
      schema: {
        tags: ["cart"],
        summary: "Products to suggest beside the current cart",
        operationId: "getCartSuggestions",
        description:
          "Product cards for this basket: first those saved together with its products (the " +
          "precomputed pairs, each above the privacy floor), then those sharing its collections " +
          "and brands. Only the basket's own shop; never a product in the basket or saved for " +
          "later, one sold, or one this reader may not see. Empty, never a substitute, for an " +
          "empty basket or one with nothing related. Never cached.",
        querystring: cartSuggestionsQuerySchema,
        response: { 200: cartSuggestionsResponseSchema, 400: errorRef },
      },
    },
    getSuggestions,
  );

  fastify.post<{ Body: { productId: string; productUnitId?: string; quantity?: number } }>(
    "/lines",
    {
      schema: {
        tags: ["cart"],
        summary: "Add a product to the cart",
        operationId: "addCartLine",
        description:
          "The piece must be a published, in-stock product. A sold/unavailable piece → 409, an " +
          "unknown product → 404. Adding does not reserve. A product sold by variant is added " +
          "one variant at a time: `productUnitId` names it, each variant is its own line at its " +
          "own price, and leaving it out is a 422. A unit that is not one of the product's on " +
          "sale is the same 404 as an unknown product. `quantity` (default 1) may exceed 1 only " +
          "for a counted unit with that many free; otherwise 409 `cart.quantity_unavailable`. " +
          "Adding a unit already in the cart is a 409 `cart.piece_already_in_cart` whose " +
          "`details.lineKey` names the line, for `PATCH /cart/lines/{lineKey}`.",
        body: addLineBodySchema,
        response: {
          201: cartResponseSchema,
          400: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          503: errorRef,
        },
      },
    },
    postLine,
  );

  fastify.patch<{
    Params: { lineKey: string };
    Body: { quantity?: number; productUnitId?: string };
  }>(
    "/lines/:lineKey",
    {
      schema: {
        tags: ["cart"],
        summary: "Change a line's quantity, or swap it to another unit of its product",
        operationId: "setCartLineQuantity",
        description:
          "The line is named by the `lineKey` the cart answers with. `0` removes it. More than " +
          "1 needs a counted unit with that many free of other baskets' and orders' holds, " +
          "else 409 `cart.quantity_unavailable`; the answer never says how many are free. A " +
          "changed quantity releases a hold `POST /cart/reserve` placed for the line; checkout " +
          "holds the new number. An unknown `lineKey` → 404 `cart.line_not_found`. With " +
          "`productUnitId`, the line becomes that unit of the same product, through every check " +
          "`POST /cart/lines` makes; a refused swap leaves the line and its hold as they were. A " +
          "unit of another product → 404 `cart.product_not_found`; one already in the cart → 409 " +
          "`cart.piece_already_in_cart` with its `lineKey`.",
        params: lineKeyParamsSchema,
        body: setLineQuantityBodySchema,
        response: {
          200: cartResponseSchema,
          400: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          503: errorRef,
        },
      },
    },
    patchLine,
  );

  fastify.delete<{ Params: { productId: string }; Querystring: { productUnitId?: string } }>(
    "/lines/:productId",
    {
      schema: {
        tags: ["cart"],
        summary: "Remove a piece from the cart",
        operationId: "removeCartLine",
        description:
          "Removes the product from the cart. A cart may hold several variants of one product, " +
          "each on its own line: `productUnitId` removes that variant's line alone, and without " +
          "it every line of the product goes.",
        params: productIdParamsSchema,
        querystring: removeLineQuerySchema,
        response: { 200: cartResponseSchema, 400: errorRef },
      },
    },
    deleteLine,
  );

  fastify.post<{
    Body: { giftPackaging?: boolean; giftPackagingKey?: string | null; note?: string | null };
  }>(
    "/gift",
    {
      schema: {
        tags: ["cart"],
        summary: "Choose gift packaging (and an optional note)",
        operationId: "setCartGift",
        description:
          "`giftPackagingKey` names one of the basket's `giftPackagingOptions`; one not offered " +
          "in the basket's currency is 422 `cart.gift_packaging_unavailable`, and `null` takes " +
          "the packaging off. When it is sent, `giftPackaging` is not read. `giftPackaging` " +
          "alone works as it did: `true` takes the shop's default option (the first offered), " +
          "free where none is offered, and `false` takes any choice off. The packaging's price " +
          "is in `money.chargesMinor`.",
        body: giftBodySchema,
        response: { 200: cartResponseSchema, 400: errorRef, 422: errorRef },
      },
    },
    postGift,
  );

  fastify.post(
    "/reserve",
    {
      schema: {
        tags: ["cart"],
        summary: "Reserve every piece in the cart for the hold window (all-or-nothing)",
        operationId: "reserveCart",
        description:
          "Places a hold on all in-cart pieces atomically. If any piece isn't available the whole " +
          "reservation is rolled back (409). Refused with 403 when reservations are disabled.",
        response: { 200: cartResponseSchema, 403: errorRef, 409: errorRef, 422: errorRef },
      },
    },
    postReserve,
  );

  /*
   * The three coupon routes carry the `coupons` feature as well as `cart`
   * (#839).
   *
   * 🔴 They were under `cart` alone, so "Coupons & discounts: off" removed the
   * admin screens and left the customer-facing door wide open. Registered as a
   * nested scope rather than moved to their own prefix: the paths are part of
   * the cart's contract and a client should not have to learn a second one to
   * find them. An outer scope's hooks run first, so `cart` is still checked
   * before `coupons` — a shop with no cart at all does not disclose that it has
   * a coupon engine.
   *
   * The gate here closes the door. `resolveCartDiscounts` is what stops the
   * money, because a cart that already carries codes never comes back through
   * these routes.
   */
  await fastify.register(featureGated("coupons", couponRoutes));
}

function couponRoutes(fastify: FastifyInstance, _options: unknown, done: () => void) {
  fastify.post<{ Body: { code: string } }>(
    "/coupon",
    {
      schema: {
        tags: ["cart"],
        summary: "Apply a private code to the cart",
        operationId: "applyCartCoupon",
        description:
          "A cart may carry up to `coupons_max_per_cart` codes (M29 T29.12); codes compound in " +
          "the order they were applied. An unknown/inactive code, one already on the cart, one " +
          "over the limit, or an ineligible one → 422 with the reason; nothing is attached.",
        body: applyCouponBodySchema,
        response: { 200: cartResponseSchema, 400: errorRef, 422: errorRef },
      },
    },
    postCoupon,
  );

  fastify.delete(
    "/coupon",
    {
      schema: {
        tags: ["cart"],
        summary: "Remove every applied code from the cart",
        operationId: "clearCartCoupons",
        response: { 200: cartResponseSchema },
      },
    },
    deleteCoupon,
  );

  fastify.delete<{ Params: { code: string } }>(
    "/coupon/:code",
    {
      schema: {
        tags: ["cart"],
        summary: "Remove one applied code from the cart",
        operationId: "removeCartCoupon",
        description: "A code the cart is not carrying → 404; the other codes are left alone.",
        params: couponCodeParamsSchema,
        response: { 200: cartResponseSchema, 400: errorRef, 404: errorRef },
      },
    },
    deleteCoupon,
  );
  done();
}
