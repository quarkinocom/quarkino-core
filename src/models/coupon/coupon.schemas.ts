/** JSON schemas for the admin coupon API. */
import { labelFilterQueryProperty } from "../labels/label.schemas.js";
import { OPEN_REASON, openResponse, paginationMetaProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { paginationQueryProperties } from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

const ruleSchema = {
  type: "object",
  required: ["type"],
  properties: {
    type: {
      type: "string",
      examples: ["PERCENTAGE", "MIN_TOTAL"],
      description:
        "A rule type from `GET /admin/coupons/rule-types`, which lists each one's settings.",
    },
    config: openResponse(
      `${OPEN_REASON.featureConfig} The type's settings, as \`GET /admin/coupons/rule-types\` describes them. ` +
        "Amounts (`cents`, `minCents`, `maxCents`) are in minor units of the ORDER's currency. " +
        "SCOPE compares entry ids of the content types keyed `product`, `collection` and `brand`; a " +
        "brand is the brand entry's id, not its name. FREE_SHIPPING is applied to the order by " +
        "checkout and the order desk. A stored GIFT_WITH_PURCHASE rule saves unchanged; a new or " +
        "edited one is refused.",
    ),
  },
  additionalProperties: false,
} as const;

/** One setting of a rule type, in the shape of a provider's `configFields` (#135, #144). */
const ruleSettingSchema = {
  type: "object",
  required: ["name", "labelKey", "type", "kind", "required"],
  properties: {
    name: { type: "string", description: "The key in the rule's `config`." },
    labelKey: { type: "string" },
    type: { type: "string", enum: ["number", "string", "string[]", "object[]"] },
    kind: {
      type: "string",
      enum: ["number", "text", "select", "list", "rows"],
      description: "What a form draws.",
    },
    required: { type: "boolean" },
    min: { type: "number" },
    max: { type: "number" },
    options: { type: "array", items: { type: "string" } },
    unit: {
      type: "string",
      enum: ["minor", "percent", "count", "datetime"],
      description:
        "`minor` is an amount in minor units of the ORDER's currency (see `currency`); " +
        "`percent` is 0 to 100; `count` is a number of pieces or uses; `datetime` is an ISO 8601 instant.",
    },
    currency: {
      type: "string",
      enum: ["order"],
      description:
        "On a `minor` amount: it is read in the currency the order is priced in, not in a " +
        "currency of its own. A refusal quoting it is written in that currency too.",
    },
    refersTo: {
      type: "string",
      enum: [
        "product",
        "collection",
        "brand",
        "user",
        "division",
        "country",
        "currency",
        "customer_group",
      ],
      description:
        "What an id (or a list of ids) identifies. `product`, `collection` and `brand` are ENTRY ids " +
        "of the content types keyed the same: a brand is the brand entry's id, not its name.",
    },
    fields: {
      type: "array",
      description: "For `rows`: the settings of one row.",
      items: openResponse(
        "Each is a setting of the same shape as the ones above; the nesting is one level, so it is not repeated.",
      ),
    },
    atLeastOneOf: {
      type: "array",
      items: { type: "string" },
      description: "For `rows`: the settings of which each row needs at least one.",
    },
  },
} as const;

export const couponRuleTypeListResponseSchema = {
  type: "object",
  required: ["items"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        required: [
          "type",
          "kind",
          "labelKey",
          "descriptionKey",
          "legacy",
          "atLeastOneOf",
          "increasing",
          "settings",
        ],
        properties: {
          type: { type: "string", examples: ["MIN_TOTAL"] },
          kind: { type: "string", enum: ["gate", "effect"] },
          labelKey: { type: "string" },
          descriptionKey: { type: "string" },
          legacy: {
            type: "boolean",
            description:
              "Kept for rules already stored: a new one is refused, a stored one still saves.",
          },
          atLeastOneOf: {
            type: "array",
            items: { type: "string" },
            description:
              "The settings of which the rule needs at least one. None of them is `required` " +
              "alone. Empty when the settings do not depend on each other so.",
          },
          increasing: {
            type: "array",
            description:
              "Pairs of settings, the second of which must be later than the first when both are " +
              "given (a window's start and end).",
            items: { type: "array", minItems: 2, maxItems: 2, items: { type: "string" } },
          },
          settings: { type: "array", items: ruleSettingSchema },
        },
      },
    },
  },
} as const;

const couponSchema = namedSchema("Coupon", {
  type: "object",
  required: ["id", "code", "isActive", "rules", "timesUsed", "createdAt"],
  properties: {
    id: { type: "string" },
    code: { type: "string" },
    description: { type: ["string", "null"] },
    isActive: { type: "boolean" },
    rules: { type: "array", items: ruleSchema },
    /**
     * Which rulebook backs this code, and the version governing it (#830).
     *
     * `rulebookPublishedVersionId: null` is the ONLY state in which `rules`
     * above is what the cart evaluates. With a published version the column is
     * retained and decides nothing — which is why `PATCH … { rules }` is a 409
     * rather than a 200 echoing a value nobody reads.
     */
    rulebookId: { type: "string" },
    rulebookPublishedVersionId: { type: ["string", "null"] },
    timesUsed: { type: "integer" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

export const createCouponBodySchema = {
  type: "object",
  required: ["code", "rules"],
  properties: {
    code: { type: "string", minLength: 1, maxLength: 64, examples: ["PRIVATE10"] },
    description: { type: ["string", "null"], maxLength: 500 },
    isActive: { type: "boolean", default: true },
    rules: { type: "array", items: ruleSchema, default: [] },
  },
  additionalProperties: false,
} as const;

export const updateCouponBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    code: { type: "string", minLength: 1, maxLength: 64 },
    description: { type: ["string", "null"], maxLength: 500 },
    isActive: { type: "boolean" },
    rules: { type: "array", items: ruleSchema },
  },
  additionalProperties: false,
} as const;

/** What the coupons list can be sorted and bounded by (#544 T544.4). */
export const couponListContract = defineListContract({
  model: "Coupon",
  sortable: { createdAt: "createdAt", code: "code", timesUsed: "timesUsed" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["code", "description"],
  flags: { isActive: "isActive" },
});

export const couponListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...couponListContract.queryProperties,
    label: labelFilterQueryProperty,
    rulebookId: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description: "Only the codes of this promotion (a coupon rulebook's id).",
    },
    ...paginationQueryProperties,
  },
} as const;

export const couponResponseSchema = {
  type: "object",
  required: ["coupon"],
  properties: { coupon: couponSchema },
} as const;

export const couponListResponseSchema = {
  type: "object",
  required: ["coupons", "total", "page", "pageSize"],
  properties: { coupons: { type: "array", items: couponSchema }, ...paginationMetaProperties },
} as const;

export const couponIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;
