import type { Prisma } from "../../generated/prisma/client.js";
import { HistoryTargetType } from "../history/constants.js";
import { captureChange } from "../history/capture.js";
import { lapseThresholdDays } from "./renewal.service.js";
import { refillQuotaIn } from "./quota.service.js";
import { activate, trackedSubscription } from "./subscription.service.js";
import { addTerm, renewalStart } from "./term.js";

/**
 * What a paid order does for a membership line (F-153).
 *
 * Three cases, decided under the subscription's row lock:
 *
 * - the buyer holds nothing in the plan's category: a new subscription;
 * - the buyer holds the SAME plan, active or in its grace: the term is extended
 *   from its end, by the rule a renewal follows (lapse threshold included), the
 *   allowance is refilled, and a paid cycle carrying the order is recorded. The
 *   unique `(subscription, order)` is what makes a replayed effect do nothing
 *   twice;
 * - the buyer holds ANOTHER plan of the category: nothing is activated. The
 *   doors (cart, checkout) refuse this before money, so this is the race that
 *   got past them, and the payment is never refused for it: the caller says so
 *   on the order and tells the operators.
 */
export type PurchaseOutcome =
  | { kind: "activated"; subscriptionId: string }
  | { kind: "extended"; subscriptionId: string }
  | { kind: "replayed" }
  | { kind: "not_activated"; heldPlanId: string };

export async function applyMembershipPurchase(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    planId: string;
    order: {
      id: string;
      currency: string;
      totalCents: number;
      netCents: number | null;
      vatCents: number | null;
      lines: readonly {
        productEntryId: string | null;
        unitPriceCents: number;
        netCents: number | null;
        taxCents: number | null;
        quantity: number;
        title: string;
        kind: string;
        taxClassKey: string | null;
      }[];
    };
    at: Date;
  },
): Promise<PurchaseOutcome> {
  const plan = await tx.membershipPlan.findUniqueOrThrow({
    where: { id: input.planId },
    select: { id: true, categoryId: true, termUnit: true, termCount: true, productEntryId: true },
  });
  // The row of the one active membership in this category, locked: two orders
  // paid together serialise here instead of both extending from the same end.
  const held = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "subscriptions"
    WHERE "user_id" = ${input.userId} AND "plan_category_id" = ${plan.categoryId}
      AND "status" = 'ACTIVE'
    FOR UPDATE`;
  if (held.length === 0) {
    const { subscription } = await activate(
      { userId: input.userId, planId: plan.id, source: "PURCHASED", orderId: input.order.id },
      input.at,
      tx,
    );
    return { kind: "activated", subscriptionId: subscription.id };
  }

  const before = await tx.subscription.findUniqueOrThrow({ where: { id: held[0]!.id } });
  if (before.planId !== plan.id) return { kind: "not_activated", heldPlanId: before.planId };

  const line = input.order.lines.find((l) => l.productEntryId === plan.productEntryId);
  const listed = line ? line.unitPriceCents * line.quantity : input.order.totalCents;
  const knownNet = line?.netCents ?? input.order.netCents ?? null;
  const knownTax = line?.taxCents ?? input.order.vatCents ?? null;
  // Gross is net plus tax whenever both are known: with prices that exclude tax
  // the unit price is the NET one, and a gross taken from it would not add up
  // beside the net and the tax the line states.
  const gross = knownNet !== null && knownTax !== null ? knownNet + knownTax : listed;
  const net = knownNet ?? gross;
  const tax = knownTax ?? 0;

  const lapseDays = await lapseThresholdDays();
  const window =
    before.endsAt && plan.termUnit && plan.termCount
      ? renewalStart(before.endsAt, input.at, lapseDays)
      : null;
  const newEnd =
    window && plan.termUnit && plan.termCount
      ? addTerm(window.startsAt, plan.termUnit, plan.termCount)
      : before.endsAt;

  // The cycle first: its unique key is the replay guard, and a second run stops
  // here before it has moved anything.
  const last = await tx.subscriptionCycle.aggregate({
    where: { subscriptionId: before.id },
    _max: { cycleNumber: true },
  });
  const created = await tx.subscriptionCycle.createMany({
    data: [
      {
        subscriptionId: before.id,
        cycleNumber: (last._max.cycleNumber ?? 0) + 1,
        periodKey: null,
        periodStart: window?.startsAt ?? input.at,
        periodEnd: newEnd ?? input.at,
        netMinor: net,
        taxMinor: tax,
        grossMinor: gross,
        currencyCode: input.order.currency,
        status: "PAID",
        paidAt: input.at,
        orderId: input.order.id,
      },
    ],
    skipDuplicates: true,
  });
  if (created.count === 0) return { kind: "replayed" };

  const after = await tx.subscription.update({
    where: { id: before.id },
    data: {
      ...(newEnd ? { endsAt: newEnd } : {}),
      ...(window?.restarted ? { startsAt: window.startsAt } : {}),
      graceEndsAt: null,
      paidAt: input.at,
    },
  });
  await captureChange(tx, HistoryTargetType.Subscription, {
    before: trackedSubscription(before),
    after: trackedSubscription(after),
  });
  await refillQuotaIn(tx, {
    subscriptionId: before.id,
    reason: "second purchase: the allowance of the new period",
    idempotencyKey: `purchase:${input.order.id}:${plan.id}`,
  });
  return { kind: "extended", subscriptionId: before.id };
}
