import {
  convertBetweenWallets,
  getWalletSummary,
  transfer,
  type WalletSummary,
} from "../../repositories/wallet/wallet.repository.js";
import { findLatestExchangeRate } from "../../repositories/currency/currency.repository.js";
import { getCurrency } from "../currency/currency.service.js";
import { notifyWalletBalanceChange } from "./wallet-notify.js";
import { decorated } from "../decoration/registry.js";
import { WALLET_ENTRY_REASON } from "../../modules/wallet/public/entry-reasons.js";
import { WALLET_CONVERSION_FEE } from "../../modules/wallet/public/points.js";
import { Money } from "../../lib/money/money.js";
import { BadRequestError, NotFoundError, ValidationError } from "../../utils/app-error.js";

/**
 * Moving money between a customer's own wallets (M29 T29.17e). Same-currency is a
 * plain `transfer` (conserves money exactly). Different currencies is a
 * CONVERSION: the rate in effect is snapshotted onto both ledger legs and an
 * optional fee (the `wallet_conversion_fee_percent` sale rule) is charged in the
 * source currency, so the exchange stays explainable and the house's cut is
 * explicit. The money-safety is the ledger's — the source can never overdraw.
 */

export interface TransferInput {
  fromWalletId: string;
  toWalletId: string;
  amountMinor: number;
}

export interface TransferView {
  from: ReturnType<typeof toWalletDto>;
  to: ReturnType<typeof toWalletDto>;
  /** Present only on a cross-currency conversion. */
  conversion: {
    rate: string;
    feeMinor: number;
    debitedMinor: number;
    creditedMinor: number;
    rateUsedAt: string;
  } | null;
}

function toWalletDto(summary: WalletSummary) {
  return {
    id: summary.wallet.id,
    code: summary.wallet.code,
    currencyCode: summary.wallet.currencyCode,
    balanceMinor: summary.wallet.balanceMinor,
    availableMinor: summary.availableMinor,
  };
}

/** A wallet the customer owns and that is usable, or a typed error explaining why not. */
async function requireUsableOwnWallet(userId: string, walletId: string): Promise<WalletSummary> {
  const summary = await getWalletSummary(walletId);
  if (!summary || summary.wallet.ownerUserId !== userId) {
    throw new NotFoundError({ messageKey: "wallet.not_found" });
  }
  if (summary.wallet.status !== "ACTIVE") {
    throw new ValidationError({ walletId: "wallet.frozen" }, { messageKey: "wallet.frozen" });
  }
  return summary;
}

interface NotifyLeg {
  entry: { id: string };
  amountMinor: number;
  balanceMinor: number;
}

/** Notify the owner of both legs of a move: money left one wallet and reached another. */
async function notifyBothLegs(
  ownerUserId: string | null,
  out: NotifyLeg,
  incoming: NotifyLeg,
  fromCurrency: string,
  toCurrency: string,
): Promise<void> {
  await notifyWalletBalanceChange({
    entryId: out.entry.id,
    ownerUserId,
    direction: "DEBIT",
    amountMinor: out.amountMinor,
    balanceMinor: out.balanceMinor,
    currencyCode: fromCurrency,
    kind: "TRANSFER",
    reason: WALLET_ENTRY_REASON.transfer,
  });
  await notifyWalletBalanceChange({
    entryId: incoming.entry.id,
    ownerUserId,
    direction: "CREDIT",
    amountMinor: incoming.amountMinor,
    balanceMinor: incoming.balanceMinor,
    currencyCode: toCurrency,
    kind: "TRANSFER",
    reason: WALLET_ENTRY_REASON.transfer,
  });
}

/** The wallet's own answer: converting between a customer's wallets is free. */
const noConversionFee = (): Promise<number> => Promise.resolve(0);

/**
 * The conversion fee percent in force: 0, unless a module says otherwise
 * (`wallet.transfer.conversionFee`). A negative or non-finite answer is no fee:
 * a transfer must never credit more than it debited.
 */
