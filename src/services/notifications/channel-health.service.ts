import { logger } from "../../lib/logger.js";
import {
  bumpChannelSuccess,
  findChannelHealth,
  receiptCountsForChannel,
  upsertChannelHealth,
} from "../../repositories/notifications/notification.repository.js";
import { classifyProviderFailure, failureReasonMessageKey } from "./providers/failure-reason.js";
import { findProvider } from "./providers/registry.js";
import { OUTAGE_FAILURE_CLASSES, type ChannelFailureClass } from "./providers/types.js";
import { getNotificationLimits } from "./limits.js";
import {
  breakerAllowsAttempt,
  breakerOnFailure,
  breakerStatus,
  type BreakerStatus,
} from "../../lib/breaker.js";
import { notify } from "./notify.js";

/**
 * The circuit breaker, and what a channel's health means (M41 T41.2c, D41.4).
 *
 * A provider that cannot be reached is a channel-health FACT, never a lost
 * notification. Two rules follow from that and they are the whole design:
 *
 *  1. An open circuit makes the traversal skip that channel and try the next
 *     one in the route. It does not drop the message.
 *  2. Only an OUTAGE opens it. A terminal failure says something about the
 *     message — a rejected recipient, content the gateway refuses — and
 *     counting those would let a batch of invalid addresses take a healthy
 *     provider offline, which is the subtle failure this rule exists to stop.
 *
 * Recovery is by PROBE, not by a timer alone: past the cooldown the breaker
 * lets one message through, and it is that message getting delivered which
 * closes it. A timer that reopens the gates on a provider still refusing sends
 * the whole backlog at it.
 */

export type { BreakerStatus } from "../../lib/breaker.js";

export interface BreakerState {
  status: BreakerStatus;
  consecutiveOutages: number;
  openedAt: Date | null;
  cooldownUntil: Date | null;
  lastSuccessAt: Date | null;
  lastFailureAt: Date | null;
  lastError: string | null;
  successCount: number;
  failureCount: number;
  /** Successes as a share of attempts in the current window, 0–1. */
  successRate: number;
}

type HealthRow = {
  consecutiveOutages: number;
  openedAt: Date | null;
  cooldownUntil: Date | null;
  lastSuccessAt: Date | null;
  lastFailureAt: Date | null;
  lastError: string | null;
  successCount: number;
  failureCount: number;
};

const REASON_KEY = /^notification\.provider_failed_(auth|connection|timeout|refused|unknown)$/;

/**
 * What a health row says went wrong, as a message key and never the transport's
 * own words (F-544): those can carry a host, an account or a key back. A row
 * written before this held raw text, so it is classified when it is read too.
 */
export function failureReasonOf(raw: string | null): string | null {
  if (raw === null || raw === "") return null;
  return REASON_KEY.test(raw) ? raw : failureReasonMessageKey(classifyProviderFailure(raw));
}

/** The operator-facing view of a health row (null = never used, so healthy). */
export function breakerStateOf(row: HealthRow | null | undefined, now = new Date()): BreakerState {
  if (!row) {
    return {
      status: "closed",
      consecutiveOutages: 0,
      openedAt: null,
      cooldownUntil: null,
      lastSuccessAt: null,
      lastFailureAt: null,
      lastError: null,
      successCount: 0,
      failureCount: 0,
      successRate: 1,
    };
  }
  const attempts = row.successCount + row.failureCount;
  return {
    // "probing" is the honest name for the state between the cooldown lapsing
    // and a send proving the provider is back — the shared machine names it
    // (`lib/breaker.ts`, M61 T61.3 extraction).
    status: breakerStatus(row.cooldownUntil, now),
    consecutiveOutages: row.consecutiveOutages,
    openedAt: row.openedAt,
    cooldownUntil: row.cooldownUntil,
    lastSuccessAt: row.lastSuccessAt,
    lastFailureAt: row.lastFailureAt,
    lastError: failureReasonOf(row.lastError),
    successCount: row.successCount,
    failureCount: row.failureCount,
    successRate: attempts === 0 ? 1 : row.successCount / attempts,
  };
}

/**
 * May this channel be attempted right now?
 *
 * False only while the breaker is OPEN. Past the cooldown it returns true so
 * the next message becomes the probe — which is the recovery mechanism, not a
 * leak in the guard.
 */
export async function channelIsAvailable(channelId: string, now = new Date()): Promise<boolean> {
  const row = await findChannelHealth(channelId);
  return breakerAllowsAttempt(row?.cooldownUntil ?? null, now);
}

/**
 * How much of what this channel ACCEPTED actually arrived (M51 T51.4a, #342 AC7).
 *
 * Deliberately not folded into the breaker. The breaker is about whether a
 * provider can be reached right now, and it decides whether to send; this is
 * about whether the messages it accepted reached anybody, and it decides what
 * an operator is told. Feeding receipts into the breaker would take a channel
 * out of service hours after the fact, on evidence that arrives asynchronously
 * — a provider whose gateway is up and whose numbers are dead is not a provider
 * to stop using, it is a fact to show somebody.
 *
 * `deliveryRate` is **null** when the provider does not report, and that null is
 * the feature (#342 AC3, AC5): "no receipt expected" and "not delivered" were
 * the same row before this milestone, and a supported-nothing channel must
 * never read as sick.
 */
