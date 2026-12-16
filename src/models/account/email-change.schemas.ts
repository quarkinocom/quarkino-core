/**
 * Requesting and cancelling an email change (M34 T34.6b).
 *
 * The response deliberately carries only the pending state — never a token,
 * never whether the address was free. Everything a caller learns from this
 * endpoint, they told it.
 */
export const requestEmailChangeBodySchema = {
  type: "object",
  properties: {
    // Shape-checked here; NORMALISED and validated in the service, which is the
    // one place that decides what an address is (T34.4b).
    email: { type: "string", maxLength: 254, examples: ["new.address@example.com"] },
  },
  required: ["email"],
  additionalProperties: false,
} as const;

export const pendingEmailChangeResponseSchema = {
  type: "object",
  properties: {
    pending: {
      type: ["object", "null"],
      properties: {
        email: { type: "string" },
        expiresAt: { type: "string", format: "date-time" },
      },
    },
  },
} as const;
