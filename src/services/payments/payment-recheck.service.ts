import type { PaymentTransaction } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { createRedisConnection } from "../../lib/queue/connection.js";
import type { Redis } from "ioredis";
import {
  clearPaymentTransactionFlag,
  findPaymentTransactionById,
  flagPaymentTransaction,
  listPaymentsToRecheck,
} from "../../repositories/payments/payment-transaction.repository.js";
import { resolveSettingValues } from "../settings/setting-resolution.js";
import { notifyOpsOfReview } from "./payment-notify.js";
import { settleGatewayOutcome } from "./payment-return.service.js";
import {
  confirmAtTheDesk,
  RECHECK_UNRESOLVED_FLAG,
  settle,
  unresolvedAtTheDesk,
  type DeskReviewer,
  type DeskSettlement,
} from "./payment-settlement.service.js";
import { BadGatewayError, ConflictError } from "../../utils/app-error.js";
import { listPaymentProviders } from "./providers/registry.js";
import type { PaymentProvider, PaymentReturnOutcome } from "./providers/types.js";

/**
 * The scheduled re-check of gateway payments still waiting for an answer
 * (#174): one job for every gateway, never one per gateway.
 *
 * A verify that timed out leaves its attempt PENDING, and before this nothing
 * asked about it again unless the payer's browser came back. The bank could
 * hold the money while the order or the deposit was never credited: Mellat
 * reverses a payment it was not told to settle, Asan Pardakht settles one by
 * itself after 12 hours, and Sadad leaves some answers open.
 *
 * ## What it asks, and of whom
 *
 * Every few minutes it takes the oldest PENDING attempts of the providers that
 * implement `recheck` and asks each one's own provider, which answers as a
 * return would: from what that attempt's return named, or by our reference
 * where the gateway can find a payment by it. A provider without `recheck` is
 * not asked, and none of its attempts is failed here: an offline receipt waits
 * on an operator, a relay on its messenger.
 *
 * ## What it does with the answer
 *
 * - **Paid**: settled through the return's own path (`settleGatewayOutcome`),
 *   so the amount is compared, a confirmation is written once, and a return
 *   arriving at the same moment settles nothing twice.
 * - **A different amount**: failed, as a return fails it; the gateway kit has
 *   given the money back where the gateway can.
 * - **Anything else, inside the window** (not paid yet, cancelled, unknown, or
 *   the bank unreachable): nothing. Three minutes in, the payer may still be
 *   on the bank's page, or trying a second card.
 * - **The window has ended** and the last answer was not a payment: FAILED,
 *   with a reason a person can read. Where the bank never answered at all, an
 *   operator is told as well (`payments.recheck_unresolved`). A later return or
 *   confirmation still confirms a failed attempt (review P2): failing it here
 *   closes the wait, it does not refuse the money.
 *
 * ## The window
 *
 * `payments_recheck_window_minutes` from the start of the attempt, 30 by
 * default. A provider may declare a longer one (`recheckWindowMs`) and a pace
 * for it past the instance's window (`recheckEveryMs`), held by a Redis key per
 * attempt rather than read off the clock, so a slow tick does not skip it.
 */

export const PAYMENT_RECHECK_WINDOW_KEY = "payments_recheck_window_minutes";
const DEFAULT_WINDOW_MINUTES = 30;

/** An attempt younger than this is the payer's own return's to settle. */
export const PAYMENT_RECHECK_MIN_AGE_MS = 2 * 60_000;

/** The most attempts one tick asks about. */
const BATCH = 200;

/** What a failed attempt's `reason` says, as catalogue keys a reader resolves. */
export const RECHECK_REASON = {
  windowEnded: "payment.recheck.window_ended",
  unresolved: "payment.recheck.unresolved",
} as const;

/** What a failed attempt's mark is, for a reader of this job alone. */
export { RECHECK_UNRESOLVED_FLAG };

export interface PaymentRecheckReport {
  asked: number;
  confirmed: number;
  failed: number;
  /** Asked and left PENDING for a later tick. */
  waiting: number;
  /** Not asked this tick: its provider's pace, a provider down this tick, or nothing to ask with. */
  skipped: number;
}

