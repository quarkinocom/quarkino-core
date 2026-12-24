import { defineFeature } from "../features/define.js";
import type { FeatureDefinition } from "../features/types.js";

/**
 * The helpdesk's features (#182). `helpdesk_tickets` switches the ticket
 * surfaces a requester and a guest reach (C6): off, every route under
 * `/me/helpdesk` and `/helpdesk` answers as an unknown route, and no guest is
 * emailed. `helpdesk_chat` arrives with the widget (D3).
 */
export const HELPDESK_TICKETS_FEATURE = "helpdesk_tickets";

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
];
