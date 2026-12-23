import type { Contributions } from "../contributions.js";
import { capabilitiesNamed } from "../../services/authz/capability-registry.js";
import { helpdeskSupportSection } from "../../services/helpdesk/lifecycle/export.js";

/**
 * What the `helpdesk` module adds to the kernel's registries (D-011 §8.1,
 * #182): its six capabilities, composed only where the module is (the system
 * roles that hold them, `support_agent` and `support_lead`, are the kernel's),
 * and its section of a person's copy of their data.
 */
export const HELPDESK_DOMAIN = {
  capabilities: capabilitiesNamed([
    "helpdesk:work",
    "helpdesk:assign",
    "helpdesk:oversee",
    "helpdesk:configure",
    "helpdesk:moderate",
    "helpdesk:reports",
  ]),
  // The `support` section of a person's copy, rendered from its own tables.
  exportSectionBuilders: [helpdeskSupportSection],
} satisfies Contributions;
