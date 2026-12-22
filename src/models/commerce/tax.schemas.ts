/** Request/response schemas for tax administration (M29 T29.6). */

import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { TAX_TREATMENT_KINDS } from "../../services/commerce/tax/treatment.js";
import { SUPPLY_KINDS } from "../../services/commerce/tax/place-of-supply.js";

/** What the tax classes list can be sorted and bounded by (#544 T544.4). */
export const taxClassListContract = defineListContract({
  model: "TaxClass",
  sortable: { sortOrder: "sortOrder", key: "key", createdAt: "createdAt" },
  defaultSort: ["sortOrder", "key"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "name"],
});

/** What the tax zones list can be sorted and bounded by (#544 T544.4). */
export const taxZoneListContract = defineListContract({
  model: "TaxZone",
  sortable: { priority: "priority", key: "key", createdAt: "createdAt" },
  defaultSort: ["-priority", "key"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "name"],
});

/** What the tax rates list can be sorted and bounded by (#544 T544.4). */
export const taxRateListContract = defineListContract({
  model: "TaxRate",
  sortable: { validFrom: "validFrom", priority: "priority", createdAt: "createdAt" },
  defaultSort: ["-validFrom", "-priority"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["name"],
});

export const taxClassListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...taxClassListContract.queryProperties, ...paginationQueryProperties },
} as const;

export const taxZoneListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...taxZoneListContract.queryProperties, ...paginationQueryProperties },
} as const;

const componentSchema = {
  type: "object",
  properties: {
    key: { type: "string", minLength: 1 },
    label: { type: "string" },
    percent: { type: "number", minimum: 0, maximum: 100 },
    compound: { type: "boolean" },
    // ADD_ON is borne by the buyer; WITHHOLDING is deducted from the seller's
    // proceeds and never added to the price.
    kind: { type: "string", enum: ["ADD_ON", "WITHHOLDING"] },
    priority: { type: "number" },
  },
  required: ["key", "percent"],
} as const;

export const taxClassSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    kind: { type: "string", enum: ["STANDARD", "REDUCED", "ZERO", "EXEMPT"] },
    isDefault: { type: "boolean" },
    sortOrder: { type: "number" },
    isActive: { type: "boolean" },
  },
  required: ["id", "key", "name", "kind", "isDefault", "isActive"],
} as const;

export const taxClassListResponseSchema = {
  type: "object",
  properties: {
    classes: {
      type: "array",
      items: taxClassSchema,
    },
    ...paginationMetaProperties,
  },
  required: ["classes", "total", "page", "pageSize"],
} as const;

export const taxZoneSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    countryCodes: { type: "array", items: { type: "string" } },
    regionCodes: { type: "array", items: { type: "string" } },
    postcodePrefixes: { type: "array", items: { type: "string" } },
    priority: { type: "number" },
    isDefault: { type: "boolean" },
  },
  required: ["id", "key", "name", "countryCodes", "priority", "isDefault"],
} as const;

export const taxZoneListResponseSchema = {
  type: "object",
  properties: {
    zones: {
      type: "array",
      items: taxZoneSchema,
    },
    ...paginationMetaProperties,
  },
  required: ["zones", "total", "page", "pageSize"],
} as const;

export const taxRateSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    taxClassKey: { type: "string" },
    taxZoneKey: { type: "string" },
    components: { type: "array", items: componentSchema },
    // The summed rate, compounds included — what the admin actually reads.
    effectivePercent: { type: "number" },
    validFrom: { type: "string" },
    validTo: { type: ["string", "null"] },
    isActive: { type: "boolean" },
    priority: { type: "number" },
  },
  required: ["id", "name", "taxClassKey", "taxZoneKey", "components", "validFrom"],
} as const;

export const taxRateListResponseSchema = {
  type: "object",
  properties: {
    rates: {
      type: "array",
      items: taxRateSchema,
    },
    ...paginationMetaProperties,
  },
  required: ["rates", "total", "page", "pageSize"],
} as const;

export const taxWriteAckSchema = {
  type: "object",
  properties: { id: { type: "string" }, key: { type: "string" }, name: { type: "string" } },
  required: ["id"],
} as const;

export const createTaxClassBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string", minLength: 1, maxLength: 64 },
    name: { type: "string", minLength: 1, maxLength: 200 },
    kind: { type: "string", enum: ["STANDARD", "REDUCED", "ZERO", "EXEMPT"] },
    isDefault: { type: "boolean" },
    sortOrder: { type: "integer" },
  },
  required: ["key", "name"],
  examples: [{ key: "standard", name: "Standard rate", isDefault: true }],
} as const;

