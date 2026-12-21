import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * Order-domain events: confirmation, the four manual tracking stages, and the
 * cancellation/withdrawal notices. All to the customer. Producer-formatted
 * presentational vars (`formattedTotal`, `estimatedDelivery`, `refundNote`) keep
 * the render pure. Pure data.
 */
export const orderEvents: NotificationEventDefinition[] = [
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
    channels: ["EMAIL_SMTP"],
    variables: ["orderNumber", "summary"],
    defaults: {
      subject: "Your {{siteName}} order {{orderNumber}} has been updated",
      body: "<p>We have updated your order <strong>{{orderNumber}}</strong>: {{summary}}.</p><p>If that is not what you expected, reply to this message and we will put it right.</p>",
    },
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
    channels: ["EMAIL_SMTP"],
    variables: ["orderNumber", "formattedTotal"],
    defaults: {
      subject: "Your {{siteName}} order is confirmed",
      body: "<p>Your order <strong>{{orderNumber}}</strong> is confirmed.</p><p>Total: {{formattedTotal}}.</p>",
    },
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
    channels: ["EMAIL_SMTP"],
    variables: ["orderNumber", "courier"],
    defaults: {
      subject: "Your {{siteName}} order is on its way",
      body: "<p>Your order <strong>{{orderNumber}}</strong> has been handed to {{courier}}.</p>",
    },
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
    channels: ["EMAIL_SMTP"],
    variables: ["orderNumber", "trackingCode", "courier", "estimatedDelivery"],
    defaults: {
      subject: "Your {{siteName}} order has shipped",
      body: "<p>Your order <strong>{{orderNumber}}</strong> has shipped via {{courier}}.</p><p>Tracking: {{trackingCode}}. Estimated delivery: {{estimatedDelivery}}.</p>",
    },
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
    channels: ["EMAIL_SMTP"],
    variables: ["orderNumber", "trackingCode"],
    defaults: {
      subject: "Your {{siteName}} order is out for delivery",
      body: "<p>Your order <strong>{{orderNumber}}</strong> is out for delivery.</p><p>Tracking: {{trackingCode}}.</p>",
    },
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
    channels: ["EMAIL_SMTP"],
    variables: ["orderNumber"],
    defaults: {
      subject: "Your {{siteName}} order has been delivered",
      body: "<p>Your order <strong>{{orderNumber}}</strong> has been delivered. We hope you enjoy it.</p>",
    },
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
    channels: ["EMAIL_SMTP"],
    variables: ["orderNumber", "refundNote"],
    defaults: {
      subject: "Your {{siteName}} order has been cancelled",
      body: "<p>Your order <strong>{{orderNumber}}</strong> has been cancelled.</p><p>{{refundNote}}</p>",
    },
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
    channels: ["EMAIL_SMTP"],
    variables: ["orderNumber", "stateName", "stateKey"],
    defaults: {
      subject: "Your {{siteName}} order is now {{stateName}}",
      body: "<p>Your order <strong>{{orderNumber}}</strong> is now <strong>{{stateName}}</strong>.</p>",
    },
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
    channels: ["EMAIL_SMTP"],
    variables: ["orderNumber"],
    defaults: {
      subject: "We've received your withdrawal request",
      body: "<p>We've received your withdrawal request for order <strong>{{orderNumber}}</strong> and will be in touch with next steps.</p>",
    },
  }),
];
