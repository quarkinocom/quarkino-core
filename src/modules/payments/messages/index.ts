import { defineCatalogue, type MessageCatalogue } from "../../../i18n/catalogue.js";
import { mergeCatalog } from "../../../i18n/merge-catalog.js";
import { faPaymentsEventLabels } from "./fa/event-labels.js";
import { enPaymentsEventLabels } from "./en/event-labels.js";
import { faPaymentsCapabilityLabels } from "./fa/capability-labels.js";
import { enPaymentsCapabilityLabels } from "./en/capability-labels.js";
import { faPaymentsFeatureLabels } from "./fa/feature-labels.js";
import { enPaymentsFeatureLabels } from "./en/feature-labels.js";
import { faPaymentsSettingLabels } from "./fa/setting-labels.js";
import { enPaymentsSettingLabels } from "./en/setting-labels.js";
import { enPayment } from "./en/payment.js";
import { enPaymentGateway } from "./en/payment-gateway.js";
import { enPaymentDescriptors } from "./en/payment-descriptors.js";
import { enPayments } from "./en/payments.js";
import { enPaymentsNav } from "./en/nav.js";
import { faPayment } from "./fa/payment.js";
import { faPaymentGateway } from "./fa/payment-gateway.js";
import { faPaymentDescriptors } from "./fa/payment-descriptors.js";
import { faPayments } from "./fa/payments.js";
import { faPaymentsNav } from "./fa/nav.js";

/**
 * The payments module's message catalogues (M72 T72.6, M81 T81.7), contributed
 * through its manifest and loaded only where it is enabled. The `payment`,
 * `payment_gateway` and (M81 T81.8) `payments` namespaces are this module's: no
 * other unit's catalogue may use one. The shop throws some of these keys (a receipt, an offline path); it
 * depends on this module, so they are loaded wherever it is.
 */
export const PAYMENTS_CATALOGUES: readonly MessageCatalogue[] = Object.freeze([
  defineCatalogue({
    unit: "payments",
    locale: "en",
    messages: mergeCatalog([
      enPaymentsEventLabels,
      enPaymentsCapabilityLabels,
      enPaymentsFeatureLabels,
      enPaymentsSettingLabels,
      enPaymentsNav,
      enPayment,
      enPaymentGateway,
      enPaymentDescriptors,
      enPayments,
    ]),
  }),
  defineCatalogue({
    unit: "payments",
    locale: "fa",
    messages: mergeCatalog([
      faPaymentsEventLabels,
      faPaymentsCapabilityLabels,
      faPaymentsFeatureLabels,
      faPaymentsSettingLabels,
      faPaymentsNav,
      faPayment,
      faPaymentGateway,
      faPaymentDescriptors,
      faPayments,
    ]),
  }),
]);
