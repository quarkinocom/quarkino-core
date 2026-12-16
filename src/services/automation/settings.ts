import { resolveSettingValue } from "../settings/setting-resolution.js";

/**
 * The automation settings, and the shape of the controls (M45 T45.2a / T45.3d,
 * D45.4).
 *
 * ## There is deliberately no spend ceiling
 *
 * The owner chose usage accounting and alerting over a hard ceiling, with the
 * runaway-loop risk put in front of them in writing. It is recorded here as
 * well as in the brief because the next reader to find a metered external
 * dependency with no ceiling will otherwise assume an oversight and add one —
 * which would be overriding the owner rather than fixing a bug.
 *
 * ## Two alerts, and why the second one is not redundant
 *
 * A monthly-spend threshold notices a runaway loop only AFTER it has finished
 * being expensive. The rate anomaly — an unusual number of calls in a short
 * window — is the one that catches it while it is happening. Neither covers
 * for the other.
 *
 * ## The kill switch and the rate limits are not a ceiling under another name
 *
 * They are separate controls that happen also to bound spend, and they must
 * survive a later decision to add a ceiling rather than be replaced by it.
 *
 * ## The alert is the control, so its figure has to be money (M68 T68.3, #686)
 *
 * Until M68 the monthly threshold compared a naive sum of `modelUsage.costMinor`
 * across every currency in the ledger against a threshold of the same kind. A
 * €1 call and a $1 call added to 200, which is not money in either currency.
 *
 * That matters more here than an ordinary rounding complaint, because of the
 * first section: a policy that declines a ceiling rests its whole weight on the
 * alert. An alarm reading a meaningless quantity fires at the wrong point in
 * both directions and eventually trains an operator to mute it — and a muted
 * alarm on an uncapped spend surface is the accepted risk arriving by a route
 * nobody chose.
 *
 * The defect was reported against the notification ledger and lived here too,
 * where `currencyCode` is not even nullable. Both convert through
 * `currency/spend-conversion.ts` now — one function, so the two alerts and
 * #349's report cannot disagree about what a period cost. Spend it cannot
 * convert is NAMED in the alert body rather than dropped, because a total that
 * is quietly not the total is the same defect one step over.
 */

export const AUTOMATION_SETTINGS_GROUP = "automation";

/**
 * The monthly spend that fires an ops alert. 0 = never alert.
 *
 * 🔴 THE UNIT IS MINOR UNITS OF {@link USAGE_CURRENCY_KEY} (#686 AC 3). Before
 * M68 the honest answer to "which currency" was "none" — the figure it was
 * compared against was a sum across every currency the ledger held. Spend is
 * converted now, so `50000` against a `usageCurrency` of EUR means €500.00,
 * whether the vendors bill in euros or not.
 */
export const SPEND_ALERT_THRESHOLD_KEY = "automation_spend_alert_minor";
/** Calls within {@link RATE_ALERT_WINDOW_MINUTES} that fire the anomaly alert. */
export const RATE_ALERT_CALLS_KEY = "automation_rate_alert_calls";
export const RATE_ALERT_WINDOW_KEY = "automation_rate_alert_window_minutes";
/** Per-actor allowance for one assist action, per hour. */
export const ACTOR_RATE_LIMIT_KEY = "automation_actor_calls_per_hour";
/** Instance-wide allowance per hour — the blunt stop a per-actor limit cannot be. */
export const INSTANCE_RATE_LIMIT_KEY = "automation_instance_calls_per_hour";
/**
 * The currency the ledger REPORTS in.
 *
 * Not the currency a vendor bills in — the cost is frozen on the usage row in
 * whatever that was. This is the one everything is converted TO before being
 * compared against {@link SPEND_ALERT_THRESHOLD_KEY}.
 */
export const USAGE_CURRENCY_KEY = "automation_usage_currency";
/** Consecutive UNAVAILABLE-classed failures that open a provider's breaker (T61.3). */
export const BREAKER_THRESHOLD_KEY = "automation_breaker_threshold";
export const BREAKER_COOLDOWN_KEY = "automation_breaker_cooldown_seconds";
/** The most entries one bulk translation may select (T61.6 AC 6). */
export const BULK_TRANSLATE_MAX_ENTRIES_KEY = "bulk_translate_max_entries";