export const updateTaxClassBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 200 },
    kind: { type: "string", enum: ["STANDARD", "REDUCED", "ZERO", "EXEMPT"] },
    isDefault: { type: "boolean" },
    sortOrder: { type: "integer" },
    isActive: { type: "boolean" },
  },
} as const;

const zoneProps = {
  key: { type: "string", minLength: 1, maxLength: 64 },
  name: { type: "string", minLength: 1, maxLength: 200 },
  countryCodes: { type: "array", items: { type: "string", minLength: 2, maxLength: 2 } },
  regionCodes: { type: "array", items: { type: "string", minLength: 1 } },
  postcodePrefixes: { type: "array", items: { type: "string", minLength: 1 } },
  priority: { type: "integer" },
  isDefault: { type: "boolean" },
} as const;

export const createTaxZoneBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: zoneProps,
  required: ["key", "name"],
  examples: [{ key: "it", name: "Italy", countryCodes: ["IT"] }],
} as const;

export const updateTaxZoneBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: {
    name: zoneProps.name,
    countryCodes: zoneProps.countryCodes,
    regionCodes: zoneProps.regionCodes,
    postcodePrefixes: zoneProps.postcodePrefixes,
    priority: zoneProps.priority,
    isDefault: zoneProps.isDefault,
  },
} as const;

export const createTaxRateBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    taxClassKey: { type: "string", minLength: 1 },
    taxZoneKey: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1, maxLength: 200 },
    components: { type: "array", items: componentSchema, minItems: 1 },
    validFrom: { type: "string" },
    validTo: { type: ["string", "null"] },
    isActive: { type: "boolean" },
    priority: { type: "integer" },
  },
  required: ["taxClassKey", "taxZoneKey", "name", "components"],
  examples: [
    {
      taxClassKey: "standard",
      taxZoneKey: "it",
      name: "Italian VAT",
      components: [{ key: "vat", label: "VAT", percent: 22 }],
      validFrom: "2026-01-01T00:00:00.000Z",
    },
  ],
} as const;

export const updateTaxRateBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 200 },
    components: { type: "array", items: componentSchema, minItems: 1 },
    validFrom: { type: "string" },
    validTo: { type: ["string", "null"] },
    isActive: { type: "boolean" },
    priority: { type: "integer" },
  },
} as const;

export const taxRateQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...taxRateListContract.queryProperties,
    classKey: { type: "string" },
    zoneKey: { type: "string" },
    ...paginationQueryProperties,
  },
} as const;

/**
 * Previewing what the engine would charge (#953).
 *
 * 🔴 The five original fields could not express an answer. The endpoint's own
 * acceptance criterion asks it to return the same rate **and treatment** the
 * checkout engine would apply, and there was no customer, no supply kind and no
 * shop type to pass — so for every zero-rated case it reported a rate the
 * engine will not charge. An Italian shop previewing a German business customer
 * was told 19%; the invoice said 0%.
 *
 * ## Why a CUSTOMER id, and not a business flag plus a VAT id
 *
 * The issue offers both. A hypothetical buyer is the tempting one — "what would
 * happen for a German business?" — and it is the one that reintroduces the
 * defect one step further along. Whether a VAT id zero-rates a sale depends on
 * it being **confirmed**, which is a state a stored profile carries and a query
 * string cannot: honouring `vatId=DE123` would mean either a live registry call
 * from a preview GET — a metered external request behind an operator's idle
 * click — or inventing a confirmation, which would report `reverse_charge` for
 * an id the engine would refuse. Reporting a treatment the engine will not
 * apply is exactly what this issue is about.
 *
 * So the preview answers for a REAL customer, which is also the question an
 * operator actually opens it with: *why was this person's invoice zero-rated?*
 */
export const taxResolveQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    classKey: { type: "string" },
    country: { type: "string", minLength: 2, maxLength: 2 },
    region: { type: "string" },
    postcode: { type: "string" },
    at: { type: "string" },
    /** The buyer whose profile, group and confirmed VAT id decide the treatment. */
    userId: { type: "string", maxLength: 64 },
    /** What is being supplied: a digital supply is taxed where the customer is. */
    supplyKind: { type: "string", enum: SUPPLY_KINDS },
    /**
     * Where a service supplied in person is performed, when it is tied to a
     * place (#1322): two letters. Read for `SERVICE_IN_PERSON` alone.
     */
    performedIn: { type: "string", minLength: 2, maxLength: 2, pattern: "^[A-Za-z]{2}$" },
    /** The shop content type whose sale rules apply (origin country, behaviour). */
    typeKey: { type: "string", maxLength: 128 },
    /**
     * A second item of evidence of where the customer is (#1317): the country
     * an edge would report for the request. `country` is the first, and counts
     * once. Read only for a supply taxed where the customer is.
     */
    ipCountry: { type: "string", minLength: 2, maxLength: 2, pattern: "^[A-Za-z]{2}$" },
  },
} as const;

