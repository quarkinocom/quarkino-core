/**
 * Centralized tunable values for the OTP login flow. Keeping these in one
 * place instead of scattered magic numbers makes it obvious what to change
 * if product/security requirements shift later.
 */
export const OTP_CODE_LENGTH = 6;
export const OTP_EXPIRY_MINUTES = 10;

/** Wrong-code guesses allowed against a single OtpToken before it's locked. */
export const OTP_MAX_VERIFY_ATTEMPTS = 5;

/**
 * Email-side request throttle, enforced in the repository layer (independent
 * from the IP-based @fastify/rate-limit check on the route). This protects a
 * specific victim's inbox from being spammed with codes even by an attacker
 * rotating across many IP addresses.
 */
export const OTP_REQUEST_WINDOW_MINUTES = 10;
export const OTP_REQUEST_MAX_PER_WINDOW = 3;

/**
 * How long a newsletter double-opt-in confirmation link stays valid. Set long
 * (7 days) on purpose: unlike a login code this isn't security-sensitive or
 * urgent, so a generous window avoids losing subscribers who don't click right
 * away.
 */
export const NEWSLETTER_CONFIRM_TTL_HOURS = 24 * 7;

/**
 * How long an admin-issued email-verification link stays valid. Longer than an
 * OTP (not urgent) but shorter than the newsletter opt-in — a fixed customer
 * email should be confirmed reasonably promptly.
 */
export const EMAIL_VERIFICATION_TTL_HOURS = 48;

/**
 * How long a REQUESTED email change stays open (M34 T34.6b).
 *
 * Deliberately shorter than the verification link above, because it is not the
 * same kind of window. A verification link only confirms an address the account
 * already claims; this one, if it were followed by somebody who should not
 * have it, MOVES the recovery channel. The window is therefore also the window
 * in which an unauthorised change can complete — and the notice sent to the
 * current address has to still be actionable inside it.
 */
export const PENDING_EMAIL_CHANGE_TTL_HOURS = 24;

/**
 * How long a REQUESTED phone change stays open (#1086).
 *
 * Minutes, not the twenty-four hours the email change gets, and the unit is the
 * difference between a link and a code. The email change is confirmed by a
 * 32-byte token that arrives in a mailbox and is read whenever the person next
 * opens it; the window can be long because the secret is not guessable and the
 * channel is not synchronous.
 *
 * This one is SIX DIGITS. A million possibilities is a number an attacker can
 * walk, so the window is part of the secret: the shorter it is, the fewer
 * guesses fit inside it. Fifteen minutes is the same order as
 * `OTP_EXPIRY_MINUTES` and for the same reason — long enough for an SMS to
 * arrive on a bad network and be typed back, short enough that a code left on a
 * lock screen has already expired.
 */
export const PENDING_PHONE_CHANGE_MINUTES = 15;

/**
 * How long an admin's password-reset link is good for (#803).
 *
 * Thirty minutes, not the twenty-four hours above. That link does not confirm
 * something the account already claims — following it REPLACES the credential,
 * with no other proof asked for. The window is the whole of the exposure: a
 * mailbox read at any point inside it is the account. Thirty minutes is enough
 * to read a mail and choose a password, and short enough that a forwarded or
 * archived message is worthless by the time anybody finds it.
 */
export const ADMIN_PASSWORD_RESET_TTL_MINUTES = 30;

/**
 * The per-ADDRESS floor between two reset mails (#803 AC3).
 *
 * The route's own ceiling is keyed by IP, which is the only honest key for an
 * unauthenticated caller — and useless against somebody rotating addresses to
 * bury an admin's mailbox, or to make a real reset mail indistinguishable from
 * the nineteen around it. This one is keyed by the account.
 *
 * It is enforced SILENTLY: a request inside the cooldown gets exactly the
 * response every other request gets. A refusal that said "too soon" would answer
 * differently for an address with an account than for one without, which is the
 * oracle AC2 exists to prevent.
 */
export const ADMIN_PASSWORD_RESET_COOLDOWN_MINUTES = 2;

