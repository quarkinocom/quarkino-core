import { actorSchema } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** JSON schemas for the admin redirect API (M47 T47.1b). */

export const redirectResponseSchema = namedSchema("Redirect", {
  type: "object",
  required: ["id", "sourcePath", "target", "targetKind", "statusCode", "enabled", "provenance"],
  properties: {
    id: { type: "string" },
    sourcePath: { type: "string" },
    target: { type: "string" },
    targetKind: { type: "string", enum: ["internal", "external"] },
    statusCode: { type: "integer", enum: [301, 302] },
    enabled: { type: "boolean" },
    /**
     * `exact` or `pattern` (M65 T65.1). Additive: every redirect that
     * existed before this milestone is `exact`, which is what it has
     * always meant.
     */
    matchKind: {
      type: "string",
      enum: ["exact", "pattern", "address"],
      description:
        "`exact`: one path. `pattern`: a `*` typed by an operator. `address`: every address a " +
        "content type or a vocabulary had under a path pattern it has left, written when the " +
        "pattern is changed; `sourcePath` holds `{type:<key>}` or `{vocabulary:<key>}` where the " +
        "slug goes, and each address leads to where its page is today.",
    },
    /** Set on an `address` rule only (#304). */
    appliesTo: {
      type: ["object", "null"],
      required: ["kind", "key", "id", "name"],
      properties: {
        kind: { type: "string", enum: ["type", "vocabulary"] },
        key: { type: "string" },
        id: {
          type: ["string", "null"],
          description: "Null once the type or vocabulary is deleted.",
        },
        name: { type: ["string", "null"] },
      },
    },
    /**
     * The order pattern rules are evaluated in, lower first (T65.1 AC 3).
     *
     * Exposed rather than implicit, because an ordered rule set has no
     * defined answer when two rules match and "whichever was inserted
     * first" is an answer nobody can see or change.
     */
    sortOrder: { type: "integer" },
    hitCount: { type: "integer" },
    provenance: { type: "string", enum: ["MANUAL", "AUTOMATIC"] },
    note: { type: ["string", "null"] },
    createdById: { type: ["string", "null"] },
    /**
     * Who created it, resolved (#545). The id STAYS — this is additive.
     *
     * Null when the SYSTEM created it, which is the ordinary case for an
     * automatic redirect from a slug change (T47.1c): nobody acted, so
     * there is nobody to name, and saying so is more honest than
     * attributing it to whoever happened to save the entry.
     */
    actor: actorSchema,
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

/**
 * What the redirect list can be sorted and bounded by.
 *
 * `hitCount` is here because it is the only column that answers "is this
 * redirect still earning its keep" — a rule nobody has followed for a year is a
 * rule that can be retired.
 */
export const redirectListContract = defineListContract({
  model: "Redirect",
  sortable: {
    sourcePath: "sourcePath",
    hitCount: "hitCount",
    // The evaluation order itself, so the panel can list pattern rules the way
    // the resolver reads them rather than the way the table happened to fill.
    sortOrder: "sortOrder",
    createdAt: "createdAt",
    updatedAt: "updatedAt",
  },
  defaultSort: ["-createdAt"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const redirectListQuerySchema = {
  type: "object",
  properties: {
    ...redirectListContract.queryProperties,
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
    enabled: { type: "boolean" },
    provenance: { type: "string", enum: ["MANUAL", "AUTOMATIC"] },
    matchKind: { type: "string", enum: ["exact", "pattern", "address"] },
    search: { type: "string", maxLength: 512 },
  },
  additionalProperties: false,
} as const;

export const redirectListResponseSchema = {
  type: "object",
  required: ["redirects", "total", "page", "pageSize"],
  properties: {
    redirects: { type: "array", items: redirectResponseSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

/**
 * `statusCode` is constrained by the SCHEMA as well as by the service and the
 * database. Three layers for one rule looks redundant and is not: the schema
 * gives the operator a 400 naming the field, the service is what the automatic
 * paths go through, and the CHECK constraint is what an out-of-band write meets.
 */
export const createRedirectBodySchema = {
  type: "object",
  required: ["sourcePath", "target"],
  properties: {
    sourcePath: { type: "string", minLength: 1, maxLength: 512 },
    target: { type: "string", minLength: 1, maxLength: 2048 },
    statusCode: { type: "integer", enum: [301, 302], default: 301 },
    enabled: { type: "boolean", default: true },
    /**
     * Optional, and `exact` when it is absent — so every client written
     * before M65 keeps creating exactly what it created before.
     */
    matchKind: { type: "string", enum: ["exact", "pattern"], default: "exact" },
    sortOrder: { type: "integer", minimum: 0, maximum: 10000, default: 0 },
    note: { type: ["string", "null"], maxLength: 1000 },
  },
  additionalProperties: false,
} as const;

export const updateRedirectBodySchema = {
  type: "object",
  properties: {
    sourcePath: { type: "string", minLength: 1, maxLength: 512 },
    target: { type: "string", minLength: 1, maxLength: 2048 },
    statusCode: { type: "integer", enum: [301, 302] },
    enabled: { type: "boolean" },
    matchKind: { type: "string", enum: ["exact", "pattern"] },
    sortOrder: { type: "integer", minimum: 0, maximum: 10000 },
    note: { type: ["string", "null"], maxLength: 1000 },
  },
  additionalProperties: false,
  minProperties: 1,
} as const;

/** Creating a redirect straight from a collected 404 — the source comes from the row. */
export const redirectFromNotFoundBodySchema = {
  type: "object",
  required: ["target"],
  properties: {
    target: { type: "string", minLength: 1, maxLength: 2048 },
    statusCode: { type: "integer", enum: [301, 302], default: 301 },
    note: { type: ["string", "null"], maxLength: 1000 },
  },
  additionalProperties: false,
} as const;

export const redirectIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;
