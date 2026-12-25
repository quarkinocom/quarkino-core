import type { FastifyInstance } from "fastify";
import {
  deleteGiftPackagingOption,
  getGiftPackagingOption,
  getGiftPackagingOptions,
  patchGiftPackagingOption,
  postGiftPackagingOption,
} from "../../controllers/admin/admin-gift-packaging.controller.js";
import {
  createGiftPackagingBodySchema,
  giftPackagingEnvelopeSchema,
  giftPackagingIdParamsSchema,
  giftPackagingListResponseSchema,
  updateGiftPackagingBodySchema,
} from "../../models/cart/gift-packaging.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { GiftPackagingOptionInput } from "../../services/cart/gift-packaging.service.js";

/**
 * The gift wrapping a shop offers. Gated by the `shipping` capabilities: a box
 * is part of how a parcel leaves the shop, and the people who set delivery
 * prices set this one. A price is exact per currency, and an option is offered
 * only in the currencies it has a price in.
 */
export default function adminGiftPackagingRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("shipping.list", "shipping.list");
  const can_view = fastify.requirePermission("shipping.view", "shipping.view");
  const can_create = fastify.requirePermission("shipping.create", "shipping.create");
  const can_edit = fastify.requirePermission("shipping.edit", "shipping.edit");
  const can_destroy = fastify.requirePermission("shipping.destroy", "shipping.destroy");

  const tag = "admin-gift-packaging";
  const sec = [{ cookieAuth: [] }];

  fastify.get(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "The gift packaging options, with the currencies each has no price in",
        operationId: "listGiftPackagingOptions",
        description:
          "Every option, lowest `position` first, with its prices and `missingCurrencies`: the " +
          "active currencies it has no price in, where a basket is not offered it. A handful per " +
          "shop, so the list is not paged.",
        security: sec,
        response: { 200: giftPackagingListResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getGiftPackagingOptions,
  );

  fastify.post<{ Body: GiftPackagingOptionInput }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Add a gift packaging option",
        operationId: "createGiftPackagingOption",
        description:
          "`key` is unique in the organisation (409 `gift_packaging.key_taken`). `prices` holds " +
          "one exact price per currency: a currency twice is 422 naming `prices`, one the " +
          "instance does not know is 422 `gift_packaging.currency_unknown`.",
        security: sec,
        body: createGiftPackagingBodySchema,
        response: {
          201: giftPackagingEnvelopeSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postGiftPackagingOption,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "One gift packaging option",
        operationId: "getGiftPackagingOption",
        security: sec,
        params: giftPackagingIdParamsSchema,
        response: {
          200: giftPackagingEnvelopeSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getGiftPackagingOption,
  );

  fastify.patch<{ Params: { id: string }; Body: GiftPackagingOptionInput }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Change a gift packaging option or its prices",
        operationId: "updateGiftPackagingOption",
        description:
          "`prices`, when sent, replaces the whole list. A basket that chose the option and is " +
          "no longer offered it (switched off, or no price in its currency) loses the choice on " +
          "its next read, told as `giftPackagingDropped`.",
        security: sec,
        params: giftPackagingIdParamsSchema,
        body: updateGiftPackagingBodySchema,
        response: {
          200: giftPackagingEnvelopeSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchGiftPackagingOption,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Remove a gift packaging option",
        operationId: "deleteGiftPackagingOption",
        description:
          "Answers with the option as it was. Its prices go with it, and so does every basket's " +
          "choice of it; an order placed with it keeps its own line, name and price.",
        security: sec,
        params: giftPackagingIdParamsSchema,
        response: {
          200: giftPackagingEnvelopeSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteGiftPackagingOption,
  );
}
