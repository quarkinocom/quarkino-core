import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * Inventory events for the CUSTOMER audience (M38 T38.6a).
 *
 * Its own file rather than a third entry in `commerce.events.ts`, because the
 * audience is the distinction that matters here: everything in that file is an
 * ops alert an operator opts into, and this is a promise made to a member of
 * the public who asked to be told.
 */
export const inventoryEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "inventory.back_in_stock",
    label: "Back in stock (customer)",
    description:
      "Sent to somebody who asked to be told when a product returned. At most as many people as there is stock, oldest subscription first (D38.2).",
    audience: { user: true },
    group: "stock_and_holds",
    feature: "catalog",
    transactional: true,
    // A text and an inbox row as well (the text seeded off, as for the order
    // notices: it is metered). Only an account is reached on them.
    channels: ["EMAIL_SMTP", "sms", "inbox"],
    routedOffByDefault: ["sms"],
    // A pattern or nothing on a gateway that sends them, as the order notices
    // (`order.events.ts`): with none bound the delivery fails, saying so.
    smsForm: "pattern",
    // `shopUrl` and `leaveUrl` are absolute (F-219); `unsubscribeToken` stays
    // for a template customised before they existed.
    // `productId` and `path` (its address on the site, from the root) are absent
    // for a product a visitor may not open.
    variables: ["product", "shopUrl", "leaveUrl", "unsubscribeToken", "productId", "path"],
    defaults: {
      subject: "{{product}} is back in stock",
      body: '<p><strong>{{product}}</strong> is available again — you asked us to let you know.</p><p>Stock is limited and we have told only as many people as we have pieces, so it is worth being quick.</p><p><a href="{{shopUrl}}">Visit {{siteName}}</a> — or <a href="{{leaveUrl}}">stop these emails</a>.</p>',
    },
    defaultsByKind: {
      sms: {
        subject: "{{product}} is back in stock",
        body: "{{siteName}}: {{product}} is back in stock. {{shopUrl}}",
      },
      inbox: {
        subject: "{{product}} is back in stock",
        body: "{{product}} is available again. Stock is limited.",
      },
    },
    inboxData: ["shopUrl", "productId", "path"],
  }),
];
