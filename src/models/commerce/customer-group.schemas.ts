/** Request/response schemas for customer groups & price lists (M29 T29.10). */

import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract, windowSituations } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** What the customer groups list can be sorted and bounded by (#544 T544.4). */
export const customerGroupListContract = defineListContract({
  model: "CustomerGroup",
  sortable: { sortOrder: "sortOrder", key: "key", createdAt: "createdAt" },
  defaultSort: ["-sortOrder", "key"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "name"],
});

/** What the price lists list can be sorted and bounded by (#544 T544.4). */
export const priceListListContract = defineListContract({
  model: "PriceList",
  sortable: { priority: "priority", createdAt: "createdAt" },
  defaultSort: ["-priority", "-createdAt"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "name"],
  situations: {
    state: {
      description:
        "`running` now, `scheduled` for later, `ended`, or `off` (switched off, whatever its dates).",
      values: windowSituations("validFrom", "validTo"),
    },
  },
});

export const customerGroupListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...customerGroupListContract.queryProperties, ...paginationQueryProperties },
} as const;

const groupSchema = namedSchema("CustomerGroup", {
  type: "object",
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    isDefault: { type: "boolean" },
    taxExempt: { type: "boolean" },
    priceDisplayMode: { type: "string", enum: ["INCLUSIVE", "EXCLUSIVE"] },
    sortOrder: { type: "integer" },
    memberCount: {
      type: "integer",
      description:
        "How many accounts are in it, in the whole instance. Left out for an operator of one organisation.",
    },
  },
  required: ["id", "key", "name", "isDefault", "taxExempt", "priceDisplayMode"],
} as const);

/**
 * The PAGINATED group list — `GET /admin/commerce/groups` only.
 *
 * Deliberately separate from `customerGroupMembershipResponseSchema` below:
 * a customer's own groups are a resolution result, not a list view, and
 * paginating them would let a caller ask for page 2 of a three-row answer that
 * is meaningless split (#531).
 */
export const customerGroupListResponseSchema = {
  type: "object",
  properties: { groups: { type: "array", items: groupSchema }, ...paginationMetaProperties },
  required: ["groups", "total", "page", "pageSize"],
} as const;

/** One customer's resolved groups (strongest first) — never paginated. */
export const customerGroupMembershipResponseSchema = {
  type: "object",
  properties: {
    groups: {
      type: "array",
      items: groupSchema,
      description: "The groups somebody or a membership put the person in, strongest first.",
    },
    effective: {
      type: "object",
      description:
        "The group their prices and taxes are read with: the first of `groups`, or the shop's " +
        "default for a person in none.",
      required: ["id", "key", "name", "isDefault", "taxExempt", "priceDisplayMode", "implicit"],
      properties: {
        id: {
          type: ["string", "null"],
          description: "Null while the shop has no group at all.",
        },
        key: { type: "string" },
        name: { type: "string" },
        isDefault: { type: "boolean" },
        taxExempt: { type: "boolean" },
        priceDisplayMode: { type: "string", enum: ["INCLUSIVE", "EXCLUSIVE"] },
        implicit: {
          type: "boolean",
          description: "The person is in no group, and the default applies to them.",
        },
      },
    },
  },
  required: ["groups", "effective"],
} as const;

export const customerGroupResponseSchema = {
  type: "object",
  properties: { group: groupSchema },
  required: ["group"],
} as const;

const groupProps = {
  name: { type: "string", minLength: 1, maxLength: 200 },
  isDefault: { type: "boolean" },
  taxExempt: { type: "boolean" },
  priceDisplayMode: { type: "string", enum: ["INCLUSIVE", "EXCLUSIVE"] },
  sortOrder: { type: "integer" },
} as const;

export const createCustomerGroupBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: { key: { type: "string", minLength: 1, maxLength: 64 }, ...groupProps },
  required: ["key", "name"],
  examples: [
    { key: "wholesale", name: "Wholesale", taxExempt: true, priceDisplayMode: "EXCLUSIVE" },
  ],
} as const;

export const updateCustomerGroupBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: groupProps,
} as const;

export const membershipBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    groupKey: { type: "string", minLength: 1 },
    /** True adds the membership, false removes it. */
    member: { type: "boolean" },
  },
  required: ["groupKey", "member"],
  examples: [{ groupKey: "wholesale", member: true }],
} as const;

const priceListSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    currencyCode: { type: "string" },
    groupId: { type: ["string", "null"] },
    validFrom: { type: ["string", "null"] },
    validTo: { type: ["string", "null"] },
    priority: { type: "integer" },
    isActive: { type: "boolean" },
  },
  required: ["id", "key", "name", "currencyCode", "priority", "isActive"],
} as const;

export const priceListListResponseSchema = {
  type: "object",
  properties: {
    priceLists: { type: "array", items: priceListSchema },
    ...paginationMetaProperties,
  },
  required: ["priceLists", "total", "page", "pageSize"],
} as const;

export const priceListResponseSchema = {
  type: "object",
  properties: { priceList: priceListSchema },
  required: ["priceList"],
} as const;

const listProps = {
  name: { type: "string", minLength: 1, maxLength: 200 },
  groupId: { type: ["string", "null"] },
  validFrom: { type: ["string", "null"] },
  validTo: { type: ["string", "null"] },
  priority: { type: "integer" },
  isActive: { type: "boolean" },
} as const;

export const createPriceListBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string", minLength: 1, maxLength: 64 },
    currencyCode: { type: "string", minLength: 3, maxLength: 3 },
    ...listProps,
  },
  required: ["key", "name", "currencyCode"],
  examples: [{ key: "wholesale-eur", name: "Wholesale (EUR)", currencyCode: "EUR", priority: 10 }],
} as const;

export const updatePriceListBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: listProps,
} as const;

export const priceListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...priceListListContract.queryProperties,
    groupId: { type: "string" },
    currencyCode: { type: "string", minLength: 3, maxLength: 3 },
    ...paginationQueryProperties,
  },
} as const;

export const groupIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1 } },
  required: ["id"],
} as const;

export const userIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { userId: { type: "string", minLength: 1 } },
  required: ["userId"],
} as const;
