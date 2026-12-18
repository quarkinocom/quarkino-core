import { getDefaultLocale, isEnabledLocale } from "../i18n/locale-settings.js";
import {
  resolveSettingValue,
  resolveSettingValues,
  type OrganizationContext,
} from "./setting-resolution.js";

/**
 * The locale ADMIN/ops-audience notifications render in (M27 T27.11) when the
 * recipient has no resolvable user preference — the `i18n_ops_locale` setting,
 * defaulting to (and floored to) the instance default locale.
 */
export const OPS_LOCALE_KEY = "i18n_ops_locale";

export async function getOpsLocale(organization?: OrganizationContext | null): Promise<string> {
  const fallback = await getDefaultLocale();
  const raw = await resolveSettingValue(OPS_LOCALE_KEY, organization);
  const value = typeof raw === "string" ? raw.trim() : "";
  return value && (await isEnabledLocale(value)) ? value : fallback;
}

/**
 * Ops-notification config from the dynamic settings store. `lead_notification_emails`
 * is a global fallback list (comma/whitespace-separated) used when a form has no
 * per-form `notifyEmails` of its own — so the owner can point every lead at a
 * default inbox without editing each form.
 */
export const LEAD_NOTIFICATION_EMAILS_KEY = "lead_notification_emails";

// The general ops inbox for admin-audience notifications (new order, new
// submission, admin login, ...). Falls back to the lead list so a single
// address configured for leads also receives ops notices until a dedicated
// `ops_notification_emails` setting is populated (M11).
export const OPS_NOTIFICATION_EMAILS_KEY = "ops_notification_emails";

// A deliberately conservative address check — enough to skip obviously broken
// config entries without pretending to be a full RFC 5322 validator.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Splits a raw "a@x.com, b@y.com" string into unique, valid, lower-cased addresses. */
export function parseEmailList(raw: string): string[] {
  const seen = new Set<string>();
  for (const part of raw.split(/[,\s;]+/)) {
    const email = part.trim().toLowerCase();
    if (email && EMAIL_RE.test(email)) seen.add(email);
  }
  return [...seen];
}

/**
 * Opt-in guard (M28 T28.11): when ON, publishing a routable entry in a
 * non-default language while its default-locale (canonical) sister is missing
 * fires an ops alert. Default OFF so quiet instances are never noisy.
 */
export const MISSING_DEFAULT_LOCALE_ALERT_KEY = "i18n_missing_default_locale_alert";

export async function isMissingDefaultLocaleAlertEnabled(
  organization?: OrganizationContext | null,
): Promise<boolean> {
  return (await resolveSettingValue(MISSING_DEFAULT_LOCALE_ALERT_KEY, organization)) === true;
}

/**
 * Opt-in commerce ops alerts (M29 T29.18). Both default OFF so a quiet instance
 * is never noisy; the paired `*_days` settings tune the window (falling back to
 * the constant default when unset or invalid). The stale-rate window is the
 * declared `exchange_rate_max_age_days` (F-216), read by `rateMaxAgeDays`.
 */
export const EXCHANGE_RATE_STALE_ALERT_KEY = "commerce_exchange_rate_stale_alert";
export const TAX_RATE_EXPIRING_ALERT_KEY = "commerce_tax_rate_expiring_alert";
export const TAX_RATE_EXPIRING_DAYS_KEY = "commerce_tax_rate_expiring_days";
/** M38 T38.3c — opt-in: warn when a stock figure stops matching its ledger. */
export const STOCK_DRIFT_ALERT_KEY = "commerce_stock_drift_alert";
/** M38 T38.4a — opt-in: warn when a unit falls to its low-stock threshold. */
export const STOCK_LOW_ALERT_KEY = "commerce_stock_low_alert";
/** #1120 — opt-in: warn when a stored shipping rate can no longer be quoted. */
export const SHIPPING_RATE_UNQUOTABLE_ALERT_KEY = "commerce_shipping_rate_unquotable_alert";

export async function isExchangeRateStaleAlertEnabled(
  organization?: OrganizationContext | null,
): Promise<boolean> {
  return (await resolveSettingValue(EXCHANGE_RATE_STALE_ALERT_KEY, organization)) === true;
}

export async function isTaxRateExpiringAlertEnabled(
  organization?: OrganizationContext | null,
): Promise<boolean> {
  return (await resolveSettingValue(TAX_RATE_EXPIRING_ALERT_KEY, organization)) === true;
}

export async function isStockDriftAlertEnabled(
  organization?: OrganizationContext | null,
): Promise<boolean> {
  return (await resolveSettingValue(STOCK_DRIFT_ALERT_KEY, organization)) === true;
}

export async function isStockLowAlertEnabled(
  organization?: OrganizationContext | null,
): Promise<boolean> {
  return (await resolveSettingValue(STOCK_LOW_ALERT_KEY, organization)) === true;
}

export async function isShippingRateUnquotableAlertEnabled(
  organization?: OrganizationContext | null,
): Promise<boolean> {
  return (await resolveSettingValue(SHIPPING_RATE_UNQUOTABLE_ALERT_KEY, organization)) === true;
}

