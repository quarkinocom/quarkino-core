/** English catalogue: the features' names, descriptions and group headings (#20 D14). */
export const enKernelFeatureLabels: Readonly<Record<string, string>> = {
  "kernel_feature.admin_search.description":
    "The cross-resource back-office search (distinct from public search).",
  "kernel_feature.admin_search.label": "Global admin search",
  "kernel_feature.auth.description":
    "Sign-in, sessions, profile and address book. The account spine.",
  "kernel_feature.auth.label": "Authentication & accounts",
  "kernel_feature.bulk_actions.description": "Batch a capability-gated action across records.",
  "kernel_feature.bulk_actions.label": "Bulk actions",
  "kernel_feature.chat_notifications.description":
    "Deliver notifications as messages in a chat with a bot, to a person the messenger's provider knows. Needs a module that brings a chat provider.",
  "kernel_feature.chat_notifications.label": "Chat notifications",
  "kernel_feature.content.description":
    "Content types, entries, blocks, taxonomy and public content reads.",
  "kernel_feature.content.label": "Content engine",
  "kernel_feature.dashboard_widgets.description": "The customizable per-admin widget dashboard.",
  "kernel_feature.dashboard_widgets.label": "Admin dashboard",
  "kernel_feature.group.core": "Core",
  "kernel_feature.group.notifications": "Notifications",
  "kernel_feature.group.platform": "Platform",
  "kernel_feature.group.security": "Security",
  "kernel_feature.media.description": "Asset uploads, image pipeline and the media proxy.",
  "kernel_feature.media.label": "Media library",
  "kernel_feature.notifications.description":
    "The event/template/channel engine that delivers email and in-app messages.",
  "kernel_feature.notifications.label": "Notifications",
  "kernel_feature.realtime.description":
    "Push events to connected clients as they happen (Server-Sent Events and WebSocket), and let a client resume what it missed. Off, clients read the API instead.",
  "kernel_feature.realtime.label": "Live updates",
  "kernel_feature.saved_views.description": "Per-admin, per-resource list presets with sharing.",
  "kernel_feature.saved_views.label": "Saved views",
  "kernel_feature.scheduled_exports.description":
    "Recurring exports delivered to S3-compatible storage outside this system. Off until somebody decides otherwise: it is the largest disclosure surface here.",
  "kernel_feature.scheduled_exports.label": "Scheduled exports to an external destination",
  "kernel_feature.settings.description":
    "Instance settings, branding and the public config bootstrap.",
  "kernel_feature.settings.label": "Settings & branding",
  "kernel_feature.sms_notifications.description":
    "Deliver notifications by SMS through a configured gateway. Metered: every message costs, and the usage ledger and rate alerts apply.",
  "kernel_feature.sms_notifications.label": "SMS notifications",
  "kernel_feature.two_factor.description":
    "TOTP + passkeys, recovery codes, trusted devices and step-up re-auth.",
  "kernel_feature.two_factor.label": "Two-factor authentication",
  "kernel_feature.users.description": "The admin user directory, roles and GDPR tooling.",
  "kernel_feature.users.label": "User management",
  "kernel_feature.web_push_notifications.description":
    "Deliver notifications to a person's registered browsers and phone apps. Adds a device-registration surface to the account API.",
  "kernel_feature.web_push_notifications.label": "Push notifications (browsers and phone apps)",
  "kernel_feature.webhooks.description":
    "Tell outside systems of the instance's events: a URL subscribed to domain events is sent each one, signed, and retried for about three days.",
  "kernel_feature.webhooks.label": "Outbound webhooks",
  "kernel_feature.group.engagement": "Engagement",
};
