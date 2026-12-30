import { DENIAL_REASONS } from "../../services/authz/denial-explainer.js";
import { actorSchema } from "../common.schemas.js";

/**
 * The permission catalog as the panel reads it (M33 T33.2d).
 *
 * Deliberately NOT paginated. A catalog is not a list view: the panel renders
 * the whole matrix at once, and page 2 of a permission grid is a grid nobody
 * can use. Named in `EXEMPT` in the pagination contract test with that reason.
 */

const actionSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    permission: { type: "string" },
  },
  required: ["key", "label", "permission"],
} as const;

const resourceSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    /**
     * Flagged rather than omitted: the panel decides whether to hide the row or
     * show it disabled, and a caller who cannot see WHY a permission is absent
     * is a caller who files a bug.
     */
    developerOnly: { type: "boolean" },
    actions: { type: "array", items: actionSchema },
  },
  required: ["key", "label", "developerOnly", "actions"],
} as const;

export const permissionCatalogResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    groups: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          resources: { type: "array", items: resourceSchema },
        },
        required: ["key", "label", "resources"],
      },
    },
  },
  required: ["groups"],
} as const;

/**
 * "Why was I denied?" — the diagnostic's query and answer (#151, M34).
 *
 * The subject is named with the CLOSED actor shape and nothing else. An
 * explanation of a refusal must not become a second way to read a user record:
 * everything here is answerable as "these grants do not cover this", and a
 * response that also carried an email or a status would disclose more than the
 * 403 it explains.
 */

export const permissionExplainQuerySchema = {
  type: "object",
  additionalProperties: false,
  required: ["permission"],
  properties: {
    permission: {
      type: "string",
      minLength: 3,
      maxLength: 120,
      description: "The permission to explain, e.g. `orders.process`.",
    },
    userId: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description: "Whose access to explain. Absent means the caller themselves.",
    },
    organization: {
      type: "string",
      minLength: 1,
      maxLength: 120,
      description:
        "The organisation KEY to answer in, the same choice the `x-organization` " +
        "header makes. Absent means the instance itself.",
    },
  },
} as const;

const explainedRoleSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string" },
    name: { type: "string" },
    label: { type: "string", description: "The role's `label`, as `GET /admin/roles` says it." },
    labelKey: { type: ["string", "null"] },
    level: { type: "integer" },
    coversVia: {
      type: ["string", "null"],
      description: "The grant in THIS role that covers the permission, or null if none does.",
    },
  },
  required: ["key", "name", "level", "coversVia"],
} as const;

export const permissionExplainResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    subject: actorSchema,
    permission: { type: "string" },
    declared: {
      type: "boolean",
      description: "Whether the permission exists in the catalog. False means a typo.",
    },
    allowed: { type: "boolean" },
    reason: {
      type: "string",
      enum: [...DENIAL_REASONS],
      description:
        "A code, not a sentence — the panel localises it. Ordered as the request " +
        "pipeline decides, so the reason names the FIRST thing that refused.",
    },
    reasonLabel: {
      type: "string",
      description: "The reason in the caller's language; degrades to the English baseline.",
    },
    organization: {
      type: ["object", "null"],
      additionalProperties: false,
      properties: {
        key: { type: "string" },
        name: { type: "string" },
        isRoot: { type: "boolean" },
      },
      required: ["key", "name", "isRoot"],
    },
    roles: { type: "array", items: explainedRoleSchema },
    coveredBy: { type: ["string", "null"] },
    missingCapabilities: {
      type: "array",
      items: { type: "string" },
      description: "Capabilities that would deliver this permission and that the subject lacks.",
    },
  },
  required: [
    "subject",
    "permission",
    "declared",
    "allowed",
    "reason",
    "reasonLabel",
    "organization",
    "roles",
    "coveredBy",
    "missingCapabilities",
  ],
} as const;
