/** JSON schemas for reading a wallet's deposits: a person's purchase history, and the staff's list (M81 T81.10). */
import { cursorPageSchema, cursorQueryProperties } from "../../utils/cursor.js";
import { actorSchema } from "../common.schemas.js";
import { WALLET_DEPOSIT_STATUSES } from "../../services/wallet/wallet-deposit-history.service.js";
import { namedSchema } from "../named-schema.js";

const INSTANT = { type: "string", format: "date-time" } as const;

const status = {
  type: "string",
  enum: [...WALLET_DEPOSIT_STATUSES],
  description:
    "`PENDING`: opened, and not paid yet. `PAID`: credited, once. `FAILED`: the payment failed, " +
    "an operator refused its receipt, or the store had refunded the purchase. `CANCELLED`: the " +
    "payer gave it up, or no payment could be started for it. `SUPERSEDED`: its receipt was " +
    "credited on another deposit of the same person. `REVERSED`: credited, and taken back " +
    "because the purchase was refunded.",
} as const;

const depositProperties = {
  depositId: { type: "string" },
  walletId: { type: "string" },
  status,
  amountMinor: { type: "integer", description: "What is credited, in `currencyCode`." },
  currencyCode: { type: "string", description: "The wallet's currency." },
  priceMinor: {
    type: "integer",
    description:
      "What is paid, in `priceCurrencyCode`: a product's price as it was when the deposit was " +
      "opened, or the amount itself for a free amount.",
  },
  priceCurrencyCode: { type: "string" },
  product: {
    type: ["object", "null"],
    required: ["key", "title"],
    additionalProperties: false,
    description:
      "The product that was bought, by the key and the title it had when the deposit was opened; " +
      "a product renamed since is still named as it was. `null` for a free amount.",
    properties: { key: { type: "string" }, title: { type: ["string", "null"] } },
  },
  paidBy: {
    type: ["object", "null"],
    required: ["kind"],
    additionalProperties: false,
    description:
      "How it is paid for. `store`: bought at a store, named by its receipt provider " +
      "(`providerKey`). `method`: through a payment method the instance takes, by its `key` and " +
      "the `label` the payer chose it by (`null` where no module that takes payments is " +
      "composed). `null`: no payment was started for it.",
    properties: {
      kind: { type: "string", enum: ["store", "method"] },
      providerKey: { type: "string" },
      key: { type: "string" },
      label: { type: ["string", "null"] },
    },
  },
  payment: {
    type: ["object", "null"],
    required: ["trackingCode", "status"],
    additionalProperties: false,
    description:
      "The latest payment for it, where the instance took one: the code a payer quotes, and the " +
      "payment's own status, which says more than the deposit's (`CLAIMED` is a receipt waiting " +
      "to be read). `null` for a store's purchase.",
    properties: {
      trackingCode: { type: ["string", "null"] },
      status: { type: "string" },
    },
  },
  rejectReason: {
    type: ["string", "null"],
    description: "What the payer was told when an operator refused the payment.",
  },
  entryId: {
    type: ["string", "null"],
    description: "The ledger entry that credited it, once it is paid.",
  },
  createdAt: INSTANT,
  paidAt: { type: ["string", "null"], format: "date-time" },
} as const;

const DEPOSIT_REQUIRED = [
  "depositId",
  "walletId",
  "status",
  "amountMinor",
  "currencyCode",
  "priceMinor",
  "priceCurrencyCode",
  "product",
  "paidBy",
  "payment",
  "rejectReason",
  "entryId",
  "createdAt",
  "paidAt",
] as const;

const depositSchema = namedSchema("WalletDeposit", {
  type: "object",
  required: [...DEPOSIT_REQUIRED],
  additionalProperties: false,
  properties: depositProperties,
} as const);

const staffDepositSchema = namedSchema("AdminWalletDeposit", {
  type: "object",
  required: [...DEPOSIT_REQUIRED, "userId", "reversedMinor", "refundReportedAt"],
  additionalProperties: false,
  properties: {
    ...depositProperties,
    userId: { type: ["string", "null"], description: "Whose wallet it is." },
    // Who that is, as every back-office list names a person (#545).
    user: actorSchema,
    reversedMinor: {
      type: "integer",
      description:
        "How much of `amountMinor` has been taken back because its payment was refunded. Above 0 " +
        "on a `PAID` deposit: refunded in part.",
    },
    refundReportedAt: {
      type: ["string", "null"],
      format: "date-time",
      description:
        "When the refund of the whole payment was acted on, on a `REVERSED` deposit too, whose " +
        "credit was taken back whole. Set on a deposit still `PAID`: the " +
        "credit was already spent, so nothing was taken back and the wallet was frozen; what is " +
        "owed is `amountMinor` less `reversedMinor`.",
    },
  },
} as const);

// ── A person's own ───────────────────────────────────────────────────────────

export const walletDepositListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...cursorQueryProperties,
    status: { ...status, description: "Only deposits in this status." },
  },
} as const;

/**
 * A page of deposits: `items`, `nextCursor`, `limit` (T80.7's convention).
 * Spread into a literal so the rules that index response schemas by reading
 * this file find it by name; `cursor-convention.test.ts` holds its shape.
 */
export const walletDepositListResponseSchema = {
  ...cursorPageSchema(depositSchema),
} as const;

export const walletDepositResponseSchema = {
  type: "object",
  required: ["deposit"],
  additionalProperties: false,
  properties: { deposit: depositSchema },
} as const;

// ── The staff's ──────────────────────────────────────────────────────────────

/** What narrows the staff's deposits: the list's filters, and its count's. */
const depositFilterProperties = {
  status: { ...status, description: "Only deposits in this status." },
  userId: {
    type: "string",
    minLength: 1,
    maxLength: 64,
    description: "Only deposits into the wallets of this person.",
  },
  productKey: {
    type: "string",
    minLength: 1,
    maxLength: 64,
    description: "Only deposits that bought this product, by the key it had then.",
  },
  method: {
    type: "string",
    minLength: 1,
    maxLength: 64,
    description:
      "Only deposits paid through this payment method, by its key (the provider's key where " +
      "the payer chose no method). A deposit opened before 2.0.0 recorded none and is not " +
      "matched.",
  },
  from: {
    ...INSTANT,
    description: "Deposits opened at or after this instant (ISO 8601, with its offset).",
  },
  to: {
    ...INSTANT,
    description: "Deposits opened before this instant (ISO 8601, with its offset).",
  },
} as const;

export const adminWalletDepositListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...cursorQueryProperties, ...depositFilterProperties },
} as const;

export const adminWalletDepositCountQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: depositFilterProperties,
} as const;

export const adminWalletDepositCountResponseSchema = {
  type: "object",
  required: ["count"],
  additionalProperties: false,
  properties: {
    count: { type: "integer", description: "How many deposits the filters match, on every page." },
  },
} as const;

export const adminWalletDepositListResponseSchema = {
  ...cursorPageSchema(staffDepositSchema),
} as const;

export const adminWalletDepositResponseSchema = {
  type: "object",
  required: ["deposit"],
  additionalProperties: false,
  properties: { deposit: staffDepositSchema },
} as const;

export const adminWalletDepositParamsSchema = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;
