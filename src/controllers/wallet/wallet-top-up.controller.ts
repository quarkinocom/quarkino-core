import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import {
  confirmTopUp,
  createTopUpProduct,
  getTopUpProductForAdmin,
  listTopUpProducts,
  listTopUpProductsForAdmin,
  startTopUp,
  updateTopUpProduct,
  type TopUpProductInput,
  type TopUpProductPatch,
} from "../../services/wallet/wallet-top-up.service.js";
import {
  countDepositsForStaff,
  getDepositForStaff,
  getDepositHistoryForCustomer,
  listDepositsForCustomer,
  listDepositsForStaff,
  type MyDepositsQuery,
  type StaffDepositFilter,
  type StaffDepositsQuery,
} from "../../services/wallet/wallet-deposit-history.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import { assertSpeaksForTheInstance } from "../../services/authz/org-reach.js";

/**
 * Topping a wallet up (M80 T80.5): a customer's start and confirm, the list of
 * what can be bought, and the panel's management of the products.
 */

type KeyParams = { key: string };

/** POST /me/wallets/:id/deposits — start a top-up of an amount, or of a product. */
export async function postWalletDeposit(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { amountMinor?: number; productKey?: string; methodKey?: string; returnUrl?: string };
  }>,
  reply: FastifyReply,
) {
  const started = await startTopUp(request.user.userId, {
    walletId: request.params.id,
    amountMinor: request.body.amountMinor,
    productKey: request.body.productKey,
    methodKey: request.body.methodKey,
    returnUrl: request.body.returnUrl,
  });
  // `{ deposit }`, and `payment` beside it where the instance takes the money.
  return reply.header("cache-control", "private, no-store").code(201).send(started);
}

/** POST /me/wallets/:id/deposits/:depositId/confirm — the store's receipt for a product top-up. */
export async function postWalletDepositConfirm(
  request: FastifyRequest<{
    Params: { id: string; depositId: string };
    Body: { receipt: string };
  }>,
  reply: FastifyReply,
) {
  const deposit = await confirmTopUp(request.user.userId, {
    walletId: request.params.id,
    depositId: request.params.depositId,
    receipt: request.body.receipt,
  });
  return reply.header("cache-control", "private, no-store").code(200).send({ deposit });
}

/** GET /wallet/top-up-products — what a top-up can be bought as. */
export async function getWalletTopUpProducts(request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send(await listTopUpProducts(await resolveRequestLocale(request)));
}

// ── The panel ────────────────────────────────────────────────────────────────

export async function adminGetTopUpProducts(
  request: FastifyRequest<{ Querystring: ListQueryInput }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listTopUpProductsForAdmin(request.query));
}

export async function adminGetTopUpProduct(
  request: FastifyRequest<{ Params: KeyParams }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await getTopUpProductForAdmin(request.params.key));
}

export async function adminPostTopUpProduct(
  request: FastifyRequest<{ Body: TopUpProductInput }>,
  reply: FastifyReply,
) {
  const product = await createTopUpProduct(request.body);
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.WalletTopUpProductCreate,
      targetType: AuditTargetType.WalletTopUpProduct,
      targetId: product.key,
      // What a purchase is worth is the fact somebody will ask about later.
      metadata: {
        creditMinor: product.creditMinor,
        priceMinor: product.priceMinor,
        currencyCode: product.currencyCode,
        priceCurrencyCode: product.priceCurrencyCode,
        providerKey: product.providerKey,
        soldByPayment: product.soldByPayment,
        visibility: product.visibility,
        enabled: product.enabled,
      },
    },
    request.log,
  );
  return reply.code(201).send(product);
}

export async function adminPatchTopUpProduct(
  request: FastifyRequest<{ Params: KeyParams; Body: TopUpProductPatch }>,
  reply: FastifyReply,
) {
  const product = await updateTopUpProduct(request.params.key, request.body);
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.WalletTopUpProductUpdate,
      targetType: AuditTargetType.WalletTopUpProduct,
      targetId: product.key,
      metadata: {
        changed: Object.keys(request.body),
        creditMinor: product.creditMinor,
        priceMinor: product.priceMinor,
        priceCurrencyCode: product.priceCurrencyCode,
        soldByPayment: product.soldByPayment,
        visibility: product.visibility,
        enabled: product.enabled,
      },
    },
    request.log,
  );
  return reply.code(200).send(product);
}

// ── What was bought (M81 T81.10) ─────────────────────────────────────────────

/** GET /me/wallets/:id/deposits — the customer's deposits into one wallet, by cursor. */
export async function getMyWalletDeposits(
  request: FastifyRequest<{ Params: { id: string }; Querystring: MyDepositsQuery }>,
  reply: FastifyReply,
) {
  const page = await listDepositsForCustomer(request.user.userId, request.params.id, request.query);
  return reply.header("cache-control", "private, no-store").send(page);
}

/** GET /me/wallets/:id/deposits/:depositId — one of them, in full. */
export async function getMyWalletDeposit(
  request: FastifyRequest<{ Params: { id: string; depositId: string } }>,
  reply: FastifyReply,
) {
  const deposit = await getDepositHistoryForCustomer(
    request.user.userId,
    request.params.id,
    request.params.depositId,
  );
  return reply.header("cache-control", "private, no-store").send({ deposit });
}

/** GET /admin/wallet/deposits — every wallet's deposits, for staff. */
export async function adminGetWalletDeposits(
  request: FastifyRequest<{ Querystring: StaffDepositsQuery }>,
  reply: FastifyReply,
) {
  return reply.header("cache-control", "no-store").send(await listDepositsForStaff(request.query));
}

/**
 * GET /admin/wallet/deposits/count — how many deposits the list's filters match,
 * for whoever speaks for the instance: the wallets are its money.
 */
export async function adminCountWalletDeposits(
  request: FastifyRequest<{ Querystring: StaffDepositFilter }>,
  reply: FastifyReply,
) {
  assertSpeaksForTheInstance(
    adminAccess(request.adminUser!, "wallet_deposits.list"),
    "wallet.instance_only",
  );
  return reply
    .header("cache-control", "no-store")
    .send({ count: await countDepositsForStaff(request.query) });
}

/** GET /admin/wallet/deposits/:id — one deposit of any wallet, for staff. */
export async function adminGetWalletDeposit(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const deposit = await getDepositForStaff(request.params.id);
  return reply.header("cache-control", "no-store").send({ deposit });
}
