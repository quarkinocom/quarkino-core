import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * Case-engine events (M22, routed through the inbox by M41 T41.3b).
 *
 * The three user-facing ones used to do TWO things: send an email through
 * `notify()` and write a `UserNotification` row directly. Two paths writing one
 * table diverge, and the symptom is a customer whose case update looks unlike
 * every other notification they get — so the direct writes are gone and these
 * events simply route to the `inbox` kind as well as to `email`.
 *
 * `defaultsByKind` carries the inbox copy, and it is WORD FOR WORD what the
 * direct writer produced. That is the migration-safety property T41.3b AC1
 * asks for: case notifications are user-visible today, and a regression here is
 * noticed immediately.
 */
export const caseEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "case.submitted",
    label: "Case submitted",
    description: "Confirms to the user that their case was submitted.",
    audience: { user: true },
    group: "case_progress",
    feature: "cases",
    transactional: true,
    channels: ["EMAIL_SMTP", "inbox"],
    variables: ["caseLabel", "trackingCode", "caseId"],
    inboxData: ["caseId", "trackingCode"],
    defaults: {
      subject: "Your case has been submitted — {{trackingCode}}",
      body: "<p>Your {{caseLabel}} has been submitted. Your tracking code is <strong>{{trackingCode}}</strong>.</p>",
    },
    defaultsByKind: {
      inbox: {
        subject: "Case submitted",
        body: "Your {{caseLabel}} was submitted. Tracking code {{trackingCode}}.",
      },
    },
  }),
  defineNotificationEvent({
    key: "case.status_changed",
    label: "Case status changed",
    description: "Notifies the user their case moved to a new status.",
    audience: { user: true },
    group: "case_progress",
    feature: "cases",
    transactional: true,
    channels: ["EMAIL_SMTP", "inbox"],
    variables: ["caseLabel", "trackingCode", "status", "caseId", "note"],
    inboxData: ["caseId", "status", "trackingCode"],
    defaults: {
      subject: "Your case status is now “{{status}}” — {{trackingCode}}",
      body: "<p>Your {{caseLabel}} ({{trackingCode}}) has moved to <strong>{{status}}</strong>.</p><p>{{note}}</p>",
    },
    defaultsByKind: {
      inbox: {
        subject: "Case status updated",
        body: "Your {{caseLabel}} ({{trackingCode}}) is now “{{status}}”. {{note}}",
      },
    },
  }),
  defineNotificationEvent({
    key: "case.document_reviewed",
    label: "Case document reviewed",
    description: "Notifies the user a document was approved or rejected.",
    audience: { user: true },
    group: "case_progress",
    feature: "cases",
    transactional: true,
    channels: ["EMAIL_SMTP", "inbox"],
    variables: ["documentType", "status", "note", "documentId"],
    inboxData: ["documentId", "status"],
    defaults: {
      subject: "A case document was {{status}}",
      body: "<p>Your <strong>{{documentType}}</strong> document was <strong>{{status}}</strong>.</p><p>{{note}}</p>",
    },
    defaultsByKind: {
      inbox: {
        subject: "Document {{status}}",
        body: "Your {{documentType}} document was {{status}}.",
      },
    },
  }),
  defineNotificationEvent({
    key: "case.submitted.ops",
    label: "New case submitted (ops)",
    description: "Alerts the case inbox that a new case was submitted.",
    audience: { admin: true },
    group: "ops_inbox",
    feature: "cases",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["caseLabel", "trackingCode", "email"],
    defaults: {
      subject: "New case submitted — {{trackingCode}}",
      body: "<p>A new {{caseLabel}} was submitted ({{trackingCode}}) by {{email}}.</p>",
    },
  }),
];
