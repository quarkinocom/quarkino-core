import { defineCatalogue, type MessageCatalogue } from "../../../i18n/catalogue.js";
import { mergeCatalog } from "../../../i18n/merge-catalog.js";
import { enCase } from "./en/case.js";
import { enUgc } from "./en/ugc.js";
import { enForm } from "./en/form.js";
import { enEngagementNav } from "./en/nav.js";
import { faCase } from "./fa/case.js";
import { faUgc } from "./fa/ugc.js";
import { faForm } from "./fa/form.js";
import { faEngagementNav } from "./fa/nav.js";

/**
 * The engagement module's message catalogues (M72 T72.6), contributed through its
 * manifest and loaded only where it is enabled. The namespaces here are
 * engagement's: no other unit's catalogue may use one.
 */
export const ENGAGEMENT_CATALOGUES: readonly MessageCatalogue[] = Object.freeze([
  defineCatalogue({
    unit: "engagement",
    locale: "en",
    messages: mergeCatalog([enEngagementNav, enCase, enUgc, enForm]),
  }),
  defineCatalogue({
    unit: "engagement",
    locale: "fa",
    messages: mergeCatalog([faEngagementNav, faCase, faUgc, faForm]),
  }),
]);