async function conversionFeePercent(): Promise<number> {
  const value = await decorated(WALLET_CONVERSION_FEE, noConversionFee)();
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export async function transferBetweenWalletsForCustomer(
  userId: string,
  input: TransferInput,
): Promise<TransferView> {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new BadRequestError({ messageKey: "wallet.invalid_amount" });
  }
  if (input.fromWalletId === input.toWalletId) {
    throw new ValidationError(
      { toWalletId: "wallet.transfer_same_wallet" },
      { messageKey: "wallet.transfer_same_wallet" },
    );
  }
  const from = await requireUsableOwnWallet(userId, input.fromWalletId);
  const to = await requireUsableOwnWallet(userId, input.toWalletId);

  // Same currency: a straight, value-conserving transfer.
  if (from.wallet.currencyCode === to.wallet.currencyCode) {
    const moved = await transfer({
      fromWalletId: input.fromWalletId,
      toWalletId: input.toWalletId,
      amountMinor: input.amountMinor,
      reason: WALLET_ENTRY_REASON.transfer,
      // The check above read the status before the lock; this one is made under it (F-166).
      requireActive: true,
    });
    const fromAfter = (await getWalletSummary(input.fromWalletId))!;
    const toAfter = (await getWalletSummary(input.toWalletId))!;
    if (moved.created) {
      await notifyBothLegs(
        from.wallet.ownerUserId,
        {
          entry: moved.debit,
          amountMinor: input.amountMinor,
          balanceMinor: fromAfter.settledMinor,
        },
        {
          entry: moved.credit,
          amountMinor: input.amountMinor,
          balanceMinor: toAfter.settledMinor,
        },
        from.wallet.currencyCode,
        to.wallet.currencyCode,
      );
    }
    return { from: toWalletDto(fromAfter), to: toWalletDto(toAfter), conversion: null };
  }

  // Different currencies: convert at the rate in effect, charging the fee.
  const rate = await findLatestExchangeRate(
    from.wallet.currencyCode,
    to.wallet.currencyCode,
    new Date(),
  );
  // The fields map was EMPTY here (#932) — a 422 promising a field and
  // delivering none. What is missing is an exchange rate between the two
  // wallets' currencies, which is instance configuration; the only thing the
  // caller typed is the destination, so that is the field the panel can mark.
  if (!rate) {
    throw new ValidationError(
      { toWalletId: "wallet.no_exchange_rate" },
      { messageKey: "wallet.no_exchange_rate" },
    );
  }

  const fromCurrency = await getCurrency(from.wallet.currencyCode);
  const toCurrency = await getCurrency(to.wallet.currencyCode);
  const feePercent = await conversionFeePercent();
  const feeMinor = Math.floor((input.amountMinor * feePercent) / 100);
  const creditedMinor = Money.of(input.amountMinor, fromCurrency).convertTo(
    toCurrency,
    rate.rate.toString(),
  ).amountMinor;

  const converted = await convertBetweenWallets({
    fromWalletId: input.fromWalletId,
    toWalletId: input.toWalletId,
    debitMinor: input.amountMinor + feeMinor,
    creditMinor: creditedMinor,
    feeMinor,
    exchangeRate: rate.rate.toString(),
    reason: WALLET_ENTRY_REASON.conversion,
    requireActive: true,
  });

  const fromAfter = (await getWalletSummary(input.fromWalletId))!;
  const toAfter = (await getWalletSummary(input.toWalletId))!;
  if (converted.created) {
    await notifyBothLegs(
      from.wallet.ownerUserId,
      {
        entry: converted.debit,
        amountMinor: input.amountMinor + feeMinor,
        balanceMinor: fromAfter.settledMinor,
      },
      { entry: converted.credit, amountMinor: creditedMinor, balanceMinor: toAfter.settledMinor },
      from.wallet.currencyCode,
      to.wallet.currencyCode,
    );
  }

  return {
    from: toWalletDto(fromAfter),
    to: toWalletDto(toAfter),
    conversion: {
      rate: rate.rate.toString(),
      feeMinor,
      debitedMinor: input.amountMinor + feeMinor,
      creditedMinor,
      rateUsedAt: rate.effectiveAt.toISOString(),
    },
  };
}
