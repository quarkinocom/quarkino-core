/** Shared JSON schema for an order DTO (checkout + order read APIs). */
import { MONEY_AMOUNT_MAX } from "../../lib/money/amount-ceiling.js";
import { labelFilterQueryProperty } from "../labels/label.schemas.js";
import { IF_MATCH_DESCRIPTION } from "../openapi-extensions.js";
import {
  OPEN_REASON,
  actorSchema,
  addressExtrasBodyProperties,
  addressExtrasProperties,
  openResponse,
  openValue,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { listQueryProperties } from "../list.schemas.js";
import { ORDER_CANCELLATION_REASONS } from "../../services/order/cancellation-reasons.js";
import { paymentFailureSchema } from "../../modules/payments/public/index.js";
import { LINE_KIND_NAME_MAX_LENGTH } from "../../modules/commerce/public/line-kinds.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import {
  CUSTOMER_ORDER_FIELDS,
  CUSTOMER_ORDER_LINE_FIELDS,
  CUSTOMER_ORDER_REFUND_FIELDS,
  PHONE_PROOF_ORDER_FIELDS,
  PHONE_PROOF_ORDER_LINE_FIELDS,
  pickFields,
} from "./customer-order.fields.js";
import { pictureProperties } from "../media/media.schemas.js";
import { namedSchema } from "../named-schema.js";

/**
 * What the customer's order reads add to a line (the storefront's order page):
 * the variant it was, the product's page and picture as they are now. Declared
 * on `OrderLine` as optional, because the operator's reads do not fill them,
 * and required on `CustomerOrderLine`, which always has them.
 */
export const orderLineViewProperties = {
  /** Which variant the line was, with its option values; null for a product without variants. */
  variant: {
    type: ["object", "null"],
    required: ["productUnitId", "optionValues"],
    properties: {
      productUnitId: { type: "string" },
      optionValues: openResponse(
        "a variant's option values are keyed by the option fields of its product type, which operators define at runtime",
      ),
    },
  },
  /** The product's slug today, for a link to its page; null once it is gone or unpublished. */
  slug: { type: ["string", "null"] },
  /** The picture its card shows today; null without one, or once the product is gone. */
  image: {
    type: ["object", "null"],
    required: ["url"],
    properties: { url: { type: "string" }, alt: { type: "string" }, ...pictureProperties },
  },
} as const;

/**
 * One line of an order: the `OrderLine` component (#1133).
 *
 * The order shapes below are named components rather than inlined copies. The
 * order alone was written into 28 operations, so a generated client had 28
 * identical order types and no `Order`. Each `…ComponentSchema` is the
 * definition, registered once as commerce's shared schema; the constant without
 * `Component` is the reference a route uses.
 */
export const orderLineComponentSchema = {
  $id: "OrderLine",
  type: "object",
  required: ["id", "title", "unitPriceCents", "lineTotalCents"],
  properties: {
    id: { type: "string" },
    productEntryId: { type: ["string", "null"] },
    title: { type: "string" },
    reference: { type: ["string", "null"] },
    unitPriceCents: { type: "integer" },
    /** How many, in the unit's declared increment (M38 T38.1d). */
    quantity: { type: "integer" },
    lineTotalCents: {
      type: "integer",
      description:
        "What the line is charged, in minor units of the order's `currency`: the agreed price " +
        "(`overriddenUnitPriceCents`) where there is one, else `unitPriceCents`, times `quantity`. " +
        "Before the order's discount, its shipping and any tax added on top.",
    },
    /** `catalogue`, or `free` for a line an operator typed in (M39 T39.2a). */
    origin: { type: "string" },
    description: { type: ["string", "null"] },
    /** Why a free line is on the order (M39 T39.2b). */
    reason: { type: ["string", "null"] },
    /** The tax class this line was charged under. */
    taxClassKey: { type: ["string", "null"] },
    /** The line's share without and of the tax, after the discount; null where never worked out. */
    netCents: { type: ["integer", "null"] },
    taxCents: { type: ["integer", "null"] },
    /** What was agreed for this piece, this once; null if nobody negotiated. */
    overriddenUnitPriceCents: { type: ["integer", "null"] },
    overrideReason: { type: ["string", "null"] },
    /**
     * When this line's piece was noticed to be gone (M39 T39.1c). A
     * recomputation flags a line, it never deletes one, and a flagged line
     * blocks finalisation until somebody decides what to do about it.
     */
    unavailableAt: { type: ["string", "null"] },
    /**
     * What was sold (M29 T29.15) — `PHYSICAL`, `DIGITAL`, `SERVICE`, or a
     * kind an enabled module contributes (M76 T76.5). The
     * storefront and the invoice label a digital line differently and show it
     * no tracking. Read from the ORDER, never from the catalog entry, which
     * may have been re-typed since.
     */
    kind: { type: "string" },
    /**
     * False while no enabled module answers to `kind` (M76 T76.5 AC3): its
     * module is off. The line is kept and read as it was sold; a change to
     * the order that needs the kind answers 503 until the module is back.
     */
    kindAvailable: { type: "boolean" },
    ...orderLineViewProperties,
  },
} as const;

const orderLineSchema = { $ref: "OrderLine#" } as const;

/** Something that happened to an order, as the operator's timeline shows it. */
export const orderEventComponentSchema = {
  $id: "OrderEvent",
  type: "object",
  required: ["type", "createdAt"],
  properties: {
    type: { type: "string" },
    /** In the reader's language, made when it is read (#312). */
    message: { type: ["string", "null"] },
    createdAt: { type: "string", format: "date-time" },
  },
} as const;

const orderEventSchema = { $ref: "OrderEvent#" } as const;

/**
 * An event as an operator reads it: the same, with the note a colleague typed
 * on the move (#312). Its own component, used only by `AdminOrder`, so a
 * customer's order cannot carry the note by sharing a schema (F-065).
 */
export const adminOrderEventComponentSchema = {
  ...orderEventComponentSchema,
  $id: "AdminOrderEvent",
  required: ["type", "createdAt", "note"],
  properties: {
    ...orderEventComponentSchema.properties,
    note: { type: ["string", "null"] },
  },
} as const;

/**
 * Where an order is going: the address as it stood when it was set, frozen
 * (#1096) — `AddressSnapshot` in `order-composition.ts`.
 *
 * 🔴 This was the largest single open node in the document — 28 operations —
 * and it was open by inheritance, not by decision. A snapshot IS a reason to
 * keep a shape loose when its writers disagree over time; these do not. Every
 * path that writes one (checkout's `addressSchema`, the desk's
 * `draftOrderAddressBodySchema`, the post-sale correction that reuses it)
 * refuses an undeclared key, so what is stored is exactly this set. Open, the
 * node would have passed whatever a future writer put beside it — including,
 * for the reason `order-desk.service.ts` gives about a third party's name, data
 * the customer projection must not carry.
 *
 * `divisionId` is optional at the desk too (F-499): an address set there without one resolves to
 * no place, as a saved address with a stale id does at checkout.
 * Nothing is `required`, because a snapshot older than a field lacks it.
 */
export const orderAddressComponentSchema = {
  $id: "OrderAddress",
  type: ["object", "null"],
  additionalProperties: false,
  properties: {
    firstName: { type: ["string", "null"] },
    lastName: { type: ["string", "null"] },
    company: { type: ["string", "null"] },
    address1: { type: "string" },
    address2: { type: ["string", "null"] },
    city: { type: "string" },
    province: { type: ["string", "null"] },
    zip: { type: "string" },
    countryCode: { type: "string" },
    phone: { type: ["string", "null"] },
    ...addressExtrasProperties,
    divisionId: { type: ["string", "null"] },
  },
} as const;

const shipToSchema = { $ref: "OrderAddress#" } as const;

/** The delivery address as its buyer reads it: with their own name for it, which no operator is shown. */
const customerShipToSchema = {
  type: ["object", "null"],
  additionalProperties: false,
  properties: { label: { type: ["string", "null"] }, ...orderAddressComponentSchema.properties },
} as const;

/** The workflow's state categories, as `statusCategory` names them. */
export const ORDER_STATUS_CATEGORIES = [
  "PENDING",
  "PROCESSING",
  "COMPLETED",
  "CANCELLED",
  "REFUNDED",
] as const;

/**
 * What the customer's order reads add to an order (the storefront's order
 * list and page). Declared on `Order` as optional, because the operator's
 * reads do not fill them, and required on `CustomerOrder`, which always has them.
 */
