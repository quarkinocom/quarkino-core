import type { OrderWithDetail } from "../../repositories/order/order.repository.js";
import type {
  AdminOrderDTO,
  CustomerOrderDTO,
  CustomerOrderView,
  OrderDTO,
  PhoneProofOrderView,
} from "./order.types.js";
import { storedText } from "../../i18n/stored-text.js";
import { providerSupportsRefund } from "../../modules/payments/public/index.js";
import { chargedCents } from "../../services/order/order-recompose.js";
import { lineKindFor } from "../../services/catalog/product-kind.js";
import {
  CUSTOMER_ORDER_FIELDS,
  CUSTOMER_ORDER_LINE_FIELDS,
  PHONE_PROOF_ORDER_FIELDS,
  PHONE_PROOF_ORDER_LINE_FIELDS,
  pickFields,
} from "./customer-order.fields.js";

/**
 * The customer/admin order view. Never exposes the Stripe PaymentIntent id (we
 * only surface the payment *status*), and carries the net/VAT split for the
 * invoice.
 */
export function toOrderDTO(order: OrderWithDetail): OrderDTO {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    email: order.email,
    phone: order.phone,
    // The state KEY (M29 T29.13); `status` stays the wire name so the
    // customer-facing contract does not churn for a rename.
    status: order.stateKey,
    workflowVersion: order.workflowVersion,
    paymentStatus: order.paymentStatus,
    currency: order.currency,
    subtotalCents: order.subtotalCents,
    discountCents: order.discountCents,
    shippingCents: order.shippingCents,
    totalCents: order.totalCents,
    netCents: order.netCents,
    vatCents: order.vatCents,
    shippingVatInclusive: order.shippingVatInclusive,
    walletAppliedCents: order.walletAppliedCents,
    couponCode: order.couponCode,
    shippingMethodId: order.shippingMethodId,
    shippingMethodKey: order.shippingMethodKey,
    deliverySlotId: order.deliverySlotId,
    deliveryDate: order.deliveryDate,
    giftPackaging: order.giftPackaging,
    deliveryType: order.deliveryType,
    deliveryRequest: order.deliveryRequest,
    shippingMethodTitle: order.shippingMethodTitle,
    shippingCourier: order.shippingCourier,
    shipTo: order.shipTo ?? null,
    trackingCode: order.trackingCode,
    estimatedDeliveryAt: order.estimatedDeliveryAt?.toISOString() ?? null,
    paidAt: order.paidAt?.toISOString() ?? null,
    invoiceNumber: order.invoiceNumber,
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
    // M50 T50.5a (#278). On the DTO so the panel can grey the edit controls out
    // rather than letting an operator compose a change and meet a 409 at the
    // end of it.
    closedAt: order.closedAt?.toISOString() ?? null,
    closedByAdminId: order.closedByAdminId,
    // M50 T50.7 (#280). The WHEN is the customer's — it is their delivery. The
    // WHO is deliberately not on this projection at all (D50.7); it is added
    // by `toAdminOrderDTO`, which is the only way to obtain it.
    handedOverAt: order.handedOverAt?.toISOString() ?? null,
    expiresAt: order.expiresAt?.toISOString() ?? null,
    // Null on every order placed before M39, which were all customer-accepted;
    // the reader treats null as `customer_accepted` rather than the migration
    // writing a claim about what somebody did years ago.
    consentMethod: order.consentMethod,
    agreedTerms: order.termsVersion
      ? {
          key: order.termsVersion.document.key,
          version: order.termsVersion.version,
          versionId: order.termsVersion.id,
          effectiveAt: order.termsVersion.effectiveAt?.toISOString() ?? null,
        }
      : null,
    createdByAdminId: order.createdByAdminId,
    manualDiscountCents: order.manualDiscountCents,
    manualDiscountReason: order.manualDiscountReason,
    paidCents: order.paidCents,
    version: order.version,
    priceLocked: order.priceLocked,
    priceLockedBy: order.priceLockedBy,
    referrerUserId: order.referrerUserId,
    effectiveAt: order.effectiveAt?.toISOString() ?? null,
    locale: order.locale,
    notificationsSuppressed: order.notificationsSuppressed,
    suppressionReason: order.suppressionReason,
    createdAt: order.createdAt.toISOString(),
    lines: order.lines.map((l) => ({
      id: l.id,
      productEntryId: l.productEntryId,
      title: l.title,
      reference: l.reference,
      unitPriceCents: l.unitPriceCents,
      quantity: l.quantity,
      lineTotalCents: chargedCents(l),
      unavailableAt: l.unavailableAt?.toISOString() ?? null,
      origin: l.origin,
      description: l.description,
      reason: l.reason,
      taxClassKey: l.taxClassKey,
      netCents: l.netCents,
      taxCents: l.taxCents,
      overriddenUnitPriceCents: l.overriddenUnitPriceCents,
      overrideReason: l.overrideReason,
      kind: l.kind,
      kindAvailable: lineKindFor(l.kind) !== undefined,
    })),
    events: order.events.map((e) => ({
      type: e.type,
      message: storedText(e),
      createdAt: e.createdAt.toISOString(),
    })),
  };
}

