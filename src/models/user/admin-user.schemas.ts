/** JSON schemas for the admin user-management API. Mirror the DTOs in admin-user.types.ts. */
import { labelFilterQueryProperty } from "../labels/label.schemas.js";
import {
  addressExtrasProperties,
  openResponse,
  paginationMetaProperties,
} from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

const nullableString = { type: ["string", "null"] } as const;

// E.164 international phone format, e.g. +393401234567.
const E164 = "^\\+[1-9]\\d{6,14}$";
// BCP-47-ish locale: "en", "it", "en-US".
const LOCALE = "^[a-z]{2}(-[A-Z]{2})?$";

/** Admin creates a new customer account. Unknown fields are rejected (400). */
export const createUserBodySchema = {
  type: "object",
  description:
    "Which of `email` and `phone` must be present is the instance's `auth_required_identifiers`; " +
    "the default requires an email.",
  properties: {
    email: { type: ["string", "null"], format: "email", examples: ["new-customer@example.com"] },
    firstName: { type: ["string", "null"], maxLength: 100 },
    lastName: { type: ["string", "null"], maxLength: 100 },
    phone: { type: ["string", "null"], pattern: E164, examples: ["+393401234567"] },
    locale: { type: "string", pattern: LOCALE, examples: ["it"] },
    marketingConsent: { type: "boolean" },
    // Admin vouches the address is already valid → no verification email is sent.
    emailVerified: { type: "boolean", default: false },
  },
  additionalProperties: false,
} as const;

/** Admin changes a user's email; `markVerified` skips the re-verification email. */
export const changeEmailBodySchema = {
  type: "object",
  required: ["email"],
  properties: {
    // Null removes the address, and is refused where the account would then
    // lack an identifier this instance requires.
    email: { type: ["string", "null"], format: "email", examples: ["corrected@example.com"] },
    markVerified: { type: "boolean", default: false },
  },
  additionalProperties: false,
} as const;

/** A number put in force for a person who lost theirs (#252), with the reason kept. */
export const overridePhoneBodySchema = {
  type: "object",
  required: ["phone", "reason"],
  properties: {
    phone: { type: "string", minLength: 1, maxLength: 32, examples: ["+989121234567"] },
    reason: {
      type: "string",
      minLength: 3,
      maxLength: 500,
      description: "Why, in the operator's words: how the caller was verified. Kept in the log.",
    },
  },
  additionalProperties: false,
} as const;

/** Promote/demote a user. `password` is required (min 8) only when promoting to ADMIN. */
export const changeRoleBodySchema = {
  type: "object",
  required: ["role"],
  properties: {
    role: { type: "string", enum: ["CUSTOMER", "ADMIN"] },
    password: { type: "string", minLength: 8, examples: ["a-fresh-strong-passphrase"] },
  },
  additionalProperties: false,
} as const;

/** Assign an admin's capability tier (M9 RBAC). */

export const verifyEmailParamsSchema = {
  type: "object",
  required: ["token"],
  properties: { token: { type: "string" } },
  additionalProperties: false,
} as const;

const adminUserListItemSchema = {
  type: "object",
  required: ["id", "email", "role", "status", "createdAt"],
  properties: {
    id: { type: "string" },
    email: nullableString,
    firstName: nullableString,
    lastName: nullableString,
    phone: nullableString,
    role: { type: "string", enum: ["CUSTOMER", "ADMIN"] },
    status: { type: "string", enum: ["ACTIVE", "DISABLED"] },
    emailVerifiedAt: nullableString,
    lastLoginAt: nullableString,
    createdAt: { type: "string", format: "date-time" },
  },
} as const;

/** A row of the users list: the account, and each module's figure beside it (#222). */
const adminUserListRowSchema = {
  ...adminUserListItemSchema,
  properties: {
    ...adminUserListItemSchema.properties,
    summaries: openResponse(
      "What the instance's modules say about this person, by the module's key, each only for an " +
        "operator who may read the page it comes from: `commerce.orders` (`count`).",
    ),
  },
} as const;

