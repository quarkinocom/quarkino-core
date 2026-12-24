/**
 * The feature-flag admin surface's responses (#922 W7.10).
 *
 * 🔴 All three routes declared `{ type: "object", additionalProperties: true }`
 * inline, so Fastify filtered nothing. That matters more here than the count
 * suggests: `PUT /admin/features/` is the most powerful operation in the module
 * — it can disable every non-core feature on the instance in one call — and its
 * result rows carry an `error` string lifted straight from a thrown `Error`.
 * An unfiltered root is what lets a message written for an operator become a
 * message written for whoever is holding the session.
 *
 * The shapes are the services' own declared return types
 * (`feature-flags.service.ts`), not a reading of one response.
 */

/** One feature in the catalogue, with its live state. */
export const featureSchema = {
  type: "object",
  required: ["key", "label", "enabled", "core"],
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    labelKey: {
      type: ["string", "null"],
      description: "The message `label` came from; null when it is a literal (#20 D14).",
    },
    description: { type: "string" },
    descriptionKey: { type: ["string", "null"] },
    group: { type: "string" },
    core: { type: "boolean" },
    enabled: { type: "boolean" },
    dependsOn: { type: "array", items: { type: "string" } },
    dependents: { type: "array", items: { type: "string" } },
    capability: { type: ["string", "null"] },
    public: { type: "boolean" },
  },
} as const;

export const featureListResponseSchema = {
  type: "object",
  required: ["features", "groups"],
  properties: {
    features: { type: "array", items: featureSchema },
    /** The headings of the features' groups, in the reader's language (#20 D14). */
    groups: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "label", "labelKey"],
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          labelKey: { type: ["string", "null"] },
        },
      },
    },
  },
} as const;

/** What one toggle answers: the key and the state it now has. */
export const featureToggleResponseSchema = {
  type: "object",
  required: ["key", "enabled"],
  properties: { key: { type: "string" }, enabled: { type: "boolean" } },
} as const;

/**
 * What the bulk write answers.
 *
 * `error` is a per-row failure reason and is declared as a string because the
 * service types it as one — a row that failed carries the thrown message, in the
 * caller's language, with its `errorKey` and `details` (F-317). It is
 * named here rather than left to `additionalProperties` so that it is a choice
 * somebody made: this is the one property on this surface worth reading twice.
 */
export const featureBulkResponseSchema = {
  type: "object",
  required: ["processed", "succeeded", "failed", "results"],
  properties: {
    processed: { type: "integer" },
    succeeded: { type: "integer" },
    failed: { type: "integer" },
    results: {
      type: "array",
      items: {
        type: "object",
        required: ["key", "ok"],
        properties: {
          key: { type: "string" },
          ok: { type: "boolean" },
          enabled: { type: "boolean" },
          error: { type: "string" },
          errorKey: {
            type: "string",
            description:
              "The registered error key of a refused row (`feature.has_active_dependents`, ...), as the single switch answers it.",
          },
          details: {
            type: "object",
            properties: {
              key: { type: "string" },
              dependents: { type: "array", items: { type: "string" } },
              dependencies: { type: "array", items: { type: "string" } },
            },
            additionalProperties: false,
            description:
              "What the refusal names: `key`, and `dependents` or `dependencies` as lists.",
          },
        },
      },
    },
  },
} as const;
