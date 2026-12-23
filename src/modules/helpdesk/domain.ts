import type { Contributions } from "../contributions.js";
import { capabilitiesNamed } from "../../services/authz/capability-registry.js";
import {
  helpdeskAgentProfilesSection,
  helpdeskSupportSection,
  helpdeskVisitorsSection,
} from "../../services/helpdesk/lifecycle/export.js";
import { ticketFromFormHandler } from "../../services/helpdesk/ticket/intake.service.js";

/**
 * What the `helpdesk` module adds to the kernel's registries (D-011 §8.1,
 * #182): its six capabilities, composed only where the module is (the system
 * roles that hold them, `support_agent` and `support_lead`, are the kernel's),
 * its sections of a person's copy of their data, and what it does when a form
 * is submitted.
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
  // The sections of a person's copy rendered from its own tables: their
  // conversations, their linked chat visitors (#183), and an operator's
  // live-chat profiles (#183).
  exportSectionBuilders: [
    helpdeskSupportSection,
    helpdeskVisitorsSection,
    helpdeskAgentProfilesSection,
  ],
  // #182 C7: a form's submission opens a ticket, where its organisation names
  // the form (`helpdesk_intake_forms`). On the kernel's event, so the
  // helpdesk depends on the kernel and not on engagement, which keeps forms.
  eventHandlers: [ticketFromFormHandler],
} satisfies Contributions;
