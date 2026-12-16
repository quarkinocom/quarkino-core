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
