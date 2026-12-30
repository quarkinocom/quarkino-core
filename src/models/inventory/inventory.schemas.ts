/** Request/response schemas for the stock vocabulary (M38 T38.3a). */

import { InventoryItemState } from "../../generated/prisma/enums.js";
import { openResponse } from "../common.schemas.js";
import { assetSchema } from "../media/media.schemas.js";
import { productImageSchema } from "../catalog/catalog-public.schemas.js";
import { namedSchema } from "../named-schema.js";

/** What a stock reason is called to a reader (#212). */
export const reasonLabelProperties = {
  label: {
    type: "string",
    description:
      "What to show: the shipped name in the request's language, or the operator's own word.",
  },
  labelKey: { type: ["string", "null"], description: "Null for a word of the operator's own." },
} as const;

const reasonSchema = namedSchema("InventoryReason", {
  type: "object",
  properties: {
    id: { type: "string" },
    kind: { type: "string" },
    key: { type: "string" },
    name: { type: "string", description: "The stored word: what an edit sends back." },
    ...reasonLabelProperties,
    isSystem: { type: "boolean" },
    isActive: { type: "boolean" },
    sortOrder: { type: "integer" },
  },
  required: ["id", "kind", "key", "name", "label", "labelKey", "isSystem", "isActive", "sortOrder"],
} as const);

/**
 * Deliberately NOT paginated (#531).
 *
 * A reason list is a closed vocabulary an operator keeps in their head — a
 * dozen rows, not a data set — and the picker that renders it needs all of it
 * at once. Paginating would let a caller ask for page 2 of an answer that is
 * meaningless split, which is the same ruling the customer-group membership
 * list already carries.
 */
export const stockReasonListResponseSchema = {
  type: "object",
  properties: { reasons: { type: "array", items: reasonSchema } },
  required: ["reasons"],
} as const;

export const stockReasonResponseSchema = {
  type: "object",
  properties: { reason: reasonSchema },
  required: ["reason"],
} as const;

/** The six kinds, so an admin picker has one source rather than a copy. */
export const movementKindListResponseSchema = {
  type: "object",
  properties: {
    kinds: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          sign: { type: "string", enum: ["in", "out", "either"] },
          label: { type: "string", description: "Its name, in the request's language." },
          labelKey: { type: "string" },
          meaning: { type: "string", description: "In the request's language." },
          meaningKey: { type: "string" },
        },
        required: ["key", "sign", "label", "labelKey", "meaning", "meaningKey"],
      },
    },
  },
  required: ["kinds"],
} as const;

export const stockReasonListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    kind: { type: "string", maxLength: 32 },
    includeInactive: { type: "boolean" },
  },
} as const;

export const createStockReasonBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "key", "name"],
  properties: {
    kind: { type: "string", minLength: 1, maxLength: 32 },
    key: { type: "string", minLength: 1, maxLength: 64 },
    name: { type: "string", minLength: 1, maxLength: 120 },
    sortOrder: { type: "integer", minimum: 0, maximum: 10000 },
    isActive: { type: "boolean" },
  },
} as const;

/**
 * `kind` and `key` are absent on purpose: both are refused by the service if
 * they differ from what is stored, and a body schema that accepted them would
 * invite a caller to try. What an operator may change is the wording, the
 * order, and whether it still appears in the picker.
 */
export const updateStockReasonBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 120 },
    sortOrder: { type: "integer", minimum: 0, maximum: 10000 },
    isActive: { type: "boolean" },
  },
} as const;

export const stockReasonIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

/**
 * The public verification answer (M38 T38.2b).
 *
 * Every field but `serial` is optional, because which of them appears is the
 * instance's decision. A caller cannot infer from an absent field whether the
 * shop declined to disclose it or the piece has no value for it — and that
 * ambiguity is deliberate.
 */
export const serialVerificationResponseSchema = {
  type: "object",
  properties: {
    serial: { type: "string" },
    productTitle: { type: "string" },
    condition: { type: ["string", "null"] },
    acquiredAt: { type: ["string", "null"] },
    state: { type: "string", enum: Object.values(InventoryItemState) },
  },
  required: ["serial"],
  additionalProperties: false,
} as const;

