/**
 * Request/response schemas for organisations, memberships and invitations
 * (M33 T33.4c).
 *
 * Every string carries a `maxLength` and every array a `maxItems` at the moment
 * it is written, because `docs/endpoints/input-bounds-baseline.json` is a
 * ratchet that may only go down (#532) — an unbounded input added here would
 * fail the conformance sweep rather than be caught in review.
 */
import { roleWordsProperties } from "./role.schemas.js";
import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { actorSchema } from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** What the organisations list can be sorted and bounded by (#544 T544.4). */
export const organizationListContract = defineListContract({
  model: "Organization",
  sortable: { isRoot: "isRoot", name: "name", key: "key", createdAt: "createdAt" },
  // Root first: it is the instance itself and the default acting context, so a
  // panel that lists organisations should open on it.
  defaultSort: ["-isRoot", "name"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

/** Members of one organisation — oldest first, as the membership list has been. */
export const membershipListContract = defineListContract({
  model: "Membership",
  sortable: { createdAt: "createdAt" },
  defaultSort: "createdAt",
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

/** Invitations for one organisation — newest first. */
export const invitationListContract = defineListContract({
  model: "OrganizationInvitation",
  sortable: { createdAt: "createdAt", expiresAt: "expiresAt" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

/** Storefront keys of one organisation — newest first (#1106). */
export const storefrontKeyListContract = defineListContract({
  model: "StorefrontKey",
  sortable: { createdAt: "createdAt", label: "label" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const membershipListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...membershipListContract.queryProperties, ...paginationQueryProperties },
} as const;

export const invitationListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...invitationListContract.queryProperties, ...paginationQueryProperties },
} as const;

const ORGANIZATION_STATUSES = ["ACTIVE", "SUSPENDED", "ARCHIVED"] as const;
const MEMBERSHIP_STATUSES = ["ACTIVE", "INVITED", "SUSPENDED"] as const;

/** Lower-snake with dashes, so a key is safe in a header and readable in a URL. */
const keyPattern = "^[a-z0-9][a-z0-9_-]{1,62}$";

const organizationSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    legalName: { type: ["string", "null"] },
    registrationNumber: { type: ["string", "null"] },
    vatId: { type: ["string", "null"] },
    vatIdCountry: { type: ["string", "null"] },
    contactEmail: { type: ["string", "null"] },
    contactPhone: { type: ["string", "null"] },
    status: { type: "string", enum: [...ORGANIZATION_STATUSES] },
    /** The instance itself. A client uses this to label the default context. */
    isRoot: { type: "boolean" },
    memberCount: { type: "integer" },
    createdAt: { type: "string" },
  },
  required: ["id", "key", "name", "status", "isRoot", "memberCount", "createdAt"],
} as const;

/** An organisation: the `Organisation` component (#20). */
export const organizationComponentSchema = { $id: "Organisation", ...organizationSchema } as const;

/** An organisation, by reference to the `Organisation` component. */
const organizationRef = { $ref: "Organisation#" } as const;

export const organizationListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    organizations: { type: "array", items: organizationRef },
    ...paginationMetaProperties,
  },
  required: ["organizations", "total", "page", "pageSize"],
} as const;

export const organizationResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { organization: organizationRef },
  required: ["organization"],
} as const;

export const organizationListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...organizationListContract.queryProperties,
    ...paginationQueryProperties,
    q: { type: "string", maxLength: 120 },
  },
} as const;

export const organizationIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: { type: "string", maxLength: 64 } },
  required: ["id"],
} as const;

const organizationWritableProperties = {
  name: { type: "string", minLength: 1, maxLength: 160 },
  legalName: { type: ["string", "null"], maxLength: 200 },
  registrationNumber: { type: ["string", "null"], maxLength: 64 },
  vatId: { type: ["string", "null"], maxLength: 64 },
  vatIdCountry: { type: ["string", "null"], minLength: 2, maxLength: 2 },
  contactEmail: { type: ["string", "null"], format: "email", maxLength: 254 },
  contactPhone: { type: ["string", "null"], maxLength: 32 },
  status: { type: "string", enum: [...ORGANIZATION_STATUSES] },
} as const;

export const createOrganizationBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string", pattern: keyPattern, maxLength: 63 },
    ...organizationWritableProperties,
  },
  required: ["key", "name"],
} as const;

export const updateOrganizationBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    key: { type: "string", pattern: keyPattern, maxLength: 63 },
    ...organizationWritableProperties,
  },
} as const;

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

const memberSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    userId: { type: "string" },
    // The shared representation (#545) beside the fields this schema already
    // hand-rolled. Those stay — removing them would break a client — but the
    // three different answers to "who is this" were the inconsistency the issue
    // was raised about, and now every surface carries the same one too.
    user: actorSchema,
    email: { type: ["string", "null"] },
    firstName: { type: ["string", "null"] },
    lastName: { type: ["string", "null"] },
    roleId: { type: ["string", "null"] },
    roleKey: { type: ["string", "null"] },
    status: { type: "string", enum: [...MEMBERSHIP_STATUSES] },
    /** When the membership stops applying (#150); null means it does not. */
    expiresAt: { type: ["string", "null"], format: "date-time" },
    /** Its date has passed — reported beside the status, not folded into it. */
    expired: { type: "boolean" },
    /** What the status means once the organisation's own, and the expiry, have been applied. */
    effectiveStatus: { type: "string", enum: [...MEMBERSHIP_STATUSES] },
    createdAt: { type: "string" },
  },
  required: [
    "userId",
    "email",
    "roleId",
    "status",
    "expiresAt",
    "expired",
    "effectiveStatus",
    "createdAt",
  ],
} as const;

export const memberListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { members: { type: "array", items: memberSchema }, ...paginationMetaProperties },
  required: ["members", "total", "page", "pageSize"],
} as const;

