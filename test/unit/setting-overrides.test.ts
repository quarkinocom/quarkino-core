import { describe, expect, it } from "vitest";
import {
  INSTANCE_ONLY_GROUPS,
  INSTANCE_ONLY_KEYS,
  instanceOnlyReason,
  isOverridable,
} from "../../src/services/settings/setting-overrides.js";
import { shippedSettings } from "../helpers/shipped-settings.js";

/**
 * Which settings an organisation may override (#153).
 *
 * The owner chose an OPT-OUT model (2026-08-26): a key is overridable unless it
 * is denied. That is flexible and it has one real cost — a setting added next
 * year becomes tenant-overridable without anybody deciding it should. This file
 * is where that cost is paid. The overridable set is PINNED, so a new key
 * arrives as a line in this diff and adding it is an act rather than a silence.
 *
 * If you are here because this test failed after adding a setting: decide
 * whether a tenant may answer it differently. If yes, add it to the list below.
 * If no, add it to `INSTANCE_ONLY_KEYS` (or its group) with the reason.
 */

/**
 * Every key the install writes, from the shipped rows (`shippedSettings`).
 *
 * 🔴 This read the seed's SOURCE, and first ONE file of three (#812): the
 * whole `security` group, `security_captcha_secret` among it, was
 * tenant-overridable and nothing said so. Reading the rows instead of the text
 * closed the last gap the text left: two security keys the pattern never
 * reached (M71 T71.3).
 */
const SEEDED = await shippedSettings();

