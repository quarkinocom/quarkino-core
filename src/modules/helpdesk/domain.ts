import type { Contributions } from "../contributions.js";
import { capabilitiesNamed } from "../../services/authz/capability-registry.js";
import {
  helpdeskAgentProfilesSection,
  helpdeskSupportSection,
  helpdeskVisitorsSection,
} from "../../services/helpdesk/lifecycle/export.js";
import { ticketFromFormHandler } from "../../services/helpdesk/ticket/intake.service.js";
import { helpdeskRequesterEvents } from "../../services/helpdesk/guest/events.js";
import { HELPDESK_STREAM_KINDS } from "../../services/helpdesk/realtime/kinds.js";
import { helpdeskRequesterErased } from "../../services/helpdesk/lifecycle/erasure.js";
import { helpdeskRetentionEvents } from "../../services/helpdesk/lifecycle/events.js";
import { HELPDESK_MERGE_STEPS } from "../../services/helpdesk/lifecycle/merge.js";
import { helpdeskFilesRemoved } from "../../services/helpdesk/lifecycle/organization-delete.js";
import {
  helpdeskAttachmentDoor,
  helpdeskAttachmentPolicy,
  helpdeskMessageIntent,
} from "../../services/helpdesk/requester/attachments.service.js";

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
  // #182 C6: what a guest is emailed (their link), and a message's files: the
  // policy they are accepted under, what an upload is for, and the door that
  // decides who reads one.
  notificationEvents: [...helpdeskRequesterEvents, ...helpdeskRetentionEvents],
  uploadPolicies: [helpdeskAttachmentPolicy],
  assetIntents: [helpdeskMessageIntent],
  strategies: [helpdeskAttachmentDoor],
  // #182 C9: what the open screens are told (D-011 §5.3): the requester's
  // thread, the desk's conversation, an operator's own list, and the queues.
  streamKinds: [...HELPDESK_STREAM_KINDS],
  // #182 C12 (D-011 §4.8, §4.9): the data lifecycle. What an erasure does
  // beyond the map, what a merge cannot do in one statement, the files an
  // organisation's delete would leave behind, and the notice before the guest
  // backstop purges.
  accountErasureSteps: [helpdeskRequesterErased],
  accountMergeSteps: HELPDESK_MERGE_STEPS,
  organizationDeleteSteps: [helpdeskFilesRemoved],
} satisfies Contributions;