/**
 * Provisional defaults.
 *
 * Every figure here is a placeholder the owner replaces once a vendor is named
 * (D45.4's open item), and each is chosen to be NOTICEABLE rather than
 * permissive: an instance that never configures them still gets an alert and a
 * limit, rather than silence.
 */
export const DEFAULTS = {
  spendAlertMinor: 50_000,
  rateAlertCalls: 200,
  rateAlertWindowMinutes: 10,
  actorCallsPerHour: 60,
  instanceCallsPerHour: 600,
  usageCurrency: "EUR",
  // M41's breaker figures, inherited deliberately (T61.3): five consecutive
  // outages to open, five minutes before the probe.
  breakerThreshold: 5,
  breakerCooldownSeconds: 300,
  // T61.6: fifty entries into every enabled locale is already the largest
  // single spend an operator can cause; anything larger should be several
  // deliberate acts, each with its own estimate.
  bulkTranslateMaxEntries: 50,
} as const;

async function numberSetting(key: string, fallback: number): Promise<number> {
  const row = await resolveSettingValue(key);
  const raw = typeof row === "number" ? row : Number(row);
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : fallback;
}

export interface AutomationLimits {
  spendAlertMinor: number;
  rateAlertCalls: number;
  rateAlertWindowMinutes: number;
  actorCallsPerHour: number;
  instanceCallsPerHour: number;
  usageCurrency: string;
  breakerThreshold: number;
  breakerCooldownSeconds: number;
  bulkTranslateMaxEntries: number;
}

export async function getAutomationLimits(): Promise<AutomationLimits> {
  const [
    spendAlertMinor,
    rateAlertCalls,
    rateAlertWindowMinutes,
    actorCallsPerHour,
    instanceCallsPerHour,
    breakerThreshold,
    breakerCooldownSeconds,
    bulkTranslateMaxEntries,
    currency,
  ] = await Promise.all([
    numberSetting(SPEND_ALERT_THRESHOLD_KEY, DEFAULTS.spendAlertMinor),
    numberSetting(RATE_ALERT_CALLS_KEY, DEFAULTS.rateAlertCalls),
    numberSetting(RATE_ALERT_WINDOW_KEY, DEFAULTS.rateAlertWindowMinutes),
    numberSetting(ACTOR_RATE_LIMIT_KEY, DEFAULTS.actorCallsPerHour),
    numberSetting(INSTANCE_RATE_LIMIT_KEY, DEFAULTS.instanceCallsPerHour),
    numberSetting(BREAKER_THRESHOLD_KEY, DEFAULTS.breakerThreshold),
    numberSetting(BREAKER_COOLDOWN_KEY, DEFAULTS.breakerCooldownSeconds),
    numberSetting(BULK_TRANSLATE_MAX_ENTRIES_KEY, DEFAULTS.bulkTranslateMaxEntries),
    resolveSettingValue(USAGE_CURRENCY_KEY),
  ]);
  return {
    spendAlertMinor,
    // A window of zero minutes would make the anomaly read a division by
    // nothing; the floor is one minute, not the default, because an operator
    // who typed 0 meant "as tight as possible".
    rateAlertCalls: Math.max(1, rateAlertCalls),
    rateAlertWindowMinutes: Math.max(1, rateAlertWindowMinutes),
    actorCallsPerHour,
    instanceCallsPerHour,
    // A zero threshold would open the breaker on the first hiccup; an operator
    // who typed 0 meant "as sensitive as possible", which is 1.
    breakerThreshold: Math.max(1, breakerThreshold),
    breakerCooldownSeconds: Math.max(1, breakerCooldownSeconds),
    // Zero would refuse every bulk request outright; an operator who typed 0
    // meant "one at a time".
    bulkTranslateMaxEntries: Math.max(1, bulkTranslateMaxEntries),
    usageCurrency:
      typeof currency === "string" && currency.length === 3
        ? currency.toUpperCase()
        : DEFAULTS.usageCurrency,
  };
}
