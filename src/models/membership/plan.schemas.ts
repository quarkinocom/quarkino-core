import { errorRef, paginationMetaProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** JSON schemas for the admin membership-plan API (M48 T48.1a). */

export const planCategoryResponseSchema = {
  type: "object",
  required: ["id", "key", "name"],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    description: { type: ["string", "null"] },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

export const planCategoryListResponseSchema = {
  type: "object",
  required: ["categories"],
  properties: { categories: { type: "array", items: planCategoryResponseSchema } },
} as const;

export const createPlanCategoryBodySchema = {
  type: "object",
  required: ["key", "name"],
  properties: {
    key: { type: "string", minLength: 2, maxLength: 64 },
    name: { type: "string", minLength: 1, maxLength: 160 },
    description: { type: ["string", "null"], maxLength: 2000 },
  },
  additionalProperties: false,
} as const;

/**
 * The plan DTO.
 *
 * There is deliberately no `price` field. A plan's price is its product's
 * price, resolved by the existing machinery with the reader's currency, group
 * and price list — so a caller reads it from the catalogue, where it is
 * correct for THEM. Copying a number onto the plan here would be the first of
 * the precedent's parallel-payment-path mistakes (T48.1c AC3).
 */
export const planResponseSchema = namedSchema("MembershipPlan", {
  type: "object",
  required: [
    "id",
    "key",
    "name",
    "categoryId",
    "categoryName",
    "productTitle",
    "volumeType",
    "visibility",
    "active",
  ],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    description: { type: ["string", "null"] },
    categoryId: { type: "string" },
    categoryKey: { type: "string" },
    categoryName: { type: "string" },
    volumeType: { type: "string", enum: ["TIME", "QUOTA", "BOTH"] },
    termUnit: { type: ["string", "null"], enum: ["DAY", "WEEK", "MONTH", "YEAR", null] },
    termCount: { type: ["integer", "null"] },
    quotaAmount: { type: ["integer", "null"] },
    quotaUnit: { type: ["string", "null"] },
    productEntryId: { type: ["string", "null"] },
    productTitle: {
      type: ["string", "null"],
      description:
        "What the product is called. Null with no product, and for one the reader is not shown.",
    },
    customerGroupId: { type: ["string", "null"] },
    entitlements: { type: "array", items: { type: "string" } },
    visibility: { type: "string", enum: ["PUBLIC", "INVITE_ONLY"] },
    active: { type: "boolean" },
    graceDays: { type: ["integer", "null"] },
    trialOffered: { type: "boolean" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

/**
 * What the plan endpoints actually SEND.
 *
 * 🔴 `planResponseSchema` above is the plan itself, and the four single-plan
 * routes declared it directly while their controllers sent `{ plan }`
 * (#1042). fast-json-stringify raised on the seven missing required
 * properties, Fastify turned that into a 500 — and the handler had already
 * returned, so `POST` and `PATCH` had already written. The operator was told
 * the create failed and then told the key was taken.
 *
 * The entity schema stays exactly as it is: the LIST routes use it in the
 * position it fits (`plans: { items: planResponseSchema }`) and were always
 * correct, which is what identified the defect. The envelope is the missing
 * piece, not a replacement.
 */
export const planEnvelopeSchema = {
  type: "object",
  required: ["plan"],
  properties: { plan: planResponseSchema },
} as const;

/** The same, for the category writes. */
export const planCategoryEnvelopeSchema = {
  type: "object",
  required: ["category"],
  properties: { category: planCategoryResponseSchema },
} as const;

export const planListResponseSchema = {
  type: "object",
  required: ["plans", "total", "page", "pageSize"],
  properties: {
    plans: { type: "array", items: planResponseSchema },
    ...paginationMetaProperties,
  },
} as const;

/**
 * What the plan list can be sorted and bounded by.
 *
 * `key` is the default because a plan catalogue is read as a catalogue — an
 * operator comparing tiers wants them in a stable order, not newest-first.
 */
export const planListContract = defineListContract({
  model: "MembershipPlan",
  sortable: {
    key: "key",
    name: "name",
    createdAt: "createdAt",
  },
  defaultSort: ["key"],
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "name"],
});

export const planListQuerySchema = {
  type: "object",
  properties: {
    ...planListContract.queryProperties,
    categoryId: { type: "string", maxLength: 64 },
    active: { type: "boolean" },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;

const planWritableProperties = {
  key: { type: "string", minLength: 2, maxLength: 64 },
  name: { type: "string", minLength: 1, maxLength: 160 },
  description: { type: ["string", "null"], maxLength: 4000 },
  categoryId: { type: "string", maxLength: 64 },
  volumeType: { type: "string", enum: ["TIME", "QUOTA", "BOTH"] },
  termUnit: { type: ["string", "null"], enum: ["DAY", "WEEK", "MONTH", "YEAR", null] },
  // Bounded as well as positive. The ceiling is not a product rule — 1200
  // months is a hundred years and nobody sells that — it is there because an
  // unbounded integer on a write endpoint is an input somebody can put
  // 2^53 into, and the date arithmetic that later adds it to a start date is
  // where that stops being harmless.
  termCount: { type: ["integer", "null"], minimum: 1, maximum: 1200 },
  // Integer, and the schema says so at the edge as well as the database saying
  // so at the bottom (AC4). A float arriving as 1.5 downloads is refused here
  // with a field name rather than at the constraint with a constraint name.
  // The ceiling is the same reasoning as the term's: the ledger in T48.3a sums
  // these, and a sum that can overflow is a balance that can go wrong.
  quotaAmount: { type: ["integer", "null"], minimum: 1, maximum: 1_000_000 },
  quotaUnit: { type: ["string", "null"], maxLength: 64 },
  productEntryId: { type: ["string", "null"], maxLength: 64 },
  customerGroupId: { type: ["string", "null"], maxLength: 64 },
  entitlements: { type: "array", items: { type: "string", maxLength: 64 }, maxItems: 64 },
  visibility: { type: "string", enum: ["PUBLIC", "INVITE_ONLY"] },
  active: { type: "boolean" },
  graceDays: { type: ["integer", "null"], minimum: 0, maximum: 365 },
  /** The first term may be sold at a promotional price (M63 T63.4). The price
   * itself is the product entry's, so there is nothing to bound here. */
  trialOffered: { type: "boolean" },
} as const;

export const createPlanBodySchema = {
  type: "object",
  required: ["key", "name", "categoryId", "volumeType"],
  properties: planWritableProperties,
  additionalProperties: false,
} as const;

export const updatePlanBodySchema = {
  type: "object",
  properties: planWritableProperties,
  additionalProperties: false,
  minProperties: 1,
} as const;

export const planIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", maxLength: 64 } },
  additionalProperties: false,
} as const;

/** The declared entitlement keys, so the panel can offer them rather than guess. */
export const entitlementListResponseSchema = {
  type: "object",
  required: ["entitlements"],
  properties: {
    entitlements: {
      type: "array",
      items: {
        type: "object",
        required: ["key", "surface", "description"],
        properties: {
          key: { type: "string" },
          surface: { type: "string", enum: ["content", "media", "catalog", "fulfilment"] },
          description: { type: "string" },
        },
      },
    },
  },
} as const;

export { errorRef };

/** The customer's own view of a membership they hold (M48 T48.1b AC4). */
export const subscriptionResponseSchema = namedSchema("MembershipSubscription", {
  type: "object",
  required: ["id", "planId", "planKey", "status", "inGrace", "startsAt", "source"],
  properties: {
    id: { type: "string" },
    planId: { type: "string" },
    planKey: { type: "string" },
    planName: { type: "string" },
    planCategoryId: { type: "string" },
    status: {
      type: "string",
      enum: ["PENDING", "ACTIVE", "EXPIRED", "CANCELLED", "SUSPENDED"],
    },
    /**
     * Derived from the dates rather than stored, and surfaced deliberately:
     * T48.2b AC10 requires that being in grace is never indistinguishable from
     * being fully active.
     */
    inGrace: { type: "boolean" },
    startsAt: { type: "string", format: "date-time" },
    endsAt: { type: ["string", "null"], format: "date-time" },
    graceEndsAt: { type: ["string", "null"], format: "date-time" },
    paidAt: { type: ["string", "null"], format: "date-time" },
    source: { type: "string", enum: ["PURCHASED", "GRANTED"] },
    /** What `POST /{id}/auto-renew` just set — see the view's own note (#889). */
    autoRenew: { type: "boolean" },
    orderId: { type: ["string", "null"] },
    cancelledAt: { type: ["string", "null"], format: "date-time" },
    entitlements: { type: "array", items: { type: "string" } },
    createdAt: { type: "string", format: "date-time" },
    /**
     * The renewal history, newest last (F-159). On a single read and on the
     * operator's list of one customer's memberships; absent from the lists that
     * would cost a query more per row.
     */
    renewals: {
      type: "array",
      items: namedSchema("MembershipRenewal", {
        type: "object",
        required: [
          "cycleNumber",
          "periodStart",
          "periodEnd",
          "amountMinor",
          "currencyCode",
          "status",
          "attempts",
        ],
        properties: {
          cycleNumber: { type: "integer", minimum: 1 },
          periodStart: { type: "string", format: "date-time" },
          periodEnd: { type: "string", format: "date-time" },
          amountMinor: { type: "integer", description: "What was asked, tax included." },
          netMinor: { type: "integer" },
          taxMinor: { type: "integer" },
          currencyCode: { type: "string" },
          status: { type: "string", enum: ["OPEN", "PAID", "FAILED"] },
          paidAt: { type: ["string", "null"], format: "date-time" },
          documentNumber: {
            type: ["string", "null"],
            description: "The number of the invoice issued for it; null until it is issued.",
          },
          attempts: {
            type: "array",
            items: namedSchema("MembershipRenewalAttempt", {
              type: "object",
              required: ["attemptNumber", "outcome", "attemptedAt"],
              properties: {
                attemptNumber: { type: "integer", minimum: 1 },
                outcome: {
                  type: "string",
                  enum: [
                    "PENDING",
                    "SUCCEEDED",
                    "SOFT_DECLINE",
                    "HARD_DECLINE",
                    "AUTHENTICATION_REQUIRED",
                    "ERROR",
                  ],
                },
                attemptedAt: { type: "string", format: "date-time" },
                answeredAt: { type: ["string", "null"], format: "date-time" },
              },
            }),
          },
        },
      }),
    },
  },
} as const);

export const subscriptionListResponseSchema = {
  type: "object",
  required: ["subscriptions"],
  properties: { subscriptions: { type: "array", items: subscriptionResponseSchema } },
} as const;

/**
 * One membership, in the envelope the services actually return (#889).
 *
 * \u{1F534} `subscriptionResponseSchema` describes the subscription ITSELF, and the two
 * single-membership routes were declared against it while their services
 * return `{ subscription }`. fast-json-stringify found none of the seven
 * required properties and threw \u2014 after the handler had run, so the
 * auto-renew write committed and answered 500. Every call, every account,
 * since the routes were written.
 *
 * The list schema had the wrapper all along, which is why it was the only one
 * of the three that worked and is why the envelope is the right half to keep:
 * one membership read on its own should not have a different shape from the
 * same membership read in a list.
 */
export const subscriptionResponseEnvelopeSchema = {
  type: "object",
  required: ["subscription"],
  properties: { subscription: subscriptionResponseSchema },
} as const;

/** A renewal's invoice: the membership and the cycle's number within it (F-159). */
export const renewalInvoiceParamsSchema = {
  type: "object",
  required: ["id", "cycleNumber"],
  properties: {
    id: { type: "string", maxLength: 64 },
    cycleNumber: { type: "integer", minimum: 1, maximum: 100000 },
  },
  additionalProperties: false,
} as const;

export const subscriptionIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", maxLength: 64 } },
  additionalProperties: false,
} as const;

/**
 * A MANDATE id in the path \u2014 a different thing from the four routes above
 * (#896).
 *
 * \u{1F534} Identical to `subscriptionIdParamsSchema` today, and that is the whole
 * reason it exists separately. `DELETE /me/payment-cards/{id}` validated a
 * mandate id with the subscription's schema and was correct **by coincidence**:
 * the day somebody tightens that schema for the four routes that really do take
 * a subscription id \u2014 a pattern, a shorter bound, a prefix \u2014 this route's
 * validation would change with it, silently, in a review that is looking at
 * subscriptions.
 *
 * A coincidence that nothing writes down is the shape the lane contract calls a
 * single edit that would pass review with nothing standing behind it. Two names
 * cost nothing and the tightening then reaches only what it meant to.
 */
export const mandateIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", maxLength: 64 } },
  additionalProperties: false,
} as const;

/** What the customer is about to be charged, and on which card (M48 T48.4c AC1). */
export const nextChargeResponseSchema = {
  type: "object",
  required: ["nextCharge"],
  properties: {
    nextCharge: {
      type: "object",
      properties: {
        chargeAt: { type: ["string", "null"], format: "date-time" },
        amountMinor: { type: ["integer", "null"] },
        currencyCode: { type: ["string", "null"] },
        /**
         * As the PROVIDER describes it, never assembled here — and there is
         * deliberately nothing else about the card in this payload.
         */
        card: {
          type: ["object", "null"],
          properties: {
            brand: { type: ["string", "null"] },
            last4: { type: ["string", "null"] },
          },
        },
      },
    },
  },
} as const;

export const autoRenewBodySchema = {
  type: "object",
  required: ["autoRenew"],
  properties: { autoRenew: { type: "boolean" } },
  additionalProperties: false,
} as const;

export const recordUsageBodySchema = {
  type: "object",
  required: ["amount", "reason", "idempotencyKey"],
  properties: {
    amount: { type: "integer", minimum: 1, maximum: 1_000_000 },
    reason: { type: "string", minLength: 1, maxLength: 500 },
    idempotencyKey: { type: "string", minLength: 1, maxLength: 128 },
  },
  additionalProperties: false,
} as const;

export const recordUsageResponseSchema = {
  type: "object",
  required: ["balance"],
  properties: {
    balance: {
      type: "object",
      required: ["subscriptionId", "allowance", "remaining", "depleted"],
      properties: {
        subscriptionId: { type: "string" },
        allowance: { type: ["integer", "null"] },
        remaining: { type: ["integer", "null"] },
        depleted: { type: "boolean" },
      },
    },
  },
} as const;

export const attachCardBodySchema = {
  type: "object",
  required: ["mandateId"],
  properties: { mandateId: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;

/**
 * Opening a customer-present flow to store a card (#891).
 *
 * The body is empty today and the schema is `additionalProperties: false`
 * rather than absent: the provider is the instance's own default, not the
 * customer's choice, and a body that silently accepted `providerKey` would be
 * a customer picking which gateway holds their card.
 */
export const startMandateSetupBodySchema = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const;

/**
 * What the browser needs to finish storing the card.
 *
 * `providerRef` comes back so the confirm call names the setup it is
 * confirming. It is the gateway's own id for an authorisation that carries no
 * money and is useless without the customer's own session — see the security
 * note in the route description.
 */
export const mandateSetupResponseSchema = {
  type: "object",
  required: ["setup"],
  properties: {
    setup: {
      type: "object",
      required: ["providerKey", "providerRef", "clientSecret"],
      properties: {
        providerKey: { type: "string" },
        providerRef: { type: "string" },
        clientSecret: { type: "string" },
      },
    },
  },
} as const;

/**
 * Finishing it, and optionally saying which card this one REPLACES.
 *
 * `replaces` is explicit rather than "revoke everything else": a customer may
 * hold more than one card, `GET /me/payment-cards` has always been a list, and
 * silently revoking the others would be the endpoint deciding something the
 * customer did not ask for.
 */
export const confirmMandateSetupBodySchema = {
  type: "object",
  required: ["providerRef"],
  properties: {
    providerRef: { type: "string", maxLength: 255 },
    replaces: { type: ["string", "null"], maxLength: 64 },
  },
  additionalProperties: false,
} as const;

/** One card, as the customer sees it. Never the provider token. */
export const mandateResponseSchema = {
  type: "object",
  required: ["mandate"],
  properties: {
    mandate: {
      type: "object",
      required: ["id", "providerKey", "status"],
      properties: {
        id: { type: "string" },
        providerKey: { type: "string" },
        displayBrand: { type: ["string", "null"] },
        displayLast4: { type: ["string", "null"] },
        status: { type: "string", enum: ["ACTIVE", "REVOKED", "UNUSABLE"] },
        lastUsedAt: { type: ["string", "null"], format: "date-time" },
        createdAt: { type: "string", format: "date-time" },
      },
    },
  },
} as const;

/**
 * The plans on the shelf (#1043).
 *
 * 🔴 A distinct schema from the operator's, and the difference is the point:
 * `entitlements`, `customerGroupId`, `categoryId`, `active` and `visibility` are
 * the shop's own vocabulary and are absent. The service returns a
 * `PublicPlanView` so a route cannot accidentally serve the other one, and this
 * schema is the second lock — `fast-json-stringify` drops what is not declared,
 * so a field added to the service's view later does not become public by
 * appearing in a response.
 */
export const publicPlanListResponseSchema = {
  type: "object",
  required: ["plans"],
  properties: {
    plans: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "key", "name", "categoryKey", "volumeType"],
        properties: {
          id: { type: "string" },
          key: { type: "string" },
          name: { type: "string" },
          description: { type: ["string", "null"] },
          categoryKey: { type: "string" },
          volumeType: { type: "string", enum: ["TIME", "QUOTA", "BOTH"] },
          termUnit: { type: ["string", "null"], enum: ["DAY", "WEEK", "MONTH", "YEAR", null] },
          termCount: { type: ["integer", "null"] },
          quotaAmount: { type: ["integer", "null"] },
          quotaUnit: { type: ["string", "null"] },
          /**
           * The catalogue entry that prices it — null for a plan that exists
           * only to be granted. The PRICE is deliberately not here: it belongs
           * to the entry, resolved against a currency, a customer group and the
           * shop's tax behaviour, and `/catalog` answers that with the whole
           * context. Two answers to one question is how they come to disagree.
           */
          productEntryId: { type: ["string", "null"] },
          graceDays: { type: ["integer", "null"] },
          trialOffered: { type: "boolean" },
        },
      },
    },
  },
} as const;

/** The cards a customer has authorised. Never the provider token. */
/**
 * One stored card, as every mandate surface describes it — `describe` in
 * `mandate.service.ts`. No provider token and no PAN: `displayBrand` and
 * `displayLast4` are the whole of what a customer is shown.
 */
export const mandateSchema = {
  type: "object",
  required: ["id", "providerKey", "status"],
  properties: {
    id: { type: "string" },
    providerKey: { type: "string" },
    displayBrand: { type: ["string", "null"] },
    displayLast4: { type: ["string", "null"] },
    status: { type: "string", enum: ["ACTIVE", "REVOKED", "UNUSABLE"] },
    lastUsedAt: { type: ["string", "null"], format: "date-time" },
    createdAt: { type: "string", format: "date-time" },
  },
} as const;

/**
 * What the revoke answers (#895, §6.5): the card, with its new status.
 *
 * 🔴 The route declared `{ type: "object" }` — no `properties`, which
 * fast-json-stringify serialises as `{}` — over a handler that sends
 * `{ mandate }`. So a customer removing a card was told nothing, and a client
 * wanting to say "Visa ending 4242 removed" had to re-fetch the list and diff
 * it. The item shape is shared with the list rather than restated, which is
 * what makes the two impossible to drift apart.
 */
export const mandateEnvelopeSchema = {
  type: "object",
  required: ["mandate"],
  properties: { mandate: mandateSchema },
} as const;

export const mandateListResponseSchema = {
  type: "object",
  required: ["mandates"],
  properties: {
    mandates: { type: "array", items: mandateSchema },
  },
} as const;

/** A customer, on the operator's membership surface (#1279). */
export const customerMembershipParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["userId"],
  properties: { userId: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

/** One of a customer's memberships (#1279). */
export const customerSubscriptionParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["userId", "subscriptionId"],
  properties: {
    userId: { type: "string", minLength: 1, maxLength: 64 },
    subscriptionId: { type: "string", minLength: 1, maxLength: 64 },
  },
} as const;

/**
 * Granting a membership (M48 T48.1d, #1279). The reason is required and not
 * blank: an access grant nobody can account for is the thing an audit asks
 * about. `endsAt` fixes the end; omitted, the plan's term applies.
 */
export const grantMembershipBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["planId", "reason"],
  properties: {
    planId: { type: "string", minLength: 1, maxLength: 64 },
    reason: { type: "string", minLength: 1, maxLength: 500 },
    endsAt: { type: ["string", "null"], format: "date-time" },
  },
} as const;

/** Taking one back: why, which the customer is told. */
export const revokeMembershipBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["reason"],
  properties: { reason: { type: "string", minLength: 1, maxLength: 500 } },
} as const;