/**
 * The same order plus the two operator-only handover fields (M50 T50.7, #280).
 *
 * Used by the endpoints that are ABOUT the handover — the admin detail read
 * and the handover write — rather than by every admin order response, because
 * a field that appears everywhere is a field that ends up wherever a response
 * is reused.
 */
export function toAdminOrderDTO(order: OrderWithDetail): AdminOrderDTO {
  const base = toOrderDTO(order);
  return {
    ...base,
    // The note only here (#312, F-065): `toOrderDTO` has no branch that emits it.
    events: base.events.map((event, i) => ({ ...event, note: order.events[i]!.note })),
    handedOverTo: order.handedOverTo,
    handedOverByUserId: order.handedOverByUserId,
    customerUserId: order.userId,
    consentAcceptedAt: order.consentAcceptedAt?.toISOString() ?? null,
    consentDocVersion: order.consentDocVersion,
    consentChannel: order.consentChannel,
    consentRecordedByUserId: order.consentRecordedByUserId,
    // A synchronous registry read, so it belongs in the mapper rather than in
    // each of the callers that build this DTO (#736). Derived from the order's
    // OWN provider key — refunds go back through the gateway that took the
    // money, not through whatever the shop's default is today.
    refundSupported: providerSupportsRefund(order.paymentProviderKey),
    refundedCents: order.refundedCents,
  };
}

/**
 * The order as its customer may read it (M50 T50.8, #229; F-065).
 *
 * Every customer-facing order response goes through this, once, rather than at
 * each of the five call sites: a response that simply forgot would be
 * indistinguishable from one that was never meant to carry a field, and the
 * sixth caller is the one that forgets. No events, no operator ids and no
 * operator's written reasons: an allow-list, `customer-order.fields.ts`.
 */
/**
 * The order as a guest who proved it with its phone may read it: the keys of
 * `PHONE_PROOF_ORDER_FIELDS` taken from the customer's view, an allow-list
 * (see `customer-order.fields.ts`), lines included.
 */
export function toPhoneProofOrder(view: CustomerOrderView): PhoneProofOrderView {
  return {
    ...pickFields(
      view,
      PHONE_PROOF_ORDER_FIELDS.filter((k) => k !== "lines"),
    ),
    lines: view.lines.map((line) => pickFields(line, PHONE_PROOF_ORDER_LINE_FIELDS)),
  };
}

export function toCustomerOrderDTO(order: OrderWithDetail): CustomerOrderDTO {
  // An allow-list (F-065): see `customer-order.fields.ts`.
  const full = toOrderDTO(order);
  return {
    ...pickFields(
      full,
      CUSTOMER_ORDER_FIELDS.filter((k) => k !== "lines"),
    ),
    lines: full.lines.map((line) => pickFields(line, CUSTOMER_ORDER_LINE_FIELDS)),
  };
}
