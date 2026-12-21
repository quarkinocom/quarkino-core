import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { MembershipUsageKind } from "../../generated/prisma/enums.js";
import { bustEntitlements } from "../../lib/cache/entitlement-cache.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";

/**
 * The one place a subscription's allowance moves (M48 T48.3a).
 *
 * ## The rule
 *
 * **No path may change an allowance without writing a usage row.** That is what
 * turns the figure on a subscription from a number somebody edited into a total
 * that reconciles, and it only holds if there is exactly one way to write one —
 * the same rule `inventory/ledger.ts` states for stock.
 *
 * ## The decision and the record are never separated
 *
 * 🔴 #573 is the cautionary tale and it is still open: two concurrent refunds
 * both call the provider because the read sits OUTSIDE the transaction. The
 * same shape here would let two concurrent consumptions both read "3 remaining"
 * and both take 2.
 *
 * So {@link consumeQuota} takes a ROW LOCK on the subscription first, and only
 * then reads the balance, decides, and writes — all inside one transaction. The
 * second consumer blocks on the lock, wakes with the balance the first one
 * left, and is refused. There is no window between deciding and recording.
 *
 * ## Append-only, with the balance derived
 *
 * There is no `updateUsage` and no `deleteUsage`, here or anywhere. A correction
 * is a compensating `ADJUSTMENT` entry. `subscriptions.quota_remaining` is a
 * CACHE of `plan.quotaAmount + SUM(amount)`, written only here and only in the
 * same transaction as the movement — a cached figure written separately from
 * its ledger disagrees with reality precisely when something failed halfway.
 */

export interface ConsumeQuotaInput {
  subscriptionId: string;
  /** How much to take, as a POSITIVE whole number of the plan's declared unit. */
  amount: number;
  /** What it was for. Required — a movement nobody can account for is unresolvable. */
  reason: string;
  actorId?: string | null;
  /**
   * Makes a repeated call a no-op (AC6).
   *
   * Minted by the CALLER from what it is doing — a download grant id, a charge
   * attempt — because only the caller knows what "the same consumption" means.
   */
  idempotencyKey?: string;
}

export interface QuotaBalance {
  subscriptionId: string;
  /** The plan's allowance, or null when the plan has none. */
  allowance: number | null;
  /** What the ledger says is left. Null when the plan has no allowance. */
  remaining: number | null;
  /** True when there was an allowance and it is gone. */
  depleted: boolean;
}

/**
 * Take some of the allowance, atomically.
 *
 * Refuses rather than clamping when there is not enough left: silently taking
 * what remains would tell the caller it got 5 when it got 3, and the caller has
 * usually already done the thing it was paying for.
 */
