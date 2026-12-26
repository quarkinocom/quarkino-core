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
  "phone",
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

/**
 * What a guest who proved an order with its PHONE may read: an allow-list of
 * its own, beside the customer's, never the customer's with fields deleted.
 *
 * 🔒 A phone proves less than an email. It is printed on the parcel label
 * beside the order number, and order numbers run in sequence, so whoever holds
 * the label, or guesses a neighbour's number, holds the pair. This answer says
 * where the parcel is and what is in it, and nothing a label does not already
 * show: no address, no email, no money (no price or total, on the order or on
 * a line), no invoice, no payment, no code or credit used, no consent record,
 * and no free text the buyer typed for the courier (`deliveryRequest`), which
 * may hold a door code. Not even the order's `id`, which other routes take.
 *
 * The keys are the full customer view's (`CustomerOrderView`), read by the
 * phone answer's schema and its mapper, so the two cannot disagree.
 */
export const PHONE_PROOF_ORDER_FIELDS = [
  "orderNumber",
  "status",
  "statusCategory",
  "statusLabel",
  "paymentStatus",
  "createdAt",
  "paidAt",
  "cancelledAt",
  "cancellation",
  "closedAt",
  "handedOverAt",
  "deliveryType",
  "shippingMethodTitle",
  "shippingCourier",
  "trackingCode",
  "estimatedDeliveryAt",
  "deliverySlot",
  "lines",
] as const;

/** A line as the phone proof reads it: what it is, how many, and its picture. */
export const PHONE_PROOF_ORDER_LINE_FIELDS = ["title", "quantity", "image"] as const;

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

/**
 * A refund as its customer may read it (F-065): how much, in what, when, how
 * far it has got, and where the money went. An allow-list, read by the schema
 * and by the presenter, so neither can add a field the other does not name.
 *
 * 🔒 Never what an operator typed about it (the resolution note), never who
 * decided it (the operator's id), and never the gateway's handles for it (its
 * payment and refund references, the idempotency key) or its refusal in the
 * gateway's words. The refund attempt row holds all of those; none is read.
 */
export const CUSTOMER_ORDER_REFUND_FIELDS = [
  "amountCents",
  "currency",
  "at",
  "status",
  "destination",
  "method",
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
