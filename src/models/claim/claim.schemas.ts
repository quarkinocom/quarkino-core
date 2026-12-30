import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/**
 * Request and response shapes for returns (M40 T40.1c, T40.1d).
 *
 * Every string carries a `maxLength` and every number a range. That is not
 * decoration: `docs/endpoints/input-bounds-baseline.json` is a debt list of
 * endpoints with unbounded inputs, and an endpoint added without bounds joins
 * it. Bounding at the schema is also what keeps a 500-character free-text field
 * from being a way to store a megabyte.
 */

const claimItemSchema = namedSchema("ClaimItem", {
  type: "object",
  required: ["id", "orderLineId", "title", "requestedQty", "acceptedQty", "outcome"],
  properties: {
    id: { type: "string" },
    orderLineId: { type: "string" },
    title: { type: "string" },
    reference: { type: ["string", "null"] },
    requestedQty: { type: "integer" },
    acceptedQty: { type: "integer" },
    outcome: { type: "string", enum: ["PENDING", "ACCEPTED", "REJECTED"] },
    /** What the CUSTOMER said. */
    claimedReason: { type: ["string", "null"] },
    /** What the INSPECTOR found — a different statement, kept separate. */
    inspectedReason: { type: ["string", "null"] },
    /** Why a rejection went that way. */
    rejectedReason: { type: ["string", "null"] },
    damaged: { type: "boolean" },
    condition: { type: ["string", "null"] },
    lineGrossMinor: { type: "integer" },
    decidedAt: { type: ["string", "null"], format: "date-time" },
  },
  additionalProperties: false,
} as const);

export const claimSchema = namedSchema("Claim", {
  type: "object",
  required: ["id", "claimNumber", "orderId", "reasonKey", "stateKey", "raisedAt", "items"],
  properties: {
    id: { type: "string" },
    claimNumber: { type: "string" },
    orderId: { type: "string" },
    orderNumber: { type: "string" },
    reasonKey: { type: "string" },
    reasonName: { type: "string" },
    stateKey: { type: "string" },
    /** The state's own i18n key, so a storefront can localise it. */
    stateNameKey: { type: ["string", "null"] },
    stateName: { type: "string" },
    note: { type: ["string", "null"] },
    deadlineAt: { type: ["string", "null"], format: "date-time" },
    raisedAt: { type: "string", format: "date-time" },
    receivedAt: { type: ["string", "null"], format: "date-time" },
    resolvedAt: { type: ["string", "null"], format: "date-time" },
    refundedMinor: { type: "integer" },
    /** The order's currency, which every amount of the claim is in (#130). */
    currency: { type: "string" },
    /** The customer's account id; null for a guest's claim (#130). */
    customerUserId: { type: ["string", "null"] },
    /**
     * The evidence the customer cited when they raised it (#1022).
     *
     * Ids only. The assets are PRIVATE — a damage photograph is of somebody's
     * purchase and usually of their home — so there is no public URL to put
     * here, and the inspector's screen fetches each through the access-checked
     * endpoint. Empty for every claim raised before the evidence was stored,
     * which is what was true of them.
     */
    evidenceAssetIds: { type: "array", items: { type: "string" } },
    items: { type: "array", items: claimItemSchema },
  },
  additionalProperties: false,
} as const);

/** What the evidence upload answers: the id to cite, and nothing locating it. */
export const claimEvidenceResponseSchema = {
  type: "object",
  required: ["assetId"],
  properties: {
    assetId: { type: "string" },
    mimeType: { type: "string" },
    originalName: { type: "string" },
  },
  additionalProperties: false,
} as const;

export const claimResponseSchema = {
  type: "object",
  required: ["claim"],
  properties: { claim: claimSchema },
} as const;

/**
 * A claim as an operator reads it (#349): the shared shape and who it is for.
 * The customer's own reads keep `claimSchema`.
 */
