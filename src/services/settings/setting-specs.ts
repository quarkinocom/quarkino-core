import type { SettingType } from "../../generated/prisma/enums.js";
import { REPORT_CALENDARS, type ReportCalendar } from "../../utils/calendars.js";
import { DEFAULT_REPORT_CALENDAR } from "../reports/period.js";
import { knownLocales } from "../../i18n/locales.js";
import { readSettingSpecs } from "./read-setting-specs.js";

/** How the panel names each calendar; typed, so a new one cannot ship unlabelled. */
const CALENDAR_LABELS: Record<ReportCalendar, string> = {
  gregory: "Gregorian",
  persian: "Persian (Jalali)",
};

/**
 * What a default-locale setting offers: every locale known where the settings
 * are synced, so an operator's directory language can be the default (M72
 * T72.6). The settings API refuses a SELECT value outside its options, and the
 * sync converges them on every upgrade.
 */
function localeOptions(): { value: string; label: string }[] {
  return knownLocales().map((locale) => ({ value: locale.code, label: locale.name }));
}

/**
 * Every setting the core ships, in panel order (M71 T71.3, moved from
 * `prisma/seed/settings.ts`).
 *
 * The values are the neutral defaults an instance starts from. What names a
 * particular site (its title, tagline, logos, contact details, social links
 * and legal identity) starts empty here: those are brand values, which the
 * `corporate-site` recipe sets (D-003, "The settings split"). The site name
 * and the default locale come from bootstrap's inputs, through the
 * reference-data context.
 *
 * `sortOrder` is the position in this list, as the seed always wrote it.
 * Which unit owns each row is decided by `settingOwner` in
 * `reference-data.ts`, by the domain that reads the key.
 */
export interface SettingSpec {
  key: string;
  group: string;
  label: string;
  type: SettingType;
  value?: string | number | boolean;
  /**
   * Per-type extras — a SELECT's `options`, an IMAGE's accepted types.
   *
   * This was previously absent from the interface AND from the write below,
   * so the four SELECT settings that declare options were seeded with
   * `config = NULL` and an admin had a dropdown with nothing in it. The
   * declaration was right, the write silently dropped it, and nothing failed
   * (#528).
   */
  config?: Record<string, unknown>;
  isPublic?: boolean;
  sortOrder: number;
}

type Declared = Omit<SettingSpec, "sortOrder">;

