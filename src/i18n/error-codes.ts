/**
 * The single registry of stable, machine-readable error codes the API can
 * return. Every {@link AppError} subclass and the global error handler draw
 * their `code` from here, so the full set is enumerable — the endpoint
 * inventory (M25) and the i18n message catalog (M27, which guarantees every
 * code has a translation) both read this list.
 *
 * Codes are transport-agnostic: the REST error handler serialises them into
 * `{ error: { code, message, details? } }`, and a future GraphQL layer would
 * put the same `code` under `extensions.code`. Never rename a code silently —
 * clients switch on these strings.
 */
export const ERROR_CODES = {
  // --- Auth / OTP ---
  OTP_RATE_LIMITED: "OTP_RATE_LIMITED",
  OTP_INVALID: "OTP_INVALID",
  OTP_LOCKED: "OTP_LOCKED",
  UNAUTHORIZED: "UNAUTHORIZED",
  FORBIDDEN: "FORBIDDEN",
  STEP_UP_REQUIRED: "STEP_UP_REQUIRED",
  /**
   * The account signs in with a password somebody else set, and this session
   * may only change it (IDEA-71.1, ASVS 5.0 6.4.1). The one route that clears
   * it is `PATCH /admin/auth/me`.
   */
  PASSWORD_CHANGE_REQUIRED: "PASSWORD_CHANGE_REQUIRED",

  // --- Generic ---
  BAD_REQUEST: "BAD_REQUEST",
  NOT_FOUND: "NOT_FOUND",
  CONFLICT: "CONFLICT",
  /** Too many of an expensive request, counted per ACCOUNT rather than per address. */
  RATE_LIMITED: "RATE_LIMITED",
  GONE: "GONE",
  INSUFFICIENT_STOCK: "INSUFFICIENT_STOCK",
  /**
   * The INSTANCE is configured to use something this build does not have, and
   * the caller can route around it (#1098) — a payment provider nobody
   * registered. 503 rather than a 4xx, because the caller typed nothing wrong.
   */
  SERVICE_UNAVAILABLE: "SERVICE_UNAVAILABLE",
  /**
   * An upstream the instance called answered badly or not at all (502): a
   * model provider that failed. `details.errorClass` says which kind of
   * failure, never the vendor's own words.
   */
  BAD_GATEWAY: "BAD_GATEWAY",

  // --- Refusals no handler produces (#924, #1038) ---
  //
  // The framework and its plugins refuse some requests before routing, so there
  // is no domain to draw a code from. They used to be handed `BAD_REQUEST`,
  // which named the WRONG STATUS: a client switching on `error.code` and one
  // switching on the status read one response two ways. Each of these names its
  // own status and nothing else.
  /** The request's `Content-Type` is not one this endpoint accepts (415). */
  UNSUPPORTED_MEDIA_TYPE: "UNSUPPORTED_MEDIA_TYPE",
  /**
   * The request body exceeded a transport ceiling (413) — the JSON body limit,
   * or a multipart part count. NOT the media caps: a file over the policy's own
   * limit is `MEDIA_TOO_LARGE`, which says what to do about it.
   */
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
  /** A URL, or one of its path segments, is longer than the router accepts (414). */
  URI_TOO_LONG: "URI_TOO_LONG",

  // --- Media ---
  MEDIA_UNSUPPORTED: "MEDIA_UNSUPPORTED",
  /**
   * The multipart body itself could not be read — not multipart at all, a field
   * whose declared JSON is not JSON, a forbidden field name, a stream that
   * closed early (#924, #1038).
   *
   * Its own code, and only on the 400s: a body that is not multipart at all is
   * `UNSUPPORTED_MEDIA_TYPE` on a 415, because that is the same fact Fastify's
   * own content-type refusal states and answering it twice with two statuses is
   * the split this code exists to end.
   */
  MULTIPART_INVALID: "MULTIPART_INVALID",
  MEDIA_TOO_LARGE: "MEDIA_TOO_LARGE",
  /**
   * A caller has been issued as many upload grants as their window allows
   * (M60 T60.3 AC 5).
   *
   * Its own code rather than `RATE_LIMITED`, because the two are different
   * facts with different remedies: the limiter says "you are going too fast,
   * wait a minute", and this says "you have spent today's allowance". A client
   * that backed off and retried on this one would be retrying until midnight,
   * and an operator reading a dashboard cannot tell a burst from a spend if
   * both arrive under one code.
   */
  UPLOAD_QUOTA_EXCEEDED: "UPLOAD_QUOTA_EXCEEDED",

  /**
   * The client named itself and is older than the instance still serves (426,
   * M80 T80.12). `details` says the minimum version and where to get it.
   */
  CLIENT_UPGRADE_REQUIRED: "CLIENT_UPGRADE_REQUIRED",

  // --- Validation ---
  /** Domain/semantic field validation (well-formed request, invalid values) → 422. */
  VALIDATION_FAILED: "VALIDATION_FAILED",
  /** Request-schema (AJV) validation failure (malformed request) → 400. */
  REQUEST_VALIDATION: "REQUEST_VALIDATION",

  // --- Fallback ---
  INTERNAL_SERVER_ERROR: "INTERNAL_SERVER_ERROR",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** Every registered code, for completeness checks and the endpoint inventory. */
export const ALL_ERROR_CODES: readonly string[] = Object.values(ERROR_CODES);