describe("the override classification (#153)", () => {
  it("denies a whole group, and every key in it", () => {
    expect(isOverridable("reserve_enabled", "commerce")).toBe(false);
    expect(isOverridable("anything_at_all", "instance")).toBe(false);
    expect(instanceOnlyReason("reserve_enabled", "commerce")).toContain("one shop");
  });

  it("denies individual keys inside groups that are otherwise open", () => {
    expect(isOverridable("seo_default_title", "seo")).toBe(true);
    // Each storefront key is answered with its own robots.txt and sitemap.
    expect(isOverridable("robots_disallow", "seo")).toBe(true);
    // #1106 — a public request names its shop now, so a shop's address is its
    // own. It was denied only because no request could choose between two.
    expect(isOverridable("storefront_url", "seo")).toBe(true);
    // `ugc` moderation is a tenant's business; the anti-automation cost is not.
    expect(isOverridable("ugc_banned_words", "ugc")).toBe(true);
    expect(isOverridable("ugc_pow_bits", "ugc")).toBe(false);
  });

  it("keeps to the instance every key whose value has a rule of its own, but one (#356)", () => {
    // The rules `settings.service.ts` holds a value to beyond its type. Each of
    // these keys is refused inside an organisation, so an override cannot go
    // round its rule; the payment link's page is each shop's own, and is held to
    // it there (`test/endpoint/admin/setting-overrides.test.ts`).
    const ruled =
      /^(auth_(otp_(identifiers|code_length|code_ttl_seconds|resend_after_seconds|max_attempts)|default_calling_code|password_(min|max)_length|session_(idle|max)_days)|client_versions|i18n_(active_locales|default_locale)|term_path_pattern|payment_link_path)$/;
    const keys = SEEDED.filter((row) => ruled.test(row.key));
    expect(keys).toHaveLength(15);
    expect(keys.filter((row) => isOverridable(row.key, row.group)).map((row) => row.key)).toEqual([
      "payment_link_path",
    ]);
  });

  it("gives a reason for every denial — an unexplained one reads as an oversight", () => {
    for (const [group, reason] of Object.entries(INSTANCE_ONLY_GROUPS)) {
      expect(reason.length, `group ${group}`).toBeGreaterThan(30);
    }
    for (const [key, reason] of Object.entries(INSTANCE_ONLY_KEYS)) {
      expect(reason.length, `key ${key}`).toBeGreaterThan(20);
    }
  });

  it("names the two the owner asked for by name", () => {
    // The issue's own examples: branding, and notification recipients.
    expect(isOverridable("logo", "branding")).toBe(true);
    expect(isOverridable("primary_color", "branding")).toBe(true);
    expect(isOverridable("lead_notification_emails", "notifications")).toBe(true);
    // And the one that reverses an earlier ruling, decided 2026-08-26.
    expect(isOverridable("ops_notification_emails", "notifications")).toBe(true);
  });

  it("classifies every seeded key, and the overridable set is PINNED", () => {
    const overridable = SEEDED.filter((s) => isOverridable(s.key, s.group))
      .map((s) => s.key)
      .sort();

    // Read this list before changing it. Each entry is a key a company may
    // answer differently from the instance.
    //
    // M40 raised it from 29 to 35. The six additions are the rest of the
    // SELLER IDENTITY a fiscal document stores as values, plus the retention
    // period — and they follow a ruling this list already made: `legal_name`,
    // `legal_address` and `vat_number` were overridable before M40 existed,
    // because a company billing through the instance answers them for itself.
    // The postal code, city, country, telephone and registration number are the
    // same fact in more columns, and the retention period is jurisdictional in
    // exactly the way the address is.
    //
    // M67 raises it from 35 to 36 with `warranty_months` (T67.6 AC 9), on the
    // same ruling: how long a shop covers what it sells is a COMMERCIAL PROMISE
    // it makes to its own customers, not an instance constant. A shop selling
    // appliances and one selling jewellery do not owe the same cover, and the
    // registration is dated from the order, so a company answering this
    // differently changes only what it itself is bound to.
    // #812 raises it from 36 to 42, and not one of the six is a new setting.
    // The parser above read ONE seed file of three, so `notifications.ts`'s
    // five keys and `security.ts`'s sixteen had never been classified at all:
    // they were overridable by omission, `security_captcha_secret` among them.
    //
    // Fourteen of the sixteen are now denied BY KEY — everything that governs
    // signing in, plus the CAPTCHA pair and the WebAuthn pair. Not by group:
    // 🔴 the first attempt denied `security` wholesale and two existing tests
    // said no. `setting-reader-overlay.test.ts` records the group as
    // deliberately overridable with `security_data_export_ttl_hours` denied
    // inside it, and `export-quota.test.ts` asserts the export ceiling is per
    // organisation on purpose (D56.1/D56.2). Both decisions predate this issue
    // and both survive it.
    //
    // So the six that arrive are: the three notification keys, which are what
    // the overlay is FOR in `setting-overrides.ts`'s own words — "the back
    // office and the messages it sends" — the export quota pair, and
    // `security_trusted_device_days`, which a tenant may answer because it is
    // about a device it has already decided to trust.
    //
    // #1106 raises it from 42 to 43 with `storefront_url`. It was denied only
    // because no public request could say which shop it was for; one can now,
    // and a shop's links carry its own address.
    //
    // #181 B2 raises it from 43 to 44 with `organization_members_reach_admin`
    // (D-011 O2). An organisation may refuse its members the back office; the
    // reader requires the instance's answer AND the organisation's, so an
    // override can only narrow (`admin-reach.service.ts`).
    //
    // #182 C2 raises it from 44 to 45 with `helpdesk_unrouted_visible_to`
    // (D-011 §8.2). Each organisation runs its own helpdesk with its own teams,
    // so whether its agents see what is routed to no team is its answer; the
    // operator scope reads it for the acting organisation (`operator-scope.ts`).
    //
    // #182 C7 raises it from 45 to 46 with `helpdesk_intake_forms`. Forms are
    // an organisation's own, so which of them open a ticket in its helpdesk is
    // its answer; the intake reads it for the form's organisation.
    //
    // #182 C6 raises it from 46 to 47 with `helpdesk_guest_tickets_enabled`.
    // Whether a visitor with no account may open a ticket is the organisation's
    // answer; the guest intake reads it for the ticket's organisation. Its
    // sibling `helpdesk_guest_link_days` is a credential's lifetime and stays
    // the instance's.
    //
    // #281 raises it from 47 to 48 with `storefront_return_origins`: the other origins a shop's payers
    // may be sent back to, which is the shop's to name as its address is.
    //
    // #182 C10 raises it from 48 to 49 with `helpdesk_email_delay_seconds`.
    // How long an agent's answer waits before the requester is emailed is the
    // organisation's own pace of work; the requester email reads it for the
    // conversation's organisation.
    //
    // #182 C11 raises it from 48 to 50 with `helpdesk_auto_close_days` and
    // `helpdesk_pending_auto_solve_days`. How long a solved ticket stays
    // reopenable, and how long a pending one waits for its requester, are each
    // organisation's own way of working; the two jobs read them for the
    // ticket's organisation.
    //
    // #183 D2 raises it from 50 to 51 with `helpdesk_link_visitor_on_sign_in`.
    // Whether a chat visitor who signs in is linked to their account is the
    // widget organisation's answer, as its chat and its customers are its own;
    // the link reads it for the widget's organisation.
    //
    // #183 D6 raises it from 51 to 54 with `helpdesk_chat_idle_minutes`,
    // `helpdesk_chat_idle_warning_minutes` and `helpdesk_chat_reopen_minutes`.
    // How long a live chat may go quiet, how early its visitor is warned, and
    // how long after its end a message continues it are the organisation's own
    // service promise to its visitors; the idle sweep and the reopen read them
    // for the chat's organisation (`chat/lifecycle/settings.ts`).
    //
    // #183 D8 raises it from 54 to 55 with `helpdesk_push_preview`. Whether
    // an operator's push carries a visitor's first words is the organisation's
    // answer about its own visitors' words; the reader requires the instance's
    // answer AND the organisation's, so an override can only narrow
    // (`notify/attention.ts`).
    //
    // F-420 adds `robots_allow` and `robots_disallow`: each storefront is answered with its own
    // robots.txt and its own sitemap, which follows that list.
    expect(overridable).toEqual([
      "contact_email",
      "contact_phone",
      "copyright_text",
      "default_locale",
      "export_quota_period_days",
      "export_quota_rows",
      "favicon",
      "font_family",
      "governing_law",
      "helpdesk_auto_close_days",
      "helpdesk_chat_idle_minutes",
      "helpdesk_chat_idle_warning_minutes",
      "helpdesk_chat_reopen_minutes",
      "helpdesk_email_delay_seconds",
      "helpdesk_guest_tickets_enabled",
      "helpdesk_intake_forms",
      "helpdesk_link_visitor_on_sign_in",
      "helpdesk_pending_auto_solve_days",
      "helpdesk_push_preview",
      "helpdesk_unrouted_visible_to",
      "i18n_missing_default_locale_alert",
      "i18n_ops_locale",
      "instagram_url",
      "lead_notification_emails",
      "legal_address",
      "legal_city",
      "legal_country_code",
      "legal_document_retention_years",
      "legal_name",
      "legal_phone",
      "legal_postal_code",
      "logo",
      "og_image",
      "ops_notification_emails",
      "organization_members_reach_admin",
      "payment_link_path",
      "pinterest_url",
      "primary_color",
      "registration_number",
      "robots_allow",
      "robots_disallow",
      "secondary_color",
      "security_trusted_device_days",
      "seo_default_description",
      "seo_default_og_image",
      "seo_default_title",
      "seo_title_template",
      "seo_twitter_handle",
      "site_title",
      "storefront_return_origins",
      "storefront_url",
      "tagline",
      "text_direction",
      "tiktok_url",
      "ugc_banned_words",
      "ugc_max_links",
      "ugc_report_threshold",
      "vat_number",
      // F-217: the trending window is read through `getVisitConfig(organization)`, which
      // `setting-reader-overlay.test.ts` holds to the overlay, so it stays overridable.
      "visit_trending_window_days",
      "warranty_months",
    ]);
  });

  it("keeps the install tier and the shop's own rules out of it", () => {
    const denied = SEEDED.filter((s) => !isOverridable(s.key, s.group)).map((s) => s.key);
    for (const key of [
      "instance_display_name",
      "i18n_active_locales",
      "shipping_vat_inclusive",
      "reserve_enabled",
      "payments_default_provider",
      "wallet_auto_provision",
      "gated_download_ttl_hours",
      "case_tracking_prefix",
      "revalidate_webhook_url",
      "content_version_keep",
      "consent_doc_version",
      "checkout_terms_document",
      // One public site, one URL shape (M61 T61.5) — and switching standards
      // already costs two vintages of slug; per-tenant would multiply that.
      "slug_transliteration",
      // An app is a client of the instance (M80 T80.12): one tenant raising its
      // minimum version would lock out every other tenant's users.
      "client_versions",
      "maintenance_message",
    ]) {
      expect(denied, `${key} must stay with the instance`).toContain(key);
    }
  });

  it("reads the whole registry, so the pin above is not vacuous", () => {
    expect(SEEDED.length).toBeGreaterThan(50);
    expect(SEEDED.map((s) => s.key)).toContain("site_title");
  });
});