export const addressSchema = {
  type: "object",
  required: ["id", "address1", "city", "zip", "countryCode", "isDefault"],
  properties: {
    id: { type: "string" },
    label: nullableString,
    firstName: nullableString,
    lastName: nullableString,
    company: nullableString,
    address1: { type: "string" },
    address2: nullableString,
    city: { type: "string" },
    province: nullableString,
    zip: { type: "string" },
    countryCode: { type: "string" },
    phone: nullableString,
    ...addressExtrasProperties,
    divisionId: nullableString,
    isDefault: { type: "boolean" },
  },
} as const;

const adminUserDetailSchema = {
  type: "object",
  required: [
    ...adminUserListItemSchema.required,
    "locale",
    "marketingConsent",
    "counts",
    "addresses",
  ],
  properties: {
    ...adminUserListItemSchema.properties,
    phoneVerifiedAt: nullableString,
    pendingPhone: {
      description:
        "A new number support asked for, waiting for the code sent to it (#252); null when " +
        "there is none. Not the account's number, and no way in, until the code is entered.",
      type: ["object", "null"],
      required: ["phone", "expiresAt"],
      additionalProperties: false,
      properties: {
        phone: { type: "string" },
        expiresAt: { type: "string", format: "date-time" },
      },
    },
    locale: { type: "string" },
    marketingConsent: { type: "boolean" },
    updatedAt: { type: "string", format: "date-time" },
    deletedAt: nullableString,
    counts: {
      type: "object",
      required: ["addresses", "submissions"],
      properties: { addresses: { type: "integer" }, submissions: { type: "integer" } },
    },
    addresses: { type: "array", items: addressSchema },
    // Who the person is to other systems (M81 T81.11). The subject is the
    // provider's id for them: what an operator searches the list by.
    identities: {
      type: "array",
      items: {
        type: "object",
        required: ["provider", "label", "subject", "linkedAt", "verifiedAt", "lastSeenAt"],
        properties: {
          provider: { type: "string" },
          label: { type: "string" },
          subject: { type: "string" },
          linkedAt: { type: "string", format: "date-time" },
          verifiedAt: { type: "string", format: "date-time" },
          lastSeenAt: nullableString,
        },
      },
    },
  },
} as const;

/**
 * A user as an operator reads one: the `User` component (#20). Every admin read, create and
 * change of one account answers with it; the list's rows are the shorter `adminUserListItemSchema`.
 */
export const userComponentSchema = { $id: "User", ...adminUserDetailSchema } as const;

/** A user, by reference to the `User` component. */
export const userSchema = { $ref: "User#" } as const;

