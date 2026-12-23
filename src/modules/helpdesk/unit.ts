import { helpdeskDeskNavItem } from "../../services/admin-nav/helpdesk.nav.js";
import { helpdeskSettings } from "../../services/settings/reference-data.js";
import type { UnitInput } from "../types.js";
import { HELPDESK_DOMAIN } from "./domain.js";
import { HELPDESK_CATALOGUES } from "./messages/index.js";
import { HELPDESK_MODELS } from "./models.js";

/**
 * The `helpdesk` module's light half (D-011, #182): who it is and what it
 * contributes, with none of its routes or its worker.
 *
 * **Opt-in.** An instance has it only where `QUARKINO_MODULES` names it: most
 * sites answer their customers somewhere else, and a helpdesk holds what
 * people wrote to an organisation, which nobody should hold by default.
 *
 * It depends on the kernel alone. Its departments are the kernel's (#181).
 *
 * Its two features, `helpdesk_tickets` and `helpdesk_chat`, arrive with the
 * routes and the work they switch (C2, D1): a feature nothing reads is a
 * switch that does nothing, which `feature-gates.test.ts` refuses.
 */
export const HELPDESK_UNIT = {
  id: "helpdesk",
  label: "Helpdesk",
  description:
    "Tickets and live chat: conversations between a requester and an organisation's support agents, routed to the organisation's departments, with internal notes beside the public thread.",
  dependsOn: [],
  optIn: true,
  contributes: {
    referenceData: [helpdeskSettings],
    ...HELPDESK_DOMAIN,
    messages: HELPDESK_CATALOGUES,
    models: HELPDESK_MODELS,
    navItems: [helpdeskDeskNavItem],
  },
} satisfies UnitInput;
