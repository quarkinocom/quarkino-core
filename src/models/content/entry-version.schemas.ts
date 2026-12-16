import {
  authoredDataSchema,
  entrySeoSchema,
  entryVersionListContract,
} from "./content-entry.schemas.js";
import { actorSchema } from "../common.schemas.js";
/** JSON schemas for the admin entry version history + rollback (M16 T16.2). */

const EVENTS = [
  "SAVE",
  "PUBLISH",
  "UNPUBLISH",
  "ROLLBACK",
  "SCHEDULED_PUBLISH",
  "SCHEDULED_UNPUBLISH",
  "RESTORE",
] as const;

export const versionParamsSchema = {
  type: "object",
  required: ["id", "versionId"],
  properties: { id: { type: "string" }, versionId: { type: "string" } },
  additionalProperties: false,
} as const;

export const listVersionsQuerySchema = {
  type: "object",
  properties: {
    ...entryVersionListContract.queryProperties,
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;

const versionSummarySchema = {
  type: "object",
  required: ["id", "versionNumber", "event", "title", "slug", "status", "createdAt"],
  properties: {
    id: { type: "string" },
    versionNumber: { type: "integer" },
    event: { type: "string", enum: EVENTS },
    title: { type: "string" },
    slug: { type: "string" },
    status: { type: "string" },
    createdById: { type: ["string", "null"] },
    // Beside the id, never instead of it (#545).
    createdBy: actorSchema,
    createdAt: { type: "string", format: "date-time" },
  },
} as const;

const versionDetailSchema = {
  type: "object",
  required: ["id", "versionNumber", "event", "title", "slug", "status", "data", "createdAt"],
  properties: {
    ...versionSummarySchema.properties,
    locale: { type: "string" },
    sortOrder: { type: "integer" },
    // The entry's own two, as they stood at this version (#1096).
    data: authoredDataSchema,
    seo: entrySeoSchema,
  },
} as const;

export const versionListResponseSchema = {
  type: "object",
  required: ["versions", "total", "page", "pageSize"],
  properties: {
    versions: { type: "array", items: versionSummarySchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

export const versionDetailResponseSchema = {
  type: "object",
  properties: { version: versionDetailSchema },
} as const;
