import type { FastifyInstance } from "fastify";
import { instanceOnly } from "../../plugins/instance-guard.js";
import {
  adminCountWalletDeposits,
  adminGetWalletDeposit,
  adminGetWalletDeposits,
} from "../../controllers/wallet/wallet-top-up.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  adminWalletDepositCountQuerySchema,
  adminWalletDepositCountResponseSchema,
  adminWalletDepositListQuerySchema,
  adminWalletDepositListResponseSchema,
  adminWalletDepositParamsSchema,
  adminWalletDepositResponseSchema,
} from "../../models/wallet/wallet-deposit.schemas.js";
import type {
  StaffDepositFilter,
  StaffDepositsQuery,
} from "../../services/wallet/wallet-deposit-history.service.js";

/**
 * The deposits of every wallet, for staff (M81 T81.10; registered under
 * `/admin/wallet/deposits`).
 *
 * `GET /admin/wallets` lists the wallets of one person, so a deposit could be
 * found only by somebody who already knew whose it was. This is the other way
 * round: every deposit, newest first, narrowed by its status, its owner, the
 * product, the payment method and when it was opened.
 *
 * Read-only, and guarded by a permission of its own, `wallet_deposits.*`: a
 * finance or support desk answers "where is my top-up" without holding the
 * rest of `users.*`. `users:manage` and `users:read` reach it as well, so
 * whoever could read a wallet before can read this. Deciding a payment is the
 * payments queue's (`payments:review`), and crediting by hand is
 * `wallet_adjust:manage`; neither is here.
 */
export default function adminWalletDepositRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = [
    fastify.requirePermission("wallet_deposits.list", "wallet_deposits.list"),
    instanceOnly("wallet_deposits.list", "wallet.instance_only"),
  ];
  const can_view = [
    fastify.requirePermission("wallet_deposits.view", "wallet_deposits.view"),
    instanceOnly("wallet_deposits.view", "wallet.instance_only"),
  ];

  const secured = { cookieAuth: [] };

  fastify.get<{ Querystring: StaffDepositsQuery }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin"],
        summary: "The top-ups (deposits) of every wallet, newest first, by cursor",
        operationId: "listWalletDeposits",
        "x-stability": "experimental",
        description:
          "Every deposit of the instance, with whose wallet it is in, its status, what is " +
          "credited and what was paid, the product by the name it had, the store or the payment " +
          "method, and the payment's tracking code, status and refusal reason where the instance " +
          "took one. Read after a position: `nextCursor` is sent back unchanged as `cursor`. " +
          "Filters: `status`, `userId`, `productKey`, `method`, and the instants `from` " +
          "(inclusive) and `to` (exclusive) a deposit was opened between. The wallet is " +
          "instance-wide, so the list is not narrowed by an organisation.",
        security: [secured],
        querystring: adminWalletDepositListQuerySchema,
        response: {
          200: adminWalletDepositListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    adminGetWalletDeposits,
  );

  fastify.get<{ Querystring: StaffDepositFilter }>(
    "/count",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin"],
        summary: "How many top-ups (deposits) the list's filters match",
        operationId: "countWalletDeposits",
        "x-stability": "experimental",
        description:
          "The number behind `GET /admin/wallet/deposits/` with the same `status`, `userId`, " +
          "`productKey`, `method`, `from` and `to`. The list pages by cursor and answers no total; " +
          "ask here when a screen shows one. It counts the whole instance's, so it is for an operator " +
          "who speaks for the instance (acting in the root organisation, or holding the permission " +
          "with `:all_orgs`); anyone else is 403 `wallet.instance_only`.",
        security: [secured],
        querystring: adminWalletDepositCountQuerySchema,
        response: {
          200: adminWalletDepositCountResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    adminCountWalletDeposits,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin"],
        summary: "One top-up (deposit) of any wallet",
        operationId: "getWalletDeposit",
        "x-stability": "experimental",
        security: [secured],
        params: adminWalletDepositParamsSchema,
        response: {
          200: adminWalletDepositResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    adminGetWalletDeposit,
  );
}
