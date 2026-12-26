/**
 * The bulk-translation surface (M61 T61.6, #454).
 *
 * The estimate and the start take the SAME body on purpose: what the operator
 * confirmed is what starts, and a start body that could differ from the
 * estimated one would make the confirmation theatre. `entryIds` carries a
 * static shape bound; the OPERATIVE ceiling is the `bulk_translate_max_entries`
 * setting, checked in the service (AC 6), so an instance can tighten it
 * without a deploy.
 */

export const bulkTranslateBodySchema = {
  type: "object",
  required: ["entryIds"],
  additionalProperties: false,
  properties: {
    entryIds: {
      type: "array",
      minItems: 1,
      maxItems: 200,
      items: { type: "string", maxLength: 64 },
    },
    targetLocales: {
      type: "array",
      minItems: 1,
      maxItems: 50,
      items: { type: "string", minLength: 2, maxLength: 10 },
      description: "Omitted = every enabled locale except each entry's own.",
    },
    force: { type: "boolean", default: false },
  },
} as const;

/**
 * The start body: the estimate's, plus what the operator was QUOTED (#967).
 *
 * The estimate and the start take the same selection on purpose — see above —
 * and these two add the only thing the estimate produced that the selection
 * cannot reproduce: its price. The start recomputes the estimate itself, and
 * without a figure to compare against there was nothing that could disagree,
 * so a provider price change between the quote and the click was invisible to
 * both sides. This instance has no hard spend ceiling by design, which makes
 * this the largest spend one click can cause.
 *
 * **Both, not just the cost.** A cost alone collapses two different causes
 * into one number: the PRICE moved (an admin edited the provider) or the
 * SELECTION moved (an entry was translated in the meantime, so there is less
 * to buy). They have different fixes, and the refusal can only name which one
 * happened if it can compare both.
 *
 * **Optional, and that is not a hedge.** Nothing sends them today. A required
 * field would break every existing caller to protect against a window none of
 * them can currently detect; optional means a caller that wants a confirm step
 * that means something gets one, and the run records which kind of confirm it
 * was.
 */
export const bulkTranslateStartBodySchema = {
  type: "object",
  required: ["entryIds"],
  additionalProperties: false,
  properties: {
    ...bulkTranslateBodySchema.properties,
    quotedCostMinor: {
      type: "integer",
      minimum: 0,
      // The column is a Postgres INTEGER, so a larger figure could not be
      // recorded even if it agreed. Bounding at the storage limit rather than
      // at a guess about prices keeps the refusal honest: anything inside the
      // range is compared, anything outside it was never a real quote.
      maximum: 2147483647,
      description:
        "The `estimatedCostMinor` this operator was shown. The run is refused with 409 if " +
        "the recomputation disagrees, and the refusal names both figures.",
    },
    quotedUnits: {
      type: "integer",
      minimum: 0,
      maximum: 2147483647,
      description:
        "The `units` this operator was shown. Compared the same way — a disagreement here " +
        "means the SELECTION changed, where a cost-only disagreement means the PRICE did.",
    },
  },
} as const;

const skippedEntriesSchema = {
  type: "array",
  items: {
    type: "object",
    required: ["entryId", "reason"],
    additionalProperties: false,
    properties: {
      entryId: { type: "string" },
      reason: {
        type: "string",
        enum: [
          "already_translated",
          "nothing_translatable",
          "published_needs_publish",
          "already_running",
        ],
        description:
          "`published_needs_publish`: the machine's text would take a published page down, and the " +
          "caller may not publish. `already_running`: another run is translating it; only on a " +
          "started run.",
      },
    },
  },
} as const;

const estimateProperties = {
  entries: { type: "integer" },
  translatable: { type: "integer" },
  skipped: skippedEntriesSchema,
  targetLocales: { type: "array", items: { type: "string" } },
  calls: {
    type: "integer",
    description:
      "Provider calls the run needs: one per entry per target language. A start needing more " +
      "than the operator's hourly allowance has left is refused 422 (F-334).",
  },
  units: {
    type: "integer",
    description: "Source characters that would be sent to a vendor — the memory's misses.",
  },
  memoryUnits: {
    type: "integer",
    description: "Source characters the translation memory serves instead (T61.1).",
  },
  estimatedCostMinor: { type: "integer" },
  estimatedAvoidedCostMinor: { type: "integer" },
  currencyCode: { type: "string" },
  providerConfigured: {
    type: "boolean",
    description: "False = no translation provider is configured; the figures are 0, not free.",
  },
} as const;

export const bulkEstimateResponseSchema = {
  type: "object",
  required: [
    "entries",
    "translatable",
    "skipped",
    "targetLocales",
    "calls",
    "units",
    "memoryUnits",
    "estimatedCostMinor",
    "estimatedAvoidedCostMinor",
    "currencyCode",
    "providerConfigured",
  ],
  additionalProperties: false,
  properties: estimateProperties,
} as const;

export const bulkStartResponseSchema = {
  type: "object",
  required: ["id", "jobs", "estimate"],
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    jobs: { type: "integer" },
    /**
     * 🔴 The figures actually FROZEN on the run and charged against — the
     * server's own recomputation, not the estimate the operator was shown.
     * They are the same numbers whenever a quote was sent, because a
     * disagreement refuses with 409 rather than starting; when no quote was
     * sent these are the only figures anybody checked (#967).
     */
    estimate: bulkEstimateResponseSchema,
  },
} as const;

export const bulkRunResponseSchema = {
  type: "object",
  required: [
    "id",
    "status",
    "targetLocales",
    "force",
    "skipped",
    "estimatedUnits",
    "estimatedCostMinor",
    "estimatedMemoryUnits",
    "estimatedAvoidedCostMinor",
    "currencyCode",
    "quotedCostMinor",
    "quotedUnits",
    "usageUnits",
    "counts",
    "jobs",
    "createdAt",
  ],
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    status: {
      type: "string",
      enum: ["QUEUED", "RUNNING", "COMPLETED", "PARTIAL", "FAILED"],
      description:
        "Derived from the children at read time, in the single job's own vocabulary — " +
        "`PARTIAL` means some entries were written and some were not (AC 4).",
    },
    targetLocales: { type: "array", items: { type: "string" } },
    force: { type: "boolean" },
    skipped: skippedEntriesSchema,
    estimatedUnits: { type: "integer" },
    estimatedCostMinor: { type: "integer" },
    estimatedMemoryUnits: { type: "integer" },
    estimatedAvoidedCostMinor: { type: "integer" },
    currencyCode: { type: "string" },
    /**
     * What the operator was quoted when this run was confirmed (#967).
     *
     * 🔴 `null` is the informative value: the caller sent no quote, so the
     * confirm step confirmed nothing and the run started at whatever the
     * recomputation said. A number means the run was checked against it and
     * matched — a disagreement is a 409 and no run exists to read.
     */
    quotedCostMinor: { type: ["integer", "null"] },
    quotedUnits: { type: ["integer", "null"] },
    usageUnits: { type: "integer" },
    counts: {
      type: "object",
      required: ["total", "completed", "partial", "failed", "pending"],
      additionalProperties: false,
      properties: {
        total: { type: "integer" },
        completed: { type: "integer" },
        partial: { type: "integer" },
        failed: { type: "integer" },
        pending: { type: "integer" },
      },
    },
    jobs: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "entryId", "status"],
        additionalProperties: false,
        properties: {
          id: { type: "string" },
          entryId: { type: "string" },
          status: { type: "string" },
        },
      },
    },
    createdAt: { type: "string" },
  },
} as const;