/**
 * Registering a warranty (M67 T67.6, #252).
 *
 * The order reference is REQUIRED, and that is the security decision made
 * visible in the contract: registering on a serial alone would be a serial
 * oracle, and a rate limit slows enumeration rather than preventing it.
 */
export const warrantyRegistrationBodySchema = {
  type: "object",
  properties: {
    serial: { type: "string", minLength: 1, maxLength: 120 },
    orderReference: { type: "string", minLength: 1, maxLength: 120 },
    email: { type: "string", format: "email", maxLength: 320 },
  },
  required: ["serial", "orderReference", "email"],
  additionalProperties: false,
} as const;

/**
 * 🔒 What the customer is told, and the fields that are conspicuously absent.
 *
 * `acquiredAt`, `acquisitionCostMinor` and `condition` are the shop's own
 * provenance — cost above all, because it is the buying price. The schema is
 * `additionalProperties: false`, so a future handler that started returning one
 * would fail serialisation rather than leak it.
 */
export const warrantyRegistrationResponseSchema = {
  type: "object",
  properties: {
    serial: { type: "string" },
    coverStartsAt: { type: "string" },
    coverEndsAt: { type: "string" },
    months: { type: "integer" },
  },
  required: ["serial", "coverStartsAt", "coverEndsAt", "months"],
  additionalProperties: false,
} as const;

/** The operator's lookup: everything, because they are entitled to it. */
export const serialLookupResponseSchema = {
  type: "object",
  properties: {
    item: {
      type: "object",
      properties: {
        id: { type: "string" },
        serial: { type: "string" },
        state: { type: "string", enum: Object.values(InventoryItemState) },
        condition: { type: ["string", "null"] },
        acquiredAt: { type: ["string", "null"] },
        // Absent unless the caller holds `inventory_cost.view` (F-073).
        acquisitionCostMinor: { type: ["integer", "null"] },
        // Beside it, and absent with it (#348). Null on a cost recorded before
        // costs had a currency: the instance's own.
        acquisitionCurrencyCode: { type: ["string", "null"] },
        note: { type: ["string", "null"] },
        productUnitId: { type: "string" },
        productUnit: {
          type: "object",
          properties: {
            code: { type: ["string", "null"] },
            translationGroupId: { type: "string" },
          },
          required: ["translationGroupId"],
        },
        orderLines: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              orderId: { type: "string" },
              order: {
                type: "object",
                properties: {
                  orderNumber: { type: "string" },
                  createdAt: { type: "string" },
                },
                required: ["orderNumber"],
              },
            },
            required: ["id", "orderId"],
          },
        },
      },
      required: ["id", "serial", "state", "productUnitId"],
    },
  },
  required: ["item"],
} as const;

export const serialParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["serial"],
  properties: { serial: { type: "string", minLength: 1, maxLength: 128 } },
} as const;

/** Joining a waitlist (M38 T38.6a). */
export const joinWaitlistBodySchema = {
  type: "object",
  additionalProperties: false,
  // `email` may be left out by a signed-in caller: their account's address is
  // taken, and an account with none (made by a phone number) waits as the
  // account. A guest who leaves it out is 422 `inventory.waitlist_email_required`.
  required: ["consent"],
  // One or the other. A storefront has the product's id from its page, and a
  // unit's only where it lists the units (#1278).
  oneOf: [{ required: ["productUnitId"] }, { required: ["productEntryId"] }],
  properties: {
    productUnitId: { type: "string", minLength: 1, maxLength: 64 },
    /**
     * The product, by its entry id: the waitlist of its own unit. No public
     * response carries a unit id, so this is how a product page joins.
     */
    productEntryId: { type: "string", minLength: 1, maxLength: 64 },
    email: { type: "string", format: "email", maxLength: 320 },
    /**
     * Explicit and required. The row IS the consent record, so a join without
     * it is not a subscription anybody could later justify holding.
     */
    consent: { type: "boolean", const: true },
  },
} as const;

/**
 * The join reply says nothing about whether the address was already on the
 * list — see `services/inventory/waitlist.ts`. It is the same body either way.
 */
export const joinWaitlistResponseSchema = {
  type: "object",
  properties: { ok: { type: "boolean" } },
  required: ["ok"],
  additionalProperties: false,
} as const;

export const unsubscribeParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["token"],
  properties: { token: { type: "string", minLength: 1, maxLength: 128 } },
} as const;

