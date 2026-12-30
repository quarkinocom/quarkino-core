import type { SettingSpec } from "./setting-specs.js";
import { CHANNEL_KINDS } from "../notifications/channels/kinds.js";
import { CHANNEL_LIMIT_KEYS, limitKeyForKind } from "../notifications/limit-keys.js";

/**
 * Settings the code reads and that no screen offered (F-217).
 *
 * Each key was a constant in its reader with a default beside it, and no row,
 * so an operator could not see it in `GET /admin/settings` and could not set
 * it without knowing the key by heart. Every spec here carries the reader's
 * own default and the reader's own bounds, so declaring it changes nothing an
 * instance does until somebody writes a value; the number is read exactly as
 * it was read when the row was absent.
 *
 * A spec WITHOUT a value is deliberate: it is a setting whose absence means
 * something the reader derives (the environment's session lifetime, "no quiet
 * hours", "tracking is off"), and writing a number there would replace that.
 *
 * Which unit owns each row follows its group (`settingOwner`), and which keys a
 * company may answer differently follows `setting-overrides.ts`.
 */
type Declared = Omit<SettingSpec, "sortOrder">;

const whole = (min: number, max?: number): Record<string, unknown> => ({
  integer: true,
  min,
  ...(max === undefined ? {} : { max }),
});

const KIND_LIMIT_LABEL: Record<(typeof CHANNEL_LIMIT_KEYS)[number], string> = {
  notifications_channel_rate_per_window: "Sends one channel may make per window",
  notifications_channel_rate_window_seconds: "The rate window of a channel in seconds",
  notifications_channel_max_attempts: "Delivery attempts per message",
};

