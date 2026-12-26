import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * Order-domain events: confirmation, the four manual tracking stages, and the
 * cancellation/withdrawal notices. All to the customer.
 *
 * Each order-lifecycle notice may also go as a text message and to the
 * account's inbox. The inbox route is on; the text route is seeded OFF
 * (`routedOffByDefault`), because a text is metered and an upgrade must not
 * start paying for one per order on an instance that never chose it. The
 * operator switches it on per event. The text is short on purpose: it bills by
 * segment.
 *
 * On a gateway that sends approved patterns, the text is a pattern or nothing
 * (`smsForm: "pattern"`), as the sign-in code is: a transactional text to a
 * customer is what such a gateway's lines are approved for, and a free text in
 * its place would be refused by the gateway, or sent where it should not be.
 * With no pattern bound for the event and the locale, the attempt is refused
 * before anything is paid for and the delivery ends FAILED, saying so: never a
 * silent skip. A gateway without patterns sends the text as written. The
 * operator may change the form per event.
 *
 * Producer-formatted presentational vars (`formattedTotal`, `estimatedDelivery`,
 * `refundNote`) keep the render pure. Pure data.
 */
export const orderEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    // #69. An order used to say nothing until it was paid, so a buyer who lost
    // the page had no number to look it up with. EVERY route is seeded off, not
    // the text alone: a shop that upgrades must not start writing to each buyer
    // about an order they may never pay for.
    key: "order.placed",
    label: "Order placed",
    description: "Tells the customer their order was received, before it is paid.",
    audience: { user: true },
    group: "order_lifecycle",
    transactional: true,
    guestCapable: true,
    channels: ["EMAIL_SMTP", "sms", "inbox"],
    routedOffByDefault: ["email", "sms", "inbox"],
    smsForm: "pattern",
    variables: ["orderNumber", "formattedTotal"],
    defaults: {
      subject: "We have received your {{siteName}} order {{orderNumber}}",
      body: "<p>We have received your order <strong>{{orderNumber}}</strong>.</p><p>Total: {{formattedTotal}}. We will write again when it is paid.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Order {{orderNumber}} received",
        body: "{{siteName}}: we received your order {{orderNumber}}. Total {{formattedTotal}}.",
      },
      inbox: { subject: "Order {{orderNumber}} received", body: "Total: {{formattedTotal}}." },
    },
    inboxData: ["orderNumber"],
  }),
  defineNotificationEvent({
    // #69. A paid order refunded by the desk told its buyer nothing. Off until
    // an operator routes it, as `order.placed` is and for the same reason.
    key: "order.refunded",
    label: "Order refunded",
    description: "Tells the customer the payment of their order was given back.",
    audience: { user: true },
    group: "order_lifecycle",
    transactional: true,
    guestCapable: true,
    channels: ["EMAIL_SMTP", "sms", "inbox"],
    routedOffByDefault: ["email", "sms", "inbox"],
    smsForm: "pattern",
    variables: ["orderNumber"],
    defaults: {
      subject: "Your {{siteName}} order {{orderNumber}} has been refunded",
      body: "<p>The payment of your order <strong>{{orderNumber}}</strong> has been given back. A bank usually shows it within a few working days.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Order {{orderNumber}} refunded",
        body: "{{siteName}}: the payment of your order {{orderNumber}} was given back.",
      },
      inbox: {
        subject: "Order {{orderNumber}} refunded",
        body: "The payment of this order was given back.",
      },
    },
    inboxData: ["orderNumber"],
  }),
  defineNotificationEvent({
    // M39 T39.1j. An order that changed after it was placed is a change to what
    // somebody agreed to buy, and telling them is not optional — the operator
    // has the whole picture and the customer has an email from last week.
    // Suppressible per order (T39.1h) for the case where it was all agreed on
    // the call.
    key: "order.edited",
    label: "Order edited",
    description: "An operator changed an order after it was placed.",
    audience: { user: true },
    group: "order_lifecycle",
    transactional: true,
    // A guest bought without registering and still needs their confirmation,
    // their shipping update and their invoice (M41 T41.4a). The address always
    // comes from the ORDER, server-side.
    guestCapable: true,
    channels: ["EMAIL_SMTP", "sms", "inbox"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["orderNumber", "summary"],
    defaults: {
      subject: "Your {{siteName}} order {{orderNumber}} has been updated",
      body: "<p>We have updated your order <strong>{{orderNumber}}</strong>: {{summary}}.</p><p>If that is not what you expected, reply to this message and we will put it right.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Order {{orderNumber}} updated",
        body: "{{siteName}}: your order {{orderNumber}} was updated: {{summary}}.",
      },
      inbox: { subject: "Order {{orderNumber}} updated", body: "{{summary}}." },
    },
    inboxData: ["orderNumber"],
  }),
  defineNotificationEvent({
    key: "order.confirmation",
    label: "Order confirmation",
    description: "Confirms a paid order to the customer.",
    audience: { user: true },
    group: "order_lifecycle",
    transactional: true,
    // A guest bought without registering and still needs their confirmation,
    // their shipping update and their invoice (M41 T41.4a). The address always
    // comes from the ORDER, server-side.
    guestCapable: true,
    channels: ["EMAIL_SMTP", "sms", "inbox"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["orderNumber", "formattedTotal"],
    defaults: {
      subject: "Your {{siteName}} order is confirmed",
      body: "<p>Your order <strong>{{orderNumber}}</strong> is confirmed.</p><p>Total: {{formattedTotal}}.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Order {{orderNumber}} confirmed",
        body: "{{siteName}}: your order {{orderNumber}} is confirmed. Total {{formattedTotal}}.",
      },
      inbox: { subject: "Order {{orderNumber}} confirmed", body: "Total: {{formattedTotal}}." },
    },
    inboxData: ["orderNumber"],
  }),
  defineNotificationEvent({
    key: "order.download_ready",
    label: "Order download ready",
    description:
      "Sends a guest the link to a file they bought. An account finds its files in its library.",
    audience: { user: true },
    group: "essential_delivery",
    transactional: true,
    // Only a guest is written to: it is their one way to the file (F-133).
    guestCapable: true,
    channels: ["EMAIL_SMTP"],
    variables: ["orderNumber", "entryTitle", "downloadUrl", "downloads", "availableUntil"],
    defaults: {
      subject: "Your download from {{siteName}}: {{entryTitle}}",
      body: '<p>Thank you for your order <strong>{{orderNumber}}</strong>.</p><p><a href="{{downloadUrl}}">Download {{entryTitle}}</a></p><p>The link works {{downloads}} times, until {{availableUntil}}.</p>',
    },
  }),
  defineNotificationEvent({
    key: "order.handed_to_courier",
    label: "Order handed to courier",
    description: "Tracking stage 1 — the order left our hands.",
    audience: { user: true },
    group: "order_lifecycle",
    transactional: true,
    // A guest bought without registering and still needs their confirmation,
    // their shipping update and their invoice (M41 T41.4a). The address always
    // comes from the ORDER, server-side.
    guestCapable: true,
    channels: ["EMAIL_SMTP", "sms", "inbox"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["orderNumber", "courier"],
    defaults: {
      subject: "Your {{siteName}} order is on its way",
      body: "<p>Your order <strong>{{orderNumber}}</strong> has been handed to {{courier}}.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Order {{orderNumber}} is on its way",
        body: "{{siteName}}: your order {{orderNumber}} is with {{courier}}.",
      },
      inbox: { subject: "Order {{orderNumber}} is on its way", body: "Handed to {{courier}}." },
    },
    inboxData: ["orderNumber"],
  }),
  defineNotificationEvent({
    key: "order.shipped",
    label: "Order shipped",
    description: "Tracking stage 2 — in transit, with a tracking code + ETA.",
    audience: { user: true },
    group: "order_lifecycle",
    transactional: true,
    // A guest bought without registering and still needs their confirmation,
    // their shipping update and their invoice (M41 T41.4a). The address always
    // comes from the ORDER, server-side.
    guestCapable: true,
    channels: ["EMAIL_SMTP", "sms", "inbox"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["orderNumber", "trackingCode", "courier", "estimatedDelivery"],
    defaults: {
      subject: "Your {{siteName}} order has shipped",
      body: "<p>Your order <strong>{{orderNumber}}</strong> has shipped via {{courier}}.</p><p>Tracking: {{trackingCode}}. Estimated delivery: {{estimatedDelivery}}.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Order {{orderNumber}} shipped",
        body: "{{siteName}}: your order {{orderNumber}} has shipped. Tracking: {{trackingCode}}.",
      },
      inbox: {
        subject: "Order {{orderNumber}} shipped",
        body: "Tracking code {{trackingCode}}, with {{courier}}.",
      },
    },
    inboxData: ["orderNumber", "trackingCode"],
  }),
  defineNotificationEvent({
    key: "order.out_for_delivery",
    label: "Order out for delivery",
    description: "Tracking stage 3 — with the courier for final delivery.",
    audience: { user: true },
    group: "order_lifecycle",
    transactional: true,
    // A guest bought without registering and still needs their confirmation,
    // their shipping update and their invoice (M41 T41.4a). The address always
    // comes from the ORDER, server-side.
    guestCapable: true,
    channels: ["EMAIL_SMTP", "sms", "inbox"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["orderNumber", "trackingCode"],
    defaults: {
      subject: "Your {{siteName}} order is out for delivery",
      body: "<p>Your order <strong>{{orderNumber}}</strong> is out for delivery.</p><p>Tracking: {{trackingCode}}.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Order {{orderNumber}} is out for delivery",
        body: "{{siteName}}: your order {{orderNumber}} is out for delivery today.",
      },
      inbox: {
        subject: "Order {{orderNumber}} is out for delivery",
        body: "Tracking code {{trackingCode}}.",
      },
    },
    inboxData: ["orderNumber", "trackingCode"],
  }),
  defineNotificationEvent({
    key: "order.delivered",
    label: "Order delivered",
    description: "Tracking stage 4 — delivered.",
    audience: { user: true },
    group: "order_lifecycle",
    transactional: true,
    // A guest bought without registering and still needs their confirmation,
    // their shipping update and their invoice (M41 T41.4a). The address always
    // comes from the ORDER, server-side.
    guestCapable: true,
    channels: ["EMAIL_SMTP", "sms", "inbox"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["orderNumber"],
    defaults: {
      subject: "Your {{siteName}} order has been delivered",
      body: "<p>Your order <strong>{{orderNumber}}</strong> has been delivered. We hope you enjoy it.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Order {{orderNumber}} delivered",
        body: "{{siteName}}: your order {{orderNumber}} has been delivered.",
      },
      inbox: { subject: "Order {{orderNumber}} delivered", body: "Your order has been delivered." },
    },
    inboxData: ["orderNumber"],
  }),
  defineNotificationEvent({
    key: "order.cancelled",
    label: "Order cancelled",
    description: "Notifies the customer their order was cancelled (with a refund note if paid).",
    audience: { user: true },
    group: "order_lifecycle",
    transactional: true,
    // A guest bought without registering and still needs their confirmation,
    // their shipping update and their invoice (M41 T41.4a). The address always
    // comes from the ORDER, server-side.
    guestCapable: true,
    channels: ["EMAIL_SMTP", "sms", "inbox"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["orderNumber", "refundNote"],
    defaults: {
      subject: "Your {{siteName}} order has been cancelled",
      body: "<p>Your order <strong>{{orderNumber}}</strong> has been cancelled.</p><p>{{refundNote}}</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Order {{orderNumber}} cancelled",
        body: "{{siteName}}: your order {{orderNumber}} was cancelled. {{refundNote}}",
      },
      inbox: { subject: "Order {{orderNumber}} cancelled", body: "{{refundNote}}" },
    },
    inboxData: ["orderNumber"],
  }),
  defineNotificationEvent({
    key: "order.state_changed",
    label: "Order state changed (generic)",
    description:
      "A generic 'your order moved to <state>' notice, wired to a workflow transition via post.notify:order.state_changed — so an admin-seeded state gets its email with no deploy.",
    audience: { user: true },
    group: "order_lifecycle",
    transactional: true,
    // A guest bought without registering and still needs their confirmation,
    // their shipping update and their invoice (M41 T41.4a). The address always
    // comes from the ORDER, server-side.
    guestCapable: true,
    channels: ["EMAIL_SMTP", "sms", "inbox"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["orderNumber", "stateName", "stateKey"],
    defaults: {
      subject: "Your {{siteName}} order is now {{stateName}}",
      body: "<p>Your order <strong>{{orderNumber}}</strong> is now <strong>{{stateName}}</strong>.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Order {{orderNumber}}: {{stateName}}",
        body: "{{siteName}}: your order {{orderNumber}} is now {{stateName}}.",
      },
      inbox: {
        subject: "Order {{orderNumber}}: {{stateName}}",
        body: "Your order is now {{stateName}}.",
      },
    },
    inboxData: ["orderNumber", "stateKey"],
  }),
  defineNotificationEvent({
    key: "order.withdrawal",
    label: "Withdrawal request received",
    description: "Acknowledges a 14-day withdrawal request on a delivered order.",
    audience: { user: true },
    group: "order_lifecycle",
    transactional: true,
    // A guest bought without registering and still needs their confirmation,
    // their shipping update and their invoice (M41 T41.4a). The address always
    // comes from the ORDER, server-side.
    guestCapable: true,
    channels: ["EMAIL_SMTP", "sms", "inbox"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["orderNumber"],
    defaults: {
      subject: "We've received your withdrawal request",
      body: "<p>We've received your withdrawal request for order <strong>{{orderNumber}}</strong> and will be in touch with next steps.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Withdrawal request received",
        body: "{{siteName}}: we received your withdrawal request for order {{orderNumber}}.",
      },
      inbox: {
        subject: "Withdrawal request received",
        body: "For order {{orderNumber}}. We will be in touch with next steps.",
      },
    },
    inboxData: ["orderNumber"],
  }),
];
