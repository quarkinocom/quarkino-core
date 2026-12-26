import { isSecretSetting } from "./secret-settings.js";

/**
 * What a tokenless caller may read out of the settings registry (#810).
 *
 * `GET /settings/` and `GET /config/` served exactly the rows whose `isPublic`
 * column was `true`, and `isPublic` is an ordinary writable property of
 * `updateSettingBodySchema` — so the boundary between the instance's private
 * configuration and the storefront's boot payload was a column any admin
 * holding `settings:manage` could move a row across. Measured end to end, one
 * PATCH put an auto-provisioned instance secret into an anonymous response.
 *
 * So the column is now a HINT and this list is the authority. A row reaches a
 * tokenless caller only if it is named here AND its `isPublic` is true; either
 * one alone is not enough. That is deny-by-default in the direction that
 * matters: a key nobody thought about is private, and publishing one is a diff
 * somebody reviews rather than a toggle somebody clicks.
 *
 * ## Why an allowlist rather than a rule
 *
 * Two cheaper-looking options were considered and are worse:
 *
 * - **Refuse the flip on a row the overlay classification already keeps**
 *   (`isOverridable(key, group) === false`). It reuses a classification that
 *   exists, and it is simply wrong here: `reserve_enabled` and
 *   `reserve_ttl_hours` are in `commerce`, which is instance-only because there
 *   is one shop — and both ship `isPublic: true` in the seed, because the
 *   storefront has to know whether reservation is on. "The instance decides it"
 *   and "the public may see it" are different questions and this registry
 *   answers them differently 2 times out of 34.
 * - **A rule over the key's NAME.** See `secret-settings.ts`: seven seeded keys
 *   have a credential-shaped name and two of them are credentials.
 *
 * The wider practice agrees on the direction. Unleash's guidance for anything
 * a client can fetch is to *assume the payload is public* and never put a
 * secret in it, and the general allowlist argument — define what is permitted
 * rather than enumerate what is forbidden — is the same one that applies to
 * input validation. Both say the exposed surface should be a declared set.
 *
 * ## If this list needs a new key
 *
 * Add it here and set `isPublic: true` in the seed. The `_meta` guard pins the
 * two against each other, so doing one without the other fails the build with
 * the key named.
 */
export const PUBLIC_SETTING_KEYS: readonly string[] = [
  // Site identity and branding — what the storefront paints itself with.
  "site_title",
  "tagline",
  "logo",
  "favicon",
  "og_image",
  "primary_color",
  "secondary_color",
  "font_family",
  "default_locale",
  "text_direction",
  // How to reach the business. Published on purpose: these are on the contact
  // page anyway, and a storefront that had to ask an authenticated endpoint for
  // a phone number would be a worse design, not a safer one.
  "contact_email",
  "contact_phone",
  "instagram_url",
  "tiktok_url",
  "pinterest_url",
  // The legal footer. Every one of these is a legally REQUIRED disclosure in
  // the jurisdictions this ships to — an invoice and an imprint carry them.
  "legal_name",
  "vat_number",
  "legal_address",
  "legal_postal_code",
  "legal_city",
  "legal_country_code",
  "legal_phone",
  "copyright_text",
  "governing_law",
  // Commerce affordances the storefront must render before anybody signs in:
  // whether the reserve flow exists at all, how long it holds, and whether a
  // guest may check out.
  "reserve_enabled",
  "reserve_ttl_hours",
  "checkout_guest_enabled",
  "checkout_guest_contact",
  "warranty_months",
  // Whether a signed-in reader may leave a star rating with no text: the
  // review form drops its "required" mark on the text box when it is on.
  "reviews_rating_only",
  // SEO defaults, which end up in a <head> served to crawlers.
  "seo_default_title",
  "seo_title_template",
  "seo_default_description",
  "seo_default_og_image",
  "seo_twitter_handle",
  // How deep the address form goes: the storefront draws one list per level
  // down to this one, and the address check asks for the same.
  "address_division_depth",
  // Whether the form must end on a place: the storefront marks the lists
  // required, and the address check refuses an address without one.
  "address_division_required",
  // The consent banner's document version, so the client knows whether the
  // consent it stored is still the current one.
  "consent_doc_version",
];

const ALLOWED: ReadonlySet<string> = new Set(PUBLIC_SETTING_KEYS);

/**
 * Whether a tokenless caller may be served this key.
 *
 * Belt and braces on the secret registry: a secret key is refused here even if
 * somebody adds it to the list above, because the two lists are edited by
 * different people for different reasons and the intersection is never correct.
 */
export function isPubliclyReadable(key: string): boolean {
  return ALLOWED.has(key) && !isSecretSetting(key);
}

/** The keys the tokenless reads may serve, as the repository query wants them. */
export function publiclyReadableKeys(): string[] {
  return PUBLIC_SETTING_KEYS.filter((key) => !isSecretSetting(key));
}
