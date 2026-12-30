import { defineDomainEvent } from "../../../services/events/define.js";

/**
 * The facts engagement states (M76 T76.3). Part of engagement's public entry: a
 * module imports an event from here to type its handler, and nothing else.
 */

export interface FormSubmittedPayload {
  readonly submissionId: string;
  readonly formId: string;
  readonly organizationId: string;
}

/**
 * A visitor submitted a form. Written with the submission's row. 🔒 The
 * answers, and who gave them, are not in it: a handler reads the submission by
 * id, and so reads what it is allowed to at that time.
 */
export interface ReviewModeratedPayload {
  readonly postId: string;
  /** The entry the review is on, whose page shows it and counts its rating. */
  readonly entryId: string;
  readonly organizationId: string;
  /** Where the review stands now. Only an `APPROVED` one is public. */
  readonly status: "PENDING" | "APPROVED" | "REJECTED" | "SPAM";
  /**
   * The entry's page, as the `content.entry.*` events carry it. All three
   * together, and only while the entry is live: a draft and a trashed entry
   * have no page to rebuild, and their address is not told to a receiver.
   */
  readonly typeKey?: string;
  readonly slug?: string;
  readonly entryLocale?: string;
}

/**
 * A review's moderation state changed: a moderator decided it, or the
 * community's reports put it back on hold. Written with the status, so a page
 * that shows reviews and their average is rebuilt exactly when one moved in or
 * out of it. A decision that leaves the status where it was states nothing.
 * 🔒 Ids and the entry's address: neither the author nor the text.
 */
export const REVIEW_MODERATED = defineDomainEvent<ReviewModeratedPayload>({
  key: "engagement.review.moderated",
  since: "1.0.0",
  contractTest: "test/integration/review-moderated-event.test.ts",
  description: "A review was approved, rejected, marked spam, or put back on hold.",
  schema: {
    type: "object",
    required: ["postId", "entryId", "organizationId", "status"],
    additionalProperties: false,
    properties: {
      postId: { type: "string", minLength: 1, maxLength: 64 },
      entryId: { type: "string", minLength: 1, maxLength: 64 },
      organizationId: { type: "string", minLength: 1, maxLength: 64 },
      status: { type: "string", enum: ["PENDING", "APPROVED", "REJECTED", "SPAM"], maxLength: 8 },
      typeKey: { type: "string", minLength: 1, maxLength: 191 },
      slug: { type: "string", minLength: 1, maxLength: 2048 },
      entryLocale: { type: "string", minLength: 1, maxLength: 35 },
    },
  },
});

export const FORM_SUBMITTED = defineDomainEvent<FormSubmittedPayload>({
  key: "engagement.form.submitted",
  since: "1.0.0",
  contractTest: "test/integration/domain-event-emitters.test.ts",
  description: "A visitor submitted a form.",
  schema: {
    type: "object",
    required: ["submissionId", "formId", "organizationId"],
    additionalProperties: false,
    properties: {
      submissionId: { type: "string", minLength: 1, maxLength: 64 },
      formId: { type: "string", minLength: 1, maxLength: 64 },
      organizationId: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
});