/** A product's unit, as an operator sees it (#1280). */
export const adminUnitSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "id",
    "organizationId",
    "code",
    "isImplicit",
    "position",
    "availability",
    "quantity",
    "tracksQuantity",
    "lowStockThreshold",
    "stopSellThreshold",
    "maxPerOrder",
    "retiredAt",
    "optionValues",
    "saleFrom",
    "saleTo",
    "heightMm",
    "widthMm",
    "lengthMm",
    "weightGrams",
  ],
  properties: {
    id: { type: "string" },
    organizationId: {
      type: "string",
      description:
        "The organisation the stock is in. Its locations are the ones a transfer of this unit " +
        "takes (`GET /admin/inventory/locations`).",
    },
    code: { type: ["string", "null"] },
    /** The unit the product itself is, minted with it; false on a variant (M79). */
    isImplicit: { type: "boolean" },
    position: { type: "integer" },
    availability: { type: "string", enum: ["in_stock", "reserved", "sold"] },
    /** The balance the ledger derives, in the unit of measure's smallest increment. */
    quantity: { type: "integer" },
    tracksQuantity: { type: "boolean" },
    /** Warn at or below this; null never warns. */
    lowStockThreshold: { type: ["integer", "null"] },
    /** Stop selling at or below this; null never stops. */
    stopSellThreshold: { type: ["integer", "null"] },
    /** The most one order may take of it; null is no cap. */
    maxPerOrder: { type: ["integer", "null"] },
    /** When the unit was retired (M79): kept for what was sold under it, offered to nobody. */
    retiredAt: { type: ["string", "null"], format: "date-time" },
    /** The combination a variant is, by option field key; empty on a product's own unit. */
    optionValues: openResponse(
      "a variant's option values are keyed by the option fields of its product type, which operators define at runtime",
    ),
    /** The days it is sold between, `YYYY-MM-DD`; null leaves that side open. */
    saleFrom: { type: ["string", "null"] },
    saleTo: { type: ["string", "null"] },
    heightMm: { type: ["integer", "null"] },
    widthMm: { type: ["integer", "null"] },
    lengthMm: { type: ["integer", "null"] },
    weightGrams: { type: ["integer", "null"] },
  },
} as const;

/**
 * A product's unit: the `ProductUnit` component (#20). Kept beside `adminUnitSchema`, which the
 * stocktake's line spreads, so the component's `$id` never travels with a copy.
 */
export const productUnitComponentSchema = { $id: "ProductUnit", ...adminUnitSchema } as const;

/** A unit, by reference to the `ProductUnit` component. */
const productUnitRef = { $ref: "ProductUnit#" } as const;

/** A variant's option values: one chosen value per option field of the product type. */
const optionValuesBodySchema = {
  type: "object",
  maxProperties: 16,
  additionalProperties: { type: "string", minLength: 1, maxLength: 191 },
} as const;

const unitDimensionProperties = {
  heightMm: { type: ["integer", "null"], minimum: 0, maximum: 10_000_000 },
  widthMm: { type: ["integer", "null"], minimum: 0, maximum: 10_000_000 },
  lengthMm: { type: ["integer", "null"], minimum: 0, maximum: 10_000_000 },
  weightGrams: { type: ["integer", "null"], minimum: 0, maximum: 100_000_000 },
} as const;

/** A new variant (M79 T79.3). */
export const createVariantBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["optionValues"],
  properties: {
    optionValues: optionValuesBodySchema,
    /** Unique among an organisation's units on sale; empty or null leaves it without one. */
    code: { type: ["string", "null"], maxLength: 64 },
    position: { type: "integer", minimum: 0, maximum: 100_000 },
    tracksQuantity: { type: "boolean" },
    ...unitDimensionProperties,
  },
  examples: [{ optionValues: { size: "m", colour: "black" }, code: "SHIRT-M-BLK" }],
} as const;

/** What an operator may change on a unit (M79 T79.3). At least one. */
export const patchUnitBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    optionValues: optionValuesBodySchema,
    code: { type: ["string", "null"], maxLength: 64 },
    position: { type: "integer", minimum: 0, maximum: 100_000 },
    tracksQuantity: { type: "boolean" },
    saleFrom: { type: ["string", "null"], minLength: 10, maxLength: 10 },
    saleTo: { type: ["string", "null"], minLength: 10, maxLength: 10 },
    ...unitDimensionProperties,
  },
  examples: [{ code: "SHIRT-M-BLK", position: 2 }],
} as const;