/**
 * How long a built data export stays collectable (#547 T547.3a).
 *
 * A built export is one person's entire account sitting in object storage, and
 * it is the most valuable object this system produces. Long enough that
 * somebody who asked on a Friday can collect it on a Monday; short enough that
 * it is not still there a month later because nobody looked.
 */
export const DATA_EXPORT_TTL_HOURS = 72;

/**
 * How many exports one ACCOUNT may request in a rolling day.
 *
 * Generous for a person exercising a right — nobody legitimately needs a fourth
 * copy of their data in one day — and tight enough that a stolen session cannot
 * be used to scrape an account over and over. Counted per account rather than
 * per address, which is the distinction the app-wide limiter cannot make.
 */
export const DATA_EXPORT_DAILY_LIMIT = 3;

/**
 * How often the expired-export sweep runs (#547 T547.3b).
 *
 * Hourly. The read-time check already stops a lapsed export looking
 * collectable, so this is about the FILE — and an hour is a short enough tail
 * on a window measured in days.
 */
export const DATA_EXPORT_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * How often the expired-export sweep runs (M42 T42.1f).
 *
 * Hourly rather than daily, and the reason is what the sweep deletes. A
 * generated export is a copy of personal data with a seven-day life; running
 * once a day means a file can outlive its expiry by up to twenty-four hours,
 * which is a day of exposure nobody chose. Hourly costs one indexed query an
 * hour and makes the window an hour.
 */
export const TRANSFER_FILE_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
/** M62a T62.5 — daily: render retention is measured in days, so an hourly walk buys nothing. */
export const INVOICE_RENDER_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * How often the reservation-release worker sweeps for expired holds. Holds carry
 * their own `expiresAt`, so a piece is released at most this long after its
 * hold lapses — a few minutes' latency is fine for a 48h hold.
 */
export const RESERVATION_RELEASE_INTERVAL_MS = 5 * 60 * 1000;

/**
 * How often the subscription lifecycle sweep runs (M48 T48.3b).
 *
 * HOURLY, which is far slower than the other sweeps here and deliberately so.
 * A membership boundary is a DATE, and `entitlement.service.ts` already stops
 * at that date rather than waiting for the row to move — so being an hour late
 * to record a transition costs nothing an access decision depends on. What the
 * sweep does is tidy the row and send the notice; it is not what enforces
 * access, which is what lets it be cheap.
 */
export const SUBSCRIPTION_LIFECYCLE_INTERVAL_MS = 60 * 60 * 1000;

/**
 * How often the order-close sweep runs (M50 T50.5b, #278) — once a day.
 *
 * The window it enforces is measured in DAYS, so a faster cadence would buy
 * nothing: an order becomes closable at some point during a day and is closed
 * within it. Being a few hours late to freeze a period costs nothing, and the
 * sweep is the only thing in this list whose action is hard to undo — a close
 * needs a capability and a written reason to reverse — which is a second reason
 * not to run it eagerly.
 */
export const ORDER_CLOSE_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * How often the abandoned-upload sweep runs (M60 T60.5).
 *
 * Hourly, where the order-close sweep is daily, and the difference is what the
 * window is measured in: a grant expires in fifteen minutes and its grace period
 * is hours, so a daily pass would leave a day of unwanted objects paid for. The
 * run is cheap — a bounded query over an indexed `(status, expires_at)` — and
 * finds nothing on most passes.
 */
export const UPLOAD_GRANT_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
/** #158 G: the opt-in orphan purge, once a day; it does nothing while it is off. */
export const ORPHAN_PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** #178 — the write journal's reconciliation: hourly, the grace a write has to be named. */
export const STORAGE_RECONCILE_INTERVAL_MS = 60 * 60 * 1000;

/**
 * How often the scans of assets still `PENDING` are queued again, and how old
 * such an asset must be first (F-198).
 *
 * Hourly, like the grant sweep: an asset is only withheld while it waits, so an
 * hour is the longest an upload whose scan was lost stays unservable. Fifteen
 * minutes of age leaves a scan that is merely queued behind others alone; a
 * re-add of one still waiting is a no-op anyway, the job id being the asset's.
 */
