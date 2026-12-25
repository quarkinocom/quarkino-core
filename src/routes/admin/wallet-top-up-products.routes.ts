import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import {
  adminGetTopUpProduct,
  adminGetTopUpProducts,
  adminPatchTopUpProduct,
  adminPostTopUpProduct,
} from "../../controllers/wallet/wallet-top-up.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  createWalletTopUpProductBodySchema,
  patchWalletTopUpProductBodySchema,
  walletTopUpProductKeyParamsSchema,
  walletTopUpProductListQuerySchema,
  walletTopUpProductListResponseSchema,
  walletTopUpProductResponseSchema,
} from "../../models/wallet/wallet-top-up.schemas.js";
import type {
  TopUpProductInput,
  TopUpProductPatch,
} from "../../services/wallet/wallet-top-up.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/**
 * What a wallet top-up is sold as, managed in the panel (M80 T80.5).
 *
 * A product says how much credit a purchase is worth, what it costs, and how
 * it is sold: at a store, whose receipt provider verifies the purchase, through
 * a payment method the instance takes itself, or both (M81 T81.9). There is no
 * delete: a deposit points at the product it bought, so a product is switched
 * off instead.
 */
export default function adminWalletTopUpProductRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission(
    "wallet_top_up_products.list",
    "wallet_top_up_products.list",
  );
  const can_view = fastify.requirePermission(
    "wallet_top_up_products.view",
    "wallet_top_up_products.view",
  );
  const can_create = instanceWrite(
    fastify,
    "wallet_top_up_products.create",
    "wallet_top_up_products.create",
  );
  const can_edit = instanceWrite(
    fastify,
    "wallet_top_up_products.edit",
    "wallet_top_up_products.edit",
  );

  const tag = "admin";
  const sec = [{ cookieAuth: [] }];
  type Key = { key: string };

  fastify.get<{ Querystring: ListQueryInput }>(
    "/",
    {
      onRequest: can_list,
      config: { listCounts: { on: { enabled: true }, off: { enabled: false } } },
      schema: {
        tags: [tag],
        summary: "List the wallet top-up products",
        operationId: "listWalletTopUpProducts",
        security: sec,
        querystring: walletTopUpProductListQuerySchema,
        response: {
          200: walletTopUpProductListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    adminGetTopUpProducts,
  );

  fastify.post<{ Body: TopUpProductInput }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Create a wallet top-up product",
        operationId: "createWalletTopUpProduct",
        description:
          "A product starts switched off. It is sold at a store (`providerKey` and " +
          "`providerProductId`, together), through a payment method (`soldByPayment`), or " +
          "both, and can be switched on only while one of them works: a composed module " +
          "declares its receipt provider (`wallet.topUp.receiptProvider`) and the store is " +
          "connected, or a composed module takes payments. Otherwise → 422 " +
          "`wallet.receipt_provider_unavailable` for a product with a store and " +
          "`wallet.top_up_product_unsellable` for one without. A price under the floor the " +
          "setting `wallet_top_up_min_price` holds for its currency → 422 " +
          "`wallet.top_up_price_below_minimum`. The price's currency is the credit's unless " +
          "`priceCurrencyCode` says otherwise, and the title is the key unless `title` does. " +
          "A key that exists → 409.",
        security: sec,
        body: createWalletTopUpProductBodySchema,
        response: {
          201: walletTopUpProductResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    adminPostTopUpProduct,
  );

  fastify.get<{ Params: Key }>(
    "/:key",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "Get one wallet top-up product",
        operationId: "getWalletTopUpProduct",
        security: sec,
        params: walletTopUpProductKeyParamsSchema,
        response: {
          200: walletTopUpProductResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    adminGetTopUpProduct,
  );

  fastify.patch<{ Params: Key; Body: TopUpProductPatch }>(
    "/:key",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Change a wallet top-up product, or switch it on or off",
        operationId: "updateWalletTopUpProduct",
        description:
          "The key and the credit's currency do not change. A deposit already opened keeps " +
          "the credit, the price and the provider it was opened with. `null` for " +
          "`providerKey` and `providerProductId`, together, takes the product out of its " +
          "store. A product left switched on with no way of selling it that works → 422, as " +
          "on create; a price set under its currency's floor → 422 " +
          "`wallet.top_up_price_below_minimum`.",
        security: sec,
        params: walletTopUpProductKeyParamsSchema,
        body: patchWalletTopUpProductBodySchema,
        response: {
          200: walletTopUpProductResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    adminPatchTopUpProduct,
  );
}
