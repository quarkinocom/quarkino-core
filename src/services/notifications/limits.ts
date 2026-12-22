import { resolveSettingValue } from "../settings/setting-resolution.js";
import { isFeatureEnabled } from "../features/feature-state.js";
import { CHANNEL_KIND_FEATURE, isMeteredKind, type ChannelKind } from "./channels/kinds.js";
import {
  type CHANNEL_LIMIT_KEYS,
  MAX_ATTEMPTS_KEY,
  RATE_PER_WINDOW_KEY,
  RATE_WINDOW_SECONDS_KEY,
  limitKeyForKind,
} from "./limit-keys.js";

/**
 * The controls around a METERED channel, and the shape they take (M41 T41.1g).
 *
 * This is the M45 metered-provider policy, inherited unchanged, because SMS and
 * push are the same problem as an external model vendor: a paid dependency plus
 * an automatic retry is an unbounded spend.
 *
 * ## There is deliberately no hard spend ceiling
 *
 * The owner chose usage accounting and alerting over a ceiling, with the
 * runaway-loop risk put in front of them in writing (T45.0a). It is recorded
 * here as well as in the brief because the next reader to find a metered
 * dependency with no ceiling will otherwise assume an oversight and add one —
 * which would be overriding the owner rather than fixing a bug.
 *
 * ## Two alerts, and why the second is not redundant
 *
 * A monthly-spend threshold notices a runaway loop only AFTER it has finished
 * being expensive. The rate anomaly — an unusual number of sends in a short
 * window — catches it while it is happening. Neither covers for the other.
 *
 * ## The kill switch and the rate limits are not a ceiling under another name
 *
 * They are separate controls that happen also to bound spend, and they must
 * survive a later decision to add a ceiling rather than be replaced by it.
 *
 * ## The alert is the control, so its figure has to be money (#686)
 *
 * Until M68 T68.3 the monthly threshold compared a naive sum of minor units
 * across every currency in the ledger against a threshold of the same kind. A
 * €1 charge and a $1 charge added to 200. Latent while an instance billed in
 * one currency, and live the moment a second metered provider bills in another
 * — which is exactly what multi-provider work brings.
 *
 * It matters more here than an ordinary rounding complaint because of the
 * decision above: a policy that declines a ceiling rests its whole weight on
 * the alert, so an alarm on a meaningless quantity fires at the wrong point in
 * both directions and eventually trains an operator to mute it. A muted alarm
 * on an uncapped spend surface is the accepted risk arriving by a route nobody
 * chose.
 *
 * Both metered ledgers now convert through `currency/spend-conversion.ts` —
 * this one and the AI-automation one, which carried the identical defect.
 *
 * ## The visibility the absent ceiling relies on
 *
 * A policy with no ceiling depends on the spend being LOOKED AT, and until M51
 * the only thing that looked was the alert below — which speaks once, after the
 * money is gone. The `notifications.provider_cost` report (T51.9a, #349) is the
 * other half: spend per provider per period, at what each message cost when it
 * was sent, with messages nobody priced counted separately instead of as zero.
 * It reads `spendByCurrencyBetween()` and `countAttemptsBetween()`, the same
 * functions the two alerts read, and since M68 it converts through the same
 * `convertSpend()` as well — so the dashboard and the alarm cannot drift apart
 * in their arithmetic any more than in their inputs.
 *
 * Treat it as part of the policy rather than as reporting: removing it, or
 * letting it disagree with these alerts, takes the control away and leaves the
 * accepted risk with nothing behind it.
 */

export const NOTIFICATION_LIMITS_GROUP = "notifications";

/** One switch, immediate and global: every metered kind stops sending. */
export const KILL_SWITCH_KEY = "notifications_metered_kill_switch";
/**
 * Monthly spend across every channel that fires an ops alert.
 *
 * 🔴 THE UNIT IS MINOR UNITS OF {@link USAGE_CURRENCY_KEY} (#686 AC 3). An
 * operator typing a number here has to know what currency it is in, and until
 * M68 T68.3 the honest answer was "none": the figure it was compared against
 * was a sum of minor units across every currency in the ledger, which is not
 * money in any of them. Spend is converted now, so `50000` against a
 * `usageCurrency` of EUR means €500.00 — and it means that whether the
 * providers bill in euros or not.
 */
