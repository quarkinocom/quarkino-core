/**
 * Schemas for global admin search (M21 T21.3). `q` is validated (non-empty) by
 * the service — the querystring only shapes the inputs.
 */

export const adminSearchQuerySchema = {
  type: "object",
  properties: {
    q: { type: "string", description: "Search query (required; empty → 400)." },
    types: {
      type: "string",
      description: "Comma-separated provider keys to restrict the search (e.g. `users,orders`).",
    },
    contentType: {
      type: "string",
      minLength: 1,
      maxLength: 500,
      description:
        "Comma-separated content type keys: only their entries are searched, and nothing that is " +
        "not an entry (`product` finds products alone).",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 20,
      default: 5,
      description: "Max hits per provider.",
    },
  },
  additionalProperties: false,
} as const;

const hitSchema = {
  type: "object",
  required: ["id", "title", "type", "adminPath"],
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    subtitle: { type: "string" },
    type: { type: "string" },
    adminPath: { type: "string" },
  },
  additionalProperties: false,
} as const;

const groupSchema = {
  type: "object",
  required: ["provider", "label", "hits"],
  properties: {
    provider: { type: "string" },
    label: { type: "string" },
    hits: { type: "array", items: hitSchema },
  },
  additionalProperties: false,
} as const;

export const adminSearchResponseSchema = {
  type: "object",
  required: ["query", "total", "groups"],
  properties: {
    query: { type: "string" },
    total: { type: "integer" },
    groups: { type: "array", items: groupSchema },
  },
} as const;
