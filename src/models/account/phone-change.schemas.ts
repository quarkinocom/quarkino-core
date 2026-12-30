/**
 * Confirming and cancelling a phone change (#1086).
 *
 * The response carries only the pending state — never the code, never whether
 * the number was free. Everything a caller learns here, they told it.
 */
export const confirmPhoneChangeBodySchema = {
  type: "object",
  properties: {
    // Shape only. The length is not pinned to `OTP_CODE_LENGTH`: a schema that
    // rejected a five-digit code with a different status than a wrong six-digit
    // one would answer "how long is the code" to somebody who had not been sent
    // one.
    code: { type: "string", minLength: 1, maxLength: 16, examples: ["481920"] },
  },
  required: ["code"],
  additionalProperties: false,
} as const;

export const phoneCodeSentResponseSchema = {
  type: "object",
  required: ["pending"],
  properties: {
    pending: {
      type: "object",
      required: ["phone", "expiresAt"],
      properties: {
        phone: { type: "string" },
        expiresAt: { type: "string", format: "date-time" },
      },
    },
  },
} as const;

export const pendingPhoneChangeResponseSchema = {
  type: "object",
  properties: {
    pending: {
      type: ["object", "null"],
      properties: {
        phone: { type: "string" },
        expiresAt: { type: "string", format: "date-time" },
      },
    },
  },
} as const;

/**
 * What confirming did, as a value rather than as a status code.
 *
 * `changed`, `expired` and `unavailable` are three different things to tell
 * somebody and one HTTP outcome: the request was well-formed, the code was
 * theirs, and the change did or did not complete. Splitting them across status
 * codes would make "somebody else took that number while you were typing"
 * indistinguishable from "that code is wrong" to a client that only branches on
 * the status — and those two need opposite advice.
 */
export const phoneChangeResultResponseSchema = {
  type: "object",
  properties: {
    outcome: { type: "string", enum: ["changed", "expired", "unavailable"] },
    phone: { type: ["string", "null"] },
  },
  required: ["outcome"],
} as const;
