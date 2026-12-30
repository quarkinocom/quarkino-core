import {
  appendEntryInTx,
  entryKindOf,
  findWalletById,
  findWalletEntry,
  getWalletSummary,
} from "../../repositories/wallet/wallet.repository.js";
import { prisma } from "../../database/prisma.js";
import { WALLET_ENTRY_REASON } from "../../modules/wallet/public/entry-reasons.js";
import { notifyWalletBalanceChange } from "./wallet-notify.js";
import {
  createWalletDeposit,
  findWalletDepositById,
  lockWalletDeposit,
  markWalletDepositPaid,
  markWalletDepositPaidByPayment,
  markWalletDepositStatus,
} from "../../repositories/wallet/wallet-deposit.repository.js";
import { BadRequestError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { logger } from "../../lib/logger.js";
import type { Prisma, WalletDeposit } from "../../generated/prisma/client.js";
import { assertWalletAmountFits } from "./amount-ceiling.js";

/**
 * Wallet top-ups (M29 T29.17d): adding credit by paying for it, as the ledger
 * sees it. A top-up is a PENDING `WalletDeposit` that a confirmed payment turns
 * into one credit, ONCE: the credit is idempotent by the deposit id, so a
 * redelivered confirmation, or two of them at once, add credit once.
 *
 * What takes the payment is not here (M80 T80.2). The wallet opens the deposit
 * and credits it; whoever has a payment path starts the payment and reports how
 * it ended. Today that is commerce (`services/payments/wallet-top-up.service.ts`),
 * asked through `wallet.topUp.payment`. A top-up bought as a product at a store
 * is `wallet-top-up.service.ts`'s: a receipt provider verifies it (M80 T80.5).
 */

/** What a payment for a top-up is recorded against (`PaymentTransaction.relatedType`). */
export const RELATED_TYPE_DEPOSIT = "wallet_deposit";

/**
 * Refuse a deposit the wallet could not be credited with (M81 T81.10): an
 * amount past the ceiling, or one that would take the balance past it.
 *
 * Asked when the deposit is opened, which is before anybody pays: the credit
 * is refused at the ledger either way, and a refusal there arrives after the
 * money was taken. A balance that grows between the two is still stopped at
 * the ledger; this is the common case, answered while it costs nothing.
 */
export function assertDepositFits(
  settledMinor: number,
  amountMinor: number,
  field = "amountMinor",
): void {
  assertWalletAmountFits(amountMinor, field);
  assertWalletAmountFits(settledMinor + amountMinor, field);
}

export interface OpenDepositInput {
  walletId: string;
  amountMinor: number;
}

/**
 * Open a PENDING deposit for a wallet the customer owns. Validates ownership (a
 * wrong owner is a 404), that the wallet is usable, and a positive amount.
 * Nothing is credited: that is {@link creditPaidDeposit}'s, on confirmation.
 */
export async function openWalletDeposit(
  userId: string,
  input: OpenDepositInput,
): Promise<WalletDeposit> {
  const summary = await getWalletSummary(input.walletId);
  if (!summary || summary.wallet.ownerUserId !== userId) {
    throw new NotFoundError({ messageKey: "wallet.not_found" });
  }
  if (summary.wallet.status !== "ACTIVE") {
    throw new ValidationError({ walletId: "wallet.frozen" }, { messageKey: "wallet.frozen" });
  }
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new BadRequestError({ messageKey: "wallet.invalid_amount" });
  }
  assertDepositFits(summary.settledMinor, input.amountMinor);
  return createWalletDeposit({
    walletId: input.walletId,
    amountMinor: input.amountMinor,
    currencyCode: summary.wallet.currencyCode,
  });
}

/**
 * Credit a paid deposit to its wallet, exactly once, inside the caller's
 * transaction (M81 T81.8): the payment that confirmed it and the credit are
 * written together or not at all. A non-PENDING deposit is a no-op, because
 * the credit already happened or the payment never succeeded, and the credit
 * itself is idempotent by `deposit:<id>`.
 *
 * It tells nobody: a notice sent from inside a transaction is sent for a
 * credit that may still roll back. {@link notifyDepositCredited} follows the
 * commit.
 */
export async function creditPaidDepositInTx(
  tx: Prisma.TransactionClient,
  depositId: string,
): Promise<WalletDeposit | null> {
  const deposit = await findWalletDepositById(depositId, tx);
  if (!deposit) {
    logger.warn({ depositId }, "wallet deposit confirmed but no such deposit");
    return null;
  }
  if (deposit.status !== "PENDING") return deposit; // already credited or terminal

  const result = await appendEntryInTx(tx, {
    walletId: deposit.walletId,
    direction: "CREDIT",
    amountMinor: deposit.amountMinor,
    kind: "DEPOSIT",
    depositId: deposit.id,
    reason: WALLET_ENTRY_REASON.topUp,
    idempotencyKey: `deposit:${deposit.id}`,
  });
  return markWalletDepositPaid(deposit.id, result.entry.id, tx);
}

/** What became of a deposit a payment was confirmed for. */
export type DepositCredit =
  | { credited: true; deposit: WalletDeposit }
  /** The money is here and the deposit did not take it: `reason` is for an operator. */
  | { credited: false; reason: string };

