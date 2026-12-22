import { prisma } from "../../database/prisma.js";
import { logger } from "../../lib/logger.js";
import { findChannelById } from "../../repositories/notifications/notification.repository.js";
import { findProvider } from "./providers/registry.js";
import type { PolledReceipt, ReceiptPollTarget } from "./providers/types.js";
import { recordReceipt } from "./receipts.service.js";

/**
 * Asking a gateway that reports delivery only when asked (M80 T80.17).
 *
 * A `webhook` provider calls back and `receipts.service.ts` reads the call. A
 * `poll` provider says nothing until it is asked, so without this every message
 * it sends ends at "accepted". The answer goes through the same door as a
 * callback (`recordReceipt`): one place deduplicates, persists and applies.
 *
 * ## What bounds it
 *
 * - **A schedule that backs off.** Asked first half a minute after the send,
 *   then at doubling intervals up to an hour. A code sent as a pattern is
 *   delivered in seconds and an ordinary text in minutes; both are caught early
 *   and neither is asked about every tick for a day.
 * - **A horizon.** After a day with no final answer the receipt is `unknown`,
 *   whether it was asked for or the gateway was to call back (F-549).
 *   Not `undelivered`: the gateway never said so, and nothing is retried on
 *   silence, because a second code to a handset that received the first is the
 *   worse mistake.
 * - **The provider's own rate.** At most `receiptPoll.messagesPerRun` messages
 *   are asked about per channel per run; the rest are still due on the next.
 *
 * ## What it never does
 *
 * It does not touch a channel's breaker. `undelivered` says a handset was off
 * or a number is blacklisted, which is a fact about the recipient; a poll that
 * fails says the report cannot be read, while the send path may be working. A
 * failed poll changes nothing and the next run asks again.
 */

/** A final answer is not expected sooner, and asking costs a request. */
export const RECEIPT_POLL_FIRST_DELAY_MS = 30_000;
/** No message is asked about less often than this while it is pending. */
export const RECEIPT_POLL_MAX_DELAY_MS = 60 * 60 * 1000;
/** After this long without a final answer the receipt is recorded as unknown. */
export const RECEIPT_POLL_HORIZON_MS = 24 * 60 * 60 * 1000;
/** Rows read per run, over every channel. A backlog drains over several runs. */
export const RECEIPT_POLL_RUN_CAP = 500;

/** How long to wait before the next question, having asked `checks` times in vain. */
export function receiptPollDelayMs(checks: number): number {
  const doubled = RECEIPT_POLL_FIRST_DELAY_MS * 2 ** Math.max(0, Math.min(checks, 20));
  return Math.min(doubled, RECEIPT_POLL_MAX_DELAY_MS);
}

/** When a message just accepted is first asked about. */
export function firstReceiptCheckAt(now = new Date()): Date {
  return new Date(now.getTime() + receiptPollDelayMs(0));
}

export interface ReceiptPollReport {
  /** Messages a gateway was asked about. */
  asked: number;
  /** Of those, the ones it gave a final answer for. */
  resolved: number;
  /** Recorded as unknown: past the horizon, or impossible to ask about. */
  unknown: number;
  /** Channels whose gateway could not be asked this run. */
  failedChannels: number;
}

interface DueAttempt {
  id: string;
  channelId: string | null;
  providerMessageId: string | null;
  receiptChecks: number;
  createdAt: Date;
}

/**
 * A receipt the gateway is to SEND has the same horizon (F-549).
 *
 * Such an attempt has no next check (nobody asks), so only one that was asked
 * for ever became `unknown`; a callback that never came left `pending` for
 * ever and the delivery figures waiting on it. Past the horizon, with no final
 * answer, it is `unknown` too, and guarded on `pending` so an answer that
 * landed meanwhile wins.
 */
async function ageWebhookReceipts(now: Date): Promise<number> {
  const { count } = await prisma.notificationAttempt.updateMany({
    where: {
      receiptState: "pending",
      receiptNextCheckAt: null,
      createdAt: { lte: new Date(now.getTime() - RECEIPT_POLL_HORIZON_MS) },
    },
    data: { receiptState: "unknown", receiptAt: now },
  });
  return count;
}