export async function consumeQuota(input: ConsumeQuotaInput): Promise<QuotaBalance> {
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new ValidationError({ amount: "membership.quota_consume_positive" });
  }
  if (!input.reason.trim()) {
    throw new ValidationError({ reason: "membership.quota_reason_required" });
  }

  return prisma.$transaction(async (tx) => {
    // Already done? Checked INSIDE the transaction, so two deliveries of the
    // same job cannot both pass the check before either writes.
    if (input.idempotencyKey) {
      // Bounded by the subscription it is a check FOR (#705). The key is
      // globally unique and caller-minted, and it carries nothing about the
      // subscription — so looking it up alone answered a key another
      // organisation had used with `readBalanceIn(seen.subscriptionId)`: their
      // allowance, their remaining quota, and success. Narrowed, a foreign key
      // reads as "not seen", the unique index then refuses the insert, and
      // that refusal is the outcome the schema comment on `idempotencyKey`
      // already describes.
      const seen = await tx.membershipUsage.findFirst({
        where: { idempotencyKey: input.idempotencyKey, subscriptionId: input.subscriptionId },
        select: { id: true },
      });
      if (seen) return readBalanceIn(tx, input.subscriptionId);
    }

    // 🔒 The lock comes FIRST. Everything after it — the balance, the decision,
    // the row, the cached figure — happens with no other worker able to enter.
    // Reading before locking is exactly #573's shape.
    const locked = await tx.$queryRaw<{ id: string; quota_remaining: number | null }[]>`
      SELECT "id", "quota_remaining" FROM "subscriptions" WHERE "id" = ${input.subscriptionId}
      FOR UPDATE
    `;
    const row = locked[0];
    if (!row) throw new NotFoundError({ messageKey: "membership.subscription_not_found" });

    const plan = await planAllowanceIn(tx, input.subscriptionId);
    if (plan.allowance === null) {
      // A time-only plan has nothing to count. Refused rather than ignored: a
      // caller metering against it believes it is bounded, and it is not.
      throw new ConflictError({ messageKey: "membership.quota_not_metered" });
    }

    const remaining = row.quota_remaining ?? plan.allowance;
    if (remaining < input.amount) {
      throw new ConflictError({
        messageKey: "membership.quota_exhausted",
        params: { remaining, requested: input.amount },
      });
    }

    await tx.membershipUsage.create({
      data: {
        subscriptionId: input.subscriptionId,
        // Signed: consumption is a NEGATIVE delta to the remaining balance.
        amount: -input.amount,
        kind: "CONSUME",
        reason: input.reason.trim(),
        actorId: input.actorId ?? null,
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      },
    });
    const after = remaining - input.amount;
    await tx.subscription.update({
      where: { id: input.subscriptionId },
      data: { quotaRemaining: after },
    });

    // Depleting the allowance ends the entitlement (AC4), so the cached answer
    // must go with it — in the same transaction as the movement, or a member
    // keeps reaching content their allowance no longer covers.
    await bustSubscriberIn(tx, input.subscriptionId);

    return {
      subscriptionId: input.subscriptionId,
      allowance: plan.allowance,
      remaining: after,
      depleted: after === 0,
    };
  });
}

/** Give some back — a failed download, an operator's goodwill (a positive delta). */
export async function creditQuota(
  input: ConsumeQuotaInput & { kind?: Extract<MembershipUsageKind, "REFUND" | "ADJUSTMENT"> },
): Promise<QuotaBalance> {
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new ValidationError({ amount: "membership.quota_consume_positive" });
  }
  return prisma.$transaction(async (tx) => {
    if (input.idempotencyKey) {
      // Bounded by the subscription it is a check FOR (#705). The key is
      // globally unique and caller-minted, and it carries nothing about the
      // subscription — so looking it up alone answered a key another
      // organisation had used with `readBalanceIn(seen.subscriptionId)`: their
      // allowance, their remaining quota, and success. Narrowed, a foreign key
      // reads as "not seen", the unique index then refuses the insert, and
      // that refusal is the outcome the schema comment on `idempotencyKey`
      // already describes.
      const seen = await tx.membershipUsage.findFirst({
        where: { idempotencyKey: input.idempotencyKey, subscriptionId: input.subscriptionId },
        select: { id: true },
      });
      if (seen) return readBalanceIn(tx, input.subscriptionId);
    }
    const locked = await tx.$queryRaw<{ quota_remaining: number | null }[]>`
      SELECT "quota_remaining" FROM "subscriptions" WHERE "id" = ${input.subscriptionId}
      FOR UPDATE
    `;
    if (!locked[0]) throw new NotFoundError({ messageKey: "membership.subscription_not_found" });
    const plan = await planAllowanceIn(tx, input.subscriptionId);
    if (plan.allowance === null) {
      throw new ConflictError({ messageKey: "membership.quota_not_metered" });
    }

    await tx.membershipUsage.create({
      data: {
        subscriptionId: input.subscriptionId,
        amount: input.amount,
        kind: input.kind ?? "REFUND",
        reason: input.reason.trim(),
        actorId: input.actorId ?? null,
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      },
    });
    const after = (locked[0].quota_remaining ?? plan.allowance) + input.amount;
    await tx.subscription.update({
      where: { id: input.subscriptionId },
      data: { quotaRemaining: after },
    });
    await bustSubscriberIn(tx, input.subscriptionId);
    return {
      subscriptionId: input.subscriptionId,
      allowance: plan.allowance,
      remaining: after,
      depleted: after === 0,
    };
  });
}