export const orderViewProperties = {
  /**
   * The group the order's state is in: what a storefront's tabs and colours
   * key on, whatever an operator called the state. A custom state has one too.
   */
  statusCategory: { type: "string", enum: ORDER_STATUS_CATEGORIES },
  /** The state's name in the reader's language (an operator's translation first). */
  statusLabel: { type: "string" },
  /**
   * The order's latest payment attempt, as its payer reads it, or null when
   * none was started (store credit alone, or not yet paid). No gateway ids.
   */
  lastPayment: {
    type: ["object", "null"],
    required: [
      "transactionId",
      "status",
      "trackingCode",
      "method",
      "failedAt",
      "cancelledAt",
      "failure",
    ],
    properties: {
      transactionId: { type: "string" },
      status: { type: "string", enum: ["PENDING", "CLAIMED", "CONFIRMED", "FAILED", "CANCELLED"] },
      trackingCode: { type: "string" },
      method: {
        type: "object",
        required: ["key", "label"],
        properties: { key: { type: "string" }, label: { type: "string" } },
      },
      failedAt: { type: ["string", "null"], format: "date-time" },
      cancelledAt: { type: ["string", "null"], format: "date-time" },
      failure: paymentFailureSchema,
    },
  },
  /**
   * Why and by whom the order was cancelled, as its customer is told; null
   * unless it was. `reasonKey` is a ready reason from a catalogue and
   * `reason` its sentence in the reader's language; an operator's note never.
   */
  cancellation: {
    type: ["object", "null"],
    required: ["by", "at", "reasonKey", "reason"],
    properties: {
      by: { type: "string", enum: ["customer", "shop", "system"] },
      at: { type: "string", format: "date-time" },
      reasonKey: { type: "string", enum: ORDER_CANCELLATION_REASONS },
      reason: { type: "string" },
    },
  },
  /** The delivery seat the order holds: its date (`yyyy-mm-dd`) and band (`HH:MM`); null without one.
   * A draft holds none before it is finalised: its is the one chosen (#358). */
  deliverySlot: {
    type: ["object", "null"],
    required: ["date", "startTime", "endTime"],
    properties: {
      date: { type: "string" },
      startTime: { type: "string" },
      endTime: { type: "string" },
    },
  },
} as const;

/**
 * The order as an order read returns it: the `Order` component (#1133).
 *
 * The customer's and the operator's components below spread this one and set
 * their own `$id` after the spread, so neither carries this one's.
 */
export const orderComponentSchema = {
  $id: "Order",
  type: "object",
  required: ["id", "orderNumber", "status", "paymentStatus", "totalCents", "lines"],
  properties: {
    id: { type: "string" },
    orderNumber: { type: "string" },
    /** The contact the order was placed with; at least one of the two is there (#68). */
    email: { type: ["string", "null"] },
    phone: { type: ["string", "null"] },
    status: { type: "string" },
    workflowVersion: { type: "integer" },
    paymentStatus: { type: "string" },
    currency: { type: "string" },
    subtotalCents: { type: "integer" },
    discountCents: { type: "integer" },
    shippingCents: { type: "integer" },
    totalCents: { type: "integer" },
    netCents: { type: "integer" },
    vatCents: { type: "integer" },
    shippingVatInclusive: { type: "boolean" },
    walletAppliedCents: { type: "integer" },
    /** Given back so far, by a gateway and by hand: the operator's list and page (#79). */
    refundedCents: { type: "integer" },
    couponCode: { type: ["string", "null"] },
    /** Every code on it, in the order they were put on (#348): the operator's list, page and draft. */
    couponCodes: { type: "array", items: { type: "string" } },
    /**
     * The delivery the DESK chose (#348). Null on a storefront order, whose method is its title and
     * courier: the seat either holds is `deliverySlot`, once it is booked.
     */
    shippingMethodId: { type: ["string", "null"] },
    shippingMethodKey: { type: ["string", "null"] },
    deliverySlotId: { type: ["string", "null"] },
    deliveryDate: { type: ["string", "null"] },
    /**
     * The answers to the method's form: one order's page and a draft, never a list. Personal data.
     * A draft's have no `label` and no `type`: it keeps what was sent.
     */
    deliveryFormAnswers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "label", "type", "value"],
        properties: {
          key: { type: "string" },
          label: { type: ["string", "null"] },
          type: { type: ["string", "null"] },
          value: openValue(OPEN_REASON.formAnswers),
        },
      },
    },
    giftPackaging: { type: "boolean" },
    deliveryType: { type: "string" },
    deliveryRequest: { type: ["string", "null"] },
    shippingMethodTitle: { type: ["string", "null"] },
    shippingCourier: { type: ["string", "null"] },
    shipTo: shipToSchema,
    trackingCode: { type: ["string", "null"] },
    estimatedDeliveryAt: { type: ["string", "null"] },
    paidAt: { type: ["string", "null"] },
    invoiceNumber: { type: ["string", "null"] },
    cancelledAt: { type: ["string", "null"] },
    /**
     * When this order was frozen into a settled period (M50 T50.5a, #278).
     *
     * On the response so the panel can grey the edit controls out rather than
     * letting an operator compose a change and meet a 409 at the end of it —
     * the same reasoning `amountChangesRefusedBecause` carries on the policy.
     */
    closedAt: { type: ["string", "null"] },
    /** Who closed it (M50 T50.5a). */
    closedByAdminId: { type: ["string", "null"] },
    /**
     * When the goods were physically handed over (M50 T50.7, #280).
     *
     * Customer-facing: it is their delivery. `handedOverTo` is NOT here and
     * must not be added — see `adminOrderSchema` and D50.7.
     */
    handedOverAt: { type: ["string", "null"] },
    /** When an unfinished DRAFT stops being kept (M39 T39.1b). */
    expiresAt: { type: ["string", "null"] },
    /** How consent was obtained — `customer_accepted` or `operator_recorded`. */
    consentMethod: { type: ["string", "null"] },
    /** The terms version the order was placed under (F-522). */
    agreedTerms: {
      type: ["object", "null"],
      required: ["key", "version", "versionId", "effectiveAt"],
      properties: {
        key: { type: "string" },
        version: { type: "integer" },
        versionId: { type: "string" },
        effectiveAt: { type: ["string", "null"] },
      },
    },
    /** The operator who built this order, when one did (M39 T39.1g). */
    createdByAdminId: { type: ["string", "null"] },
    /**
     * The DISCRETIONARY slice of `discountCents` (M39 T39.3a). What a code took
     * off is the difference, so the two can never be read as one figure.
     */
    manualDiscountCents: { type: "integer" },
    manualDiscountReason: { type: ["string", "null"] },
    /** What has actually been RECEIVED, derived from the transactions. */
    paidCents: { type: "integer" },
    /**
     * The version a desk mutation must echo back (M39 T39.1i). Bumped by every
     * change an operator makes, never by a read that re-prices.
     */
    version: { type: "integer" },
    /** Whether the operator's line prices survive a recomputation. */
    priceLocked: { type: "boolean" },
    priceLockedBy: { type: ["string", "null"] },
    /** Who gets credit for the sale (M39 T39.1h). Never affects pricing. */
    referrerUserId: { type: ["string", "null"] },
    /** The date the sale actually happened, when it is not `createdAt`. */
    effectiveAt: { type: ["string", "null"] },
    /** The language the order was placed in. */
    locale: { type: ["string", "null"] },
    /** Whether the CUSTOMER hears anything about this order. */
    notificationsSuppressed: { type: "boolean" },
    suppressionReason: { type: ["string", "null"] },
    createdAt: { type: "string", format: "date-time" },
    lines: { type: "array", items: orderLineSchema },
    events: { type: "array", items: orderEventSchema },
    ...orderViewProperties,
  },
} as const;

export const orderSchema = { $ref: "Order#" } as const;

export const orderResponseSchema = {
  type: "object",
  required: ["order"],
  properties: { order: orderSchema },
} as const;

/**
 * The order as the CUSTOMER may see it (M50 T50.8, #229, D50.3).
 *
 * An allow-list of `orderSchema`'s properties since F-065: no events, no
 * operator ids, no operator's written reasons. The list lives in
 * `customer-order.fields.ts`, which the mapper reads too, so both layers agree.
 */
export const customerOrderLineComponentSchema = {
  ...orderLineComponentSchema,
  $id: "CustomerOrderLine",
  // `lineTotalCents` is the customer's too: it says nothing `overriddenUnitPriceCents`
  // and `quantity` do not already, and the storefront's order page shows it.
  required: [...orderLineComponentSchema.required, "variant", "slug", "image"],
  properties: {
    ...pickFields(orderLineComponentSchema.properties, CUSTOMER_ORDER_LINE_FIELDS),
    ...orderLineViewProperties,
  },
} as const;

/**
 * One refund of the order, as its customer reads it: `CUSTOMER_ORDER_REFUND_FIELDS`,
 * which the presenter reads too. Money back to a payment method is one refund
 * attempt the gateway has not refused, or one return an operator recorded by
 * hand: `original_method` when it went back the way the money came in,
 * `other_method` when a person gave it back another way. Money back as store
 * credit (`wallet`) is one credit to the buyer's wallet.
 */
