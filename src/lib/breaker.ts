/**
 * The circuit-breaker state machine (M41 T41.2c, shared with M61 T61.3).
 *
 * Extracted from `notifications/channel-health.service.ts` when automation
 * providers (#460) needed the same behaviour — the issue's own words are
 * _"same problem, same solution, and it should reuse rather than parallel
 * it"_. The DECISIONS live here, pure and storage-free; each domain keeps its
 * own health row (`NotificationChannelHealth`, `AutomationProviderHealth`)
 * because the rows point at different things, and a polymorphic health table
 * would couple two domains for the sake of a foreign key.
 *
 * Both consumers are asserted BY NAME in `test/unit/breaker-reuse.test.ts` —
 * a second implementation that is arithmetically right today passes every
 * behavioural test there is, so the guard is structural (lane contract §4c).
 *
 * The design, unchanged from M41:
 *
 *  1. Only an OUTAGE-classified failure counts toward opening. A terminal
 *     failure says something about the MESSAGE (or the request); counting it
 *     would let a batch of bad inputs take a healthy provider offline.
 *  2. Recovery is by PROBE, not by a timer alone: past the cooldown,
 *     {@link breakerAllowsAttempt} returns true so the next call is the probe,
 *     and it is that call succeeding which closes the breaker.
 *  3. The open decision reports the TRANSITION (`opened`), so a caller can
 *     alert exactly once rather than once per call that discovers the outage.
 */

export type BreakerStatus = "closed" | "open" | "probing";

/** The columns any breaker row must carry for these decisions. */
export interface BreakerCounters {
  consecutiveOutages: number;
  cooldownUntil: Date | null;
}

/**
 * What state is this breaker in?
 *
 * "probing" is the honest name for the stretch between the cooldown lapsing
 * and a call proving the provider is back — reporting it as closed would claim
 * a recovery nobody has observed.
 */
export function breakerStatus(cooldownUntil: Date | null, now = new Date()): BreakerStatus {
  if (cooldownUntil === null) return "closed";
  return cooldownUntil > now ? "open" : "probing";
}

/**
 * May this subject be attempted right now?
 *
 * False only while OPEN. Past the cooldown it returns true so the next call
 * becomes the probe — the recovery mechanism, not a leak in the guard.
 */
export function breakerAllowsAttempt(cooldownUntil: Date | null, now = new Date()): boolean {
  return cooldownUntil === null || cooldownUntil <= now;
}

export interface BreakerFailureInput {
  current: BreakerCounters | null;
  /** Was this failure OUTAGE-classified? Anything else resets the streak. */
  isOutage: boolean;
  /** Consecutive outages that open the breaker. */
  threshold: number;
  cooldownSeconds: number;
  now: Date;
}

export interface BreakerFailureDecision {
  consecutiveOutages: number;
  /** True exactly on the closed→open TRANSITION — alert on this, once. */
  opened: boolean;
  /** Set when `opened`; callers persist them alongside their own counters. */
  openedAt: Date | null;
  cooldownUntil: Date | null;
}

/** One failure arrived: the next counter value, and whether the breaker opens. */
export function breakerOnFailure(input: BreakerFailureInput): BreakerFailureDecision {
  const consecutiveOutages = input.isOutage ? (input.current?.consecutiveOutages ?? 0) + 1 : 0;
  const wasOpen =
    (input.current?.cooldownUntil ?? null) !== null && input.current!.cooldownUntil! > input.now;
  const opened = input.isOutage && consecutiveOutages >= input.threshold && !wasOpen;
  return {
    consecutiveOutages,
    opened,
    openedAt: opened ? input.now : null,
    cooldownUntil: opened ? new Date(input.now.getTime() + input.cooldownSeconds * 1000) : null,
  };
}