/** The instance's window, in milliseconds. A value that is not a positive number is the default. */
export async function getRecheckWindowMs(): Promise<number> {
  const raw = (await resolveSettingValues([PAYMENT_RECHECK_WINDOW_KEY])).get(
    PAYMENT_RECHECK_WINDOW_KEY,
  );
  const minutes = typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : null;
  return (minutes ?? DEFAULT_WINDOW_MINUTES) * 60_000;
}

type Answer =
  | { kind: "outcome"; outcome: PaymentReturnOutcome }
  | { kind: "nothing" }
  | { kind: "unreachable" };

export async function recheckPendingPayments(
  now: Date = new Date(),
): Promise<PaymentRecheckReport> {
  const report: PaymentRecheckReport = {
    asked: 0,
    confirmed: 0,
    failed: 0,
    waiting: 0,
    skipped: 0,
  };
  const providers = new Map(
    listPaymentProviders()
      .filter((provider) => typeof provider.recheck === "function")
      .map((provider) => [provider.key, provider]),
  );
  if (providers.size === 0) return report;
  const windowMs = await getRecheckWindowMs();
  const attempts = await listPaymentsToRecheck({
    providerKeys: [...providers.keys()],
    startedBefore: new Date(now.getTime() - PAYMENT_RECHECK_MIN_AGE_MS),
    limit: BATCH,
  });
  // A provider whose gateway did not answer once this tick is not asked again
  // in it: a bank that is down would otherwise hold the tick past its interval.
  const down = new Set<string>();

  for (const attempt of attempts) {
    const provider = providers.get(attempt.providerKey)!;
    const age = now.getTime() - attempt.createdAt.getTime();
    const ends = Math.max(windowMs, provider.recheckWindowMs ?? 0);
    const last = age >= ends;
    if (down.has(provider.key) && !last) {
      report.skipped += 1;
      continue;
    }
    if (!last && age >= windowMs && !(await dueAtItsPace(provider, attempt))) {
      report.skipped += 1;
      continue;
    }
    try {
      const answer = await ask(provider, attempt);
      if (answer.kind === "unreachable") down.add(provider.key);
      if (answer.kind !== "nothing") report.asked += 1;
      const result = await act(provider, attempt, answer, last);
      report[result] += 1;
      log(attempt, provider.key, answer, result);
    } catch (error) {
      // One attempt's fault is that attempt's: the others are still asked.
      report.skipped += 1;
      logger.error(
        { err: error, transactionId: attempt.id, provider: provider.key },
        "payment recheck: could not settle an attempt",
      );
    }
  }
  if (attempts.length > 0) logger.info({ ...report }, "payment recheck: done");
  return report;
}

async function ask(provider: PaymentProvider, attempt: PaymentTransaction): Promise<Answer> {
  try {
    const outcome = await provider.recheck!(attempt);
    return outcome ? { kind: "outcome", outcome } : { kind: "nothing" };
  } catch (error) {
    // A transport failure, or an answer the gateway left open: not "not paid".
    logger.warn(
      { err: error, transactionId: attempt.id, provider: provider.key },
      "payment recheck: the gateway did not answer",
    );
    return { kind: "unreachable" };
  }
}

async function act(
  provider: PaymentProvider,
  attempt: PaymentTransaction,
  answer: Answer,
  last: boolean,
): Promise<"confirmed" | "failed" | "waiting" | "skipped"> {
  const source = `payment-recheck:${provider.key}`;
  if (answer.kind === "outcome") {
    const { outcome } = answer;
    if (outcome.kind === "confirmed") {
      const settled = await settleGatewayOutcome(provider.key, outcome, source);
      return settled.status === "confirmed" ? "confirmed" : "failed";
    }
    if (outcome.kind === "failed" && outcome.reason === "amount_mismatch") {
      await settleGatewayOutcome(provider.key, outcome, source);
      return "failed";
    }
  }
  if (!last) return answer.kind === "nothing" ? "skipped" : "waiting";

  // The window has ended without a payment.
  // A gateway that says the payer is still at the bank has not said "not paid".
  const unresolved =
    answer.kind === "unreachable" ||
    (answer.kind === "outcome" && answer.outcome.kind === "pending");
  const reason = unresolved ? RECHECK_REASON.unresolved : RECHECK_REASON.windowEnded;
  const { transaction, changed } = await settle(attempt.id, "FAILED", { source, reason });
  if (
    changed &&
    unresolved &&
    (await flagPaymentTransaction(attempt.id, RECHECK_UNRESOLVED_FLAG))
  ) {
    const marked = (await findPaymentTransactionById(attempt.id)) ?? transaction;
    await notifyOpsOfReview(marked, { flag: RECHECK_UNRESOLVED_FLAG, reason, source });
  }
  return changed ? "failed" : "skipped";
}

