import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * Timeline events (M37 T37.2b).
 *
 * A confirmation is a person attesting that something happened. Where the
 * record has a subject — a customer whose order was packed — they are told, in
 * their own language, because the whole reason to confirm a step rather than
 * merely record it is that somebody is relying on it.
 *
 * Its own file rather than an entry in `order.events.ts`: the event belongs to
 * the timeline mechanism, which serves several target types, and filing it
 * under the first one that happens to use it is how a general mechanism
 * acquires a home in a specific domain.
 */
export const timelineEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "timeline.node_confirmed",
    label: "Timeline step confirmed",
    description: "Tells the subject of a record that a step on it was confirmed by an operator.",
    audience: { user: true },
    group: "account_updates",
    transactional: true,
    channels: ["EMAIL_SMTP", "sms"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["stepLabel", "reference"],
    defaults: {
      subject: "“{{stepLabel}}” was confirmed — {{reference}}",
      body: "<p><strong>{{stepLabel}}</strong> has been confirmed for {{reference}}.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "{{reference}}: {{stepLabel}}",
        body: "{{siteName}}: {{reference}}: {{stepLabel}} was confirmed.",
      },
    },
  }),
];