/**
 * Start a new period with the plan's whole allowance (F-160, F-153).
 *
 * A renewal, or a second purchase of the same plan, gives a fresh allowance.
 * The cached figure is set to the plan's amount AND the difference is written
 * as one `ADJUSTMENT` row, so `plan.quotaAmount + SUM(amount)` still equals the
 * figure: no path changes an allowance without a row. Nothing is written when
 * the allowance is untouched.
 *
 * Runs inside the caller's transaction and under the subscription's row lock,
 * which the caller holds: this is the money transaction's own step, and a
 * refill that committed apart from it would hand out an allowance for a
 * renewal that rolled back. The key makes a replayed step write nothing twice.
 */
export async function refillQuotaIn(
  tx: Prisma.TransactionClient,
  input: { subscriptionId: string; reason: string; idempotencyKey: string },
): Promise<void> {
  const row = await tx.subscription.findUnique({
    where: { id: input.subscriptionId },
    select: { quotaRemaining: true, userId: true, plan: { select: { quotaAmount: true } } },
  });
  const allowance = row?.plan.quotaAmount ?? null;
  if (!row || allowance === null) return;
  const delta = allowance - (row.quotaRemaining ?? allowance);
  if (delta === 0) return;
  const seen = await tx.membershipUsage.findFirst({
    where: { idempotencyKey: input.idempotencyKey, subscriptionId: input.subscriptionId },
    select: { id: true },
  });
  if (seen) return;
  await tx.membershipUsage.create({
    data: {
      subscriptionId: input.subscriptionId,
      amount: delta,
      kind: "ADJUSTMENT",
      reason: input.reason,
      idempotencyKey: input.idempotencyKey,
    },
  });
  await tx.subscription.update({
    where: { id: input.subscriptionId },
    data: { quotaRemaining: allowance },
  });
}

/** What the CACHED figure says. One indexed read; the gate's question. */
export async function readBalance(subscriptionId: string): Promise<QuotaBalance> {
  return readBalanceIn(prisma, subscriptionId);
}

/**
 * What the LEDGER says, summed from the rows.
 *
 * The answer the cached figure is checked against. Deliberately a separate
 * function from {@link readBalance}: if the two shared an implementation there
 * would be nothing to reconcile.
 */
export async function derivedBalance(subscriptionId: string): Promise<number | null> {
  const plan = await planAllowanceIn(prisma, subscriptionId);
  if (plan.allowance === null) return null;
  const [row] = await prisma.$queryRaw<{ total: bigint | null }[]>`
    SELECT SUM("amount")::bigint AS total FROM "membership_usage"
     WHERE "subscription_id" = ${subscriptionId}
  `;
  return plan.allowance + Number(row?.total ?? 0);
}

export interface QuotaDrift {
  subscriptionId: string;
  /** What the subscription's cached column says. */
  cached: number | null;
  /** What the movements actually add up to. */
  ledger: number;
  /** `cached - ledger`. Positive means the member has been credited too much. */
  drift: number;
}

/**
 * Does the figure agree with the ledger? (AC3)
 *
 * ## Read-only by default, and correction is a separate decision
 *
 * The opposite of what a reconciler usually does, and the same design M38's
 * stock reconciler settled on. A self-healing reconciler destroys the evidence
 * of the bug that caused the drift: the figure quietly becomes right, nobody
 * learns that a write path is broken, and it happens again next week on a
 * different subscription.
 *
 * ## A correction is a MOVEMENT, not an UPDATE
 *
 * When correction is asked for, the cached figure is not overwritten. A
 * compensating `ADJUSTMENT` entry is written for the difference, so the ledger
 * explains its own repair and the balance arrives at the truth by addition like
 * every other figure here.
 */
