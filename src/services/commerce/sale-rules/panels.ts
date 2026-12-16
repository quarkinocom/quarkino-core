import { reservationSalePanel } from "../../cart/reservation.sale-panel.js";
import { digitalSalePanel } from "../../catalog/digital.panel.js";
import { generalSalePanel } from "../../catalog/general.panel.js";
import { inventorySalePanel } from "../../catalog/inventory.panel.js";
import { productCodeSalePanel } from "../../catalog/product-code.panel.js";
import { customerSalePanel } from "../../checkout/customer.panel.js";
import { invoiceSalePanel } from "../../checkout/invoice.panel.js";
import { paymentSalePanel } from "../../checkout/payment.panel.js";
import { couponSalePanel } from "../../coupon/coupon.panel.js";
import { fulfillmentSalePanel } from "../../order/fulfillment.panel.js";
import { orderDeskSalePanel } from "../../order/order-desk.panel.js";
import { shippingSalePanel } from "../../shipping/shipping.panel.js";
import { campaignSalePanel } from "../campaign.panel.js";
import { currencySalePanel } from "../currency.panel.js";
import { taxSalePanel } from "../tax.panel.js";
import { walletSalePanel } from "../wallet.panel.js";
import type { SalePanelDefinition } from "./types.js";

/**
 * The sale-rule panel barrel (M29 T29.2). Every panel contributes through an
 * explicit import here — no filesystem scan, so the registry is deterministic
 * and a panel that is not imported simply does not exist (the same rule the
 * feature, widget and notification-event registries follow).
 *
 * Panels are co-located with the module that owns them and land with their
 * milestones: `digital` (T29.15), the rest of the suite (T29.16) and `wallet`
 * (T29.17).
 */
export const ALL_SALE_PANELS: SalePanelDefinition[] = [
  generalSalePanel,
  productCodeSalePanel,
  inventorySalePanel,
  currencySalePanel,
  taxSalePanel,
  campaignSalePanel,
  couponSalePanel,
  walletSalePanel,
  fulfillmentSalePanel,
  orderDeskSalePanel,
  reservationSalePanel,
  shippingSalePanel,
  digitalSalePanel,
  paymentSalePanel,
  customerSalePanel,
  invoiceSalePanel,
];
