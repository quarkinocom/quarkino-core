/** JSON schemas for the admin coupon-rulebook API (M55 T55.4c, #555). */
import {
  actorSchema,
  OPEN_REASON,
  openResponse,
  openValue,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/**
 * One rule in a rulebook.
 *
 * `type` is bounded but NOT enumerated: a draft is allowed to be invalid and is
 * validated at publish (T55.4c AC5), so an unknown type is a well-formed draft.
 * The bound is the input-bounds ratchet's (#532) and is about transport size —
 * a 64-character key is generous for every rule type the registry has.
 */
const ruleSchema = {
  type: "object",
  required: ["type"],
  properties: {
    type: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      examples: ["PERCENTAGE", "MIN_TOTAL"],
      description:
        "A rule type from `GET /admin/coupons/rule-types`, which lists each one's settings.",
    },
    config: openResponse(
      `${OPEN_REASON.featureConfig} The type's settings, as \`GET /admin/coupons/rule-types\` describes them.`,
    ),
  },
  additionalProperties: false,
} as const;

/**
 * The most rules one rulebook may carry (#532's ratchet).
 *
 * A hundred is far above any promotion anybody has described and far below a
 * request worth denying service with. It bounds the DRAFT as well as the
 * published version, because a draft is stored and a stored unbounded array is
 * the same problem one commit later.
 */
const RULES_MAX = 100;

/** An identifier a caller may name. A cuid is 25 characters. */
const ID_MAX = 64;

/**
 * The largest minor amount a PREVIEW line may state (#532's ratchet).
 *
 * Ten billion minor units — a hundred million euros for a single line, which is
 * far beyond any real basket and far below the point where integer arithmetic
 * on it stops being exact. This bounds a hypothesis an operator types, not a
 * price the shop stores; the real prices have their own column types.
 */
const PREVIEW_AMOUNT_MAX = 10_000_000_000;

/**
 * The largest redemption count a preview may claim (#532's ratchet).
 *
 * A million. These are what-ifs an operator states, not figures the server
 * reads back, and no promotion in this data model can be redeemed more times
 * than there are customers. It exists so the field has a bound at all.
 */
const PREVIEW_COUNT_MAX = 1_000_000;

const versionSchema = namedSchema("CouponRulebookVersion", {
  type: "object",
  required: ["id", "version", "rules", "publishedAt", "publishedBy"],
  properties: {
    id: { type: "string" },
    version: { type: "integer" },
    rules: { type: "array", items: ruleSchema },
    audience: {
      oneOf: [
        {
          type: "object",
          required: ["name", "query"],
          properties: {
            name: { type: "string" },
            /**
             * An OPEN schema (#949). `{ type: "object" }` with no properties declares an object
             * through which nothing can survive, so a saved audience's query — the thing that
             * decides who a rulebook applies to — arrived as `{}` on every one of the six
             * operations that serve it. The query's shape is the saved-view language's, not this
             * schema's, and an untyped node is the only spelling that round-trips it.
             */
            query: openValue(OPEN_REASON.savedViewQuery),
          },
        },
        { type: "null" },
      ],
    },
    publishedAt: { type: "string", format: "date-time" },
    publishedByUserId: { type: ["string", "null"] },
    publishedBy: actorSchema,
  },
} as const);

const rulebookSchema = namedSchema("CouponRulebook", {
  type: "object",
  required: ["id", "name", "draftRules", "publishedVersion", "hasUnpublishedChanges", "createdAt"],
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    draftRules: { type: "array", items: ruleSchema },
    audienceViewId: { type: ["string", "null"] },
    publishedVersion: { oneOf: [versionSchema, { type: "null" }] },
    hasUnpublishedChanges: {
      type: "boolean",
      description:
        "Publishing now would change something: the draft's rules differ from the published ones, " +
        "or the audience's saved view asks another question than the published one. True before " +
        "the first publish.",
    },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

export const createRulebookBodySchema = {
  type: "object",
  required: ["name"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 200, examples: ["Spring sale"] },
    // A DRAFT is allowed to be invalid — it is validated at PUBLISH, not here
    // (AC5). So the item schema is the shape and not the vocabulary: an unknown
    // rule TYPE is a well-formed draft, and refusing it at the door would make
    // an operator unable to save half-finished work.
    draftRules: { type: "array", items: ruleSchema, maxItems: RULES_MAX, default: [] },
  },
  additionalProperties: false,
} as const;

export const updateRulebookBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 200 },
    draftRules: { type: "array", items: ruleSchema, maxItems: RULES_MAX },
    // The saved view the audience is authored from (T55.4e). A REFERENCE while
    // drafting; publishing copies its resolved query onto the version and never
    // reads the view again. `null` clears it.
    audienceViewId: { type: ["string", "null"], maxLength: ID_MAX },
  },
  additionalProperties: false,
} as const;

/**
 * The cart a preview is evaluated against — supplied by the caller, entirely.
 *
 * Nothing here is looked up and nothing is stored: a preview is a what-if, so
 * the customer's history and the redemption counts are hypotheses the operator
 * states rather than facts the server reads. That is what makes "the preview
 * writes nothing" a property of the shape rather than a promise about the code.
 */
