import {
  FORM_STORE,
  FORM_STORE_KEY,
  type SubmittedAnswer,
} from "../../modules/kernel/public/form-store.js";
import { defineStrategy } from "../strategies/define.js";
import {
  findFormByIdForOrg,
  findFormBySlugForOrg,
} from "../../repositories/form/form.repository.js";
import { findSubmissionForStore } from "../../repositories/form/form-submission.repository.js";

/** The stored answers, `[{ key, label, type, value }]`, as the kernel's port names them. */
function answersOf(json: unknown): SubmittedAnswer[] {
  if (!Array.isArray(json)) return [];
  const answers: SubmittedAnswer[] = [];
  for (const entry of json as unknown[]) {
    if (!entry || typeof entry !== "object") continue;
    const { key, label, value } = entry as { key?: unknown; label?: unknown; value?: unknown };
    const name = typeof label === "string" && label !== "" ? label : key;
    if (typeof name !== "string") continue;
    answers.push({ label: name, value: value ?? null });
  }
  return answers;
}

/**
 * Engagement's forms, answering the kernel's `kernel.references.forms` (M76
 * T76.2): what a shipping method's questions and a content type's lead or case
 * form resolve through, each read inside the organisation the kernel names;
 * and (#182 C7) a submission, for a module reacting to `kernel.form.submitted`.
 */
export const engagementFormStore = defineStrategy(FORM_STORE, {
  key: FORM_STORE_KEY,
  label: "Forms",
  implementation: {
    byId(id, organizationId) {
      return findFormByIdForOrg(id, organizationId);
    },
    bySlug(slug, organizationId, audience) {
      return findFormBySlugForOrg(slug, organizationId, audience);
    },
    async submissionById(id, organizationId) {
      const row = await findSubmissionForStore(id, organizationId);
      if (!row) return null;
      const { form, valuesJson, ...submission } = row;
      return { ...submission, formTitle: form.title, answers: answersOf(valuesJson) };
    },
  },
});
