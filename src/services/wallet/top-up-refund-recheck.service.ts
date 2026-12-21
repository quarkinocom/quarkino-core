import { prisma } from "../../database/prisma.js";
import { logger } from "../../lib/logger.js";
import {
  WALLET_RECEIPT_PROVIDERS,
  type ReceiptProvider,
} from "../../modules/wallet/public/receipt-providers.js";
import { strategiesOf } from "../strategies/registry.js";
import { reportTopUpRefund } from "./wallet-top-up.service.js";

/**
 * Asking a store again about top-ups the wallet already credited (M80 T80.13).
 *
 * A store may take a purchase back days after it was made, and some say so
 * only when asked. A provider for such a store implements `recheckPurchase`;
 * this asks it about every recent paid top-up in turn, and a `refunded` answer
 * goes to `reportTopUpRefund`, which takes the credit back once, or freezes
 * the wallet and tells an operator where the credit was already spent.
 *
 * Only a `refunded` answer changes anything. `unknown` is a store that does not
 * know the purchase today, and a rejection is a store that could not be asked:
 * neither is a reason to take money from somebody.
 */

/**
 * How long after a purchase it is still asked about. The store publishes no
 * refund deadline; a month covers the disputes its panel shows, and a top-up
 * older than that which is refunded is reported by hand.
 */
export const TOP_UP_REFUND_RECHECK_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** Purchases asked about per run, over every provider. A store counts requests. */
export const TOP_UP_REFUND_RECHECK_BATCH = 500;
/** A provider that fails this many times in a row is down; the rest wait for the next run. */
const GIVE_UP_AFTER_FAILURES = 3;

export interface TopUpRefundRecheckReport {
  /** Purchases a store answered for. */
  asked: number;
  /** Of those, the ones it now reports as refunded. */
  refunded: number;
  /** Credits taken back by this run. */
  reversed: number;
  /** Wallets frozen by this run, because the credit was already spent. */
  frozen: number;
  /** Purchases a store could not be asked about. */
  failed: number;
}

export async function recheckTopUpRefunds(now = new Date()): Promise<TopUpRefundRecheckReport> {
  const report: TopUpRefundRecheckReport = {
    asked: 0,
    refunded: 0,
    reversed: 0,
    frozen: 0,
    failed: 0,
  };
  const providers = new Map<string, ReceiptProvider>(
    strategiesOf(WALLET_RECEIPT_PROVIDERS)
      .filter((entry) => typeof entry.implementation.recheckPurchase === "function")
      .map((entry) => [entry.key, entry.implementation]),
  );
  if (providers.size === 0) return report;

  const deposits = await prisma.walletDeposit.findMany({
    where: {
      status: "PAID",
      receiptProviderKey: { in: [...providers.keys()] },
      providerPurchaseId: { not: null },
      productId: { not: null },
      paidAt: { gte: new Date(now.getTime() - TOP_UP_REFUND_RECHECK_WINDOW_MS) },
    },
    // Never asked first, then the one asked longest ago: a backlog larger than
    // a run is worked through in turn and nobody is asked about twice running.
    orderBy: [{ refundCheckedAt: { sort: "asc", nulls: "first" } }, { paidAt: "asc" }],
    take: TOP_UP_REFUND_RECHECK_BATCH,
    select: {
      id: true,
      receiptProviderKey: true,
      providerPurchaseId: true,
      providerProductId: true,
      product: { select: { providerProductId: true } },
    },
  });

  const failuresInARow = new Map<string, number>();
  for (const deposit of deposits) {
    const providerKey = deposit.receiptProviderKey!;
    if ((failuresInARow.get(providerKey) ?? 0) >= GIVE_UP_AFTER_FAILURES) continue;
    const provider = providers.get(providerKey)!;
    let state: string;
    try {
      const verdict = await provider.recheckPurchase!({
        productId: deposit.providerProductId ?? deposit.product?.providerProductId ?? "",
        purchaseId: deposit.providerPurchaseId!,
      });
      state = verdict.state;
    } catch (error) {
      failuresInARow.set(providerKey, (failuresInARow.get(providerKey) ?? 0) + 1);
      report.failed += 1;
      logger.warn({ err: error, depositId: deposit.id, providerKey }, "top-up re-check failed");
      continue;
    }
    failuresInARow.set(providerKey, 0);
    report.asked += 1;
    await prisma.walletDeposit.update({
      where: { id: deposit.id },
      data: { refundCheckedAt: now },
    });
    if (state !== "refunded") continue;

    report.refunded += 1;
    const outcome = await reportTopUpRefund({
      providerKey,
      purchaseId: deposit.providerPurchaseId!,
    });
    if (outcome === "reversed") report.reversed += 1;
    if (outcome === "frozen") report.frozen += 1;
  }

  if (report.refunded > 0 || report.failed > 0) {
    logger.warn({ ...report }, "top-ups re-checked at their store");
  }
  return report;
}
