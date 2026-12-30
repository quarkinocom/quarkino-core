import {
  OPEN_REASON,
  openResponse,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { SURFACE_TYPES } from "../../services/fields/surfaces.js";
import { PROFILE_SURFACES } from "../../services/user/profile-fields/effective.js";
import { namedSchema } from "../named-schema.js";

/**
 * The list of definitions is in the author's order (F-291): `sortOrder`, then
 * `key`. It used to be the day of creation, and `sortOrder` was stored and never read.
 */
export const profileFieldListContract = defineListContract({
  model: "ProfileFieldDefinition",
  sortable: { sortOrder: "sortOrder", key: "key", createdAt: "createdAt" },
  defaultSort: ["sortOrder", "key"],
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  flags: { isActive: "isActive" },
});

/**
 * Request/response schemas for profile field definitions (M35 T34.5a).
 *
 * `type` is enumerated from the REGISTRY's profile allow-list rather than
 * hand-listed. Widening the surface is then one line in `fields/surfaces.ts`
 * and the API follows — which is T35.1d's AC3 ("widening a surface needs no
 * change to a type") extended to the schema that fronts it.
 */
const profileFieldTypeSchema = {
  type: "string",
  enum: [...SURFACE_TYPES.profile],
} as const;

/**
 * The same pattern `unique-index.ts` enforces before the key reaches a
 * statement. Declared in both places on purpose: this one gives the caller a
 * 400 with a useful message, and that one is the boundary that would still
 * hold if a row arrived any other way.
 */
const KEY_PATTERN = "^[a-z][a-z0-9_]{0,50}$";

/** A profile field's config follows its field type (#1096). */
const configSchema = openResponse(OPEN_REASON.fieldConfig, { nullable: true });

/**
 * Role IDs, bounded. Presence and obligation are separate sets on purpose
 * (T34.5b): "an accountant is asked for a VAT number" and "an accountant must
 * answer it" are two decisions, and one flag for both makes every optional
 * question mandatory for somebody.
 */
const roleIdsSchema = {
  type: "array",
  maxItems: 100,
  uniqueItems: true,
  items: { type: "string", minLength: 1, maxLength: 60 },
} as const;

const surfacesSchema = {
  type: "array",
  description:
    "Where an answer is WRITTEN: `profile` is the person's own form, `operator` the back " +
    "office's. It does not decide who reads it. Every answer is returned to the person it is about, whichever surface wrote it: on `GET /me/profile` and in their data export, because a person may read what is held about them (GDPR Art. 15). Do not declare a field whose answer they must not see (#1126).",
  maxItems: PROFILE_SURFACES.length,
  uniqueItems: true,
  items: { type: "string", enum: [...PROFILE_SURFACES] },
} as const;

export const createProfileFieldBodySchema = {
  type: "object",
  required: ["key", "type", "label"],
  additionalProperties: false,
  properties: {
    key: { type: "string", pattern: KEY_PATTERN, maxLength: 51 },
    type: profileFieldTypeSchema,
    label: { type: "string", minLength: 1, maxLength: 200 },
    helpText: { type: ["string", "null"], maxLength: 1000 },
    placeholder: { type: ["string", "null"], maxLength: 200 },
    config: configSchema,
    isRequired: { type: "boolean" },
    involvedRoleIds: roleIdsSchema,
    requiredRoleIds: roleIdsSchema,
    surfaces: surfacesSchema,
    isUnique: { type: "boolean" },
    isSearchable: { type: "boolean" },
    groupKey: { type: ["string", "null"], maxLength: 100 },
    sortOrder: { type: "integer", minimum: 0, maximum: 100000 },
  },
} as const;

export const updateProfileFieldBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    type: profileFieldTypeSchema,
    label: { type: "string", minLength: 1, maxLength: 200 },
    helpText: { type: ["string", "null"], maxLength: 1000 },
    placeholder: { type: ["string", "null"], maxLength: 200 },
    config: configSchema,
    isRequired: { type: "boolean" },
    involvedRoleIds: roleIdsSchema,
    requiredRoleIds: roleIdsSchema,
    surfaces: surfacesSchema,
    isUnique: { type: "boolean" },
    isSearchable: { type: "boolean" },
    groupKey: { type: ["string", "null"], maxLength: 100 },
    sortOrder: { type: "integer", minimum: 0, maximum: 100000 },
    isActive: { type: "boolean" },
  },
} as const;

export const listProfileFieldsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...profileFieldListContract.queryProperties,
    includeInactive: { type: "boolean" },
    ...paginationQueryProperties,
  },
} as const;

const profileFieldSchema = namedSchema("ProfileField", {
  type: "object",
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    type: profileFieldTypeSchema,
    label: { type: "string" },
    helpText: { type: ["string", "null"], maxLength: 1000 },
    placeholder: { type: ["string", "null"], maxLength: 200 },
    config: configSchema,
    isRequired: { type: "boolean" },
    involvedRoleIds: roleIdsSchema,
    requiredRoleIds: roleIdsSchema,
    surfaces: surfacesSchema,
    isUnique: { type: "boolean" },
    isSearchable: { type: "boolean" },
    groupKey: { type: ["string", "null"], maxLength: 100 },
    sortOrder: { type: "integer" },
    isActive: { type: "boolean" },
    createdAt: { type: "string", format: "date-time" },
    answerCount: {
      type: "integer",
      description:
        "How many live accounts have answered it; a cleared answer is not one. Above zero, the " +
        "field cannot be deleted. On the list and the single read; a write's answer leaves it out, " +
        "and so does an answer to an operator of one organisation.",
    },
  },
} as const);

export const profileFieldResponseSchema = {
  type: "object",
  properties: { field: profileFieldSchema },
} as const;

export const profileFieldListResponseSchema = {
  type: "object",
  required: ["fields", "total", "page", "pageSize"],
  properties: { fields: { type: "array", items: profileFieldSchema }, ...paginationMetaProperties },
} as const;

export const profileFieldIdParamsSchema = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1 } },
} as const;