export async function reconcileQuota(
  options: { correct?: boolean; actorId?: string | null; pageSize?: number } = {},
): Promise<{ checked: number; drift: QuotaDrift[]; corrected: number }> {
  const pageSize = options.pageSize ?? 500;
  const drift: QuotaDrift[] = [];
  let checked = 0;
  let corrected = 0;
  let cursor: string | undefined;

  // One aggregate per page rather than a full ledger scan into memory: a
  // customer base of any size reconciles in bounded space.
  for (;;) {
    const rows = await prisma.$queryRaw<
      {
        id: string;
        quota_remaining: number | null;
        allowance: number | null;
        ledger: bigint | null;
      }[]
    >`
      SELECT s."id",
             s."quota_remaining",
             p."quota_amount" AS allowance,
             COALESCE(SUM(u."amount"), 0)::bigint AS ledger
        FROM "subscriptions" s
        JOIN "membership_plans" p ON p."id" = s."plan_id"
        LEFT JOIN "membership_usage" u ON u."subscription_id" = s."id"
       WHERE p."quota_amount" IS NOT NULL
         AND (${cursor ?? null}::text IS NULL OR s."id" > ${cursor ?? null}::text)
       GROUP BY s."id", s."quota_remaining", p."quota_amount"
       ORDER BY s."id"
       LIMIT ${pageSize}
    `;
    if (rows.length === 0) break;

    for (const row of rows) {
      checked += 1;
      const ledger = (row.allowance ?? 0) + Number(row.ledger ?? 0);
      // A null cached figure on a metered plan is itself drift: the allowance
      // was never written down, so nothing has been counting.
      const cached = row.quota_remaining;
      if (cached === ledger) continue;
      drift.push({ subscriptionId: row.id, cached, ledger, drift: (cached ?? 0) - ledger });
    }
    cursor = rows[rows.length - 1]!.id;
    if (rows.length < pageSize) break;
  }

  if (options.correct) {
    for (const entry of drift) {
      const delta = (entry.cached ?? 0) - entry.ledger;
      await prisma.$transaction(async (tx) => {
        if (delta !== 0) {
          await tx.membershipUsage.create({
            data: {
              subscriptionId: entry.subscriptionId,
              amount: delta,
              kind: "ADJUSTMENT",
              reason: "reconciliation: the cached balance disagreed with the ledger",
              actorId: options.actorId ?? null,
            },
          });
        }
        await tx.subscription.update({
          where: { id: entry.subscriptionId },
          data: { quotaRemaining: entry.cached ?? entry.ledger },
        });
        await bustSubscriberIn(tx, entry.subscriptionId);
      });
      corrected += 1;
    }
  }

  return { checked, drift, corrected };
}

type Client = Prisma.TransactionClient | typeof prisma;

async function planAllowanceIn(
  client: Client,
  subscriptionId: string,
): Promise<{ allowance: number | null }> {
  const row = await client.subscription.findUnique({
    where: { id: subscriptionId },
    select: { plan: { select: { quotaAmount: true } } },
  });
  if (!row) throw new NotFoundError({ messageKey: "membership.subscription_not_found" });
  return { allowance: row.plan.quotaAmount };
}

async function readBalanceIn(client: Client, subscriptionId: string): Promise<QuotaBalance> {
  const row = await client.subscription.findUnique({
    where: { id: subscriptionId },
    select: { quotaRemaining: true, plan: { select: { quotaAmount: true } } },
  });
  if (!row) throw new NotFoundError({ messageKey: "membership.subscription_not_found" });
  const allowance = row.plan.quotaAmount;
  const remaining = allowance === null ? null : (row.quotaRemaining ?? allowance);
  return {
    subscriptionId,
    allowance,
    remaining,
    depleted: allowance !== null && remaining === 0,
  };
}

/** Drop the holder's cached entitlements — depletion changes what they may reach. */
async function bustSubscriberIn(client: Client, subscriptionId: string): Promise<void> {
  const row = await client.subscription.findUnique({
    where: { id: subscriptionId },
    select: { userId: true },
  });
  if (row) await bustEntitlements(row.userId);
}