const adminClaimSchema = namedSchema("AdminClaim", {
  ...claimSchema,
  required: [...claimSchema.required, "customer"],
  properties: {
    ...claimSchema.properties,
    customer: namedSchema("ClaimCustomer", {
      type: "object",
      required: ["name", "email", "phone"],
      description:
        "Who the return is for: the name on the order's address, and the order's email address " +
        "and number when the claim was raised, one of which is always there. For an order with " +
        "no address `name` is the account's own, which an operator of one organisation reads " +
        "only for that organisation's people; null where there is none to show.",
      properties: {
        name: { type: ["string", "null"] },
        email: { type: ["string", "null"] },
        phone: { type: ["string", "null"] },
      },
      additionalProperties: false,
    }),
  },
} as const);

export const adminClaimResponseSchema = {
  type: "object",
  required: ["claim"],
  properties: { claim: adminClaimSchema },
} as const;

const refundIfAcceptedProperties = {
  itemsMinor: { type: "integer", description: "The pieces' part of `totalMinor`." },
  shippingMinor: {
    type: "integer",
    description: "The delivery fee inside `totalMinor`, where the reason gives it back.",
  },
  totalMinor: { type: "integer" },
  cardMinor: { type: "integer", description: "The payment's share of `totalMinor`." },
  walletMinor: {
    type: "integer",
    description: "The store credit's share; 0 where the shop does not give store credit back.",
  },
} as const;

/**
 * One claim on the operator's page (#172): the shared shape, and what it would
 * give back. Its own schema, so the customer's read and the queue keep theirs.
 */
export const adminClaimDetailResponseSchema = {
  type: "object",
  required: ["claim"],
  properties: {
    claim: {
      ...adminClaimSchema,
      required: [...adminClaimSchema.required, "refundIfAccepted"],
      properties: {
        ...adminClaimSchema.properties,
        refundIfAccepted: {
          description:
            "What the claim gives back if it is accepted as it stands, in minor units of " +
            "`currency`: an undecided item counts with its requested quantity, an accepted one " +
            "with its accepted quantity, a rejected one with nothing. It is the split a " +
            "finalisation uses, before the limit of what is left to refund on the order. Null " +
            "once the claim is over: read `refundedMinor`.",
          anyOf: [
            {
              type: "object",
              required: Object.keys(refundIfAcceptedProperties),
              properties: refundIfAcceptedProperties,
              additionalProperties: false,
            },
            { type: "null" },
          ],
        },
      },
    },
  },
} as const;

export const claimListResponseSchema = {
  type: "object",
  required: ["claims"],
  properties: { claims: { type: "array", items: claimSchema } },
} as const;

export const claimQueueResponseSchema = {
  type: "object",
  required: ["claims", "total", "page", "pageSize"],
  properties: {
    claims: { type: "array", items: adminClaimSchema },
    // The queue is a real list view — an operator pages through it — so it
    // carries the standard page metadata rather than a bare total (#531 AC9).
    ...paginationMetaProperties,
  },
} as const;

export const claimReasonListResponseSchema = {
  type: "object",
  required: ["reasons"],
  properties: {
    reasons: {
      type: "array",
      items: {
        type: "object",
        required: ["key", "name", "requiresEvidence"],
        properties: {
          key: { type: "string" },
          name: { type: "string" },
          nameKey: { type: ["string", "null"] },
          /** Null means the reason has no deadline at all. */
          deadlineDays: { type: ["integer", "null"] },
          requiresEvidence: { type: "boolean" },
        },
        additionalProperties: false,
      },
    },
  },
} as const;

export const raiseClaimBodySchema = {
  type: "object",
  required: ["reasonKey", "items"],
  properties: {
    reasonKey: { type: "string", minLength: 1, maxLength: 60 },
    items: {
      type: "array",
      minItems: 1,
      // A return of more than fifty distinct lines is a data-entry accident
      // rather than a return, and an unbounded array is a way to make one
      // request do unbounded work.
      maxItems: 50,
      items: {
        type: "object",
        required: ["orderLineId", "quantity"],
        properties: {
          orderLineId: { type: "string", minLength: 1, maxLength: 40 },
          quantity: { type: "integer", minimum: 1, maximum: 10000 },
          reason: { type: ["string", "null"], maxLength: 500 },
        },
        additionalProperties: false,
      },
    },
    note: { type: ["string", "null"], maxLength: 2000 },
    evidenceAssetIds: {
      type: "array",
      maxItems: 10,
      items: { type: "string", minLength: 1, maxLength: 40 },
    },
  },
  additionalProperties: false,
} as const;

