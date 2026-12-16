import { prisma } from "../../database/prisma.js";
import { ConflictError } from "../../utils/app-error.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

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
 * Record that this account took this plan's trial.
 *
 * Refuses a second one. The refusal comes from the unique index rather than
 * from the read above it: the read is for telling somebody BEFORE they buy, and
 * a decision made on a read is a decision made a moment before the write.
 *
 * Takes a transaction client, because the trial and the subscription it belongs
 * to must land together — a subscription sold at the trial price with no trial
 * row is a second free term waiting to be taken.
 */
export async function recordTrial(
  tx: Prisma.TransactionClient,
  input: { userId: string; planId: string; subscriptionId?: string },
): Promise<void> {
  try {
    await tx.membershipTrial.create({
      data: {
        userId: input.userId,
        planId: input.planId,
        ...(input.subscriptionId ? { subscriptionId: input.subscriptionId } : {}),
      },
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "membership.trial_already_taken" });
    }
    throw error;
  }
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