/**
 * Credit a deposit for a payment that a gateway, a relay or an operator
 * confirmed, inside the settlement's transaction, and SAY whether it was
 * credited (review P2).
 *
 * {@link creditPaidDepositInTx} answers a deposit that is not PENDING with
 * silence, which is right for a caller that may be repeating itself and was
 * wrong for a payment: the settlement calls a kind once per attempt, so a
 * deposit that is not PENDING here was closed, or paid by ANOTHER payment,
 * and either way this payment's money arrived. So:
 *
 * - PENDING, FAILED or CANCELLED is credited. A deposit is FAILED or CANCELLED
 *   because a payment of it ended without money, and this one did not: the
 *   payer cancelled and paid all the same, or a second attempt closed it.
 * - PAID is not credited again: one deposit is one credit. The second
 *   payment is the operator's to return.
 * - SUPERSEDED and REVERSED are a store receipt's states, and no payment
 *   moves them.
 *
 * The credit is idempotent by `deposit:<id>` as it always was, and whether
 * THIS call credited is the conditional write's answer, not a status read
 * before it: of two payments confirmed together one waits on the wallet's row
 * and then moves nothing.
 */
export async function creditConfirmedDepositInTx(
  tx: Prisma.TransactionClient,
  depositId: string,
): Promise<DepositCredit> {
  const deposit = await findWalletDepositById(depositId, tx);
  if (!deposit) return { credited: false, reason: "The top-up it was for does not exist." };
  if (deposit.status === "PAID") {
    return { credited: false, reason: "The top-up was already credited by another payment." };
  }
  if (deposit.status === "SUPERSEDED" || deposit.status === "REVERSED") {
    return {
      credited: false,
      reason: `The top-up is ${deposit.status.toLowerCase()} and takes no payment.`,
    };
  }

  const result = await appendEntryInTx(tx, {
    walletId: deposit.walletId,
    direction: "CREDIT",
    amountMinor: deposit.amountMinor,
    kind: "DEPOSIT",
    depositId: deposit.id,
    reason: WALLET_ENTRY_REASON.topUp,
    idempotencyKey: `deposit:${deposit.id}`,
  });
  if (!(await markWalletDepositPaidByPayment(deposit.id, result.entry.id, tx))) {
    return { credited: false, reason: "The top-up was already credited by another payment." };
  }
  return { credited: true, deposit: (await findWalletDepositById(deposit.id, tx)) ?? deposit };
}

/**
 * A payment of a deposit ended without money (review P2). The deposit is
 * closed with it only where `stillBeingPaid` answers no: a deposit with
 * another payment still open is not failed by the one that ended, or the
 * other, once paid, would find it closed.
 *
 * The deposit's row is held first, so two payments ending together are
 * decided in turn: the second sees the first one closed.
 */
export async function closeDepositUnlessBeingPaid(
  tx: Prisma.TransactionClient,
  depositId: string,
  status: "FAILED" | "CANCELLED",
  stillBeingPaid: () => Promise<boolean>,
): Promise<WalletDeposit | null> {
  await lockWalletDeposit(depositId, tx);
  if (await stillBeingPaid()) return findWalletDepositById(depositId, tx);
  return failWalletDeposit(depositId, status, tx);
}

/**
 * Tell the owner their top-up landed, once it is committed. Read from the
 * deposit and the entry that credited it, and deduped by that entry, so a
 * second call for one credit sends nothing (M29 T29.18 AC8) and a deposit that
 * was not credited sends nothing at all.
 */
export async function notifyDepositCredited(depositId: string): Promise<void> {
  const deposit = await findWalletDepositById(depositId);
  if (!deposit || deposit.status !== "PAID" || !deposit.creditedEntryId) return;
  const [wallet, entry] = await Promise.all([
    findWalletById(deposit.walletId),
    findWalletEntry(deposit.walletId, deposit.creditedEntryId),
  ]);
  if (!wallet || !entry) return;
  await notifyWalletBalanceChange({
    entryId: entry.id,
    ownerUserId: wallet.ownerUserId,
    direction: "CREDIT",
    amountMinor: deposit.amountMinor,
    balanceMinor: entry.balanceAfterMinor ?? wallet.balanceMinor,
    currencyCode: deposit.currencyCode,
    kind: entryKindOf(entry),
    reason: WALLET_ENTRY_REASON.topUp,
  });
}

/**
 * Credit a paid deposit to its wallet, exactly once, and tell its owner on the
 * first credit (a redelivered confirmation is a no-op here).
 */
export async function creditPaidDeposit(depositId: string): Promise<WalletDeposit | null> {
  const deposit = await prisma.$transaction((tx) => creditPaidDepositInTx(tx, depositId));
  if (deposit) await notifyDepositCredited(deposit.id);
  return deposit;
}

/** Record that a deposit's payment failed or was cancelled; never credits. */
export async function failWalletDeposit(
  depositId: string,
  status: "FAILED" | "CANCELLED",
  client: Prisma.TransactionClient = prisma,
): Promise<WalletDeposit | null> {
  const deposit = await findWalletDepositById(depositId, client);
  if (!deposit) return null;
  return markWalletDepositStatus(deposit.id, status, client);
}

/**
 * A deposit that is still owed, and whose it is (M81 T81.8): what a payment
 * for it is started against. Null once it is paid or closed, or where there is
 * no such deposit.
 */
export async function findOpenDeposit(
  depositId: string,
): Promise<{ deposit: WalletDeposit; ownerUserId: string | null } | null> {
  const deposit = await findWalletDepositById(depositId);
  if (!deposit || deposit.status !== "PENDING") return null;
  const wallet = await findWalletById(deposit.walletId);
  if (!wallet) return null;
  return { deposit, ownerUserId: wallet.ownerUserId };
}

/** A deposit the customer owns (owner-checked via its wallet). */
export async function getDepositForCustomer(
  userId: string,
  depositId: string,
): Promise<WalletDeposit> {
  const deposit = await findWalletDepositById(depositId);
  if (!deposit) throw new NotFoundError({ messageKey: "wallet.deposit_not_found" });
  const wallet = await findWalletById(deposit.walletId);
  if (!wallet || wallet.ownerUserId !== userId) {
    throw new NotFoundError({ messageKey: "wallet.deposit_not_found" });
  }
  return deposit;
}
