import { defineCatalogue, type MessageCatalogue } from "../../../i18n/catalogue.js";
import { mergeCatalog } from "../../../i18n/merge-catalog.js";
import { faCommerceEventLabels } from "./fa/event-labels.js";
import { enCommerceEventLabels } from "./en/event-labels.js";
import { faCommerceCapabilityLabels } from "./fa/capability-labels.js";
import { enCommerceCapabilityLabels } from "./en/capability-labels.js";
import { faCommerceFeatureLabels } from "./fa/feature-labels.js";
import { enCommerceFeatureLabels } from "./en/feature-labels.js";
import { faCommerceSettingLabels } from "./fa/setting-labels.js";
import { enCommerceSettingLabels } from "./en/setting-labels.js";
import { faCommerceTransfer } from "./fa/transfer.js";
import { enCommerceTransfer } from "./en/transfer.js";
import { enCart } from "./en/cart.js";
import { enCoupon } from "./en/coupon.js";
import { enCheckout } from "./en/checkout.js";
import { enOrder } from "./en/order.js";
import { enShipping } from "./en/shipping.js";
import { enShippingDescriptors } from "./en/shipping-descriptors.js";
import { enSaleRules } from "./en/sale-rules.js";
import { enInventory } from "./en/inventory.js";
import { enOrderClose } from "./en/order-close.js";
import { enOrderRefund } from "./en/order-refund.js";
import { enOrderTracker } from "./en/order-tracker.js";
import { enOrderEvent } from "./en/order-event.js";
import { enOrderDesk } from "./en/order-desk.js";
import { enOrderPayment } from "./en/order-payment.js";
import { enInvoicing } from "./en/invoicing.js";
import { enMembership } from "./en/membership.js";
import { enDownloads } from "./en/downloads.js";
import { enPricing } from "./en/pricing.js";
import { enCommerceNav } from "./en/nav.js";
import { enCommerceWidgets } from "./en/widgets.js";
import { enCommerceReports } from "./en/reports.js";
import { faCart } from "./fa/cart.js";
import { faCoupon } from "./fa/coupon.js";
import { faCheckout } from "./fa/checkout.js";
import { faOrder } from "./fa/order.js";
import { faShipping } from "./fa/shipping.js";
import { faShippingDescriptors } from "./fa/shipping-descriptors.js";
import { faSaleRules } from "./fa/sale-rules.js";
import { faInventory } from "./fa/inventory.js";
import { faOrderClose } from "./fa/order-close.js";
import { faOrderRefund } from "./fa/order-refund.js";
import { faOrderTracker } from "./fa/order-tracker.js";
import { faOrderEvent } from "./fa/order-event.js";
import { faOrderDesk } from "./fa/order-desk.js";
import { faOrderPayment } from "./fa/order-payment.js";
import { faInvoicing } from "./fa/invoicing.js";
import { faMembership } from "./fa/membership.js";
import { faDownloads } from "./fa/downloads.js";
import { faPricing } from "./fa/pricing.js";
import { faCommerceNav } from "./fa/nav.js";
import { faCommerceWidgets } from "./fa/widgets.js";
import { faCommerceReports } from "./fa/reports.js";

/**
 * The commerce module's message catalogues (M72 T72.6), contributed through its
 * manifest and loaded only where it is enabled. The namespaces here are
 * commerce's: no other unit's catalogue may use one.
 */
export const COMMERCE_CATALOGUES: readonly MessageCatalogue[] = Object.freeze([
  defineCatalogue({
    unit: "commerce",
    locale: "en",
    messages: mergeCatalog([
      enCommerceEventLabels,
      enCommerceCapabilityLabels,
      enCommerceFeatureLabels,
      enCommerceSettingLabels,
      enCommerceTransfer,
      enCommerceNav,
      enCommerceWidgets,
      enCommerceReports,
      enCart,
      enCoupon,
      enCheckout,
      enOrder,
      enShipping,
      enShippingDescriptors,
      enSaleRules,
      enInventory,
      enOrderClose,
      enOrderRefund,
      enOrderTracker,
      enOrderEvent,
      enOrderDesk,
      enOrderPayment,
      enInvoicing,
      enMembership,
      enDownloads,
      enPricing,
    ]),
  }),
  defineCatalogue({
    unit: "commerce",
    locale: "fa",
    messages: mergeCatalog([
      faCommerceEventLabels,
      faCommerceCapabilityLabels,
      faCommerceFeatureLabels,
      faCommerceSettingLabels,
      faCommerceTransfer,
      faCommerceNav,
      faCommerceWidgets,
      faCommerceReports,
      faCart,
      faCoupon,
      faCheckout,
      faOrder,
      faShipping,
      faShippingDescriptors,
      faSaleRules,
      faInventory,
      faOrderClose,
      faOrderRefund,
      faOrderTracker,
      faOrderEvent,
      faOrderDesk,
      faOrderPayment,
      faInvoicing,
      faMembership,
      faDownloads,
      faPricing,
    ]),
  }),
]);
