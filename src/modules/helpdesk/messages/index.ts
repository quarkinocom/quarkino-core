import { defineCatalogue, type MessageCatalogue } from "../../../i18n/catalogue.js";
import { enHelpdesk } from "./en/helpdesk.js";
import { faHelpdesk } from "./fa/helpdesk.js";
import { enHelpdeskLabels } from "./en/labels.js";
import { faHelpdeskLabels } from "./fa/labels.js";

/**
 * The `helpdesk` module's message catalogues (#182), loaded only where it is
 * composed. The `helpdesk` namespace is this module's.
 */
export const HELPDESK_CATALOGUES: readonly MessageCatalogue[] = Object.freeze([
  defineCatalogue({
    unit: "helpdesk",
    locale: "en",
    messages: { ...enHelpdesk, ...enHelpdeskLabels },
  }),
  defineCatalogue({
    unit: "helpdesk",
    locale: "fa",
    messages: { ...faHelpdesk, ...faHelpdeskLabels },
  }),
]);
