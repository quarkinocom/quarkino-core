import { wroteToTheHelpdesk } from "../../services/helpdesk/person-relation.js";
import type { Contributions } from "../contributions.js";
import { HELPDESK_DOMAIN_EVENTS } from "./public/events.js";
import { capabilitiesNamed } from "../../services/authz/capability-registry.js";
import {
  helpdeskAgentProfilesSection,
  helpdeskSupportSection,
  helpdeskVisitorsSection,
} from "../../services/helpdesk/lifecycle/export.js";
import { unassignDepartedHandler } from "../../services/helpdesk/routing/departed.service.js";
import { helpdeskDepartmentWork } from "../../services/helpdesk/routing/department-work.js";
import { BUILT_IN_ROUTING_STRATEGIES } from "../../services/helpdesk/routing/strategies.js";
import { ticketFromFormHandler } from "../../services/helpdesk/ticket/intake.service.js";
import { helpdeskRequesterEvents } from "../../services/helpdesk/guest/events.js";
import { HELPDESK_STREAM_KINDS } from "../../services/helpdesk/realtime/kinds.js";
import { HELPDESK_LIVE_STREAM_KINDS } from "../../services/helpdesk/realtime/live-kinds.js";
import { helpdeskVisitorPrincipal } from "../../services/helpdesk/chat/visitor-principal.js";
import { helpdeskChatEvents as helpdeskTranscriptEvents } from "../../services/helpdesk/chat/events.js";
import { helpdeskRequesterErased } from "../../services/helpdesk/lifecycle/erasure.js";
import { helpdeskRetentionEvents } from "../../services/helpdesk/lifecycle/events.js";
import { HELPDESK_MERGE_STEPS } from "../../services/helpdesk/lifecycle/merge.js";
import { helpdeskFilesRemoved } from "../../services/helpdesk/lifecycle/organization-delete.js";
import { helpdeskThreadEvents } from "../../services/helpdesk/notify/events.js";
import { helpdeskChatEvents as helpdeskChatNoticeEvents } from "../../services/helpdesk/notify/chat-events.js";
import { helpdeskAutoStatusEvents } from "../../services/helpdesk/ticket/auto-status-events.js";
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
  // #182 C8: a membership or a team place changed: release what they may no longer work.
  eventHandlers: [ticketFromFormHandler, unassignDepartedHandler],
  // #182 C11 (D-011 §9.3): what the helpdesk states, to its handlers and to webhooks.
  domainEvents: [...HELPDESK_DOMAIN_EVENTS],
  // Who has written to an organisation's helpdesk.
  personRelations: [wroteToTheHelpdesk],
  // #182 C6: what a guest is emailed (their link), and a message's files: the
  // policy they are accepted under, what an upload is for, and the door that
  // decides who reads one.
  // #182 C10: an agent's answer to the requester, and the operator's notices
  // (assigned to them, the requester answered). #182 C12: the notice
  // before the guest backstop purges. #183 D8: a live chat's notices.
  notificationEvents: [
    ...helpdeskRequesterEvents,
    ...helpdeskThreadEvents,
    ...helpdeskChatNoticeEvents,
    ...helpdeskRetentionEvents,
    // #182 C11: a pending ticket solved for want of an answer.
    ...helpdeskAutoStatusEvents,
    // #183 D3: the chat transcript a widget visitor asks for.
    ...helpdeskTranscriptEvents,
  ],
  uploadPolicies: [helpdeskAttachmentPolicy],
  assetIntents: [helpdeskMessageIntent],
  // #182 C8: a team's open conversations, which its deactivation counts and can move.
  strategies: [helpdeskAttachmentDoor, helpdeskDepartmentWork],
  // #182 C8: how a department hands out its queue, in the module's own slot.
  helpdeskRoutingStrategies: BUILT_IN_ROUTING_STRATEGIES,
  // #182 C9: what the open screens are told (D-011 §5.3): the requester's
  // thread, the desk's conversation, an operator's own list, and the queues.
  // #183 D7 (K4): their live twins, typing and viewers, kept nowhere.
  streamKinds: [...HELPDESK_STREAM_KINDS, ...HELPDESK_LIVE_STREAM_KINDS],
  // #183 D2 (D-011 §5.1, K3): a widget's visitor connects as a principal, not a
  // user; the layer asks the helpdesk whether one still stands.
  realtimePrincipals: [helpdeskVisitorPrincipal],
  // #182 C12 (D-011 §4.8, §4.9): the data lifecycle. What an erasure does
  // beyond the map, what a merge cannot do in one statement, the files an
  // organisation's delete would leave behind, and the notice before the guest
  // backstop purges.
  accountErasureSteps: [helpdeskRequesterErased],
  accountMergeSteps: HELPDESK_MERGE_STEPS,
  organizationDeleteSteps: [helpdeskFilesRemoved],
} satisfies Contributions;
