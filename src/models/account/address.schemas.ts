import {
  addressExtrasBodyProperties,
  addressExtrasProperties,
  paginationMetaProperties,
} from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { paginationQueryProperties } from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** What the addresses list can be sorted and bounded by (#544 T544.4). */
export const addressListContract = defineListContract({
  model: "Address",
  sortable: { isDefault: "isDefault", updatedAt: "updatedAt", createdAt: "createdAt" },
  defaultSort: ["-isDefault", "-updatedAt"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const addressListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...addressListContract.queryProperties, ...paginationQueryProperties },
} as const;

const E164 = "^\\+[1-9]\\d{6,14}$";
// ISO 3166-1 alpha-2, e.g. IT, FR, NL.
const COUNTRY_CODE = "^[A-Z]{2}$";

const addressProps = {
  label: { type: ["string", "null"], maxLength: 50, examples: ["Home"] },
  firstName: { type: "string", minLength: 1, maxLength: 100 },
  // Optional: a person may go by one name. A shop that needs a family name says
  // so with `customer_required_fields` (`last_name`), and checkout asks for it
  // then; the address book is the person's own and refuses no one for it.
  lastName: { type: ["string", "null"], minLength: 1, maxLength: 100 },
  company: { type: ["string", "null"], maxLength: 100 },
  address1: { type: "string", minLength: 1, maxLength: 200 },
  address2: { type: ["string", "null"], maxLength: 200 },
  city: { type: "string", minLength: 1, maxLength: 100 },
  // Optional: many EU countries don't use a province/state.
  province: { type: ["string", "null"], maxLength: 100 },
  zip: { type: "string", minLength: 1, maxLength: 20 },
  countryCode: { type: "string", pattern: COUNTRY_CODE, examples: ["IT"] },
  phone: { type: ["string", "null"], pattern: E164, examples: ["+393401234567"] },
  ...addressExtrasBodyProperties,
  // Which of the account's own contact numbers to ring for this delivery (M54
  // T54.1). The service checks it belongs to the caller — a shape check cannot.
  userPhoneId: { type: ["string", "null"], maxLength: 64 },
  // The place this address is in (M54 T54.5). Optional and validated against
  // the tree in the service — the free-text columns are kept either way.
  divisionId: { type: ["string", "null"], maxLength: 64 },
  isDefault: { type: "boolean" },
} as const;

export const createAddressBodySchema = {
  type: "object",
  required: ["firstName", "address1", "countryCode", "zip"],
  // `city` may be left out when the address names its place: the city is read
  // from the place's ancestors, and the service asks for it when the place is
  // above any city (a province alone). Without a place it is required, as before.
  anyOf: [
    { required: ["city"] },
    { required: ["divisionId"], properties: { divisionId: { type: "string", maxLength: 64 } } },
  ],
  properties: addressProps,
  additionalProperties: false,
} as const;

// Partial update — every field optional, same constraints when present.
export const updateAddressBodySchema = {
  type: "object",
  properties: addressProps,
  additionalProperties: false,
  minProperties: 1,
} as const;

export const addressIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

const addressSchema = namedSchema("Address", {
  type: "object",
  properties: {
    id: { type: "string" },
    label: { type: ["string", "null"] },
    firstName: { type: ["string", "null"] },
    lastName: { type: ["string", "null"] },
    company: { type: ["string", "null"] },
    address1: { type: "string" },
    address2: { type: ["string", "null"] },
    city: { type: "string" },
    province: { type: ["string", "null"] },
    zip: { type: "string" },
    countryCode: { type: "string" },
    phone: { type: ["string", "null"] },
    ...addressExtrasProperties,
    userPhoneId: { type: ["string", "null"] },
    divisionId: { type: ["string", "null"] },
    isDefault: { type: "boolean" },
  },
} as const);

export const addressResponseSchema = {
  type: "object",
  properties: { address: addressSchema },
} as const;

export const addressListResponseSchema = {
  type: "object",
  required: ["addresses", "total", "page", "pageSize"],
  properties: { addresses: { type: "array", items: addressSchema }, ...paginationMetaProperties },
} as const;
