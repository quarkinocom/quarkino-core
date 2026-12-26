import type { FastifyInstance } from "fastify";
import { instanceOnly } from "../../plugins/instance-guard.js";
import type { WalletDirection } from "../../generated/prisma/client.js";
import {
  adminGetUserWallets,
  adminGetWallet,
  adminGetWalletEntries,
  adminGetWalletEntry,
  adminGetWalletSummary,
  adminPostCreateWallet,
  adminPostWalletAdjust,
  adminPostWalletBackfill,
  adminPostWalletStatus,
} from "../../controllers/wallet/wallet.controller.js";
import {
  adminUserWalletsQuerySchema,
  adminWalletCreateBodySchema,
  adminWalletStatusBodySchema,
  walletAdjustBodySchema,
  walletBackfillResponseSchema,
  walletDetailResponseSchema,
  walletEntriesQuerySchema,
  walletEntriesResponseSchema,
  walletEntryParamsSchema,
  walletEntryResponseSchema,
  walletStatementSummaryQuerySchema,
  walletStatementSummaryResponseSchema,
  walletHistoryQuerySchema,
  walletIdParamsSchema,
  staffWalletListResponseSchema,
  walletSingleResponseSchema,
} from "../../models/wallet/wallet.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { StatementQuery } from "../../services/wallet/wallet-statement.service.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * Admin wallet management (registered under `/admin/wallets`). Store credit can
 * only be minted here — by staff holding `wallet_adjust:manage`, with a
 * mandatory reason and an audit row, and never on their own wallet (#942). A
 * customer can never reach an adjust path at all.
 *
 * The rest of the surface is customer administration and stays on `users.*`:
 * listing a customer's wallets, opening one, reading its history, freezing it.
 * None of those brings a cent into being, and the split is the issue's own —
 * "anyone trusted to administer user accounts can create money, which is a much
 * wider group than anyone would choose for a finance power".
 */
export default function adminWalletRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = [
    fastify.requirePermission("users.list", "users.list"),
    instanceOnly("users.list", "wallet.instance_only"),
  ];
  const can_create = [
    fastify.requirePermission("users.create", "users.create"),
    instanceOnly("users.create", "wallet.instance_only"),
  ];
  const can_view = [
    fastify.requirePermission("users.view", "users.view"),
    instanceOnly("users.view", "wallet.instance_only"),
  ];
  // Minting store credit is its own grant (#942). Three segments, so a
  // two-segment `users.*` can never cover it — `grantCovers` matches
  // segment-wise, which is what makes the carve-out structural rather than a
  // convention. Reading a wallet, opening one and freezing one keep the
  // `users.*` guards above: none of them brings a cent into being.
  const can_adjust = [
    fastify.requirePermission("users.wallet_adjust.create", "users.wallet_adjust.create"),
    instanceOnly("users.wallet_adjust.create", "wallet.instance_only"),
  ];

  const secured = { cookieAuth: [] };

  fastify.get<{ Querystring: { userId?: string } & PageRequest }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin"],
        summary: "List a customer's wallets, or everybody's",
        operationId: "listWallets",
        description:
          "With `userId`, one person's wallets; without it, every wallet of the instance, each with " +
          "whose it is. Every wallet is for an operator who speaks for the instance (acting in " +
          "the root organisation, or holding the permission with `:all_orgs`); anyone else is 403 " +
          "`wallet.instance_only`. Reading opens no wallet.",
        security: [secured],
        querystring: adminUserWalletsQuerySchema,
        response: {
          200: staffWalletListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    adminGetUserWallets,
  );

  fastify.post<{
    Body: {
      ownerUserId: string;
      currencyCode: string;
      title: string;
      code?: string;
      purpose?: string | null;
      isDefault?: boolean;
    };
  }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin"],
        summary: "Open a named wallet for a customer",
        operationId: "createWallet",
        security: [secured],
        body: adminWalletCreateBodySchema,
        response: {
          201: walletSingleResponseSchema,
          // The owner already has a wallet under that code, in that currency: it is
          // answered as it is, and nothing was created (F-534).
          200: walletSingleResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          // An `ownerUserId` that is nobody (F-535).
          404: errorRef,
          // The code is taken by a wallet of another currency (F-534).
          409: errorRef,
          // A `currencyCode` the instance does not hold (#859).
          422: errorRef,
        },
      },
    },
    adminPostCreateWallet,
  );

  fastify.post(
    "/backfill",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin"],
        summary: "Provision auto-wallets for all existing users (one-off)",
        operationId: "backfillWallets",
        security: [secured],
        response: { 200: walletBackfillResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    adminPostWalletBackfill,
  );

  fastify.get<{ Params: { id: string }; Querystring: { page?: number; pageSize?: number } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin"],
        summary: "One wallet with its recent history",
        operationId: "getWallet",
        security: [secured],
        params: walletIdParamsSchema,
        querystring: walletHistoryQuerySchema,
        response: {
          200: walletDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    adminGetWallet,
  );

  fastify.post<{ Params: { id: string }; Body: { status: "ACTIVE" | "FROZEN"; reason?: string } }>(
    "/:id/status",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin"],
        summary: "Freeze or reactivate a wallet",
        operationId: "setWalletStatus",
        description:
          "A freeze keeps its `reason`, who made it and since when, in the wallet's `freeze`, for " +
          "staff only. Freezing a frozen wallet adds to what is known and hides nothing: a " +
          "refunded top-up that froze it stays named. Reactivating clears it.",
        security: [secured],
        params: walletIdParamsSchema,
        body: adminWalletStatusBodySchema,
        response: {
          200: walletSingleResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    adminPostWalletStatus,
  );

  fastify.post<{
    Params: { id: string };
    Body: {
      direction: WalletDirection;
      amountMinor: number;
      reason: string;
      idempotencyKey?: string;
    };
  }>(
    "/:id/adjust",
    {
      onRequest: [fastify.authenticateAdmin, ...can_adjust],
      // A repeat after a lost answer was applied twice (#132).
      config: { idempotency: { required: false } },
      schema: {
        tags: ["admin"],
        summary: "Credit or debit a wallet (reason required, audited)",
        operationId: "adjustWallet",
        security: [secured],
        params: walletIdParamsSchema,
        body: walletAdjustBodySchema,
        response: {
          200: {
            type: "object",
            properties: { wallet: walletDetailResponseSchema.properties.wallet },
          },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          // An amount, or the balance it would leave, past what a wallet
          // holds (M81 T81.10).
          422: errorRef,
        },
      },
    },
    adminPostWalletAdjust,
  );

  // M80 T80.4: the statement, with the fields and the filters the customer's door has.
  // Reading a wallet's entries asks for `users.view`, as reading the wallet does.

  fastify.get<{ Params: { id: string }; Querystring: StatementQuery }>(
    "/:id/entries",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin"],
        summary: "The entries of any wallet, newest first, by cursor",
        operationId: "listWalletEntries",
        description:
          "Read after a position, not by page number: the answer carries `nextCursor`, sent back " +
          "unchanged as `cursor` for the next page, and `null` when this was the last. An entry " +
          "written while a client pages is never skipped and never repeated. Narrowed by `kind` " +
          "and by the instants `from` (inclusive) and `to` (exclusive).",
        security: [secured],
        params: walletIdParamsSchema,
        querystring: walletEntriesQuerySchema,
        response: {
          200: walletEntriesResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    adminGetWalletEntries,
  );

  fastify.get<{ Params: { id: string; entryId: string } }>(
    "/:id/entries/:entryId",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin"],
        summary: "One entry of any wallet, with the record it is about",
        operationId: "getWalletEntry",
        security: [secured],
        params: walletEntryParamsSchema,
        response: {
          200: walletEntryResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    adminGetWalletEntry,
  );

  fastify.get<{ Params: { id: string }; Querystring: { from?: string; to?: string } }>(
    "/:id/summary",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin"],
        summary: "What a range of any wallet adds up to, by kind",
        operationId: "summariseWalletEntries",
        description:
          "Per kind and direction, the number of entries and their total, summed by the database; " +
          "and the settled balance before the range and after it. The totals are of the entries " +
          "the list answers for the same `from` and `to`.",
        security: [secured],
        params: walletIdParamsSchema,
        querystring: walletStatementSummaryQuerySchema,
        response: {
          200: walletStatementSummaryResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    adminGetWalletSummary,
  );
}