export const assignableRoleListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...paginationQueryProperties },
} as const;

export const assignableRoleListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    roles: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "id",
          "key",
          "name",
          "description",
          "label",
          "labelKey",
          "localizedDescription",
          "level",
          "isSystem",
        ],
        properties: {
          id: { type: "string" },
          key: { type: "string" },
          name: { type: "string" },
          description: { type: ["string", "null"] },
          ...roleWordsProperties,
          level: { type: "integer" },
          isSystem: { type: "boolean" },
        },
      },
    },
    ...paginationMetaProperties,
  },
  required: ["roles", "total", "page", "pageSize"],
} as const;

export const memberResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { member: memberSchema },
  required: ["member"],
} as const;

export const memberParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", maxLength: 64 },
    userId: { type: "string", maxLength: 64 },
  },
  required: ["id", "userId"],
} as const;

export const updateMemberBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    /** `null` is a member with no back-office role here — a real state. */
    roleId: { type: ["string", "null"], maxLength: 64 },
    status: { type: "string", enum: [...MEMBERSHIP_STATUSES] },
    /**
     * An end date for the membership (#150) — a contractor, temporary cover.
     * Null removes it. Enforced at read time, so it takes effect at the instant
     * it passes rather than when a sweep next runs.
     */
    expiresAt: { type: ["string", "null"], format: "date-time" },
  },
} as const;

export const removedResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { removed: { type: "boolean" } },
  required: ["removed"],
} as const;

export const deletedResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { deleted: { type: "boolean" } },
  required: ["deleted"],
} as const;

// ---------------------------------------------------------------------------
// Invitations
// ---------------------------------------------------------------------------

/**
 * The invitation as an admin sees it. **No token field, on purpose.** The raw
 * token leaves the system exactly once, by email; putting it in a response would
 * put a live credential into an access log, a browser history and a screenshot.
 */
const invitationSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    email: { type: "string" },
    roleId: { type: ["string", "null"] },
    roleKey: { type: ["string", "null"] },
    status: { type: "string", enum: ["PENDING", "ACCEPTED", "REVOKED", "EXPIRED"] },
    expiresAt: { type: "string" },
    createdAt: { type: "string" },
    acceptedAt: { type: ["string", "null"] },
  },
  required: ["id", "email", "roleId", "status", "expiresAt", "createdAt"],
} as const;

export const invitationListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    invitations: { type: "array", items: invitationSchema },
    ...paginationMetaProperties,
  },
  required: ["invitations", "total", "page", "pageSize"],
} as const;

export const invitationResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { invitation: invitationSchema },
  required: ["invitation"],
} as const;

export const createInvitationBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    email: { type: "string", format: "email", minLength: 3, maxLength: 254 },
    roleId: { type: ["string", "null"], maxLength: 64 },
  },
  required: ["email"],
} as const;

export const invitationParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", maxLength: 64 },
    invitationId: { type: "string", maxLength: 64 },
  },
  required: ["id", "invitationId"],
} as const;

// ---------------------------------------------------------------------------
// Storefront keys (#1106)
// ---------------------------------------------------------------------------

const storefrontKeySchema = namedSchema("StorefrontKey", {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    key: {
      type: "string",
      description:
        "What the storefront sends as `x-storefront-key`. Public by design: it names the " +
        "storefront and grants nothing, so it is shown on every read, not only on create.",
    },
    label: { type: "string" },
    status: { type: "string", enum: ["ACTIVE", "REVOKED"] },
    createdAt: { type: "string", format: "date-time" },
    revokedAt: { type: ["string", "null"], format: "date-time" },
  },
  required: ["id", "key", "label", "status", "createdAt", "revokedAt"],
} as const);

export const storefrontKeyListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...storefrontKeyListContract.queryProperties, ...paginationQueryProperties },
} as const;

export const storefrontKeyListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    storefrontKeys: { type: "array", items: storefrontKeySchema },
    ...paginationMetaProperties,
  },
  required: ["storefrontKeys", "total", "page", "pageSize"],
} as const;

export const storefrontKeyResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { storefrontKey: storefrontKeySchema },
  required: ["storefrontKey"],
} as const;

export const createStorefrontKeyBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    label: {
      type: "string",
      minLength: 1,
      maxLength: 120,
      description: "The operator's name for the storefront, such as “main site”.",
    },
  },
  required: ["label"],
} as const;

export const storefrontKeyParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", maxLength: 64 },
    keyId: { type: "string", maxLength: 64 },
  },
  required: ["id", "keyId"],
} as const;

// ---------------------------------------------------------------------------
// Self-service
// ---------------------------------------------------------------------------

export const myOrganizationsResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    organizations: {
      type: "array",
      maxItems: 200,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          id: { type: "string" },
          key: { type: "string" },
          name: { type: "string" },
          isRoot: { type: "boolean" },
          roleId: { type: ["string", "null"] },
          status: {
            type: "string",
            enum: [...MEMBERSHIP_STATUSES],
            description:
              "The EFFECTIVE status: that of the membership, narrowed by its end date and by the organization's own status.",
          },
        },
        required: ["id", "key", "name", "isRoot", "roleId", "status"],
      },
    },
  },
  required: ["organizations"],
} as const;

export const acceptInvitationParamsSchema = {
  type: "object",
  additionalProperties: false,
  // The raw token. Bounded like any other input, and never logged.
  properties: { token: { type: "string", minLength: 16, maxLength: 128 } },
  required: ["token"],
} as const;

export const acceptInvitationResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    organizationId: { type: "string" },
    organizationKey: { type: "string" },
    organizationName: { type: "string" },
  },
  required: ["organizationId", "organizationKey", "organizationName"],
} as const;
