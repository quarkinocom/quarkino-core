/** Request/response schemas for wallet top-ups: products, the start, the receipt (M80 T80.5). */

import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { WALLET_AMOUNT_MAX } from "../../services/wallet/amount-ceiling.js";
import { namedSchema } from "../named-schema.js";

/** The largest amount one top-up moves, in minor units: the wallet's ceiling (M81 T81.10). */
const AMOUNT_MAX = WALLET_AMOUNT_MAX;
/** A store's receipt is a signed blob of a few kilobytes; more than this is not one. */
const RECEIPT_MAX_LENGTH = 16_384;

const productKey = {
  type: "string",
  minLength: 2,
  maxLength: 64,
  pattern: "^[a-z0-9][a-z0-9_.-]*$",
  examples: ["coins_100"],
} as const;

const providerKey = { type: "string", minLength: 1, maxLength: 64 } as const;
const methodKey = {
  type: "string",
  minLength: 1,
  maxLength: 64,
  description: "A payment method's key, from `GET /payments/methods`.",
} as const;
const title = { type: "string", minLength: 1, maxLength: 200 } as const;
const description = { type: "string", minLength: 1, maxLength: 2000 } as const;
const currencyCode = {
  type: "string",
  minLength: 3,
  maxLength: 3,
  pattern: "^[A-Z]{3}$",
  examples: ["EUR"],
} as const;
const visibility = {
  type: "string",
  enum: ["listed", "unlisted"],
  description:
    "`unlisted`: absent from `GET /wallet/top-up-products`, and bought by its key like any " +
    "other. A sale an operator arranges, by a link that carries the key.",
} as const;
const providerProductId = { type: "string", minLength: 1, maxLength: 200 } as const;
const amount = { type: "integer", minimum: 1, maximum: AMOUNT_MAX } as const;
const sortOrder = { type: "integer", minimum: 0, maximum: 100_000 } as const;

// ── A customer's side ────────────────────────────────────────────────────────

export const walletTopUpBodySchema = {
  type: "object",
  description:
    "Exactly one of the two: a free amount, or the key of a top-up product. `methodKey` is the " +
    "payment method the buyer chose: with a product it buys the product by payment and not at " +
    "its store, and with an amount it replaces the instance's default provider.",
  // `amountMinor` keeps the bounds 1.0 published: a maximum added here would
  // refuse a request that release accepted. An amount past the ceiling is
  // refused where the deposit is opened (422 `wallet.amount_too_large`).
  properties: {
    amountMinor: { type: "integer", minimum: 1 },
    productKey,
    methodKey,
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

/**
 * The payment that was started for a deposit (M81 T81.9). The payments
 * module's `PaymentSession`, declared here as well because the wallet's models
 * do not import a module the wallet does not depend on.
 */
const topUpPaymentSchema = {
  type: "object",
  description:
    "The payment started for the deposit, where the instance takes the money itself. Absent " +
    "for a product bought at a store.",
  required: ["transactionId", "trackingCode", "status", "amountMinor", "currencyCode", "next"],
  properties: {
    transactionId: { type: "string" },
    trackingCode: { type: "string" },
    status: { type: "string" },
    amountMinor: {
      type: "integer",
      description: "What is being paid: a product's price, which is not its credit.",
    },
    currencyCode: { type: "string" },
    method: {
      type: "object",
      properties: { key: { type: "string" }, label: { type: "string" } },
    },
    next: {
      type: "object",
      description:
        "How the buyer finishes. `redirect`: send the browser to `redirectUrl`. " +
        "`client_secret`: confirm with the provider's own script. `offline`: pay as " +
        "`instructions` say and send the receipt (`POST /me/payments/{id}/receipt`). " +
        "`relay`: another party reports it.",
      required: ["kind"],
      properties: {
        kind: { type: "string", enum: ["redirect", "client_secret", "offline", "relay"] },
        redirectUrl: { type: "string" },
        clientSecret: { type: "string" },
        publishableKey: { type: "string" },
        instructions: { type: ["string", "null"] },
        reference: { type: "string" },
      },
    },
  },
} as const;

export const walletTopUpResponseSchema = {
  type: "object",
  required: ["deposit"],
  properties: {
    deposit: {
      type: "object",
      required: ["depositId", "status", "amountMinor", "currencyCode"],
      properties: {
        depositId: { type: "string" },
        status: { type: "string" },
        amountMinor: {
          type: "integer",
          description: "What the wallet will be credited, in the wallet's currency.",
        },
        currencyCode: { type: "string" },
        priceMinor: {
          type: "integer",
          description:
            "What a product costs, as this deposit recorded it. Absent for a free amount.",
        },
        priceCurrencyCode: { type: "string" },
        clientSecret: { type: "string" },
        publishableKey: { type: "string" },
        productKey: { type: "string" },
        providerKey: { type: "string" },
        providerProductId: {
          type: "string",
          description: "The store's id for the product: what the client asks the store to sell.",
        },
        payload: {
          type: "string",
          description:
            "Handed to the store with the purchase, and handed back inside the receipt. " +
            "It ties the receipt to this deposit.",
        },
      },
    },
    payment: topUpPaymentSchema,
  },
} as const;

export const walletDepositParamsSchema = {
  type: "object",
  required: ["id", "depositId"],
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1, maxLength: 64 },
    depositId: { type: "string", minLength: 1, maxLength: 64 },
  },
} as const;

