import type { SaleValue } from "./types.js";

/**
 * The bridge from the flat global `commerce` settings group to per-type sale
 * rules (M29 T29.3, decision D29.6).
 *
 * Before M29 every commerce knob was ONE global row read by hand
 * (`services/commerce/commerce-settings.ts`). Those rows keep working: a rule
 * resolves **type rule → legacy setting → panel default**, so an instance that
 * has never opened the Sale Rules screen behaves exactly as it did, and moving a
 * knob onto a panel needs no data migration and no call-site change.
 *
 * A key listed here is resolvable even before its panel exists — which is how
 * `getReservationConfig()` / `getCheckoutConfig()` were able to move onto the
 * resolver in this task while their panels land in T29.16. Once a panel owns a
 * key, its `defaults` supersede the entry in {@link LEGACY_DEFAULTS} and only
 * the setting mapping stays.
 */

/** Rule field key → the legacy global Setting key it falls back to. */
export const LEGACY_SETTING_KEYS: Readonly<Record<string, string>> = {
  reserve_enabled: "reserve_enabled",
  reserve_ttl_hours: "reserve_ttl_hours",
  checkout_guest_enabled: "checkout_guest_enabled",
  shipping_vat_inclusive: "shipping_vat_inclusive",
  checkout_auto_reserve: "checkout_auto_reserve",
  consent_doc_version: "consent_doc_version",
};

/**
 * The code default for a legacy key whose panel has not landed yet — the same
 * values `commerce-settings.ts` has always fallen back to, kept here so the
 * behaviour is stated once. Panels take precedence as they arrive.
 */
export const LEGACY_DEFAULTS: Readonly<Record<string, SaleValue>> = {
  reserve_enabled: true,
  reserve_ttl_hours: 48,
  checkout_guest_enabled: false,
  shipping_vat_inclusive: true,
  checkout_auto_reserve: true,
  consent_doc_version: "1.0",
};

/** Every rule key that participates in the legacy fallback chain. */
export function legacyRuleKeys(): string[] {
  return Object.keys(LEGACY_SETTING_KEYS);
}