const customerOrderRefundSchema = {
  type: "object",
  additionalProperties: false,
  required: [...CUSTOMER_ORDER_REFUND_FIELDS],
  properties: {
    /** How much, in minor units of `currency`. */
    amountCents: { type: "integer", minimum: 0 },
    currency: { type: "string" },
    /** When it was done; for a pending one, when it was asked for. */
    at: { type: "string", format: "date-time" },
    /**
     * `succeeded` once the money has gone; `pending` while the gateway has not
     * answered, or no answer came. A refund the gateway refused moved nothing
     * and is not listed: the shop may try again, and that try is listed.
     */
    status: { type: "string", enum: ["pending", "succeeded"] },
    destination: { type: "string", enum: ["wallet", "original_method", "other_method"] },
    /**
     * The way this refund went, by its key and its name (empty when the shop
     * has no name for it): the gateway's payment method for a gateway refund,
     * how it was given back for a return by hand. Never the order's latest
     * payment. Null for `wallet`.
     */
    method: {
      type: ["object", "null"],
      required: ["key", "label"],
      properties: { key: { type: "string" }, label: { type: "string" } },
    },
  },
} as const;

export const customerOrderComponentSchema = {
  ...orderComponentSchema,
  $id: "CustomerOrder",
  required: [
    ...orderComponentSchema.required,
    "statusCategory",
    "statusLabel",
    "lastPayment",
    "deliverySlot",
    "cancellation",
    "refunds",
  ],
  properties: {
    ...pickFields(
      orderComponentSchema.properties,
      CUSTOMER_ORDER_FIELDS.filter((k) => k !== "lines"),
    ),
    ...orderViewProperties,
    /** The address, with `label`, the buyer's own name for it when their checkout sent one. */
    shipTo: customerShipToSchema,
    invoiceNumber: {
      type: ["string", "null"],
      description:
        "The number of the order's invoice, set exactly when `GET /me/orders/{id}/invoice` answers " +
        "it (paid, and the invoice issued); null until then. Show the invoice's link by this and " +
        "never by the order's status: when an invoice is issued is the shop's workflow's to say.",
    },
    /**
     * Every refund of the order, oldest first; an empty array when there is
     * none, never absent. Not on the phone proof's answer.
     */
    refunds: { type: "array", items: customerOrderRefundSchema },
    lines: { type: "array", items: { $ref: "CustomerOrderLine#" } },
  },
} as const;

/**
 * A line of the phone proof's answer: what it is, how many, its picture. No
 * price. `PHONE_PROOF_ORDER_LINE_FIELDS`, which the mapper reads too.
 */
const phoneProofOrderLineSchema = {
  type: "object",
  additionalProperties: false,
  required: [...PHONE_PROOF_ORDER_LINE_FIELDS],
  properties: pickFields(
    customerOrderLineComponentSchema.properties,
    PHONE_PROOF_ORDER_LINE_FIELDS,
  ),
} as const;

/**
 * The order as `POST /orders/lookup` answers a PHONE proof: the
 * `PhoneProofOrder` component. A phone is printed on the parcel label beside
 * the order number, so it proves less than an email, and this answer carries
 * the status, the tracker's company (`tracker` beside it), the shipping and
 * delivery fields and the lines' titles, quantities and pictures only. No
 * address, no email, no price or total, no invoice, no payment, no code or
 * credit, no consent record. An allow-list of its own,
 * `PHONE_PROOF_ORDER_FIELDS`, never the customer's order with fields deleted.
 */
export const phoneProofOrderComponentSchema = {
  $id: "PhoneProofOrder",
  type: "object",
  additionalProperties: false,
  required: [...PHONE_PROOF_ORDER_FIELDS],
  properties: {
    ...pickFields(
      customerOrderComponentSchema.properties,
      PHONE_PROOF_ORDER_FIELDS.filter((k) => k !== "lines"),
    ),
    lines: { type: "array", items: phoneProofOrderLineSchema },
  },
} as const;

export const customerOrderSchema = { $ref: "CustomerOrder#" } as const;

export const customerOrderResponseSchema = {
  type: "object",
  required: ["order"],
  properties: { order: customerOrderSchema },
} as const;

/**
 * `GET /me/orders/`'s querystring: the list contract, and `category`, a
 * comma list of the workflow's state groups (`PENDING,PROCESSING`) a
 * storefront's tab shows.
 */
export const myOrdersQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...listQueryProperties,
    category: {
      type: "string",
      pattern: `^(${ORDER_STATUS_CATEGORIES.join("|")})(,(${ORDER_STATUS_CATEGORIES.join("|")}))*$`,
      description:
        "Only orders whose state is in one of these groups, comma-separated: `PENDING,PROCESSING`.",
    },
  },
} as const;

/** `GET /me/orders/counts`: how many of the reader's orders each state group holds. */
export const myOrderCountsResponseSchema = {
  type: "object",
  required: ["counts", "total"],
  additionalProperties: false,
  properties: {
    counts: {
      type: "object",
      required: [...ORDER_STATUS_CATEGORIES],
      additionalProperties: false,
      properties: Object.fromEntries(
        ORDER_STATUS_CATEGORIES.map((category) => [category, { type: "integer", minimum: 0 }]),
      ) as Record<(typeof ORDER_STATUS_CATEGORIES)[number], { type: "integer"; minimum: 0 }>,
    },
    /** Every order the list shows, with no category: what the "all" tab counts. */
    total: { type: "integer", minimum: 0 },
  },
} as const;

export const customerOrderListResponseSchema = {
  type: "object",
  required: ["orders", "total", "page", "pageSize"],
  properties: {
    orders: { type: "array", items: customerOrderSchema },
    ...paginationMetaProperties,
  },
} as const;

/**
 * One refund of the order as an operator reads it: the customer's six fields,
 * the same in both, and what only the shop may know. Never the payment's own
 * reference or the idempotency key, which the refund desk withholds too.
 */
const adminOrderRefundSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    ...CUSTOMER_ORDER_REFUND_FIELDS,
    "id",
    "outcome",
    "source",
    "reference",
    "failureReason",
    "transactionId",
    "recordedByActorId",
    "resolvedByActorId",
  ],
  properties: {
    ...customerOrderRefundSchema.properties,
    status: {
      type: "string",
      enum: ["pending", "succeeded", "failed"],
      description:
        "As the customer reads it, and `failed` for an attempt the gateway refused: it moved no " +
        "money, and the customer is not shown it.",
    },
    id: {
      type: ["string", "null"],
      description:
        "The refund attempt, as `/admin/refund-attempts` names it. Null for store credit given " +
        "back to the wallet, which is no attempt.",
    },
    outcome: {
      type: ["string", "null"],
      enum: ["PENDING", "SUCCEEDED", "FAILED", "ERROR", null],
      description:
        "The attempt's own state. `ERROR`: no answer came, and somebody has to decide it. Null " +
        "for store credit.",
    },
    source: {
      type: ["string", "null"],
      enum: ["GATEWAY", "NOTICE", "OPERATOR", "NONE", "BY_HAND", null],
      description:
        "How the refund is known. `GATEWAY`: the gateway answered our call with `reference`. " +
        "`NONE`: it answered, and gives no reference. `NOTICE`: made at the gateway's own site " +
        "and announced by it. `OPERATOR`: a person entered `reference` when deciding an " +
        "unanswered attempt. `BY_HAND`: an operator gave the money back. Null while there is no " +
        "answer, for a refused one, for one decided without a reference, and for store credit.",
    },
    reference: {
      type: ["string", "null"],
      description: "The gateway's own id for the refund, to quote to it. Null for one by hand.",
    },
    failureReason: {
      type: ["string", "null"],
      description: "Why the gateway refused it, in the gateway's words.",
    },
    transactionId: {
      type: ["string", "null"],
      description:
        "The payment record of a return by hand, which holds its bank reference, receipt and " +
        "reason. Null for every other refund.",
    },
    recordedByActorId: {
      type: ["string", "null"],
      description:
        "The operator who recorded a return by hand. Null for every other refund, and for a " +
        "return recorded before this field was.",
    },
    resolvedByActorId: {
      type: ["string", "null"],
      description: "The operator who decided an attempt that had no answer.",
    },
  },
} as const;

/** What the order's payments and its total come to now, in each direction (#79). */
export const orderSettlementSchema = namedSchema("OrderSettlement", {
  type: "object",
  required: ["owedCents", "refundableCents", "gatewayRefundableCents", "handReturnableCents"],
  properties: {
    owedCents: { type: "integer" },
    refundableCents: {
      type: "integer",
      description:
        "Received above what the order costs now, by hand and at a gateway, and not given back.",
    },
    gatewayRefundableCents: {
      type: "integer",
      description: "What of it `POST /admin/orders/{id}/payments/excess-refund` gives back now.",
    },
    handReturnableCents: {
      type: "integer",
      description:
        "The rest of it: a person gives it back, and `POST /admin/orders/{id}/payments/returns` " +
        "records that. Taken by hand, or by a gateway that gives nothing back.",
    },
  },
  additionalProperties: false,
} as const);

/**
 * The order as an operator may see it (M50 T50.7, #280).
 *
 * `handedOverTo` is a person's name and frequently a third party's, so it is
 * added here rather than to `orderSchema`, which the customer's own order read
 * serialises with. The two fields travel together: the recipient without the
 * operator who recorded them is half a chain of custody.
 */