export const walletTopUpConfirmBodySchema = {
  type: "object",
  required: ["receipt"],
  additionalProperties: false,
  properties: { receipt: { type: "string", minLength: 1, maxLength: RECEIPT_MAX_LENGTH } },
} as const;

export const walletTopUpConfirmResponseSchema = {
  type: "object",
  required: ["deposit"],
  properties: {
    deposit: {
      type: "object",
      required: ["depositId", "status", "amountMinor", "currencyCode"],
      properties: {
        depositId: { type: "string" },
        status: {
          type: "string",
          description:
            "`PAID`: the wallet was credited. `PENDING`: the store does not know the purchase " +
            "yet, or could not be asked; send the receipt again.",
        },
        amountMinor: { type: "integer" },
        currencyCode: { type: "string" },
        paidAt: { type: ["string", "null"], format: "date-time" },
        entryId: {
          type: ["string", "null"],
          description: "The ledger entry that credited the wallet. Null until it is paid.",
        },
      },
    },
  },
} as const;

export const walletTopUpProductsResponseSchema = {
  type: "object",
  required: ["mode", "products"],
  properties: {
    mode: { type: "string", enum: ["free_amount", "products", "both"] },
    products: {
      type: "array",
      items: {
        type: "object",
        required: ["key", "creditMinor", "priceMinor", "currencyCode", "providerKey"],
        properties: {
          key: { type: "string" },
          title: { type: "string", description: "In the language the request asked for." },
          description: { type: ["string", "null"] },
          creditMinor: { type: "integer", description: "What reaches the wallet." },
          currencyCode: {
            type: "string",
            description: "The currency of the credit: the wallet it can be bought into.",
          },
          priceMinor: { type: "integer", description: "What the buyer pays." },
          priceCurrencyCode: {
            type: "string",
            description: "The currency of the price, which need not be the credit's.",
          },
          sales: {
            type: "object",
            description:
              "The ways it can be bought right now. `receipt`: at a store, confirmed by its " +
              "receipt. `payment`: through a payment method, by sending `methodKey`.",
            required: ["payment"],
            properties: {
              receipt: {
                type: "object",
                required: ["providerKey", "providerProductId"],
                properties: {
                  providerKey: { type: "string" },
                  providerProductId: { type: "string" },
                },
              },
              payment: { type: "boolean" },
            },
          },
          providerKey: {
            type: "string",
            description:
              "The store of `sales.receipt`, or `none` where it is not sold at one. Kept for a " +
              "client written before `sales`.",
          },
          providerProductId: { type: "string" },
        },
      },
    },
  },
} as const;

// ── The panel ────────────────────────────────────────────────────────────────