/**
 * The desk confirms a payment, and for an attempt this job closed with no
 * answer, asks the gateway once more.
 *
 * 🔒 The operator's word does not confirm it (#338): what they saw in the
 * gateway's panel may be another payment, and an order would be paid with no
 * money behind it. Confirming means "ask again now", and the gateway's own
 * answer settles it by the return's rule, the amount compared. Paid: confirmed.
 * Not paid: the mark comes off, since that WAS the answer, and the attempt
 * stays failed. Still silent: nothing changes, 502.
 *
 * Every other payment is confirmed as it was.
 */
export async function confirmOrAskAgain(
  id: string,
  reviewer: DeskReviewer,
): Promise<DeskSettlement> {
  const attempt = await unresolvedAtTheDesk(id, reviewer);
  if (!attempt) return confirmAtTheDesk(id, reviewer);
  const provider = listPaymentProviders().find(({ key }) => key === attempt.providerKey);
  if (!provider?.recheck) throw new ConflictError({ messageKey: "payment.not_confirmable" });

  // Asked as the open attempt it was: a gateway is not asked about a closed one.
  const answer = await ask(provider, { ...attempt, status: "PENDING" });
  // Nothing to ask with (the payer never came back, and this gateway finds no
  // payment by our reference): only a person can look it up.
  if (answer.kind === "nothing") {
    throw new ConflictError({ messageKey: "payment.not_confirmable" });
  }
  if (answer.kind === "outcome" && answer.outcome.kind === "confirmed") {
    const source = `payment-recheck:${provider.key}`;
    const settled = await settleGatewayOutcome(provider.key, answer.outcome, source);
    const transaction = settled.transaction ?? attempt;
    if (transaction.status === "CONFIRMED") return { transaction, changed: true };
    throw new ConflictError({ messageKey: "payment.gateway_not_confirmed" });
  }
  if (answer.kind === "unreachable" || answer.outcome.kind === "pending") {
    throw new BadGatewayError(undefined, { messageKey: "payment_gateway.gateway_unavailable" });
  }
  if (answer.outcome.kind === "failed" && answer.outcome.reason === "amount_mismatch") {
    await settleGatewayOutcome(provider.key, answer.outcome, `payment-recheck:${provider.key}`);
  } else {
    await clearPaymentTransactionFlag(id, RECHECK_UNRESOLVED_FLAG);
  }
  throw new ConflictError({ messageKey: "payment.gateway_not_confirmed" });
}

/**
 * Whether a provider with a pace of its own is due for this attempt (Asan
 * Pardakht: hourly once past the instance's window). One key per attempt,
 * set when it is asked and living as long as the pace.
 */
async function dueAtItsPace(provider: PaymentProvider, attempt: PaymentTransaction) {
  if (!provider.recheckEveryMs) return true;
  const taken = await connection().set(
    `payments:recheck:${attempt.id}`,
    "1",
    "PX",
    provider.recheckEveryMs,
    "NX",
  );
  return taken === "OK";
}

let client: Redis | undefined;
function connection(): Redis {
  client ??= createRedisConnection();
  return client;
}

function log(
  attempt: PaymentTransaction,
  provider: string,
  answer: Answer,
  result: "confirmed" | "failed" | "waiting" | "skipped",
): void {
  const answered =
    answer.kind === "outcome"
      ? answer.outcome.kind === "failed"
        ? `failed:${answer.outcome.reason}`
        : answer.outcome.kind
      : answer.kind;
  logger.info(
    { transactionId: attempt.id, provider, answered, result },
    "payment recheck: an attempt",
  );
}
