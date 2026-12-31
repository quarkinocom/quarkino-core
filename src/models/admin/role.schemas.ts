/**
 * Request/response schemas for the roles admin API (M33 T33.1c).
 *
 * Every string carries a `maxLength` and every array a `maxItems` at the moment
 * it is written, because `docs/endpoints/input-bounds-baseline.json` is a
 * ratchet that may only go down (#532) — an unbounded input added here would
 * fail the conformance sweep rather than be caught in review.
 */
import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { declaredCapabilities } from "../../services/authz/capability-registry.js";
import { defineListContract } from "../../utils/list-query.js";
import { actorSchema, expectedVersionSchema, recordVersionSchema } from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** What the roles list can be sorted and bounded by (#544 T544.4). */
export const roleListContract = defineListContract({
  model: "Role",
  sortable: { sortOrder: "sortOrder", key: "key", createdAt: "createdAt" },
  defaultSort: ["sortOrder", "key"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "name"],
  flags: { isSystem: "isSystem" },
});

/** The vocabulary, so an unknown capability is refused by the schema. */

/**
 * The same vocabulary, plus the two scoped forms of each (#989).
 *
 * `users:manage`, `users:manage@own`, `users:manage@all_orgs`. An ENUM rather
 * than a pattern, deliberately: it is sixty entries, it costs nothing to
 * generate, the schema still refuses everything else, and the published
 * OpenAPI then says exactly what an operator may grant instead of leaving a
 * regex for a client to interpret.
 *
 * `@` and not `:` because a capability already contains a colon — see
 * `parseScopedCapability`, which is the reader this has to agree with.
 *
 * `maxItems` stays at the CAPABILITY count and not this array's length: a
 * capability may appear once, scoped or not, and `assertKnownCapabilities`
 * refuses a body that names one twice.
 */
function grantableCapabilities(): { enum: string[]; maxItems: number } {
  // Every capability a registered unit declares, read when the route is
  // registered (F-233): the core's list alone refused a project module's
  // capability before the service could look at it. A declared capability of a
  // unit that is off here still reaches the service, whose 422 names it.
  const keys = declaredCapabilities().map((declaration) => declaration.key);
  return {
    enum: [...keys, ...keys.map((c) => `${c}@own`), ...keys.map((c) => `${c}@all_orgs`)],
    maxItems: keys.length,
  };
}

/** A role's name and description in the reader's language, beside what is stored (`role-label.ts`). */
export const roleWordsProperties = {
  label: {
    type: "string",
    description:
      "`name` in the request's language while it is the one a system role was made with; a name " +
      "an operator wrote, as it is. Show this, and edit `name`.",
  },
  labelKey: {
    type: ["string", "null"],
    description: "The message of `label`; null for a name an operator wrote.",
  },
  localizedDescription: {
    type: ["string", "null"],
    description: "`description`, by the same rule.",
  },
} as const;

const roleSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    description: { type: ["string", "null"] },
    ...roleWordsProperties,
    level: { type: "integer" },
    isSystem: { type: "boolean" },
    sortOrder: { type: "integer" },
    capabilities: { type: "array", items: { type: "string" } },
    /** How many people hold it — the number a delete refusal has to name. */
    userCount: { type: "integer" },
    /** Moves with an edit and with a change of its grants (#95). */
    version: recordVersionSchema,
  },
  required: [
    "id",
    "key",
    "name",
    "level",
    "isSystem",
    "sortOrder",
    "capabilities",
    "userCount",
    "version",
  ],
} as const;

/** A role: the `Role` component (#20). Every role read and write answers with one. */
export const roleComponentSchema = { $id: "Role", ...roleSchema } as const;

/** A role, by reference to the `Role` component. */
const roleRef = { $ref: "Role#" } as const;

/**
 * The list names its array `roles` rather than `items` (#531): a generic key
 * forces every client to know which endpoint it called before it can read the
 * body.
 */
export const roleListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { roles: { type: "array", items: roleRef }, ...paginationMetaProperties },
  required: ["roles", "total", "page", "pageSize"],
} as const;

export const roleResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { role: roleRef },
  required: ["role"],
} as const;

export const roleListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...roleListContract.queryProperties, ...paginationQueryProperties },
} as const;

export const roleIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
  required: ["id"],
} as const;

export const userIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
  required: ["id"],
} as const;

const editableProps = {
  name: { type: "string", minLength: 1, maxLength: 120 },
  description: { type: ["string", "null"], maxLength: 500 },
  level: { type: "integer", minimum: 0, maximum: 1000 },
  sortOrder: { type: "integer", minimum: 0, maximum: 10000 },
} as const;