export async function pollPendingReceipts(now = new Date()): Promise<ReceiptPollReport> {
  const report: ReceiptPollReport = { asked: 0, resolved: 0, unknown: 0, failedChannels: 0 };
  report.unknown += await ageWebhookReceipts(now);
  const due: DueAttempt[] = await prisma.notificationAttempt.findMany({
    where: { receiptState: "pending", receiptNextCheckAt: { lte: now } },
    orderBy: { receiptNextCheckAt: "asc" },
    take: RECEIPT_POLL_RUN_CAP,
    select: {
      id: true,
      channelId: true,
      providerMessageId: true,
      receiptChecks: true,
      createdAt: true,
    },
  });
  if (due.length === 0) return report;

  const byChannel = new Map<string | null, DueAttempt[]>();
  for (const attempt of due) {
    const key = attempt.providerMessageId ? attempt.channelId : null;
    byChannel.set(key, [...(byChannel.get(key) ?? []), attempt]);
  }

  for (const [channelId, attempts] of byChannel) {
    const channel = channelId ? await findChannelById(channelId) : null;
    const provider = channel ? findProvider(channel.type) : undefined;
    if (!channel || provider?.receipts !== "poll" || !provider.fetchReceipts) {
      // The channel is gone, or its provider no longer answers a poll: there is
      // nobody to ask, today or at the horizon.
      report.unknown += await markUnknown(attempts, now);
      continue;
    }

    const batch = attempts.slice(0, provider.receiptPoll?.messagesPerRun ?? 1);
    const targets: ReceiptPollTarget[] = batch.map((attempt) => ({
      attemptId: attempt.id,
      providerMessageId: attempt.providerMessageId!,
    }));

    let answers: PolledReceipt[];
    try {
      answers = await provider.fetchReceipts(channel.config, targets);
    } catch (err) {
      // The vendor's words stay out of the log for the reason they stay out of
      // an attempt's `error`: a failure string can carry a key back.
      logger.warn(
        { channelId: channel.id, channelType: channel.type, failure: errorName(err) },
        "delivery receipts could not be asked for; the next run asks again",
      );
      report.failedChannels++;
      report.unknown += await markUnknown(pastHorizon(batch, now), now);
      continue;
    }
    report.asked += batch.length;

    const asked = new Set(batch.map((attempt) => attempt.id));
    const answered = new Set<string>();
    for (const answer of answers) {
      // A provider answers for what it was asked about and nothing else.
      if (!asked.has(answer.attemptId) || answered.has(answer.attemptId)) continue;
      await recordReceipt(channel.type, answer, now);
      await prisma.notificationAttempt.update({
        where: { id: answer.attemptId },
        data: {
          receiptNextCheckAt: null,
          ...(answer.actual
            ? {
                units: answer.actual.units,
                unitKind: answer.actual.unitKind,
                costMinor: answer.actual.costMinor,
              }
            : {}),
        },
      });
      answered.add(answer.attemptId);
    }
    report.resolved += answered.size;

    const waiting = batch.filter((attempt) => !answered.has(attempt.id));
    const expired = pastHorizon(waiting, now);
    report.unknown += await markUnknown(expired, now);
    const expiredIds = new Set(expired.map((attempt) => attempt.id));
    for (const attempt of waiting) {
      if (expiredIds.has(attempt.id)) continue;
      const checks = attempt.receiptChecks + 1;
      await prisma.notificationAttempt.update({
        where: { id: attempt.id },
        data: {
          receiptChecks: checks,
          receiptNextCheckAt: new Date(now.getTime() + receiptPollDelayMs(checks)),
        },
      });
    }
  }

  return report;
}

function pastHorizon(attempts: readonly DueAttempt[], now: Date): DueAttempt[] {
  const horizon = now.getTime() - RECEIPT_POLL_HORIZON_MS;
  return attempts.filter((attempt) => attempt.createdAt.getTime() <= horizon);
}

/** Terminal, and still guarded on `pending`: an answer that landed meanwhile wins. */
async function markUnknown(attempts: readonly DueAttempt[], now: Date): Promise<number> {
  if (attempts.length === 0) return 0;
  const { count } = await prisma.notificationAttempt.updateMany({
    where: { id: { in: attempts.map((attempt) => attempt.id) }, receiptState: "pending" },
    data: { receiptState: "unknown", receiptAt: now, receiptNextCheckAt: null },
  });
  return count;
}

function errorName(err: unknown): string {
  return err instanceof Error ? err.name : "unknown";
}
