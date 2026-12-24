/**
 * Schemas for bulk actions (M21 T21.5). `params` is action-specific and
 * validated by the action's `parseParams` in the service (not the schema).
 */

export const bulkResourceParamsSchema = {
  type: "object",
  required: ["resource"],
  properties: { resource: { type: "string" } },
  additionalProperties: false,
} as const;

export const bulkRunBodySchema = {
  type: "object",
  required: ["action", "ids"],
  properties: {
    action: { type: "string" },
    ids: { type: "array", items: { type: "string" }, minItems: 1 },
    params: { type: "object", additionalProperties: true },
    dryRun: { type: "boolean", default: false },
  },
  additionalProperties: false,
} as const;

export const bulkRunResponseSchema = {
  type: "object",
  required: ["resource", "action", "processed", "succeeded", "failed", "dryRun", "results"],
  properties: {
    resource: { type: "string" },
    action: { type: "string" },
    processed: { type: "integer" },
    succeeded: { type: "integer" },
    failed: { type: "integer" },
    dryRun: { type: "boolean" },
    results: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "ok"],
        properties: {
          id: { type: "string" },
          ok: { type: "boolean" },
          error: { type: "string" },
          // The refusal's key, as the single-record route answers it (M81 T81.20).
          errorKey: { type: "string" },
        },
        additionalProperties: false,
      },
    },
  },
} as const;

export const bulkActionsResponseSchema = {
  type: "object",
  required: ["actions"],
  properties: {
    actions: {
      type: "array",
      items: {
        type: "object",
        required: ["action", "label", "labelKey"],
        properties: {
          action: { type: "string" },
          label: { type: "string" },
          labelKey: {
            type: ["string", "null"],
            description:
              "The message `label` came from; null when it is the declared literal (#20 D14).",
          },
        },
        additionalProperties: false,
      },
    },
  },
} as const;
