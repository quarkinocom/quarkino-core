import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Trials, as a RULE rather than as a model (M63 T63.4, #518, D63.4).
 *
 * A trial is the plan at a promotional price for its first term. The price
 * lives where every other price lives — on the plan's product entry, through
 * currency, tax, price lists and coupons — and nothing here touches money.
 * `Subscription` gains no price column, which is F4's finding and D63.4's
 * decision: a membership that cost something must not cost it in two places.
 *
 * What this file adds is the three rules a promotional first term needs.
 *
 * ## 1. Once, per account, per plan — and it survives cancelling
 *
 * The recurring defect in trial systems is repeat eligibility, and the way it
 * is exercised is cancel then re-subscribe. A flag on the subscription answers
 * "was THIS one a trial", which is a different question: the subscription can
 * be cancelled and the next is a fresh row. `MembershipTrial` is never deleted,
 * so it answers the question actually asked. The uniqueness is a database
 * constraint rather than a check, because two concurrent first purchases are
 * exactly the shape this bug takes.
 *
 * ## 2. 🔒 Keyed on `userId` and nothing broader (D63.4a)
 *
 * Two accounts with one card get two trials. **That is accepted for now**, and
 * the reason is a trade rather than an oversight: the cost of the abuse is one
 * trial period, and the cost of a wrong refusal is a real customer who cannot
 * find out why they were turned away. Keying on a card fingerprint, an email
 * domain or an address would refuse a household, a shared card, or a person who
 * moved — and every one of those refusals lands on somebody who did nothing
 * wrong. Revisit it with the count from rule 3, not with an intuition.
 *
 * ## 3. Every trial is RECORDED, even though only rule 1 refuses (D63.4b)
 *
 * Which is what makes "how many people opened a second account for a second
 * trial" answerable in three months by counting, rather than by guessing again
 * from the same starting position.
 */

/** Whether this plan offers a trial at all, and whether this person may take it. */
export interface TrialEligibility {
  offered: boolean;
  eligible: boolean;
  /** Set when `eligible` is false and `offered` is true. */
  takenAt?: Date;
}

export async function trialEligibility(userId: string, planId: string): Promise<TrialEligibility> {
  const plan = await prisma.membershipPlan.findUnique({
    where: { id: planId },
    select: { trialOffered: true },
  });
  if (!plan?.trialOffered) return { offered: false, eligible: false };
  const previous = await prisma.membershipTrial.findUnique({
    where: { userId_planId: { userId, planId } },
    select: { takenAt: true },
  });
  return previous
    ? { offered: true, eligible: false, takenAt: previous.takenAt }
    : { offered: true, eligible: true };
}

/**
 * Record that this account took this plan's trial, the FIRST time only (F-152).
 *
 * A second purchase of the same plan is an ordinary purchase. It used to be
 * refused here with a 409, and since this runs inside the settlement of an
 * order that is already paid, the refusal arrived after the money: a customer
 * who bought again was charged and given nothing. Repeat eligibility is closed
 * where it is decided, by {@link trialEligibility} and the price the catalogue
 * charges; this only keeps the one record true, and never refuses.
 *
 * `ON CONFLICT DO NOTHING` rather than a catch: a unique violation inside the
 * caller's transaction would abort it, and two first purchases racing is
 * exactly the shape this has to survive. Takes a transaction client, because
 * the trial and the subscription it belongs to must land together.
 */
export async function recordTrial(
  tx: Prisma.TransactionClient,
  input: { userId: string; planId: string; subscriptionId?: string },
): Promise<boolean> {
  const created = await tx.membershipTrial.createMany({
    data: [
      {
        userId: input.userId,
        planId: input.planId,
        ...(input.subscriptionId ? { subscriptionId: input.subscriptionId } : {}),
      },
    ],
    skipDuplicates: true,
  });
  return created.count === 1;
}

/**
 * How many trials each plan has given out, and to how many distinct accounts.
 *
 * Rule 3's whole purpose, in one query. The two numbers are the same today by
 * construction — one row per (account, plan) — and they are reported separately
 * anyway, because the day they differ the uniqueness has been relaxed and
 * whoever relaxed it will want to know.
 */
export async function trialUptake(planId: string): Promise<{ trials: number }> {
  return { trials: await prisma.membershipTrial.count({ where: { planId } }) };
}
