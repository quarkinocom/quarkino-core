/** JSON schemas for the admin shipping CRUD + public offers API. */

import { OPEN_REASON, openResponse, paginationMetaProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { paginationQueryProperties } from "../common.schemas.js";
import {
  SHIPPING_RULE_FIELD_TYPES,
  SHIPPING_RULE_UNITS,
} from "../../services/shipping/rules/types.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** What the carrier list can be sorted and bounded by (#544 T544.4). */
export const shippingCarrierListContract = defineListContract({
  model: "ShippingCarrier",
  sortable: { sortOrder: "sortOrder", name: "name", createdAt: "createdAt" },
  defaultSort: ["sortOrder", "name"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "name"],
});

export const shippingCarrierListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...shippingCarrierListContract.queryProperties,
    ...paginationQueryProperties,
  },
} as const;

/** What the shipping zones list can be sorted and bounded by (#544 T544.4). */
export const shippingZoneListContract = defineListContract({
  model: "ShippingZone",
  sortable: { sortOrder: "sortOrder", name: "name", createdAt: "createdAt" },
  defaultSort: ["sortOrder", "name"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "name"],
});

export const shippingZoneListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...shippingZoneListContract.queryProperties, ...paginationQueryProperties },
} as const;

/** What the shipping methods list can be sorted and bounded by (#544 T544.4). */
export const shippingMethodListContract = defineListContract({
  model: "ShippingMethod",
  sortable: { sortOrder: "sortOrder", title: "title", createdAt: "createdAt" },
  defaultSort: ["sortOrder", "title"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "title"],
});

export const shippingMethodListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...shippingMethodListContract.queryProperties, ...paginationQueryProperties },
} as const;

/** What the shipping rates list can be sorted and bounded by (#544 T544.4). */
export const shippingRateListContract = defineListContract({
  model: "ShippingRate",
  // A rate carries no timestamps at all — it is a price on a (method, zone)
  // pair, not an event — so there is no date to bound it by and nothing to sort
  // on but the amount and the key.
  sortable: { id: "id", amount: "amountMinor" },
  defaultSort: ["id"],
});

export const shippingRateListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...shippingRateListContract.queryProperties,
    // One row or one column of the grid of methods by zones (#93). An id nobody
    // has is an empty page, as any other filter that matches nothing.
    methodId: { type: "string", minLength: 1, maxLength: 64 },
    zoneId: { type: "string", minLength: 1, maxLength: 64 },
    ...paginationQueryProperties,
  },
} as const;

