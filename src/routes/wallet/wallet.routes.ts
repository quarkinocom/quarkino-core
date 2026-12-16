import type { FastifyInstance } from "fastify";
import {
  getMyWallet,
  getMyWalletEntries,
  getMyWalletEntry,
  getMyWalletSummary,
  getMyWallets,
  postWalletTransfer,
} from "../../controllers/wallet/wallet.controller.js";
import {
  getMyWalletDeposit,
  getMyWalletDeposits,
  postWalletDeposit,
  postWalletDepositConfirm,
} from "../../controllers/wallet/wallet-top-up.controller.js";
import {
  walletDepositListQuerySchema,
  walletDepositListResponseSchema,
  walletDepositResponseSchema,
} from "../../models/wallet/wallet-deposit.schemas.js";
import type { MyDepositsQuery } from "../../services/wallet/wallet-deposit-history.service.js";
import {
  walletDepositParamsSchema,
  walletTopUpBodySchema,
  walletTopUpConfirmBodySchema,
  walletTopUpConfirmResponseSchema,
  walletTopUpResponseSchema,
} from "../../models/wallet/wallet-top-up.schemas.js";
import type { StatementQuery } from "../../services/wallet/wallet-statement.service.js";
import {
  walletDetailResponseSchema,
  walletEntriesQuerySchema,
  walletEntriesResponseSchema,
  walletEntryParamsSchema,
  walletEntryResponseSchema,
  walletStatementSummaryQuerySchema,
  walletStatementSummaryResponseSchema,
  walletHistoryQuerySchema,
  walletIdParamsSchema,
  walletListResponseSchema,
  walletTransferBodySchema,
  walletTransferResponseSchema,
} from "../../models/wallet/wallet.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import { walletListQuerySchema } from "../../models/wallet/wallet.schemas.js";

/**
 * The authenticated customer's wallets (registered under `/me/wallets`, gated on
 * the `wallet` feature so the whole surface 404s when the module is off). Wallets
 * are auto-provisioned on read, so a customer always sees at least their default.
 */
