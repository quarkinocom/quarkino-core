import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * Return-lifecycle events, and the invoice's overdue reminder (M40 T40.1g, T40.2f).
 *
 * A return is the moment a customer is least confident about a purchase, and
 * silence is the failure mode — so there is an event at every point where the
 * state of their claim changes, plus one to ops when a claim is raised so the
 * queue is not a place things are discovered late.
 *
 * ## `transactional` is deliberately ABSENT
 *
 * M41 is making `transactional` a REQUIRED property on every event definition.
 * It is not in `NotificationEventDefinition` on this branch's base, so writing
 * it here would fail `tsc` rather than being ignored.
 *
 * **Every event in this file is `transactional: true`**, and the reason is the
 * same for all six: the recipient asked for the thing, is owed the outcome of a
 * decision about their own money, or owes us money. A customer who requested a
 * return is owed its result whether or not they ever opted into anything; a
 * buyer on net-30 is owed the reminder for the same reason; and the ops copy
 * goes to staff about their own queue. None of these is a marketing call.
 * Whoever merges M41 should set `transactional: true` on all six.
 *
 * What the customer is told of a return may go as a text too, seeded off as the
 * order's notices are (#69): a buyer with a phone and no email had no other way
 * to hear of it.
 */
export const claimEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    // M40, GDPR Art. 12/17. A partial erasure has to be TOLD, not merely done:
    // the failure mode is a person who believes they are gone and is not. It
    // names what is retained, why, and the date the obligation expires — after
    // which the request is carried out automatically.
    key: "privacy.erasure_deferred",
    transactional: true,
    label: "Erasure partly deferred by a legal obligation",
    description:
      "Tells a data subject which records a retention obligation keeps, and when they will go.",
    audience: { user: true },
    group: "account_updates",
    channels: ["EMAIL_SMTP"],
    variables: ["documentCount", "documentNumbers", "retainedUntil"],
    defaults: {
      subject: "Your erasure request — what we have removed, and what we must keep",
      body:
        "<p>We have removed your personal data from {{siteName}}.</p><p>{{documentCount}} " +
        "invoice(s) — {{documentNumbers}} — must be kept until <strong>{{retainedUntil}}</strong>, " +
        "because tax law requires us to hold them for a fixed period. We cannot alter them in the " +
        "meantime, and they are not used for anything else.</p><p>Your request is recorded against " +
        "them: on that date they are deleted automatically and nothing of yours remains.</p>",
    },
  }),
  defineNotificationEvent({
    // M40 T40.2f. Not a return event, but it belongs beside them rather than in
    // `order.events.ts`: it is about the DOCUMENT rather than about the order's
    // progress, and this is the milestone's file.
    key: "invoice.overdue",
    transactional: true,
    label: "Invoice overdue",
    description: "Reminds a buyer on payment terms that an invoice has passed its due date.",
    audience: { user: true },
    group: "money",
    channels: ["EMAIL_SMTP", "sms"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["documentNumber", "orderNumber", "formattedTotal", "dueDate", "ageDays"],
    defaults: {
      subject: "Invoice {{documentNumber}} is now due",
      body:
        "<p>Invoice <strong>{{documentNumber}}</strong> for {{formattedTotal}} fell due on " +
        "{{dueDate}}, {{ageDays}} day(s) ago.</p><p>If you have already sent it, thank you — " +
        "this crossed with your payment.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Invoice {{documentNumber}} is now due",
        body: "{{siteName}}: invoice {{documentNumber}} for {{formattedTotal}} fell due on {{dueDate}}. If you have already paid it, thank you.",
      },
    },
  }),
  defineNotificationEvent({
    key: "claim.raised",
    transactional: true,
    label: "Return raised",
    description: "Confirms to the customer that their return has been received as a request.",
    audience: { user: true },
    group: "claim_progress",
    channels: ["EMAIL_SMTP", "sms"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["claimNumber", "orderNumber", "reasonName"],
    defaults: {
      subject: "We have your return request {{claimNumber}}",
      body:
        "<p>We have your return request <strong>{{claimNumber}}</strong> for order " +
        "{{orderNumber}} ({{reasonName}}).</p><p>We will write again as soon as the pieces " +
        "reach us.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Return {{claimNumber}} received",
        body: "{{siteName}}: we have your return request {{claimNumber}} for order {{orderNumber}}.",
      },
    },
  }),
  defineNotificationEvent({
    key: "claim.raised.ops",
    transactional: true,
    label: "Return raised (ops)",
    description: "Tells the back office a new return is in the queue.",
    audience: { admin: true },
    group: "ops_inbox",
    channels: ["EMAIL_SMTP"],
    variables: ["claimNumber", "orderNumber", "reasonName"],
    defaults: {
      subject: "New return {{claimNumber}} on order {{orderNumber}}",
      body: "<p>Return <strong>{{claimNumber}}</strong> was raised: {{reasonName}}.</p>",
    },
  }),
  defineNotificationEvent({
    // M51 T51.8a (#317). A queue with an age filter and no alarm is a queue
    // where old claims are visible to whoever thinks to filter for them.
    key: "claim.ageing",
    transactional: true,
    label: "Return is overdue (ops)",
    description:
      "A return has sat in one state past its configured threshold. Names the claim, its age, " +
      "its state and its customer, so the alert is actionable without opening the queue.",
    audience: { admin: true },
    group: "ops_commerce",
    channels: ["EMAIL_SMTP"],
    variables: ["claimNumber", "stateName", "ageHours", "customer", "reasonName"],
    defaults: {
      subject: "Return {{claimNumber}} has been {{stateName}} for {{ageHours}} hours",
      body:
        "<p>Return <strong>{{claimNumber}}</strong> ({{reasonName}}) for {{customer}} has been " +
        "in <strong>{{stateName}}</strong> for {{ageHours}} hours.</p>",
    },
  }),
  defineNotificationEvent({
    key: "claim.received",
    transactional: true,
    label: "Returned goods received",
    description: "Tells the customer the pieces arrived and an inspection follows.",
    audience: { user: true },
    group: "claim_progress",
    channels: ["EMAIL_SMTP", "sms"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["claimNumber", "orderNumber"],
    defaults: {
      subject: "Your return {{claimNumber}} has reached us",
      body:
        "<p>The pieces for return <strong>{{claimNumber}}</strong> have reached us. We will " +
        "inspect them and write again with the outcome.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Return {{claimNumber}} reached us",
        body: "{{siteName}}: the pieces of your return {{claimNumber}} reached us. We will inspect them.",
      },
    },
  }),
  defineNotificationEvent({
    key: "claim.finalised",
    transactional: true,
    label: "Return finalised",
    description: "Tells the customer what was refunded, and when to expect it.",
    audience: { user: true },
    group: "money",
    channels: ["EMAIL_SMTP", "sms"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["claimNumber", "orderNumber", "formattedRefund"],
    defaults: {
      subject: "Your return {{claimNumber}} is complete",
      body:
        "<p>Return <strong>{{claimNumber}}</strong> is complete. We have refunded " +
        "{{formattedRefund}} to the method you paid with; your bank usually shows it within a " +
        "few working days.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Return {{claimNumber}} is complete",
        body: "{{siteName}}: your return {{claimNumber}} is complete. Refunded: {{formattedRefund}}.",
      },
    },
  }),
  defineNotificationEvent({
    key: "claim.rejected",
    transactional: true,
    label: "Return rejected",
    description: "Tells the customer a return was declined, with the recorded reason.",
    audience: { user: true },
    group: "claim_progress",
    channels: ["EMAIL_SMTP", "sms"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    // The operator's recorded reason travels to the customer. It is what the
    // person is owed on a refusal — a rejection without one is the worst
    // possible message to receive.
    variables: ["claimNumber", "orderNumber", "rejectionReason"],
    defaults: {
      subject: "About your return {{claimNumber}}",
      body:
        "<p>We are not able to accept return <strong>{{claimNumber}}</strong>.</p>" +
        "<p>{{rejectionReason}}</p><p>Reply to this message if that is not what you expected " +
        "and we will look again.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Return {{claimNumber}} not accepted",
        body: "{{siteName}}: we could not accept your return {{claimNumber}}: {{rejectionReason}}",
      },
    },
  }),
];

/** The kernel's (M72 T72.3): an erasure is the account's, whatever it deferred. */
export const erasureEvents: readonly NotificationEventDefinition[] = claimEvents.filter((event) =>
  event.key.startsWith("privacy."),
);

/** Commerce's: returns, refunds and the invoices they touch. */
export const returnEvents: readonly NotificationEventDefinition[] = claimEvents.filter(
  (event) => !event.key.startsWith("privacy."),
);