/** A claim an operator opens: the customer's body, with the order and no evidence (D6 of #1470). */
export const raiseClaimAtDeskBodySchema = {
  type: "object",
  required: ["orderId", "reasonKey", "items"],
  properties: {
    orderId: { type: "string", minLength: 1, maxLength: 40 },
    reasonKey: raiseClaimBodySchema.properties.reasonKey,
    items: raiseClaimBodySchema.properties.items,
    note: raiseClaimBodySchema.properties.note,
  },
  additionalProperties: false,
} as const;

const adminClaimReasonSchema = {
  type: "object",
  required: [
    "id",
    "key",
    "name",
    "nameKey",
    "deadlineDays",
    "requiresEvidence",
    "restocks",
    "isActive",
    "isSystem",
    "sortOrder",
  ],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    /** The message a shipped name is translated by; null once an operator named it. */
    nameKey: { type: ["string", "null"] },
    /** Days from delivery; null is no deadline at all. */
    deadlineDays: { type: ["integer", "null"] },
    requiresEvidence: { type: "boolean" },
    /** An accepted piece goes back on sale. */
    restocks: { type: "boolean" },
    /** The original shipping is refunded too. */
    /** False hides it from the customer's picker; the claims that name it stand. */
    isActive: { type: "boolean" },
    /** The core ships it: it is switched off, never deleted. */
    isSystem: { type: "boolean" },
    sortOrder: { type: "integer" },
  },
  additionalProperties: false,
} as const;

export const adminClaimReasonListResponseSchema = {
  type: "object",
  required: ["reasons"],
  properties: { reasons: { type: "array", items: adminClaimReasonSchema } },
} as const;

export const adminClaimReasonResponseSchema = {
  type: "object",
  required: ["reason"],
  properties: { reason: adminClaimReasonSchema },
} as const;

const claimReasonRules = {
  name: { type: "string", minLength: 1, maxLength: 120 },
  deadlineDays: { type: ["integer", "null"], minimum: 0, maximum: 3650 },
  requiresEvidence: { type: "boolean" },
  restocks: { type: "boolean" },
  isActive: { type: "boolean" },
  sortOrder: { type: "integer", minimum: 0, maximum: 10000 },
} as const;

export const createClaimReasonBodySchema = {
  type: "object",
  // Said and not defaulted: a reason with no window may be raised for ever.
  required: ["key", "name", "deadlineDays"],
  properties: { key: { type: "string", minLength: 1, maxLength: 60 }, ...claimReasonRules },
  additionalProperties: false,
} as const;

export const updateClaimReasonBodySchema = {
  type: "object",
  minProperties: 1,
  properties: claimReasonRules,
  additionalProperties: false,
} as const;

export const claimReasonParamsSchema = {
  type: "object",
  required: ["key"],
  properties: { key: { type: "string", minLength: 1, maxLength: 60 } },
  additionalProperties: false,
} as const;

export const cancelClaimBodySchema = {
  type: "object",
  required: ["confirm"],
  properties: {
    confirm: { type: "boolean" },
    note: { type: ["string", "null"], maxLength: 500 },
  },
  additionalProperties: false,
} as const;

export const claimIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 40 } },
  additionalProperties: false,
} as const;

/**
 * What the return queue may be sorted and bounded by (#544, M40 T40.1d).
 *
 * The standard contract rather than a hand-rolled sort, so the queue gets the
 * house's half-open date bounds and its refuse-rather-than-ignore parsing for
 * free — the two defects #544 was raised for. `raisedAt` ascending is the
 * DEFAULT because a return queue is worked from the top and the claim at risk
 * is the one that has been sitting longest.
 */
