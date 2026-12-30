import { resolveSettingValue, type OrganizationContext } from "./setting-resolution.js";

/**
 * The instance's own name — the one string a white-label core must never
 * hardcode (#121).
 *
 * Before this, a fresh instance greeted its customers as whichever client the
 * core had last been built for: the welcome email, the name inside a customer's
 * authenticator app, the seller line on an invoice and the site's JSON-LD were
 * all literals in `src/`.
 *
 * The value comes from the `site_title` setting, which the seed writes and an
 * operator edits from the panel. `NEUTRAL_SITE_NAME` is what a caller sees
 * before that setting exists — deliberately generic, so a mis-seeded instance
 * says something obviously placeholder rather than someone else's brand.
 */

export const SITE_TITLE_KEY = "site_title";

/** Used only when `site_title` is missing or blank. */
export const NEUTRAL_SITE_NAME = "Quarkino";

export async function getSiteName(organization?: OrganizationContext | null): Promise<string> {
  const value = await resolveSettingValue(SITE_TITLE_KEY, organization);
  return typeof value === "string" && value.trim() ? value.trim() : NEUTRAL_SITE_NAME;
}

/**
 * How new orders are numbered (#364): `digits`, eight random digits a customer
 * can read out, or `sequence`, the prefix, the year and a running count. Only
 * orders placed from now on: a number once given is kept. Any other value, and
 * an instance with no such setting, is `digits`.
 */
export const ORDER_NUMBER_FORMAT_KEY = "order_number_format";
export type OrderNumberFormat = "digits" | "sequence";
export const DEFAULT_ORDER_NUMBER_FORMAT: OrderNumberFormat = "digits";

export async function getOrderNumberFormat(): Promise<OrderNumberFormat> {
  const value = await resolveSettingValue(ORDER_NUMBER_FORMAT_KEY);
  return value === "sequence" ? "sequence" : DEFAULT_ORDER_NUMBER_FORMAT;
}

/**
 * The prefix an order number wears in the `sequence` format (#121).
 *
 * This used to be a client's initials, hardcoded in the repository that mints the
 * number — so every
 * instance of a white-label product stamped one client's initials onto persisted,
 * unique data that an invoice and a customer's records then carry forever.
 *
 * It is a SETTING rather than a per-content-type sale rule, deliberately. An
 * order is created from a cart whose lines can come from several shop types, so
 * "the type's prefix" has no single answer at the moment the number is minted.
 * The coupon and product-code prefixes are per-type because each is stamped on a
 * record that belongs to exactly one type; an order number is not.
 *
 * Changing it is safe at any time: the sequence counts existing rows that share
 * the SAME prefix, so a new prefix simply starts its own run and can never
 * collide with the old one.
 */
export const ORDER_NUMBER_PREFIX_KEY = "order_number_prefix";

/** Neutral, obviously generic, and short enough to stay a prefix. */
export const NEUTRAL_ORDER_PREFIX = "ORD";

/** Uppercase letters, digits and hyphen — safe in a URL and on an invoice line. */
export const ORDER_PREFIX_PATTERN = /^[A-Z0-9-]*$/;

export async function getOrderNumberPrefix(
  organization?: OrganizationContext | null,
): Promise<string> {
  const value = await resolveSettingValue(ORDER_NUMBER_PREFIX_KEY, organization);
  const raw = typeof value === "string" ? value.trim().toUpperCase() : "";
  const prefix = ORDER_PREFIX_PATTERN.test(raw) && raw ? raw : NEUTRAL_ORDER_PREFIX;
  return prefix.endsWith("-") ? prefix : `${prefix}-`;
}