export default function walletRoutes(fastify: FastifyInstance) {
  const secured = { cookieAuth: [] };

  fastify.get<{ Querystring: PageRequest }>(
    "/",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["wallet"],
        summary: "List the customer's wallets with balances",
        operationId: "listMyWallets",
        security: [secured],
        querystring: walletListQuerySchema,
        response: { 200: walletListResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    getMyWallets,
  );

  fastify.get<{ Params: { id: string }; Querystring: { page?: number; pageSize?: number } }>(
    "/:id",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["wallet"],
        summary: "One wallet with its recent transactions",
        operationId: "getMyWallet",
        security: [secured],
        params: walletIdParamsSchema,
        querystring: walletHistoryQuerySchema,
        response: { 200: walletDetailResponseSchema, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    getMyWallet,
  );

  fastify.post<{ Params: { id: string }; Body: { toWalletId: string; amountMinor: number } }>(
    "/:id/transfers",
    {
      onRequest: fastify.authenticate,
      // A repeated transfer moves the money twice. With an `Idempotency-Key`
      // (M80 T80.8) the repeat is answered with the first attempt's answer.
      config: { idempotency: { required: false } },
      schema: {
        tags: ["wallet"],
        summary: "Move funds to another of the customer's wallets (transfer or convert)",
        operationId: "transferFromMyWallet",
        description:
          "Same-currency moves are a value-conserving transfer; different currencies convert at " +
          "the rate in effect (snapshotted) and charge the configured conversion fee. A " +
          "wrong-owner/unknown wallet → 404; a frozen wallet, same source+destination, or missing " +
          "rate → 422; a non-positive amount → 400; insufficient funds → 409. Send an " +
          "`Idempotency-Key` header and a repeat of this request is answered with the first " +
          "attempt's status and body, and moves nothing.",
        security: [secured],
        params: walletIdParamsSchema,
        body: walletTransferBodySchema,
        response: {
          201: walletTransferResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postWalletTransfer,
  );

  /* ── Top-ups (M29 T29.17d; the wallet's own route since M80 T80.5) ─────── */

  fastify.post<{
    Params: { id: string };
    Body: { amountMinor?: number; productKey?: string; methodKey?: string };
  }>(
    "/:id/deposits",
    {
      onRequest: fastify.authenticate,
      // A repeated start opens a second deposit. With an `Idempotency-Key`
      // (M80 T80.8) the repeat is given the first one; its answer can carry a
      // payment's client secret, so it is stored secret-boxed.
      config: { idempotency: { required: false, sensitive: true } },
      schema: {
        tags: ["wallet"],
        summary: "Start a top-up (deposit) for one of the customer's wallets",
        operationId: "depositToMyWallet",
        description:
          "Send exactly one of `amountMinor` and `productKey` (both, or neither → 400). " +
          "`amountMinor` opens a PENDING deposit and a payment for it, through `methodKey` or " +
          "the configured provider, and answers `payment`, which says how to finish paying " +
          "(`payment.next`: a redirect, a card's client secret, an offline method's " +
          "instructions); the wallet is credited when the payment is confirmed, exactly once. " +
          "`productKey` alone opens a PENDING deposit for a top-up product and answers the " +
          "store's product id and a `payload` to hand the store with the purchase; the wallet " +
          "is credited when the receipt is confirmed. `productKey` with `methodKey` buys the " +
          "product through that payment method: `payment` is for the product's price in the " +
          "price's currency, and its confirmation credits the product's credit in the wallet's. " +
          "A product not sold by payment, sent with a method → 422 " +
          "`wallet.top_up_method_unavailable`; one sold only by payment, sent without → 422 " +
          "`wallet.top_up_method_required`; a method that is not enabled or cannot take the " +
          "currency → 422, and the deposit it was opened for is closed. Which of an amount and " +
          "a product an instance accepts is its `wallet_deposit_mode` " +
          "(`GET /wallet/top-up-products` says): the other, or a free amount where no module " +
          "takes payments → 422. A wrong-owner wallet or an unknown product → 404; a frozen " +
          "wallet or a product whose credit is in another currency than the wallet → 422, " +
          "before anything is written. Send an `Idempotency-Key` header and a repeat of this " +
          "request is answered with the first deposit.",
        security: [secured],
        params: walletIdParamsSchema,
        body: walletTopUpBodySchema,
        response: {
          201: walletTopUpResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          422: errorRef,
          503: errorRef,
        },
      },
    },
    postWalletDeposit,
  );

  fastify.post<{ Params: { id: string; depositId: string }; Body: { receipt: string } }>(
    "/:id/deposits/:depositId/confirm",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["wallet"],
        summary: "Confirm a product top-up with the store's receipt",
        operationId: "confirmMyWalletDeposit",
        description:
          "The receipt is taken to the product's receipt provider, and is neither stored nor " +
          "logged. `PAID`: the store confirmed the purchase and the wallet was credited, once; " +
          "sending the same receipt again answers `PAID` again and credits nothing. `PENDING`: " +
          "the store does not know the purchase yet or could not be asked; send it again. A " +
          "receipt for another product or another deposit, or one the store refunded → 422; a " +
          "receipt already used for another top-up, or a deposit that is closed → 409; a " +
          "deposit of a free amount → 422. Somebody else's deposit → 404.",
        security: [secured],
        params: walletDepositParamsSchema,
        body: walletTopUpConfirmBodySchema,
        response: {
          200: walletTopUpConfirmResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postWalletDepositConfirm,
  );

  /* ── What was bought (M81 T81.10) ──────────────────────────────────────── */

  fastify.get<{ Params: { id: string }; Querystring: MyDepositsQuery }>(
    "/:id/deposits",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["wallet"],
        summary: "The top-ups (deposits) of one of the customer's wallets, newest first, by cursor",
        operationId: "listMyWalletDeposits",
        "x-stability": "experimental",
        description:
          "A purchase history: every deposit opened for the wallet, with its status, what is " +
          "credited and what was paid, the product by the name it had, the store or the payment " +
          "method, the payment's tracking code and status where the instance took one, and the " +
          "reason where an operator refused it. Read after a position, not by page number: the " +
          "answer carries `nextCursor`, sent back unchanged as `cursor`, and `null` when this was " +
          "the last page. Narrowed by `status`. Somebody else's wallet → 404.",
        security: [secured],
        params: walletIdParamsSchema,
        querystring: walletDepositListQuerySchema,
        response: {
          200: walletDepositListResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
        },
      },
    },
    getMyWalletDeposits,
  );

  fastify.get<{ Params: { id: string; depositId: string } }>(
    "/:id/deposits/:depositId",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["wallet"],
        summary: "One top-up (deposit) of one of the customer's wallets",
        operationId: "getMyWalletDeposit",
        "x-stability": "experimental",
        description:
          "What the list answers for it. Somebody else's wallet, or a deposit of another wallet → 404.",
        security: [secured],
        params: walletDepositParamsSchema,
        response: { 200: walletDepositResponseSchema, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    getMyWalletDeposit,
  );

  /* ── The statement (M80 T80.4) ─────────────────────────────────────────── */

  fastify.get<{ Params: { id: string }; Querystring: StatementQuery }>(
    "/:id/entries",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["wallet"],
        summary: "The entries of one of the customer's wallets, newest first, by cursor",
        operationId: "listMyWalletEntries",
        description:
          "Read after a position, not by page number: the answer carries `nextCursor`, sent back " +
          "unchanged as `cursor` for the next page, and `null` when this was the last. An entry " +
          "written while a client pages is never skipped and never repeated. Narrowed by `kind` " +
          "and by the instants `from` (inclusive) and `to` (exclusive).",
        security: [secured],
        params: walletIdParamsSchema,
        querystring: walletEntriesQuerySchema,
        response: { 200: walletEntriesResponseSchema, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    getMyWalletEntries,
  );

  fastify.get<{ Params: { id: string; entryId: string } }>(
    "/:id/entries/:entryId",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["wallet"],
        summary: "One entry of one of the customer's wallets, with the record it is about",
        operationId: "getMyWalletEntry",
        security: [secured],
        params: walletEntryParamsSchema,
        response: { 200: walletEntryResponseSchema, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    getMyWalletEntry,
  );

  fastify.get<{ Params: { id: string }; Querystring: { from?: string; to?: string } }>(
    "/:id/summary",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["wallet"],
        summary: "What a range of one of the customer's wallets adds up to, by kind",
        operationId: "summariseMyWalletEntries",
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
          404: errorRef,
        },
      },
    },
    getMyWalletSummary,
  );
}