export const taxResolveResponseSchema = {
  type: "object",
  properties: {
    classKey: { type: "string" },
    zoneKey: { type: ["string", "null"] },
    zoneLevel: { type: ["string", "null"] },
    /**
     * The rate BEFORE treatment, resolved at the place of supply below — which
     * is not always the address in the query: a digital supply is taxed where
     * the customer is. `treatment.zeroRated` says whether any of it is charged.
     */
    rate: {
      type: ["object", "null"],
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        components: { type: "array", items: componentSchema },
        validFrom: { type: "string" },
        validTo: { type: ["string", "null"] },
      },
    },
    /**
     * What the engine would actually do (#953), from `resolveTaxContext` — the
     * same function checkout calls, so the two cannot reach different answers.
     */
    treatment: {
      type: "object",
      required: ["kind", "zeroRated", "reverseCharge"],
      properties: {
        kind: { type: "string", enum: [...TAX_TREATMENT_KINDS] },
        /** 🔴 The headline: true means nothing is charged, whatever `rate` says. */
        zeroRated: { type: "boolean" },
        zeroRatedReason: { type: ["string", "null"] },
        reverseCharge: { type: "boolean" },
        noteKey: { type: ["string", "null"] },
        exemptionReference: { type: ["string", "null"] },
        /**
         * Why a reverse charge was NOT applied to a sale that otherwise looked
         * like one — the answer to the support question this endpoint exists
         * for, and the one a bare rate could never give.
         */
        reverseChargeDenied: { type: ["string", "null"] },
        certificateExpired: { type: "boolean" },
      },
    },
    /** WHERE the engine taxes this, and which address decided it. */
    place: {
      type: "object",
      properties: {
        countryCode: { type: ["string", "null"] },
        regionCode: { type: ["string", "null"] },
        postcode: { type: ["string", "null"] },
        basisUsed: { type: "string" },
        reason: { type: "string" },
      },
    },
    /**
     * The evidence of where the customer is, as it was weighed (#1317): every
     * item, how many agreed, and whether the shop's rule was met. The same
     * record an order freezes.
     */
    evidence: {
      type: "object",
      required: ["policy", "items", "countryCode", "agreeing", "conflict", "satisfied"],
      properties: {
        policy: { type: "string", enum: ["require_two_matching", "prefer_billing"] },
        items: {
          type: "array",
          items: {
            type: "object",
            required: ["source", "countryCode"],
            properties: {
              source: {
                type: "string",
                enum: ["billingCountry", "shippingCountry", "ipCountry", "paymentCountry"],
              },
              countryCode: { type: "string" },
            },
          },
        },
        countryCode: { type: ["string", "null"] },
        agreeing: { type: "integer" },
        conflict: { type: "boolean" },
        satisfied: { type: "boolean" },
      },
    },
    /**
     * 🔴 `NONE` means the shop charges no tax for this type at all, and then
     * `rate.components` is empty however many rates are configured. Without
     * this field an empty component list has two indistinguishable readings —
     * "no rate is configured here" and "this shop does not charge tax".
     */
    behavior: { type: "string", enum: ["NONE", "INCLUSIVE", "EXCLUSIVE"] },
    /** Echoed, because it changes the answer and defaults when omitted. */
    supplyKind: { type: "string" },
    /**
     * Echoed for the same reason, and it is the easier one to omit by accident:
     * with no `typeKey` the engine answers for the instance-wide defaults, not
     * for any shop a real sale goes through — so a preview that names no type
     * can disagree with checkout while both are right.
     */
    typeKey: { type: ["string", "null"] },
    /** What was known about the buyer — null when no customer was named. */
    buyer: {
      type: ["object", "null"],
      properties: {
        isBusiness: { type: "boolean" },
        vatIdCountry: { type: ["string", "null"] },
        vatIdValid: { type: ["boolean", "null"] },
        vatIdSource: { type: ["string", "null"] },
        vatIdUnverified: { type: ["boolean", "null"] },
      },
    },
  },
  required: ["classKey", "treatment", "place", "supplyKind", "behavior"],
} as const;

export const taxIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1 } },
  required: ["id"],
} as const;
