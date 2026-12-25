import { defineFeature } from "../features/define.js";
import type { FeatureDefinition } from "../features/types.js";

/**
 * The helpdesk's features (#182). `helpdesk_tickets` switches the ticket
 * surfaces a requester and a guest reach (C6): off, every route under
 * `/me/helpdesk` and `/helpdesk` answers as an unknown route, and no guest is
 * emailed. `helpdesk_chat` switches live chat: the widget's public routes (D3),
 * which answer as an unknown route while it is off, and the chat notifications
 * (#183 D8), whose events declare it, so `notify()` drops every one of them.
 */
export const HELPDESK_TICKETS_FEATURE = "helpdesk_tickets";
export const HELPDESK_CHAT_FEATURE = "helpdesk_chat";

export const helpdeskFeatures: FeatureDefinition[] = [
  defineFeature({
    key: HELPDESK_TICKETS_FEATURE,
    label: "Helpdesk tickets",
    labelKey: "helpdesk_feature.helpdesk_tickets.label",
    description:
      "Requesters open, read and answer their support tickets: signed in, in their account, and as a guest through the link they were emailed.",
    descriptionKey: "helpdesk_feature.helpdesk_tickets.description",
    group: "engagement",
    // Off by default: an organisation answers tickets once it has people to answer them.
    defaultEnabled: false,
    capability: null,
  }),
  defineFeature({
    key: HELPDESK_CHAT_FEATURE,
    label: "Helpdesk live chat",
    labelKey: "helpdesk_feature.helpdesk_chat.label",
    description:
      "Visitors of the organisations' sites chat with their support agents through an embedded widget: they read the widget and who is online, start a chat, write, send files, end and rate it.",
    descriptionKey: "helpdesk_feature.helpdesk_chat.description",
    group: "engagement",
    // Off by default: a widget on a site is an answer somebody must give at once.
    defaultEnabled: false,
    capability: null,
  }),
];
