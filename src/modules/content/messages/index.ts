import { defineCatalogue, type MessageCatalogue } from "../../../i18n/catalogue.js";
import { mergeCatalog } from "../../../i18n/merge-catalog.js";
import { faContentEventLabels } from "./fa/event-labels.js";
import { enContentEventLabels } from "./en/event-labels.js";
import { faContentCapabilityLabels } from "./fa/capability-labels.js";
import { enContentCapabilityLabels } from "./en/capability-labels.js";
import { faContentFeatureLabels } from "./fa/feature-labels.js";
import { enContentFeatureLabels } from "./en/feature-labels.js";
import { faContentSettingLabels } from "./fa/setting-labels.js";
import { enContentSettingLabels } from "./en/setting-labels.js";
import { faContentTransfer } from "./fa/transfer.js";
import { enContentTransfer } from "./en/transfer.js";
import { enContent } from "./en/content.js";
import { enTaxonomy } from "./en/taxonomy.js";
import { enSpec } from "./en/spec.js";
import { enMenu } from "./en/menu.js";
import { enConfig } from "./en/config.js";
import { enLayout } from "./en/layout.js";
import { enContentAutomation } from "./en/automation.js";
import { enLinks } from "./en/links.js";
import { enCollections } from "./en/collections.js";
import { enOnboarding } from "./en/onboarding.js";
import { enContentNav } from "./en/nav.js";
import { enContentWidgets } from "./en/widgets.js";
import { enContentReports } from "./en/reports.js";
import { faContent } from "./fa/content.js";
import { faTaxonomy } from "./fa/taxonomy.js";
import { faSpec } from "./fa/spec.js";
import { faMenu } from "./fa/menu.js";
import { faConfig } from "./fa/config.js";
import { faLayout } from "./fa/layout.js";
import { faContentAutomation } from "./fa/automation.js";
import { faLinks } from "./fa/links.js";
import { faCollections } from "./fa/collections.js";
import { faOnboarding } from "./fa/onboarding.js";
import { faContentNav } from "./fa/nav.js";
import { faContentWidgets } from "./fa/widgets.js";
import { faContentReports } from "./fa/reports.js";

/**
 * The content module's message catalogues (M72 T72.6), contributed through its
 * manifest and loaded only where it is enabled. The namespaces here are
 * content's: no other unit's catalogue may use one.
 */
export const CONTENT_CATALOGUES: readonly MessageCatalogue[] = Object.freeze([
  defineCatalogue({
    unit: "content",
    locale: "en",
    messages: mergeCatalog([
      enContentEventLabels,
      enContentCapabilityLabels,
      enContentFeatureLabels,
      enContentSettingLabels,
      enContentTransfer,
      enContentNav,
      enContentWidgets,
      enContentReports,
      enContent,
      enTaxonomy,
      enSpec,
      enMenu,
      enConfig,
      enLayout,
      enContentAutomation,
      enLinks,
      enCollections,
      enOnboarding,
    ]),
  }),
  defineCatalogue({
    unit: "content",
    locale: "fa",
    messages: mergeCatalog([
      faContentEventLabels,
      faContentCapabilityLabels,
      faContentFeatureLabels,
      faContentSettingLabels,
      faContentTransfer,
      faContentNav,
      faContentWidgets,
      faContentReports,
      faContent,
      faTaxonomy,
      faSpec,
      faMenu,
      faConfig,
      faLayout,
      faContentAutomation,
      faLinks,
      faCollections,
      faOnboarding,
    ]),
  }),
]);