export const claimListContract = defineListContract({
  model: "Claim",
  sortable: { raisedAt: "raisedAt", resolvedAt: "resolvedAt", deadlineAt: "deadlineAt" },
  defaultSort: "raisedAt",
  dateRanges: ["raisedAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["claimNumber", "email"],
  situations: {
    status: {
      description:
        "`open`: raised or being worked on. `closed`: decided, refused or withdrawn. By what " +
        "its state is for, so a state an operator added counts too.",
      values: {
        open: () => ({ state: { category: { in: ["RAISED", "PROCESSING"] } } }),
        closed: () => ({ state: { category: { notIn: ["RAISED", "PROCESSING"] } } }),
      },
    },
  },
});

export const claimQueueQuerySchema = {
  type: "object",
  properties: {
    stateKey: { type: "string", maxLength: 60 },
    reasonKey: { type: "string", maxLength: 60 },
    /**
     * The ageing filter — claims raised at least this many days ago.
     *
     * Kept beside the contract's `raisedFrom`/`raisedTo` rather than
     * replaced by them: an operator asking "what has been sitting more than a
     * week" wants a WINDOW that moves with today, and expressing that as an
     * absolute date range means recomputing it every morning. It is what an SLA
     * alarm would be built on (IDEA-40.8).
     */
    minAgeDays: { type: "integer", minimum: 0, maximum: 3650 },
    ...claimListContract.queryProperties,
    // The queue RESOLVES a page and its response schema requires `page` and
    // `pageSize` back — and the querystring did not accept either, so
    // `?pageSize=50` was a 400 `Unknown field` and the queue served page one
    // for ever. `queryProperties` carries the sort and the date ranges and
    // never the page; every other paginated schema adds these two itself, and
    // `planListQuerySchema` two files away does exactly that.
    //
    // Found the first time a request reached this route, which was after #691
    // made one possible. The endpoint had been 403 to everybody since M40, so
    // no test had ever asked it for a second page.
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

export const inspectClaimItemBodySchema = {
  type: "object",
  required: ["claimItemId"],
  properties: {
    claimItemId: { type: "string", minLength: 1, maxLength: 40 },
    inspectedReason: { type: ["string", "null"], maxLength: 1000 },
    damaged: { type: "boolean" },
    condition: { type: ["string", "null"], maxLength: 200 },
  },
  additionalProperties: false,
} as const;

export const decideClaimItemBodySchema = {
  type: "object",
  required: ["claimItemId", "outcome"],
  properties: {
    claimItemId: { type: "string", minLength: 1, maxLength: 40 },
    outcome: { type: "string", enum: ["ACCEPTED", "REJECTED"] },
    acceptedQty: { type: "integer", minimum: 1, maximum: 10000 },
    rejectedReason: { type: ["string", "null"], maxLength: 1000 },
  },
  additionalProperties: false,
} as const;

export const claimTransitionBodySchema = {
  type: "object",
  required: ["toStateKey"],
  properties: {
    toStateKey: { type: "string", minLength: 1, maxLength: 60 },
    note: { type: ["string", "null"], maxLength: 1000 },
    notifyUser: { type: "boolean" },
    /**
     * Explicit intent, for a transition that guards on it (#1030).
     *
     * 🔴 Absent until W6.25, and its absence made one seeded move impossible
     * rather than merely hard: `cancel_claim` guards on `confirm === true`, and
     * this schema is `additionalProperties: false`, so sending it was a 400
     * `Unknown field.` and omitting it was a 422 asking for it. There was no
     * third option, and the refusal named a field the request had no way to
     * carry.
     *
     * Optional here rather than required, because it belongs to ONE transition:
     * the guard is what demands it, and a body-level `required` would make
     * every other move ask for a confirmation nothing reads.
     */
    confirm: { type: "boolean" },
  },
  additionalProperties: false,
} as const;