/** A function, not a constant: its vocabulary is the composed one (F-233). */
export function createRoleBodySchema() {
  const grantable = grantableCapabilities();
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      // Lower-snake so a key is safe in a URL, a config file and a grant string.
      key: { type: "string", minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9_]*$" },
      ...editableProps,
      capabilities: {
        type: "array",
        maxItems: grantable.maxItems,
        items: { type: "string", enum: grantable.enum },
      },
    },
    required: ["key", "name"],
    examples: [{ key: "warehouse", name: "Warehouse", capabilities: ["orders:manage"] }],
  } as const;
}

/** `key` is absent on purpose — see the service: a key is an address, not a label. */
export const updateRoleBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: { ...editableProps, version: expectedVersionSchema },
} as const;

/** A function, not a constant: its vocabulary is the composed one (F-233). */
export function setCapabilitiesBodySchema() {
  const grantable = grantableCapabilities();
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      capabilities: {
        type: "array",
        maxItems: grantable.maxItems,
        items: { type: "string", enum: grantable.enum },
      },
      version: expectedVersionSchema,
    },
    required: ["capabilities"],
    examples: [{ capabilities: ["orders:manage", "shipping:manage"] }],
  } as const;
}

export const setUserRolesBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    roleIds: {
      type: "array",
      maxItems: 20,
      items: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
  required: ["roleIds"],
  examples: [{ roleIds: ["role_sys_editor"] }],
} as const;

/**
 * `?reassignTo=` on a delete. Deleting a role that people hold is refused; this
 * is the documented way to say where they should go instead, so the destructive
 * path is explicit rather than a flag that silently orphans admins.
 */
export const deleteRoleQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    reassignTo: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description:
        "The role that takes over the people and the open invitations of this one. Without it, a " +
        "role still in use is not deleted (409 `role.still_assigned`).",
    },
  },
} as const;

export const userRolesResponseSchema = namedSchema("UserRoles", {
  type: "object",
  additionalProperties: false,
  properties: {
    userId: { type: "string" },
    // Beside the id, never instead of it (#545).
    user: actorSchema,
    roles: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          id: { type: "string" },
          key: { type: "string" },
          name: { type: "string" },
          label: {
            type: "string",
            description: "The role's `label`, as `GET /admin/roles` says it.",
          },
          labelKey: { type: ["string", "null"] },
          level: { type: "integer" },
          /**
           * When this grant stops applying (#150). Null is the ordinary case.
           * The administration surface shows expired grants rather than hiding
           * them, so an operator can see why somebody quietly lost access.
           */
          expiresAt: { type: ["string", "null"], format: "date-time" },
          expired: { type: "boolean" },
        },
        required: ["id", "key", "name", "level", "expiresAt", "expired"],
      },
    },
    capabilities: { type: "array", items: { type: "string" } },
  },
  required: ["userId", "roles", "capabilities"],
} as const);

/**
 * `PATCH /admin/users/:id/roles/:roleId` — bound one grant, or unbound it (#150).
 *
 * Its own act rather than a field on the wholesale replace: putting an end date
 * on somebody's access is what an operator does for a contractor, and it should
 * read as that in the audit log rather than as a side effect of "set this
 * person's roles".
 */
export const setAssignmentExpiryBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    expiresAt: {
      type: ["string", "null"],
      format: "date-time",
      description:
        "When the grant stops applying. Null removes the end date. The instant itself is " +
        "already outside the window — a grant expiring exactly now is expired.",
    },
  },
  required: ["expiresAt"],
  examples: [{ expiresAt: "2026-12-31T23:59:59.000Z" }, { expiresAt: null }],
} as const;

export const userRoleParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1, maxLength: 64 },
    roleId: { type: "string", minLength: 1, maxLength: 64 },
  },
  required: ["id", "roleId"],
} as const;

/**
 * What a role may be granted on this instance (M72 T72.5): the role editor's
 * catalogue. The capabilities of the kernel and of each enabled module, so a
 * module that is off lists none of its own, and one outside the core lists
 * what it declares. `grantedTo` is who holds it by default; a custom role holds
 * whatever an operator gave it.
 */
export const capabilityCatalogueResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["capabilities"],
  properties: {
    capabilities: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "label", "labelKey", "owner", "grantedTo", "developerOnly"],
        properties: {
          key: { type: "string", examples: ["orders:manage"] },
          label: {
            type: "string",
            description:
              "Its name in the request's language, or the key where its unit names none (#20 D14).",
            examples: ["Manage orders"],
          },
          labelKey: { type: ["string", "null"], examples: ["commerce_capability.orders.manage"] },
          owner: {
            type: "string",
            description: "The unit that declares it: `kernel`, or the module's id.",
            examples: ["commerce"],
          },
          grantedTo: {
            type: "array",
            description:
              "The system roles that hold it on every install and upgrade. Empty for one no " +
              "role holds until an operator grants it.",
            items: { type: "string" },
            examples: [["developer", "super_admin", "fulfillment"]],
          },
          developerOnly: {
            type: "boolean",
            description: "Held by the install tier alone: a super-admin can never be granted it.",
          },
        },
      },
    },
  },
} as const;
