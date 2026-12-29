/** English catalogue: the notification events' names, as the panel shows them (#20 D14). */
export const enEngagementEventLabels: Readonly<Record<string, string>> = {
  "engagement_event.case.document_reviewed.label": "Case document reviewed",
  "engagement_event.case.document_reviewed.description":
    "When an operator approves or refuses a document of a case. Sent to the person whose case it is.",
  "engagement_event.case.status_changed.label": "Case status changed",
  "engagement_event.case.status_changed.description":
    "When a case moves to another status. Sent to the person whose case it is.",
  "engagement_event.case.submitted.label": "Case submitted",
  "engagement_event.case.submitted.description":
    "When somebody submits a case. Sent to that person, to confirm it was received.",
  "engagement_event.case.submitted.ops.label": "New case submitted (ops)",
  "engagement_event.case.submitted.ops.description":
    "When a new case is submitted. Sent to the operations addresses.",
  "engagement_event.form.admin_reply.label": "Form admin reply",
  "engagement_event.form.admin_reply.description":
    "When an operator answers a form somebody sent. Sent to the person who sent the form, with the answer.",
  "engagement_event.form.lead_notification.label": "New lead (ops)",
  "engagement_event.form.lead_notification.description":
    "When somebody sends a form. Sent to the form's own recipients, or to those in the settings.",
  "engagement_event.form.submission_ack.label": "Form submission acknowledgement",
  "engagement_event.form.submission_ack.description":
    "When somebody sends a form. Sent to that person, to confirm it was received.",
  "engagement_event.newsletter.confirm.label": "Newsletter confirmation",
  "engagement_event.newsletter.confirm.description":
    "When somebody subscribes to the newsletter. Sent to the address they entered, with the link that confirms it.",
  "engagement_event.profile.approved.label": "Your public profile was approved",
  "engagement_event.profile.approved.description":
    "When an operator approves somebody's public profile. Sent to that person.",
  "engagement_event.profile.rejected.label": "Your public profile was not approved",
  "engagement_event.profile.rejected.description":
    "When an operator declines somebody's public profile. Sent to that person.",
  "engagement_event.ugc.approved.label": "Your post was approved",
  "engagement_event.ugc.approved.description":
    "When a review or comment is approved and shown. Sent to its author.",
  "engagement_event.ugc.rejected.label": "Your post was not published",
  "engagement_event.ugc.rejected.description":
    "When a review or comment is declined. Sent to its author.",
  "engagement_event.ugc.replied.label": "An official reply to your post",
  "engagement_event.ugc.replied.description":
    "When an operator answers a review or comment in public. Sent to its author.",
  "engagement_event.ugc.reported.ops.label": "UGC auto-held after reports (ops)",
  "engagement_event.ugc.reported.ops.description":
    "When enough people report a review or comment that it is hidden until an operator looks. Sent to the operations addresses.",
  "engagement_event.ugc.submitted.ops.label": "New UGC submitted (ops)",
  "engagement_event.ugc.submitted.ops.description":
    "When a new review or comment comes in, waiting for approval or already published. Sent to the operations addresses.",
};
