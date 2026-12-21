import { prisma } from "../../database/prisma.js";
import { NotFoundError } from "../../utils/app-error.js";
import { resolveRenewalPrice } from "./renewal-price.js";

/**
 * What the customer is about to be charged, and when (AC1).
 *
 * The card is described exactly as the PROVIDER described it, never assembled
 * here — see `PaymentMandate`. Null when nothing will be charged, which is the
 * honest answer for a membership that does not renew itself rather than a
 * fabricated "next charge" date.
 */
export interface NextChargeView {
  chargeAt: Date | null;
  amountMinor: number | null;
  currencyCode: string | null;
  card: { brand: string | null; last4: string | null } | null;
}

export async function nextCharge(
  userId: string,
  subscriptionId: string,
  now: Date = new Date(),
): Promise<{ nextCharge: NextChargeView }> {
  const row = await prisma.subscription.findFirst({
    where: { id: subscriptionId, userId },
    select: {
      endsAt: true,
      autoRenew: true,
      orderId: true,
      mandate: { select: { displayBrand: true, displayLast4: true, status: true } },
      plan: { select: { productEntryId: true } },
    },
  });
  if (!row) throw new NotFoundError({ messageKey: "membership.subscription_not_found" });

  if (!row.autoRenew || !row.mandate || row.mandate.status !== "ACTIVE") {
    return {
      nextCharge: { chargeAt: null, amountMinor: null, currencyCode: null, card: null },
    };
  }

  // The price is the one the renewal will charge, from the same function (F-158):
  // the member's own price and currency, with the tax the checkout would work
  // out. A figure shown here that differed from the one taken would be worse
  // than showing none.
  const price = await resolveRenewalPrice({
    userId,
    productEntryId: row.plan.productEntryId,
    firstOrderId: row.orderId,
    at: now,
  });

  // Never a date that has passed. A membership that ended before the sweep got
  // round to it is charged by the next run, or by the retry already scheduled.
  let chargeAt = row.endsAt;
  if (chargeAt && chargeAt <= now) {
    const retry = await prisma.subscriptionChargeAttempt.findFirst({
      where: {
        subscriptionId,
        outcome: { in: ["SOFT_DECLINE", "ERROR"] },
        nextAttemptAt: { gt: now },
      },
      orderBy: { nextAttemptAt: "asc" },
      select: { nextAttemptAt: true },
    });
    chargeAt = retry?.nextAttemptAt ?? now;
  }

  return {
    nextCharge: {
      chargeAt,
      amountMinor: price?.amountMinor ?? null,
      currencyCode: price?.currencyCode ?? null,
      card: { brand: row.mandate.displayBrand, last4: row.mandate.displayLast4 },
    },
  };
}
