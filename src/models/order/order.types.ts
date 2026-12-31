import type {
  CUSTOMER_ORDER_FIELDS,
  CUSTOMER_ORDER_LINE_FIELDS,
  PHONE_PROOF_ORDER_FIELDS,
  PHONE_PROOF_ORDER_LINE_FIELDS,
} from "./customer-order.fields.js";

export interface OrderLineDTO {
  id: string;
  productEntryId: string | null;
  title: string;
  reference: string | null;
  unitPriceCents: number;
  quantity: number;
  /** What the line is charged: the agreed price where there is one, times `quantity`. */
  lineTotalCents: number;
  /** When this line's piece was noticed to be gone (M39 T39.1c). */
  unavailableAt: string | null;
  /** `catalogue`, or `free` for a line an operator typed in (M39 T39.2a). */
  origin: string;
  description: string | null;
  /** Why a free line is on the order (M39 T39.2b). */
  reason: string | null;
  taxClassKey: string | null;
  /** The line's share, after the order's discount; null where it was never worked out. */
  netCents: number | null;
  taxCents: number | null;
  /** What was agreed for this piece, this once; null if nobody negotiated. */
  overriddenUnitPriceCents: number | null;
  overrideReason: string | null;
  /** What was sold, as the line stores it (M29 T29.15). */
  kind: string;
  /** False while no enabled module answers to `kind` (M76 T76.5 AC3). */
  kindAvailable: boolean;
}

export interface OrderEventDTO {
  type: string;
  /**
   * The event's text in the reader's language, made from its catalogue key
   * when it is read (#312); a row stored before keeps its English sentence.
   */
  message: string | null;
  createdAt: string;
}

/** An event as an operator reads it: with the note a colleague typed (#312). */
export interface AdminOrderEventDTO extends OrderEventDTO {
  /** What an operator typed on the move. Never customer-facing (F-065). */
  note: string | null;
}

export interface OrderDTO {
  id: string;
  orderNumber: string;
  /** The order's contact, as it was when it was placed: at least one is there (#68). */
  email: string | null;
  phone: string | null;
  status: string;
  workflowVersion: number;
  paymentStatus: string;
  currency: string;
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  totalCents: number;
  netCents: number;
  vatCents: number;
  shippingVatInclusive: boolean;
  /** Store credit applied to this order (M29 T29.17c); the card covers the rest. */
  walletAppliedCents: number;
  couponCode: string | null;
  /** The desk's choice of delivery, as a draft keeps it (#348). */
  shippingMethodId: string | null;
  shippingMethodKey: string | null;
  deliverySlotId: string | null;
  deliveryDate: string | null;
  giftPackaging: boolean;
  deliveryType: string;
  deliveryRequest: string | null;
  shippingMethodTitle: string | null;
  shippingCourier: string | null;
  shipTo: unknown;
  trackingCode: string | null;
  estimatedDeliveryAt: string | null;
  paidAt: string | null;
  invoiceNumber: string | null;
  cancelledAt: string | null;
  /** When this order was frozen into a settled period (M50 T50.5a, #278). */
  closedAt: string | null;
  closedByAdminId: string | null;
  /**
   * When the goods were physically handed over (M50 T50.7, #280).
   *
   * The customer sees this — it is their delivery. WHO signed for it is not
   * here and is not on this type at all; see `AdminOrderDTO`.
   */
  handedOverAt: string | null;
  /** When an unfinished DRAFT stops being kept; null for a placed order. */
  expiresAt: string | null;
  /** How consent was obtained — `customer_accepted` or `operator_recorded`. */
  consentMethod: string | null;
  /**
   * The terms the order was placed under (F-522): the document, its version
   * number and id, and when that version took effect. Null when the checkout
   * agreed to no document, and on orders placed before it could.
   */
  agreedTerms: {
    key: string;
    version: number;
    versionId: string;
    effectiveAt: string | null;
  } | null;
  /** The operator who built this order, when one did (M39 T39.1g). */
  createdByAdminId: string | null;
  /** The discretionary slice of `discountCents` (M39 T39.3a). */
  manualDiscountCents: number;
  manualDiscountReason: string | null;
  /** What has actually been RECEIVED, derived from the transactions. */
  paidCents: number;
  /** The version a desk mutation must echo back (M39 T39.1i). */
  version: number;
  priceLocked: boolean;
  priceLockedBy: string | null;
  /** Who gets credit for the sale (M39 T39.1h). */
  referrerUserId: string | null;
  /** The date the sale actually happened, when it is not `createdAt`. */
  effectiveAt: string | null;
  locale: string | null;
  notificationsSuppressed: boolean;
  suppressionReason: string | null;
  createdAt: string;
  lines: OrderLineDTO[];
  events: OrderEventDTO[];
}

/**
 * The order as an OPERATOR may see it (M50 T50.7, #280).
 *
 * One extra pair of fields, and the reason they are a separate type rather
 * than two optional properties on `OrderDTO`: `handedOverTo` is a person's
 * name, frequently a THIRD PARTY's — an assistant, a partner, a concierge —
 * and D50.7 decided the customer may see that their order was handed over and
 * when, but not who signed for it, because that may be somebody who never
 * agreed to be named to them.
 *
 * Making it a separate type means the customer projection cannot acquire the
 * field by an oversight in a mapper: `toOrderDTO` has no branch that could
 * emit it, and a caller who wants it has to ask for `toAdminOrderDTO` by name.
 * A response schema that merely omits the property would be one
 * `additionalProperties: true` away from leaking it.
 */
/** An order as an operator's list, page and draft read it (#348). */
export interface OperatorOrderDTO extends OrderDTO {
  /** The seat it holds; null without one. */
  deliverySlot: { date: string; startTime: string; endTime: string } | null;
  /** Every code on it, in the order they were put on. */
  couponCodes: string[];
  /** Given back so far, by a gateway and by hand. It may pass the total, once an edit brought that down. */
  refundedCents: number;
}

