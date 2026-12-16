import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/** Newsletter-domain events (double opt-in confirmation). Pure data. */
export const newsletterEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "newsletter.confirm",
    label: "Newsletter confirmation",
    description: "The double opt-in link that confirms a newsletter subscription.",
    audience: { user: true },
    group: "essential_delivery",
    feature: "newsletter",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["confirmUrl", "unsubscribeUrl"],
    defaults: {
      subject: "Confirm your {{siteName}} subscription",
      body: '<p>Please confirm your subscription by visiting <a href="{{confirmUrl}}">this link</a>.</p><p>Changed your mind? <a href="{{unsubscribeUrl}}">Unsubscribe here</a>.</p>',
    },
  }),
];
