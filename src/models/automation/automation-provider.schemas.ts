import {
  VERIFY_BLOCKS,
  VERIFY_REASONS,
} from "../../services/automation/provider-verify.service.js";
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

const labelled = {
  labelKey: { type: ["string", "null"], description: "Null for a word only the adapter has." },
  label: { type: "string", description: "In the request's language." },
} as const;

/** One adapter a row may name, for one purpose, with the form it asks for. */
export const automationAdapterSchema = namedSchema("AutomationAdapter", {
  type: "object",
  required: [
    "providerKey",
    "purpose",
    "labelKey",
    "label",
    "metered",
    "credentialFields",
    "settingFields",
  ],
  additionalProperties: false,
  properties: {
    providerKey: { type: "string", description: "What a row's `providerKey` names." },
    purpose: purposeSchema,
    ...labelled,
    metered: {
      type: "boolean",
      description: "Whether a call, a test included, reaches a vendor that charges for it.",
    },
    credentialFields: {
      type: "array",
      description: "The keys of `credentials`: all required, all write-only.",
      items: {
        type: "object",
        required: ["name", "labelKey", "label"],
        additionalProperties: false,
        properties: { name: { type: "string" }, ...labelled },
      },
    },
    settingFields: {
      description:
        "The keys of `settings` it reads. A value of the wrong type, range or shape is a 422, and " +
        "a row is not enabled without the required ones. Null for an adapter that declares nothing.",
      anyOf: [
        {
          type: "array",
          items: {
            type: "object",
            required: ["name", "labelKey", "label", "hintKey", "hint", "type", "kind", "required"],
            additionalProperties: false,
            properties: {
              name: { type: "string" },
              ...labelled,
              hintKey: { type: ["string", "null"] },
              hint: { type: ["string", "null"], description: "In the request's language." },
              type: { type: "string", enum: ["string", "number", "boolean"] },
              kind: { type: "string", enum: ["text", "secret", "number", "boolean", "select"] },
              required: { type: "boolean" },
              min: { type: "number" },
              max: { type: "number" },
              default: {
                type: ["string", "number", "boolean"],
                description: "What the adapter itself uses when the setting is left out.",
              },
              pattern: { type: "string" },
              patternMessageKey: { type: "string" },
            },
          },
        },
        { type: "null" },
      ],
    },
  },
} as const);

export const automationProviderListResponseSchema = {
  type: "object",
  required: ["providers", "adapters", "usageCurrency"],
  additionalProperties: false,
  properties: {
    providers: { type: "array", items: automationProviderSchema },
    adapters: {
      type: "array",
      description: "Every adapter this instance has, of the asked purpose or of all three.",
      items: automationAdapterSchema,
    },
    usageCurrency: {
      type: "string",
      description:
        "The currency of `pricePerMillionMinor`, and of the cost of every call from now on " +
        "(the setting `automation_usage_currency`).",
    },
  },
} as const;

/** The answer of a try: a channel's `verify`, and whether it was charged for. */
export const automationProviderVerifyResponseSchema = {
  type: "object",
  required: ["ok", "billed", "blockedBy", "reason", "error", "correlationId"],
  additionalProperties: false,
  properties: {
    ok: { type: "boolean" },
    billed: {
      type: "boolean",
      description: "Whether this try was charged for, as far as the vendor said.",
    },
    blockedBy: {
      type: ["string", "null"],
      enum: [...VERIFY_BLOCKS, null],
      description: "What stopped it before the vendor was called; null when it was called.",
    },
    reason: {
      type: ["string", "null"],
      enum: [...VERIFY_REASONS, null],
      description: "What went wrong at the vendor; null when nothing did, or it was not called.",
    },
    error: {
      type: ["string", "null"],
      description: "The same in words, in the request's language. Never the vendor's own.",
    },
    correlationId: {
      type: ["string", "null"],
      description: "What finds the log line of a try that failed at the vendor.",
    },
  },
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
