/**
 * What of an order its CUSTOMER may read (F-065): an allow-list, written out.
 *
 * The customer's view was the operator's order minus its event list, so every
 * field an operator's desk added reached the buyer, and a guest looking an
 * order up, by default: who closed it, who built it, who locked its prices, who
 * was credited with the sale, and the reasons an operator typed for a discount,
 * a silenced order, a free line and a negotiated price. A field added to the
 * order now reaches the customer only by being named here, which is the
 * direction a leak cannot take by accident.
 *
 * Read by the schema (`order.schemas.ts`) and the mapper (`order.mappers.ts`),
 * so the two cannot disagree.
 */
export const CUSTOMER_ORDER_FIELDS = [
  "id",
  "orderNumber",
  "email",
  "status",
  "workflowVersion",
  "paymentStatus",
  "currency",
  "subtotalCents",
  "discountCents",
  "shippingCents",
  "totalCents",
  "netCents",
  "vatCents",
  "shippingVatInclusive",
  "walletAppliedCents",
  "couponCode",
  "giftPackaging",
  "deliveryType",
  "deliveryRequest",
  "shippingMethodTitle",
  "shippingCourier",
  "shipTo",
  "trackingCode",
  "estimatedDeliveryAt",
  "paidAt",
  "invoiceNumber",
  "cancelledAt",
  "closedAt",
  "handedOverAt",
  "expiresAt",
  "consentMethod",
  "agreedTerms",
  "manualDiscountCents",
  "paidCents",
  "version",
  "priceLocked",
  "effectiveAt",
  "locale",
  "notificationsSuppressed",
  "createdAt",
  "lines",
] as const;

/** A line as its customer may read it: no operator's written reason (F-065). */
export const CUSTOMER_ORDER_LINE_FIELDS = [
  "id",
  "productEntryId",
  "title",
  "reference",
  "unitPriceCents",
  "quantity",
  "lineTotalCents",
  "unavailableAt",
  "origin",
  "description",
  "taxClassKey",
  "overriddenUnitPriceCents",
  "kind",
  "kindAvailable",
] as const;

/** `source` with only `keys`, in their order. */
export function pickFields<T extends object, K extends keyof T>(
  source: T,
  keys: readonly K[],
): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const key of keys) out[key] = source[key];
  return out;
}
