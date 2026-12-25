import {
  helpdeskDeskNavItem,
  helpdeskSettingsNavItem,
} from "../../services/admin-nav/helpdesk.nav.js";
import { helpdeskSearchProvider } from "../../services/admin-search/helpdesk.search.js";
import {
  helpdeskWidgetCategory,
  helpdeskWidgets,
} from "../../services/dashboard/widgets/helpdesk.widgets.js";
import { helpdeskSettings } from "../../services/settings/reference-data.js";
import type { UnitInput } from "../types.js";
import { HELPDESK_DOMAIN } from "./domain.js";
import { helpdeskFeatures } from "../../services/helpdesk/features.js";
import { HELPDESK_CATALOGUES } from "./messages/index.js";
import { HELPDESK_MODELS } from "./models.js";
import { HELPDESK_SLOTS } from "./slots.js";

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
 * routes and the work they switch: a feature nothing reads is a switch that
 * does nothing, which `feature-gates.test.ts` refuses. `helpdesk_tickets`
 * came with the requester's routes (C6).
 */
export const HELPDESK_UNIT = {
  id: "helpdesk",
  label: "Helpdesk",
  description:
    "Tickets and live chat: conversations between a requester and an organisation's support agents, routed to the organisation's departments, with internal notes beside the public thread.",
  dependsOn: [],
  optIn: true,
  features: helpdeskFeatures,
  contributes: {
    referenceData: [helpdeskSettings],
    ...HELPDESK_DOMAIN,
    messages: HELPDESK_CATALOGUES,
    models: HELPDESK_MODELS,
    navItems: [helpdeskDeskNavItem, helpdeskSettingsNavItem],
    // #182 C13: conversations in the back office's search box, and the desk's badges as tiles.
    adminSearch: [helpdeskSearchProvider],
    widgetCategories: [helpdeskWidgetCategory],
    dashboardWidgets: helpdeskWidgets,
    slots: HELPDESK_SLOTS,
  },
} satisfies UnitInput;