export function readSettingSpecs(): Declared[] {
  return [
    // --- sign-in (group `auth`, the instance's own) -------------------------------------
    {
      key: "auth_identifiers",
      group: "auth",
      label: "What a person may type to sign in (email, phone, username; comma-separated)",
      type: "TEXT",
      value: "email",
    },
    {
      key: "auth_methods",
      group: "auth",
      label: "Sign-in methods offered (otp, google, password; comma-separated)",
      type: "TEXT",
      value: "otp,google",
    },
    {
      key: "auth_required_identifiers",
      group: "auth",
      label: "What every account must have (email, phone; comma-separated)",
      type: "TEXT",
      value: "email",
    },
    {
      key: "auth_registration_open",
      group: "auth",
      label: "A first sign-in may create an account",
      type: "BOOLEAN",
      value: true,
    },
    {
      key: "auth_google_enabled",
      group: "auth",
      label: "Offer sign-in with Google",
      type: "BOOLEAN",
      value: true,
    },
    {
      key: "auth_identity_providers_creating_accounts",
      group: "auth",
      label: "Identity providers whose first sign-in may create an account (comma-separated keys)",
      type: "TEXT",
      value: "",
    },
    {
      key: "auth_account_merge",
      group: "auth",
      label: "Merge two accounts a person proves are theirs, without an operator",
      type: "SELECT",
      value: "off",
      config: {
        options: [
          { value: "off", label: "Off" },
          { value: "on_verified_identifier", label: "On a verified identifier" },
        ],
      },
    },
    {
      key: "auth_otp_identifiers",
      group: "auth",
      label: "Where a one-time code may be sent (email, phone; comma-separated)",
      type: "TEXT",
      value: "email",
    },
    {
      key: "auth_otp_code_length",
      group: "auth",
      label: "One-time code length (4 to 8 digits)",
      type: "NUMBER",
      value: 6,
      config: whole(4, 8),
    },
    {
      key: "auth_otp_code_ttl_seconds",
      group: "auth",
      label: "How long a one-time code is good for (60 to 900 seconds)",
      type: "NUMBER",
      value: 600,
      config: whole(60, 900),
    },
    {
      key: "auth_otp_resend_after_seconds",
      group: "auth",
      label: "Wait before another code may be asked for (0, or 30 to 300 seconds)",
      type: "NUMBER",
      value: 0,
    },
    {
      key: "auth_otp_max_attempts",
      group: "auth",
      label: "Tries a one-time code allows (3 to 10)",
      type: "NUMBER",
      value: 5,
      config: whole(3, 10),
    },
    {
      key: "auth_default_calling_code",
      group: "auth",
      label:
        "Country calling code for a phone number typed in its national form (digits, such as 98)",
      type: "TEXT",
      value: "",
    },
    {
      key: "auth_password_min_length",
      group: "auth",
      label: "Shortest password (8 to 256; it can be raised, never lowered below 8)",
      type: "NUMBER",
      value: 8,
      config: whole(8, 256),
    },
    {
      key: "auth_password_max_length",
      group: "auth",
      label: "Longest password (8 to 1024, and not below the shortest)",
      type: "NUMBER",
      value: 512,
      config: whole(8, 1024),
    },
    {
      key: "auth_password_require_classes",
      group: "auth",
      label: "A password needs a lower case letter, an upper case letter, a digit and a symbol",
      type: "BOOLEAN",
      value: false,
    },
    {
      key: "auth_password_reuse_window",
      group: "auth",
      label: "Previous passwords that may not be reused (0 to 24; 0 is no check)",
      type: "NUMBER",
      value: 0,
      config: whole(0, 24),
    },
    {
      key: "auth_password_expiry_days",
      group: "auth",
      label: "Days before a password must be changed (0 to 3650; 0 is never)",
      type: "NUMBER",
      value: 0,
      config: whole(0, 3650),
    },
    {
      key: "auth_password_breach_check",
      group: "auth",
      label: "Refuse a password that is known to be breached",
      type: "BOOLEAN",
      value: true,
    },
    // No value on either: an absent idle lifetime is the environment's
    // `REFRESH_TOKEN_TTL`, and a seeded number would replace it on upgrade.
    {
      key: "auth_session_idle_days",
      group: "auth",
      label: "Days an unused session stays good (1 to 365; empty is the environment's)",
      type: "NUMBER",
      config: whole(1, 365),
    },
    {
      key: "auth_session_max_days",
      group: "auth",
      label: "Days a session lasts whatever the activity (0, or 1 to 3650; empty is no end)",
      type: "NUMBER",
    },
    // D-014: long enough for a client that lost the answer to ask again.
    {
      key: "auth_refresh_reuse_seconds",
      group: "auth",
      label:
        "Seconds a rotated refresh token may be replayed for the same successor (0 to 60; 0 is off)",
      type: "NUMBER",
      value: 30,
      config: whole(0, 60),
    },

    // --- the metered providers: assist (group `automation`) -----------------------------
    {
      key: "automation_spend_alert_minor",
      group: "automation",
      label:
        "Alert ops when a month's assist spend passes this (minor units of the usage currency; 0 is never)",
      type: "NUMBER",
      value: 50_000,
      config: whole(0),
    },
    {
      key: "automation_usage_currency",
      group: "automation",
      label: "Currency the assist spend is reported in (three letters)",
      type: "TEXT",
      value: "EUR",
      config: { minLength: 3, maxLength: 3 },
    },
    {
      key: "automation_rate_alert_calls",
      group: "automation",
      label: "Alert ops when assist calls within the window pass this (1 or more)",
      type: "NUMBER",
      value: 200,
      config: whole(1),
    },
    {
      key: "automation_rate_alert_window_minutes",
      group: "automation",
      label: "The window of that alert (minutes, 1 or more)",
      type: "NUMBER",
      value: 10,
      config: whole(1),
    },
    {
      key: "automation_actor_calls_per_hour",
      group: "automation",
      label: "Assist calls one operator may make per action per hour",
      type: "NUMBER",
      value: 60,
      config: whole(0),
    },
    {
      key: "automation_instance_calls_per_hour",
      group: "automation",
      label: "Assist calls the whole instance may make per hour",
      type: "NUMBER",
      value: 600,
      config: whole(0),
    },
    {
      key: "automation_breaker_threshold",
      group: "automation",
      label: "Consecutive provider outages that open its breaker (1 or more)",
      type: "NUMBER",
      value: 5,
      config: whole(1),
    },
    {
      key: "automation_breaker_cooldown_seconds",
      group: "automation",
      label: "Seconds before an open breaker is probed again (1 or more)",
      type: "NUMBER",
      value: 300,
      config: whole(1),
    },
    {
      key: "bulk_translate_max_entries",
      group: "automation",
      label: "Most entries one bulk translation may select (1 or more)",
      type: "NUMBER",
      value: 50,
      config: whole(1),
    },
    {
      key: "automation_voice",
      group: "automation",
      label:
        "The voice assist writes in, for every language (up to 1000 characters; empty is the neutral voice)",
      type: "TEXTAREA",
      value: "",
      config: { maxLength: 1000 },
    },

    // --- the metered providers: messages (group `notifications`) ------------------------
    {
      key: "notifications_metered_kill_switch",
      group: "notifications",
      label: "Stop every metered channel at once",
      type: "BOOLEAN",
      value: false,
    },
    {
      key: "notifications_spend_alert_minor",
      group: "notifications",
      label:
        "Alert ops when a month's message spend passes this (minor units of the usage currency; 0 is never)",
      type: "NUMBER",
      value: 50_000,
      config: whole(0),
    },
    {
      key: "notifications_usage_currency",
      group: "notifications",
      label: "Currency the message spend is reported in (three letters)",
      type: "TEXT",
      value: "EUR",
      config: { minLength: 3, maxLength: 3 },
    },
    {
      key: "notifications_rate_alert_sends",
      group: "notifications",
      label: "Alert ops when sends within the window pass this (1 or more)",
      type: "NUMBER",
      value: 500,
      config: whole(1),
    },
    {
      key: "notifications_rate_alert_window_minutes",
      group: "notifications",
      label: "The window of that alert (minutes, 1 or more)",
      type: "NUMBER",
      value: 10,
      config: whole(1),
    },
    // No value on the three channel overrides: empty is what the channel's own
    // plugin declares.
    {
      key: "notifications_channel_rate_per_window",
      group: "notifications",
      label: "Sends one channel may make per window (empty is what its plugin declares)",
      type: "NUMBER",
      config: whole(1),
    },
    {
      key: "notifications_channel_rate_window_seconds",
      group: "notifications",
      label: "The rate window of a channel in seconds (empty is what its plugin declares)",
      type: "NUMBER",
      config: whole(1),
    },
    {
      key: "notifications_channel_max_attempts",
      group: "notifications",
      label: "Delivery attempts per message (empty is what its plugin declares)",
      type: "NUMBER",
      config: whole(1),
    },
    // The same three, for one kind of channel (F-543): the kind's own wins over
    // the one above, so raising the `chat` kind's rate leaves an SMS gateway's.
    ...CHANNEL_KINDS.flatMap((kind) =>
      CHANNEL_LIMIT_KEYS.map((base) => ({
        key: limitKeyForKind(base, kind),
        group: "notifications",
        label: `${KIND_LIMIT_LABEL[base]} — for the ${kind} kind only (empty is the setting above)`,
        type: "NUMBER" as const,
        config: whole(1),
      })),
    ),
    {
      key: "notifications_breaker_threshold",
      group: "notifications",
      label: "Consecutive channel outages that open its breaker (1 or more)",
      type: "NUMBER",
      value: 5,
      config: whole(1),
    },
    {
      key: "notifications_breaker_cooldown_seconds",
      group: "notifications",
      label: "Seconds before an open breaker is probed again (1 or more)",
      type: "NUMBER",
      value: 300,
      config: whole(1),
    },
    {
      key: "notifications_quiet_hours_start",
      group: "notifications",
      label: "Hour a reminder-free night begins (0 to 23; empty is no quiet hours)",
      type: "NUMBER",
      config: whole(0, 23),
    },
    {
      key: "notifications_quiet_hours_end",
      group: "notifications",
      label: "Hour it ends (0 to 23; empty is no quiet hours)",
      type: "NUMBER",
      config: whole(0, 23),
    },
    {
      key: "notifications_quiet_hours_timezone",
      group: "notifications",
      label: "Time zone the quiet hours are told in (an IANA name)",
      type: "TEXT",
      value: "UTC",
    },
    {
      key: "notifications_reminder_cap_per_window",
      group: "notifications",
      label: "Reminders one person may be sent per window (1 or more)",
      type: "NUMBER",
      value: 3,
      config: whole(1),
    },
    {
      key: "notifications_reminder_cap_window_hours",
      group: "notifications",
      label: "That window in hours (1 or more)",
      type: "NUMBER",
      value: 24,
      config: whole(1),
    },
    // No value: empty is "tracking is off", because an instance not told its own
    // public address cannot mint a link anybody could follow.
    {
      key: "notifications_tracking_base_url",
      group: "notifications",
      label: "Public address tracking links are built on (empty turns tracking off)",
      type: "URL",
    },

    // --- seo -----------------------------------------------------------------------------
    {
      key: "not_found_max_paths",
      group: "seo",
      label: "Distinct broken addresses collected before the sweep runs (10 or more)",
      type: "NUMBER",
      value: 5_000,
      config: whole(10),
    },
    {
      key: "not_found_resurface_after_hits",
      group: "seo",
      label: "Hits that bring a dismissed broken address back to the queue (0 is never)",
      type: "NUMBER",
      value: 0,
      config: whole(0),
    },
    {
      key: "redirect_allowed_hosts",
      group: "seo",
      label: "External hosts a redirect may point at (one per line or comma-separated)",
      type: "TEXTAREA",
      value: "",
    },

    // --- media and security --------------------------------------------------------------
    {
      key: "orphan_asset_grace_days",
      group: "media",
      label: "Days a file must have been unused before it counts as an orphan (1 or more)",
      type: "NUMBER",
      value: 7,
      config: whole(1),
    },
    {
      key: "export_file_retention_days",
      group: "security",
      label: "Days a generated export file stays collectable (1 or more)",
      type: "NUMBER",
      value: 7,
      config: whole(1),
    },
    {
      key: "impersonation_notify_customer",
      group: "security",
      label: "Tell a customer that support signed in as them",
      type: "BOOLEAN",
      value: true,
    },
    {
      key: "support_read_retention_days",
      group: "security",
      label: "Days the record of an operator viewing somebody's data is kept (1 or more)",
      type: "NUMBER",
      value: 90,
      config: whole(1),
    },

    // --- visits and reactions -------------------------------------------------------------
    {
      key: "visit_dedupe_window_minutes",
      group: "visits",
      label:
        "Minutes one reader counts once for a piece (1 or more, and not beyond the salt rotation)",
      type: "NUMBER",
      value: 720,
      config: whole(1, 525_600),
    },
    {
      key: "visit_salt_rotation_days",
      group: "visits",
      label: "Days an anonymous visitor's hash stays reproducible (1 to 365)",
      type: "NUMBER",
      value: 30,
      config: whole(1, 365),
    },
    {
      key: "visit_aggregation_batch_days",
      group: "visits",
      label: "Days one aggregation run may fold (1 to 90)",
      type: "NUMBER",
      value: 7,
      config: whole(1, 90),
    },
    {
      key: "visit_trending_window_days",
      group: "visits",
      label: 'Days "trending" looks back over (1 to 90, and not beyond the retention)',
      type: "NUMBER",
      value: 7,
      config: whole(1, 90),
    },
    {
      key: "visit_retention_days",
      group: "visits",
      label: "Days a raw visit row is kept (1 or more)",
      type: "NUMBER",
      value: 90,
      config: whole(1),
    },
    {
      key: "engagement_reactions_per_minute",
      group: "ugc",
      label: "Reactions one reader may leave per minute (1 to 10000)",
      type: "NUMBER",
      value: 20,
      config: whole(1, 10_000),
    },

    // --- commerce ---------------------------------------------------------------------------
    {
      key: "commerce_exchange_rate_stale_alert",
      group: "commerce",
      label: "Alert ops when an exchange rate has gone stale",
      type: "BOOLEAN",
      value: false,
    },
    {
      key: "commerce_tax_rate_expiring_alert",
      group: "commerce",
      label: "Alert ops when a tax rate is about to end with no successor",
      type: "BOOLEAN",
      value: false,
    },
    {
      key: "commerce_tax_rate_expiring_days",
      group: "commerce",
      label: "Days ahead that alert looks (1 or more)",
      type: "NUMBER",
      value: 30,
      config: whole(1),
    },
    {
      key: "commerce_stock_drift_alert",
      group: "commerce",
      label: "Alert ops when counted stock and recorded stock drift apart",
      type: "BOOLEAN",
      value: false,
    },
    {
      key: "commerce_stock_low_alert",
      group: "commerce",
      label: "Alert ops when a product runs low",
      type: "BOOLEAN",
      value: false,
    },
    {
      key: "commerce_shipping_rate_unquotable_alert",
      group: "commerce",
      label: "Alert ops when a shipping method cannot quote a rate",
      type: "BOOLEAN",
      value: false,
    },
    {
      key: "commerce_sale_rules_changed_alert",
      group: "commerce",
      label: "Alert ops when the sale rules are changed",
      type: "BOOLEAN",
      value: false,
    },
    {
      key: "commerce_discretionary_discount_alert",
      group: "commerce",
      label: "Alert ops when an operator gives a discretionary discount",
      type: "BOOLEAN",
      value: false,
    },
    {
      key: "membership_dunning_attempts",
      group: "commerce",
      label: "Renewal attempts in all, the first included (1 or more)",
      type: "NUMBER",
      value: 4,
      config: whole(1),
    },
    {
      key: "membership_dunning_spacing_days",
      group: "commerce",
      label:
        "Days to wait before each further renewal attempt (comma-separated whole numbers; the last repeats)",
      type: "TEXT",
      value: "2,4,7",
    },
    {
      key: "membership_grace_days",
      group: "commerce",
      label: "Days a lapsed membership keeps its access (0 or more)",
      type: "NUMBER",
      value: 14,
      config: whole(0),
    },
    {
      key: "membership_lapse_threshold_days",
      group: "commerce",
      label: "Days unpaid before a membership lapses (0 or more)",
      type: "NUMBER",
      value: 30,
      config: whole(0),
    },
    {
      key: "membership_charge_notice_days",
      group: "commerce",
      label: "Days before a renewal charge that the member is told of it (0 or more)",
      type: "NUMBER",
      value: 3,
      config: whole(0),
    },
    {
      key: "membership_allowance_low_percent",
      group: "commerce",
      label: "Tell a member their allowance is running low at this percentage left (0 to 100)",
      type: "NUMBER",
      value: 20,
      config: whole(0, 100),
    },
    {
      key: "waitlist_claim_window_hours",
      group: "commerce",
      label: "Hours a notified waiter may claim the piece (1 or more)",
      type: "NUMBER",
      value: 24,
      config: whole(1),
    },
    {
      key: "inventory_serial_verification_enabled",
      group: "commerce",
      label: "Anyone may check a serial number is genuine (public)",
      type: "BOOLEAN",
      value: false,
    },
    {
      key: "inventory_serial_verification_fields",
      group: "commerce",
      label:
        'What that check tells beyond "genuine" (productTitle, condition, acquiredAt, state; comma-separated)',
      type: "TEXT",
      value: "",
    },
    {
      key: "report_source",
      group: "commerce",
      label: "Where the tax report reads its figures from",
      type: "SELECT",
      value: "orders",
      config: {
        options: [
          { value: "orders", label: "Orders" },
          { value: "documents", label: "Fiscal documents" },
        ],
      },
    },
    {
      key: "best_selling_window_days",
      group: "commerce",
      label: "Days of paid orders the best-selling sort counts (1 to 365)",
      type: "NUMBER",
      value: 90,
      config: whole(1, 365),
    },
    {
      key: "order_number_format",
      group: "commerce",
      label: "How new orders are numbered",
      type: "SELECT",
      value: "digits",
      config: {
        options: [
          { value: "digits", label: "Eight random digits, easy to read out and type" },
          { value: "sequence", label: "The prefix, the year, a running count and five characters" },
        ],
      },
    },
    {
      key: "order_number_prefix",
      group: "commerce",
      label:
        "Prefix of an order number with a running count (capital letters, digits and hyphens); eight-digit numbers have none",
      type: "TEXT",
      value: "ORD",
      config: { maxLength: 20 },
    },
    // #158 G: off until an operator who has read the orphan report turns it on.
    {
      key: "media_orphan_purge_enabled",
      group: "media",
      label: "Delete unused public files past the orphan grace period, a batch a day",
      type: "BOOLEAN",
      value: false,
    },
    // #158 E: how long a signed link to a private file is good for.
    {
      key: "media_private_link_ttl_seconds",
      group: "media",
      label: "How long a link to a private file is good for (30 to 600 seconds)",
      type: "NUMBER",
      value: 120,
      config: whole(30, 600),
    },
  ];
}