export const retireUnitBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["reason"],
  properties: { reason: { type: "string", minLength: 1, maxLength: 500 } },
  examples: [{ reason: "The supplier stopped making this colour." }],
} as const;

export const adminUnitListResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["units"],
  properties: { units: { type: "array", items: productUnitRef } },
} as const;

export const adminUnitResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["unit"],
  properties: { unit: productUnitRef },
} as const;

/**
 * The images of one value of a product's option (#1347): every variant with the
 * value shows them, in this order.
 */
const optionImagesSchema = {
  type: "object",
  additionalProperties: false,
  required: ["option", "value", "images"],
  properties: {
    option: { type: "string" },
    value: { type: "string" },
    images: { type: "array", items: assetSchema },
  },
} as const;

/** Every value of a product's options that has images, by option then value. */
export const optionImagesResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["optionImages"],
  properties: { optionImages: { type: "array", items: optionImagesSchema } },
} as const;

/** One value's images, replaced whole: in this order, and none when the list is empty. */
export const setOptionImagesBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["option", "value", "assetIds"],
  properties: {
    option: { type: "string", minLength: 1, maxLength: 64 },
    value: { type: "string", minLength: 1, maxLength: 191 },
    assetIds: {
      type: "array",
      maxItems: 20,
      uniqueItems: true,
      items: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
  examples: [{ option: "colour", value: "red", assetIds: ["clx0asset1", "clx0asset2"] }],
} as const;

/** The product whose units are listed: an entry of the product type. */
export const productUnitsParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["entryId"],
  properties: { entryId: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

export const productUnitIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

/**
 * A unit's stock thresholds (#1280). Either or both; `null` clears one. Whole,
 * non-negative numbers in the unit of measure's smallest increment, the
 * ledger's own measure.
 */
export const unitThresholdsBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    lowStockThreshold: { type: ["integer", "null"], minimum: 0, maximum: 1_000_000_000 },
    stopSellThreshold: { type: ["integer", "null"], minimum: 0, maximum: 1_000_000_000 },
    maxPerOrder: {
      type: ["integer", "null"],
      minimum: 1,
      maximum: 999,
      description:
        "The most one order may take of the unit, said to the buyer as `maxPerOrder`; null clears it.",
    },
  },
} as const;

/**
 * Stock recorded for one unit (M79 T79.4). The reason says which kind of
 * movement it is; the sign says which way.
 */
export const stockAdjustBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["quantity", "reasonKey"],
  properties: {
    /** Positive brings stock in, negative takes it out; never zero. */
    quantity: { type: "integer", minimum: -1_000_000, maximum: 1_000_000 },
    reasonKey: { type: "string", minLength: 1, maxLength: 64 },
    stockLocationId: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description: "Where the stock is; the organisation's default location when left out.",
    },
    note: { type: ["string", "null"], maxLength: 500 },
  },
  examples: [{ quantity: 5, reasonKey: "delivery", note: "Delivery note 4471." }],
} as const;

/** `POST /admin/inventory/transfers` (#132). */
export const stockTransferBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["productUnitId", "fromLocationId", "toLocationId", "quantity"],
  properties: {
    productUnitId: { type: "string", minLength: 1, maxLength: 64 },
    fromLocationId: { type: "string", minLength: 1, maxLength: 64 },
    toLocationId: { type: "string", minLength: 1, maxLength: 64 },
    quantity: { type: "integer", minimum: 1, maximum: 1_000_000 },
    note: { type: ["string", "null"], maxLength: 500 },
  },
  examples: [
    { productUnitId: "cl_unit", fromLocationId: "cl_a", toLocationId: "cl_b", quantity: 4 },
  ],
} as const;

export const stockTransferResponseSchema = {
  type: "object",
  required: ["transfer"],
  properties: {
    transfer: {
      type: "object",
      required: ["id", "productUnitId", "fromLocationId", "toLocationId", "quantity", "balances"],
      properties: {
        id: { type: "string", description: "The document both movements cite." },
        productUnitId: { type: "string" },
        fromLocationId: { type: "string" },
        toLocationId: { type: "string" },
        quantity: { type: "integer" },
        balances: {
          type: "object",
          required: ["from", "to"],
          description: "What each location holds of the unit after the transfer.",
          properties: { from: { type: "integer" }, to: { type: "integer" } },
        },
      },
    },
  },
} as const;

