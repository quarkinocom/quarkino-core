import { defineReferenceData } from "../../../data/reference/define.js";
import { tableStore } from "../../../data/reference/stores.js";

/**
 * The reminders, as commerce's reference data (M41 T41.5d; M71 T71.4).
 *
 * Commerce's, not the kernel's, although they are notifications: every one
 * fires on commerce state (a hold, an unpaid order, an abandoned basket, a
 * customer who stopped buying), so an instance without commerce has nothing
 * to remind anybody of.
 *
 * Every one of them is OFF by default. A shop that upgrades has not decided to
 * start emailing its customers on a timer, and turning that on for them would
 * be making the decision on their behalf, the same reason the metered channels
 * default off. The copy and the wiring converge; the switch, the offsets and
 * the batch size are what an operator changes in the panel.
 */

export const REMINDERS = [
  {
    key: "reservation.expiring",
    label: "A held piece is about to be released",
    description:
      "Tells the holder before their 48-hour hold lapses. This is M39 T39.4d's implementation, adopted rather than rebuilt — its dedupe key carries the hold's extension count, so extending a hold opens a new window with its own notice.",
    trigger: "hold_expiring",
    eventKey: "reservation.expiring",
    // The lead time is the shop's `hold_expiry_notice_hours` setting, read by
    // the adopted sweep, so there is nothing to offset here.
    offsetsMinutes: [] as number[],
  },
  {
    key: "order.unpaid",
    label: "An order is waiting to be paid",
    description:
      "Fires at each offset after the order was placed. The last one must precede the workflow's auto-cancel: a reminder to pay for an order that has already been cancelled is worse than no reminder.",
    trigger: "order_unpaid",
    eventKey: "order.unpaid_reminder",
    // One hour, then a day. Both comfortably inside the default auto-cancel
    // window; an operator lengthening that window may add a third.
    offsetsMinutes: [60, 1440],
  },
  {
    key: "cart.abandoned",
    label: "A basket was left behind",
    description:
      "Fires once after a basket with things in it has been idle. Marketing: a previous customer receives it under the soft opt-in, anybody else only with explicit consent.",
    trigger: "cart_abandoned",
    eventKey: "cart.abandoned_reminder",
    // Four hours. Short enough that the basket is still what they wanted, long
    // enough that somebody browsing on a lunch break is not chased.
    offsetsMinutes: [240],
  },
  {
    key: "customer.dormant",
    label: "A customer has not bought in a long time",
    description:
      "Fires once for somebody who used to buy and has not for the configured period. Consent-gated, and it reaches nobody who has not agreed.",
    trigger: "customer_dormant",
    eventKey: "customer.dormant_reminder",
    // 180 days. A year is too late to be a nudge and a month is not dormancy.
    offsetsMinutes: [180 * 24 * 60],
  },
  {
    key: "membership.expiring",
    label: "A membership is about to end",
    description:
      "Fires once at each offset before a membership that does not renew itself ends, so a lapse becomes a renewal. A member whose membership renews itself is told about the charge instead.",
    trigger: "membership_expiring",
    eventKey: "membership.expiring",
    // A week before the end, counted BEFORE the anchor rather than after it.
    offsetsMinutes: [7 * 24 * 60],
  },
] as const;

export const reminders = defineReferenceData({
  key: "notifications.reminders",
  owner: "commerce",
  description:
    "The hold-expiring, unpaid-order, abandoned-basket, dormant-customer and membership-expiring reminders, every one off.",
  since: "1.0.0",
  converge: ["label", "description", "trigger", "eventKey"],
  default: ["isEnabled", "offsetsMinutes", "batchLimit"],
  rows: () =>
    REMINDERS.map((reminder) => ({
      key: reminder.key,
      fields: {
        label: reminder.label,
        description: reminder.description,
        trigger: reminder.trigger,
        eventKey: reminder.eventKey,
        isEnabled: false,
        offsetsMinutes: [...reminder.offsetsMinutes],
        batchLimit: 200,
      },
    })),
  store: tableStore({
    table: (tx) => tx.notificationReminder,
    keyColumn: "key",
    fields: [
      "label",
      "description",
      "trigger",
      "eventKey",
      "isEnabled",
      "offsetsMinutes",
      "batchLimit",
    ],
  }),
});