export interface AdminOrderDTO extends Omit<OrderDTO, "events"> {
  /** The history, with each event's note (#312). */
  events: AdminOrderEventDTO[];
  /** Who physically received the goods. Personal data; never customer-facing. */
  handedOverTo: string | null;
  /** The operator who handed them over. */
  handedOverByUserId: string | null;
  /** The customer's account, so the desk can link to it; null for a guest (#130). */
  customerUserId: string | null;
  /** When consent was given or recorded; null on an unfinished draft. */
  consentAcceptedAt: string | null;
  /** The version of the text agreed to, as the checkout or the operator gave it. */
  consentDocVersion: string | null;
  /** Through which channel an operator took it; null when the customer agreed themselves. */
  consentChannel: string | null;
  /** The operator who recorded it; null when the customer agreed themselves. */
  consentRecordedByUserId: string | null;
  /**
   * Whether the gateway that took this payment can give it back (#736).
   *
   * 🔴 It answers ONE question — can the provider perform a refund at all —
   * and deliberately not "may this order be refunded", which also depends on
   * the payment having settled and not already been reversed. Those are the
   * `refunded` transition's own guards, they answer with a reason, and folding
   * them together here would give the desk a boolean that says no for three
   * different causes with no way to tell an operator which.
   *
   * Operator-only, on the same reasoning as `handedOverTo` beside it: it is a
   * fact about the shop's plumbing, and a customer told "this cannot be
   * refunded" would read it as a decision about their order.
   */
  refundSupported: boolean;
  /** See {@link OperatorOrderDTO.refundedCents}. */
  refundedCents: number;
}

/**
 * The order as the CUSTOMER may see it (M50 T50.8, #229, D50.3).
 *
 * `OrderDTO` minus `events`. That list was every `OrderEvent` row for the
 * order, free-text `message` and all — including whatever an operator typed for
 * their colleagues — and it was returned verbatim by three customer-facing
 * reads. What replaces it is the tracker: the same timeline, through an
 * allow-list, rendered from the catalogue.
 *
 * Since F-065 it is an ALLOW-LIST (`customer-order.fields.ts`): the
 * subtraction this used to be let every operator field through by default,
 * ids and written reasons included.
 */
export type CustomerOrderLineDTO = Pick<OrderLineDTO, (typeof CUSTOMER_ORDER_LINE_FIELDS)[number]>;
export type CustomerOrderDTO = Omit<
  Pick<OrderDTO, (typeof CUSTOMER_ORDER_FIELDS)[number]>,
  "lines"
> & { lines: CustomerOrderLineDTO[] };

/** What the customer's order reads add to a line: `orderLineViewProperties`. */
export interface CustomerOrderLineView extends CustomerOrderLineDTO {
  variant: { productUnitId: string; optionValues: Record<string, unknown> } | null;
  slug: string | null;
  image: { url: string; alt?: string } | null;
}

/** What the customer's order reads add to an order: `orderViewProperties`. */
export interface CustomerOrderView extends Omit<CustomerOrderDTO, "lines"> {
  statusCategory: "PENDING" | "PROCESSING" | "COMPLETED" | "CANCELLED" | "REFUNDED";
  statusLabel: string;
  lastPayment: {
    transactionId: string;
    status: "PENDING" | "CLAIMED" | "CONFIRMED" | "FAILED" | "CANCELLED";
    trackingCode: string;
    method: { key: string; label: string };
    failedAt: string | null;
    cancelledAt: string | null;
    failure: { reasonKey: string; reason: string; rejectionReason: string | null } | null;
  } | null;
  deliverySlot: { date: string; startTime: string; endTime: string } | null;
  cancellation: {
    by: "customer" | "shop" | "system";
    at: string;
    reasonKey: string;
    reason: string;
  } | null;
  refunds: CustomerOrderRefundView[];
  lines: CustomerOrderLineView[];
}

/** A refund as its customer reads it (`CUSTOMER_ORDER_REFUND_FIELDS`). */
export interface CustomerOrderRefundView {
  amountCents: number;
  currency: string;
  at: string;
  status: "pending" | "succeeded";
  destination: "wallet" | "original_method" | "other_method";
  method: { key: string; label: string } | null;
}

/**
 * A refund as an OPERATOR reads it: what the customer reads, the attempts the
 * gateway refused, and what only the shop may know about each.
 */
export interface AdminOrderRefundView extends Omit<CustomerOrderRefundView, "status"> {
  status: CustomerOrderRefundView["status"] | "failed";
  /** The refund attempt's id; null for store credit, which is no attempt. */
  id: string | null;
  outcome: "PENDING" | "SUCCEEDED" | "FAILED" | "ERROR" | null;
  source: "GATEWAY" | "NOTICE" | "OPERATOR" | "NONE" | "BY_HAND" | null;
  reference: string | null;
  failureReason: string | null;
  transactionId: string | null;
  recordedByActorId: string | null;
  resolvedByActorId: string | null;
}

/** A line as the phone proof reads it (`PHONE_PROOF_ORDER_LINE_FIELDS`). */
export type PhoneProofOrderLineView = Pick<
  CustomerOrderLineView,
  (typeof PHONE_PROOF_ORDER_LINE_FIELDS)[number]
>;

/** The order as the phone proof reads it (`PHONE_PROOF_ORDER_FIELDS`): no money, no address. */
export type PhoneProofOrderView = Omit<
  Pick<CustomerOrderView, (typeof PHONE_PROOF_ORDER_FIELDS)[number]>,
  "lines"
> & { lines: PhoneProofOrderLineView[] };