export interface DeliveryHealth {
  /** Does the provider report at all? Everything below hangs off this. */
  reports: boolean;
  accepted: number;
  delivered: number;
  undelivered: number;
  /** Reported providers only: accepted, waiting, not yet resolved either way. */
  pending: number;
  /** Delivered as a share of RESOLVED receipts, or null when none are expected. */
  deliveryRate: number | null;
  /**
   * `unreported` — nothing is expected, and that is healthy.
   * `unknown` — receipts are expected and none has resolved yet.
   * `healthy` / `degraded` — the provider has told us, and this is what it said.
   */
  state: "unreported" | "unknown" | "healthy" | "degraded";
}

/**
 * Below this share of resolved receipts a channel reads `degraded`.
 *
 * 0.8 rather than "any undelivered at all": a handful of dead numbers in a
 * thousand is normal traffic, and an indicator that goes red on normal traffic
 * is an indicator operators stop reading. The case #342 AC7 names — accepted
 * and never delivered — is 0, which is nowhere near this line.
 */
export const DELIVERY_HEALTH_FLOOR = 0.8;

/** The window delivery health is computed over. A day, like the ops widgets. */
export const DELIVERY_HEALTH_WINDOW_MS = 24 * 60 * 60 * 1000;

export async function deliveryHealthFor(
  channelId: string,
  channelType: string,
  now = new Date(),
): Promise<DeliveryHealth> {
  const provider = findProvider(channelType);
  // By callback or by being asked: either way it reports.
  const reports = provider !== undefined && provider.receipts !== "none";

  const counts = await receiptCountsForChannel(
    channelId,
    new Date(now.getTime() - DELIVERY_HEALTH_WINDOW_MS),
  );
  const delivered = counts.delivered ?? 0;
  const undelivered = counts.undelivered ?? 0;
  const pending = counts.pending ?? 0;
  // `unknown` was accepted and never resolved either way: in the total, and in
  // neither side of the rate.
  const accepted =
    delivered + undelivered + pending + (counts.not_supported ?? 0) + (counts.unknown ?? 0);

  if (!reports) {
    return {
      reports: false,
      accepted,
      delivered: 0,
      undelivered: 0,
      pending: 0,
      deliveryRate: null,
      state: "unreported",
    };
  }

  const resolved = delivered + undelivered;
  return {
    reports: true,
    accepted,
    delivered,
    undelivered,
    pending,
    deliveryRate: resolved === 0 ? null : delivered / resolved,
    state:
      resolved === 0
        ? "unknown"
        : delivered / resolved < DELIVERY_HEALTH_FLOOR
          ? "degraded"
          : "healthy",
  };
}

/** A send got through: reset the outage count and close the breaker. */
export async function recordChannelSuccess(channelId: string): Promise<void> {
  try {
    await bumpChannelSuccess(channelId);
  } catch (err) {
    logger.error({ err, channelId }, "channel health success write failed");
  }
}

/**
 * A send failed. Only an outage moves the breaker.
 *
 * Returns whether the breaker OPENED on this failure, so the caller can fire
 * the ops alert exactly once rather than once per message.
 */
export async function recordChannelFailure(
  channelId: string,
  channelName: string,
  failureClass: ChannelFailureClass,
  error: string,
  now = new Date(),
): Promise<{ opened: boolean }> {
  try {
    const limits = await getNotificationLimits();
    const row = await findChannelHealth(channelId);
    const decision = breakerOnFailure({
      current: row ?? null,
      isOutage: OUTAGE_FAILURE_CLASSES.has(failureClass),
      threshold: limits.breakerThreshold,
      cooldownSeconds: limits.breakerCooldownSeconds,
      now,
    });

    await upsertChannelHealth(channelId, {
      consecutiveOutages: decision.consecutiveOutages,
      failureCount: (row?.failureCount ?? 0) + 1,
      lastFailureAt: now,
      // The reason, not the transport's text (F-544): what is stored is what is served.
      lastError: failureReasonOf(error),
      ...(decision.opened
        ? { openedAt: decision.openedAt!, cooldownUntil: decision.cooldownUntil! }
        : {}),
    });

    if (decision.opened) {
      // Once, not per message: the point is to be told a provider is down, not
      // to be told by every message that discovers it.
      await notify(
        "notification.channel_down",
        { channelName, failureClass, reason: error.slice(0, 200) },
        {
          dedupeKey: `channel-down:${channelId}:${row?.openedAt?.toISOString() ?? now.toISOString()}`,
        },
      );
    }
    return { opened: decision.opened };
  } catch (err) {
    logger.error({ err, channelId }, "channel health failure write failed");
    return { opened: false };
  }
}
