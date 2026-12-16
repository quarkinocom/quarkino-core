import { FORM_STORE, FORM_STORE_KEY } from "../../modules/kernel/public/form-store.js";
import { defineStrategy } from "../strategies/define.js";
import {
  findFormByIdForOrg,
  findFormBySlugForOrg,
} from "../../repositories/form/form.repository.js";

/**
 * Engagement's forms, answering the kernel's `kernel.references.forms` (M76
 * T76.2): what a shipping method's questions and a content type's lead or case
 * form resolve through, each read inside the organisation the kernel names.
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
  },
});