/** `GET /admin/inventory/items/{serial}/warranty` (#8: F-215). */
export const adminWarrantyResponseSchema = {
  type: "object",
  required: ["warranty"],
  properties: {
    warranty: {
      type: "object",
      required: ["id", "email", "orderId", "startsAt", "endsAt", "months", "registeredAt"],
      properties: {
        id: { type: "string" },
        email: { type: "string" },
        orderId: { type: "string" },
        startsAt: { type: "string", format: "date-time" },
        endsAt: { type: "string", format: "date-time" },
        months: { type: "integer" },
        registeredAt: { type: "string", format: "date-time" },
      },
    },
  },
} as const;

/** `GET /admin/inventory/locations` (#172): where stock can be held and moved between. */
const stockLocationSchema = {
  type: "object",
  required: ["id", "organizationId", "key", "name", "isDefault", "retiredAt"],
  properties: {
    id: { type: "string" },
    organizationId: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    isDefault: {
      type: "boolean",
      description: "The location a movement lands in when nothing names one.",
    },
    retiredAt: {
      type: ["string", "null"],
      format: "date-time",
      description: "Since when it is no longer used: nothing is moved into it. Null while it is.",
    },
  },
} as const;

export const stockLocationListResponseSchema = {
  type: "object",
  required: ["locations"],
  properties: { locations: { type: "array", items: stockLocationSchema } },
} as const;

export const stockLocationResponseSchema = {
  type: "object",
  required: ["location"],
  properties: { location: stockLocationSchema },
} as const;

export const stockLocationListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { includeRetired: { type: "boolean" } },
} as const;

/** The key is what an import names a location by, so it is chosen once. */
export const createStockLocationBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["key", "name"],
  properties: {
    key: { type: "string", pattern: "^[a-z][a-z0-9_-]*$", maxLength: 64 },
    name: { type: "string", minLength: 1, maxLength: 120, pattern: "\\S" },
  },
} as const;

export const updateStockLocationBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 120, pattern: "\\S" },
    retired: { type: "boolean" },
  },
} as const;

/** `GET /me/waitlist`: the caller's own open requests, newest first (at most 200). */
export const ownWaitlistResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["items"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "productUnitId",
          "title",
          "productId",
          "slug",
          "path",
          "image",
          "email",
          "joinedAt",
          "notifiedAt",
        ],
        properties: {
          productUnitId: { type: "string" },
          /** The product's title; null where its product is gone. */
          title: { type: ["string", "null"] },
          productId: {
            type: ["string", "null"],
            description:
              "The product, as `GET /catalog/products?ids=` takes it. Null, with `slug`, `path` " +
              "and `image`, where the product is gone, unpublished or not this account's to read.",
          },
          slug: { type: ["string", "null"] },
          path: {
            type: ["string", "null"],
            description: "The product's address on the site, as the sitemap states it.",
          },
          /** The picture the product's card shows; null where it has none, too. */
          image: productImageSchema,
          /** The address it will be written to; null where the account has none. */
          email: { type: ["string", "null"] },
          joinedAt: { type: "string", format: "date-time" },
          /** When they were told it returned; null while still waiting. */
          notifiedAt: { type: ["string", "null"], format: "date-time" },
        },
      },
    },
  },
} as const;

export const ownWaitlistParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["productUnitId"],
  properties: { productUnitId: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

/**
 * `GET /admin/inventory/units/{id}/locations` (#172). Not paginated: the
 * locations of one organisation, as the list of locations is not.
 */
export const unitLocationListResponseSchema = {
  type: "object",
  required: ["productUnitId", "locations"],
  properties: {
    productUnitId: { type: "string" },
    locations: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "key", "name", "isDefault", "retiredAt", "quantity"],
        properties: {
          id: { type: "string" },
          key: { type: "string" },
          name: { type: "string" },
          isDefault: { type: "boolean" },
          retiredAt: { type: ["string", "null"], format: "date-time" },
          quantity: {
            type: "integer",
            description: "What the location holds, in the unit of measure's smallest increment.",
          },
        },
      },
    },
  },
} as const;
