import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * Commerce ops-alert events (M29 T29.18, extended by M38 T38.3c). All target the
 * ADMIN/ops audience and
 * are strictly opt-in (a setting, default off) so a quiet instance is never
 * noisy. Deduped per day so a repeated sweep never storms the inbox. The payload
 * carries only the currency/rate identity and the window — never a rate blob, a
 * provider secret or a VAT id.
 *
 *   - `commerce.exchange_rate.stale` — a display currency's newest rate is older
 *     than the configured window, so storefront conversions are being suppressed.
 *   - `commerce.tax_rate.expiring` — an effective-dated rate ends within the
 *     window with no successor queued: a VAT rate about to silently lapse.
 *   - `commerce.shipping_rate.unquotable` — a stored shipping rate is in a
 *     currency checkout cannot convert, so its delivery option is missing from
 *     checkout (#1120).
 */
export const commerceEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    // M39 T39.3c. Discretionary discounting is the textbook internal-fraud path
    // in retail, and the owner's decision (D39.1) removed the ceiling — so the
    // controls that remain are the capability, the mandatory reason, and
    // somebody FINDING OUT. This is the last one. Opt-in like its neighbours,
    // because a shop that discounts routinely does not want an email per sale.
    //
    // The payload carries the amount and the reason and NOT the customer: who
    // gave away what is an ops question, and the ops inbox has a wider
    // readership than the order does.
    key: "commerce.order.discretionary_discount",
    label: "Discretionary discount given (ops)",
    description: "An operator set a price nobody published, on an order at the desk.",
    audience: { admin: true },
    group: "ops_commerce",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["orderNumber", "amount", "reason", "actor", "instrument"],
    defaults: {
      subject: "Discretionary {{instrument}} on {{orderNumber}}",
      body: "<p><strong>{{actor}}</strong> applied a discretionary {{instrument}} of <strong>{{amount}}</strong> to order <strong>{{orderNumber}}</strong>.</p><p>Reason given: {{reason}}</p>",
    },
  }),
  defineNotificationEvent({
    // M39 T39.4d. A hold that expires silently is a lost sale nobody knew
    // about — the customer asked for the piece to be kept and then simply
    // stopped hearing about it. Goes to the HOLDER, in the language the hold
    // was taken in.
    key: "reservation.expiring",
    label: "A held piece is about to be released",
    description: "A reservation is approaching its expiry and nobody has bought the piece yet.",
    audience: { user: true },
    group: "stock_and_holds",
    transactional: true,
    channels: ["EMAIL_SMTP", "sms", "inbox"],
    routedOffByDefault: ["sms"],
    // A pattern or nothing on a gateway that sends them, as the order notices
    // (`order.events.ts`): with none bound the delivery fails, saying so.
    smsForm: "pattern",
    variables: ["title", "reference", "expiresAt", "hoursLeft"],
    defaults: {
      subject: "{{title}} is reserved for you until {{expiresAt}}",
      body: "<p>We are still holding <strong>{{title}}</strong> ({{reference}}) for you, but only for another {{hoursLeft}} hour(s) — after that it goes back on sale.</p><p>If you would like more time, just reply and we will arrange it.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "{{title}} is held until {{expiresAt}}",
        body: "{{siteName}}: {{title}} ({{reference}}) is held for you until {{expiresAt}}.",
      },
      inbox: {
        subject: "{{title}} is held until {{expiresAt}}",
        body: "We are holding {{title}} ({{reference}}) for another {{hoursLeft}} hour(s).",
      },
    },
    inboxData: ["reference"],
  }),
  defineNotificationEvent({
    key: "commerce.sale_rules.changed",
    label: "Sale rules changed (ops)",
    description: "An admin changed a sale-rule panel on a shop type.",
    audience: { admin: true },
    group: "ops_commerce",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["type", "panel", "changedKeys", "actor"],
    defaults: {
      subject: "Sale rules changed: {{panel}} on {{type}}",
      body: "<p><strong>{{actor}}</strong> changed the <strong>{{panel}}</strong> panel on the <strong>{{type}}</strong> shop type. Fields: {{changedKeys}}.</p>",
    },
  }),
  defineNotificationEvent({
    key: "commerce.exchange_rate.stale",
    label: "Exchange rate stale (ops)",
    description: "A display currency's newest exchange rate is older than the configured window.",
    audience: { admin: true },
    group: "ops_commerce",
    feature: "catalog",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["currency", "base", "ageDays", "lastUpdated"],
    defaults: {
      subject: "Exchange rate stale: {{base}}→{{currency}}",
      body: "<p>The exchange rate for <strong>{{base}}→{{currency}}</strong> is {{ageDays}} day(s) old (last updated {{lastUpdated}}). Storefront conversions to {{currency}} are being suppressed until a fresh rate is recorded.</p>",
    },
  }),
  defineNotificationEvent({
    key: "commerce.tax_rate.expiring",
    label: "Tax rate expiring (ops)",
    description: "An effective-dated tax rate ends within the window with no successor.",
    audience: { admin: true },
    group: "ops_commerce",
    feature: "catalog",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["rateName", "taxClass", "taxZone", "validTo", "daysLeft"],
    defaults: {
      subject: "Tax rate expiring: {{rateName}} ({{daysLeft}}d)",
      body: "<p>The tax rate <strong>{{rateName}}</strong> ({{taxClass}} · {{taxZone}}) expires on {{validTo}} — in {{daysLeft}} day(s) — with no successor rate queued. Add a follow-on rate before it lapses.</p>",
    },
  }),
  defineNotificationEvent({
    // #1120. Since #1087 an unconvertible rate makes its method UNAVAILABLE at
    // quote time, which is right for the customer and invisible to the shop:
    // the option simply is not there. The payload names the method, the zone
    // and the two currencies; the fix is an exchange rate or a re-priced rate.
    key: "commerce.shipping_rate.unquotable",
    label: "Shipping rate cannot be quoted (ops)",
    description:
      "A stored shipping rate is priced in a currency that cannot be converted to the shop's default, so its delivery option is missing from checkout.",
    audience: { admin: true },
    group: "ops_commerce",
    feature: "shipping",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["method", "zone", "currency", "base"],
    defaults: {
      subject: "Delivery option unavailable: {{method}} to {{zone}}",
      body: "<p>The <strong>{{method}}</strong> rate for <strong>{{zone}}</strong> is priced in {{currency}}, and there is no exchange rate from {{currency}} to {{base}} in effect. Checkout cannot quote it, so customers in {{zone}} are not offered {{method}}.</p><p>Record a {{currency}}→{{base}} exchange rate, or re-price the rate in {{base}}.</p>",
    },
  }),
  defineNotificationEvent({
    key: "commerce.stock.drift",
    label: "Stock figure disagrees with the ledger (ops)",
    description:
      "A unit's cached stock figure does not match the sum of its movements — something changed stock outside the ledger's write point.",
    audience: { admin: true },
    group: "ops_commerce",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["code", "cached", "ledger", "drift"],
    defaults: {
      subject: "Stock drift: {{code}} says {{cached}}, the ledger says {{ledger}}",
      body: "<p>The stock figure for <strong>{{code}}</strong> is {{cached}}, but its movements add up to {{ledger}} — a drift of {{drift}}.</p><p>Nothing has been corrected. The drift is evidence that something changed stock without writing a movement, and correcting it first throws that evidence away. Run <code>npm run inventory:reconcile</code> to see the full picture, and <code>-- --correct</code> once the cause is understood.</p>",
    },
  }),
  defineNotificationEvent({
    key: "commerce.stock.low",
    label: "Stock running low (ops)",
    description: "A unit's balance fell to or below the low-stock threshold an operator set.",
    audience: { admin: true },
    group: "ops_commerce",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["code", "quantity", "threshold"],
    defaults: {
      subject: "Low stock: {{code}} is down to {{quantity}}",
      body: "<p><strong>{{code}}</strong> is down to {{quantity}}, at or below the low-stock threshold of {{threshold}}.</p><p>This fires once while the balance stays low — not once per order — so it is safe to leave switched on.</p>",
    },
  }),
  // --- the reminders that send themselves (M41 T41.5d) ----------------------

  defineNotificationEvent({
    key: "order.unpaid_reminder",
    label: "An order is waiting to be paid",
    description:
      "An order was placed and never paid. Fires at each configured offset, the last of them before the workflow's auto-cancel — a reminder to pay for something that has already been cancelled is worse than no reminder.",
    audience: { user: true },
    group: "order_lifecycle",
    // The transaction telling somebody about itself: they placed this order and
    // it is waiting on them. It reaches a guest for the same reason the
    // confirmation does.
    transactional: true,
    guestCapable: true,
    channels: ["EMAIL_SMTP"],
    variables: ["orderNumber", "formattedTotal"],
    defaults: {
      subject: "Your {{siteName}} order {{orderNumber}} is waiting for payment",
      body: "<p>Your order <strong>{{orderNumber}}</strong> for {{formattedTotal}} has not been paid yet, and we are holding it for you.</p><p>If you have changed your mind, you do not have to do anything — it will be released on its own.</p>",
    },
  }),
  defineNotificationEvent({
    key: "cart.abandoned_reminder",
    label: "A basket was left behind",
    description:
      "Somebody put things in a basket and did not come back. MARKETING: sent because we want the sale, which is what that word means. Who may lawfully receive it is decided per recipient — a previous customer under the EU soft opt-in, anybody else only with explicit consent.",
    audience: { user: true },
    group: "marketing",
    feature: "cart",
    // NOT transactional, and this is the owner's decision of 2026-08-31. The
    // classification was very nearly chosen to make a technical path work,
    // which is the permissive-direction error: it would not have made the
    // sending lawful, only made the system stop asking.
    transactional: false,
    channels: ["EMAIL_SMTP"],
    variables: ["itemCount", "unsubscribeUrl"],
    defaults: {
      subject: "You left {{itemCount}} item(s) in your {{siteName}} basket",
      body: '<p>Your basket is still here with {{itemCount}} item(s) in it.</p><p>If you would rather not hear about this, <a href="{{unsubscribeUrl}}">unsubscribe here</a> and it stops for good.</p>',
    },
  }),
  defineNotificationEvent({
    key: "customer.dormant_reminder",
    label: "A customer has not bought in a long time",
    description:
      "A nudge to somebody who used to buy and has not lately. Marketing wearing a transactional coat, and classified accordingly — the consent gate is what stops it reaching somebody who never agreed.",
    audience: { user: true },
    group: "marketing",
    feature: "checkout",
    transactional: false,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "unsubscribeUrl"],
    defaults: {
      subject: "It has been a while — {{siteName}}",
      body: '<p>Hello {{firstName}}, it has been a while since your last order and we wanted to say hello.</p><p>If you would rather not hear from us, <a href="{{unsubscribeUrl}}">unsubscribe here</a> and it stops for good.</p>',
    },
  }),
];