/** What the product list can be sorted and bounded by (#544 T544.4). */
export const walletTopUpProductListContract = defineListContract({
  model: "WalletTopUpProduct",
  sortable: {
    key: "key",
    sortOrder: "sortOrder",
    priceMinor: "priceMinor",
    createdAt: "createdAt",
    updatedAt: "updatedAt",
  },
  defaultSort: ["sortOrder", "key"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "title"],
  flags: { enabled: "enabled" },
});

export const walletTopUpProductListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...walletTopUpProductListContract.queryProperties, ...paginationQueryProperties },
} as const;

export const walletTopUpProductKeyParamsSchema = {
  type: "object",
  required: ["key"],
  additionalProperties: false,
  properties: { key: productKey },
} as const;

export const createWalletTopUpProductBodySchema = {
  type: "object",
  // `title` is not asked for here, although every product has one: M80's
  // products had none (before M81; no release carried them), and a create
  // written against that shape still passes. A
  // product created without one is named by its key, as the upgrade named the
  // products it found.
  required: ["key", "creditMinor", "priceMinor", "currencyCode"],
  additionalProperties: false,
  properties: {
    key: productKey,
    title: { ...title, description: "Absent: the product's key." },
    description,
    creditMinor: amount,
    currencyCode,
    priceMinor: amount,
    priceCurrencyCode: {
      ...currencyCode,
      description: "Absent: the currency of the credit.",
    },
    // A store is the two together; one without the other is refused where
    // the product is checked (422 `wallet.top_up_store_incomplete`).
    providerKey,
    providerProductId,
    soldByPayment: { type: "boolean", default: false },
    visibility: { ...visibility, default: "listed" },
    sortOrder: { ...sortOrder, default: 0 },
    enabled: { type: "boolean", default: false },
  },
} as const;

export const patchWalletTopUpProductBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    title,
    description: { ...description, type: ["string", "null"] },
    creditMinor: amount,
    priceMinor: amount,
    priceCurrencyCode: currencyCode,
    // `null` takes the product out of its store. Both halves go together.
    providerKey: { ...providerKey, type: ["string", "null"] },
    providerProductId: { ...providerProductId, type: ["string", "null"] },
    soldByPayment: { type: "boolean" },
    visibility,
    sortOrder,
    enabled: { type: "boolean" },
  },
} as const;

const productProperties = {
  key: { type: "string" },
  title: { type: "string" },
  description: { type: ["string", "null"] },
  creditMinor: { type: "integer" },
  currencyCode: { type: "string" },
  priceMinor: { type: "integer" },
  priceCurrencyCode: { type: "string" },
  providerKey: {
    type: "string",
    description: "`none` where the product is not sold at a store.",
  },
  providerProductId: { type: "string" },
  soldByPayment: { type: "boolean" },
  visibility: { type: "string", enum: ["listed", "unlisted"] },
  sortOrder: { type: "integer" },
  enabled: { type: "boolean" },
  providerAvailable: {
    type: "boolean",
    description: "Whether a composed module declares the product's receipt provider.",
  },
  paymentAvailable: {
    type: "boolean",
    description: "Whether it is sold by payment and a composed module takes payments.",
  },
  createdAt: { type: "string", format: "date-time" },
  updatedAt: { type: "string", format: "date-time" },
} as const;

export const walletTopUpProductResponseSchema = namedSchema("WalletTopUpProduct", {
  type: "object",
  required: ["key", "creditMinor", "priceMinor", "currencyCode", "providerKey", "enabled"],
  properties: productProperties,
} as const);

export const walletTopUpProductListResponseSchema = {
  type: "object",
  required: ["products", "receiptProviders", "total", "page", "pageSize"],
  properties: {
    products: { type: "array", items: { type: "object", properties: productProperties } },
    // The composed receipt providers: bounded by the build, never paginated.
    receiptProviders: {
      type: "array",
      description:
        "The stores a product may name in `providerKey`: those a composed module declares. Empty " +
        "when there is none.",
      items: {
        type: "object",
        required: ["key", "label", "ready"],
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          ready: {
            type: "boolean",
            description:
              "Connected to its store. A product at a store that is not cannot be switched on.",
          },
        },
      },
    },
    ...paginationMetaProperties,
  },
} as const;
