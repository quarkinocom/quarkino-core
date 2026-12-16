import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * Content-workflow events (M16). Only the ops alert for a scheduled publish that
 * couldn't fire (the entry became unpublishable) is wired — a schedule that
 * silently never fires is the worst outcome. Manual publish/rollback stay
 * audit-only. Pure data.
 */
export const contentEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "content.schedule_failed",
    label: "Scheduled publish failed",
    description: "A scheduled publish was skipped because the entry is no longer publishable.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["entryTitle", "entryType", "reason"],
    defaults: {
      subject: "A scheduled publish was skipped",
      body: "<p>The scheduled publish of <strong>{{entryTitle}}</strong> ({{entryType}}) was skipped.</p><p>Reason: {{reason}}.</p><p>The entry is still a draft — please resolve and publish it.</p>",
    },
  }),
  // M18 — a visitor requested a gated download; the user gets the one-time link.
  defineNotificationEvent({
    key: "content.gated_download",
    label: "Gated download link",
    description: "Emails a visitor their single-use link after they submit a gated-download form.",
    audience: { user: true },
    group: "essential_delivery",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["entryTitle", "downloadUrl"],
    defaults: {
      subject: "Your download is ready",
      body: '<p>Thanks for your interest in <strong>{{entryTitle}}</strong>.</p><p><a href="{{downloadUrl}}">Download your file</a>. This link works once and expires soon.</p>',
    },
  }),
  // M18 — the matching ops alert (a captured lead), without the download link.
  defineNotificationEvent({
    key: "content.gated_download_ops",
    label: "Gated download lead",
    description: "Notifies ops that a visitor requested a gated download (a captured lead).",
    audience: { admin: true },
    group: "ops_inbox",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["entryTitle", "email"],
    defaults: {
      subject: "New gated-download lead",
      body: "<p><strong>{{email}}</strong> requested the gated download on <strong>{{entryTitle}}</strong>.</p>",
    },
  }),
  // M28 T28.11 — opt-in ops alert (gated by `i18n_missing_default_locale_alert`,
  // default off, deduped per translation group): a routable entry was published
  // in a non-default language while its default-locale (canonical) sister is
  // missing/unpublished — an SEO/UX risk (the primary language is absent).
  defineNotificationEvent({
    key: "content.published.missing_default_locale",
    label: "Published without default-locale version",
    description:
      "A routable entry was published in a non-default language while its default-locale (canonical) version is missing or unpublished.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["entryTitle", "entryType", "locale", "defaultLocale"],
    defaults: {
      subject: "Published without the default-language version",
      body: "<p><strong>{{entryTitle}}</strong> ({{entryType}}) was published in <strong>{{locale}}</strong>, but its <strong>{{defaultLocale}}</strong> (canonical) version is missing or unpublished.</p><p>Publish the {{defaultLocale}} version so search engines and readers see the primary language.</p>",
    },
  }),

  // --- M45 automation ------------------------------------------------------
  //
  // Two alerts rather than one, and the second is not a variant of the first
  // (D45.4). With no spend ceiling in the design, a monthly threshold notices a
  // runaway loop only AFTER it has finished being expensive; the rate anomaly
  // is the one that catches it while it is happening.
  defineNotificationEvent({
    key: "automation.spend_threshold",
    label: "Model spend threshold reached",
    description:
      "This month's spend with the external model provider has passed the configured threshold.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    // `unconvertible` names spend that could not be expressed in the instance's
    // currency, because no exchange rate covers its date (M68 T68.3, #686 AC 2).
    // Empty on a period where everything converted. It is a VARIABLE rather
    // than a silent exclusion: the operator reading this alert is the only
    // person who can go and add the missing rate.
    variables: ["spentMinor", "thresholdMinor", "currency", "unconvertible"],
    defaults: {
      subject: "Model spend has passed its threshold",
      body: "<p>This month's model spend is <strong>{{spentMinor}}</strong> ({{currency}}, minor units), past the configured threshold of {{thresholdMinor}}.</p><p>Spend billed in another currency is converted at the newest rate on or before today. Not converted, because no rate covers it: {{unconvertible}} — an empty list here means everything converted.</p><p>There is no hard ceiling — spending continues. Review the usage ledger, or switch the automation feature off to stop it immediately.</p>",
    },
  }),
  defineNotificationEvent({
    key: "automation.rate_anomaly",
    label: "Unusual model call rate",
    description:
      "An unusual number of model invocations in a short window — the alert that catches a runaway loop while it is running.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["calls", "windowMinutes", "threshold"],
    defaults: {
      subject: "Unusual model call rate",
      body: "<p><strong>{{calls}}</strong> model invocations in the last {{windowMinutes}} minute(s), past the threshold of {{threshold}}.</p><p>If this is not expected, switch the automation feature off — it stops every invocation at once.</p>",
    },
  }),
  defineNotificationEvent({
    key: "automation.translation_completed",
    label: "Translation drafts ready",
    description: "A translation job finished; the sister drafts are ready for review.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["entryTitle", "locales", "fieldsTranslated"],
    defaults: {
      subject: "Translation drafts are ready for review",
      body: "<p><strong>{{entryTitle}}</strong> has been translated into {{locales}} ({{fieldsTranslated}} field(s)).</p><p>They are DRAFTS and publish only when a person says so.</p>",
    },
  }),
  defineNotificationEvent({
    key: "automation.translation_failed",
    label: "Translation job failed",
    description: "A translation job ended with failures, listed per field.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["entryTitle", "locales", "failures"],
    defaults: {
      subject: "A translation job failed",
      body: "<p>Translating <strong>{{entryTitle}}</strong> into {{locales}} failed.</p><p>{{failures}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "automation.sisters_stale",
    label: "Translations have gone stale",
    description:
      "A digest of sisters whose source has changed since they were produced. A digest, not one per edit — otherwise it is noise.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["count", "locales"],
    defaults: {
      subject: "Some translations have gone stale",
      body: "<p><strong>{{count}}</strong> translation(s) in {{locales}} are now stale — their source changed after they were produced.</p>",
    },
  }),
];

/**
 * The kernel's (M72 T72.3): what the automation providers spend and the
 * translation jobs report, which the kernel's i18n and usage services send.
 */
export const automationEvents: readonly NotificationEventDefinition[] = contentEvents.filter(
  (event) => event.key.startsWith("automation."),
);

/** Content's: what happens to entries. */
export const entryEvents: readonly NotificationEventDefinition[] = contentEvents.filter(
  (event) => !event.key.startsWith("automation."),
);