export const previewRulebookBodySchema = {
  type: "object",
  required: ["currency", "lines"],
  properties: {
    currency: { type: "string", minLength: 3, maxLength: 3, examples: ["EUR"] },
    lines: {
      type: "array",
      minItems: 1,
      maxItems: 100,
      items: {
        type: "object",
        required: ["unitPriceMinor"],
        properties: {
          productId: { type: "string", maxLength: ID_MAX },
          unitPriceMinor: { type: "integer", minimum: 0, maximum: PREVIEW_AMOUNT_MAX },
          quantity: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            description: "How many of it; one when left out.",
          },
          brandId: { type: ["string", "null"], maxLength: ID_MAX },
          collectionIds: {
            type: "array",
            maxItems: 50,
            items: { type: "string", maxLength: ID_MAX },
          },
        },
        additionalProperties: false,
      },
    },
    customer: {
      oneOf: [
        {
          type: "object",
          properties: {
            isVip: { type: "boolean" },
            tags: { type: "array", maxItems: 50, items: { type: "string", maxLength: ID_MAX } },
            groupKey: { type: "string", maxLength: ID_MAX },
          },
          additionalProperties: false,
        },
        { type: "null" },
      ],
    },
    hasPriorOrders: { type: "boolean" },
    globalRedemptions: { type: "integer", minimum: 0, maximum: PREVIEW_COUNT_MAX },
    customerRedemptions: { type: "integer", minimum: 0, maximum: PREVIEW_COUNT_MAX },
    // The same two, across every code on the promotion — what a
    // `USAGE_LIMIT` with `scope: "rulebook"` is compared against (T55.4d).
    rulebookRedemptions: { type: "integer", minimum: 0, maximum: PREVIEW_COUNT_MAX },
    rulebookCustomerRedemptions: { type: "integer", minimum: 0, maximum: PREVIEW_COUNT_MAX },
    // Whether the made-up customer is inside the audience. Absent means "not
    // stated", which an AUDIENCE gate refuses — so an operator previewing an
    // audience-gated draft is told it gates on one.
    inAudience: { type: "boolean" },
    destinationCountry: { type: ["string", "null"], maxLength: 2 },
    // Where the made-up order is going, as a `Division.id` (M54 T54.7). Absent
    // means "not stated", which a SHIP_TO_DIVISION gate refuses — so an
    // operator previewing a destination-gated draft is TOLD it gates on one
    // rather than shown a pass it would not get in production.
    destinationDivisionId: { type: ["string", "null"], maxLength: 64 },
    at: { type: "string", format: "date-time" },
  },
  additionalProperties: false,
} as const;

/**
 * Several codes behind one promotion (T55.4d AC3).
 *
 * `maxItems` is a real bound rather than a formality: the batch is one
 * transaction holding a row lock per code, and an unbounded list would be an
 * operator's paste turning into a long-held write transaction.
 */
export const mintCodesBodySchema = {
  type: "object",
  required: ["codes"],
  properties: {
    codes: {
      type: "array",
      minItems: 1,
      maxItems: 200,
      items: { type: "string", minLength: 1, maxLength: 64 },
    },
    description: { type: ["string", "null"], maxLength: 500 },
    isActive: { type: "boolean", default: true },
  },
  additionalProperties: false,
} as const;

/** What the rulebook list can be sorted and bounded by (#544 T544.4). */
export const rulebookListContract = defineListContract({
  model: "CouponRulebook",
  sortable: { createdAt: "createdAt", updatedAt: "updatedAt", name: "name" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["name"],
});

export const rulebookListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...rulebookListContract.queryProperties, ...paginationQueryProperties },
} as const;

export const rulebookResponseSchema = {
  type: "object",
  required: ["rulebook"],
  properties: { rulebook: rulebookSchema },
} as const;

export const rulebookListResponseSchema = {
  type: "object",
  required: ["rulebooks", "total", "page", "pageSize"],
  properties: {
    rulebooks: { type: "array", items: rulebookSchema },
    ...paginationMetaProperties,
  },
} as const;

export const rulebookPublishResponseSchema = {
  type: "object",
  required: ["rulebook", "version"],
  properties: { rulebook: rulebookSchema, version: versionSchema },
} as const;

export const rulebookPreviewResponseSchema = {
  type: "object",
  required: ["preview"],
  properties: {
    preview: {
      type: "object",
      required: ["eligible", "discountMinor", "freeShipping", "giftProductIds"],
      properties: {
        eligible: { type: "boolean" },
        reasonKey: { type: "string" },
        reason: {
          type: "string",
          description:
            "`reasonKey`'s sentence, in the request's language. Present when `reasonKey` is.",
        },
        reasonParams: openResponse(
          "the parameters of `reasonKey`'s message, which differ per reason and are only " +
            "interpolated, never interpreted",
        ),
        discountMinor: { type: "integer" },
        freeShipping: { type: "boolean" },
        giftProductIds: { type: "array", items: { type: "string" } },
      },
    },
  },
} as const;

export const mintCodesResponseSchema = {
  type: "object",
  required: ["coupons"],
  properties: {
    coupons: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "code", "isActive"],
        properties: {
          id: { type: "string" },
          code: { type: "string" },
          description: { type: ["string", "null"] },
          isActive: { type: "boolean" },
          timesUsed: { type: "integer" },
          createdAt: { type: "string", format: "date-time" },
        },
      },
    },
  },
} as const;

export const rulebookIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;