export const adminOrderComponentSchema = {
  ...orderComponentSchema,
  $id: "AdminOrder",
  required: [...orderComponentSchema.required, "refunds"],
  properties: {
    ...orderComponentSchema.properties,
    /** Every refund, oldest first, the refused ones too; `[]` when there is none. */
    refunds: { type: "array", items: adminOrderRefundSchema },
    /**
     * Money only a person can give back (cash, a transfer, a card machine, or a payment at a
     * gateway that has no refund, #79): `heldCents` was taken
     * and not returned; `dueCents` of it is owed now: all of it once the order was cancelled or
     * refunded, else what an accepted return said, less what was given back since.
     * On the order's own read.
     */
    moneyByHand: {
      type: "object",
      required: ["heldCents", "dueCents"],
      properties: { heldCents: { type: "integer" }, dueCents: { type: "integer" } },
    },
    /** Owed, and above the total. On the order's own read. */
    settlement: orderSettlementSchema,
    /** The history, each event with its note (#312). */
    events: { type: "array", items: { $ref: "AdminOrderEvent#" } },
    /** Who physically received the goods. Personal data; operator-only. */
    handedOverTo: { type: ["string", "null"] },
    /** The operator who handed them over. */
    handedOverByUserId: { type: ["string", "null"] },
    /** The customer's account id, so the desk links to it; null for a guest (#130). */
    customerUserId: { type: ["string", "null"] },
    consentAcceptedAt: {
      type: ["string", "null"],
      description: "When consent was given or recorded. Null on an unfinished draft.",
    },
    consentDocVersion: {
      type: ["string", "null"],
      description:
        "The version of the text agreed to. On an order an operator finalised, the " +
        "`consent.docVersion` they gave: free text, not a published version's id.",
    },
    consentChannel: {
      type: ["string", "null"],
      description:
        "The `consent.channel` an operator gave when finalising. Null when the customer agreed " +
        "themselves.",
    },
    consentRecordedByUserId: {
      type: ["string", "null"],
      description:
        "The operator who recorded the consent. Null when the customer agreed themselves.",
    },
    /**
     * Whether the gateway that took this payment can reverse it (#736).
     *
     * Operator-only for the same reason the pair above is: it is a fact about
     * the shop's plumbing, and a customer told "this cannot be refunded" would
     * read it as a decision about their order. It answers only the GATEWAY's
     * capability — whether this particular order may be refunded also depends
     * on the payment having settled and not already been reversed, which the
     * `refunded` transition's guards answer with a reason.
     */
    refundSupported: { type: "boolean" },
  },
} as const;

export const adminOrderSchema = { $ref: "AdminOrder#" } as const;

export const adminOrderResponseSchema = {
  type: "object",
  required: ["order"],
  properties: { order: adminOrderSchema },
} as const;

/**
 * The order page's read (F-516): the order, the moves its reader may make from
 * here and now, and the customer's payment, so the page joins nothing itself.
 */
export const adminOrderDetailResponseSchema = {
  type: "object",
  required: ["order", "availableMoves", "payment"],
  properties: {
    order: adminOrderSchema,
    availableMoves: {
      type: "array",
      description:
        "The moves THIS operator may make on the order now: the workflow's moves from its state " +
        "that the operator's own capabilities allow. Empty on a closed order. `status` is what " +
        "`PATCH /admin/orders/{id}/status` is asked with.",
      items: {
        type: "object",
        required: ["status", "label", "localizedLabel", "labelKey", "key"],
        properties: {
          status: { type: "string" },
          label: { type: "string" },
          localizedLabel: {
            type: "string",
            description:
              "`label` in the request's language while it is the one the move came with; a label " +
              "an operator wrote, as it is.",
          },
          labelKey: {
            type: ["string", "null"],
            description: "The message of `localizedLabel`; null for a label an operator wrote.",
          },
          key: { type: "string" },
        },
      },
    },
    payment: {
      description:
        "The customer's payment of the order: the attempt that was paid, else the latest one. " +
        "Null when none was ever started.",
      oneOf: [
        { type: "null" },
        {
          type: "object",
          required: ["id", "trackingCode", "status", "providerKey", "methodKey"],
          properties: {
            id: { type: "string" },
            trackingCode: { type: ["string", "null"] },
            status: { type: "string" },
            providerKey: { type: "string" },
            methodKey: { type: ["string", "null"] },
          },
        },
      ],
    },
  },
} as const;

/**
 * The customer's order tracker (M50 T50.8, #229).
 *
 * No `message`, no `actor`, no `payload`. The tracker is a list of things that
 * happened and when, rendered from the catalogue — there is deliberately no
 * field on this shape that could carry an operator's words.
 *
 * Unpaginated, against the house contract, and bounded rather than merely
 * small (D50.22): it is one order's own lifetime, so it cannot grow however
 * long the shop runs. The operator's timeline has no such bound and stays
 * paginated. `list-pagination-contract.test.ts` carries the exemption.
 */
export const orderTrackerResponseSchema = {
  type: "object",
  required: ["orderNumber", "entries"],
  properties: {
    orderNumber: { type: "string" },
    entries: {
      type: "array",
      items: {
        type: "object",
        required: ["kind", "type", "label", "occurredAt"],
        properties: {
          kind: { type: "string" },
          type: { type: "string" },
          label: { type: "string" },
          occurredAt: { type: "string", format: "date-time" },
          /** The claim number, for a return's entries. Null for everything else. */
          reference: { type: ["string", "null"] },
        },
      },
    },
  },
} as const;

/**
 * The guest lookup's answer (M50 T50.8, D50.21).
 *
 * The order AND its tracker in one response. A guest has no session, so there
 * is nowhere to hang a second authenticated request — and the lookup is a POST
 * precisely so an email never travels in a URL, which rules out a guest tracker
 * endpoint. Without this, removing `events` from the customer projection would
 * have taken the guest's only view of what happened and given nothing back.
 */
export const orderLookupResponseSchema = {
  type: "object",
  required: ["order", "tracker"],
  properties: { order: customerOrderSchema, tracker: orderTrackerResponseSchema },
} as const;

/**
 * The phone lookup's answer: `POST /orders/lookup/phone`.
 *
 * A route of its own rather than a second shape of the email lookup's answer,
 * so each route's response is one plain object a client can be generated from.
 * The order is `PhoneProofOrder` (the parcel's status, its shipping and
 * delivery fields, each line's title, quantity and picture), beside the same
 * tracker the email lookup carries.
 */
export const orderPhoneLookupResponseSchema = {
  type: "object",
  required: ["order", "tracker"],
  properties: { order: { $ref: "PhoneProofOrder#" }, tracker: orderTrackerResponseSchema },
} as const;

/** Recording who received the goods, and when (M50 T50.7, #280). */
export const orderHandoverBodySchema = {
  type: "object",
  required: ["handedOverTo"],
  additionalProperties: false,
  properties: {
    /** The recipient's name. Free text — it is whatever the operator wrote. */
    handedOverTo: { type: "string", minLength: 1, maxLength: 200 },
    /**
     * When, ISO. Optional; defaults to now. A past value is bounded by the
     * desk's own backdating window rather than by a second rule (AC 3).
     */
    handedOverAt: { type: "string", format: "date-time" },
  },
} as const;

/**
 * Opening a draft at the desk (M39 T39.1b). Either an existing customer or a
 * bare email — the same two shapes checkout accepts, because a desk order is
 * not a different kind of order.
 */
