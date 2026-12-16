import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * Form-builder events: the submitter acknowledgement, the admin's reply back to
 * the submitter, and the lead notification to the ops inbox. Pure data.
 * `fieldsText` is a producer-flattened, presentational rendering of the
 * submission's fields (the pure {{var}} engine can't loop over a list itself).
 */
export const formEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "form.submission_ack",
    label: "Form submission acknowledgement",
    description: "Confirms to the submitter that their request was received.",
    audience: { user: true },
    group: "enquiries",
    feature: "forms",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    // `ackSubject`/`heading`/`message` carry the form's own per-form copy (with
    // fallbacks resolved by the producer), so one template serves every form.
    variables: ["formTitle", "ackSubject", "heading", "message", "submitterName"],
    defaults: {
      subject: "{{ackSubject}}",
      body: "<p>{{heading}}</p><p>{{message}}</p><p>With regard, the {{siteName}} team.</p>",
    },
  }),
  defineNotificationEvent({
    key: "form.admin_reply",
    label: "Form admin reply",
    description: "An admin's written reply, emailed back to the person who submitted the form.",
    audience: { user: true },
    group: "enquiries",
    feature: "forms",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["formTitle", "replyBody", "submitterName"],
    defaults: {
      subject: "A reply to your request",
      body: "<p>Dear {{submitterName}},</p><p>{{replyBody}}</p><p>Regarding your {{formTitle}} request.</p>",
    },
  }),
  defineNotificationEvent({
    key: "form.lead_notification",
    label: "New lead (ops)",
    description: "Alerts the ops inbox that a new form submission (lead) arrived.",
    audience: { admin: true },
    group: "ops_inbox",
    feature: "forms",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["formTitle", "submitterName", "submitterEmail", "submitterPhone", "fieldsText"],
    defaults: {
      subject: "New lead — {{siteName}}",
      body: "<p>A new <strong>{{formTitle}}</strong> submission arrived.</p><p>From: {{submitterName}} ({{submitterEmail}}, {{submitterPhone}})</p><pre>{{fieldsText}}</pre>",
    },
  }),
];
