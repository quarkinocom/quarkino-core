import { resolveSettingValues } from "../settings/setting-resolution.js";
import { FALLBACK_LOCALE, isKnownLocale } from "../../i18n/locales.js";
import { ValidationError } from "../../utils/app-error.js";
import {
  bustLocaleConfigCache,
  getCachedLocaleConfig,
  setCachedLocaleConfig,
  type CachedLocaleConfig,
} from "../../lib/cache/locale-cache.js";

/**
 * The install-time locale configuration (M27 T27.1): which known locales are
 * ENABLED and which is the DEFAULT. Both live in the developer-gated `locales`
 * settings group (see `setting-groups.ts`, `locales:manage`), so a super-admin
 * never sees them. Values are read tolerantly and clamped to safe invariants so
 * a missing or malformed Setting can never 500 a request or strand the instance
 * with no usable locale:
 *
 *   - the enabled set is always a non-empty subset of the KNOWN locales
 *     (falls back to `[FALLBACK_LOCALE]`);
 *   - the default is always a MEMBER of the enabled set (coerced to the first
 *     enabled locale otherwise).
 *
 * Read on the negotiation hot path, so the resolved config is Redis-cached
 * (`locale-cache`) and busted whenever the `locales` group is written.
 */

/** Settings keys (group `locales`). `i18n_active_locales` is a JSON array in a TEXT value. */
export const I18N_ACTIVE_LOCALES_KEY = "i18n_active_locales";
export const I18N_DEFAULT_LOCALE_KEY = "i18n_default_locale";

/** Seed baseline — English + Persian enabled, English default. */
export const DEFAULT_ACTIVE_LOCALES: readonly string[] = ["en", "fa"];

/** Parse the active-locales Setting (JSON string or already-parsed array) → known codes only. */
function parseEnabled(rawValue: unknown): string[] {
  let parsed: unknown = rawValue;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [FALLBACK_LOCALE];
    }
  }
  if (!Array.isArray(parsed)) return [FALLBACK_LOCALE];
  // Keep only known codes, de-duplicated, order preserved.
  const known = [
    ...new Set(parsed.filter((c): c is string => typeof c === "string" && isKnownLocale(c))),
  ];
  return known.length > 0 ? known : [FALLBACK_LOCALE];
}

/** Coerce a stored default to a member of `enabled` (else the first enabled, else the floor). */
function coerceDefault(rawValue: unknown, enabled: string[]): string {
  const candidate = typeof rawValue === "string" ? rawValue : undefined;
  if (candidate && enabled.includes(candidate)) return candidate;
  return enabled[0] ?? FALLBACK_LOCALE;
}

/** Load (or resolve + cache) the current locale config, invariant-safe. */
export async function getLocaleConfig(): Promise<CachedLocaleConfig> {
  const cached = await getCachedLocaleConfig();
  if (cached) return cached;

  // Batched, and resolved rather than read (#731). The `locales` group is
  // instance-only by classification and developer-gated on top, so the overlay
  // changes nothing here — which is the point: the CLASSIFICATION decides that,
  // not this reader's choice of function. Two queries became one.
  const values = await resolveSettingValues([I18N_ACTIVE_LOCALES_KEY, I18N_DEFAULT_LOCALE_KEY]);
  const enabled = parseEnabled(values.get(I18N_ACTIVE_LOCALES_KEY) ?? [...DEFAULT_ACTIVE_LOCALES]);
  const config: CachedLocaleConfig = {
    enabled,
    default: coerceDefault(values.get(I18N_DEFAULT_LOCALE_KEY), enabled),
  };
  await setCachedLocaleConfig(config);
  return config;
}

/** The enabled locale codes (always non-empty, always a subset of the known locales). */
export async function getEnabledLocales(): Promise<string[]> {
  return (await getLocaleConfig()).enabled;
}

/** The default locale (always a member of the enabled set). */
export async function getDefaultLocale(): Promise<string> {
  return (await getLocaleConfig()).default;
}

/**
 * The language a lookup uses when the caller named none: the instance's own
 * default (F-257). A fixed `en` made every unlabelled read, search and write
 * answer 404 or find nothing on an instance without English.
 */
export async function localeOrDefault(locale?: string | null): Promise<string> {
  return locale || (await getDefaultLocale());
}

/** Whether a code is currently enabled. */
export async function isEnabledLocale(code: string): Promise<boolean> {
  if (typeof code !== "string" || code.length === 0) return false;
  return (await getLocaleConfig()).enabled.includes(code);
}

/**
 * Guard a user-supplied locale on WRITE (M27 T27.10): a `preferredLocale` /
 * `panelLocale` must be one this instance has enabled. Throws a 422
 * {@link ValidationError} (the offending field carries the `locale.not_enabled`
 * key, the code travels as the `locale` param) so a disabled/unknown code is
 * rejected and never stored.
 */
export async function assertEnabledLocale(code: string, field: string): Promise<void> {
  if (await isEnabledLocale(code)) return;
  throw new ValidationError(
    { [field]: "locale.not_enabled" },
    { messageKey: "locale.not_enabled", params: { locale: code } },
  );
}

/** Drop the cached config — call after any write to the `locales` settings group. */
export function bustLocaleConfig(): Promise<void> {
  return bustLocaleConfigCache();
}
