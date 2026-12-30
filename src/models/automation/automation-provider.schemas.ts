import { PROVIDER_PURPOSES } from "../../services/automation/usage.service.js";
import { OPEN_REASON, openResponse } from "../common.schemas.js";
import { namedSchema } from "../named-schema.js";

/**
 * The admin surface for configuring an external model vendor (F-226).
 *
 * Credentials are write-only: they go in as `credentials` and come back only as the NAMES of
 * the fields that are set (`credentialFields`), the shape the carrier and notification
 * channels already have. A secret-shaped key in `settings` is refused by the service.
 */

const purposeSchema = { type: "string", enum: [...PROVIDER_PURPOSES] } as const;

export const automationProviderSchema = namedSchema("AutomationProvider", {
  type: "object",
  required: [
    "id",
    "key",
    "name",
    "providerKey",
    "purpose",
    "enabled",
    "position",
    "settings",
    "credentialFields",
    "requiredCredentialFields",
    "createdAt",
    "updatedAt",
  ],
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    providerKey: { type: "string", description: "Which registered adapter serves this row." },
    purpose: purposeSchema,
    enabled: { type: "boolean" },
    position: {
      type: "integer",
      description: "Place in the purpose's route: 0 is the primary, the rest fall back in order.",
    },
    settings: openResponse(OPEN_REASON.providerSettings),
    credentialFields: {
      type: "array",
      items: { type: "string" },
      description: "Which credential fields are set. Never the values.",
    },
    requiredCredentialFields: {
      type: "array",
      items: { type: "string" },
      description: "The fields this adapter needs before the row may be enabled.",
    },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

export const automationProviderListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { purpose: purposeSchema },
} as const;

export const automationProviderListResponseSchema = {
  type: "object",
  required: ["providers"],
  additionalProperties: false,
  properties: { providers: { type: "array", items: automationProviderSchema } },
} as const;

export const automationProviderResponseSchema = {
  type: "object",
  required: ["provider"],
  additionalProperties: false,
  properties: { provider: automationProviderSchema },
} as const;

const writableProperties = {
  key: { type: "string", minLength: 1, maxLength: 64 },
  name: { type: "string", minLength: 1, maxLength: 120 },
  providerKey: { type: "string", minLength: 1, maxLength: 64 },
  purpose: purposeSchema,
  enabled: { type: "boolean" },
  position: { type: "integer", minimum: 0, maximum: 100 },
  settings: { type: "object", additionalProperties: true },
  credentials: {
    type: "object",
    additionalProperties: { type: "string", maxLength: 4096 },
    description: "Plaintext, encrypted on write. An empty value leaves the stored one as it is.",
  },
} as const;

export const automationProviderCreateBodySchema = {
  type: "object",
  required: ["key", "name", "providerKey", "purpose"],
  additionalProperties: false,
  properties: writableProperties,
} as const;

export const automationProviderUpdateBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: writableProperties,
} as const;

export const automationProviderParamsSchema = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1 } },
} as const;

export const suggestionQualityResponseSchema = {
  type: "object",
  required: ["actions"],
  additionalProperties: false,
  properties: {
    actions: {
      type: "array",
      items: {
        type: "object",
        required: [
          "actionKey",
          "calls",
          "accepted",
          "edited",
          "discarded",
          "unknown",
          "costs",
          "currencyCode",
          "costMinorTotal",
          "costMinorPerKept",
          "leftOutCurrencies",
          "meanEditedSimilarity",
        ],
        additionalProperties: false,
        properties: {
          actionKey: { type: "string" },
          calls: { type: "integer" },
          accepted: { type: "integer" },
          edited: { type: "integer" },
          discarded: { type: "integer" },
          unknown: {
            type: "integer",
            description: "Answers nobody acted on. Counted out loud, never inferred as discards.",
          },
          costs: {
            type: "array",
            description: "What the ledger recorded, one entry per currency. Nothing converted.",
            items: {
              type: "object",
              required: ["currencyCode", "costMinorTotal", "costMinorPerKept"],
              additionalProperties: false,
              properties: {
                currencyCode: { type: "string" },
                costMinorTotal: { type: "integer" },
                costMinorPerKept: {
                  type: ["integer", "null"],
                  description:
                    "Over the answers kept (accepted + edited) among the calls priced in this " +
                    "currency; null with none.",
                },
              },
            },
          },
          currencyCode: {
            type: "string",
            description:
              "The currency of `costMinorTotal` and `costMinorPerKept`: the one the instance " +
              "reports spend in.",
          },
          costMinorTotal: {
            type: "integer",
            description:
              "`costs` converted into `currencyCode` at today's rates, without " +
              "`leftOutCurrencies`.",
          },
          costMinorPerKept: {
            type: ["integer", "null"],
            description:
              "`costMinorTotal` over the answers kept (accepted + edited) in the currencies it " +
              "counts; null with none.",
          },
          leftOutCurrencies: {
            type: "array",
            items: { type: "string" },
            description:
              "Currencies with no rate into `currencyCode`: in `costs`, in neither figure above.",
          },
          meanEditedSimilarity: { type: ["integer", "null"] },
        },
      },
    },
  },
} as const;
