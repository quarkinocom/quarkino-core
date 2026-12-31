/** English catalogue: the settings' labels, option labels and group headings (#20 D14). */
export const enKernelSettingLabels: Readonly<Record<string, string>> = {
  "kernel_setting.address_division_depth.label": "How precise a place an address asks for",
  "kernel_setting.address_division_depth.option.CITY": "City",
  "kernel_setting.address_division_depth.option.NEIGHBOURHOOD": "Neighbourhood",
  "kernel_setting.address_division_depth.option.PROVINCE": "Province",
  "kernel_setting.address_division_required.label": "An address must name its place",
  "kernel_setting.auth_account_merge.label":
    "Merge two accounts a person proves are theirs, without an operator",
  "kernel_setting.auth_account_merge.option.off": "Off",
  "kernel_setting.auth_account_merge.option.on_verified_identifier": "On a verified identifier",
  "kernel_setting.auth_default_calling_code.label":
    "Country calling code for a phone number typed in its national form (digits, such as 98)",
  "kernel_setting.auth_google_enabled.label": "Offer sign-in with Google",
  "kernel_setting.auth_identifiers.label":
    "What a person may type to sign in (email, phone, username; comma-separated)",
  "kernel_setting.auth_identity_providers_creating_accounts.label":
    "Identity providers whose first sign-in may create an account (comma-separated keys)",
  "kernel_setting.auth_methods.label":
    "Sign-in methods offered (otp, google, password; comma-separated)",
  "kernel_setting.auth_otp_code_length.label": "One-time code length (4 to 8 digits)",
  "kernel_setting.auth_otp_code_ttl_seconds.label":
    "How long a one-time code is good for (60 to 900 seconds)",
  "kernel_setting.auth_otp_identifiers.label":
    "Where a one-time code may be sent (email, phone; comma-separated)",
  "kernel_setting.auth_otp_max_attempts.label": "Tries a one-time code allows (3 to 10)",
  "kernel_setting.auth_otp_resend_after_seconds.label":
    "Wait before another code may be asked for (0, or 30 to 300 seconds)",
  "kernel_setting.auth_password_breach_check.label":
    "Refuse a password that is known to be breached",
  "kernel_setting.auth_password_expiry_days.label":
    "Days before a password must be changed (0 to 3650; 0 is never)",
  "kernel_setting.auth_password_max_length.label":
    "Longest password (8 to 1024, and not below the shortest)",
  "kernel_setting.auth_password_min_length.label":
    "Shortest password (8 to 256; it can be raised, never lowered below 8)",
  "kernel_setting.auth_password_require_classes.label":
    "A password needs a lower case letter, an upper case letter, a digit and a symbol",
  "kernel_setting.auth_password_reuse_window.label":
    "Previous passwords that may not be reused (0 to 24; 0 is no check)",
  "kernel_setting.auth_refresh_reuse_seconds.label":
    "Seconds a rotated refresh token may be replayed for the same successor (0 to 60; 0 is off)",
  "kernel_setting.auth_registration_open.label": "A first sign-in may create an account",
  "kernel_setting.auth_required_identifiers.label":
    "What every account must have (email, phone; comma-separated)",
  "kernel_setting.auth_session_idle_days.label":
    "Days an unused session stays good (1 to 365; empty is the environment's)",
  "kernel_setting.auth_session_max_days.label":
    "Days a session lasts whatever the activity (0, or 1 to 3650; empty is no end)",
  "kernel_setting.checkout_terms_document.label":
    "Document a checkout agrees to (key; empty for none)",
  "kernel_setting.client_versions.label":
    "Client versions (one per line: id, minimum, recommended, store URL)",
  "kernel_setting.consent_doc_version.label":
    "Current Terms/Privacy version (snapshotted on orders)",
  "kernel_setting.contact_email.label": "Contact email",
  "kernel_setting.contact_phone.label": "Contact phone",
  "kernel_setting.copyright_text.label": "Copyright",
  "kernel_setting.default_locale.label": "Default locale",
  "kernel_setting.exchange_rate_max_age_days.label": "Warn when a rate is older than (days)",
  "kernel_setting.exchange_rate_provider.label": "Exchange-rate source",
  "kernel_setting.exchange_rate_provider.option.ecb": "European Central Bank (daily)",
  "kernel_setting.exchange_rate_provider.option.manual": "Entered by an admin",
  "kernel_setting.export_file_retention_days.label":
    "Days a generated export file stays collectable (1 or more)",
  "kernel_setting.favicon.label": "Favicon",
  "kernel_setting.font_family.label": "Primary font family",
  "kernel_setting.gated_download_bind_ip.label": "Bind a gated download link to the requester's IP",
  "kernel_setting.gated_download_ttl_hours.label": "Gated download link lifetime (hours)",
  "kernel_setting.governing_law.label": "Governing law",
  "kernel_setting.group.auth": "Sign-in",
  "kernel_setting.group.branding": "Branding",
  "kernel_setting.group.clients": "Clients",
  "kernel_setting.group.commerce": "Commerce",
  "kernel_setting.group.contact": "Contact",
  "kernel_setting.group.general": "General",
  "kernel_setting.group.instance": "Instance",
  "kernel_setting.group.legal": "Legal",
  "kernel_setting.group.locales": "Languages",
  "kernel_setting.group.media": "Media",
  "kernel_setting.group.notifications": "Notifications",
  "kernel_setting.group.realtime": "Live connections",
  "kernel_setting.group.security": "Security",
  "kernel_setting.group.social": "Social",
  "kernel_setting.i18n_active_locales.label":
    "Active locales (JSON array of enabled language codes)",
  "kernel_setting.i18n_default_locale.label": "Default locale (must be one of the active locales)",
  "kernel_setting.impersonation_notify_customer.label":
    "Tell a customer that support signed in as them",
  "kernel_setting.instagram_url.label": "Instagram",
  "kernel_setting.instance_calendar.label": "Instance calendar",
  "kernel_setting.instance_calendar.option.gregory": "Gregorian",
  "kernel_setting.instance_calendar.option.persian": "Persian (Jalali)",
  "kernel_setting.instance_display_name.label": "Instance display name (developer/owner only)",
  "kernel_setting.legal_address.label": "Registered address (for invoices)",
  "kernel_setting.legal_city.label": "City",
  "kernel_setting.legal_country_code.label": "Country code",
  "kernel_setting.legal_document_retention_years.label": "Keep fiscal documents for (years)",
  "kernel_setting.legal_name.label": "Legal name",
  "kernel_setting.legal_phone.label": "Telephone",
  "kernel_setting.legal_postal_code.label": "Postal code",
  "kernel_setting.logo.label": "Logo",
  "kernel_setting.maintenance_message.label": "Maintenance notice shown by clients (blank = none)",
  "kernel_setting.media_orphan_purge_enabled.label":
    "Delete unused public files past the orphan grace period, a batch a day",
  "kernel_setting.media_private_link_ttl_seconds.label":
    "How long a link to a private file is good for (30 to 600 seconds)",
  "kernel_setting.media_scan_enabled.label": "Scan uploaded files for malware before serving them",
  "kernel_setting.media_scan_host.label": "Virus scanner host (ClamAV)",
  "kernel_setting.media_scan_port.label": "Virus scanner port (ClamAV)",
  "kernel_setting.notifications_breaker_cooldown_seconds.label":
    "Seconds before an open breaker is probed again (1 or more)",
  "kernel_setting.notifications_breaker_threshold.label":
    "Consecutive channel outages that open its breaker (1 or more)",
  "kernel_setting.notifications_channel_max_attempts.label":
    "Delivery attempts per message (empty is what its plugin declares)",
  "kernel_setting.notifications_channel_max_attempts_chat.label":
    "Delivery attempts per message — for the chat kind only (empty is the setting above)",
  "kernel_setting.notifications_channel_max_attempts_email.label":
    "Delivery attempts per message — for the email kind only (empty is the setting above)",
  "kernel_setting.notifications_channel_max_attempts_inbox.label":
    "Delivery attempts per message — for the inbox kind only (empty is the setting above)",
  "kernel_setting.notifications_channel_max_attempts_push.label":
    "Delivery attempts per message — for the push kind only (empty is the setting above)",
  "kernel_setting.notifications_channel_max_attempts_sms.label":
    "Delivery attempts per message — for the sms kind only (empty is the setting above)",
  "kernel_setting.notifications_channel_rate_per_window.label":
    "Sends one channel may make per window (empty is what its plugin declares)",
  "kernel_setting.notifications_channel_rate_per_window_chat.label":
    "Sends one channel may make per window — for the chat kind only (empty is the setting above)",
  "kernel_setting.notifications_channel_rate_per_window_email.label":
    "Sends one channel may make per window — for the email kind only (empty is the setting above)",
  "kernel_setting.notifications_channel_rate_per_window_inbox.label":
    "Sends one channel may make per window — for the inbox kind only (empty is the setting above)",
  "kernel_setting.notifications_channel_rate_per_window_push.label":
    "Sends one channel may make per window — for the push kind only (empty is the setting above)",
  "kernel_setting.notifications_channel_rate_per_window_sms.label":
    "Sends one channel may make per window — for the sms kind only (empty is the setting above)",
  "kernel_setting.notifications_channel_rate_window_seconds.label":
    "The rate window of a channel in seconds (empty is what its plugin declares)",
  "kernel_setting.notifications_channel_rate_window_seconds_chat.label":
    "The rate window of a channel in seconds — for the chat kind only (empty is the setting above)",
  "kernel_setting.notifications_channel_rate_window_seconds_email.label":
    "The rate window of a channel in seconds — for the email kind only (empty is the setting above)",
  "kernel_setting.notifications_channel_rate_window_seconds_inbox.label":
    "The rate window of a channel in seconds — for the inbox kind only (empty is the setting above)",
  "kernel_setting.notifications_channel_rate_window_seconds_push.label":
    "The rate window of a channel in seconds — for the push kind only (empty is the setting above)",
  "kernel_setting.notifications_channel_rate_window_seconds_sms.label":
    "The rate window of a channel in seconds — for the sms kind only (empty is the setting above)",
  "kernel_setting.notifications_metered_kill_switch.label": "Stop every metered channel at once",
  "kernel_setting.notifications_quiet_hours_end.label":
    "Hour it ends (0 to 23; empty is no quiet hours)",
  "kernel_setting.notifications_quiet_hours_start.label":
    "Hour a reminder-free night begins (0 to 23; empty is no quiet hours)",
  "kernel_setting.notifications_quiet_hours_timezone.label":
    "Time zone the quiet hours are told in (an IANA name)",
  "kernel_setting.notifications_rate_alert_sends.label":
    "Alert ops when sends within the window pass this (1 or more)",
  "kernel_setting.notifications_rate_alert_window_minutes.label":
    "The window of that alert (minutes, 1 or more)",
  "kernel_setting.notifications_reminder_cap_per_window.label":
    "Reminders one person may be sent per window (1 or more)",
  "kernel_setting.notifications_reminder_cap_window_hours.label":
    "That window in hours (1 or more)",
  "kernel_setting.notifications_spend_alert_minor.label":
    "Alert ops when a month's message spend passes this (minor units of the usage currency; 0 is never)",
  "kernel_setting.notifications_tracking_base_url.label":
    "Public address tracking links are built on (empty turns tracking off)",
  "kernel_setting.notifications_usage_currency.label":
    "Currency the message spend is reported in (three letters)",
  "kernel_setting.og_image.label": "Social share image",
  "kernel_setting.organization_members_reach_admin.label":
    "Members invited with a role can sign in to the back office",
  "kernel_setting.orphan_asset_grace_days.label":
    "Days a file must have been unused before it counts as an orphan (1 or more)",
  "kernel_setting.pinterest_url.label": "Pinterest",
  "kernel_setting.primary_color.label": "Primary brand color (hex)",
  "kernel_setting.realtime_heartbeat_seconds.label":
    "Send a keep-alive on an idle live connection every (seconds, 1 to 120)",
  "kernel_setting.realtime_max_connection_minutes.label":
    "End a live connection, to be reopened by its client, after (minutes, 1 to 1440)",
  "kernel_setting.realtime_max_connections_per_process.label":
    "Live connections one API process holds at most (1 to 100000)",
  "kernel_setting.realtime_max_connections_per_user.label":
    "Live connections one person may hold at once (1 to 1000)",
  "kernel_setting.realtime_max_topics_per_connection.label":
    "Topics one live connection may carry (1 to 16)",
  "kernel_setting.realtime_recheck_seconds.label":
    "Re-check who may read a live connection every (seconds, 1 to 3600)",
  "kernel_setting.registration_number.label": "Company registration number",
  "kernel_setting.reports_timezone.label": "Reporting timezone (IANA, e.g. Europe/Rome)",
  "kernel_setting.secondary_color.label": "Secondary brand color (hex)",
  "kernel_setting.site_title.label": "Site title",
  "kernel_setting.support_read_retention_days.label":
    "Days the record of an operator viewing somebody's data is kept (1 or more)",
  "kernel_setting.tagline.label": "Tagline",
  "kernel_setting.text_direction.label": "Text direction",
  "kernel_setting.text_direction.option.ltr": "Left-to-right",
  "kernel_setting.text_direction.option.rtl": "Right-to-left",
  "kernel_setting.tiktok_url.label": "TikTok",
  "kernel_setting.upload_grant_daily_limit_per_actor.label":
    "Direct-upload grants one operator may be issued per day",
  "kernel_setting.upload_grant_daily_limit_per_organization.label":
    "Direct-upload grants one organisation may be issued per day",
  "kernel_setting.upload_grant_sweep_grace_hours.label":
    "Hours past expiry before an unconfirmed upload's object is removed",
  "kernel_setting.vat_number.label": "VAT number",
  // The settings declared beside the main list: the security engine's, the ops
  // notifications' and the secrets the instance mints (#221).
  "kernel_setting.two_factor_policy.label":
    "Two-factor policy per role (JSON: off | optional | required)",
  "kernel_setting.two_factor_issuer.label": "2FA issuer (authenticator label)",
  "kernel_setting.security_max_failures.label": "Lockout: failures before lock",
  "kernel_setting.security_lockout_minutes.label": "Lockout: window (minutes)",
  "kernel_setting.security_log_retention_days.label": "Login-attempt retention (days, GDPR)",
  "kernel_setting.security_data_export_ttl_hours.label":
    "Data export: how long the file stays collectable (hours)",
  "kernel_setting.security_trusted_device_days.label": "Trusted device lifetime (days)",
  "kernel_setting.security_step_up_max_age_minutes.label": "Step-up proof lifetime (minutes)",
  "kernel_setting.security_step_up_phone_cooldown_hours.label":
    "Step-up by a code to the phone: hours from when the number was confirmed, or last changed if later, before it counts",
  "kernel_setting.sign_in_risk_admin.label": "Suspicious sign-in: operators",
  "kernel_setting.sign_in_risk_admin.option.OFF": "Off — signals are not evaluated",
  "kernel_setting.sign_in_risk_admin.option.NOTIFY":
    "Notify — tell the account holder; never block",
  "kernel_setting.sign_in_risk_admin.option.CHALLENGE":
    "Challenge — a second factor when somebody was guessing",
  "kernel_setting.sign_in_risk_customer.label": "Suspicious sign-in: customers",
  "kernel_setting.sign_in_risk_customer.option.OFF": "Off — signals are not evaluated",
  "kernel_setting.sign_in_risk_customer.option.NOTIFY":
    "Notify — tell the account holder; never block",
  "kernel_setting.sign_in_risk_customer.option.CHALLENGE":
    "Challenge — a second factor when somebody was guessing",
  "kernel_setting.security_pow_after_failures.label": "Anti-automation: failures before PoW",
  "kernel_setting.security_pow_difficulty.label":
    "Anti-automation: PoW difficulty (leading zero bits)",
  "kernel_setting.security_captcha_provider.label": "CAPTCHA provider (blank = use PoW)",
  "kernel_setting.security_captcha_secret.label": "CAPTCHA provider secret",
  "kernel_setting.security_webauthn_rp_id.label": "WebAuthn RP-ID (this instance's domain)",
  "kernel_setting.security_webauthn_origin.label": "WebAuthn origin (https://your-domain)",
  "kernel_setting.security_idempotency_retention_days.label":
    "Idempotency-Key: how long a key and its answer are remembered (days)",
  "kernel_setting.ops_notification_emails.label": "Ops notification emails",
  "kernel_setting.i18n_ops_locale.label": "Ops notification language",
  "kernel_setting.i18n_missing_default_locale_alert.label":
    "Alert ops when publishing without the default-language version",
  "kernel_setting.export_quota_rows.label":
    "Alert ops when an operator exports more rows than this in the period",
  "kernel_setting.export_quota_period_days.label":
    "The rolling window the export quota is measured over, in days",
  "kernel_setting.address_hash_key.label": "IP-address hashing key (auto-generated)",
  "kernel_setting.media_link_key.label": "Private file link signing key (auto-generated)",
  "kernel_setting.logo.search_words": "brand, emblem, picture of the shop",
  "kernel_setting.favicon.search_words": "browser icon, tab icon",
  "kernel_setting.site_title.search_words": "name of the shop, shop name",
  "kernel_setting.tagline.search_words": "slogan, motto",
  "kernel_setting.og_image.search_words": "share picture, telegram, whatsapp",
  "kernel_setting.primary_color.search_words": "colour, theme",
  "kernel_setting.contact_phone.search_words": "phone, telephone, call",
  "kernel_setting.contact_email.search_words": "mail, address",
  "kernel_setting.instagram_url.search_words": "social, instagram",
  "kernel_setting.legal_address.search_words": "address, location",
  "kernel_setting.legal_name.search_words": "company, business name",
  "kernel_setting.registration_number.search_words": "company number",
  "kernel_setting.vat_number.search_words": "tax number, economic code",
  "kernel_setting.copyright_text.search_words": "footer",
  "kernel_setting.instance_calendar.search_words": "jalali, persian date, gregorian",
  "kernel_setting.reports_timezone.search_words": "time zone, clock",
  "kernel_setting.default_locale.search_words": "language",
  "kernel_setting.auth_registration_open.search_words": "sign up, register",
  "kernel_setting.auth_google_enabled.search_words": "google, sign in",
  "kernel_setting.ops_notification_emails.search_words": "alerts",
  "kernel_setting.security_captcha_provider.search_words": "robot, bot",
};
