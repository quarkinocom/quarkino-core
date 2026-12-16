import type { FastifyInstance } from "fastify";
import { getWalletTopUpProducts } from "../../controllers/wallet/wallet-top-up.controller.js";
import { walletTopUpProductsResponseSchema } from "../../models/wallet/wallet-top-up.schemas.js";

/**
 * What a wallet top-up can be bought as (M80 T80.5), readable by anybody: a
 * price list is not a secret, and a client shows it before it knows which
 * wallet the buyer will pick.
 */
export default function walletTopUpProductRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/top-up-products",
    {
      schema: {
        tags: ["wallet"],
        summary: "List the top-up products on sale, and what a top-up may be",
        operationId: "listTopUpProducts",
        description:
          "`mode` says what `POST /me/wallets/{id}/deposits` accepts: `free_amount`, `products` " +
          "or `both`. `products` holds the listed products that are switched on and can be " +
          "bought right now, in the operator's order; it is empty in `free_amount` mode. Each " +
          "says how it is sold (`sales`): at a store whose receipt confirms it, through a " +
          "payment method, or both. A product whose store is not connected and that no module " +
          "takes a payment for is left out, and so is an `unlisted` one, which is bought by its " +
          "key. `title` and `description` are in the language the request asked for. At most " +
          "100 are listed.",
        response: { 200: walletTopUpProductsResponseSchema },
      },
    },
    getWalletTopUpProducts,
  );
}