export const STALE_SCAN_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
export const STALE_SCAN_MIN_AGE_MS = 15 * 60 * 1000;
/** At most this many scans are queued again in one pass. */
export const STALE_SCAN_SWEEP_BATCH = 500;

/**
 * How often the erasures a retention obligation postponed are carried out (B8).
 *
 * Every six hours. An obligation comes due on a date and the person was told
 * that date, so the run is a matter of hours rather than minutes; a failed run
 * is tried again at the next, and the query is a bounded read over an indexed
 * `executableAt` that finds nothing on almost every pass.
 */
export const DEFERRED_ERASURE_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * How often related content is recomputed (M66 T66.3, #430).
 *
 * Daily. The input is what readers have SAVED, which moves on the scale of
 * days, so an hourly pass would rewrite the same table with the same rows. This
 * is the one cadence in this file where an hour and a week are both defensible;
 * daily is the ordinary answer and the recomputation is cheap enough that
 * nobody has to think about it again.
 */
export const RELATED_ENTRIES_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * How often the price sampler folds today's prices (M55 T55.1b, #556).
 *
 * SIX HOURS rather than daily, and the reason is what the sampler is FOR. A
 * price write folds itself, exactly, so the sampler exists only to catch what no
 * write causes — a campaign starting or ending on its own clock — and to give a
 * quiet catalogue a bar at all. A campaign that runs from nine to five would be
 * invisible to a once-a-day sample taken at midnight, which is the one case the
 * whole second writer exists for.
 *
 * Not faster, because `samples` would then say more about the scheduler than
 * about the shop, and each pass reads every public price.
 */
export const PRICE_SAMPLE_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * How often the catalogue's `best_selling` and `popular` figures are worked out
 * again (#65). HOURLY: over a window of months a sale moves the order little, and
 * a shop that sees its first sale counted within the hour does not wonder. It is
 * the most either sort can be behind, which `docs/journeys/09-catalogue` states.
 */
export const PRODUCT_RANKINGS_INTERVAL_MS = 60 * 60 * 1000;

/**
 * How often the worker tells a shop front's receivers that a campaign started or
 * ended, and what a product's units now offer (#295, D-016). A MINUTE: the most
 * either is behind, and the most often one product is told of, however often its
 * pieces are held and released.
 */
export const CAMPAIGN_EDGES_INTERVAL_MS = 60 * 1000;
export const UNIT_OFFERS_INTERVAL_MS = 60 * 1000;

/**
 * How often the watchlist sweep looks for a price that fell (M55 T55.5, #556).
 *
 * DAILY, and slower than the sampler above on purpose: the comparison it makes
 * is this day's close against the previous bar's close, so running it four
 * times a day would re-read the same pair and tell nobody anything new. The
 * dedupe key would absorb the extra runs silently while the queue paid for
 * them, which is the shape of a cost nobody notices.
 */
export const WATCHLIST_ALERT_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * How often the back-in-stock waitlist is swept (#1278, M38 T38.6a).
 *
 * EVERY MINUTE, the scan's cadence and the fastest in this file after it, for
 * what a waitlist is for: being first to a piece that came back. The piece is
 * on the shelf for every browser from the moment it returns, so the gap
 * between the restock and the email is the waiter's disadvantage, and on a
 * one-of-one shop it decides who gets it. The pass is one indexed read of the
 * units that have both stock for sale and somebody not yet told, and it finds
 * nothing on almost every run.
 */
export const WAITLIST_SWEEP_INTERVAL_MS = 60 * 1000;

// How often the content-schedule sweep runs (M16). ~1 min → up-to-1-min lag on
// a scheduled (un)publish, which is fine for editorial timing.
export const CONTENT_SCHEDULE_INTERVAL_MS = 60 * 1000;
// M20: prune old login-attempt rows once a day (retention is measured in days).
export const SECURITY_RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * M34 #150: sweep grants whose end date has passed, hourly.
 *
 * Hourly rather than by the minute because this is housekeeping: the read paths
 * refuse an expired grant the instant it expires, so the only thing a longer gap
 * delays is the row disappearing from the panel and the log entry saying it
 * ended.
 */
export const GRANT_EXPIRY_INTERVAL_MS = 60 * 60 * 1000;

/**
 * M34 T34.1a: how long an impersonation access token lives.
 *
 * Deliberately shorter than the ordinary access token (15m) and deliberately
 * NOT renewable — an impersonated session carries no refresh token at all, so
 * this is the whole of its lifetime rather than the interval between rotations.
 * Ten minutes is long enough to reproduce a customer's problem and short enough
 * that a forgotten tab stops being an open door.
 */
export const IMPERSONATION_TOKEN_TTL = "10m";

/**
 * How often display exchange rates are refreshed (M29 T29.5). Six hours is
 * comfortably inside a daily-published feed's cadence without hammering it, and
 * the job is a no-op while the instance uses the default `manual` provider.
 */
export const EXCHANGE_RATE_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * How often the worker dispatches the domain event outbox (M76 T76.3): the
 * longest a committed event waits before its deliveries are enqueued. A pass
 * over an empty outbox is one indexed read. Five seconds keeps a reaction
 * within what a person reads as "right after", without a dispatch per write.
 */
export const DOMAIN_EVENT_DISPATCH_INTERVAL_MS = 5 * 1000;

/**
 * How often the outbound webhook sweep (#1246) looks for a delivery that is
 * due and was not tried: one whose send never reached the queue. A minute: a
 * lost send is late by at most this and the sweep's two minutes' grace.
 */
export const WEBHOOK_SWEEP_INTERVAL_MS = 60 * 1000;

/**
 * How often the order workflow's timed transitions are swept (M29 T29.13). A
 * minute is the resolution `autoAfterMinutes` promises, and the sweep costs one
 * indexed query per timed transition — so it stays cheap even when nothing is
 * scheduled.
 */
export const ORDER_AUTO_TRANSITION_INTERVAL_MS = 60 * 1000;

/**
 * How often the commerce ops-alert sweep runs (M29 T29.18): stale display
 * exchange rates and tax rates expiring without a successor. Both alerts are
 * opt-in and deduped per day, so a six-hourly sweep catches a newly-stale rate
 * within a quarter-day while the dedupe keeps it to at most one email a day.
 * A no-op unless an owner has switched the alerts on.
 */
export const COMMERCE_OPS_ALERT_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * How often the reminder scan runs (M41 T41.5a).
 *
 * Five minutes, and the cadence is not the precision: the offsets a reminder
 * fires at are measured in hours, so a scan every five minutes means a reminder
 * lands within five minutes of its offset — which nobody notices — while the
 * claim's unique key means a scan that finds nothing costs one query.
 */
export const NOTIFICATION_REMINDER_INTERVAL_MS = 5 * 60_000;

/**
 * How often commerce's claim ageing sweep runs (M51 T51.8a; its own schedule
 * since M76 T76.2, #1314). The reminder scan's five minutes, the cadence it had
 * while the scan enqueued it on every tick: an SLA threshold is set in hours,
 * and the per-alert unique key makes an overlapping run harmless.
 */
export const CLAIM_SLA_INTERVAL_MS = 5 * 60_000;

/** How often buyers of invoices that have fallen due are told. Terms are whole days, so an hour is soon. */
export const INVOICE_OVERDUE_INTERVAL_MS = 60 * 60 * 1000;

/**
 * How often the wallet gives back holds whose time is up (M80 T80.3). A hold's
 * lifetime is set in minutes (`wallet_hold_max_age_minutes`), so a person waits
 * at most this much longer than that for their money.
 */
export const WALLET_HOLD_SWEEP_INTERVAL_MS = 5 * 60_000;

/**
 * How often every wallet's balance is compared with its ledger (M80 T80.3).
 * Daily: the comparison reads every entry, and a mismatch is a fault to be
 * investigated, not an event to be reacted to in minutes. A write to such a
 * wallet is refused in the meantime whatever this cadence is.
 */
export const WALLET_RECONCILIATION_INTERVAL_MS = 24 * 60 * 60_000;

/**
 * How often recent top-ups bought at a store are asked about again (M80
 * T80.13). A refund is the store's decision and takes it days; a day's delay
 * in taking a credit back is nothing beside that, and a store counts requests.
 */
export const WALLET_TOP_UP_REFUND_RECHECK_INTERVAL_MS = 24 * 60 * 60_000;

/**
 * M44: how often the content-engagement sweep runs.
 *
 * Fifteen minutes, and the cadence is deliberately loose. Nothing it does is
 * time-critical to the minute — the daily fold only ever works on days that
 * have already closed, the salt rotates on a scale of weeks, and a pin that
 * lapses a quarter of an hour late is a pin nobody was watching. What the
 * cadence DOES buy is that a backlog is worked off steadily rather than in one
 * long run after an outage.
 */
export const CONTENT_ENGAGEMENT_INTERVAL_MS = 15 * 60_000;

/**
 * T29.18 default thresholds (owner-tunable via settings). The stale-rate one is
 * `DEFAULT_RATE_MAX_AGE_DAYS`, beside the setting it defaults (F-216).
 */
export const TAX_RATE_EXPIRING_DAYS_DEFAULT = 30;

/**
 * The export quota an operator crosses before ops is told (M56 T56.5, #379).
 *
 * Ships ON, unlike its ops-alert neighbours above, and that asymmetry is the
 * decision rather than an oversight (D56.1): a soft ceiling defaulted off is
 * not a soft ceiling, it is a comment. Ten thousand rows in thirty days is
 * comfortably above what routine back-office work produces and comfortably
 * below what a bulk extraction takes, and both numbers are settings.
 */
export const EXPORT_QUOTA_ROWS_DEFAULT = 10_000;
export const EXPORT_QUOTA_PERIOD_DAYS_DEFAULT = 30;

/**
 * How often the worker re-checks gateway payments still waiting for an answer
 * (#174). Installed at boot, so a constant; the window it asks within is the
 * setting `payments_recheck_window_minutes`.
 */
export const PAYMENT_RECHECK_INTERVAL_MS = 3 * 60_000;

/**
 * #182 C3 (D-011 §5.6): how often `helpdesk.republish` publishes again the
 * messages whose publish after the append failed. A connected client is told
 * of such a message within this, plus the sweep's 5 s grace.
 */
export const HELPDESK_REPUBLISH_INTERVAL_MS = 30 * 1000;
/** #182 C8: the routing sweep, the safety net under every routing trigger. */
export const HELPDESK_ROUTE_INTERVAL_MS = 30 * 1000;
/** #182 C8: the departed-owner sweep, once a day beside the membership event. */
export const HELPDESK_UNASSIGN_DEPARTED_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * #182 C12 (D-011 §4.8): how often `helpdesk.retention` runs, nightly: the
 * purge of closed conversations past `helpdesk_retention_days`, and the guest
 * backstop's notices and purge, whose own clock is counted in days.
 */
export const HELPDESK_RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000;
/**
 * #182 C11 (`ticketing-technical.md` §8): how often `helpdesk.auto-close` and
 * `helpdesk.pending-auto-solve` look for tickets to move. Hourly: their windows
 * are counted in days, so a ticket moves within an hour of its due time.
 */
export const HELPDESK_AUTO_CLOSE_INTERVAL_MS = 60 * 60 * 1000;
export const HELPDESK_PENDING_AUTO_SOLVE_INTERVAL_MS = 60 * 60 * 1000;

/**
 * #183 D5: the offline sweep of waiting chats. A chat whose team has nobody
 * left becomes a ticket within this, after its grace (`CHAT_OFFLINE_GRACE_MS`).
 */
export const HELPDESK_CHAT_OFFLINE_INTERVAL_MS = 60 * 1000;

/**
 * #183 D6 (livechat-technical §4.5, §7): how often `helpdesk.chat-idle` runs:
 * the idle warning, the idle end, and the close of a chat past its reopen
 * window, whose own clocks are counted in minutes.
 */
export const HELPDESK_CHAT_IDLE_INTERVAL_MS = 60 * 1000;