export const SPEND_ALERT_KEY = "notifications_spend_alert_minor";
/** Sends within {@link RATE_ALERT_WINDOW_KEY} that fire the anomaly alert. */
export const RATE_ALERT_SENDS_KEY = "notifications_rate_alert_sends";
export const RATE_ALERT_WINDOW_KEY = "notifications_rate_alert_window_minutes";
/**
 * The currency the ledger REPORTS in.
 *
 * Not the currency providers bill in — they bill in whatever they bill in, and
 * the cost is frozen on the attempt row in that currency. This is the one
 * everything is converted TO before being compared against a threshold or shown
 * on a dashboard, so it is what {@link SPEND_ALERT_KEY} is denominated in.
 */
export const USAGE_CURRENCY_KEY = "notifications_usage_currency";
/** Overrides of a plugin's declared limits: for every kind, and per kind (`limit-keys.ts`). */
export { RATE_PER_WINDOW_KEY, RATE_WINDOW_SECONDS_KEY, MAX_ATTEMPTS_KEY };
/** Consecutive classified outages that open a channel's breaker (T41.2c). */
export const BREAKER_THRESHOLD_KEY = "notifications_breaker_threshold";
export const BREAKER_COOLDOWN_KEY = "notifications_breaker_cooldown_seconds";

/**
 * Provisional defaults.
 *
 * Chosen to be NOTICEABLE rather than permissive: an instance that configures
 * nothing still gets an alert and a limit, rather than silence. Every figure is
 * a placeholder the owner replaces once a gateway's per-message price is known.
 */
export const DEFAULTS = {
  spendAlertMinor: 50_000,
  rateAlertSends: 500,
  rateAlertWindowMinutes: 10,
  usageCurrency: "EUR",
  breakerThreshold: 5,
  breakerCooldownSeconds: 300,
} as const;

async function numberSetting(key: string, fallback: number): Promise<number> {
  const row = await resolveSettingValue(key);
  const raw = typeof row === "number" ? row : Number(row);
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : fallback;
}

async function optionalNumberSetting(key: string): Promise<number | undefined> {
  const row = await resolveSettingValue(key);
  if (!row) return undefined;
  const raw = typeof row === "number" ? row : Number(row);
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : undefined;
}

/**
 * What a delivery records when the kill switch stopped it.
 *
 * One constant rather than the four hand-written copies this used to be (M51
 * T51.3b). #343 AC6 asks that a test send be refused with "the same error an
 * ordinary send would get", and a string repeated at four call sites is a claim
 * that stays true only while nobody edits one of them — which is exactly the
 * kind of drift an operator discovers by reading two rows that disagree about
 * why nothing went out.
 */
export const KILL_SWITCH_SKIP_REASON = "metered channels are switched off (kill switch)";

/**
 * Is the kill switch thrown?
 *
 * Read per send rather than cached: a switch an operator throws during an
 * incident and that takes effect in five minutes is not a kill switch.
 */
export async function isChannelKillSwitchOn(): Promise<boolean> {
  const row = await resolveSettingValue(KILL_SWITCH_KEY);
  return row === true || row === "true";
}

/** What a delivery records when its kind's feature is off (M72 T72.9). */
export const kindFeatureOffReason = (feature: string): string => `the ${feature} feature is off`;

/**
 * Why a message of this kind may not go out now, or `null` (M72 T72.9).
 *
 * Two switches, one answer: the feature the kind needs (`CHANNEL_KIND_FEATURE`),
 * and the kill switch over every metered kind. The send path, the delivery
 * worker and the three test sends ask here, so no two of them can disagree about
 * why nothing went out, which is #343 AC6's rule kept by construction rather
 * than by five call sites staying alike. Read per send, as the kill switch is.
 */
