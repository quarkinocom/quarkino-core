/** JSON schemas for the payment-method (path) admin API + public list (T29.25). */
import {
  OPEN_REASON,
  openResponse,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** What the payment methods list can be sorted and bounded by (#544 T544.4). */
export const paymentMethodListContract = defineListContract({
  model: "PaymentMethod",
  sortable: { sortOrder: "sortOrder", createdAt: "createdAt" },
  defaultSort: ["sortOrder", "createdAt"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "title"],
});

const paymentMethodSchema = namedSchema("PaymentMethod", {
  type: "object",
  required: ["id", "key", "title", "providerKey", "enabled", "configured", "missingFields"],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    title: { type: "string" },
    displayTitle: { type: ["string", "null"] },
    description: { type: ["string", "null"] },
    providerKey: { type: "string" },
    isOffline: { type: "boolean" },
    enabled: { type: "boolean" },
    currencyCodes: { type: "array", items: { type: "string" } },
    logoAssetId: { type: ["string", "null"] },
    settings: openResponse(OPEN_REASON.providerSettings),
    credentialFields: { type: "array", items: { type: "string" } },
    configured: {
      type: "boolean",
      description:
        "It holds every credential and setting its provider requires. A method that does not is " +
        "saved, and never offered to a payer. False too when the build no longer has its provider.",
    },
    missingFields: {
      type: "array",
      items: { type: "string", examples: ["credentials.merchant_id"] },
      description:
        "The required fields it does not hold, as places in the body: `credentials.<key>` or " +
        "`settings.<key>`.",
    },
    sortOrder: { type: "integer" },
    transactionCount: { type: "integer" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
    deletedAt: { type: ["string", "null"] },
  },
} as const);

export const paymentMethodResponseSchema = {
  type: "object",
  required: ["method"],
  properties: { method: paymentMethodSchema },
} as const;

/** One field of a provider's configuration, as the panel draws it (#157). */
const providerFieldSchema = {
  type: "object",
  required: ["key", "labelKey", "label", "required", "type"],
  properties: {
    key: { type: "string" },
    labelKey: { type: "string" },
    label: { type: "string" },
    required: {
      type: "boolean",
      description: "A method without it is not offered to a payer.",
    },
    type: { type: "string", enum: ["text", "multiline", "url", "boolean"] },
  },
} as const;

export const paymentMethodListResponseSchema = {
  type: "object",
  required: ["methods", "total", "page", "pageSize"],
  properties: {
    methods: { type: "array", items: paymentMethodSchema },
    // The installed payment providers — bounded by the build, never paginated.
    providers: {
      type: "array",
      items: {
        type: "object",
        required: [
          "key",
          "label",
          "labelKey",
          "localizedLabel",
          "credentialFields",
          "settingFields",
          "registrations",
          "supportsRefund",
        ],
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          labelKey: { type: "string" },
          localizedLabel: { type: "string", description: "`labelKey` in the request's language." },
          credentialFields: {
            description:
              "The secrets a method of this provider holds, write-only; an empty list for none, " +
              "null for a provider that declares nothing.",
            anyOf: [{ type: "array", items: providerFieldSchema }, { type: "null" }],
          },
          settingFields: {
            description: "The non-secret `settings` keys it reads; null where it declares nothing.",
            anyOf: [{ type: "array", items: providerFieldSchema }, { type: "null" }],
          },
          registrations: {
            description:
              "What the shop registers with the gateway before it works: `server_ip` (the address " +
              "this server calls from), `callback_domain` (the domain a payer comes back to). An " +
              "empty list for nothing, null where the gateway's documentation does not say.",
            anyOf: [
              { type: "array", items: { type: "string", examples: ["server_ip"] } },
              { type: "null" },
            ],
          },
          supportsRefund: {
            type: "boolean",
            description:
              "Whether an order's refund is asked of this provider. False: a person gives the money " +
              "back and records it. `offline` takes the refund and moves no money: a person does.",
          },
        },
      },
    },
    ...paginationMetaProperties,
  },
} as const;

export const paymentMethodListQuerySchema = {
  type: "object",
  properties: {
    ...paymentMethodListContract.queryProperties,
    offline: { type: "boolean" },
    trashed: {
      type: "boolean",
      description:
        "`true` answers ONLY the trashed methods, so its `total` is the size of the trash; left out " +
        "or `false`, only the live ones. Never both together.",
    },
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

export const paymentMethodIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

const credentialsSchema = {
  type: "object",
  additionalProperties: { type: "string" },
} as const;

export const paymentMethodCreateBodySchema = {
  type: "object",
  required: ["key", "title", "providerKey"],
  properties: {
    key: { type: "string", minLength: 1, maxLength: 64 },
    title: { type: "string", minLength: 1, maxLength: 200 },
    displayTitle: { type: ["string", "null"], maxLength: 200 },
    description: { type: ["string", "null"], maxLength: 2000 },
    providerKey: { type: "string", minLength: 1, maxLength: 64 },
    isOffline: { type: "boolean" },
    enabled: { type: "boolean" },
    currencyCodes: { type: "array", items: { type: "string", minLength: 3, maxLength: 3 } },
    logoAssetId: { type: ["string", "null"] },
    settings: openResponse(OPEN_REASON.providerSettings),
    credentials: credentialsSchema,
    sortOrder: { type: "integer" },
  },
  additionalProperties: false,
} as const;

export const paymentMethodUpdateBodySchema = {
  type: "object",
  minProperties: 1,
  properties: paymentMethodCreateBodySchema.properties,
  additionalProperties: false,
} as const;

export const checkoutPaymentMethodsResponseSchema = {
  type: "object",
  required: ["methods"],
  properties: {
    methods: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "key", "title", "providerKey"],
        properties: {
          id: { type: "string" },
          key: { type: "string" },
          title: { type: "string" },
          displayTitle: { type: ["string", "null"] },
          providerKey: { type: "string" },
          isOffline: { type: "boolean" },
          logoAssetId: { type: ["string", "null"] },
        },
      },
    },
  },
} as const;

export const checkoutPaymentMethodsQuerySchema = {
  type: "object",
  properties: { currency: { type: "string", minLength: 3, maxLength: 3 } },
  additionalProperties: false,
} as const;