/** What the delivery slots list can be sorted and bounded by (#544 T544.4). */
export const shippingSlotListContract = defineListContract({
  model: "ShippingSlot",
  sortable: { sortOrder: "sortOrder", startTime: "startTime", createdAt: "createdAt" },
  defaultSort: ["sortOrder", "startTime"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const shippingSlotListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...shippingSlotListContract.queryProperties, ...paginationQueryProperties },
} as const;

const DELIVERY_TYPES = ["HOME_DELIVERY", "PRIVATE_PICKUP", "DIGITAL"] as const;

const zoneSchema = namedSchema("ShippingZone", {
  type: "object",
  required: ["id", "key", "name", "countryCodes", "matchesUnion", "sortOrder"],
  properties: {
    id: { type: "string" },
    key: {
      type: "string",
      description:
        "Unique and fixed. The zones the shop recipe installs are `european_union` and " +
        "`home_country`, so a panel can name them in the reader's language.",
    },
    name: { type: "string" },
    countryCodes: { type: "array", items: { type: "string" } },
    regionCodes: { type: "array", items: { type: "string" } },
    postcodePatterns: { type: "array", items: { type: "string" } },
    divisionIds: { type: "array", items: { type: "string" } },
    matchesUnion: { type: "boolean" },
    sortOrder: { type: "integer" },
    // Whether this zone has any dimension at all to match a destination on
    // (#852, §6.6). New writes are refused when it has none, so a `false` here
    // is a zone stored before that guard — it lists normally, its rates list
    // normally, and no customer is ever offered them.
    matchable: { type: "boolean" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

/**
 * One rule on a method, as the engine reads it — `ShippingRule` (#1096).
 *
 * The engine reads `type` and `config` and nothing else; `config` follows the
 * rule type, whose handler validates it on write. The write side is still open
 * (`methodWriteProps`), so a key stored beside these two is kept and simply not
 * returned: nothing ever read it.
 */
const shippingRuleSchema = {
  type: "object",
  required: ["type"],
  additionalProperties: false,
  properties: {
    type: { type: "string" },
    config: openResponse(OPEN_REASON.featureConfig),
  },
} as const;

const methodSchema = namedSchema("ShippingMethod", {
  type: "object",
  required: ["id", "key", "title", "deliveryType", "enabled", "sortOrder"],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    title: { type: "string" },
    courier: { type: ["string", "null"] },
    description: { type: ["string", "null"] },
    mediaAssetId: { type: ["string", "null"] },
    deliveryType: { type: "string", enum: DELIVERY_TYPES },
    requiresAddress: { type: "boolean" },
    requiresPickupLocation: { type: "boolean" },
    requiresSlot: { type: "boolean" },
    producesShipment: { type: "boolean" },
    chargesRate: { type: "boolean" },
    taxClassKey: { type: ["string", "null"] },
    /**
     * Whether {@link taxClassKey} names a class that exists (#904). `true` for a
     * method with no key at all, which is the documented fallback to the order's
     * default. `false` is a row stored before the write-time check existed: its
     * shipping line is being taxed under a class the operator did not choose.
     */
    taxClassResolved: { type: "boolean" },
    /**
     * Whether {@link formId} and {@link mediaAssetId} still name something
     * (#911). `true` for a method that names neither, which asks no questions
     * and shows no image by choice. A `false` on `formResolved` is the state
     * this issue is about: the method's checkout questions cannot be asked, and
     * since #911 the checkout REFUSES rather than skipping them — so this flag
     * is how an operator finds out before a customer cannot pay.
     */
    formResolved: { type: "boolean" },
    mediaAssetResolved: { type: "boolean" },
    rules: { type: "array", items: shippingRuleSchema },
    maxOffers: { type: ["integer", "null"] },
    formId: { type: ["string", "null"] },
    enabled: { type: "boolean" },
    sortOrder: { type: "integer" },
    offerable: {
      type: "boolean",
      description:
        "False when no order can be offered the method as things stand; `notOfferedReason` says " +
        "why. True does not promise it to every order: its rules, or its carrier, may refuse one.",
    },
    notOfferedReason: {
      type: ["string", "null"],
      description:
        "`disabled`: switched off. `shipping_inactive`: the shop does not ship. `not_allowed`: " +
        "left out of the shop's allowed methods. `unknown_rule`: it has a rule no enabled module " +
        "answers to. `no_zone`: no shipping zone matches any destination. `no_price`: no rate " +
        "rule, and no rate in a matching zone in a currency that can be quoted. Null when it is " +
        "offerable. More may be added.",
    },
    pricedBy: {
      type: ["string", "null"],
      description:
        "What sets the fee: `zones` (the rate of the destination's zone), `rules` (its own rate " +
        "rules, which replace the zones' rates) or `free` (collected, or charges nothing). Null " +
        "for a method with no price.",
    },
    rateCount: { type: "integer", description: "Its rates, one per zone at most." },
    zoneCount: {
      type: "integer",
      description:
        "The zones it is priced in: for `zones` those with a usable rate, for `rules` every zone " +
        "a destination can match, 0 for `free` and for no price.",
    },
    priceFrom: {
      type: "array",
      description:
        "The lowest usable zone rate in each currency, by currency code; no two currencies are " +
        "compared. Empty unless `pricedBy` is `zones`.",
      items: {
        type: "object",
        required: ["currencyCode", "amountMinor"],
        properties: { currencyCode: { type: "string" }, amountMinor: { type: "integer" } },
      },
    },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

const windowConfigSchema = {
  type: "object",
  required: ["leadDays", "maxAdvanceDays", "timezone"],
  properties: {
    id: { type: "string" },
    methodId: { type: "string" },
    leadDays: { type: "integer" },
    maxAdvanceDays: { type: "integer" },
    closedWeekdays: { type: "array", items: { type: "integer" } },
    holidays: { type: "array", items: { type: "string" } },
    cutoffTime: { type: ["string", "null"] },
    timezone: {
      type: "string",
      description:
        "An IANA time zone name, as listed by `lists.timeZones` of `GET /admin/shipping/descriptors`: " +
        "the zone `cutoffTime` and today's date are read in.",
    },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

const slotSchema = namedSchema("DeliverySlot", {
  type: "object",
  required: ["id", "methodId", "startTime", "endTime", "capacity", "enabled"],
  properties: {
    id: { type: "string" },
    methodId: { type: "string" },
    label: { type: ["string", "null"] },
    startTime: { type: "string" },
    endTime: { type: "string" },
    capacity: { type: "integer" },
    enabled: { type: "boolean" },
    weekdays: {
      type: "array",
      items: { type: "integer", minimum: 1, maximum: 7 },
      description:
        "The days of the week the slot is offered on, ISO 8601: 1 = Monday ... 7 = Sunday. " +
        "Empty means every day the method delivers. (The window's `closedWeekdays` count " +
        "0 = Sunday ... 6 = Saturday and apply first.)",
    },
    sortOrder: { type: "integer" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

const rateSchema = {
  type: "object",
  required: ["id", "methodId", "zoneId", "amountMinor", "currencyCode"],
  properties: {
    id: { type: "string" },
    methodId: { type: "string" },
    zoneId: { type: "string" },
    amountMinor: { type: "integer" },
    currencyCode: { type: "string" },
    // Whether this rate's currency can still be converted to the shop's
    // default (#851, §6.6). New writes are refused when it cannot be, so this
    // is false only for a row stored before that guard, or one whose exchange
    // rate has since gone — and a `false` here is a quote that keeps the raw
    // number and flags it `approximate`.
    currencyQuotable: { type: "boolean" },
  },
} as const;

export const idParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;

// --- admin bodies ----------------------------------------------------------

const zoneMatchProps = {
  countryCodes: { type: "array", items: { type: "string", minLength: 2, maxLength: 2 } },
  regionCodes: { type: "array", items: { type: "string", minLength: 2, maxLength: 8 } },
  postcodePatterns: { type: "array", items: { type: "string", minLength: 1, maxLength: 20 } },
  // Places, by `Division.id` (M54 T54.6). Bounded like every other input on
  // this surface: a zone naming a thousand places is a zone nobody can read,
  // and one of these arrays is compared against every quote.
  divisionIds: {
    type: "array",
    maxItems: 200,
    items: { type: "string", minLength: 1, maxLength: 64 },
  },
  matchesUnion: { type: "boolean" },
  sortOrder: { type: "integer" },
} as const;

export const createZoneBodySchema = {
  type: "object",
  required: ["name"],
  properties: {
    key: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      pattern: "^[a-z0-9][a-z0-9_-]*$",
      description: "Written from the name when left out. It cannot be changed afterwards.",
    },
    name: { type: "string", minLength: 1, maxLength: 120 },
    ...zoneMatchProps,
  },
  additionalProperties: false,
} as const;

export const updateZoneBodySchema = {
  type: "object",
  minProperties: 1,
  properties: { name: { type: "string", minLength: 1, maxLength: 120 }, ...zoneMatchProps },
  additionalProperties: false,
} as const;

const methodWriteProps = {
  courier: { type: ["string", "null"], maxLength: 120 },
  description: { type: ["string", "null"], maxLength: 500 },
  mediaAssetId: { type: ["string", "null"] },
  deliveryType: { type: "string", enum: DELIVERY_TYPES },
  requiresAddress: { type: "boolean" },
  requiresPickupLocation: { type: "boolean" },
  requiresSlot: { type: "boolean" },
  producesShipment: { type: "boolean" },
  chargesRate: { type: "boolean" },
  taxClassKey: { type: ["string", "null"], maxLength: 80 },
  // Validated against the shipping rule registry server-side (T29.21 AC9/AC10).
  rules: {
    type: "array",
    items: { type: "object", additionalProperties: true },
    description:
      "Rules from `GET /admin/shipping/descriptors`. An amount (every `...Minor`) is in minor " +
      "units of the currency the key beside it names (`currency`, or `upToCurrency` for a " +
      "tier's `upToMinor`), converted to the order's currency at the stored rate; without that " +
      "key it is in the ORDER's currency. No rate for a named currency makes the method " +
      "unavailable. " +
      "`kinds` values come from `lists.productKinds`; `collections` holds entry ids of the " +
      "entries a product refers to (its collection and brand entries: `GET /admin/entries`), " +
      "which are not the curated collections of `/admin/collections`.",
  },
  maxOffers: { type: ["integer", "null"], minimum: 1, maximum: 50 },
  // The M9 form whose fields this method asks at checkout (T29.22); null clears it.
  formId: { type: ["string", "null"], maxLength: 60 },
  enabled: { type: "boolean" },
  sortOrder: { type: "integer" },
} as const;

export const createMethodBodySchema = {
  type: "object",
  required: ["key", "title"],
  properties: {
    key: { type: "string", minLength: 1, maxLength: 60, pattern: "^[a-z0-9][a-z0-9_-]*$" },
    title: { type: "string", minLength: 1, maxLength: 120 },
    ...methodWriteProps,
  },
  additionalProperties: false,
} as const;

export const updateMethodBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    key: { type: "string", minLength: 1, maxLength: 60, pattern: "^[a-z0-9][a-z0-9_-]*$" },
    title: { type: "string", minLength: 1, maxLength: 120 },
    ...methodWriteProps,
  },
  additionalProperties: false,
} as const;

// --- delivery windows & slots (T29.22) -------------------------------------

export const methodIdParamsSchema = {
  type: "object",
  required: ["methodId"],
  properties: { methodId: { type: "string" } },
  additionalProperties: false,
} as const;

export const slotIdParamsSchema = {
  type: "object",
  required: ["slotId"],
  properties: { slotId: { type: "string" } },
  additionalProperties: false,
} as const;

export const windowBodySchema = {
  type: "object",
  properties: {
    leadDays: { type: "integer", minimum: 0, maximum: 365 },
    maxAdvanceDays: { type: "integer", minimum: 1, maximum: 365 },
    closedWeekdays: { type: "array", items: { type: "integer", minimum: 0, maximum: 6 } },
    holidays: { type: "array", items: { type: "string", minLength: 10, maxLength: 10 } },
    cutoffTime: { type: ["string", "null"], maxLength: 5 },
    timezone: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description:
        "An IANA time zone name, as in `lists.timeZones` of `GET /admin/shipping/descriptors`: " +
        "the zone `cutoffTime` and today's date are read in. Defaults to UTC.",
    },
  },
  additionalProperties: false,
} as const;

const slotWriteProps = {
  label: { type: ["string", "null"], maxLength: 80 },
  capacity: { type: "integer", minimum: 1, maximum: 100000 },
  enabled: { type: "boolean" },
  weekdays: {
    type: "array",
    maxItems: 7,
    uniqueItems: true,
    items: { type: "integer", minimum: 1, maximum: 7 },
    description:
      "The days of the week the slot is offered on, ISO 8601: 1 = Monday ... 7 = Sunday. " +
      "Empty or absent means every day the method delivers.",
  },
  sortOrder: { type: "integer" },
} as const;

export const createSlotBodySchema = {
  type: "object",
  required: ["startTime", "endTime", "capacity"],
  properties: {
    startTime: { type: "string", minLength: 5, maxLength: 5 },
    endTime: { type: "string", minLength: 5, maxLength: 5 },
    ...slotWriteProps,
  },
  additionalProperties: false,
} as const;

export const updateSlotBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    startTime: { type: "string", minLength: 5, maxLength: 5 },
    endTime: { type: "string", minLength: 5, maxLength: 5 },
    ...slotWriteProps,
  },
  additionalProperties: false,
} as const;

export const windowResponseSchema = {
  type: "object",
  properties: { window: { oneOf: [windowConfigSchema, { type: "null" }] } },
} as const;
export const slotResponseSchema = {
  type: "object",
  properties: { slot: slotSchema },
} as const;

/**
 * The reply to a slot update (#763).
 *
 * `overSubscribed` appears only when the capacity was cut below the seats
 * already booked on a date that has not passed — one entry per date. Its
 * ABSENCE means the change caused none, not that nobody looked; a panel can
 * therefore treat its presence as the warning itself.
 *
 * Additive: every existing client reading `slot` is unaffected, and
 * `fast-json-stringify` would drop the field entirely if it were not declared
 * here.
 */
export const slotUpdateResponseSchema = {
  type: "object",
  properties: {
    slot: slotSchema,
    overSubscribed: {
      type: "array",
      description:
        "Dates from today onward that now hold more deliveries than the slot's new capacity. " +
        "Present only when this change caused it.",
      items: {
        type: "object",
        required: ["date", "booked", "capacity"],
        properties: {
          date: { type: "string", description: "yyyy-mm-dd, in the method's timezone." },
          booked: { type: "integer", description: "Seats already taken on that date." },
          capacity: { type: "integer", description: "The capacity just saved." },
        },
      },
    },
  },
} as const;
/**
 * The operator's calendar for a method (#764).
 *
 * `remaining` is `capacity - booked` and is **not clamped**: a negative value is
 * an over-subscribed date, which is exactly what this endpoint exists to make
 * visible. `windowConfigured: false` distinguishes "this method has no delivery
 * calendar" from "the calendar is empty", so a panel can offer the right action.
 */
export const availabilityResponseSchema = {
  type: "object",
  required: ["windowConfigured", "timezone", "days"],
  properties: {
    windowConfigured: { type: "boolean" },
    timezone: { type: ["string", "null"] },
    days: {
      type: "array",
      items: {
        type: "object",
        required: ["date", "slots"],
        properties: {
          date: { type: "string" },
          slots: {
            type: "array",
            items: {
              type: "object",
              required: [
                "slotId",
                "label",
                "startTime",
                "endTime",
                "enabled",
                "capacity",
                "booked",
                "remaining",
              ],
              properties: {
                slotId: { type: "string" },
                label: { type: ["string", "null"] },
                startTime: { type: "string" },
                endTime: { type: "string" },
                enabled: { type: "boolean" },
                weekdays: { type: "array", items: { type: "integer", minimum: 1, maximum: 7 } },
                capacity: { type: "integer" },
                booked: { type: "integer" },
                remaining: {
                  type: "integer",
                  description: "capacity - booked; NEGATIVE means over-subscribed.",
                },
              },
            },
          },
        },
      },
    },
  },
} as const;

export const slotListResponseSchema = {
  type: "object",
  properties: { slots: { type: "array", items: slotSchema }, ...paginationMetaProperties },
  required: ["slots", "total", "page", "pageSize"],
} as const;

// --- carriers & shipments (T29.23) -----------------------------------------

const carrierSchema = namedSchema("ShippingCarrier", {
  type: "object",
  required: ["id", "key", "name", "providerKey", "enabled", "credentialFields"],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    providerKey: { type: "string" },
    enabled: { type: "boolean" },
    settings: openResponse(OPEN_REASON.providerSettings),
    // The names of configured credential fields — never their values (AC7).
    credentialFields: { type: "array", items: { type: "string" } },
    sortOrder: { type: "integer" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

const carrierWriteProps = {
  name: { type: "string", minLength: 1, maxLength: 120 },
  providerKey: { type: "string", minLength: 1, maxLength: 60 },
  enabled: { type: "boolean" },
  settings: openResponse(OPEN_REASON.providerSettings),
  // Plaintext credentials to encrypt. Three spellings, one character apart, and
  // each means something different (#905): an OMITTED field keeps its stored
  // value, an EMPTY STRING keeps it too (the masking convention — the panel
  // renders a set credential as an empty box and posts it back untouched), and
  // `null` REMOVES the field, ciphertext and all.
  credentials: { type: "object", additionalProperties: { type: ["string", "null"] } },
  sortOrder: { type: "integer" },
} as const;

export const createCarrierBodySchema = {
  type: "object",
  required: ["key", "name"],
  properties: {
    key: { type: "string", minLength: 1, maxLength: 60, pattern: "^[a-z0-9][a-z0-9_-]*$" },
    ...carrierWriteProps,
  },
  additionalProperties: false,
} as const;

export const updateCarrierBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    key: { type: "string", minLength: 1, maxLength: 60, pattern: "^[a-z0-9][a-z0-9_-]*$" },
    ...carrierWriteProps,
  },
  additionalProperties: false,
} as const;

export const carrierResponseSchema = {
  type: "object",
  properties: { carrier: carrierSchema },
} as const;
export const carrierListResponseSchema = {
  type: "object",
  properties: {
    carriers: { type: "array", items: carrierSchema },
    // The installed provider plugins — bounded by the build, never paginated.
    providers: { type: "array", items: { type: "string" } },
    ...paginationMetaProperties,
  },
  required: ["carriers", "providers", "total", "page", "pageSize"],
} as const;

export const createRateBodySchema = {
  type: "object",
  required: ["methodId", "zoneId", "amountMinor"],
  properties: {
    methodId: { type: "string", minLength: 1 },
    zoneId: { type: "string", minLength: 1 },
    amountMinor: { type: "integer", minimum: 0 },
    currencyCode: { type: "string", minLength: 3, maxLength: 3 },
  },
  additionalProperties: false,
} as const;

export const updateRateBodySchema = {
  type: "object",
  required: ["amountMinor"],
  properties: {
    amountMinor: { type: "integer", minimum: 0 },
    currencyCode: { type: "string", minLength: 3, maxLength: 3 },
  },
  additionalProperties: false,
} as const;

// --- responses -------------------------------------------------------------

export const zoneResponseSchema = { type: "object", properties: { zone: zoneSchema } } as const;
/** How many rates go with a zone or a method when it is deleted (#93). */
const ratesCount = {
  type: "integer",
  description: "Rates that are deleted with it.",
} as const;

export const zoneDetailResponseSchema = {
  type: "object",
  required: ["zone", "uses"],
  properties: {
    zone: zoneSchema,
    uses: { type: "object", required: ["rates"], properties: { rates: ratesCount } },
  },
} as const;
export const zoneListResponseSchema = {
  type: "object",
  properties: { zones: { type: "array", items: zoneSchema }, ...paginationMetaProperties },
  required: ["zones", "total", "page", "pageSize"],
} as const;
export const methodResponseSchema = {
  type: "object",
  properties: { method: methodSchema },
} as const;
export const methodDetailResponseSchema = {
  type: "object",
  required: ["method", "uses", "rulesPreview"],
  properties: {
    method: methodSchema,
    rulesPreview: {
      type: "object",
      description:
        "The fee after each rule of the method, for a sample parcel. A rate rule that follows " +
        "another and does not build on the fee it left sets `replacesRunningFee`: the rules above " +
        "it no longer matter.",
      required: ["sample", "rules"],
      properties: {
        sample: {
          type: "object",
          required: ["weightGrams", "subtotalMinor", "quantity"],
          properties: {
            weightGrams: { type: "integer" },
            subtotalMinor: { type: "integer" },
            quantity: { type: "integer" },
          },
        },
        rules: {
          type: "array",
          items: {
            type: "object",
            required: ["index", "type", "kind", "feeAfterMinor", "replacesRunningFee"],
            properties: {
              index: { type: "integer" },
              type: { type: "string" },
              kind: { type: "string", enum: ["gate", "rate", "unknown"] },
              feeAfterMinor: { type: ["integer", "null"] },
              replacesRunningFee: { type: "boolean" },
            },
          },
        },
      },
    },
    uses: {
      type: "object",
      required: ["rates", "slots", "upcomingBookings"],
      properties: {
        rates: ratesCount,
        slots: { type: "integer", description: "Delivery slots that are deleted with it." },
        upcomingBookings: {
          type: "integer",
          description:
            "Deliveries booked for today or later. While there is one, deleting the method is " +
            "refused with 409 `shipping.method_booked`.",
        },
      },
    },
  },
} as const;
export const methodListResponseSchema = {
  type: "object",
  properties: { methods: { type: "array", items: methodSchema }, ...paginationMetaProperties },
  required: ["methods", "total", "page", "pageSize"],
} as const;
export const rateResponseSchema = { type: "object", properties: { rate: rateSchema } } as const;
export const rateListResponseSchema = {
  type: "object",
  properties: { rates: { type: "array", items: rateSchema }, ...paginationMetaProperties },
  required: ["rates", "total", "page", "pageSize"],
} as const;

// --- public offers ---------------------------------------------------------

const offerSchema = namedSchema("ShippingOffer", {
  type: "object",
  required: ["methodId", "methodKey", "title", "amountMinor", "currencyCode"],
  properties: {
    methodId: { type: "string" },
    methodKey: { type: "string" },
    title: { type: "string" },
    courier: { type: ["string", "null"] },
    requiresAddress: { type: "boolean" },
    requiresPickupLocation: { type: "boolean" },
    requiresSlot: { type: "boolean" },
    amountMinor: { type: "integer" },
    currencyCode: { type: "string" },
    approximate: { type: "boolean" },
    // When the oldest rate that converted the fee was observed — present exactly
    // when `approximate` is (#1087), as on a converted price (#980).
    rateUsedAt: { type: "string", format: "date-time" },
    zoneKey: { type: ["string", "null"] },
    appliedRules: { type: "array", items: { type: "string" } },
    taxClassKey: { type: ["string", "null"] },
    // The form the method asks its questions with: `GET /forms/{slug}`.
    formSlug: { type: ["string", "null"] },
    // How far the basket is from the method's "free over X". Only on a basket's
    // quote (`GET /cart/shipping-quote`), and only for a method with the rule.
    freeShipping: {
      type: "object",
      required: ["thresholdMinor", "remainingMinor"],
      additionalProperties: false,
      description:
        "The method's “free over” threshold and how much more this basket needs to reach it (0 once reached), measured before or after the basket's discount codes as the shop's `shipping_free_threshold_basis` says. Only on a basket's quote. The key is absent, never null, for a method without such a rule.",
      properties: {
        thresholdMinor: { type: "integer", minimum: 0 },
        remainingMinor: { type: "integer", minimum: 0 },
      },
    },
    // The bookable delivery calendar, present only for a slot-booking method.
    window: namedSchema("DeliveryWindow", {
      type: ["object", "null"],
      properties: {
        timezone: { type: "string" },
        dates: { type: "array", items: { type: "string" } },
        slots: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              label: { type: ["string", "null"] },
              startTime: { type: "string" },
              endTime: { type: "string" },
              weekdays: {
                type: "array",
                items: { type: "integer", minimum: 1, maximum: 7 },
                description:
                  "ISO weekdays (1 = Monday ... 7 = Sunday) the slot is offered on; empty means every day.",
              },
            },
          },
        },
        // date → (slotId → remaining seats). A slot missing from a date's map is
        // not offered that day (its `weekdays`). — `DeliveryWindow.remaining`. Two maps
        // whose KEYS are dynamic and whose values are a count, which is a shape:
        // declared as one rather than passed through open (#1096).
        remaining: {
          type: "object",
          additionalProperties: {
            type: "object",
            additionalProperties: { type: "integer", minimum: 0 },
          },
        },
      },
    }),
  },
} as const);

export const offersQuerySchema = {
  type: "object",
  required: ["country"],
  properties: {
    country: { type: "string", minLength: 2, maxLength: 2 },
    region: { type: "string", minLength: 2, maxLength: 8 },
    postcode: { type: "string", maxLength: 20 },
  },
  additionalProperties: false,
} as const;

/** The destination a cart's shipping is quoted to (F-494): the offers' own, with the division. */
export const cartShippingQuoteQuerySchema = {
  type: "object",
  required: ["country"],
  properties: {
    ...offersQuerySchema.properties,
    divisionId: { type: "string", minLength: 1, maxLength: 64 },
  },
  additionalProperties: false,
} as const;

export const offersResponseSchema = namedSchema("ShippingOffers", {
  type: "object",
  required: ["offers", "pickup"],
  properties: {
    offers: { type: "array", items: offerSchema },
    pickup: { type: "array", items: offerSchema },
    // Present only when the shop turned shipping off (T29.16 `shipping.active`).
    unavailableReason: { type: ["string", "null"] },
  },
} as const);

/** `GET /admin/orders/drafts/{id}/shipping-options` (#222): the offers, for a draft. */
export const draftShippingOptionsResponseSchema = {
  type: "object",
  required: ["needsShipping", "addressMissing", "offers", "pickup", "unavailableReason"],
  properties: {
    needsShipping: {
      type: "boolean",
      description: "False when nothing on the draft is sent: it takes no method.",
    },
    addressMissing: {
      type: "boolean",
      description:
        "True while the draft has no whole address (street, city, postal code, country): only " +
        "the methods that need none are listed.",
    },
    ...offersResponseSchema.properties,
  },
} as const;

/**
 * What a method's rules and a carrier's provider are made of (#94).
 *
 * One level of nesting only: a `list` field holds objects of plain fields (the
 * tiers), and `defineShippingRule` refuses a list inside a list, so the schema
 * does not need to recurse.
 */
const ruleFieldProperties = {
  key: { type: "string" },
  labelKey: { type: "string" },
  label: { type: "string", description: "`labelKey` in the request's language." },
  type: { type: "string", enum: [...SHIPPING_RULE_FIELD_TYPES] },
  required: {
    type: "boolean",
    description: "False for each key of `atLeastOneOf`, of which one is needed.",
  },
  unit: {
    type: ["string", "null"],
    enum: [...SHIPPING_RULE_UNITS, null],
    description:
      "`minor` and `minor_per_kg` are minor units: of the currency held by the key `currencyKey` " +
      "names, or of the ORDER's currency, the one the cart is priced in.",
  },
  currency: {
    type: ["string", "null"],
    enum: ["order", null],
    description:
      "`order` on an amount: it is in the currency of the order being quoted, unless the config " +
      "holds another under `currencyKey`.",
  },
  currencyKey: {
    type: ["string", "null"],
    description:
      "On an amount: the key beside it, in the same object, that holds the currency it is " +
      "written in. When the config leaves that key out, the amount is in the order's currency. " +
      "Null for a field that is no amount, and for an amount that has no such key.",
  },
  list: {
    type: ["string", "null"],
    enum: ["productKinds", "entries", null],
    description:
      "What supplies the values of a `string_list`: `productKinds` is `lists.productKinds`; " +
      "`entries` is entry ids, of the entries a product refers to (its collection and brand " +
      "entries, not the curated collections of `/admin/collections`), listed by `GET /admin/entries`.",
  },
  source: {
    type: ["string", "null"],
    description:
      "What the field's values are, for a picker: `productKinds` and `entries` as in `list`; " +
      "`countries`: two-letter codes, `GET /reference/countries`; `regions`: a country's region " +
      "codes, `GET /reference/countries/{code}/provinces`; `customerGroups`: group keys, `GET " +
      "/admin/commerce/groups`; `carriers`: carrier keys, `GET /admin/shipping/carriers`; " +
      "`currencies`: currency codes, `GET /admin/currencies/`. Null for a number or a free text. " +
      "More may be added.",
  },
  bound: {
    type: ["string", "null"],
    description:
      "On a number that ends a band, which end, always included: `min` and `max` of a range; " +
      "`up_to`, the top of one item of a list read in order, where the item without it is the " +
      "open last one. Null on any other field.",
  },
  suggested: {
    type: ["number", "null"],
    description:
      "A value to start the input from. The server never applies it: a config without the field " +
      "is still refused.",
  },
  options: { type: ["array", "null"], items: { type: "string" } },
  minimum: { type: ["number", "null"] },
  maximum: { type: ["number", "null"] },
} as const;
const ruleFieldRequired = [
  "key",
  "labelKey",
  "label",
  "type",
  "required",
  "unit",
  "currency",
  "currencyKey",
  "list",
  "source",
  "bound",
  "suggested",
  "options",
  "minimum",
  "maximum",
  "fields",
];
const ruleItemFieldSchema = {
  type: "object",
  required: ruleFieldRequired,
  properties: { ...ruleFieldProperties, fields: { type: "null" } },
} as const;
const ruleFieldSchema = {
  type: "object",
  required: ruleFieldRequired,
  properties: {
    ...ruleFieldProperties,
    fields: {
      description: "For a `list`: the fields of each item.",
      anyOf: [{ type: "array", items: ruleItemFieldSchema }, { type: "null" }],
    },
  },
} as const;

const carrierSettingFieldSchema = {
  type: "object",
  required: ["name", "labelKey", "type", "kind", "required"],
  properties: {
    name: { type: "string" },
    labelKey: { type: "string" },
    type: { type: "string", enum: ["string", "number", "boolean"] },
    kind: { type: "string", enum: ["text", "number", "boolean", "select"] },
    required: { type: "boolean" },
    min: { type: "number" },
    max: { type: "number" },
    options: { type: "array", items: { type: "string" } },
    pattern: { type: "string" },
    patternMessageKey: { type: "string" },
    default: {
      type: ["string", "number", "boolean"],
      description:
        "What a new form starts with. A save does not fill it in: a required field left out is " +
        "refused. Absent where there is none; never on a secret.",
    },
    multiline: {
      type: "boolean",
      description: "Text of several lines (a PEM key), a secret included. Present only when true.",
    },
    currencyKey: {
      type: "string",
      description:
        "The value is an amount in minor units, of the currency whose code this field of the " +
        "same form holds.",
    },
  },
} as const;

export const shippingDescriptorsResponseSchema = {
  type: "object",
  required: ["ruleTypes", "carrierProviders", "lists"],
  properties: {
    lists: {
      type: "object",
      required: ["productKinds", "timeZones"],
      description: "The lists the rules and a window refer to, from the code.",
      properties: {
        productKinds: {
          type: "array",
          description:
            "The values a `product_kind` rule's `kinds` may hold: the kinds this instance sells, " +
            "commerce's three and each an enabled module adds.",
          items: {
            type: "object",
            required: ["value", "label"],
            properties: { value: { type: "string" }, label: { type: "string" } },
          },
        },
        timeZones: {
          type: "array",
          description:
            "IANA time zone names, for a window's `timezone` (the zone its cut-off is read in).",
          items: { type: "string" },
        },
      },
    },
    ruleTypes: {
      type: "array",
      description:
        "In the order the registry holds them: the core's gates and rates, then a module's.",
      items: {
        type: "object",
        required: ["type", "kind", "labelKey", "label", "atLeastOneOf", "fields"],
        properties: {
          type: { type: "string" },
          kind: { type: "string", enum: ["gate", "rate"] },
          labelKey: { type: "string" },
          label: { type: "string" },
          atLeastOneOf: {
            type: "array",
            items: { type: "string" },
            description: "Keys of `fields` of which a config needs at least one.",
          },
          fields: {
            description: "Null for a rule that declares none: its config is then an open object.",
            anyOf: [{ type: "array", items: ruleFieldSchema }, { type: "null" }],
          },
        },
      },
    },
    carrierProviders: {
      type: "array",
      items: {
        type: "object",
        required: ["key", "labelKey", "label", "credentialFields", "configFields"],
        properties: {
          key: { type: "string" },
          labelKey: { type: "string" },
          label: { type: "string" },
          credentialFields: {
            description:
              "The credentials a carrier of this provider is given; an empty list for none, null " +
              "for a provider that declares nothing.",
            anyOf: [
              {
                type: "array",
                items: {
                  type: "object",
                  required: ["key", "labelKey", "label", "required"],
                  properties: {
                    key: { type: "string" },
                    labelKey: { type: "string" },
                    label: { type: "string" },
                    required: { type: "boolean" },
                  },
                },
              },
              { type: "null" },
            ],
          },
          configFields: {
            description:
              "The settings a carrier of this provider takes (`settings`), in the shape of the " +
              "notification providers' `configFields`: `name`, `labelKey`, `type`, `kind`, " +
              "`required`, `min`/`max`, `options`, `pattern` with `patternMessageKey`. Null for a " +
              "provider that declares none: `settings` is then an open object. Once declared, a " +
              "save is checked against it and a key it does not name is a 422, except a key the " +
              "carrier already holds from before, which an edit accepts and drops.",
            anyOf: [{ type: "array", items: carrierSettingFieldSchema }, { type: "null" }],
          },
        },
      },
    },
  },
} as const;
