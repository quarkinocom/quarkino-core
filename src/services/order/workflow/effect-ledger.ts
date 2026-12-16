import { prisma } from "../../../database/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type { EffectRunKind, EffectRunOutcome } from "../../../generated/prisma/enums.js";
import { logger } from "../../../lib/logger.js";

/**
 * Recording that an effect ran (M50 T50.4, #285).
 *
 * ## One writer, and it is the executor
 *
 * Every row in `order_effect_runs` is written from here, and `recordEffectRun`
 * is called only by `transition.service.ts`'s three loops. No effect writes its
 * own row, which is AC 8 and is what makes "a new effect is recorded with no
 * extra work at its call site" true rather than a convention somebody has to
 * keep following. `effect-ledger-structure.test.ts` asserts it, because a
 * convention that is only documented is a convention with a half-life.
 *
 * ## Which client to pass, and why the caller decides
 *
 * The client is a parameter rather than being chosen here, because the right
 * answer differs per case and only the caller knows which case it is in:
 *
 *   - an **`EFFECT` that succeeded** — pass `tx`. The row commits with the
 *     effect's own write, so a committed effect can never lack its row and a
 *     rolled-back one can never have one. This is AC 7.
 *   - an **`EFFECT` that threw** — pass `prisma`. The throw rolls the
 *     transaction back, so a row written on `tx` would vanish with it. There is
 *     no atomicity left to preserve: the effect's own write rolled back too.
 *   - **`PRE` and `POST`** — pass `prisma`. They run outside the state-change
 *     transaction by design, so there is nothing to be atomic with.
 *
 * Choosing here instead would mean guessing, and the guess would be wrong for
 * the failure case in exactly the way that loses the record of a failure.
 */

/** Anything that can write the ledger — the request client or a transaction. */
export type LedgerClient = Pick<Prisma.TransactionClient, "orderEffectRun">;

export interface EffectRunRecord {
  orderId: string;
  /** The registry key as the transition named it, parameter and all. */
  effectKey: string;
  transitionKey: string;
  kind: EffectRunKind;
  outcome: EffectRunOutcome;
  /** The error's message for a FAILED run, the reason for a SKIPPED one. */
  detail?: string | null;
  /** When the handler was entered. Defaults to now for a run that never began. */
  startedAt?: Date;
}

/** Long enough to be useful in a list, short enough not to store a stack trace. */
const DETAIL_LIMIT = 500;

export function effectFailureDetail(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, DETAIL_LIMIT);
}

/**
 * Write one ledger row.
 *
 * 🔒 Never throws. The ledger OBSERVES the workflow and must not be able to
 * change what it observes — a transition that failed because its bookkeeping
 * failed would be a worse system than one with no bookkeeping. A row that
 * cannot be written is logged and lost, which is the honest trade.
 *
 * The one exception is deliberate: when `client` is a transaction, a throw here
 * WOULD abort it. That cannot happen for the success path — the insert has no
 * unique constraint to violate and its only foreign key is the order the
 * transaction is already holding — and if it somehow did, aborting is correct,
 * because the alternative is a committed effect with no row, which is the exact
 * thing AC 7 forbids.
 */
export async function recordEffectRun(
  client: LedgerClient,
  record: EffectRunRecord,
): Promise<void> {
  const startedAt = record.startedAt ?? new Date();
  try {
    await client.orderEffectRun.create({
      data: {
        orderId: record.orderId,
        effectKey: record.effectKey,
        transitionKey: record.transitionKey,
        kind: record.kind,
        outcome: record.outcome,
        detail: record.detail ?? null,
        startedAt,
        finishedAt: new Date(),
      },
    });
  } catch (error) {
    if (client !== prisma) throw error;
    logger.error(
      {
        orderId: record.orderId,
        effect: record.effectKey,
        transition: record.transitionKey,
        outcome: record.outcome,
        error: effectFailureDetail(error),
      },
      "could not record an order effect run",
    );
  }
}

/**
 * Has this effect succeeded against this order? (AC 6.)
 *
 * The question "has this order's stock been consumed" answered from the ledger
 * rather than from a boolean somebody has to remember to set. A SKIPPED or
 * FAILED run is not a yes, which is the distinction the booleans could not make.
 */
export async function effectHasSucceeded(orderId: string, effectKey: string): Promise<boolean> {
  const run = await prisma.orderEffectRun.findFirst({
    where: { orderId, effectKey, outcome: "SUCCEEDED" },
    select: { id: true },
  });
  return run !== null;
}
