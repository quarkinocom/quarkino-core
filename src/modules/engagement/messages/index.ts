import { defineCatalogue, type MessageCatalogue } from "../../../i18n/catalogue.js";
import { mergeCatalog } from "../../../i18n/merge-catalog.js";
import { faEngagementEventLabels } from "./fa/event-labels.js";
import { enEngagementEventLabels } from "./en/event-labels.js";
import { faEngagementCapabilityLabels } from "./fa/capability-labels.js";
import { enEngagementCapabilityLabels } from "./en/capability-labels.js";
import { faEngagementFeatureLabels } from "./fa/feature-labels.js";
import { enEngagementFeatureLabels } from "./en/feature-labels.js";
import { faEngagementSettingLabels } from "./fa/setting-labels.js";
import { enEngagementSettingLabels } from "./en/setting-labels.js";
import { faEngagementTransfer } from "./fa/transfer.js";
import { enEngagementTransfer } from "./en/transfer.js";
import { enCase } from "./en/case.js";
import { enUgc } from "./en/ugc.js";
import { enForm } from "./en/form.js";
import { enEngagementNav } from "./en/nav.js";
import { enEngagementWidgets } from "./en/widgets.js";
import { faCase } from "./fa/case.js";
import { faUgc } from "./fa/ugc.js";
import { faForm } from "./fa/form.js";
import { faEngagementNav } from "./fa/nav.js";
import { faEngagementWidgets } from "./fa/widgets.js";

/**
 * The engagement module's message catalogues (M72 T72.6), contributed through its
 * manifest and loaded only where it is enabled. The namespaces here are
 * engagement's: no other unit's catalogue may use one.
 */
export const ENGAGEMENT_CATALOGUES: readonly MessageCatalogue[] = Object.freeze([
  defineCatalogue({
    unit: "engagement",
    locale: "en",
    messages: mergeCatalog([
      enEngagementEventLabels,
      enEngagementCapabilityLabels,
      enEngagementFeatureLabels,
      enEngagementSettingLabels,
      enEngagementTransfer,
      enEngagementNav,
      enEngagementWidgets,
      enCase,
      enUgc,
      enForm,
    ]),
  }),
  defineCatalogue({
    unit: "engagement",
    locale: "fa",
    messages: mergeCatalog([
      faEngagementEventLabels,
      faEngagementCapabilityLabels,
      faEngagementFeatureLabels,
      faEngagementSettingLabels,
      faEngagementTransfer,
      faEngagementNav,
      faEngagementWidgets,
      faCase,
      faUgc,
      faForm,
    ]),
  }),
]);