export async function kindStoppedBecause(kind: ChannelKind): Promise<KindStop | null> {
  const feature = CHANNEL_KIND_FEATURE[kind];
  if (feature && !(await isFeatureEnabled(feature))) {
    return { by: "feature_off", reason: kindFeatureOffReason(feature) };
  }
  if (isMeteredKind(kind) && (await isChannelKillSwitchOn())) {
    return { by: "kill_switch", reason: KILL_SWITCH_SKIP_REASON };
  }
  return null;
}

/** Which switch stopped a kind, and the sentence a delivery records for it. */
export interface KindStop {
  by: "feature_off" | "kill_switch";
  reason: string;
}

/** What an operator's test send is told, per switch: a message key, as its others are. */
export const KIND_STOP_MESSAGE: Readonly<Record<KindStop["by"], string>> = {
  feature_off: "notification.test_kind_feature_off",
  kill_switch: "notification.test_kill_switch",
};

export interface NotificationLimits {
  spendAlertMinor: number;
  rateAlertSends: number;
  rateAlertWindowMinutes: number;
  usageCurrency: string;
  breakerThreshold: number;
  breakerCooldownSeconds: number;
}

export async function getNotificationLimits(): Promise<NotificationLimits> {
  const [
    spendAlertMinor,
    rateAlertSends,
    rateAlertWindowMinutes,
    breakerThreshold,
    breakerCooldownSeconds,
    currency,
  ] = await Promise.all([
    numberSetting(SPEND_ALERT_KEY, DEFAULTS.spendAlertMinor),
    numberSetting(RATE_ALERT_SENDS_KEY, DEFAULTS.rateAlertSends),
    numberSetting(RATE_ALERT_WINDOW_KEY, DEFAULTS.rateAlertWindowMinutes),
    numberSetting(BREAKER_THRESHOLD_KEY, DEFAULTS.breakerThreshold),
    numberSetting(BREAKER_COOLDOWN_KEY, DEFAULTS.breakerCooldownSeconds),
    resolveSettingValue(USAGE_CURRENCY_KEY),
  ]);
  return {
    spendAlertMinor,
    // A window of zero minutes would make the anomaly read a division by
    // nothing; the floor is one minute and not the default, because an operator
    // who typed 0 meant "as tight as possible".
    rateAlertSends: Math.max(1, rateAlertSends),
    rateAlertWindowMinutes: Math.max(1, rateAlertWindowMinutes),
    breakerThreshold: Math.max(1, breakerThreshold),
    breakerCooldownSeconds: Math.max(1, breakerCooldownSeconds),
    usageCurrency:
      typeof currency === "string" && currency.length === 3
        ? currency.toUpperCase()
        : DEFAULTS.usageCurrency,
  };
}

export interface EffectiveChannelLimits {
  maxAttempts: number;
  ratePerWindow: number;
  windowSeconds: number;
}

/**
 * A plugin's declared limits, with an operator's settings on top.
 *
 * The plugin knows what its vendor tolerates; the operator knows what their
 * contract says. Neither is the authority alone, so the declaration is the
 * default and the setting is the override.
 */
export async function effectiveLimitsFor(
  declared: EffectiveChannelLimits,
  kind: ChannelKind,
): Promise<EffectiveChannelLimits> {
  // The kind's own override first (F-543), then the one for every kind.
  const overridden = async (key: (typeof CHANNEL_LIMIT_KEYS)[number]) =>
    (await optionalNumberSetting(limitKeyForKind(key, kind))) ?? (await optionalNumberSetting(key));
  const [maxAttempts, ratePerWindow, windowSeconds] = await Promise.all([
    overridden(MAX_ATTEMPTS_KEY),
    overridden(RATE_PER_WINDOW_KEY),
    overridden(RATE_WINDOW_SECONDS_KEY),
  ]);
  return {
    maxAttempts: Math.max(1, maxAttempts ?? declared.maxAttempts),
    ratePerWindow: Math.max(1, ratePerWindow ?? declared.ratePerWindow),
    windowSeconds: Math.max(1, windowSeconds ?? declared.windowSeconds),
  };
}
