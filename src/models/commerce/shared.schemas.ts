import type { SharedSchema } from "../shared.schemas.js";
import {
  moneyCurrencyComponentSchema,
  priceCampaignComponentSchema,
  priceComponentSchema,
} from "./price.schemas.js";
import { productUnitComponentSchema } from "../inventory/inventory.schemas.js";
import { cartComponentSchema } from "../cart/cart.schemas.js";
import {
  adminOrderComponentSchema,
  adminOrderEventComponentSchema,
  customerOrderComponentSchema,
  customerOrderLineComponentSchema,
  orderAddressComponentSchema,
  orderComponentSchema,
  orderEventComponentSchema,
  orderLineComponentSchema,
  phoneProofOrderComponentSchema,
} from "../order/order.schemas.js";

/**
 * The commerce module's shared schemas (M76 T76.2): the order, price and cart
 * shapes a generated client should name rather than inline (#1133).
 * Contributed to the kernel's `sharedSchemas` slot;
 * `src/models/shared.schemas.ts` says who reads them.
 */
export const COMMERCE_SHARED_SCHEMAS: readonly SharedSchema[] = [
  orderComponentSchema,
  adminOrderComponentSchema,
  customerOrderComponentSchema,
  customerOrderLineComponentSchema,
  phoneProofOrderComponentSchema,
  orderLineComponentSchema,
  orderEventComponentSchema,
  adminOrderEventComponentSchema,
  orderAddressComponentSchema,
  priceComponentSchema,
  moneyCurrencyComponentSchema,
  priceCampaignComponentSchema,
  cartComponentSchema,
  productUnitComponentSchema,
];