/** What the admin user list can be sorted and bounded by (#544 T544.3). */
export const userListContract = defineListContract({
  model: "User",
  sortable: { createdAt: "createdAt", email: "email", lastLoginAt: "lastLoginAt" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const listUsersQuerySchema = {
  type: "object",
  properties: {
    ...userListContract.queryProperties,
    label: labelFilterQueryProperty,
    q: { type: "string" },
    role: { type: "string", enum: ["CUSTOMER", "ADMIN"] },
    status: { type: "string", enum: ["ACTIVE", "DISABLED"] },
    group: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description:
        "A customer group's id: the accounts put in it. The default group has no rows of its " +
        "own, so whoever falls into it by belonging to none is not listed.",
    },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;

/**
 * The export takes every filter the list takes (F-285), so the same query cuts
 * the same set on both. `page`, `pageSize` and `sort` are accepted and ignored:
 * the file is the whole set.
 */
export const exportUsersQuerySchema = listUsersQuerySchema;

export const adminUserListResponseSchema = {
  type: "object",
  required: ["users", "total", "page", "pageSize"],
  properties: {
    users: { type: "array", items: adminUserListRowSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

export const adminUserResponseSchema = {
  type: "object",
  required: ["user"],
  properties: { user: userSchema },
} as const;

/** One person's page: the account, and what each module says beside it (#222). */
export const adminUserPageResponseSchema = {
  ...adminUserResponseSchema,
  properties: {
    ...adminUserResponseSchema.properties,
    summaries: openResponse(
      "What the instance's modules say about this person, by the module's key, each only for an " +
        "operator who may read the page it comes from, and in the acting organisation where its " +
        "rows have one. `commerce.orders`: `count`, `lastPaidAt` and `spend`, a row per currency " +
        "(`currency`, `orders`, `totalMinor`, `refundedMinor`). `wallet.balances`: `balances`, " +
        "a row per currency (`currency`, `balanceMinor`). Never to be added across currencies.",
    ),
  },
} as const;

/**
 * The answer to the coarse ADMIN↔CUSTOMER flip (#817).
 *
 * `roleKeys` is the whole point. Demotion clears the password and leaves the
 * role assignments standing, so "demote" takes away the ability to sign in as
 * an administrator and not the grants — and a re-promotion the operator
 * believes creates a blank admin restores every capability the account had.
 * Nothing in the response, the audit row or the panel said which of those had
 * happened; an operator could only find out by reading `RoleAssignment`.
 *
 * ALWAYS present, in both directions, and deliberately one field rather than
 * `retained` and `restored`: it is one fact — what this account still holds —
 * and two names for it would disagree the first time somebody read only one.
 */
export const adminUserRoleResponseSchema = {
  type: "object",
  required: ["user", "roleKeys"],
  properties: {
    user: userSchema,
    roleKeys: {
      type: "array",
      items: { type: "string" },
      description:
        "The role grants this account holds AFTER the change. Demotion does not remove them and " +
        "promotion does not create them, so a non-empty list here after a demotion is the account " +
        "keeping its grants, and a non-empty list after a promotion is the account getting them back.",
    },
  },
} as const;

export const idParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;

export const userAddressParamsSchema = {
  type: "object",
  required: ["id", "addressId"],
  properties: { id: { type: "string" }, addressId: { type: "string" } },
  additionalProperties: false,
} as const;

export const addressListResponseSchema = {
  type: "object",
  required: ["addresses", "total", "page", "pageSize"],
  properties: { addresses: { type: "array", items: addressSchema }, ...paginationMetaProperties },
} as const;

/**
 * `POST /admin/users/{id}/absorb` (M81 T81.12): the account in the path
 * absorbs `fromUserId`. The reason is the operator's own words, kept on the
 * audit entry; a merge is not undone, so it is never made without one.
 */
export const absorbUserBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["fromUserId", "reason"],
  properties: {
    fromUserId: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description: "The account that is absorbed, and closed for good.",
    },
    reason: {
      type: "string",
      minLength: 1,
      maxLength: 500,
      description: "Why the two accounts are one person's. Kept on the audit entry.",
    },
    dryRun: {
      type: "boolean",
      description:
        "Answer what the merge would move, or refuse as it would, and change nothing. It asks " +
        "for the same permission and step-up.",
    },
  },
} as const;

export const absorbUserResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["fromUserId", "intoUserId", "absorbed", "moved", "steps", "dryRun"],
  properties: {
    fromUserId: { type: "string", description: "The absorbed account: a tombstone now." },
    intoUserId: { type: "string", description: "The surviving account." },
    absorbed: {
      type: "boolean",
      description:
        "False where the account had already been absorbed into this one: nothing was written. " +
        "On a dry run, whether the merge would happen.",
    },
    moved: {
      type: "object",
      additionalProperties: { type: "integer" },
      description:
        "How many rows changed owner, or on a dry run would, by record type; a type with none is " +
        "left out. The balance moves through the ledger and is not among them, and what a merge " +
        "step moves itself is under `steps`.",
    },
    steps: {
      type: "object",
      additionalProperties: { type: "object", additionalProperties: { type: "integer" } },
      description:
        "What each merge step counted of the records it moves itself, by the step's key: " +
        "`kernel.contact_details` answers `addressesMoved` and `phonesMoved`. A count of none is left out.",
    },
    dryRun: {
      type: "boolean",
      description: "True when nothing was changed because it was asked so.",
    },
  },
} as const;
