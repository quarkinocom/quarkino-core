/**
 * An organisation's departments and their members (#181): `/admin/departments`.
 *
 * A department's name and description are locale maps (`{ "en": "Sales",
 * "fa": "فروش" }`): each organisation names its own teams, in the languages its
 * operators read. Nothing here names a person beyond the member list, which an
 * operator managing the team needs to see.
 */
import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { namedSchema } from "../named-schema.js";

/** What the list can be sorted and searched by. */
export const departmentListContract = defineListContract({
  model: "Department",
  sortable: { key: "key", sortOrder: "sortOrder", createdAt: "createdAt" },
  defaultSort: ["sortOrder", "key"],
  search: ["key"],
});

/** The shape a key takes: what the migration's CHECK holds too. */
export const DEPARTMENT_KEY_PATTERN = "^[a-z][a-z0-9_]{0,63}$";

/** A locale code → text, at most one entry per language an instance could serve. */
const localeMapSchema = (maxLength: number) =>
  ({
    type: "object",
    minProperties: 1,
    maxProperties: 30,
    propertyNames: { type: "string", pattern: "^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$", maxLength: 16 },
    additionalProperties: { type: "string", minLength: 1, maxLength },
  }) as const;

const nameMap = localeMapSchema(120);
const descriptionMap = localeMapSchema(2000);

const departmentSchema = namedSchema("Department", {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    key: {
      type: "string",
      description: "Stable within the organisation: what a client, a seed or a recipe names it by.",
    },
    name: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "The label in each language: locale code → text.",
    },
    description: {
      type: ["object", "null"],
      additionalProperties: { type: "string" },
    },
    isActive: {
      type: "boolean",
      description:
        "A deactivated department keeps its members and what refers to it, and is no longer " +
        "offered as a place to route or transfer to.",
    },
    sortOrder: { type: "integer" },
    memberCount: {
      type: "integer",
      description: "Every member row, including ones whose organisation membership is suspended.",
    },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
  required: [
    "id",
    "key",
    "name",
    "description",
    "isActive",
    "sortOrder",
    "memberCount",
    "createdAt",
    "updatedAt",
  ],
} as const);

const memberSchema = namedSchema("DepartmentMember", {
  type: "object",
  additionalProperties: false,
  properties: {
    userId: { type: "string" },
    email: { type: ["string", "null"] },
    firstName: { type: ["string", "null"] },
    lastName: { type: ["string", "null"] },
    isLead: {
      type: "boolean",
      description:
        "The team's lead. A fact about the team that a module may read (the helpdesk's " +
        "leads-only settings); the person's powers still come from their role.",
    },
    membershipStatus: {
      type: "string",
      enum: ["ACTIVE", "INVITED", "SUSPENDED", "NONE"],
      description:
        "The person's membership of the organisation as it stands now: an expired one and one " +
        "in a suspended organisation read `SUSPENDED`. `NONE` once the membership is gone.",
    },
    inForce: {
      type: "boolean",
      description:
        "Whether this place on the team counts. False while the membership is not `ACTIVE`: the " +
        "row is kept, and counts again when the membership does.",
    },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
  required: [
    "userId",
    "email",
    "firstName",
    "lastName",
    "isLead",
    "membershipStatus",
    "inForce",
    "createdAt",
    "updatedAt",
  ],
} as const);

export const departmentIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
  required: ["id"],
} as const;

export const departmentMemberParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1, maxLength: 64 },
    userId: { type: "string", minLength: 1, maxLength: 64 },
  },
  required: ["id", "userId"],
} as const;

export const departmentListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...departmentListContract.queryProperties,
    ...paginationQueryProperties,
    isActive: { type: "boolean", description: "Only active, or only deactivated, departments." },
  },
} as const;

export const departmentMemberListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...paginationQueryProperties },
} as const;

export const departmentListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    departments: { type: "array", items: departmentSchema },
    ...paginationMetaProperties,
  },
  required: ["departments", "total", "page", "pageSize"],
} as const;

export const departmentResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { department: departmentSchema },
  required: ["department"],
} as const;

export const departmentMemberListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    members: { type: "array", items: memberSchema },
    ...paginationMetaProperties,
  },
  required: ["members", "total", "page", "pageSize"],
} as const;

export const departmentMemberResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { member: memberSchema },
  required: ["member"],
} as const;

export const createDepartmentBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string", pattern: DEPARTMENT_KEY_PATTERN, maxLength: 64 },
    name: nameMap,
    description: { anyOf: [descriptionMap, { type: "null" }] },
    isActive: { type: "boolean" },
    sortOrder: { type: "integer", minimum: -100000, maximum: 100000 },
  },
  required: ["key", "name"],
} as const;

export const updateDepartmentBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    ...createDepartmentBodySchema.properties,
    // #182 C8: with `isActive: false`, where the department's open work moves.
    reassignTo: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description:
        "With `isActive: false`: another active department of the organisation, to which the open work routed here (helpdesk conversations) moves. Without it, deactivating a department that holds open work is 409 `department.has_open_work`.",
    },
  },
} as const;

export const addDepartmentMemberBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    userId: { type: "string", minLength: 1, maxLength: 64 },
    isLead: { type: "boolean" },
  },
  required: ["userId"],
} as const;

export const updateDepartmentMemberBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: { isLead: { type: "boolean" } },
  required: ["isLead"],
} as const;
