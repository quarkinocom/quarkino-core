/** Request/response schemas for campaigns (M29 T29.11). */

import { paginationMetaProperties } from "../common.schemas.js";
import { defineListContract, windowSituations } from "../../utils/list-query.js";
import { paginationQueryProperties } from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** What the campaigns list can be sorted and bounded by (#544 T544.4). */
export const campaignListContract = defineListContract({
  model: "Campaign",
  sortable: { priority: "priority", key: "key", createdAt: "createdAt" },
  defaultSort: ["-priority", "key"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "name"],
  situations: {
    state: {
      description:
        "`running` now, `scheduled` for later, `ended`, or `off` (switched off, whatever its dates).",
      values: windowSituations("startsAt", "endsAt"),
    },
  },
});

export const campaignListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...campaignListContract.queryProperties, ...paginationQueryProperties },
} as const;

const KINDS = ["PERCENT", "FIXED", "PRICE_OVERRIDE"] as const;
const SCOPES = ["ALL", "CONTENT_TYPE", "TERM", "ENTRY", "PRICE_LIST"] as const;

const campaignSchema = namedSchema("Campaign", {
  type: "object",
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    discountKind: { type: "string", enum: KINDS },
    value: { type: "integer" },
    percent: { type: ["number", "null"] },
    currencyCode: { type: ["string", "null"] },
    scope: { type: "string", enum: SCOPES },
    targets: { type: "array", items: { type: "string" } },
    targetNames: {
      type: "array",
      description:
        "What each of `targets` is called, in their order: a content type's or a price list's name, " +
        "a term's name, an entry's title.",
      items: {
        type: "object",
        required: ["id", "name"],
        properties: {
          id: { type: "string" },
          name: {
            type: ["string", "null"],
            description: "Null for a record that is gone, or that the reader is not shown.",
          },
        },
      },
    },
    startsAt: { type: ["string", "null"] },
    endsAt: { type: ["string", "null"] },
    priority: { type: "integer" },
    stackable: { type: "boolean" },
    isActive: { type: "boolean" },
    badgeLabel: { type: ["string", "null"] },
    active: { type: "boolean" },
  },
  required: ["id", "key", "name", "discountKind", "value", "scope", "targetNames", "active"],
} as const);

export const campaignListResponseSchema = {
  type: "object",
  properties: { campaigns: { type: "array", items: campaignSchema }, ...paginationMetaProperties },
  required: ["campaigns", "total", "page", "pageSize"],
} as const;

export const campaignResponseSchema = {
  type: "object",
  properties: { campaign: campaignSchema },
  required: ["campaign"],
} as const;

const campaignProps = {
  name: { type: "string", minLength: 1, maxLength: 200 },
  discountKind: { type: "string", enum: KINDS },
  /** PERCENT → basis points (1000 = 10%); otherwise minor units. */
  value: { type: "integer", minimum: 0 },
  currencyCode: { type: ["string", "null"], minLength: 3, maxLength: 3 },
  scope: { type: "string", enum: SCOPES },
  targets: { type: "array", items: { type: "string" }, maxItems: 500 },
  startsAt: { type: ["string", "null"] },
  endsAt: { type: ["string", "null"] },
  priority: { type: "integer" },
  stackable: { type: "boolean" },
  isActive: { type: "boolean" },
  badgeLabel: { type: ["string", "null"], maxLength: 60 },
} as const;

export const createCampaignBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: { key: { type: "string", minLength: 1, maxLength: 64 }, ...campaignProps },
  required: ["key", "name", "discountKind", "value"],
  examples: [
    {
      key: "summer-sale",
      name: "Summer sale",
      discountKind: "PERCENT",
      value: 1500,
      badgeLabel: "-15%",
      endsAt: "2026-09-01T00:00:00.000Z",
    },
  ],
} as const;

export const updateCampaignBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: campaignProps,
} as const;

export const campaignIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1 } },
  required: ["id"],
} as const;
