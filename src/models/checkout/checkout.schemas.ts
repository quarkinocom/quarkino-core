import { addressExtrasBodyProperties } from "../common.schemas.js";
import { MONEY_AMOUNT_MAX } from "../../lib/money/amount-ceiling.js";

/** Request schema for POST /checkout. */

const addressSchema = {
  type: "object",
  required: ["address1", "zip", "countryCode"],
  // `city` may be left out when the address names its place; it is read from
  // the place. A place that resolves to no city leaves the address incomplete,
  // and the checkout answers `checkout.shipping_address_required`.
  anyOf: [
    { required: ["city"] },
    { required: ["divisionId"], properties: { divisionId: { type: "string", maxLength: 64 } } },
  ],
  properties: {
    firstName: { type: ["string", "null"], maxLength: 100 },
    lastName: { type: ["string", "null"], maxLength: 100 },
    company: { type: ["string", "null"], maxLength: 120 },
    address1: { type: "string", minLength: 1, maxLength: 200 },
    address2: { type: ["string", "null"], maxLength: 200 },
    city: { type: "string", minLength: 1, maxLength: 120 },
    province: { type: ["string", "null"], maxLength: 120 },
    zip: { type: "string", minLength: 1, maxLength: 32 },
    countryCode: { type: "string", minLength: 2, maxLength: 2 },
    phone: { type: ["string", "null"], maxLength: 32 },
    ...addressExtrasBodyProperties,
    // The place the address resolves to (M54 T54.5/T54.6), optional. A zone may
    // be written against it, and it is frozen onto the order beside the free
    // text. An id the tree does not have resolves to no place and the
    // destination matches exactly as it did before M54 — degraded, never
    // refused, because a stale id in a saved address must not stop a checkout.
    divisionId: { type: ["string", "null"], maxLength: 64 },
  },
  additionalProperties: false,
} as const;

export const orderIdParamsSchema = {
  type: "object",
  required: ["orderId"],
  properties: { orderId: { type: "string" } },
  additionalProperties: false,
} as const;

/**
 * Starting a payment, and the one thing the customer can say about it (#891).
 *
 * 🔴 `storeCard` belongs on the START and nowhere else. The gateway records the
 * customer's agreement to be charged off-session on the authorisation itself,
 * and the later renewal claims its exemption under that record — so a card
 * taken from a payment that did not carry it is a token that exists, looks
 * right on the account screen, and is refused on every renewal.
 *
 * The whole body is optional so an existing client that sends none keeps
 * working: this route took no body at all until now.
 */
export const startPaymentBodySchema = {
  // 🔴 `["object", "null"]` and not `"object"`. This route took NO body until
  // now, so every existing client posts none — and a plain `"object"` schema
  // makes an absent body a 400 `REQUEST_VALIDATION` with `fields._: "Must be of
  // type object."`. Adding an optional flag would have broken every caller that
  // never sends one, which is the opposite of additive.
  type: ["object", "null"],
  properties: {
    storeCard: { type: "boolean" },
    returnUrl: {
      type: "string",
      minLength: 1,
      maxLength: 2048,
      description:
        "The page the payer returns to after a redirect gateway, on an origin the organisation " +
        "allows (its storefront address, or one listed in `storefront_return_origins`); " +
        "`payment` and `status` are set on it. Another origin: 422 " +
        "`payments.return_url_not_allowed`, and no attempt is started. Absent: the storefront's " +
        "result page.",
    },
  },
  additionalProperties: false,
} as const;

export const paymentSessionResponseSchema = {
  type: "object",
  required: ["clientSecret", "publishableKey"],
  properties: {
    clientSecret: { type: "string" },
    publishableKey: { type: "string" },
    /**
     * Present only for a gateway that finishes on its own page (M62b T62.4).
     * Additive: the two required fields are unchanged and are empty strings for
     * a redirect provider, so a client written against the old shape still
     * parses this one.
     */
    redirectUrl: { type: "string" },
  },
} as const;

/**
 * The redirect-gateway return (M62b T62.4).
 *
 * Deliberately four words. The route is unauthenticated and reachable by
 * anyone holding an order id, so the body says what happened to THIS request
 * and nothing about which payments exist — an unknown authority, a forged one
 * and another customer's all render as `cancelled`.
 */
export const paymentReturnResponseSchema = {
  type: "object",
  required: ["status"],
  properties: {
    status: { type: "string", enum: ["confirmed", "cancelled", "failed"] },
  },
  additionalProperties: false,
} as const;

