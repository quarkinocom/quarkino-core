import {
  defineNotificationEvent,
  type NotificationEventDefinition,
} from "../../notifications/events/define.js";

/** The notice before open guest conversations are purged (#182 C12). */
export const GUEST_BACKSTOP_NOTICE_EVENT = "helpdesk.guest_purge_notice";

/**
 * What the helpdesk's retention tells an organisation's operators (#182 C12):
 * the ops inbox, as the instance's other operational notices, resolved through
 * the organisation's own `ops_notification_emails`.
 *
 * An open guest conversation nobody answered is purged by the backstop once its
 * last message is older than `helpdesk_retention_days`. It never goes silently:
 * 30 days before, the operators are told how many will go and when, and an
 * answer or a close in the meantime keeps each one.
 */
export const helpdeskRetentionEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: GUEST_BACKSTOP_NOTICE_EVENT,
    label: "Open guest conversations to be purged (ops)",
    description:
      "Tells an organisation's ops inbox how many open helpdesk conversations of guests, never answered, will be purged in 30 days, and when. Answering or closing one keeps it.",
    audience: { admin: true },
    group: "ops_platform",
    // An operator is owed the warning before the records go; it is not a
    // digest and not marketing.
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["count", "purgeOn", "windowDays"],
    defaults: {
      subject: "{{count}} open guest conversations will be purged on {{purgeOn}} — {{siteName}}",
      body: "<p><strong>{{count}}</strong> open helpdesk conversations of guests have had no message for close to {{windowDays}} days and were never answered. They will be purged, with their messages and files, on <strong>{{purgeOn}}</strong>.</p><p>To keep one, answer it or close it before then: an answered or closed conversation is kept for the retention window from its close.</p>",
    },
  }),
];