export const draftOrderCreateBodySchema = {
  type: "object",
  required: ["lines"],
  properties: {
    userId: { type: ["string", "null"], maxLength: 64 },
    email: { type: ["string", "null"], format: "email", maxLength: 320 },
    /** Where the buyer has no email (#68): kept in E.164. */
    phone: { type: ["string", "null"], maxLength: 32 },
    /** The language the SALE is in — of the call, not of the operator's panel. */
    locale: { type: ["string", "null"], maxLength: 10 },
    lines: {
      type: "array",
      minItems: 1,
      maxItems: 100,
      items: {
        type: "object",
        required: ["productEntryId"],
        properties: {
          productEntryId: { type: "string", minLength: 1, maxLength: 64 },
          // The variant, for a product sold in several (M79, #1350).
          productUnitId: { type: "string", minLength: 1, maxLength: 64 },
          quantity: { type: "integer", minimum: 1, maximum: 10000 },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
} as const;

/** Putting one more piece on a draft. */
export const draftOrderLineBodySchema = {
  type: "object",
  required: ["productEntryId"],
  properties: {
    productEntryId: { type: "string", minLength: 1, maxLength: 64 },
    // The variant, for a product sold in several (M79, #1350).
    productUnitId: { type: "string", minLength: 1, maxLength: 64 },
    quantity: { type: "integer", minimum: 1, maximum: 10000 },
  },
  additionalProperties: false,
} as const;

/**
 * A line an operator typed in (M39 T39.2a).
 *
 * `kind`, `taxClassKey` and `reason` are all REQUIRED and none has a default.
 * The precedent refused is Quark's `has_tax` boolean, which cannot express a
 * reduced rate, an exemption, a reverse charge or an export — and the real
 * failure mode is a rushed operator taking whatever is offered first, which
 * only a mandatory choice prevents.
 */
export const draftOrderFreeLineBodySchema = {
  type: "object",
  required: ["title", "unitPriceCents", "kind", "taxClassKey", "reason"],
  properties: {
    title: { type: "string", minLength: 1, maxLength: 200 },
    description: { type: ["string", "null"], maxLength: 1000 },
    quantity: { type: "integer", minimum: 1, maximum: 10000 },
    // Non-negative: a minus line as a discount is what T39.3's first-class
    // adjustment exists to replace.
    unitPriceCents: { type: "integer", minimum: 0, maximum: MONEY_AMOUNT_MAX },
    /**
     * `PHYSICAL`, `DIGITAL`, `SERVICE`, or a kind an enabled module contributes
     * (M76 T76.5). Checked against the kinds composed here, not by the schema:
     * one nobody answers to is a 422 naming this field.
     */
    kind: { type: "string", minLength: 1, maxLength: LINE_KIND_NAME_MAX_LENGTH },
    taxClassKey: { type: "string", minLength: 1, maxLength: 64 },
    reason: { type: "string", minLength: 1, maxLength: 500 },
  },
  additionalProperties: false,
} as const;

/**
 * An operator's own amount off the whole order (M39 T39.3a).
 *
 * Either an amount or a percentage, and a REASON either way. D39.1 removed the
 * ceiling; it did not remove the reason, which is one of the two things that
 * make this a decision rather than a repeat of the precedent's plain setter.
 */
/**
 * The version the caller read, carried as `If-Match` (M39 T39.1i).
 *
 * A HEADER rather than a body field, because it has to work identically on a
 * DELETE — and because this is exactly what `If-Match` is for. Required on
 * every mutating desk endpoint: a request without one is refused rather than
 * treated as "latest", since a client that forgot to send it is a client whose
 * concurrency check has silently stopped working.
 */
export const draftMutationHeadersSchema = {
  type: "object",
  required: ["if-match"],
  properties: {
    "if-match": {
      type: "string",
      minLength: 1,
      maxLength: 20,
      description: IF_MATCH_DESCRIPTION,
    },
  },
  additionalProperties: true,
} as const;

/** Freezing, or unfreezing, the operator's quoted prices (M39 T39.1i). */
export const draftOrderPriceLockBodySchema = {
  type: "object",
  required: ["priceLocked"],
  properties: { priceLocked: { type: "boolean" } },
  additionalProperties: false,
} as const;

/** A draft, with the codes the request took off it because they no longer apply (F-117). */
export const draftOrderResponseSchema = namedSchema("OrderDraft", {
  type: "object",
  required: ["order", "couponsDropped", "problems"],
  properties: {
    order: orderSchema,
    problems: {
      type: "array",
      description:
        "Why the draft could not be re-priced as it stands (a shipping choice that no longer " +
        "prices, say). The draft is returned as stored, with these listed, so the page where it " +
        "would be changed stays reachable. Empty when nothing stops it.",
      items: {
        type: "object",
        required: ["key", "fields", "message"],
        properties: {
          key: { type: "string" },
          fields: { type: "array", items: { type: "string" } },
          message: { type: "string" },
        },
      },
    },
    couponsDropped: {
      type: "array",
      items: {
        type: "object",
        required: ["code", "reason"],
        properties: { code: { type: ["string", "null"] }, reason: { type: "string" } },
      },
    },
  },
} as const);

export const draftOrderAdjustmentBodySchema = {
  type: "object",
  required: ["reason"],
  properties: {
    amountCents: { type: "integer", minimum: 0, maximum: MONEY_AMOUNT_MAX },
    percent: { type: "number", minimum: 0, maximum: 100 },
    reason: { type: "string", minLength: 1, maxLength: 500 },
  },
  additionalProperties: false,
} as const;

/** A price agreed for one line, this once. Null puts the catalogue price back. */
export const draftOrderOverrideBodySchema = {
  type: "object",
  required: ["unitPriceCents"],
  properties: {
    unitPriceCents: { type: ["integer", "null"], minimum: 0, maximum: MONEY_AMOUNT_MAX },
    reason: { type: "string", maxLength: 500 },
  },
  additionalProperties: false,
} as const;

/**
 * A customer created from the desk (M39 T39.1e).
 *
 * No password field, deliberately and permanently: an operator choosing
 * somebody's password is a credential they now know. The account is created
 * unverified with a welcome and a verification link, exactly as the users
 * screen creates one.
 */
export const deskCustomerCreateBodySchema = {
  type: "object",
  description:
    "Which of `email` and `phone` must be present is the instance's `auth_required_identifiers`; " +
    "the default requires an email.",
  properties: {
    email: { type: ["string", "null"], format: "email", maxLength: 320 },
    firstName: { type: ["string", "null"], maxLength: 120 },
    lastName: { type: ["string", "null"], maxLength: 120 },
    phone: { type: ["string", "null"], maxLength: 40 },
    locale: { type: "string", maxLength: 10 },
    tax: {
      type: "object",
      properties: {
        isBusiness: { type: "boolean" },
        businessName: { type: ["string", "null"], maxLength: 200 },
        vatId: { type: ["string", "null"], maxLength: 40 },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
} as const;

/** What comes back: an id, the email and the phone as stored. Never a token, never a credential. */
export const deskCustomerCreateResponseSchema = {
  type: "object",
  required: ["customer"],
  properties: {
    customer: {
      type: "object",
      required: ["userId", "email", "phone"],
      properties: {
        userId: { type: "string" },
        email: { type: ["string", "null"] },
        phone: { type: ["string", "null"] },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
} as const;

/** Provenance an operator sets on a draft (M39 T39.1h). */
export const draftOrderProvenanceBodySchema = {
  type: "object",
  properties: {
    referrerUserId: { type: ["string", "null"], maxLength: 64 },
    effectiveAt: { type: ["string", "null"], maxLength: 40 },
    locale: { type: ["string", "null"], maxLength: 10 },
  },
  additionalProperties: false,
} as const;

/** Silencing the CUSTOMER's copies for one order (M39 T39.1h). */
export const draftOrderSuppressionBodySchema = {
  type: "object",
  required: ["suppressed"],
  properties: {
    suppressed: { type: "boolean" },
    reason: { type: "string", maxLength: 500 },
  },
  additionalProperties: false,
} as const;

/* --- paying an order somebody else built (M39 T39.5) ---------------------- */

export const paymentLinkMintBodySchema = {
  type: "object",
  properties: {
    ttlHours: { type: "integer", minimum: 1, maximum: 8760 },
    /** Revoke every live link first, so one order has one working link. */
    replaceExisting: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

/**
 * The token comes back ONCE. It is not readable afterwards and the database
 * holds only its hash, so this response is the single point at which it exists
 * outside the customer's inbox.
 */
export const paymentLinkMintResponseSchema = {
  type: "object",
  required: ["link"],
  properties: {
    link: {
      type: "object",
      required: ["id", "token", "url", "expiresAt", "amountCents"],
      properties: {
        id: { type: "string" },
        token: { type: "string" },
        url: {
          type: ["string", "null"],
          description:
            "The address to send, on the shop's own site (`payment_link_path` under " +
            "`storefront_url`). Null while the shop has not set the path.",
        },
        expiresAt: { type: "string" },
        amountCents: { type: "integer" },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
} as const;

export const paymentLinkListResponseSchema = {
  type: "object",
  required: ["links"],
  properties: {
    links: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "status", "expiresAt"],
        properties: {
          id: { type: "string" },
          amountCents: { type: "integer" },
          expiresAt: { type: "string" },
          createdAt: { type: "string" },
          useCount: { type: "integer" },
          usedAt: { type: ["string", "null"] },
          revokedAt: { type: ["string", "null"] },
          status: { type: "string" },
        },
        // No `token` and no `tokenHash`: the operator sees that a link exists
        // and whether it works, never anything they could pay with.
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
} as const;

export const paymentLinkParamsSchema = {
  type: "object",
  required: ["id", "linkId"],
  properties: { id: { type: "string" }, linkId: { type: "string" } },
  additionalProperties: false,
} as const;

/**
 * What the PAYER is shown when they open a link (M39 T39.5a AC3).
 *
 * A deliberate disclosure decision, not an afterthought: anybody who obtains
 * the URL sees this. An order number to recognise it by and an amount to
 * approve — no address, no line detail, no email.
 */
export const paymentLinkLandingResponseSchema = {
  type: "object",
  required: ["orderNumber", "amountCents", "currency"],
  properties: {
    orderNumber: { type: "string" },
    amountCents: { type: "integer" },
    currency: { type: "string" },
    clientSecret: { type: "string" },
    publishableKey: { type: "string" },
    /** Where to send the payer, for a gateway that finishes on its own page (F-206). */
    redirectUrl: { type: "string" },
  },
  additionalProperties: false,
} as const;

export const paymentLinkTokenBodySchema = {
  type: "object",
  required: ["token"],
  properties: { token: { type: "string", minLength: 1, maxLength: 200 } },
  additionalProperties: false,
} as const;

/** An operator recording money that arrived somewhere else (M39 T39.5c). */
export const orderPaymentRecordBodySchema = {
  type: "object",
  required: ["amountCents", "method"],
  properties: {
    amountCents: { type: "integer", minimum: 1, maximum: MONEY_AMOUNT_MAX },
    method: { type: "string", minLength: 1, maxLength: 60 },
    effectiveAt: { type: ["string", "null"], maxLength: 40 },
    bankRef: { type: ["string", "null"], maxLength: 120 },
    receiptAssetId: { type: ["string", "null"], maxLength: 64 },
    idempotencyKey: { type: ["string", "null"], maxLength: 120 },
  },
  additionalProperties: false,
} as const;

/** Money given back by hand (#9: F-101). */
export const orderPaymentReturnBodySchema = {
  type: "object",
  required: ["amountCents", "method", "reason"],
  properties: {
    ...orderPaymentRecordBodySchema.properties,
    reason: { type: "string", minLength: 1, maxLength: 500 },
  },
  additionalProperties: false,
} as const;

export const orderExcessRefundResponseSchema = {
  type: "object",
  required: ["amountCents", "status", "settlement"],
  properties: {
    amountCents: { type: "integer", description: "What went back by this request." },
    status: { type: "string", description: "The order's payment status: it stays as it was." },
    settlement: orderSettlementSchema,
  },
  additionalProperties: false,
} as const;

export const orderPaymentRecordResponseSchema = {
  type: "object",
  required: ["transactionId", "paidCents", "status"],
  properties: {
    transactionId: { type: "string" },
    paidCents: { type: "integer" },
    status: { type: "string" },
  },
  additionalProperties: false,
} as const;

/* --- editing an order that already exists (M39 T39.1j) -------------------- */

/**
 * What may be done to this order, and what an edit would leave owing.
 *
 * A read rather than a guess: the panel has to know whether to draw the buttons
 * at all, and the policy is derived from the state's FLAGS, so a shop's own
 * state gets a real answer instead of a shrug.
 */
export const orderEditPolicyResponseSchema = {
  type: "object",
  required: ["policy", "settlement"],
  properties: {
    policy: {
      type: "object",
      required: ["mayEditLines", "mayEditAddress"],
      properties: {
        mayEditLines: { type: "boolean" },
        mayEditAddress: { type: "boolean" },
        amountChangesNeedSettlement: { type: "boolean" },
        stockFollows: { type: "boolean" },
        /** Set when the TOTAL may not change — an issued invoice, today. */
        amountChangesRefusedBecause: { type: ["string", "null"] },
        refusedBecause: { type: ["string", "null"] },
      },
      additionalProperties: false,
    },
    settlement: orderSettlementSchema,
  },
  additionalProperties: false,
} as const;

export const orderEditLineBodySchema = {
  type: "object",
  required: ["productEntryId", "title", "unitPriceCents", "kind"],
  properties: {
    productEntryId: { type: "string", minLength: 1, maxLength: 64 },
    // The variant, for a product sold in several (M79, #1350).
    productUnitId: { type: "string", minLength: 1, maxLength: 64 },
    title: { type: "string", minLength: 1, maxLength: 200 },
    reference: { type: ["string", "null"], maxLength: 120 },
    unitPriceCents: { type: "integer", minimum: 0, maximum: MONEY_AMOUNT_MAX },
    quantity: { type: "integer", minimum: 1, maximum: 10000 },
    /**
     * `PHYSICAL`, `DIGITAL`, `SERVICE`, or a kind an enabled module contributes
     * (M76 T76.5). Checked against the kinds composed here, not by the schema:
     * one nobody answers to is a 422 naming this field.
     */
    kind: { type: "string", minLength: 1, maxLength: LINE_KIND_NAME_MAX_LENGTH },
  },
  additionalProperties: false,
} as const;

/**
 * The order after the edit, AND what it leaves owing in each direction.
 *
 * Both numbers are derived; there is no column for either. That is what makes
 * "no edit moves money implicitly" a property of the shape rather than a rule
 * somebody has to keep following.
 */
export const orderEditResponseSchema = {
  type: "object",
  required: ["order", "settlement"],
  properties: {
    order: orderSchema,
    settlement: orderSettlementSchema,
  },
} as const;

export const orderLineParamsSchema = {
  type: "object",
  required: ["id", "lineId"],
  properties: { id: { type: "string" }, lineId: { type: "string" } },
  additionalProperties: false,
} as const;

export const draftOrderLineParamsSchema = {
  type: "object",
  required: ["id", "lineId"],
  properties: { id: { type: "string" }, lineId: { type: "string" } },
  additionalProperties: false,
} as const;

/* --- the rest of a draft (M39 T39.1f) ------------------------------------- */

const addressSnapshotSchema = {
  type: "object",
  required: ["address1", "city", "zip", "countryCode"],
  properties: {
    firstName: { type: ["string", "null"], maxLength: 120 },
    lastName: { type: ["string", "null"], maxLength: 120 },
    company: { type: ["string", "null"], maxLength: 200 },
    address1: { type: "string", minLength: 1, maxLength: 250 },
    address2: { type: ["string", "null"], maxLength: 250 },
    city: { type: "string", minLength: 1, maxLength: 120 },
    province: { type: ["string", "null"], maxLength: 120 },
    zip: { type: "string", minLength: 1, maxLength: 32 },
    countryCode: { type: "string", minLength: 2, maxLength: 2 },
    phone: { type: ["string", "null"], maxLength: 40 },
    ...addressExtrasBodyProperties,
    /** The place, by `Division.id`: what a shipping zone made of divisions matches (F-499). */
    divisionId: { type: ["string", "null"], minLength: 1, maxLength: 64 },
  },
  additionalProperties: false,
} as const;

export const draftOrderAddressBodySchema = {
  type: "object",
  required: ["address"],
  properties: { address: { ...addressSnapshotSchema, type: ["object", "null"] } },
  additionalProperties: false,
} as const;

/**
 * A placed order's address is corrected, never cleared (F-123): `null` was
 * accepted, written as "unchanged" and mailed to the customer as a correction.
 */
export const correctOrderAddressBodySchema = {
  type: "object",
  required: ["address"],
  properties: { address: { ...addressSnapshotSchema, type: "object" } },
  additionalProperties: false,
} as const;

export const draftOrderShippingBodySchema = {
  type: "object",
  required: ["shippingMethodId"],
  properties: {
    shippingMethodId: { type: ["string", "null"], maxLength: 64 },
    /** Which of the method's offers, by the offer's `methodKey`, when it has several. */
    shippingMethodKey: { type: ["string", "null"], maxLength: 200 },
    deliverySlotId: { type: ["string", "null"], maxLength: 64 },
    deliveryDate: { type: ["string", "null"], maxLength: 10 },
    deliveryFormAnswers: { type: ["object", "null"], additionalProperties: true },
  },
  additionalProperties: false,
} as const;

export const draftOrderCouponBodySchema = {
  type: "object",
  required: ["code"],
  properties: { code: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;

export const draftOrderCouponParamsSchema = {
  type: "object",
  required: ["id", "code"],
  properties: { id: { type: "string" }, code: { type: "string" } },
  additionalProperties: false,
} as const;

/**
 * Finalising a draft (M39 T39.1g).
 *
 * Consent is the only thing the operator supplies, and it is REQUIRED rather
 * than defaulted: consent is never inferred, and consent to text nobody can
 * reproduce is not a record of anything.
 */
export const draftOrderFinaliseBodySchema = {
  type: "object",
  required: ["consent"],
  properties: {
    consent: {
      type: "object",
      required: ["channel", "docVersion"],
      properties: {
        channel: { type: "string", minLength: 1, maxLength: 60 },
        docVersion: { type: "string", minLength: 1, maxLength: 60 },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
} as const;

/* --- the operator's lookup surface (M39 T39.1d) --------------------------- */

export const deskLookupQuerySchema = {
  type: "object",
  required: ["q"],
  properties: { q: { type: "string", minLength: 1, maxLength: 120 } },
  additionalProperties: false,
} as const;

/**
 * The whole disclosure decision for a piece lookup, written down.
 *
 * `additionalProperties: false` is the point of it: Fastify strips anything the
 * schema does not declare, so a field added to `Entry` later cannot reach an
 * operator by simply existing.
 */
export const deskPieceLookupResponseSchema = {
  type: "object",
  required: ["pieces"],
  properties: {
    pieces: {
      type: "array",
      items: {
        type: "object",
        required: ["productEntryId", "title", "sellable"],
        properties: {
          productEntryId: { type: "string" },
          title: { type: "string" },
          reference: { type: ["string", "null"] },
          unitPriceCents: { type: ["integer", "null"] },
          currency: { type: "string" },
          kind: { type: "string" },
          availability: { type: ["string", "null"] },
          sellable: { type: "boolean" },
          status: { type: "string" },
          heldUntil: { type: ["string", "null"] },
          heldBy: { type: ["string", "null"] },
          // The variants on sale of a product sold in several (#1350): the desk
          // adds one by its `productUnitId`. Absent for a product without any.
          variants: {
            type: "array",
            items: {
              type: "object",
              required: ["productUnitId", "options", "availability"],
              properties: {
                productUnitId: { type: "string" },
                code: { type: ["string", "null"] },
                options: openResponse(
                  "a variant's option values, keyed by the type's own option fields",
                ),
                availability: { type: "string" },
                unitPriceCents: { type: ["integer", "null"] },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
} as const;

/**
 * A customer SUMMARY — not a profile. No address, no locale, no status, no
 * consent: nothing an operator does not need to tell two people apart.
 */
export const deskCustomerLookupResponseSchema = {
  type: "object",
  required: ["customers"],
  properties: {
    customers: {
      type: "array",
      items: {
        type: "object",
        required: ["userId", "email"],
        properties: {
          userId: { type: "string" },
          email: { type: ["string", "null"] },
          firstName: { type: ["string", "null"] },
          lastName: { type: ["string", "null"] },
          phone: { type: ["string", "null"] },
          orderCount: { type: "integer" },
          lastOrderAt: { type: ["string", "null"] },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
} as const;

export const deskAddressListResponseSchema = {
  type: "object",
  required: ["addresses"],
  properties: {
    addresses: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "address1", "city", "zip", "countryCode"],
        properties: {
          id: { type: "string" },
          label: { type: ["string", "null"] },
          firstName: { type: ["string", "null"] },
          lastName: { type: ["string", "null"] },
          company: { type: ["string", "null"] },
          address1: { type: "string" },
          address2: { type: ["string", "null"] },
          city: { type: "string" },
          province: { type: ["string", "null"] },
          zip: { type: "string" },
          countryCode: { type: "string" },
          phone: { type: ["string", "null"] },
          ...addressExtrasProperties,
          /** Its place, for the draft's address to name. */
          divisionId: { type: ["string", "null"] },
          isDefault: { type: "boolean" },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
} as const;

export const deskCustomerParamsSchema = {
  type: "object",
  required: ["userId"],
  properties: { userId: { type: "string" } },
  additionalProperties: false,
} as const;

/** Giving up on a draft. The reason is optional but recorded when given. */
export const draftOrderAbandonBodySchema = {
  type: "object",
  properties: { reason: { type: ["string", "null"], maxLength: 500 } },
  additionalProperties: false,
} as const;

export const orderIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;

/**
 * Order states are DATA since M29 T29.13, so neither of these can be an enum
 * in the schema any more: a shop that adds `awaiting_pickup` would have its own
 * state rejected by its own API. The workflow is the validator — an unknown
 * state is a 409 from the executor, naming what the order can actually reach.
 */
const STATE_KEY = { type: "string", minLength: 1, maxLength: 64 } as const;

/**
 * What the admin order list can be sorted and bounded by (#544 T544.3).
 *
 * `defaultSort` is the order this list ALREADY had — `orderBy: { createdAt:
 * "desc" }`, hard-coded in the repository — so adopting the contract changes
 * nothing a client can observe until it asks for something else.
 */
export const orderListContract = defineListContract({
  model: "Order",
  sortable: {
    createdAt: "createdAt",
    total: "totalCents",
    number: "orderNumber",
    paidAt: "paidAt",
  },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt", "paidAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  // The one model where the two are genuinely different people (#560): the
  // operator who keyed the order in at the desk, and the customer it belongs
  // to. "Everything this operator did last week" is the M39 supervisory
  // question; "everything this customer bought" is the support one.
  ownership: { createdBy: "createdByAdminId", ownerId: "userId" },
  search: ["orderNumber", "email", "phone", "trackingCode", "invoiceNumber"],
  searchPhones: ["phone"],
  searchNumbers: ["orderNumber"],
});

export const orderAdminListQuerySchema = {
  type: "object",
  properties: {
    ...orderListContract.queryProperties,
    // On orders the owner is the CUSTOMER (F-517), and asking for one customer's
    // orders needs no supervision: it narrows what the caller may already see.
    ownerId: {
      type: "string",
      maxLength: 64,
      description:
        "Only orders belonging to this customer (the user id the order was placed for). Open to " +
        "whoever may list orders, whoever the customer is: it narrows what the caller may already " +
        "see and never widens it. Not the operator who keyed the order in; that is `createdBy`, " +
        "which needs the supervisory permission to name anybody but yourself.",
    },
    label: labelFilterQueryProperty,
    status: STATE_KEY,
    needsWork: {
      type: "boolean",
      const: true,
      description:
        "Only orders that are paid and not finished: every state between payment and the end, " +
        "the ones an operator added included.",
    },
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

export const orderAdminListResponseSchema = {
  type: "object",
  required: ["orders", "total", "page", "pageSize"],
  properties: {
    orders: { type: "array", items: orderSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

const DAY_PATTERN = "^\\d{4}-\\d{2}-\\d{2}$";

export const deliveryListQuerySchema = {
  type: "object",
  required: ["from", "to"],
  additionalProperties: false,
  properties: {
    from: { type: "string", pattern: DAY_PATTERN, description: "The first day, `yyyy-mm-dd`." },
    to: {
      type: "string",
      pattern: DAY_PATTERN,
      description: "The last day, included. At most 92 days in all.",
    },
    methodId: { type: "string", minLength: 1, maxLength: 64 },
    ...paginationQueryProperties,
  },
} as const;

export const deliveryListResponseSchema = {
  type: "object",
  required: ["deliveries", "total", "page", "pageSize"],
  properties: {
    deliveries: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "date",
          "startTime",
          "endTime",
          "slotId",
          "slotLabel",
          "methodId",
          "methodTitle",
          "recipient",
          "phone",
          "city",
          "address",
          "secondPhone",
          "latitude",
          "longitude",
          "divisionId",
          "cityName",
          "provinceName",
          "order",
        ],
        properties: {
          /** Whom and where, from the address the order froze; null where it has none (a collection). */
          recipient: { type: ["string", "null"] },
          phone: { type: ["string", "null"] },
          city: { type: ["string", "null"] },
          address: { type: ["string", "null"] },
          /** What the courier uses beside them: a second number, and the map pin (#66). */
          ...addressExtrasProperties,
          /** Its place, to group a round by. */
          divisionId: { type: ["string", "null"] },
          date: { type: "string" },
          startTime: { type: "string" },
          endTime: { type: "string" },
          slotId: { type: "string" },
          slotLabel: { type: ["string", "null"] },
          methodId: { type: "string" },
          methodTitle: { type: "string" },
          order: {
            type: "object",
            additionalProperties: false,
            required: ["id", "orderNumber", "status", "paymentStatus"],
            properties: {
              id: { type: "string" },
              orderNumber: { type: "string" },
              status: { type: "string" },
              paymentStatus: { type: "string" },
            },
          },
        },
      },
    },
    ...paginationMetaProperties,
  },
} as const;

export const orderStatusUpdateBodySchema = {
  type: "object",
  required: ["status"],
  properties: {
    status: STATE_KEY,
    trackingCode: { type: ["string", "null"], maxLength: 120 },
    estimatedDeliveryAt: { type: ["string", "null"], format: "date-time" },
    note: { type: ["string", "null"], maxLength: 500 },
    reason: {
      type: ["string", "null"],
      maxLength: 500,
      description: "Why the order is cancelled. Required when a placed order is.",
    },
    cancellationReasonKey: {
      type: "string",
      enum: ORDER_CANCELLATION_REASONS,
      description:
        "What the customer is told of why, on a move to a cancelled state: a ready reason, translated. `reason` is the operator's note and is never shown to them. Left out, it is read from who cancelled.",
    },
    expectedState: {
      ...STATE_KEY,
      description:
        "The state the order was in when the caller read it. If it has moved since, the move is " +
        "refused with 409 `common.changed_since_read`. Without it, the move is judged as it is now.",
    },
  },
  additionalProperties: false,
} as const;

export const orderCancelBodySchema = {
  type: "object",
  required: ["confirm"],
  properties: {
    confirm: { type: "boolean" },
    reason: { type: ["string", "null"], maxLength: 500 },
  },
  additionalProperties: false,
} as const;

export const orderWithdrawBodySchema = {
  type: "object",
  properties: {
    reason: { type: ["string", "null"], maxLength: 500 },
  },
  additionalProperties: false,
} as const;

export const invoiceResponseSchema = {
  type: "object",
  required: ["invoice"],
  properties: {
    invoice: {
      type: "object",
      required: ["invoiceNumber", "orderNumber", "issuedAt", "seller", "customer", "totals"],
      properties: {
        invoiceNumber: { type: "string" },
        orderNumber: { type: "string" },
        issuedAt: { type: "string", format: "date-time" },
        currency: { type: "string" },
        seller: {
          type: "object",
          properties: {
            legalName: { type: "string" },
            vatNumber: { type: ["string", "null"] },
            address: { type: ["string", "null"] },
            governingLaw: { type: ["string", "null"] },
          },
        },
        customer: {
          type: "object",
          properties: {
            name: { type: ["string", "null"] },
            email: { type: ["string", "null"] },
            /** Named where the document has no email to name (#68). */
            phone: { type: ["string", "null"] },
          },
        },
        lines: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              reference: { type: ["string", "null"] },
              unitPriceCents: { type: "integer" },
              netCents: { type: ["integer", "null"] },
              taxCents: { type: ["integer", "null"] },
              taxClassKey: { type: ["string", "null"] },
            },
          },
        },
        totals: {
          type: "object",
          properties: {
            subtotalCents: { type: "integer" },
            discountCents: { type: "integer" },
            shippingCents: { type: "integer" },
            totalCents: { type: "integer" },
            netCents: { type: "integer" },
            vatCents: { type: "integer" },
            // Derived from the frozen figures, so it can be fractional (two
            // components, or an exempt line, rarely give a whole percentage).
            vatRatePercent: { type: "number" },
          },
        },
        taxBreakdown: {
          type: "array",
          items: {
            type: "object",
            properties: {
              key: { type: "string" },
              label: { type: "string" },
              percent: { type: "number" },
              amountMinor: { type: "integer" },
            },
          },
        },
        jurisdictions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              countryCode: { type: ["string", "null"] },
              regionCode: { type: ["string", "null"] },
              zoneKey: { type: ["string", "null"] },
              components: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    key: { type: "string" },
                    percent: { type: "number" },
                    kind: { type: "string" },
                  },
                },
              },
            },
          },
        },
        reverseCharge: { type: "boolean" },
        taxNoteKey: { type: ["string", "null"] },
        taxNoteKeys: { type: "array", items: { type: "string" } },
        refundedCents: { type: "integer" },
        shipTo: shipToSchema,
      },
    },
  },
} as const;

export const orderWithdrawalResponseSchema = {
  type: "object",
  required: ["order", "withdrawal"],
  properties: {
    // The customer's shape: this is their own withdrawal (M50 T50.8).
    order: customerOrderSchema,
    withdrawal: {
      type: "object",
      required: ["deadline", "notes"],
      properties: {
        deadline: { type: "string", format: "date-time" },
        notes: { type: "array", items: { type: "string" } },
      },
    },
  },
} as const;

export const orderDocumentListResponseSchema = {
  type: "object",
  required: ["documents"],
  properties: {
    documents: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "kind", "documentNumber", "issuedAt", "grossMinor"],
        properties: {
          id: { type: "string" },
          kind: { type: "string", enum: ["INVOICE", "CREDIT_NOTE"] },
          documentNumber: { type: "string" },
          issuedAt: { type: "string", format: "date-time" },
          currency: { type: "string" },
          netMinor: { type: "integer" },
          taxMinor: { type: "integer" },
          grossMinor: { type: "integer" },
          reversesDocumentNumber: { type: ["string", "null"] },
          lines: {
            type: "array",
            items: {
              type: "object",
              properties: {
                title: { type: "string" },
                reference: { type: ["string", "null"] },
                quantity: { type: "integer" },
                unit: { type: "string" },
                netMinor: { type: "integer" },
                taxMinor: { type: "integer" },
                grossMinor: { type: "integer" },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    },
  },
} as const;

export const orderDocumentPdfParamsSchema = {
  type: "object",
  required: ["id", "documentId"],
  properties: { id: { type: "string" }, documentId: { type: "string" } },
  additionalProperties: false,
} as const;

/** The 202 body when the PDF is still rendering — the state the client retries on (T62.5 AC 7). */
export const orderDocumentRenderPendingSchema = {
  type: "object",
  required: ["render"],
  properties: {
    render: {
      type: "object",
      required: ["id", "status"],
      properties: {
        id: { type: "string" },
        status: { type: "string", enum: ["PENDING", "RUNNING", "FAILED"] },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
} as const;

export const orderLookupBodySchema = {
  type: "object",
  required: ["orderNumber", "email"],
  properties: {
    orderNumber: { type: "string", minLength: 1, maxLength: 40 },
    email: { type: "string", format: "email" },
  },
  additionalProperties: false,
} as const;

/** `POST /me/orders/attach`: the number of an order placed as a guest (#68). */
export const orderAttachBodySchema = {
  type: "object",
  required: ["orderNumber"],
  properties: { orderNumber: { type: "string", minLength: 1, maxLength: 40 } },
  additionalProperties: false,
} as const;

/** `POST /orders/lookup/phone`: the order number and the phone it was sent to. */
export const orderPhoneLookupBodySchema = {
  type: "object",
  required: ["orderNumber", "phone"],
  properties: {
    orderNumber: { type: "string", minLength: 1, maxLength: 40 },
    phone: {
      type: "string",
      minLength: 1,
      maxLength: 32,
      description:
        "The phone on the order's delivery address, in any form a person writes it: with its " +
        "country code, `00`, spaces or dashes, Persian or Arabic digits, or the national form " +
        "where the instance has a default calling code. An order with no delivery address has " +
        "no phone to prove.",
    },
  },
  additionalProperties: false,
} as const;

/**
 * Reopening a closed order (M50 T50.5a, #278 AC 5).
 *
 * The reason is REQUIRED at the schema, so a blank one is a 422 naming the
 * field rather than a row with an empty explanation. `minLength: 1` catches the
 * empty string; the service trims and refuses whitespace, because `"   "` is a
 * string of length three and a reason of length zero.
 */
export const orderReopenBodySchema = {
  type: "object",
  required: ["reason"],
  additionalProperties: false,
  properties: { reason: { type: "string", minLength: 1, maxLength: 1000 } },
} as const;

/**
 * What a reopen history can be sorted and bounded by.
 *
 * `createdAt` only, and that is the whole of it: a row has an actor, a reason
 * and two timestamps, and the two timestamps move together — a reopen is always
 * after the closure it reverses. Sorting by anything else here would be a
 * filter nobody asked for on a list that is short by construction.
 *
 * The date range is what earns the contract. "Which periods were reopened in
 * March" is the question an auditor arrives with, and until it exists the only
 * way to answer it is to page.
 */
export const orderReopenListContract = defineListContract({
  model: "OrderReopen",
  sortable: { createdAt: "createdAt" },
  // Oldest first: this is a sequence, not a queue. An order reopened three
  // times is read forwards.
  defaultSort: "createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const orderReopenListQuerySchema = {
  type: "object",
  properties: {
    ...orderReopenListContract.queryProperties,
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

/**
 * One order's reopen history, oldest first.
 *
 * Paginated like every other list here, although one order's history is small
 * and bounded in practice. The contract is the point: a client that learned the
 * shape from another endpoint does not have to learn a second one, and "it will
 * never be long" is a prediction about a table people can append to.
 */
export const orderReopenListResponseSchema = {
  type: "object",
  required: ["reopens", "total", "page", "pageSize"],
  properties: {
    reopens: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "actorId", "reason", "closedAt", "createdAt"],
        properties: {
          id: { type: "string" },
          actorId: { type: "string" },
          // Beside the id, never instead of it (#545). Resolved in one query
          // for the page rather than one per row, and an operator whose account
          // has gone renders as a tombstone rather than vanishing — the record
          // that a period was reopened must not thin out when somebody leaves.
          actor: actorSchema,
          reason: { type: "string" },
          /** The closure this row reversed, copied at reopen time. */
          closedAt: { type: "string" },
          createdAt: { type: "string" },
        },
      },
    },
    ...paginationMetaProperties,
  },
} as const;

/**
 * Releasing a coupon redemption (M50 T50.6, #284 AC 7).
 *
 * The reason is required and is kept in the audit entry, because the question
 * asked of a released redemption months later is "why does this campaign show
 * one fewer use than orders sold" — and a capability check cannot answer it.
 */
export const couponReleaseBodySchema = {
  type: "object",
  required: ["reason"],
  additionalProperties: false,
  properties: { reason: { type: "string", minLength: 1, maxLength: 1000 } },
} as const;

export const couponReleaseResponseSchema = {
  type: "object",
  required: ["order", "restoredCents"],
  properties: {
    order: orderSchema,
    /**
     * What the code was worth, in minor units — the money AC 2 asks to be
     * visible. Zero for a draft, whose codes were never a redemption.
     */
    restoredCents: { type: "integer" },
  },
} as const;

/** What a reorder put in the basket, and what it could not, each with the add's own refusal. */
export const reorderResponseSchema = {
  type: "object",
  required: ["cart", "added", "skipped"],
  properties: {
    cart: { $ref: "Cart#" },
    added: {
      type: "array",
      items: {
        type: "object",
        required: ["productId", "productUnitId", "quantity"],
        properties: {
          productId: { type: "string" },
          productUnitId: { type: ["string", "null"] },
          quantity: { type: "integer" },
        },
      },
    },
    skipped: {
      type: "array",
      items: {
        type: "object",
        required: ["productId", "productUnitId", "reasonKey"],
        properties: {
          productId: { type: ["string", "null"] },
          productUnitId: { type: ["string", "null"] },
          reasonKey: {
            type: "string",
            description:
              "The key `POST /cart/lines` refuses the line with, e.g. `cart.piece_no_longer_available`.",
          },
        },
      },
    },
  },
} as const;