/**
 * Opt-in alert (M29 T29.18c): when ON, changing a sale-rule panel on a shop type
 * fires an ops notice naming who changed which panel. Default OFF — money rules
 * changing silently is the ops risk this milestone introduces, but a noisy
 * initial configuration should stay quiet until an owner asks for the alert.
 */
export const SALE_RULES_CHANGED_ALERT_KEY = "commerce_sale_rules_changed_alert";

export async function isSaleRulesChangedAlertEnabled(
  organization?: OrganizationContext | null,
): Promise<boolean> {
  return (await resolveSettingValue(SALE_RULES_CHANGED_ALERT_KEY, organization)) === true;
}

/**
 * Opt-in alert (M39 T39.3c): when ON, an operator setting a price nobody
 * published fires an ops notice with the amount and the reason.
 *
 * Default OFF, like its neighbours. A shop that negotiates routinely does not
 * want an email per sale — and an alert that everybody filters is worse than no
 * alert, because it looks like a control while being none. The capability, the
 * mandatory reason and the audit row are the controls that always apply; this
 * is the one an owner switches on when they want to watch.
 */
export const DISCRETIONARY_DISCOUNT_ALERT_KEY = "commerce_discretionary_discount_alert";

export async function isDiscretionaryDiscountAlertEnabled(
  organization?: OrganizationContext | null,
): Promise<boolean> {
  return (await resolveSettingValue(DISCRETIONARY_DISCOUNT_ALERT_KEY, organization)) === true;
}

/** A positive-integer day window from a setting, or the fallback when unset/invalid. */
export async function getAlertWindowDays(
  key: string,
  fallback: number,
  organization?: OrganizationContext | null,
): Promise<number> {
  const value = await resolveSettingValue(key, organization);
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * The fallback recipient list (empty if unset/blank).
 *
 * Resolved for an ORGANISATION when one is given (#153): a company's leads
 * reach that company's people, and an organisation that has not said otherwise
 * falls back to the instance's list rather than to nobody.
 */
export async function getGlobalLeadRecipients(
  organization?: OrganizationContext | null,
): Promise<string[]> {
  const value = await resolveSettingValue(LEAD_NOTIFICATION_EMAILS_KEY, organization);
  return typeof value === "string" ? parseEmailList(value) : [];
}

/**
 * Recipients for ADMIN-audience notifications: the `ops_notification_emails`
 * setting, falling back to the lead list. Empty means no ops inbox is
 * configured — the notify() core then records those routes as SKIPPED.
 *
 * ## This reverses a ruling, deliberately
 *
 * M33 T33.5c kept the ops inbox INSTANCE-WIDE, on the grounds that on a one-shop
 * instance the ops inbox is the shop's own staff. #153 is the feature that
 * changes that, and the owner decided it should (2026-08-26): an organisation
 * that names its own inbox gets it, and one that does not still reaches the
 * instance's. The fallback is what keeps the earlier reasoning true for every
 * instance that never uses the feature.
 */
export async function getOpsRecipients(
  organization?: OrganizationContext | null,
): Promise<string[]> {
  // Both keys in one resolve: the fallback reads the lead list on every
  // instance that has no ops inbox, which is most of them, and two sequential
  // single-key resolves made that four queries where two will do.
  const values = await resolveSettingValues(
    [OPS_NOTIFICATION_EMAILS_KEY, LEAD_NOTIFICATION_EMAILS_KEY],
    organization,
  );
  const read = (key: string): string[] => {
    const value = values.get(key);
    return typeof value === "string" ? parseEmailList(value) : [];
  };
  const ops = read(OPS_NOTIFICATION_EMAILS_KEY);
  return ops.length > 0 ? ops : read(LEAD_NOTIFICATION_EMAILS_KEY);
}

/**
 * The export quota an operator crosses before ops is told (M56 T56.5, #379).
 *
 * ## The resolver needs the instance row to EXIST
 *
 * The quota is measured inside one organisation, so a company that exports for
 * a living should be able to say so without changing the number for everybody
 * else. Its neighbours above used to call `findSetting` directly and were
 * therefore not overridable at all, whatever `setting-overrides.ts` said about
 * their group; T62.1 (#674) moved every one of them onto the resolver, so this
 * function is no longer the exception it was written as.
 *
 * What is still particular to it is the seed. `resolveSettingValue` returns
 * early when the registry has no row for the key, so an unseeded key has no
 * overlay lookup at all and a per-organisation override would silently do
 * nothing. Hence the seed
 * (`seedExportQuotaSettings`), and hence the `notifications` group, which is
 * one `INSTANCE_ONLY_GROUPS` does not hold back.
 */
export const EXPORT_QUOTA_ROWS_KEY = "export_quota_rows";
export const EXPORT_QUOTA_PERIOD_DAYS_KEY = "export_quota_period_days";

/**
 * A positive integer from a setting as this organisation sees it, or the
 * fallback when the key is unset, non-numeric, or not a positive integer.
 *
 * Zero and negatives fall back rather than disabling the quota: "0" is what
 * somebody types when they mean off, and a quota of zero would alert on every
 * single export. Turning it off is what the event's own toggle is for.
 */
export async function getResolvedPositiveInt(
  key: string,
  fallback: number,
  organization?: OrganizationContext | null,
): Promise<number> {
  const value = await resolveSettingValue(key, organization);
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}
