/**
 * The assist surface's wire shapes (M45 T45.3a/T45.3c).
 *
 * Note what is NOT here: any field through which a caller could supply prompt
 * text. `additionalProperties: false` is what makes that a refusal rather than
 * a convention — a body carrying a `prompt` is rejected, not ignored.
 */
export const assistRunBodySchema = {
  type: "object",
  required: ["entryId"],
  additionalProperties: false,
  properties: {
    entryId: { type: "string", minLength: 1, maxLength: 64 },
    /**
     * The image to describe (M61 T61.8). Required by an image action and
     * refused by the rest — enforced per action in the service, since a JSON
     * schema cannot see which action the URL names.
     */
    assetId: { type: "string", minLength: 1, maxLength: 64 },
  },
} as const;

export const assistAcceptBodySchema = {
  type: "object",
  required: ["entryId", "value"],
  additionalProperties: false,
  properties: {
    entryId: { type: "string", minLength: 1, maxLength: 64 },
    /**
     * The value the EDITOR chose — theirs to edit before accepting. Empty is
     * allowed here and refused per action in the service: for alt text an
     * empty answer is "decorative" (F-314), and a JSON schema cannot see which
     * action the URL names.
     */
    value: { type: "string", maxLength: 20000 },
    /**
     * The run's ledger row (M61 T61.4), so the acceptance lands as a verdict
     * on the call that paid for it. Optional: an accept without it still
     * writes; only the quality record stays unknown.
     */
    usageId: { type: "string", minLength: 1, maxLength: 64 },
    /**
     * The UNTOUCHED suggestion the editor started from — verified against the
     * run's recorded digests, then compared with `value` to derive accepted vs
     * edited and the similarity. Transport only; never stored (T61.4 AC 6).
     */
    suggestion: { type: "string", maxLength: 20000 },
  },
} as const;

/** Discarding a suggestion (M61 T61.4) — the operator's explicit "no". */
export const assistDiscardBodySchema = {
  type: "object",
  required: ["usageId"],
  additionalProperties: false,
  properties: {
    usageId: { type: "string", minLength: 1, maxLength: 64 },
  },
} as const;

export const assistDiscardResponseSchema = {
  type: "object",
  required: ["verdict"],
  additionalProperties: false,
  properties: { verdict: { type: "string", enum: ["discarded"] } },
} as const;

export const assistActionsResponseSchema = {
  type: "object",
  properties: {
    actions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          description: { type: "string" },
          outputField: { type: "string" },
          capability: { type: "string" },
          costClass: { type: "string" },
          maxSuggestions: { type: "integer" },
        },
      },
    },
  },
} as const;

export const assistSuggestionResponseSchema = {
  type: "object",
  properties: {
    suggestion: {
      type: "object",
      properties: {
        action: { type: "string" },
        outputField: { type: "string" },
        suggestions: { type: "array", items: { type: "string" } },
        // What was SENT, by name — so an operator can see the boundary rather
        // than take it on trust. The values are not echoed; they are already
        // theirs to read on the entry.
        sentFields: { type: "array", items: { type: "string" } },
        omitted: {
          type: "array",
          items: {
            type: "object",
            properties: { key: { type: "string" }, reason: { type: "string" } },
          },
        },
        truncated: { type: "boolean" },
        providerKey: { type: "string" },
        // The ledger row this run wrote (M61 T61.4) — what a later accept or
        // discard records its verdict against. Null when the ledger write
        // itself failed; the suggestion still stands.
        usageId: { type: ["string", "null"] },
        // The asset whose bytes were sent (M61 T61.8) — image actions only,
        // so the response names the whole of what left the instance.
        assetId: { type: "string" },
      },
    },
  },
} as const;

export const assistAcceptResponseSchema = {
  type: "object",
  properties: {
    accepted: {
      type: "object",
      properties: {
        entryId: { type: "string" },
        fieldPath: { type: "string" },
        // The entry was on the site and is a draft now (#258), until a person publishes it.
        unpublished: { type: "boolean" },
      },
    },
  },
} as const;
