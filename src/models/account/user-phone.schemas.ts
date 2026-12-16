import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/**
 * The wire shape of a person's contact numbers (M54 T54.1).
 *
 * The number is validated LOOSELY here and strictly in the service. The schema
 * bounds the length so a megabyte of text never reaches a regex; the service
 * runs `normalisePhoneNumber` and refuses with a message that names the format.
 * A JSON-Schema `pattern` alone would reject `+39 340 123 4567` — a number this
 * system accepts and normalises — and it would do it with a 400 whose body says
 * only that a pattern failed.
 */

const phoneProps = {
  number: { type: "string", minLength: 6, maxLength: 32, examples: ["+393401234567"] },
  label: { type: ["string", "null"], maxLength: 50, examples: ["Mobile"] },
  isPrimary: { type: "boolean" },
} as const;

export const createUserPhoneBodySchema = {
  type: "object",
  required: ["number"],
  properties: phoneProps,
  additionalProperties: false,
} as const;

export const updateUserPhoneBodySchema = {
  type: "object",
  properties: phoneProps,
  additionalProperties: false,
  minProperties: 1,
} as const;

export const userPhoneIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

const userPhoneSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    number: { type: "string" },
    label: { type: ["string", "null"] },
    isPrimary: { type: "boolean" },
    verifiedAt: { type: ["string", "null"], format: "date-time" },
  },
} as const;

export const userPhoneResponseSchema = {
  type: "object",
  properties: { phone: userPhoneSchema },
} as const;

/**
 * Paginated, on the address book's precedent (#531, #544).
 *
 * The first draft of this file argued for an exemption — one person's numbers
 * are a handful, and paging three rows reads as ceremony. The pagination guard
 * refused it and was right: every exemption in that list is bounded by CODE (a
 * registry, a closed vocabulary, a schema cap), and this list is bounded by
 * nothing at all. Nothing stops an account accumulating ten thousand rows, and
 * "people will not do that" is not a bound. `/me/addresses` is the same shape
 * and the same argument, and it paginates.
 */
export const userPhoneListContract = defineListContract({
  model: "UserPhone",
  sortable: { isPrimary: "isPrimary", createdAt: "createdAt", updatedAt: "updatedAt" },
  defaultSort: ["-isPrimary", "createdAt"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const userPhoneListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...userPhoneListContract.queryProperties, ...paginationQueryProperties },
} as const;

export const userPhoneListResponseSchema = {
  type: "object",
  required: ["phones", "total", "page", "pageSize"],
  properties: {
    phones: { type: "array", items: userPhoneSchema },
    ...paginationMetaProperties,
  },
} as const;