export const paymentReturnParamsSchema = {
  type: "object",
  required: ["providerKey"],
  properties: { providerKey: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;

/**
 * Whatever the gateway put on the URL. Unvalidated ON PURPOSE and passed to the
 * provider as opaque strings: every gateway names its parameters differently,
 * and nothing here is believed, so a schema over them would be a schema over
 * an attacker's choices.
 */
export const paymentReturnQuerySchema = {
  type: "object",
  // Empty, and it has to be present (#1131): with no `properties`, the
  // document generator reads the schema's own keywords as the parameter list
  // and publishes `type` and `additionalProperties` as query parameters.
  properties: {},
  additionalProperties: { type: "string" },
} as const;

export const checkoutBodySchema = {
  type: "object",
  // `shippingMethodId` is deliberately NOT required (M29 T29.15): a basket of
  // files has no courier to choose. Whether one is needed depends on the cart,
  // which only the server can see, so the requirement is enforced there — an
  // all-digital order omits it, and a basket with anything physical is refused
  // with `checkout.shipping_option_invalid` if it does the same.
  required: ["consentAccepted"],
  properties: {
    shippingMethodId: { type: "string", minLength: 1 },
    /**
     * Which of the method's offers, by the offer's own `methodKey` (F-140).
     * Needed when a carrier turns the method into several services: they share
     * its id, and each has its own price.
     */
    shippingMethodKey: { type: "string", minLength: 1, maxLength: 200 },
    /** The delivery window, from the offer's `window`, for a method that books one. */
    deliverySlotId: { type: "string", minLength: 1, maxLength: 64 },
    deliveryDate: { type: "string", format: "date" },
    /** The answers to the form the offer names (`formSlug`), by the field's key. */
    deliveryFormAnswers: { type: "object", additionalProperties: true },
    address: addressSchema,
    /**
     * The country the customer is billed in, ISO 3166-1 alpha-2 (#1324): the
     * evidence a download or a service is taxed on. A basket that ships
     * nothing and sends no `address` must send it.
     */
    billingCountry: { type: "string", minLength: 2, maxLength: 2, pattern: "^[A-Za-z]{2}$" },
    email: {
      type: "string",
      format: "email",
      description:
        "The order's email. A guest's, required unless `checkout_guest_contact` says otherwise. " +
        "A signed-in buyer whose account has no email may send one, kept on this order only and " +
        "never written to the account; without one the order uses the account's confirmed phone, " +
        "and an account with neither is 422 `checkout.account_email_required`. Ignored for an " +
        "account that has an email: the order uses the account's.",
    },
    phone: {
      type: "string",
      minLength: 1,
      maxLength: 32,
      description:
        "A guest's phone, where the setting `checkout_guest_contact` is `phone` (required) or " +
        "`either` (this or `email`); kept in E.164, a national form completed with the shop's " +
        "calling code. Ignored for `email`, the default, and for a signed-in buyer.",
    },
    deliveryRequest: { type: "string", maxLength: 1000 },
    consentAccepted: { type: "boolean" },
    /**
     * The total the customer saw, in minor units. Sent back so a rule that
     * changed between the cart read and this request is caught and
     * re-confirmed rather than silently charged (M29 T29.14 AC7).
     */
    expectedTotalMinor: { type: "integer", minimum: 0 },
    /** Pay with store credit (M29 T29.17c); ignored when the feature is off. */
    useWallet: { type: "boolean" },
    /** A specific wallet to pay from; defaults to the customer's default wallet. */
    walletId: { type: "string", minLength: 1 },
  },
  additionalProperties: false,
} as const;

const { consentAccepted: _consent, ...previewProperties } = checkoutBodySchema.properties;

/**
 * `POST /checkout/preview`'s body: the checkout's own, without
 * `consentAccepted`, as nothing is agreed to. `expectedTotalMinor` is accepted
 * and not compared: the preview is where that figure comes from.
 */
export const checkoutPreviewBodySchema = {
  type: "object",
  // The checkout's ids and figure, bounded here: the preview is new, so a
  // bound refuses nothing anyone sent before. The figure's bound is the money
  // ceiling every amount has, which no total can pass.
  properties: {
    ...previewProperties,
    shippingMethodId: { type: "string", minLength: 1, maxLength: 64 },
    walletId: { type: "string", minLength: 1, maxLength: 64 },
    expectedTotalMinor: { type: "integer", minimum: 0, maximum: MONEY_AMOUNT_MAX },
  },
  additionalProperties: false,
} as const;

const minor = { type: "integer" } as const;

/** What a checkout of the basket would charge, and what the wallet would cover. */
export const checkoutPreviewResponseSchema = {
  type: "object",
  required: ["currencyCode", "money", "wallet", "payableMinor", "expectedTotalMinor"],
  additionalProperties: false,
  properties: {
    currencyCode: { type: "string" },
    money: {
      type: "object",
      required: [
        "subtotalMinor",
        "giftPackagingMinor",
        "discountMinor",
        "shippingMinor",
        "taxMinor",
        "totalMinor",
      ],
      additionalProperties: false,
      description:
        "The order's money, as the order would record it. The gift packaging is a line of the order, so its price is inside `subtotalMinor`; `giftPackagingMinor` says how much of it (0 for none).",
      properties: {
        subtotalMinor: minor,
        giftPackagingMinor: minor,
        discountMinor: minor,
        shippingMinor: minor,
        taxMinor: minor,
        totalMinor: minor,
      },
    },
    wallet: {
      type: ["object", "null"],
      required: ["appliedMinor", "shortfallMinor"],
      additionalProperties: false,
      description:
        "With `useWallet`, the store credit the order would apply and what the balance lacks to pay all of it (0 when it covers the order). Null without `useWallet`, for a guest, with the wallet feature off or not allowed at checkout, or with no wallet in the order's currency.",
      properties: { appliedMinor: minor, shortfallMinor: minor },
    },
    payableMinor: {
      type: "integer",
      description:
        "What is left to pay by another method: `money.totalMinor` less the wallet's part.",
    },
    expectedTotalMinor: {
      type: "integer",
      description: "The total to send as `expectedTotalMinor` with `POST /checkout/`.",
    },
  },
} as const;
