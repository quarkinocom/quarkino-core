/**
 * Time-bounded grants (#150, M34).
 *
 * A role assignment or a membership may carry an end date, for a contractor or
 * for somebody covering a colleague. Two mechanisms, and the owner chose both
 * (2026-08-26):
 *
 * **A read-time check**, which is the one that makes the feature safe. Every
 * read that resolves authority filters on the date, so an expired grant stops
 * applying at the instant it expires — not when a job next runs, and not at all
 * if that job is broken, paused, or has never been deployed. A feature whose
 * security depends on a cron running on time is a feature with an open window.
 *
 * **A scheduled sweep**, which removes the rows. That is a tidy-up and an audit
 * trail: the panel stops showing dead grants, and the log records that the grant
 * ended rather than leaving a row that quietly means nothing. Because the read
 * check already holds, a sweep that fails costs housekeeping, not access.
 *
 * ## Half-open, like every other window in this codebase
 *
 * A grant expiring exactly now is DEAD: `expiresAt` is the first instant it no
 * longer applies. Same convention as the date ranges in #544, so adjacent grants
 * tile instead of overlapping by one instant.
 */

/**
 * The Prisma filter for "this grant still applies".
 *
 * Every read that resolves authority spreads this in. It is a function of `now`
 * rather than a constant so a test can ask the question at a chosen instant, and
 * so a long-lived process cannot capture a `new Date()` at import time and go on
 * answering with it.
 */
export function liveGrantFilter(now: Date = new Date()) {
  return { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
}

/**
 * The filter for a grant with no end date at all.
 *
 * Used where a BOUNDED grant must not count: the lock-out floor. An instance
 * whose only `instance:manage` holder holds it until Friday is an instance that
 * locks itself out on Friday, and a floor check that counted them would say the
 * change was safe. See `countFloorHolders`.
 */
export const UNBOUNDED_GRANT = { expiresAt: null } as const;

/** Has this grant's date passed? Null — no end date — is never expired. */
export function isExpired(expiresAt: Date | null | undefined, now: Date = new Date()): boolean {
  return expiresAt != null && expiresAt.getTime() <= now.getTime();
}

/**
 * The soonest end date among a set of grants, or null when none of them ends.
 *
 * This is what the capability cache needs: an entry must not outlive the
 * earliest grant that produced it, or an expired grant survives in a warm key —
 * the exact failure T33.1b built `effectiveTtlSeconds` for, a milestone before
 * anything could set a date.
 */
export function soonestExpiry(dates: readonly (Date | null | undefined)[]): Date | null {
  let soonest: Date | null = null;
  for (const date of dates) {
    if (!date) continue;
    if (!soonest || date.getTime() < soonest.getTime()) soonest = date;
  }
  return soonest;
}
