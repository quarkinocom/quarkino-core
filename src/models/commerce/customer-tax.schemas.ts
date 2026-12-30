import { namedSchema } from "../named-schema.js";

/** Request/response schemas for VAT ids and customer tax profiles (M29 T29.8). */

export const vatIdValidateBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    vatId: { type: "string", minLength: 1, maxLength: 32 },
    /** Skip the memoized registry answer and ask again. */
    force: { type: "boolean" },
  },
  required: ["vatId"],
  examples: [{ vatId: "IT00000010215" }],
} as const;

export const vatIdValidateResponseSchema = {
  type: "object",
  properties: {
    vatId: { type: "string" },
    countryCode: { type: ["string", "null"] },
    /** Well-formed for its country (and, where we can, checksum-correct). */
    valid: { type: "boolean" },
    checksumVerified: { type: "boolean" },
    source: { type: "string", enum: ["format", "vies", "manual"] },
    /** True when no registry could confirm it — this alone never zero-rates. */
    unverified: { type: "boolean" },
    /** True only when the id currently qualifies for a reverse charge. */
    confirmed: { type: "boolean" },
    registeredName: { type: ["string", "null"] },
    reason: { type: "string" },
  },
  required: ["vatId", "valid", "source", "unverified", "confirmed"],
} as const;

export const customerTaxProfileResponseSchema = {
  type: "object",
  properties: {
    profile: namedSchema("TaxProfile", {
      type: "object",
      properties: {
        isBusiness: { type: "boolean" },
        businessName: { type: ["string", "null"] },
        /** Masked for a reader who may not see it in full. */
        vatId: { type: ["string", "null"] },
        vatIdCountry: { type: ["string", "null"] },
        vatIdValid: { type: ["boolean", "null"] },
        vatIdValidatedAt: { type: ["string", "null"] },
        vatIdValidationSource: { type: ["string", "null"] },
        vatIdRegisteredName: {
          type: ["string", "null"],
          description: "The name the registry returned; never what an operator typed.",
        },
        vatIdConfirmationNote: {
          type: ["string", "null"],
          description: "What an operator wrote on confirming the number by hand. Operators only.",
        },
        vatIdConfirmed: { type: "boolean" },
        taxExempt: { type: "boolean" },
        exemptionReference: { type: ["string", "null"] },
        exemptionValidUntil: { type: ["string", "null"] },
        exemptionNote: { type: ["string", "null"] },
      },
      required: ["isBusiness", "vatId", "vatIdConfirmed", "taxExempt"],
    }),
  },
  required: ["profile"],
} as const;

/** What a customer may set for themselves — never their own exemption. */
export const updateMyTaxProfileBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    isBusiness: { type: "boolean" },
    businessName: { type: ["string", "null"], maxLength: 200 },
    vatId: { type: ["string", "null"], maxLength: 32 },
  },
  examples: [{ isBusiness: true, businessName: "Acme GmbH", vatId: "DE136695976" }],
} as const;

/** An admin may additionally record an exemption certificate. */
export const updateCustomerTaxProfileBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    isBusiness: { type: "boolean" },
    businessName: { type: ["string", "null"], maxLength: 200 },
    vatId: { type: ["string", "null"], maxLength: 32 },
    taxExempt: { type: "boolean" },
    exemptionReference: { type: ["string", "null"], maxLength: 120 },
    exemptionValidUntil: { type: ["string", "null"] },
    exemptionNote: { type: ["string", "null"], maxLength: 500 },
    /** Re-ask the registry about the stored id. */
    revalidate: { type: "boolean" },
  },
} as const;

export const confirmVatIdBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    valid: { type: "boolean" },
    note: { type: ["string", "null"], maxLength: 200 },
  },
  required: ["valid"],
} as const;

export const customerIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { userId: { type: "string", minLength: 1 } },
  required: ["userId"],
} as const;
