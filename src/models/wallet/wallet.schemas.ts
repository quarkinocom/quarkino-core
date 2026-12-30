/** JSON schemas for the customer + admin wallet API (M29 T29.17). */
import {
  actorSchema,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { cursorPageSchema, cursorQueryProperties } from "../../utils/cursor.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** What the wallets list can be sorted and bounded by (#544 T544.4). */
export const walletListContract = defineListContract({
  model: "Wallet",
  sortable: { isDefault: "isDefault", createdAt: "createdAt" },
  defaultSort: ["-isDefault", "createdAt"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const walletListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...walletListContract.queryProperties, ...paginationQueryProperties },
} as const;

/** What the wallet ledger list can be sorted and bounded by (#544 T544.4). */
export const walletEntryListContract = defineListContract({
  model: "WalletLedgerEntry",
  sortable: { createdAt: "createdAt" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

const walletSummarySchema = {
  type: "object",
  required: ["id", "code", "title", "currencyCode", "availableMinor"],
  properties: {
    id: { type: "string" },
    code: { type: "string" },
    title: { type: "string" },
    purpose: { type: ["string", "null"] },
    currencyCode: { type: "string" },
    isDefault: { type: "boolean" },
    status: { type: "string" },
    /** The materialised counter. Compare with `settledMinor` — see `drifted`. */
    balanceMinor: { type: "integer" },
    /** Σ credits − Σ debits, recomputed from the ledger on every read. */
    settledMinor: { type: "integer" },
    heldMinor: { type: "integer" },
    availableMinor: { type: "integer" },
    /**
     * True when the counter and the ledger disagree (#943). Both operands are
     * already on this object, so the comparison is published rather than left
     * for each client to make — and left for some of them to forget.
     */
    drifted: { type: "boolean" },
    /** `balanceMinor − settledMinor`; 0 when `drifted` is false. */
    driftMinor: { type: "integer" },
  },
} as const;

/** A wallet as an operator reads it: the `Wallet` component (#20). */
export const walletComponentSchema = {
  $id: "Wallet",
  ...walletSummarySchema,
  properties: {
    ...walletSummarySchema.properties,
    // #222: whose it is, on the list of wallets.
    userId: { type: ["string", "null"], description: "Whose it is. On the list of wallets only." },
    user: actorSchema,
    freeze: {
      type: ["object", "null"],
      additionalProperties: false,
      required: ["at", "reason", "by", "depositId"],
      description:
        "Why it is frozen; null when it is not, and on a wallet frozen before this was kept. " +
        "`by` is the operator, null for the system, which freezes on the refund of the top-up in " +
        "`depositId` when its credit was already spent.",
      properties: {
        at: { type: "string", format: "date-time" },
        reason: { type: ["string", "null"] },
        by: actorSchema,
        depositId: { type: ["string", "null"] },
      },
    },
  },
} as const;

/** A wallet, by reference to the `Wallet` component. */
const walletRef = { $ref: "Wallet#" } as const;

const walletEntrySchema = {
  type: "object",
  required: ["id", "direction", "amountMinor", "kind", "createdAt"],
  properties: {
    id: { type: "string" },
    // The number a person quotes for the entry.
    code: { type: ["integer", "null"] },
    direction: { type: "string" },
    amountMinor: { type: "integer" },
    kind: { type: "string" },
    reason: { type: ["string", "null"] },
    orderId: { type: ["string", "null"] },
    // The record the entry is about, as the module that wrote it names it.
    referenceType: { type: ["string", "null"] },
    referenceId: { type: ["string", "null"] },
    // The wallet's settled balance once this entry was written.
    balanceAfterMinor: { type: ["integer", "null"] },
    createdAt: { type: "string", format: "date-time" },
  },
} as const;

export const walletListResponseSchema = {
  type: "object",
  required: ["wallets", "total", "page", "pageSize"],
  properties: {
    wallets: { type: "array", items: walletRef },
    ...paginationMetaProperties,
  },
} as const;

/** A wallet in the staff's list, with whose it is (#222). */
export const staffWalletListResponseSchema = {
  type: "object",
  required: ["wallets", "total", "page", "pageSize"],
  properties: {
    wallets: {
      type: "array",
      items: walletRef,
    },
    ...paginationMetaProperties,
  },
} as const;

export const walletDetailResponseSchema = {
  type: "object",
  required: ["wallet", "entries", "total", "page", "pageSize"],
  properties: {
    wallet: walletRef,
    // The ledger is the paginated part; `wallet` is the parent summary and is
    // returned whole on every page.
    entries: { type: "array", items: walletEntrySchema },
    ...paginationMetaProperties,
  },
} as const;

export const walletIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

export const walletHistoryQuerySchema = {
  type: "object",
  properties: {
    ...walletEntryListContract.queryProperties,
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

export const adminUserWalletsQuerySchema = {
  type: "object",
  properties: {
    ...walletListContract.queryProperties,
    userId: {
      type: "string",
      minLength: 1,
      description:
        "Only this person's wallets. Left out, every wallet of the instance, for an operator who speaks for it.",
    },
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

export const adminWalletCreateBodySchema = {
  type: "object",
  required: ["ownerUserId", "currencyCode", "title"],
  properties: {
    ownerUserId: { type: "string", minLength: 1 },
    currencyCode: { type: "string", minLength: 3, maxLength: 3 },
    title: { type: "string", minLength: 1, maxLength: 120 },
    code: { type: "string", minLength: 1, maxLength: 64 },
    purpose: { type: ["string", "null"], maxLength: 200 },
    isDefault: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

export const adminWalletStatusBodySchema = {
  type: "object",
  required: ["status"],
  properties: {
    status: { type: "string", enum: ["ACTIVE", "FROZEN"] },
    // Why, for colleagues: the customer is not shown it.
    reason: { type: "string", maxLength: 500 },
  },
  additionalProperties: false,
} as const;

export const walletBackfillResponseSchema = {
  type: "object",
  required: ["usersProcessed"],
  properties: { usersProcessed: { type: "integer" } },
} as const;

export const walletSingleResponseSchema = {
  type: "object",
  required: ["wallet"],
  properties: { wallet: walletRef },
} as const;

export const walletAdjustBodySchema = {
  type: "object",
  required: ["direction", "amountMinor", "reason"],
  properties: {
    direction: { type: "string", enum: ["CREDIT", "DEBIT"] },
    amountMinor: { type: "integer", minimum: 1 },
    reason: { type: "string", minLength: 1, maxLength: 500 },
    // Optional caller-supplied idempotency key for a safely retryable adjust.
    idempotencyKey: { type: "string", minLength: 1, maxLength: 200 },
  },
  additionalProperties: false,
} as const;

// --- transfers / conversions (T29.17e) --------------------------------------

export const walletTransferBodySchema = {
  type: "object",
  required: ["toWalletId", "amountMinor"],
  properties: {
    toWalletId: { type: "string", minLength: 1 },
    amountMinor: { type: "integer", minimum: 1 },
  },
  additionalProperties: false,
} as const;

const transferWalletSchema = {
  type: "object",
  required: ["id", "currencyCode", "availableMinor"],
  properties: {
    id: { type: "string" },
    code: { type: "string" },
    currencyCode: { type: "string" },
    balanceMinor: { type: "integer" },
    availableMinor: { type: "integer" },
  },
} as const;

export const walletTransferResponseSchema = {
  type: "object",
  required: ["from", "to"],
  properties: {
    from: transferWalletSchema,
    to: transferWalletSchema,
    conversion: {
      type: ["object", "null"],
      properties: {
        rate: { type: "string" },
        feeMinor: { type: "integer" },
        debitedMinor: { type: "integer" },
        creditedMinor: { type: "integer" },
        rateUsedAt: { type: "string", format: "date-time" },
      },
    },
  },
} as const;

/* ── The statement: entries by cursor, one entry, totals (M80 T80.4) ───────── */

const INSTANT = { type: "string", format: "date-time" } as const;

const statementRangeProperties = {
  from: {
    ...INSTANT,
    description:
      "Entries written at or after this instant (ISO 8601, with its offset). A range is of " +
      "instants: a client that thinks in a local calendar sends the instants its day begins and ends at.",
  },
  to: {
    ...INSTANT,
    description: "Entries written before this instant (ISO 8601, with its offset).",
  },
} as const;

export const walletEntriesQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...cursorQueryProperties,
    kind: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description:
        "Only entries of this kind, as an entry answers it (`ORDER_PAYMENT`). A kind no enabled " +
        "module declares is refused, not answered with an empty list.",
    },
    ...statementRangeProperties,
  },
} as const;

export const walletStatementSummaryQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...statementRangeProperties },
} as const;

export const walletEntryParamsSchema = {
  type: "object",
  required: ["id", "entryId"],
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1, maxLength: 64 },
    entryId: { type: "string", minLength: 1, maxLength: 64 },
  },
} as const;

const statementEntrySchema = namedSchema("WalletEntry", {
  type: "object",
  required: [
    "id",
    "code",
    "kind",
    "direction",
    "amountMinor",
    "balanceAfterMinor",
    "currencyCode",
    "createdAt",
    "reference",
    "reason",
  ],
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    code: { type: ["integer", "null"], description: "The number a person quotes for the entry." },
    kind: { type: "string" },
    direction: { type: "string", enum: ["CREDIT", "DEBIT"] },
    amountMinor: { type: "integer", description: "Always positive; `direction` carries the sign." },
    balanceAfterMinor: {
      type: ["integer", "null"],
      description: "The wallet's settled balance once this entry was written.",
    },
    currencyCode: { type: "string" },
    createdAt: INSTANT,
    reference: {
      type: ["object", "null"],
      required: ["type", "id"],
      additionalProperties: false,
      description: "The record the entry is about, as the module that wrote it names it.",
      properties: {
        type: { type: "string" },
        id: { type: "string" },
        label: {
          type: "string",
          description:
            "How a person names the record, where the entry's kind can say: an order's number for an order's payment, refund or cashback. Absent otherwise, and for a record that no longer exists.",
        },
      },
    },
    reason: { type: ["string", "null"] },
  },
} as const);

/**
 * A page of the statement: `items`, `nextCursor`, `limit` (T80.7's convention).
 * Spread into a literal so the rules that index response schemas by reading
 * this file find it by name; `cursor-convention.test.ts` holds its shape.
 */
export const walletEntriesResponseSchema = {
  ...cursorPageSchema(statementEntrySchema),
} as const;

export const walletEntryResponseSchema = {
  type: "object",
  required: ["entry"],
  additionalProperties: false,
  properties: { entry: statementEntrySchema },
} as const;

export const walletStatementSummaryResponseSchema = {
  type: "object",
  required: ["walletId", "currencyCode", "from", "to", "openingMinor", "closingMinor", "kinds"],
  additionalProperties: false,
  properties: {
    walletId: { type: "string" },
    currencyCode: { type: "string" },
    from: { type: ["string", "null"], format: "date-time" },
    to: { type: ["string", "null"], format: "date-time" },
    openingMinor: {
      type: "integer",
      description: "The settled balance before the first entry of the range; 0 with no `from`.",
    },
    closingMinor: { type: "integer", description: "The settled balance after its last." },
    kinds: {
      type: "array",
      items: {
        type: "object",
        required: ["kind", "direction", "count", "totalMinor"],
        additionalProperties: false,
        properties: {
          kind: { type: "string" },
          direction: { type: "string", enum: ["CREDIT", "DEBIT"] },
          count: { type: "integer" },
          totalMinor: { type: "integer" },
        },
      },
    },
  },
} as const;