/** The list, read when called: `storefront_url` defaults to `PUBLIC_WEB_URL`. */
export function settingSpecs(): SettingSpec[] {
  const declared: Declared[] = [
    // general
    {
      key: "site_title",
      group: "general",
      label: "Site title",
      type: "TEXT",
      value: "Quarkino",
      isPublic: true,
    },
    {
      key: "tagline",
      group: "general",
      label: "Tagline",
      type: "TEXT",
      value: "",
      isPublic: true,
    },
    // branding (logos → placeholder assets)
    {
      key: "logo",
      group: "branding",
      label: "Logo",
      type: "IMAGE",
      isPublic: true,
    },
    {
      key: "favicon",
      group: "branding",
      label: "Favicon",
      type: "IMAGE",
      isPublic: true,
    },
    {
      key: "og_image",
      group: "branding",
      label: "Social share image",
      type: "IMAGE",
      isPublic: true,
    },
    // branding theme tokens (M23 — public /config surfaces these to the storefront)
    {
      key: "primary_color",
      group: "branding",
      label: "Primary brand color (hex)",
      type: "TEXT",
      value: "#0f172a",
      isPublic: true,
    },
    {
      key: "secondary_color",
      group: "branding",
      label: "Secondary brand color (hex)",
      type: "TEXT",
      value: "#64748b",
      isPublic: true,
    },
    {
      key: "font_family",
      group: "branding",
      label: "Primary font family",
      type: "TEXT",
      value: "Inter",
      isPublic: true,
    },
    {
      key: "default_locale",
      group: "branding",
      label: "Default locale",
      type: "SELECT",
      value: "en",
      config: { options: localeOptions() },
      isPublic: true,
    },
    {
      key: "text_direction",
      group: "branding",
      label: "Text direction",
      type: "SELECT",
      value: "ltr",
      config: {
        options: [
          { value: "ltr", label: "Left-to-right" },
          { value: "rtl", label: "Right-to-left" },
        ],
      },
      isPublic: true,
    },
    // contact
    {
      key: "contact_email",
      group: "contact",
      label: "Contact email",
      type: "EMAIL",
      value: "",
      isPublic: true,
    },
    {
      key: "contact_phone",
      group: "contact",
      label: "Contact phone",
      type: "PHONE",
      value: "",
      isPublic: true,
    },
    // social
    {
      key: "instagram_url",
      group: "social",
      label: "Instagram",
      type: "URL",
      value: "",
      isPublic: true,
    },
    {
      key: "tiktok_url",
      group: "social",
      label: "TikTok",
      type: "URL",
      value: "",
      isPublic: true,
    },
    {
      key: "pinterest_url",
      group: "social",
      label: "Pinterest",
      type: "URL",
      value: "",
      isPublic: true,
    },
    // legal (from 15-legal-compliance.md — placeholders, client fills the real values)
    {
      key: "legal_name",
      group: "legal",
      label: "Legal name",
      type: "TEXT",
      value: "",
      isPublic: true,
    },
    { key: "vat_number", group: "legal", label: "VAT number", type: "TEXT", isPublic: true },
    {
      key: "legal_address",
      group: "legal",
      label: "Registered address (for invoices)",
      type: "TEXT",
      isPublic: true,
    },
    {
      key: "copyright_text",
      group: "legal",
      label: "Copyright",
      type: "TEXT",
      value: "",
      isPublic: true,
    },
    {
      key: "governing_law",
      group: "legal",
      label: "Governing law",
      type: "TEXT",
      value: "",
      isPublic: true,
    },
    // The rest of the seller identity a fiscal document stores as VALUES
    // (M40 T40.2a). Separate keys rather than more free text inside
    // `legal_address`: Art. 226(5) asks for a full name and address, and a
    // postal code parsed back out of one string at print time is a string
    // somebody will eventually reformat.
    {
      key: "registration_number",
      group: "legal",
      label: "Company registration number",
      type: "TEXT",
      isPublic: false,
    },
    {
      key: "legal_postal_code",
      group: "legal",
      label: "Postal code",
      type: "TEXT",
      isPublic: true,
    },
    { key: "legal_city", group: "legal", label: "City", type: "TEXT", isPublic: true },
    {
      key: "legal_country_code",
      group: "legal",
      label: "Country code",
      type: "TEXT",
      value: "",
      isPublic: true,
    },
    { key: "legal_phone", group: "legal", label: "Telephone", type: "TEXT", isPublic: true },
    {
      key: "payment_term_days",
      group: "commerce",
      label: "Default payment terms (days from issue)",
      type: "NUMBER",
      // ZERO — immediate — which is exactly today's behaviour, so a shop that
      // does not sell on terms sees no change. A business buyer on net-30 is
      // what this exists for, and the order desk is where it is agreed.
      value: 0,
      isPublic: false,
    },
    {
      key: "legal_document_retention_years",
      group: "legal",
      label: "Keep fiscal documents for (years)",
      type: "NUMBER",
      // TEN, and the reasoning is the part to preserve: this is the STRICTEST
      // of the ordinary EU member-state obligations, not the most common one.
      // Italy is ten, and a default must be right for every member state an
      // instance may sell in, so seven — the more usual answer — would be right
      // on average and wrong for some instances. Do not shorten it toward the
      // common figure thinking it is an outlier.
      value: 10,
      isPublic: false,
    },
    {
      key: "order_close_after_days",
      group: "commerce",
      label: "Close finished orders after (days) — 90 recommended, empty means close by hand only",
      type: "NUMBER",
      // NULL, and the row exists so an operator can SEE the field is unset.
      //
      // Ninety is the owner's recommended figure and it lives in the label, not
      // here. Seeding it would arm the sweep on every instance that upgrades
      // into this setting — the first nightly run freezing every finished order
      // older than three months, on live books, for a shop that never asked.
      // An instruction written for a new instance, applied to an existing one,
      // is a migration nobody wrote (D50.18).
      //
      // Zero means close only by hand, and so does any value that will not
      // parse — see `getOrderCloseAfterDays`, which fails closed rather than
      // reading a bad value as "no days have passed".
      //
      // `value` is OMITTED rather than written as null — the loop below stores
      // `s.value ?? null`, so the row lands unset either way, and leaving it out
      // is how every other deliberately-empty spec here says so.
      isPublic: false,
    },
    // commerce — the flat global knobs that PRE-DATE the sale-rule panels.
    // DEPRECATED since M29 T29.16: each now has a per-type panel (reservation,
    // customer, inventory). They are KEPT and read as the fallback in the
    // resolve chain (type rule → this setting → panel default, D29.6), so an
    // instance that never opened Sale Rules is unchanged — but a new instance
    // should set the rule on the panel, not here. Labelled deprecated so the
    // admin settings screen says so.
    {
      key: "reserve_enabled",
      group: "commerce",
      label: "(Deprecated — see Sale Rules) Enable Reserve-the-Piece holds",
      type: "BOOLEAN",
      value: true,
      isPublic: true,
    },
    {
      key: "reserve_ttl_hours",
      group: "commerce",
      label: "(Deprecated — see Sale Rules) Reservation hold duration (hours)",
      type: "NUMBER",
      value: 48,
      isPublic: true,
    },
    {
      key: "checkout_guest_enabled",
      group: "commerce",
      label: "(Deprecated — see Sale Rules) Allow guest checkout (no account)",
      type: "BOOLEAN",
      value: false,
      isPublic: true,
    },
    {
      key: "shipping_vat_inclusive",
      group: "commerce",
      label: "(Deprecated — see Sale Rules) Treat shipping as VAT-inclusive",
      type: "BOOLEAN",
      value: true,
      isPublic: false,
    },
    {
      key: "checkout_auto_reserve",
      group: "commerce",
      label: "(Deprecated — see Sale Rules) Reserve pieces automatically at checkout",
      type: "BOOLEAN",
      value: true,
      isPublic: false,
    },
    // M29 T29.5 — display-rate freshness. `manual` by default: an instance
    // never depends on a third party to be able to price.
    // #534 — the zone and calendar the tax & sales reports GROUP their periods
    // in. Before this the reports bucketed in UTC, so for a shop in any other
    // zone every month, quarter and year boundary lost or gained its final
    // hours — on the VAT report, that moves revenue between filing periods.
    // `reports_*` rather than `site_*` on purpose: only the reports honour it.
    {
      key: "reports_timezone",
      group: "commerce",
      label: "Reporting timezone (IANA, e.g. Europe/Rome)",
      type: "TEXT",
      value: "UTC",
      isPublic: false,
    },
    // T62.2 (#405) — the calendar the INSTANCE runs on: report grouping,
    // schedule boundaries, the civil-date input contract, the invoice. It
    // SUPERSEDED `reports_calendar` (renamed by migration 20260905100000, the
    // operator's chosen value carried across); a single run that wants a
    // different calendar says so per call. Defaults to the Gregorian calendar so an
    // unconfigured instance behaves exactly as before. This is a CALENDAR
    // choice, never derived from a language: an instance whose admins read
    // Persian is not an instance whose figures are cut in Persian months.
    {
      key: "instance_calendar",
      group: "commerce",
      label: "Instance calendar",
      type: "SELECT",
      value: DEFAULT_REPORT_CALENDAR,
      config: {
        options: REPORT_CALENDARS.map((calendar) => ({
          value: calendar,
          label: CALENDAR_LABELS[calendar],
        })),
      },
      isPublic: false,
    },
    // F-209 — which registry confirms a VAT number. `none` by default: an
    // instance never depends on a third party to be able to sell, and a number
    // nobody confirmed never removes the tax.
    {
      key: "vat_id_provider",
      group: "commerce",
      label: "Registry that confirms VAT numbers",
      type: "SELECT",
      value: "none",
      config: {
        options: [
          { value: "none", label: "None (an admin confirms by hand)" },
          { value: "vies", label: "VIES (European Commission)" },
        ],
      },
      isPublic: false,
    },
    {
      key: "exchange_rate_provider",
      group: "commerce",
      label: "Exchange-rate source",
      type: "SELECT",
      value: "manual",
      config: {
        options: [
          { value: "manual", label: "Entered by an admin" },
          { value: "ecb", label: "European Central Bank (daily)" },
        ],
      },
      isPublic: false,
    },
    {
      key: "exchange_rate_max_age_days",
      group: "commerce",
      label: "Warn when a rate is older than (days)",
      type: "NUMBER",
      value: 7,
      isPublic: false,
    },
    // clients — installed apps, which are not redeployed with the server (M80
    // T80.12). One line per client: `<id> <minimum> <recommended> <store URL>`,
    // `-` where there is none. Empty: every version of every client is served.
    {
      key: "client_versions",
      group: "clients",
      label: "Client versions (one per line: id, minimum, recommended, store URL)",
      type: "TEXTAREA",
      value: "",
      isPublic: false,
    },
    {
      key: "maintenance_message",
      group: "clients",
      label: "Maintenance notice shown by clients (blank = none)",
      type: "TEXT",
      value: "",
      isPublic: false,
    },
    // wallet — auto-provisioning (M29 T29.17). A user must never be left without
    // a wallet while the module is on; these govern the eager creation, and a
    // lazy ensure on read is the backstop.
    {
      key: "wallet_auto_provision",
      group: "wallet",
      label: "Create a wallet automatically for new users",
      type: "BOOLEAN",
      value: true,
      isPublic: false,
    },
    {
      key: "wallet_auto_currencies",
      group: "wallet",
      label: "Wallet currencies (comma-separated ISO codes; blank = default)",
      type: "TEXT",
      value: "",
      isPublic: false,
    },
    // M80 T80.3: how long a hold a module placed may stay unresolved before the
    // sweep gives it back. An hour is far longer than any call a hold waits on
    // and short enough that a person is not left without their money overnight.
    {
      key: "wallet_hold_max_age_minutes",
      group: "wallet",
      label: "Release a wallet hold nobody resolved after (minutes)",
      type: "NUMBER",
      value: 60,
      isPublic: false,
    },
    // payments — which provider takes money by default (M29 T29.24). A blank or
    // unknown value falls back to Stripe, so the store can always be paid.
    {
      key: "payments_default_provider",
      group: "payments",
      label: "Default payment provider (e.g. stripe)",
      type: "TEXT",
      value: "stripe",
      isPublic: false,
    },
    // How long the scheduled re-check asks a gateway about a payment still
    // waiting for its answer, from the start of the attempt (#174). A gateway
    // may declare a longer window of its own (Asan Pardakht: a day).
    {
      key: "payments_recheck_window_minutes",
      group: "payments",
      label: "Stop re-checking a pending gateway payment after (minutes)",
      type: "NUMBER",
      value: 30,
      isPublic: false,
    },
    {
      key: "lead_notification_emails",
      group: "notifications",
      label: "Lead notification recipients (comma-separated; global fallback)",
      type: "TEXT",
      isPublic: false,
    },
    // The two media settings that used to sit here are gone (M36 D36.4): they
    // are the seed values of the `default` upload policy now, and keeping both
    // would leave two sources of truth for one number.
    // cases — the generic case engine (M22). The tracking-code prefix is
    // brandable per instance; statuses/required-docs live in each type's config.
    {
      key: "case_tracking_prefix",
      group: "cases",
      label: "Case tracking-code prefix (2–12 uppercase alphanumerics)",
      type: "TEXT",
      value: "CASE",
      isPublic: false,
    },
    // media — gated (lead) download link policy (M18).
    {
      key: "gated_download_ttl_hours",
      group: "media",
      label: "Gated download link lifetime (hours)",
      type: "NUMBER",
      value: 24,
      isPublic: false,
    },
    {
      key: "gated_download_bind_ip",
      group: "media",
      label: "Bind a gated download link to the requester's IP",
      type: "BOOLEAN",
      value: true,
      isPublic: false,
    },
    // media — the direct-upload issuance allowance (M60 T60.3). A spend control
    // over the instance's own storage bill, not a preference; see
    // `getUploadGrantQuota` for why it is a day rather than the limiter's hour.
    // media — virus scanning (M60 T60.6). OFF by default (D60.3): an instance
    // with no scanner behaves exactly as every instance did before, and records
    // SKIPPED rather than CLEAN so the two never become indistinguishable.
    {
      key: "media_scan_enabled",
      group: "media",
      label: "Scan uploaded files for malware before serving them",
      type: "BOOLEAN",
      value: false,
      isPublic: false,
    },
    {
      key: "media_scan_host",
      group: "media",
      label: "Virus scanner host (ClamAV)",
      type: "TEXT",
      value: "127.0.0.1",
      isPublic: false,
    },
    {
      key: "media_scan_port",
      group: "media",
      label: "Virus scanner port (ClamAV)",
      type: "NUMBER",
      value: 3310,
      isPublic: false,
    },
    {
      key: "upload_grant_daily_limit_per_actor",
      group: "media",
      label: "Direct-upload grants one operator may be issued per day",
      type: "NUMBER",
      value: 200,
      isPublic: false,
    },
    // media — how long an expired, unconfirmed upload is left alone before its
    // object is removed (M60 T60.5). A safety window, not a preference: the
    // cost of waiting is a day of storage, the cost of being early is deleting
    // a file somebody was still uploading.
    {
      key: "upload_grant_sweep_grace_hours",
      group: "media",
      label: "Hours past expiry before an unconfirmed upload's object is removed",
      type: "NUMBER",
      value: 24,
      isPublic: false,
    },
    {
      key: "upload_grant_daily_limit_per_organization",
      group: "media",
      label: "Direct-upload grants one organisation may be issued per day",
      type: "NUMBER",
      value: 1000,
      isPublic: false,
    },
    // seo — site-wide metadata defaults (read by getSeoDefaults; T8.2)
    {
      key: "seo_default_title",
      group: "seo",
      label: "Default page title",
      type: "TEXT",
      value: "Quarkino",
      isPublic: true,
    },
    {
      key: "seo_title_template",
      group: "seo",
      label: "Title template (%s = page title)",
      type: "TEXT",
      value: "%s · Quarkino",
      isPublic: true,
    },
    {
      key: "seo_default_description",
      group: "seo",
      label: "Default meta description",
      type: "TEXTAREA",
      value: "",
      isPublic: true,
    },
    {
      key: "seo_default_og_image",
      group: "seo",
      label: "Default Open Graph image",
      type: "IMAGE",
      isPublic: true,
    },
    {
      key: "seo_twitter_handle",
      group: "seo",
      label: "Twitter/X handle (e.g. @brand)",
      type: "TEXT",
      isPublic: true,
    },
    {
      // #712 — was `PUBLIC_WEB_URL`, an environment variable twenty call sites
      // read directly, so changing the address an operator's own storefront
      // answers on meant a redeploy. Seeded FROM that variable, so an instance
      // that never touches it behaves exactly as it did.
      //
      // Not public: this is a link base the server builds URLs with, not
      // something the storefront needs told. `GET /settings` stays instance-wide
      // and describes one public site (see `setting-overrides.ts`).
      key: "storefront_url",
      group: "seo",
      label: "Public storefront address (e.g. https://example.com)",
      type: "URL",
      value: process.env.PUBLIC_WEB_URL ?? "http://localhost:3000",
      isPublic: false,
    },
    {
      // #281: the other origins a payer may be sent back to after a gateway,
      // beside `storefront_url`'s own, one per line. Empty: only the
      // storefront's. Per organisation, as `storefront_url` is, so each shop
      // names its own. A client's `returnUrl` on another origin is refused.
      key: "storefront_return_origins",
      group: "seo",
      label: "Other addresses a payer may return to after paying (one origin per line)",
      type: "TEXTAREA",
      value: "",
      isPublic: false,
    },
    {
      // F-625: where a taxonomy term's page lives. One pattern for the sitemap
      // and for search; `{slug}` is required, `{key}` is the vocabulary's key.
      key: "term_path_pattern",
      group: "seo",
      label:
        "Public path of a term page ({key} and {slug}, e.g. /{key}/{slug}); changing it leaves one redirect rule for each vocabulary, so old term addresses keep working",
      type: "TEXT",
      value: "/{key}/{slug}",
      isPublic: false,
    },
    {
      key: "robots_disallow",
      group: "seo",
      label: "Robots disallow paths (one per line)",
      type: "TEXTAREA",
      value: "/admin\n/me\n/checkout\n/cart\n/orders",
      isPublic: false,
    },
    {
      key: "robots_allow",
      group: "seo",
      label: "Robots allow paths (one per line)",
      type: "TEXTAREA",
      isPublic: false,
    },
    // How a slug is generated from a non-ASCII title (M61 T61.5, D61.5).
    // Changing it never touches stored slugs — a published slug that changes
    // mints a redirect, and no migration re-slugs anything (D61.4).
    // `keep` is the default (owner ruling 2026-09-05, #459): the script
    // survives in the URL, percent-encoded at the wire — the one value that
    // never destroys information. Instances seeded `latin` before the ruling
    // keep their recorded choice.
    {
      key: "slug_transliteration",
      group: "seo",
      label: "Slug transliteration for non-Latin titles",
      type: "SELECT",
      value: "keep",
      config: {
        options: [
          // `keep` preserves EVERY script, not just Persian — an instance
          // that wants CJK titles as pinyin chooses `latin` instead.
          { value: "keep", label: "Keep the script — any script (URL-encoded at the wire)" },
          { value: "latin", label: "Romanise to Latin (CJK → pinyin, Arabic script → consonants)" },
          { value: "strip", label: "Strip (non-Latin characters are dropped)" },
        ],
      },
      isPublic: false,
    },
    // Whether machine translations must be APPROVED before publishing or
    // teaching the memory (M61 T61.7 AC 4). Seeded so turning it OFF is a
    // recorded act on a visible row, never an absent feature. Off only removes
    // T61.7's addition — D45.1's named-human floor stands either way.
    {
      key: "translation_review_required",
      group: "automation",
      label: "Require human review of machine translations",
      type: "BOOLEAN",
      value: true,
      isPublic: false,
    },
    {
      key: "consent_doc_version",
      group: "legal",
      label: "Current Terms/Privacy version (snapshotted on orders)",
      type: "TEXT",
      value: "2026-01",
      isPublic: true,
    },
    // frontend / content workflow (M16)
    {
      key: "content_version_keep",
      group: "frontend",
      label: "Entry versions to keep per entry",
      type: "NUMBER",
      value: 50,
      isPublic: false,
    },
    {
      key: "revalidate_webhook_url",
      group: "frontend",
      label: "Frontend revalidation webhook URL",
      type: "TEXT",
      isPublic: false,
    },
    // #757. Off by default: the safe reading of an unset flag is the one that
    // refuses. It widens the outbound boundary by private and loopback only —
    // the cloud metadata service stays refused with this on, because it is
    // never a storefront.
    // M67 T67.6 (#252) — how long a registered warranty covers a piece for.
    // Declared, never hard-coded (AC 9): a shop selling appliances and one
    // selling jewellery do not owe the same cover, and it is a commercial
    // promise rather than a constant. Overridable per organisation, because a
    // tenant's own products are a tenant's own promise.
    {
      key: "warranty_months",
      group: "commerce_warranty",
      label: "Warranty length in months",
      type: "NUMBER",
      value: 12,
      isPublic: true,
    },
    {
      key: "revalidate_allow_private_network",
      group: "frontend",
      label: "Storefront is on a private network (allows the revalidation webhook to reach it)",
      type: "BOOLEAN",
      value: false,
      isPublic: false,
    },
    // ugc — reviews & comments anti-abuse thresholds (M24 T24.8). All read at
    // request time with safe defaults, so an admin tunes them with no deploy.
    {
      key: "ugc_report_threshold",
      group: "ugc",
      label: "Community reports before a post is auto-held",
      type: "NUMBER",
      value: 3,
      isPublic: false,
    },
    {
      key: "ugc_banned_words",
      group: "ugc",
      label: "Banned words in UGC (comma/newline-separated) — a hit is marked spam",
      type: "TEXTAREA",
      isPublic: false,
    },
    {
      key: "ugc_max_links",
      group: "ugc",
      label: "Max links allowed in a UGC body before it's marked spam",
      type: "NUMBER",
      value: 3,
      isPublic: false,
    },
    {
      key: "ugc_pow_bits",
      group: "ugc",
      label: "Proof-of-work difficulty on posting (0 = off)",
      type: "NUMBER",
      value: 0,
      isPublic: false,
    },
    // Reviews: two choices a shop makes, both off until it does.
    {
      key: "reviews_verified_purchase",
      group: "ugc",
      label:
        'Mark a review "bought this item" when its author has a paid order holding the product',
      type: "BOOLEAN",
      value: false,
      isPublic: false,
    },
    {
      key: "reviews_rating_only",
      group: "ugc",
      label:
        "Accept a review that is only a rating, from a signed-in customer (moderated as a review with text is)",
      type: "BOOLEAN",
      value: false,
      // The review form reads it, to know whether the text box may stay empty.
      isPublic: true,
    },
    // instance — install/root-level identity, gated to the developer/owner tier
    // (M26 T26.3, `instance:manage`). A SUPER_ADMIN never sees or edits this
    // group; M27 registers the `locales` group on the same seam. Never public.
    {
      key: "instance_display_name",
      group: "instance",
      label: "Instance display name (developer/owner only)",
      type: "TEXT",
      value: "Quarkino",
      isPublic: false,
    },
    // locales — language activation (M27 T27.1), developer/owner tier only
    // (`locales:manage`). `i18n_active_locales` is a JSON array in a TEXT value
    // (SettingType has no ARRAY), read tolerantly by locale-settings.ts.
    // `i18n_default_locale` is the AUTHORITATIVE default the negotiation chain
    // falls back to; the public `branding.default_locale` mirrors it for the
    // storefront `/config`. Never public.
    {
      key: "i18n_active_locales",
      group: "locales",
      label: "Active locales (JSON array of enabled language codes)",
      type: "TEXT",
      value: JSON.stringify(["en", "fa"]),
      isPublic: false,
    },
    {
      key: "i18n_default_locale",
      group: "locales",
      label: "Default locale (must be one of the active locales)",
      type: "SELECT",
      value: "en",
      config: { options: localeOptions() },
      isPublic: false,
    },
    // search — which engine answers `GET /search` (M76 T76.6): a search
    // provider's key. `postgres` is the one content ships; a module brings
    // another, and while that module is off the built-in engine answers.
    // Last, so no setting above moves in the panel.
    {
      key: "search_provider",
      group: "search",
      label: "Search engine (a search provider's key; postgres is built in)",
      type: "TEXT",
      value: "postgres",
      isPublic: false,
    }, // M80 T80.5: what a person may top a wallet up with. A free amount needs a
    // module with a payment path; a product needs a receipt provider. The
    // default is what an instance did before products existed.
    // Last, so no setting above moves in the panel.
    {
      key: "wallet_deposit_mode",
      group: "wallet",
      label: "What a wallet top-up may be",
      type: "SELECT",
      value: "free_amount",
      config: {
        options: [
          { value: "free_amount", label: "Any amount" },
          { value: "products", label: "Top-up products only" },
          { value: "both", label: "Any amount, or a top-up product" },
        ],
      },
      isPublic: false,
    },
    // M80 T80.13: the one store the wallet ships a receipt provider for. Both
    // empty is "not connected": no product on it can be switched on. The secret
    // is encrypted at rest (`secret-settings.ts`) and never read back.
    // Last, so no setting above moves in the panel.
    {
      key: "wallet_cafebazaar_package_name",
      group: "wallet",
      label: "Cafe Bazaar: the app's package name",
      type: "TEXT",
      value: "",
      isPublic: false,
    },
    {
      key: "wallet_cafebazaar_api_secret",
      group: "wallet",
      label: "Cafe Bazaar: the app's API key (from the developer panel)",
      type: "TEXT",
      value: "",
      isPublic: false,
    },
    // realtime — the live connections (M81 T81.3). Last in the list on purpose:
    // `sortOrder` is a row's position here, and a setting added in the middle
    // would renumber every one after it on every instance. A proxy closes a connection
    // that says nothing, so the heartbeat is shorter than any idle timeout in
    // front of the API; the recheck is how long a deactivated account, or a
    // person a module no longer lets in, may go on receiving.
    {
      key: "realtime_heartbeat_seconds",
      group: "realtime",
      label: "Send a keep-alive on an idle live connection every (seconds, 1 to 120)",
      type: "NUMBER",
      value: 15,
      isPublic: false,
    },
    {
      key: "realtime_recheck_seconds",
      group: "realtime",
      label: "Re-check who may read a live connection every (seconds, 1 to 3600)",
      type: "NUMBER",
      value: 60,
      isPublic: false,
    },
    // M81 T81.9: the lowest price a top-up product may be given, by the
    // currency of the price. A JSON object in a TEXT value, as the active
    // locales are an array in one; empty is no floor at all.
    // Last, so no setting above moves in the panel.
    {
      key: "wallet_top_up_min_price",
      group: "wallet",
      label:
        "Lowest price of a top-up product, by currency, in minor units (a JSON object of currency codes to amounts)",
      type: "TEXT",
      value: "{}",
      isPublic: false,
    },
    // realtime — what a live connection may cost (M81 T81.4). A connection is
    // a resource a person holds for free, so each has a ceiling: how many one
    // person holds across every API process, how many one process holds at
    // all, how many topics one carries, and how long one lives before its
    // client is asked to come back. Read when a connection opens, so a change
    // holds the next one with no restart. Beside the two above in the panel's
    // group, and last here, so no setting above moves.
    {
      key: "realtime_max_connections_per_user",
      group: "realtime",
      label: "Live connections one person may hold at once (1 to 1000)",
      type: "NUMBER",
      value: 5,
      isPublic: false,
    },
    {
      key: "realtime_max_connections_per_process",
      group: "realtime",
      label: "Live connections one API process holds at most (1 to 100000)",
      type: "NUMBER",
      value: 2000,
      isPublic: false,
    },
    {
      key: "realtime_max_topics_per_connection",
      group: "realtime",
      label: "Topics one live connection may carry (1 to 16)",
      type: "NUMBER",
      value: 16,
      isPublic: false,
    },
    {
      key: "realtime_max_connection_minutes",
      group: "realtime",
      label: "End a live connection, to be reopened by its client, after (minutes, 1 to 1440)",
      type: "NUMBER",
      value: 60,
      isPublic: false,
    },
    // Read by code and offered nowhere until F-217; last, so no setting above moves.
    ...readSettingSpecs(),
    // F-522, last for the same reason: which document a checkout agrees to. The
    // order records the
    // document's current version and the buyer's acceptance of it; empty means
    // none, and the typed `consent_doc_version` above is all an order carries.
    {
      key: "checkout_terms_document",
      group: "legal",
      label: "Document a checkout agrees to (key; empty for none)",
      type: "TEXT",
      value: "terms",
      isPublic: false,
    },
    // Last in the list so no setting before it changes its position. How
    // precise a place the address form and checkout ask for (division
    // packs, decision 2). Read by the address check and served to the
    // storefront, which draws one list per level down to this one. A place with
    // nothing active below it is always precise enough, so a country whose
    // tree stops at its provinces is never a dead end.
    {
      key: "address_division_depth",
      group: "general",
      label: "How precise a place an address asks for",
      type: "SELECT",
      value: "CITY",
      config: {
        options: [
          { value: "PROVINCE", label: "Province" },
          { value: "CITY", label: "City" },
          { value: "NEIGHBOURHOOD", label: "Neighbourhood" },
        ],
      },
      isPublic: true,
    },
    // After the depth, for the same reason. Whether an address MUST name its
    // place down to that depth (B), or may (A, the default, so a client that
    // sends only text keeps working). A country whose tree stops above the
    // depth is never asked for a place.
    {
      key: "address_division_required",
      group: "general",
      label: "An address must name its place",
      type: "BOOLEAN",
      value: false,
      isPublic: true,
    },
    // #181 B2 (D-011 O2), last so no setting above moves: whether accepting an
    // invitation that carries a role opens `/admin`. An organisation may turn it
    // off for its own members; it cannot turn it on where the instance has not.
    {
      key: "organization_members_reach_admin",
      group: "security",
      label: "Members invited with a role can sign in to the back office",
      type: "BOOLEAN",
      value: true,
      isPublic: false,
    },
    // #182 C1 (D-011 O4), last so no setting above moves: how long a closed
    // helpdesk conversation is kept, with its messages. The policy's floor (30)
    // holds whatever is written here.
    {
      key: "helpdesk_retention_days",
      group: "helpdesk",
      label: "Days a closed helpdesk conversation is kept (30 or more)",
      type: "NUMBER",
      value: 730,
      config: { integer: true, min: 30 },
      isPublic: false,
    },
    // #182 C2 (D-011 §8.2), last so no setting above moves: who, besides an
    // overseer and the assignee, sees a conversation routed to no department.
    // `leads` keeps it to the organisation's department leads. Overridable per
    // organisation, as each organisation runs its own helpdesk.
    {
      key: "helpdesk_unrouted_visible_to",
      group: "helpdesk",
      label: "Who sees helpdesk conversations routed to no department",
      type: "SELECT",
      value: "agents",
      config: {
        options: [
          { value: "agents", label: "Every agent" },
          { value: "leads", label: "Department leads only" },
        ],
      },
      isPublic: false,
    },
    // #182 C7, last so no setting above moves: the forms whose submissions
    // open a helpdesk ticket, by id. Not every form is a request for help (a
    // newsletter sign-up, a survey), so none does until it is named. Per
    // organisation, as each organisation's forms and helpdesk are its own.
    {
      key: "helpdesk_intake_forms",
      group: "helpdesk",
      label: "Forms whose submissions open a helpdesk ticket (form ids, one per line)",
      type: "TEXTAREA",
      value: "",
      isPublic: false,
    },
    // #182 C6, last so no setting above moves: how long a guest's link to
    // their conversation opens it. A credential's lifetime, so the instance's
    // alone; a new link (an operator's re-send) starts a new one.
    {
      key: "helpdesk_guest_link_days",
      group: "helpdesk",
      label: "Days a helpdesk guest link opens its conversation",
      type: "NUMBER",
      value: 30,
      config: { integer: true, min: 1, max: 365 },
      isPublic: false,
    },
    // #182 C6: whether somebody with no account may open a ticket by giving an
    // address. Per organisation, as each organisation runs its own helpdesk.
    {
      key: "helpdesk_guest_tickets_enabled",
      group: "helpdesk",
      label: "Visitors without an account can open a helpdesk ticket",
      type: "BOOLEAN",
      value: true,
      isPublic: false,
    },
    // #182 C10 (D-011 §7.3), last so no setting above moves: how long an
    // agent's answer waits before the requester is emailed about it. Answers
    // inside the wait share one email, and none is sent for what the requester
    // has read meanwhile. Per organisation, as each runs its own helpdesk.
    {
      key: "helpdesk_email_delay_seconds",
      group: "helpdesk",
      label: "Seconds an agent's answer waits before the requester is emailed",
      type: "NUMBER",
      value: 120,
      config: { integer: true, min: 0, max: 3600 },
      isPublic: false,
    },
    // #182 C11 (`ticketing-product.md` §6, §8.2), last so no setting above
    // moves: how long a solved ticket waits for its requester before the
    // `helpdesk.auto-close` job closes it for good. Per organisation, as each
    // runs its own helpdesk.
    {
      key: "helpdesk_auto_close_days",
      group: "helpdesk",
      label: "Days a solved helpdesk ticket stays reopenable before it is closed",
      type: "NUMBER",
      value: 4,
      config: { integer: true, min: 1, max: 365 },
      isPublic: false,
    },
    // #182 C11: how long a pending ticket waits for its requester's answer
    // before `helpdesk.pending-auto-solve` marks it solved and tells them. 0
    // switches it off. Per organisation.
    {
      key: "helpdesk_pending_auto_solve_days",
      group: "helpdesk",
      label: "Days a pending helpdesk ticket waits for an answer before it is solved (0: never)",
      type: "NUMBER",
      value: 7,
      config: { integer: true, min: 0, max: 365 },
      isPublic: false,
    },
    // #183 D2 (shared-foundations §6), last so no setting above moves: whether
    // a person who signs in while their widget visitor token is presented has
    // that visitor, and its conversations, linked to their account. Only on a
    // widget whose identity mode is `instance_session`. Per organisation, as
    // each organisation's chat and its customers are its own.
    {
      key: "helpdesk_link_visitor_on_sign_in",
      group: "helpdesk",
      label: "Link a chat visitor's conversations to the account they sign in with",
      type: "BOOLEAN",
      value: true,
      isPublic: false,
    },
    // #183 D6 (livechat-product §5.4), last so no setting above moves: how
    // long a live chat may go with no message from either side before it ends,
    // and how long before that end the visitor is warned. Per organisation, as
    // each runs its own helpdesk.
    {
      key: "helpdesk_chat_idle_minutes",
      group: "helpdesk",
      label: "Minutes a live chat may go quiet before it ends",
      type: "NUMBER",
      value: 30,
      config: { integer: true, min: 2, max: 1440 },
      isPublic: false,
    },
    {
      key: "helpdesk_chat_idle_warning_minutes",
      group: "helpdesk",
      label: "Minutes before a quiet chat ends that the visitor is warned",
      type: "NUMBER",
      value: 5,
      config: { integer: true, min: 1, max: 60 },
      isPublic: false,
    },
    // #183 D6: how long after a chat ended a visitor's message still continues
    // the same conversation; after it the conversation closes.
    {
      key: "helpdesk_chat_reopen_minutes",
      group: "helpdesk",
      label: "Minutes after a chat ends that the visitor's message reopens it",
      type: "NUMBER",
      value: 60,
      config: { integer: true, min: 0, max: 1440 },
      isPublic: false,
    },
    // #183 D8 (livechat-product §7.1, D-011 §7.1 rule 6), last so no setting
    // above moves: whether an operator's push about a visitor's chat message
    // carries its first words. Off: the push says only how many are unread.
    // The instance's answer AND the organisation's must be on, so an
    // organisation can only turn on what the instance allows.
    {
      key: "helpdesk_push_preview",
      group: "helpdesk",
      label: "Show the first words of a visitor's chat message in an operator's push notification",
      type: "BOOLEAN",
      value: false,
      isPublic: false,
    },
    // What a guest gives a checkout to be reached by (#68), last so no
    // setting above moves. `email` by default,
    // so no instance changes; the storefront draws the field it names. `phone`
    // is typed and unproved, so a text to it is the shop's to pay for only where
    // the shop chose to take one.
    {
      key: "checkout_guest_contact",
      group: "commerce",
      label: "What a guest checkout asks for",
      type: "SELECT",
      value: "email",
      config: {
        options: [
          { value: "email", label: "An email" },
          { value: "phone", label: "A phone number" },
          { value: "either", label: "An email or a phone number" },
        ],
      },
      isPublic: true,
    },
    // Where the shop's own site takes a payment link (#348), last for the same
    // reason. Empty: the core serves no page, so a link is answered without an address.
    {
      // Beside `storefront_url`, and each organisation's own as that is.
      key: "payment_link_path",
      group: "seo",
      label: "Page of the shop's site that takes a payment link (e.g. /pay/{token})",
      type: "TEXT",
      value: "",
      isPublic: false,
    },
  ];
  return declared.map((spec, sortOrder) => ({ ...spec, sortOrder }));
}
